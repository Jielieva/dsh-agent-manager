import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTaskStore } from '../lib/store.js'
import {
  CRITIC_OUTPUT_SCHEMA,
  DEEP_DIVE_TEST,
  VERIFIER_OUTPUT_SCHEMA,
  createDeepDiveCoordinator,
} from '../lib/deep-dive.js'

async function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition not met in time')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function makeHarness(options = {}) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-deep-dive-'))
  const store = createTaskStore({ dir })
  await store.load()
  const maxRounds = options.maxRounds ?? 3
  const criticResults = options.criticResults || []
  const verifierResults = options.verifierResults || []
  const shellExits = (options.shellExits || []).slice()
  const verifyCommand = options.verifyCommand === undefined ? 'node verify.js' : options.verifyCommand
  const rootEvents = []
  let criticIndex = 0
  let verifierIndex = 0
  let childCounter = 0
  const childSessions = new Map()
  const activations = []
  const activationHandles = []
  const disposed = []
  const resolved = []
  const followups = []
  const shellCalls = []

  const rootSession = {
    id: 'root',
    get seq() { return rootEvents.length },
    snapshotEvents(from = 0, to) {
      return rootEvents.slice(from, to === undefined ? undefined : to)
    },
  }
  const rootAgent = {
    id: 'root',
    status: 'idle',
    session: rootSession,
    followup(message) { followups.push(message) },
  }
  const childUsage = {
    critic: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
    verifier: { inputTokens: 40, outputTokens: 20, totalTokens: 60 },
  }
  const ctx = {
    get(name) {
      if (name === 'agents') {
        return {
          get(id) {
            if (id === 'root') return rootAgent
            const session = childSessions.get(id)
            return session ? { id, status: 'idle', session } : undefined
          },
        }
      }
      if (name === 'sessions') {
        return { get: id => (id === 'root' ? rootSession : childSessions.get(id)) }
      }
      if (name === 'llm') {
        return {
          async resolveCallConfig(selection) { resolved.push(selection); return { config: selection } },
        }
      }
      if (name === 'subagents') {
        return {
          getProvider(provider) { return provider === 'spawn' ? {} : undefined },
          async startActivation(spec) {
            activations.push(spec)
            const role = String(spec.name || '').startsWith('critic')
              ? 'critic'
              : String(spec.name || '').startsWith('verifier') ? 'verifier' : 'other'
            const index = role === 'critic' ? criticIndex++ : verifierIndex++
            const script = role === 'critic' ? criticResults : verifierResults
            const entry = script[Math.min(index, script.length - 1)] || (role === 'critic'
              ? { structured: { summary: 'No issues', findings: [], residual_risks: [] } }
              : { structured: { verifier_status: 'PASS', evidence_log: 'node verify.js -> exit 0' } })
            const childId = `${role}-child-${++childCounter}`
            const usage = childUsage[role] || { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
            childSessions.set(childId, {
              seq: 1,
              snapshotEvents() {
                return [{
                  seq: 0,
                  type: 'assistant/message',
                  data: {
                    message: { content: [{ type: 'text', text: `${role} output` }] },
                    usage,
                  },
                }]
              },
            })
            const result = entry.pending
              ? new Promise((resolve, reject) => { entry._resolve = resolve; entry._reject = reject })
              : Promise.resolve({
                  stopReason: entry.stopReason || 'completed',
                  structured: entry.structured,
                  output: entry.output || [{ type: 'text', text: entry.text || `${role} answer` }],
                  diagnostic: entry.diagnostic,
                })
            const activation = {
              childId,
              name: spec.name,
              result,
              async dispose() { disposed.push(childId) },
            }
            if (entry.pending) {
              activation.resolveResult = value => entry._resolve(value)
            }
            activationHandles.push(activation)
            return activation
          },
        }
      }
      if (name === 'shell') {
        return {
          resolve(request) { return request },
          async execute(spec) {
            shellCalls.push(spec)
            const exitCode = shellExits.length > 0 ? shellExits.shift() : 0
            return {
              async result() {
                return {
                  exitCode,
                  signal: null,
                  timedOut: false,
                  aborted: false,
                  timeoutMs: spec.timeoutMs,
                  stdout: { text: `stdout-${exitCode}` },
                  stderr: { text: exitCode === 0 ? '' : `stderr-${exitCode}` },
                }
              },
            }
          },
        }
      }
      return undefined
    },
  }
  const config = {
    maxVerifyAttempts: 3,
    verifyTimeoutMs: 5000,
    deepDiveRoleTimeoutMs: 10000,
    deepDiveRoleRetries: options.retries ?? 0,
    deepDiveMaxRounds: maxRounds,
  }
  const coordinator = createDeepDiveCoordinator({ ctx, store, config, log: () => {} })
  store.createTask({
    id: 'root',
    sessionId: 'root',
    title: 'Deep dive',
    goal: 'Fix the off-by-one bug',
    repro: 'Run node test.js; expected 42',
    mode: 'deep-dive',
    cwd: dir,
    status: 'running',
    verifyCommand,
    autoVerify: true,
    agents: [
      { name: 'solver', role: 'Solve the bug', provider: 'deepseek', model: 'deepseek-chat' },
      { name: 'critic', role: 'Attack the fix', provider: 'deepseek', model: 'deepseek-chat' },
      { name: 'verifier', role: 'Verify the fix', provider: 'deepseek', model: 'deepseek-chat' },
    ],
    deepDive: { max_rounds: maxRounds, round: 0, stage: 'solving', rounds: [], report: null, error: null },
    verify: { state: 'idle', attempts: 0, maxAttempts: 3 },
  })

  function addSolverOutput(text, usage = { inputTokens: 100, outputTokens: 50, totalTokens: 150 }) {
    rootEvents.push({
      seq: rootEvents.length,
      type: 'assistant/message',
      data: { message: { content: [{ type: 'text', text }] }, usage },
    })
  }
  function solverTurnEnd(reason = { kind: 'completed' }) {
    coordinator.onSessionEvent(rootSession, { type: 'turn/end', data: { reason } })
  }

  return {
    dir, store, ctx, coordinator, rootAgent, rootSession,
    followups, activations, activationHandles, disposed, resolved, shellCalls,
    addSolverOutput, solverTurnEnd, criticResults, verifierResults,
  }
}

test('deep-dive converges in round 1 with isolated structured roles, diff, usage, and report', async () => {
  const harness = await makeHarness({
    criticResults: [{
      structured: {
        summary: 'Inspected the boundary logic.',
        findings: [],
        residual_risks: ['Minor performance risk for very large inputs.'],
      },
    }],
    verifierResults: [{
      structured: { verifier_status: 'PASS', evidence_log: 'node verify.js -> stdout-0' },
    }],
    shellExits: [0],
  })
  harness.addSolverOutput('Root cause: off-by-one in the boundary check. Fixed the condition and added a guard.')
  harness.solverTurnEnd()
  await waitFor(() => harness.store.getTask('root').deepDive?.stage === 'done')

  const task = harness.store.getTask('root')
  assert.equal(task.status, 'completed')
  assert.equal(task.deepDive.stage, 'done')
  assert.equal(task.deepDive.round, 1)
  assert.equal(task.deepDive.rounds.length, 1)
  assert.equal(task.deepDive.report.converged, true)
  assert.equal(task.deepDive.report.circuit_broken, false)
  assert.equal(task.deepDive.report.final_solution, 'Root cause: off-by-one in the boundary check. Fixed the condition and added a guard.')
  assert.match(task.deepDive.report.verified_boundaries, /node verify\.js -> stdout-0/)
  assert.match(task.deepDive.report.uncovered_risks, /Minor performance risk/)
  assert.equal(task.verify.state, 'passed')
  assert.equal(task.verify.lastExitCode, 0)
  assert.equal(task.deepDive.usage.solver.totalTokens, 150)
  assert.equal(task.deepDive.usage.critic.totalTokens, 30)
  assert.equal(task.deepDive.usage.verifier.totalTokens, 60)
  assert.equal(task.deepDive.usage.total.totalTokens, 240)
  assert.equal(task.agents.find(agent => agent.name === 'solver').state, 'completed')
  assert.equal(task.agents.find(agent => agent.name === 'critic').state, 'completed')
  assert.equal(task.agents.find(agent => agent.name === 'verifier').state, 'completed')

  const round = task.deepDive.rounds[0]
  assert.equal(round.round, 1)
  assert.equal(round.hypothesis, task.deepDive.report.final_solution)
  assert.equal(round.verifier_status, 'PASS')
  assert.equal(round.evidence_log, 'node verify.js -> stdout-0')
  assert.deepEqual(round.critic_findings, [])
  assert.equal(round.verdict, 'passed')
  assert.equal(round.host_verify.exit_code, 0)
  assert.equal(round.round_usage.solver.totalTokens, 150)
  assert.equal(round.round_usage.critic.totalTokens, 30)
  assert.equal(round.round_usage.verifier.totalTokens, 60)
  assert.equal(harness.followups.length, 0)

  assert.equal(harness.activations.length, 2)
  const [criticSpec, verifierSpec] = harness.activations
  assert.equal(criticSpec.delivery, 'caller')
  assert.equal(criticSpec.provider, 'spawn')
  assert.equal(criticSpec.parent, harness.rootAgent)
  assert.equal(criticSpec.cwd, harness.dir)
  assert.equal(criticSpec.name, 'critic-r1')
  assert.deepEqual(criticSpec.agentOptions, { provider: 'deepseek', model: 'deepseek-chat' })
  assert.deepEqual(criticSpec.outputSchema, CRITIC_OUTPUT_SCHEMA)
  assert.match(criticSpec.prompt[0].text, /Fix the off-by-one bug/)
  assert.match(criticSpec.prompt[0].text, /expected 42/)
  assert.match(criticSpec.prompt[0].text, /off-by-one in the boundary check/)
  assert.match(criticSpec.prompt[0].text, /structured_output/)
  assert.equal(verifierSpec.name, 'verifier-r1')
  assert.deepEqual(verifierSpec.outputSchema, VERIFIER_OUTPUT_SCHEMA)
  assert.match(verifierSpec.prompt[0].text, /Inspected the boundary logic/)
  assert.match(verifierSpec.prompt[0].text, /node verify\.js/)
  assert.equal(harness.shellCalls.length, 1)
  assert.equal(harness.shellCalls[0].command, 'node verify.js')
  assert.equal(harness.shellCalls[0].workdir, harness.dir)
  assert.equal(harness.disposed.length, 2)
})

test('deep-dive loops high findings and verifier failures back to the solver, then converges', async () => {
  const harness = await makeHarness({
    criticResults: [
      {
        structured: {
          summary: 'Found a boundary counterexample.',
          findings: [{ severity: 'high', counter_example: 'input null -> crash in guard' }],
          residual_risks: [],
        },
      },
      {
        structured: {
          summary: 'Boundary is now guarded.',
          findings: [{ severity: 'medium', counter_example: 'very large input may be slow' }],
          residual_risks: ['Consider a load test later.'],
        },
      },
    ],
    verifierResults: [
      { structured: { verifier_status: 'FAIL', evidence_log: 'node test.js -> expected 42, got 0' } },
      { structured: { verifier_status: 'PASS', evidence_log: 'node test.js -> 42, exit 0' } },
    ],
    shellExits: [0],
  })
  harness.addSolverOutput('Hypothesis one: guard is missing.')
  harness.solverTurnEnd()
  await waitFor(() => harness.followups.length === 1)

  let task = harness.store.getTask('root')
  assert.equal(task.status, 'running')
  assert.equal(task.deepDive.stage, 'repairing')
  assert.equal(task.deepDive.round, 1)
  assert.equal(task.deepDive.rounds.length, 1)
  assert.equal(task.deepDive.rounds[0].verdict, 'continue')
  assert.equal(task.deepDive.rounds[0].verifier_status, 'FAIL')
  assert.equal(task.deepDive.rounds[0].critic_findings[0].severity, 'high')
  assert.equal(task.deepDive.usage.total.totalTokens, 240)
  assert.equal(task.verify.state, 'idle')
  assert.equal(task.agents.find(agent => agent.name === 'solver').state, 'running')

  const feedback = harness.followups[0]
  assert.equal(feedback.role, 'user')
  assert.equal(feedback.source.kind, 'agent-manager')
  assert.equal(feedback.source.form, 'deep-dive')
  assert.match(feedback.content[0].text, /Round 1\/3 did not converge/)
  assert.match(feedback.content[0].text, /input null -> crash in guard/)
  assert.match(feedback.content[0].text, /expected 42, got 0/)

  harness.addSolverOutput('Hypothesis two: guard added for null and large inputs.', {
    inputTokens: 80, outputTokens: 40, totalTokens: 120,
  })
  harness.solverTurnEnd()
  await waitFor(() => harness.store.getTask('root').deepDive?.stage === 'done')

  task = harness.store.getTask('root')
  assert.equal(task.status, 'completed')
  assert.equal(task.deepDive.round, 2)
  assert.equal(task.deepDive.rounds.length, 2)
  assert.equal(task.deepDive.rounds[1].verdict, 'passed')
  assert.equal(task.deepDive.rounds[1].verifier_status, 'PASS')
  assert.equal(task.deepDive.rounds[1].critic_findings[0].severity, 'medium')
  assert.equal(task.deepDive.report.converged, true)
  assert.equal(task.deepDive.report.final_solution, 'Hypothesis two: guard added for null and large inputs.')
  assert.match(task.deepDive.report.uncovered_risks, /very large input may be slow/)
  assert.match(task.deepDive.report.uncovered_risks, /Consider a load test later/)
  // cumulative solver usage 150 + 120, critic 30 + 30, verifier 60 + 60
  assert.equal(task.deepDive.usage.solver.totalTokens, 270)
  assert.equal(task.deepDive.usage.total.totalTokens, 450)
  assert.deepEqual(harness.activations.map(spec => spec.name), ['critic-r1', 'verifier-r1', 'critic-r2', 'verifier-r2'])
  assert.equal(harness.disposed.length, 4)
})

test('deep-dive stops at max rounds even when the verifier passes, reporting residual high risks', async () => {
  const harness = await makeHarness({
    maxRounds: 2,
    criticResults: [
      { structured: { summary: 'High risk.', findings: [{ severity: 'high', counter_example: 'reentrancy can corrupt state' }], residual_risks: [] } },
      { structured: { summary: 'Still high risk.', findings: [{ severity: 'high', counter_example: 'reentrancy remains without a lock' }], residual_risks: [] } },
    ],
    verifierResults: [
      { structured: { verifier_status: 'PASS', evidence_log: 'node test.js -> pass' } },
      { structured: { verifier_status: 'PASS', evidence_log: 'node test.js -> pass again' } },
    ],
    shellExits: [0, 0],
  })
  harness.addSolverOutput('Attempt one.')
  harness.solverTurnEnd()
  await waitFor(() => harness.followups.length === 1)
  harness.addSolverOutput('Attempt two.')
  harness.solverTurnEnd()
  await waitFor(() => harness.store.getTask('root').deepDive?.stage === 'circuit-broken')

  const task = harness.store.getTask('root')
  assert.equal(task.status, 'failed')
  assert.equal(task.deepDive.stage, 'circuit-broken')
  assert.equal(task.deepDive.rounds.length, 2)
  assert.equal(task.deepDive.rounds[1].verdict, 'circuit-broken')
  assert.equal(task.deepDive.report.converged, false)
  assert.equal(task.deepDive.report.circuit_broken, true)
  assert.equal(task.deepDive.report.breaker_reason, 'max-rounds')
  assert.match(task.error, /maximum of 2 round/)
  assert.match(task.deepDive.report.uncovered_risks, /reentrancy remains without a lock/)
  assert.match(task.deepDive.report.uncovered_risks, /maximum number of rounds/)
  assert.equal(harness.followups.length, 1)
})

test('deep-dive trips the circuit breaker on two highly repetitive verifier failures', async () => {
  const harness = await makeHarness({
    maxRounds: 5,
    criticResults: [
      { structured: { summary: 'No obvious issue.', findings: [], residual_risks: [] } },
      { structured: { summary: 'No obvious issue.', findings: [], residual_risks: [] } },
    ],
    verifierResults: [
      { structured: { verifier_status: 'FAIL', evidence_log: 'node test.js -> expected 42, got 0 (run 111)' } },
      { structured: { verifier_status: 'FAIL', evidence_log: 'node test.js -> expected 42, got 0 (run 222)' } },
    ],
  })
  harness.addSolverOutput('Attempt one.')
  harness.solverTurnEnd()
  await waitFor(() => harness.followups.length === 1)
  harness.addSolverOutput('Attempt two.')
  harness.solverTurnEnd()
  await waitFor(() => harness.store.getTask('root').deepDive?.stage === 'circuit-broken')

  const task = harness.store.getTask('root')
  assert.equal(task.status, 'failed')
  assert.equal(task.deepDive.rounds.length, 2)
  assert.equal(task.deepDive.report.breaker_reason, 'repeated-verifier-failure')
  assert.equal(task.deepDive.report.converged, false)
  assert.equal(harness.followups.length, 1)
})

test('deep-dive retries a role that fails to return structured output', async () => {
  const harness = await makeHarness({
    retries: 1,
    criticResults: [
      { text: 'plain text with no structured call' },
      { structured: { summary: 'Retry succeeded.', findings: [], residual_risks: [] } },
    ],
    verifierResults: [
      { structured: { verifier_status: 'PASS', evidence_log: 'node verify.js -> pass' } },
    ],
    shellExits: [0],
  })
  harness.addSolverOutput('Proposed fix.')
  harness.solverTurnEnd()
  await waitFor(() => harness.store.getTask('root').deepDive?.stage === 'done')
  const task = harness.store.getTask('root')
  assert.equal(task.deepDive.report.converged, true)
  assert.deepEqual(harness.activations.map(spec => spec.name), ['critic-r1', 'critic-r1-1', 'verifier-r1'])
  // failed analysis attempt usage is still accounted for (child usage is 30 each)
  assert.equal(task.deepDive.usage.critic.totalTokens, 60)
})

test('deep-dive cancel aborts and disposes an in-flight evaluation without overwriting cancellation', async () => {
  const pendingCritic = { pending: true, structured: { summary: '', findings: [], residual_risks: [] } }
  const harness = await makeHarness({ criticResults: [pendingCritic] })
  harness.addSolverOutput('Proposed fix.')
  harness.solverTurnEnd()
  await waitFor(() => harness.activations.length === 1 && harness.store.getTask('root').deepDive?.stage === 'criticizing')
  const task = harness.store.getTask('root')
  await harness.coordinator.cancel(task)
  assert.equal(harness.activations[0].signal.aborted, true)
  assert.equal(harness.disposed.length, 1)
  assert.equal(harness.store.getTask('root').deepDive.stage, 'cancelled')
  harness.activationHandles[0].resolveResult({ stopReason: 'aborted', output: [] })
  await new Promise(resolve => setTimeout(resolve, 20))
  const after = harness.store.getTask('root')
  assert.equal(after.deepDive.stage, 'cancelled')
  assert.equal(after.status, 'running')
  assert.equal(harness.followups.length, 0)
})

test('deep-dive verifyNow runs the objective command without injecting or changing the loop state', async () => {
  const harness = await makeHarness({ shellExits: [1, 0] })
  const first = await harness.coordinator.verifyNow('root')
  assert.equal(first.passed, false)
  assert.equal(first.exitCode, 1)
  assert.match(first.output, /stderr-1/)
  let task = harness.store.getTask('root')
  assert.equal(task.verify.state, 'failed')
  assert.equal(task.status, 'running')
  assert.equal(task.deepDive.stage, 'solving')
  assert.equal(harness.followups.length, 0)

  const second = await harness.coordinator.verifyNow('root')
  assert.equal(second.passed, true)
  assert.equal(second.exitCode, 0)
  task = harness.store.getTask('root')
  assert.equal(task.verify.state, 'passed')
  assert.equal(task.status, 'running')
  assert.equal(task.deepDive.stage, 'solving')
  assert.equal(harness.followups.length, 0)
  assert.equal(harness.activations.length, 0)
  assert.equal(harness.shellCalls.length, 2)
})

test('deep-dive verifyNow rejects while an evaluation is in flight', async () => {
  const pendingCritic = { pending: true, structured: { summary: '', findings: [], residual_risks: [] } }
  const harness = await makeHarness({ criticResults: [pendingCritic] })
  harness.addSolverOutput('Proposed fix.')
  harness.solverTurnEnd()
  await waitFor(() => harness.activations.length === 1 && harness.store.getTask('root').deepDive?.stage === 'criticizing')
  await assert.rejects(() => harness.coordinator.verifyNow('root'), /deep-dive evaluation to finish/)
  harness.coordinator.dispose()
  harness.activationHandles[0].resolveResult({ stopReason: 'aborted', output: [] })
})

test('deep-dive log similarity and best-round helpers behave deterministically', () => {
  const { logsHighlySimilar, chooseBestRound, buildReport, sumUsageFromEvents, parseSolverAnswer } = DEEP_DIVE_TEST
  assert.equal(
    parseSolverAnswer('```json\n{"hypothesis":"Cache race in set()","change_summary":"added lock","evidence":"test fails before fix","uncertainties":"none"}\n```'),
    'Cache race in set()\n\nEvidence: test fails before fix\nUncertainties: none',
  )
  assert.equal(parseSolverAnswer('plain hypothesis without JSON'), 'plain hypothesis without JSON')
  assert.equal(logsHighlySimilar('Error 123 at 0xdeadbeef\nline 4', 'Error 999 at 0xfeedface\nline 7'), true)
  assert.equal(logsHighlySimilar('expected 42, got 0', 'timeout while running integration suite'), false)
  assert.equal(logsHighlySimilar('', ''), true)
  const rounds = [
    { round: 1, verifier_status: 'PASS', critic_findings: [{ severity: 'high', counter_example: 'x' }], residual_risks: [], hypothesis: 'one', patch_diff: 'diff1', changes_summary: 'a', evidence_log: 'ev1' },
    { round: 2, verifier_status: 'FAIL', critic_findings: [], residual_risks: [], hypothesis: 'two', patch_diff: 'diff2', changes_summary: 'b', evidence_log: 'ev2' },
  ]
  assert.equal(chooseBestRound(rounds).round, 2)
  const report = buildReport({ rounds, converged: false, breakerReason: 'repeated-verifier-failure', error: 'stopped' })
  assert.equal(report.circuit_broken, true)
  assert.equal(report.breaker_reason, 'repeated-verifier-failure')
  assert.match(report.uncovered_risks, /Circuit breaker/)
  const usage = sumUsageFromEvents([
    { type: 'assistant/message', data: { usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } },
    { type: 'assistant/message', data: { usage: { inputTokens: 2, outputTokens: 3, cacheReadTokens: 4 } } },
    { type: 'turn/end', data: {} },
  ])
  assert.equal(usage.inputTokens, 12)
  assert.equal(usage.outputTokens, 8)
  assert.equal(usage.cacheReadTokens, 4)
  assert.equal(usage.totalTokens, 24)
})
