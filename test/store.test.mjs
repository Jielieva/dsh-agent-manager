import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTaskStore } from '../lib/store.js'

async function tempDir(prefix) {
  return fs.mkdtemp(path.join(tmpdir(), prefix))
}

test('task store persists tasks and snapshots', async () => {
  const dir = await tempDir('am-store-')
  const store = createTaskStore({ dir })
  await store.load()
  assert.equal(store.listTasks().length, 0)

  store.createTask({
    id: 'session-1', sessionId: 'session-1', title: 'Fix tests', goal: 'Fix tests',
    cwd: dir, status: 'running', verifyCommand: 'npm test', autoVerify: true,
    maxAttempts: 3, verify: { state: 'idle', attempts: 0, maxAttempts: 3 },
  })
  store.updateTask('session-1', { status: 'completed' })
  store.updateVerify('session-1', { state: 'passed', attempts: 0, lastExitCode: 0, lastOutput: 'ok' })
  assert.equal(store.setSnapshot('session-1', path.join(dir, 'a.txt'), { before: 'old', existed: true }), true)
  assert.equal(store.setSnapshot('session-1', path.join(dir, 'a.txt'), { before: 'other', existed: true }), false)
  assert.equal(store.setSnapshot('session-1', path.join(dir, 'b.txt'), { before: null, existed: false }), true)
  await store.flush()

  const reopened = createTaskStore({ dir })
  await reopened.load()
  const task = reopened.getTask('session-1')
  assert.equal(task.title, 'Fix tests')
  assert.equal(task.status, 'completed')
  assert.equal(task.verify.state, 'passed')
  assert.equal(reopened.getSnapshots('session-1')[path.join(dir, 'a.txt')].before, 'old')
  assert.equal(reopened.clearSnapshots('session-1'), 2)
  assert.deepEqual(reopened.getSnapshots('session-1'), {})

  reopened.removeTask('session-1')
  assert.equal(reopened.hasTask('session-1'), false)
  await reopened.dispose()
  await store.dispose()
})

test('snapshot size limits are enforced', async () => {
  const dir = await tempDir('am-store-limit-')
  const store = createTaskStore({
    dir,
    limits: { snapshotMaxFileBytes: 8, snapshotMaxTotalBytes: 12 },
  })
  await store.load()
  store.createTask({ id: 's1', sessionId: 's1', title: 't', goal: 'g', cwd: dir, status: 'running' })
  assert.equal(store.setSnapshot('s1', '/x/large.txt', { before: '123456789', existed: true }), false)
  assert.equal(store.setSnapshot('s1', '/x/a.txt', { before: '12345678', existed: true }), true)
  assert.equal(store.setSnapshot('s1', '/x/b.txt', { before: '1234', existed: true }), true)
  assert.equal(store.setSnapshot('s1', '/x/c.txt', { before: 'x', existed: true }), false)
  await store.dispose()
})

test('multiple API profiles persist, update, delete, and clamp capacities', async () => {
  const dir = await tempDir('am-store-api-')
  const store = createTaskStore({ dir })
  await store.load()
  const first = store.saveApiProfile({
    name: 'DeepSeek',
    baseURL: ' https://api.example.com/v1 ',
    model: ' mock-model ',
    apiKey: ' secret-key ',
    contextWindow: 1,
    maxTokens: 999999,
  })
  assert.match(first.id, /^api-/)
  assert.equal(first.name, 'DeepSeek')
  assert.equal(first.baseURL, 'https://api.example.com/v1')
  assert.equal(first.model, 'mock-model')
  assert.equal(first.apiKey, 'secret-key')
  assert.equal(first.contextWindow, 1024)
  assert.equal(first.maxTokens, 200000)

  const second = store.saveApiProfile({
    name: 'Local',
    baseURL: 'http://127.0.0.1:1234/v1',
    model: 'local-model',
  })
  assert.notEqual(second.id, first.id)
  assert.equal(store.listApiProfiles().length, 2)

  const updated = store.saveApiProfile({ id: first.id, model: 'mock-model-2' })
  assert.equal(updated.id, first.id)
  assert.equal(updated.name, 'DeepSeek')
  assert.equal(updated.baseURL, 'https://api.example.com/v1')
  assert.equal(updated.apiKey, 'secret-key')
  assert.equal(updated.model, 'mock-model-2')
  assert.throws(() => store.saveApiProfile({ id: 'missing', model: 'x' }), /not found/i)
  await store.flush()

  const reopened = createTaskStore({ dir })
  await reopened.load()
  const loaded = reopened.listApiProfiles()
  assert.equal(loaded.length, 2)
  assert.equal(loaded[0].apiKey, 'secret-key')
  assert.equal(loaded[0].model, 'mock-model-2')
  assert.equal(reopened.deleteApiProfile(second.id), true)
  assert.equal(reopened.deleteApiProfile('missing'), false)
  assert.equal(reopened.listApiProfiles().length, 1)
  await store.dispose()
  await reopened.dispose()
})

test('legacy single-API state migrates to one legacy profile', async () => {
  const dir = await tempDir('am-store-api-legacy-')
  await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify({
    version: 1,
    tasks: {},
    snapshots: {},
    api: {
      baseURL: 'https://legacy.example/v1', apiKey: 'legacy-key', model: 'legacy-model',
      contextWindow: 65536, maxTokens: 4096,
    },
  }), 'utf8')
  const store = createTaskStore({ dir })
  await store.load()
  const profiles = store.listApiProfiles()
  assert.equal(profiles.length, 1)
  assert.equal(profiles[0].id, 'legacy')
  assert.equal(profiles[0].baseURL, 'https://legacy.example/v1')
  assert.equal(profiles[0].apiKey, 'legacy-key')
  await store.dispose()
})

test('tasks store multiple agents and resolve worker sessions', async () => {
  const dir = await tempDir('am-store-team-')
  const store = createTaskStore({ dir })
  await store.load()
  store.createTask({
    id: 'root', sessionId: 'root', title: 'Team task', goal: 'Build it', cwd: dir,
    status: 'running',
    agents: [
      { name: 'lead', role: 'Coordinate the team', provider: 'p', model: 'm' },
      { name: 'worker-1', role: 'Research the code', provider: 'agent-manager-api-x', model: 'm2', sessionId: 'child-1', state: 'running' },
    ],
  })
  const task = store.getTask('root')
  assert.equal(task.agents.length, 2)
  assert.equal(task.agents[0].isLead, true)
  assert.equal(task.agents[0].sessionId, 'root')
  assert.equal(task.agents[1].isLead, false)
  assert.equal(task.agents[1].sessionId, 'child-1')
  assert.equal(store.findTaskByAgentSession('root').id, 'root')
  assert.equal(store.findTaskByAgentSession('child-1').id, 'root')
  assert.equal(store.findTaskByAgentSession('missing'), undefined)

  const updated = store.updateTaskAgent('root', 1, { state: 'completed', error: null, teamTaskId: '7' })
  assert.equal(updated.agents[1].state, 'completed')
  assert.equal(updated.agents[1].teamTaskId, '7')
  assert.equal(updated.agents[1].role, 'Research the code')
  assert.equal(updated.agents[1].sessionId, 'child-1')

  store.updateTask('root', { status: 'completed' })
  assert.equal(store.getTask('root').agents[0].state, 'completed')
  await store.dispose()
})

test('deep-dive task state normalizes structured handoff rounds, report, and usage', async () => {
  const dir = await tempDir('am-store-deep-')
  const store = createTaskStore({ dir })
  await store.load()
  store.createTask({
    id: 'dd', sessionId: 'dd', title: 'Deep dive', goal: 'Fix a race', repro: 'Run test',
    mode: 'deep-dive', cwd: dir, status: 'running',
    agents: [{ name: 'solver' }, { name: 'critic' }, { name: 'verifier' }],
    deepDive: { max_rounds: 3, round: 0, stage: 'solving', rounds: [] },
  })
  assert.equal(store.getTask('dd').deepDive.max_rounds, 3)
  const updated = store.setDeepDive('dd', {
    ...store.getTask('dd').deepDive,
    round: 1,
    stage: 'circuit-broken',
    rounds: [{
      round: 1,
      hypothesis: 'Cache invalidation race',
      patch_diff: '+ lock',
      critic_findings: [
        { severity: 'high', counter_example: 'two writers interleave' },
        { severity: 'bogus', counter_example: 'dropped severity is normalized' },
      ],
      verifier_status: 'FAIL',
      evidence_log: 'test failed: expected 1 got 2',
      residual_risks: ['watchdog missing'],
      round_usage: { solver: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
      verdict: 'circuit-broken',
    }],
    report: {
      converged: false, circuit_broken: true, breaker_reason: 'max-rounds',
      best_round: 1, rounds: 1, final_solution: 'Cache invalidation race',
      change_summary: 'lock added', patch_diff: '+ lock',
      verified_boundaries: 'none', uncovered_risks: 'residual risk',
    },
    usage: { solver: { totalTokens: 15 }, total: { totalTokens: 15 } },
    error: 'breaker',
  })
  const task = updated
  assert.equal(task.mode, 'deep-dive')
  assert.equal(task.repro, 'Run test')
  assert.equal(task.deepDive.stage, 'circuit-broken')
  assert.equal(task.deepDive.rounds[0].hypothesis, 'Cache invalidation race')
  assert.equal(task.deepDive.rounds[0].critic_findings[0].severity, 'high')
  assert.equal(task.deepDive.rounds[0].critic_findings[0].counter_example, 'two writers interleave')
  assert.equal(task.deepDive.rounds[0].critic_findings[1].severity, 'medium')
  assert.equal(task.deepDive.rounds[0].verifier_status, 'FAIL')
  assert.equal(task.deepDive.rounds[0].verdict, 'circuit-broken')
  assert.equal(task.deepDive.rounds[0].round_usage.solver.totalTokens, 15)
  assert.equal(task.deepDive.report.converged, false)
  assert.equal(task.deepDive.report.circuit_broken, true)
  assert.equal(task.deepDive.report.breaker_reason, 'max-rounds')
  assert.equal(task.deepDive.report.final_solution, 'Cache invalidation race')
  assert.equal(task.deepDive.usage.total.totalTokens, 15)

  store.updateTask('dd', { status: 'failed', error: 'breaker' })
  assert.equal(store.getTask('dd').agents[0].state, 'failed')
  await store.flush()
  const reopened = createTaskStore({ dir })
  await reopened.load()
  const persisted = reopened.getTask('dd')
  assert.equal(persisted.deepDive.rounds.length, 1)
  assert.equal(persisted.deepDive.report.uncovered_risks, 'residual risk')
  assert.equal(persisted.deepDive.rounds[0].evidence_log, 'test failed: expected 1 got 2')
  await store.dispose()
  await reopened.dispose()
})

test('a corrupt state file is backed up and replaced with an empty state', async () => {
  const dir = await tempDir('am-store-bad-')
  await fs.writeFile(path.join(dir, 'state.json'), '{ not json', 'utf8')
  const store = createTaskStore({ dir })
  await store.load()
  assert.equal(store.listTasks().length, 0)
  const files = await fs.readdir(dir)
  assert.ok(files.some(name => name.startsWith('state.json.bad-')))
  await store.dispose()
})

test('swarm task state normalizes tracks, board protocol, acks, report, and usage', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-store-swarm-'))
  const store = createTaskStore({ dir })
  await store.load()
  const now = Date.now()
  store.createTask({
    id: 'sw', sessionId: 'sw', title: 'Swarm', goal: 'Build it', cwd: dir, mode: 'swarm',
    status: 'running', verifyCommand: 'node verify.js',
    agents: [{ name: 'coordinator', isLead: true }, { name: 'verifier' }],
    swarm: {
      stage: 'partial_success', plan_attempts: 1, max_plan_attempts: 2, max_concurrency: 2, max_workers: 12,
      use_worktree: true, summary: 'split', verification_focus: 'verify', worker_role: 'worker role',
      worker_model: { provider: 'p', model: 'm', apiProfileId: 'a', apiProfileName: 'A' },
      workers: [{ name: 'worker-auth', goal: 'a', file_scope: ['a.ts'], status: 'done', session_id: 'c1', changed_files: ['a.ts'], blockers: [], interface_changes: ['AuthToken'], last_read_id: 'msg_1', usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } }],
      board: [{ id: 'msg_1', ts: 100, from: 'worker-auth', to: '@all', topic: 'interface_change', summary: 'changed', affected_symbols: ['AuthToken'], ref_files: ['a.ts'], requires_ack: true, extra: 'dropped' }],
      board_acks: { msg_1: ['worker-ui'] },
      verifier: { status: 'failed', summary: 'fail', evidence_log: 'log', unresolved_issues: ['bad'], usage: { totalTokens: 9 } },
      report: { passed: false, conclusion: 'PARTIAL', summary: 's', verified_boundaries: 'v', unresolved_issues: ['u'], board_highlights: [{ id: 'msg_1', ts: 100, from: 'worker-auth', to: '@all', topic: 'interface_change', summary: 'changed', affected_symbols: [], ref_files: [], requires_ack: true }], worker_summaries: [{ name: 'worker-auth', status: 'done', files: ['a.ts'], duration_ms: 5, tokens: 3 }], total_duration_ms: 10, usage: { totalTokens: 12 }, generated_at: now },
      conflict: { worker: 'worker-ui', file: 'ui.ts', reason: 'main changed' },
      usage: { coordinator: { totalTokens: 1 }, workers: { totalTokens: 3 }, verifier: { totalTokens: 9 }, total: { totalTokens: 13 } },
      error: null,
    },
  })
  const task = store.getTask('sw')
  assert.equal(task.swarm.stage, 'partial_success')
  assert.equal(task.swarm.use_worktree, true)
  assert.equal(task.swarm.workers[0].status, 'done')
  assert.equal(task.swarm.workers[0].usage.totalTokens, 3)
  assert.deepEqual(task.swarm.board[0].requires_ack, true)
  assert.equal(task.swarm.board[0].extra, undefined)
  assert.deepEqual(task.swarm.board_acks.msg_1, ['worker-ui'])
  assert.equal(task.swarm.report.conclusion, 'PARTIAL')
  assert.equal(task.swarm.report.board_highlights[0].topic, 'interface_change')
  assert.equal(task.swarm.conflict.file, 'ui.ts')
  assert.equal(task.swarm.usage.total.totalTokens, 13)
  assert.equal(task.swarm.verifier.status, 'failed')
  const updated = store.setSwarm('sw', { ...task.swarm, stage: 'passed' })
  assert.equal(updated.swarm.stage, 'passed')
  await store.flush()
  const reloaded = createTaskStore({ dir })
  await reloaded.load()
  assert.equal(reloaded.getTask('sw').swarm.stage, 'passed')
})
