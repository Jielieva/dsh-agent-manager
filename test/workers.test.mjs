import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTaskStore } from '../lib/store.js'
import { buildWorkerPrompt, createWorkerCoordinator } from '../lib/workers.js'

async function waitFor(predicate, timeoutMs = 1000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition not met in time')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function makeTeamTask() {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-workers-'))
  const store = createTaskStore({ dir })
  await store.load()
  store.createTask({
    id: 'root', sessionId: 'root', title: 'Team task', goal: 'Ship the feature', cwd: dir,
    status: 'running',
    agents: [
      { name: 'lead', role: 'Coordinate the team', provider: 'deepseek', model: 'deepseek-chat', state: 'running' },
      { name: 'worker-1', role: 'Research the codebase', provider: 'agent-manager-api-a', model: 'model-a', state: 'pending' },
    ],
  })
  return { dir, store }
}

function makeLeadAgent() {
  return {
    id: 'root',
    status: 'idle',
    session: { id: 'root', header: { cwd: 'C:/tmp' }, seq: 0, snapshotEvents() { return [] } },
    followups: [],
    followup(message) { this.followups.push(message) },
    model: { select() {} },
  }
}

test('worker prompt explains role, goal, and optional team task', () => {
  const prompt = buildWorkerPrompt('Ship the feature', 'Research the codebase', '11')
  assert.match(prompt, /specialist worker agent in a multi-agent team/)
  assert.match(prompt, /Ship the feature/)
  assert.match(prompt, /Research the codebase/)
  assert.match(prompt, /team task 11/)
  assert.match(prompt, /team lead receives your final answer automatically/)
  const noTeam = buildWorkerPrompt('Goal only', '')
  assert.doesNotMatch(noTeam, /team task/)
  assert.match(noTeam, /complete the part of the task you judge most useful/)
})

test('prepareTeam enables Team mode and creates one team task per worker', async () => {
  const { store } = await makeTeamTask()
  const leadAgent = makeLeadAgent()
  const enabled = []
  const created = []
  const ctx = {
    get(name) {
      if (name === 'agentTeams') {
        return {
          async setEnabled(agent, value) { enabled.push({ agent, value }) },
          async createTask(caller, request) { created.push({ caller, request }); return { id: '11', revision: 1 } },
        }
      }
      return undefined
    },
  }
  const coordinator = createWorkerCoordinator({ ctx, store, log: () => {} })
  await coordinator.prepareTeam(store.getTask('root'), leadAgent)
  assert.equal(enabled.length, 1)
  assert.equal(enabled[0].agent, leadAgent)
  assert.equal(enabled[0].value, true)
  assert.equal(created.length, 1)
  assert.equal(created[0].caller, leadAgent)
  assert.match(created[0].request.subject, /worker-1: Research the codebase/)
  assert.match(created[0].request.description, /Ship the feature/)
  assert.match(created[0].request.description, /Research the codebase/)
  const task = store.getTask('root')
  assert.equal(task.agents[1].teamTaskId, '11')
  await store.dispose()
})

test('spawnWorkers starts a DSH subagent with the worker model and tracks completion', async () => {
  const { store } = await makeTeamTask()
  const leadAgent = makeLeadAgent()
  const resolved = []
  const activations = []
  let resolveResult
  const resultPromise = new Promise(resolve => { resolveResult = resolve })
  const ctx = {
    get(name) {
      if (name === 'subagents') {
        return {
          getProvider(provider) { return provider === 'spawn' ? {} : undefined },
          async startActivation(spec) {
            activations.push(spec)
            return {
              childId: 'child-1',
              name: 'worker-1',
              result: resultPromise,
              async dispose() {},
            }
          },
        }
      }
      if (name === 'llm') {
        return {
          async resolveCallConfig(selection) { resolved.push(selection); return { config: selection } },
        }
      }
      if (name === 'agents') {
        return { get: id => (id === 'root' ? leadAgent : undefined) }
      }
      return undefined
    },
  }
  const coordinator = createWorkerCoordinator({ ctx, store, log: () => {} })
  await coordinator.prepareTeam(store.getTask('root'), leadAgent) // no team service; no-op
  const task = store.getTask('root')
  task.agents[1].teamTaskId = '11'
  await coordinator.spawnWorkers(task, leadAgent)

  assert.deepEqual(resolved[0], { provider: 'agent-manager-api-a', model: 'model-a' })
  assert.equal(activations.length, 1)
  const spec = activations[0]
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.name, 'worker-1')
  assert.equal(spec.parent, leadAgent)
  assert.equal(spec.delivery, 'parent')
  assert.equal(spec.label, 'Research the codebase')
  assert.deepEqual(spec.agentOptions, { provider: 'agent-manager-api-a', model: 'model-a' })
  assert.ok(spec.signal instanceof AbortSignal)
  assert.match(spec.prompt[0].text, /Ship the feature/)
  assert.match(spec.prompt[0].text, /team task 11/)

  const running = store.getTask('root')
  assert.equal(running.agents[1].sessionId, 'child-1')
  assert.equal(running.agents[1].state, 'running')
  assert.equal(coordinator.isTaskBusy(running), true)

  resolveResult({ stopReason: 'completed', output: [] })
  await waitFor(() => store.getTask('root').agents[1].state === 'completed')
  assert.equal(coordinator.isTaskBusy(store.getTask('root')), false)
  assert.equal(store.getTask('root').agents[1].error, null)
  coordinator.dispose()
  await store.dispose()
})

test('worker start failures are recorded and reported to the lead', async () => {
  const { store } = await makeTeamTask()
  const leadAgent = makeLeadAgent()
  const ctx = {
    get(name) {
      if (name === 'subagents') {
        return {
          getProvider(provider) { return provider === 'spawn' ? {} : undefined },
          async startActivation() { throw new Error('provider exploded') },
        }
      }
      if (name === 'agents') {
        return { get: id => (id === 'root' ? leadAgent : undefined) }
      }
      return undefined
    },
  }
  const coordinator = createWorkerCoordinator({ ctx, store, log: () => {} })
  await coordinator.spawnWorkers(store.getTask('root'), leadAgent)
  const task = store.getTask('root')
  assert.equal(task.agents[1].state, 'failed')
  assert.match(task.agents[1].error, /provider exploded/)
  assert.equal(leadAgent.followups.length, 1)
  assert.match(leadAgent.followups[0].content[0].text, /worker-1.*could not start/)
  assert.equal(coordinator.isTaskBusy(task), false)
  await store.dispose()
})

test('cancelTask aborts and disposes active worker activations', async () => {
  const { store } = await makeTeamTask()
  const leadAgent = makeLeadAgent()
  const activations = []
  const disposed = []
  let resolveResult
  const resultPromise = new Promise(resolve => { resolveResult = resolve })
  const ctx = {
    get(name) {
      if (name === 'subagents') {
        return {
          getProvider(provider) { return provider === 'spawn' ? {} : undefined },
          async startActivation(spec) {
            activations.push(spec)
            return {
              childId: 'child-1',
              name: 'worker-1',
              result: resultPromise,
              async dispose() { disposed.push('child-1'); resolveResult({ stopReason: 'aborted', output: [] }) },
            }
          },
        }
      }
      if (name === 'llm') return { async resolveCallConfig(selection) { return { config: selection } } }
      if (name === 'agents') return { get: id => (id === 'root' ? leadAgent : undefined) }
      return undefined
    },
  }
  const coordinator = createWorkerCoordinator({ ctx, store, log: () => {} })
  await coordinator.spawnWorkers(store.getTask('root'), leadAgent)
  const running = store.getTask('root')
  assert.equal(running.agents[1].state, 'running')
  assert.equal(coordinator.isTaskBusy(running), true)
  await coordinator.cancelTask(running)
  assert.equal(disposed.length, 1)
  assert.equal(activations[0].signal.aborted, true)
  await waitFor(() => store.getTask('root').agents[1].state === 'cancelled')
  assert.equal(coordinator.isTaskBusy(store.getTask('root')), false)
  coordinator.dispose()
  await store.dispose()
})
