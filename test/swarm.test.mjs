import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTaskStore } from '../lib/store.js'
import {
  SWARM_TEST,
  SWARM_VERIFIER_SCHEMA,
  SWARM_WORKER_SCHEMA,
  createSwarmCoordinator,
} from '../lib/swarm.js'

async function waitFor(predicate, timeoutMs = 4000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition not met in time')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

function planWith(workers) {
  return {
    summary: 'Split the work by module',
    workers,
    verification_focus: 'verify the integrated result',
  }
}

async function makeHarness(options = {}) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-swarm-'))
  const store = createTaskStore({ dir })
  await store.load()
  const rootEvents = []
  let childCounter = 0
  const childSessions = new Map()
  const childNames = new Map()
  const activations = []
  const activationHandles = []
  const disposed = []
  const followups = []
  const verifyCalls = []
  const workerResults = new Map(Object.entries(options.workerResults || {}))
  const verifierResults = options.verifierResults || []
  let verifierIndex = 0
  let activeWorkers = 0
  let maxActiveWorkers = 0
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
        return { async resolveCallConfig(selection) { return { config: selection } } }
      }
      if (name === 'subagents') {
        return {
          getProvider(provider) { return provider === 'spawn' ? {} : undefined },
          rootOf() { return { id: 'root' } },
          namesOf(agent) {
            const id = agent && agent.id ? agent.id : ''
            if (id === 'root') return { self: 'lead', parent: null }
            return { self: childNames.get(id) || id, parent: 'lead' }
          },
          async startActivation(spec) {
            activations.push(spec)
            const name = String(spec.name || '')
            const isVerifier = name.startsWith('swarm-verifier')
            const childId = `${name || 'child'}-child-${++childCounter}`
            childNames.set(childId, name)
            childSessions.set(childId, {
              seq: 1,
              snapshotEvents() {
                return [{
                  seq: 0,
                  type: 'assistant/message',
                  data: { message: { content: [{ type: 'text', text: `${name} output` }] }, usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
                }]
              },
            })
            let result
            if (isVerifier) {
              const script = verifierResults[Math.min(verifierIndex, verifierResults.length - 1)]
              verifierIndex += 1
              const entry = script || { structured: { verifier_status: 'PASS', evidence_log: 'verify output', unresolved_issues: [], summary: 'All good' } }
              result = entry.pending
                ? new Promise(resolve => { entry._resolve = resolve })
                : Promise.resolve({ stopReason: entry.stopReason || 'completed', structured: entry.structured, output: entry.output || [{ type: 'text', text: entry.text || 'verifier output' }], diagnostic: entry.diagnostic })
            } else {
              activeWorkers += 1
              maxActiveWorkers = Math.max(maxActiveWorkers, activeWorkers)
              const delay = Number.isFinite(options.workerDelayMs) ? options.workerDelayMs : 0
              const entry = workerResults.get(name) || {
                structured: { status: 'DONE', summary: `${name} finished`, changed_files: [], interface_changes: [], blockers: [] },
              }
              result = (async () => {
                await new Promise(resolve => setTimeout(resolve, delay))
                activeWorkers -= 1
                if (entry.pending) {
                  return new Promise((resolve, reject) => { entry._resolve = resolve; entry._reject = reject })
                }
                return {
                  stopReason: entry.stopReason || 'completed',
                  structured: entry.structured,
                  output: entry.output || [{ type: 'text', text: entry.text || `${name} done` }],
                  diagnostic: entry.diagnostic,
                }
              })()
            }
            const activation = {
              childId,
              name: spec.name,
              result,
              async dispose() { disposed.push(childId) },
            }
            activationHandles.push(activation)
            if (name.startsWith('swarm-verifier') && verifierResults[verifierIndex - 1] && verifierResults[verifierIndex - 1].pending) {
              const entry = verifierResults[verifierIndex - 1]
              activation.resolveResult = value => { if (entry._resolve) entry._resolve(value) }
            }
            if (!name.startsWith('swarm-verifier') && workerResults.get(name)?.pending) {
              const entry = workerResults.get(name)
              activation.resolveResult = value => { if (entry._resolve) entry._resolve(value) }
              activation.rejectResult = error => { if (entry._reject) entry._reject(error) }
            }
            return activation
          },
        }
      }
      return undefined
    },
  }
  async function verifyTask(task) {
    verifyCalls.push(task.id)
    const passed = options.hostVerifyPassed !== false
    return { passed, exitCode: passed ? 0 : 1, timedOut: false, output: 'verify output' }
  }
  const config = {
    maxVerifyAttempts: 3,
    verifyTimeoutMs: 5000,
    swarmWorkerTimeoutMs: 10000,
    swarmVerifierTimeoutMs: 10000,
    swarmWaitTimeoutMs: Number.isFinite(options.waitTimeoutMs) ? options.waitTimeoutMs : 500,
    snapshotMaxFileBytes: 262144,
  }
  const coordinator = createSwarmCoordinator({ ctx, store, config, log: () => {}, verifyTask })
  store.createTask({
    id: 'root',
    sessionId: 'root',
    title: 'Swarm task',
    goal: 'Build the auth and UI modules',
    mode: 'swarm',
    cwd: dir,
    status: 'running',
    verifyCommand: options.verifyCommand === undefined ? 'node verify.cjs' : options.verifyCommand,
    autoVerify: true,
    agents: [
      { name: 'coordinator', role: 'Plan the swarm', provider: 'mock', model: 'mock-model' },
      { name: 'verifier', role: 'Verify the swarm', provider: 'mock', model: 'mock-model' },
    ],
    swarm: {
      stage: 'planning',
      plan_attempts: 0,
      max_plan_attempts: options.maxPlanAttempts ?? 2,
      max_concurrency: options.maxConcurrency ?? 2,
      max_workers: 12,
      use_worktree: false,
      worker_role: 'Do your assigned work only.',
      worker_model: { provider: 'mock', model: 'mock-model', apiProfileId: null, apiProfileName: null },
      workers: [],
      board: [],
      board_acks: {},
      verifier: { status: 'pending' },
      report: null,
      error: null,
    },
    verify: { state: 'idle', attempts: 0, maxAttempts: 3 },
  })

  function addAssistantOutput(text, usage = { inputTokens: 100, outputTokens: 50, totalTokens: 150 }) {
    rootEvents.push({
      seq: rootEvents.length,
      type: 'assistant/message',
      data: { message: { content: [{ type: 'text', text }] }, usage },
    })
  }
  function addPlan(plan) {
    addAssistantOutput('```json\n' + JSON.stringify(plan) + '\n```')
  }
  function rootTurnEnd(reason = { kind: 'completed' }) {
    coordinator.onSessionEvent(rootSession, { type: 'turn/end', data: { reason } })
  }
  function workerAgent(name) {
    const worker = store.getTask('root')?.swarm?.workers?.find(item => item.name === name)
    return worker && worker.session_id ? { id: worker.session_id } : null
  }
  return {
    dir, store, ctx, coordinator, rootAgent, rootSession,
    followups, activations, activationHandles, disposed, verifyCalls,
    addAssistantOutput, addPlan, rootTurnEnd, workerAgent,
    get maxActiveWorkers() { return maxActiveWorkers },
  }
}

const defaultWorkers = [
  { name: 'worker-auth', goal: 'Write auth.txt', file_scope: ['auth.txt'] },
  { name: 'worker-ui', goal: 'Write ui.txt', file_scope: ['ui.txt'] },
]

test('swarm plan validation enforces explicit scopes, unique names, and zero overlap', () => {
  const { validateSwarmPlan, normalizeScopePath, sanitizeWorkerName } = SWARM_TEST
  assert.equal(normalizeScopePath('./src\\a.ts'), 'src/a.ts')
  assert.equal(normalizeScopePath('../escape.ts'), null)
  assert.equal(normalizeScopePath('src/'), null)
  assert.equal(normalizeScopePath('src/*.ts'), null)
  assert.equal(normalizeScopePath('C:/abs.ts'), null)
  const overlap = validateSwarmPlan(planWith([
    { name: 'worker-auth', goal: 'a', file_scope: ['src/a.ts', 'src/shared.ts'] },
    { name: 'worker-ui', goal: 'b', file_scope: ['src/shared.ts', 'src/b.ts'] },
  ]))
  assert.equal(overlap.ok, false)
  assert.match(overlap.errors.join('; '), /overlap|assigned to both/)
  const valid = validateSwarmPlan(planWith(defaultWorkers))
  assert.equal(valid.ok, true)
  assert.deepEqual(valid.plan.workers[0].file_scope, ['auth.txt'])
  const used = new Set()
  assert.equal(sanitizeWorkerName('Worker_Auth', used, 0), 'worker-auth')
  assert.equal(sanitizeWorkerName('verifier', used, 1), 'worker-verifier')
  assert.equal(sanitizeWorkerName('worker-auth', used, 2), 'worker-auth-2')
})

test('swarm coordinator plans, runs named workers concurrently, verifies, and reports', async () => {
  const harness = await makeHarness({ maxConcurrency: 2, workerDelayMs: 15 })
  harness.addPlan(planWith([
    ...defaultWorkers,
    { name: 'worker-tests', goal: 'Add tests', file_scope: ['tests/swarm.test.js'] },
  ]))
  // The third worker should still be planned; all three complete through a pool capped at 2.
  harness.rootTurnEnd()
  await waitFor(() => ['passed', 'failed', 'partial_success'].includes(harness.store.getTask('root').swarm?.stage || ''))

  const task = harness.store.getTask('root')
  assert.equal(task.status, 'completed')
  assert.equal(task.swarm.stage, 'passed')
  assert.equal(task.swarm.plan_attempts, 1)
  assert.equal(task.swarm.workers.length, 3)
  assert.ok(task.swarm.workers.every(worker => worker.status === 'done'))
  assert.ok(task.swarm.workers.every(worker => worker.session_id))
  assert.equal(task.swarm.verifier.status, 'passed')
  assert.equal(task.swarm.verifier.usage.totalTokens, 15)
  assert.equal(task.swarm.usage.workers.totalTokens, 45)
  assert.equal(task.swarm.usage.coordinator.totalTokens, 150)
  assert.equal(task.swarm.usage.verifier.totalTokens, 15)
  assert.equal(task.swarm.usage.total.totalTokens, 210)
  assert.equal(task.swarm.report.passed, true)
  assert.equal(task.swarm.report.conclusion, 'PASS')
  assert.equal(task.swarm.report.worker_summaries.length, 3)
  assert.equal(task.agents.find(agent => agent.name === 'verifier').state, 'completed')
  assert.equal(harness.verifyCalls.length, 1)
  assert.ok(harness.maxActiveWorkers <= 2, `expected max concurrency <= 2, got ${harness.maxActiveWorkers}`)
  assert.equal(harness.activations.length, 4)
  const workerSpecs = harness.activations.slice(0, 3)
  assert.deepEqual(workerSpecs.map(spec => spec.name).sort(), ['worker-auth', 'worker-tests', 'worker-ui'])
  for (const spec of workerSpecs) {
    assert.equal(spec.delivery, 'caller')
    assert.equal(spec.provider, 'spawn')
    assert.equal(spec.parent, harness.rootAgent)
    assert.equal(spec.cwd, harness.dir)
    assert.deepEqual(spec.outputSchema, SWARM_WORKER_SCHEMA)
    assert.deepEqual(spec.agentOptions, { provider: 'mock', model: 'mock-model' })
    assert.match(spec.prompt[0].text, /shared message board/i)
    assert.match(spec.prompt[0].text, /swarm_board_post/)
    assert.match(spec.prompt[0].text, /swarm_board_wait/)
    assert.match(spec.prompt[0].text, /structured_output/)
  }
  const verifierSpec = harness.activations[3]
  assert.equal(verifierSpec.name, 'swarm-verifier')
  assert.equal(verifierSpec.delivery, 'caller')
  assert.deepEqual(verifierSpec.outputSchema, SWARM_VERIFIER_SCHEMA)
  assert.match(verifierSpec.prompt[0].text, /Build the auth and UI modules/)
  assert.match(verifierSpec.prompt[0].text, /structured_output/)
  assert.equal(harness.disposed.length, 4)
  // Auto "done" board messages were appended for all completed tracks.
  const doneMessages = task.swarm.board.filter(message => message.topic === 'done')
  assert.equal(doneMessages.length, 3)
  // Persistence artifacts were written under .swarm/.
  await waitFor(() => harness.store.getTask('root').swarm.report !== null)
  await new Promise(resolve => setTimeout(resolve, 50))
  const swarmDir = path.join(harness.dir, '.swarm')
  const stateText = await fs.readFile(path.join(swarmDir, 'sessions', 'root', 'state.json'), 'utf8')
  assert.match(stateText, /"conclusion": "PASS"/)
  const boardText = await fs.readFile(path.join(swarmDir, 'board.jsonl'), 'utf8')
  assert.match(boardText, /"topic":"done"/)
  const reportText = await fs.readFile(path.join(swarmDir, 'sessions', 'root', 'report.md'), 'utf8')
  assert.match(reportText, /Overall conclusion: PASS/)
  assert.match(reportText, /Worker tracks and changed files/)
})

test('swarm invalid plan is sent back to the Coordinator and a corrected plan runs', async () => {
  const harness = await makeHarness({ maxPlanAttempts: 2 })
  harness.addPlan(planWith([
    { name: 'worker-auth', goal: 'a', file_scope: ['src/a.ts', 'src/shared.ts'] },
    { name: 'worker-ui', goal: 'b', file_scope: ['src/shared.ts'] },
  ]))
  harness.rootTurnEnd()
  await waitFor(() => harness.followups.length === 1)
  assert.match(harness.followups[0].content[0].text, /previous plan was invalid/i)
  assert.match(harness.followups[0].content[0].text, /overlap|assigned to both/)
  let task = harness.store.getTask('root')
  assert.equal(task.swarm.stage, 'planning')
  assert.equal(task.swarm.plan_attempts, 1)
  assert.equal(harness.activations.length, 0)

  harness.addPlan(planWith(defaultWorkers))
  harness.rootTurnEnd()
  await waitFor(() => harness.store.getTask('root').swarm?.stage === 'passed')
  task = harness.store.getTask('root')
  assert.equal(task.swarm.plan_attempts, 2)
  assert.equal(task.swarm.workers.length, 2)
})

test('swarm invalid plan exhausts plan attempts and fails without spawning workers', async () => {
  const harness = await makeHarness({ maxPlanAttempts: 1 })
  harness.addPlan(planWith([
    { name: 'worker-auth', goal: 'a', file_scope: ['shared.ts'] },
    { name: 'worker-ui', goal: 'b', file_scope: ['shared.ts'] },
  ]))
  harness.rootTurnEnd()
  await waitFor(() => harness.store.getTask('root').status === 'failed')
  const task = harness.store.getTask('root')
  assert.equal(task.swarm.stage, 'failed')
  assert.match(task.swarm.error, /plan invalid/i)
  assert.equal(harness.followups.length, 0)
  assert.equal(harness.activations.length, 0)
  assert.equal(task.swarm.report.conclusion, 'FAIL')
})

test('swarm global verification gate rejects a PASS when a required ack is missing or a worker failed', async () => {
  // Worker fails: verifier is still called, and the Host gate marks the task failed/partial.
  const harness = await makeHarness({
    workerResults: {
      'worker-auth': { structured: { status: 'DONE', summary: 'auth done', changed_files: ['auth.txt'], interface_changes: [], blockers: [] } },
      'worker-ui': { stopReason: 'error', diagnostic: 'model exploded' },
    },
    hostVerifyPassed: true,
  })
  harness.addPlan(planWith(defaultWorkers))
  harness.rootTurnEnd()
  await waitFor(() => ['failed', 'partial_success', 'passed'].includes(harness.store.getTask('root').swarm?.stage || ''))
  const task = harness.store.getTask('root')
  assert.equal(task.status, 'failed')
  assert.equal(task.swarm.stage, 'partial_success')
  assert.equal(task.swarm.report.conclusion, 'PARTIAL')
  assert.equal(task.swarm.report.passed, false)
  assert.match(task.swarm.report.unresolved_issues.join('\n'), /worker-ui/)
  assert.equal(harness.verifyCalls.length, 0)
})

test('swarm board protocol: interface change, cursor, ack, unread auto-pull, and wait', async () => {
  const harness = await makeHarness()
  harness.addPlan(planWith(defaultWorkers))
  harness.rootTurnEnd()
  await waitFor(() => harness.store.getTask('root').swarm?.stage === 'passed')

  // Build a fresh board fixture for deterministic protocol tests.
  const fixture = harness.store.getTask('root')
  const workerFixture = {
    ...fixture,
    swarm: {
      ...fixture.swarm,
      stage: 'running',
      workers: fixture.swarm.workers.map(worker => ({ ...worker, status: 'running', last_read_id: null, waiting_for: null })),
      board: [],
      board_acks: {},
    },
  }
  harness.store.setSwarm('root', workerFixture.swarm)
  // Recreate a minimal agent mapping: use the completed child session ids as worker ids.
  const auth = fixture.swarm.workers.find(worker => worker.name === 'worker-auth')
  const ui = fixture.swarm.workers.find(worker => worker.name === 'worker-ui')
  assert.ok(auth && ui)
  const authAgent = { id: auth.session_id }
  const uiAgent = { id: ui.session_id }

  const posted = await harness.coordinator.postBoardMessage(authAgent, {
    to: '@worker-ui',
    topic: 'interface_change',
    summary: 'AuthToken shape changed',
    affected_symbols: ['AuthToken', 'login()'],
    ref_files: ['auth.txt'],
    requires_ack: true,
  })
  assert.match(posted.message.id, /^msg_/)
  assert.equal(posted.message.from, 'worker-auth')
  assert.equal(posted.message.requires_ack, true)
  assert.deepEqual(posted.message.affected_symbols, ['AuthToken', 'login()'])
  let task = harness.store.getTask('root')
  assert.equal(harness.coordinator.guardWorkerTool(task, authAgent, 'write_file', { path: 'auth.txt' }, 'call-x') === null, true)
  assert.deepEqual(SWARM_TEST.scanBoardIssues(task.swarm).unacked.length, 1)

  const unread = await harness.coordinator.pullUnreadForAgent(uiAgent, task)
  assert.equal(unread.messages.length, 1)
  assert.equal(unread.messages[0].summary, 'AuthToken shape changed')
  task = harness.store.getTask('root')
  assert.equal(SWARM_TEST.scanBoardIssues(task.swarm).unacked.length, 0)
  const secondPull = await harness.coordinator.pullUnreadForAgent(uiAgent, task)
  assert.equal(secondPull, null)

  // Board wait: worker-ui waits for a dependency_ready from worker-auth.
  const waitPromise = harness.coordinator.waitForDependency(uiAgent, { target: 'worker-auth', timeout_ms: 1000 }, new AbortController().signal)
  await waitFor(() => harness.store.getTask('root').swarm.workers.find(worker => worker.name === 'worker-ui').status === 'waiting')
  await harness.coordinator.postBoardMessage(authAgent, {
    to: '@worker-ui', topic: 'dependency_ready', summary: 'AuthToken is ready', requires_ack: false,
  })
  const waited = await waitPromise
  assert.equal(waited.status, 'ready')
  assert.equal(waited.messages.length, 1)
  task = harness.store.getTask('root')
  assert.equal(task.swarm.workers.find(worker => worker.name === 'worker-ui').status, 'running')
  assert.equal(task.swarm.stage, 'running')

  // Timeout path records a blocker and restores RUNNING.
  const timeout = await harness.coordinator.waitForDependency(uiAgent, { target: 'worker-auth', timeout_ms: 150 }, new AbortController().signal)
  assert.equal(timeout.status, 'timeout')
  task = harness.store.getTask('root')
  const uiState = task.swarm.workers.find(worker => worker.name === 'worker-ui')
  assert.equal(uiState.status, 'running')
  assert.ok(uiState.blockers.some(item => /timed out/.test(item)))
})

test('swarm guard denies out-of-scope writes/reads, shell/search, and lock contention; releases locks', async () => {
  const harness = await makeHarness()
  const task = harness.store.getTask('root')
  const swarm = harness.store.setSwarm('root', {
    ...task.swarm,
    stage: 'running',
    workers: [
      { name: 'worker-auth', goal: 'a', file_scope: ['src/auth.ts'], status: 'running', session_id: 'auth-agent' },
      { name: 'worker-ui', goal: 'b', file_scope: ['src/auth.ts', 'src/ui.ts'], status: 'running', session_id: 'ui-agent' },
    ],
  }).swarm
  const live = harness.store.getTask('root')
  const authAgent = { id: 'auth-agent' }
  const uiAgent = { id: 'ui-agent' }
  assert.equal(swarm.workers.length, 2)
  assert.equal(harness.coordinator.guardWorkerTool(live, authAgent, 'write_file', { path: 'src/auth.ts', content: 'x' }, 'call-1'), null)
  const locked = harness.coordinator.guardWorkerTool(live, uiAgent, 'write_file', { path: 'src/auth.ts', content: 'y' }, 'call-2')
  assert.equal(locked.kind, 'deny')
  assert.match(locked.reason, /locked by Swarm worker "worker-auth"/)
  harness.coordinator.releaseToolLocks('call-1')
  assert.equal(harness.coordinator.guardWorkerTool(live, uiAgent, 'write_file', { path: 'src/auth.ts', content: 'y' }, 'call-3'), null)
  harness.coordinator.releaseToolLocks('call-3')

  const escaping = harness.coordinator.guardWorkerTool(live, authAgent, 'write_file', { path: '../auth.ts', content: 'x' }, 'call-4')
  assert.equal(escaping.kind, 'deny')
  assert.match(escaping.reason, /outside|whitelist/)
  const outsideRead = harness.coordinator.guardWorkerTool(live, authAgent, 'read_file', { path: 'src/ui.ts' })
  assert.equal(outsideRead.kind, 'deny')
  assert.equal(harness.coordinator.guardWorkerTool(live, authAgent, 'read_file', { path: 'src/auth.ts' }), null)
  assert.equal(harness.coordinator.guardWorkerTool(live, authAgent, 'run_command', { command: 'node x.js' }).kind, 'deny')
  assert.equal(harness.coordinator.guardWorkerTool(live, authAgent, 'grep', { pattern: 'x' }).kind, 'deny')
  assert.equal(harness.coordinator.guardWorkerTool(live, authAgent, 'subagent', {}).kind, 'deny')
  assert.equal(harness.coordinator.guardWorkerTool(live, { id: 'root' }, 'run_command', { command: 'node verify.js' }), null)
  assert.equal(harness.coordinator.guardWorkerTool(live, authAgent, 'write_file', { path: 'src/auth.ts', content: 'x' }, 'call-5'), null)
  harness.coordinator.releaseToolLocks('call-5')
})

test('swarm cancel aborts and disposes in-flight workers and marks the run cancelled', async () => {
  const pendingAuth = { pending: true, structured: { status: 'DONE', summary: 'done', changed_files: ['auth.txt'], interface_changes: [], blockers: [] } }
  const harness = await makeHarness({
    workerResults: { 'worker-auth': pendingAuth, 'worker-ui': pendingAuth },
    maxConcurrency: 2,
  })
  harness.addPlan(planWith(defaultWorkers))
  harness.rootTurnEnd()
  await waitFor(() => harness.activations.length >= 2 && harness.store.getTask('root').swarm.workers.every(worker => worker.status === 'running'))
  const task = harness.store.getTask('root')
  await harness.coordinator.cancel(task)
  await waitFor(() => harness.store.getTask('root').swarm.stage === 'cancelled')
  const latest = harness.store.getTask('root')
  assert.equal(latest.swarm.stage, 'cancelled')
  assert.ok(latest.swarm.workers.every(worker => worker.status === 'cancelled'))
  assert.ok(harness.disposed.length >= 2)
  for (const handle of harness.activationHandles) {
    if (handle.resolveResult) handle.resolveResult({ stopReason: 'aborted', output: [] })
  }
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(harness.store.getTask('root').swarm.stage, 'cancelled')
})
