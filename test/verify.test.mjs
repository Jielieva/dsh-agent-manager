import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTaskStore } from '../lib/store.js'
import { createVerifyManager } from '../lib/verify.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function makeHarness(exits = []) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-verify-'))
  const store = createTaskStore({ dir })
  await store.load()
  const session = { id: 'session-test', header: { cwd: dir } }
  const followups = []
  const agent = {
    id: 'session-test',
    status: 'idle',
    session,
    followup(message) { followups.push(message) },
    cancel() {},
  }
  const queue = exits.slice()
  let verifyCalls = 0
  const shell = {
    resolve(request) { return request },
    async execute(spec) {
      verifyCalls += 1
      const exitCode = queue.length > 0 ? queue.shift() : 0
      return {
        async result() {
          return {
            exitCode,
            signal: null,
            timedOut: false,
            aborted: false,
            timeoutMs: spec.timeoutMs,
            stdout: { text: `stdout-${exitCode}` },
            stderr: { text: exitCode === 0 ? '' : `boom-stderr-${exitCode}` },
          }
        },
      }
    },
  }
  const services = {
    agents: { get: id => (id === agent.id ? agent : undefined) },
    sessions: { get: id => (id === session.id ? session : undefined) },
    shell,
    sessionController: undefined,
  }
  const ctx = {
    get(name) { return services[name] },
  }
  const config = { maxVerifyAttempts: 3, verifyTimeoutMs: 5000, autoVerify: true }
  const manager = createVerifyManager({ ctx, store, config, log: () => {} })
  const taskId = 'session-test'
  store.createTask({
    id: taskId,
    sessionId: taskId,
    title: 'Test task',
    goal: 'Make verification pass',
    cwd: dir,
    status: 'running',
    verifyCommand: 'npm test',
    autoVerify: true,
    maxAttempts: 3,
    verify: { state: 'idle', attempts: 0, maxAttempts: 3 },
  })
  return {
    dir, store, manager, session, agent, followups, shell,
    taskId, exits: queue,
    verifyCalls: () => verifyCalls,
  }
}

test('failed verification injects an auto-verify message and stops after max retries', async () => {
  const harness = await makeHarness([2, 2, 2, 2])
  const { manager, store, followups, taskId } = harness

  const first = await manager.run(taskId, { manual: true })
  assert.equal(first.state, 'failed')
  assert.equal(first.attempts, 1)
  assert.equal(first.lastExitCode, 2)
  assert.match(first.lastOutput, /boom-stderr-2/)
  assert.equal(followups.length, 1)
  assert.equal(followups[0].role, 'user')
  assert.equal(followups[0].source.kind, 'agent-manager')
  assert.match(followups[0].content[0].text, /\[auto-verify\]/)
  assert.match(followups[0].content[0].text, /boom-stderr-2/)
  assert.equal(store.getTask(taskId).status, 'running')

  await manager.run(taskId, { manual: true })
  await manager.run(taskId, { manual: true })
  assert.equal(followups.length, 3)
  assert.equal(store.getTask(taskId).verify.state, 'failed')
  assert.equal(store.getTask(taskId).verify.attempts, 3)

  const final = await manager.run(taskId, { manual: true })
  assert.equal(final.state, 'exhausted')
  assert.equal(final.attempts, 3)
  assert.equal(followups.length, 3, 'no injection after exhaustion')
  assert.equal(store.getTask(taskId).status, 'failed')
  assert.equal(harness.verifyCalls(), 4)
})

test('passing verification completes the task and resets attempts', async () => {
  const harness = await makeHarness([0])
  const { manager, store, taskId, followups } = harness
  const state = await manager.run(taskId, { manual: true })
  assert.equal(state.state, 'passed')
  assert.equal(state.attempts, 0)
  assert.equal(store.getTask(taskId).status, 'completed')
  assert.equal(followups.length, 0)
})

test('a real user message resets attempts; verify injection does not', async () => {
  const harness = await makeHarness([2])
  const { manager, store, session, taskId } = harness
  await manager.run(taskId, { manual: true })
  assert.equal(store.getTask(taskId).verify.attempts, 1)
  assert.equal(store.getTask(taskId).verify.state, 'failed')

  manager.onSessionEvent(session, {
    type: 'user/message',
    data: { role: 'user', source: { kind: 'agent-manager', form: 'verify' }, content: [] },
  })
  assert.equal(store.getTask(taskId).verify.attempts, 1)

  manager.onSessionEvent(session, {
    type: 'user/message',
    data: { role: 'user', source: { kind: 'user' }, content: [] },
  })
  const reset = store.getTask(taskId)
  assert.equal(reset.verify.attempts, 0)
  assert.equal(reset.verify.state, 'idle')
  assert.equal(reset.status, 'running')
})

test('turn/end completed triggers verification, then repair, then completion', async () => {
  const harness = await makeHarness([2, 0])
  const { manager, store, session, followups, taskId } = harness

  manager.onSessionEvent(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await sleep(30)
  let task = store.getTask(taskId)
  assert.equal(task.verify.attempts, 1)
  assert.equal(task.verify.state, 'failed')
  assert.equal(followups.length, 1)

  manager.onSessionEvent(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await sleep(30)
  task = store.getTask(taskId)
  assert.equal(task.verify.state, 'passed')
  assert.equal(task.status, 'completed')
  assert.equal(followups.length, 1)
})

test('autoVerify off: turn/end skips verification and manual verify reports without repair', async () => {
  const harness = await makeHarness([2])
  const { manager, store, session, followups, taskId } = harness
  store.updateTask(taskId, { autoVerify: false })
  manager.onSessionEvent(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await sleep(30)
  assert.equal(harness.verifyCalls(), 0)
  assert.equal(store.getTask(taskId).status, 'completed')

  const state = await manager.run(taskId, { manual: true })
  assert.equal(state.state, 'failed')
  assert.equal(state.attempts, 0)
  assert.equal(followups.length, 0)
  assert.equal(store.getTask(taskId).status, 'failed')
})

test('dispose aborts an in-flight verification and sends no repair message', async () => {
  const harness = await makeHarness([])
  const { manager, store, taskId, followups, shell, agent, dir } = harness
  let release
  const gate = new Promise(resolve => { release = resolve })
  shell.execute = async spec => {
    await gate
    return {
      async result() {
        return {
          exitCode: 1, signal: null, timedOut: false, aborted: true, timeoutMs: spec.timeoutMs,
          stdout: { text: '' }, stderr: { text: 'killed' },
        }
      },
    }
  }
  const running = manager.run(taskId, { manual: true })
  await sleep(10)
  manager.dispose()
  release()
  const state = await running
  assert.equal(state.state, 'idle')
  assert.equal(followups.length, 0)
  assert.equal(agent.status, 'idle')
  assert.ok(dir)
})

test('auto verification waits while worker agents are busy', async () => {
  const harness = await makeHarness([0])
  const { manager, store, session, taskId } = harness
  manager.dispose()
  let busy = true
  const services = {
    agents: { get: id => (id === 'session-test' ? harness.agent : undefined) },
    sessions: { get: id => (id === 'session-test' ? harness.session : undefined) },
    shell: harness.shell,
  }
  const next = createVerifyManager({
    ctx: { get: name => services[name] },
    store,
    config: { maxVerifyAttempts: 3, verifyTimeoutMs: 5000, autoVerify: true },
    log: () => {},
    isTaskBusy: () => busy,
  })
  next.onSessionEvent(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await sleep(30)
  assert.equal(harness.verifyCalls(), 0)
  assert.equal(store.getTask(taskId).verify.state, 'idle')
  busy = false
  next.onSessionEvent(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await sleep(30)
  assert.equal(store.getTask(taskId).verify.state, 'passed')
  assert.equal(store.getTask(taskId).status, 'completed')
  next.dispose()
})

test('cancel aborts verification and calls sessionController.cancel', async () => {
  const harness = await makeHarness([])
  const { manager, store, taskId } = harness
  let cancelled = 0
  const originalGet = harness.agent
  const services = {
    agents: { get: id => (id === 'session-test' ? originalGet : undefined) },
    sessions: { get: () => harness.session },
    shell: harness.shell,
    sessionController: { cancel() { cancelled += 1 } },
  }
  manager.dispose()
  const next = createVerifyManager({
    ctx: { get: name => services[name] },
    store,
    config: { maxVerifyAttempts: 3, verifyTimeoutMs: 5000, autoVerify: true },
    log: () => {},
  })
  let release
  const gate = new Promise(resolve => { release = resolve })
  harness.shell.execute = async spec => {
    await gate
    return {
      async result() {
        return {
          exitCode: 1, signal: null, timedOut: false, aborted: true, timeoutMs: spec.timeoutMs,
          stdout: { text: '' }, stderr: { text: 'killed' },
        }
      },
    }
  }
  const started = next.run(taskId, { manual: true })
  await sleep(10)
  next.cancel(taskId)
  release()
  await started
  assert.equal(cancelled, 1)
  assert.equal(store.getTask(taskId).status, 'cancelled')
  assert.equal(store.getTask(taskId).verify.state, 'idle')
  next.dispose()
})
