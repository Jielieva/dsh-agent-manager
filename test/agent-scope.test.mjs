import test from 'node:test'
import assert from 'node:assert/strict'
import { taskForAgent } from '../lib/agent-scope.js'

const rootTask = { id: 'root', sessionId: 'root', agents: [{ name: 'lead', isLead: true, sessionId: 'root' }] }

function makeStore(overrides = {}) {
  return {
    getTask(id) { return id === 'root' ? rootTask : undefined },
    findTaskByAgentSession(id) {
      return id === 'child-mapped' ? rootTask : undefined
    },
    ...overrides,
  }
}

test('taskForAgent resolves the root task by direct id and recorded worker id', () => {
  const plugin = { ctx: { get() { return undefined } }, store: makeStore() }
  assert.equal(taskForAgent(plugin, { id: 'root' }), rootTask)
  assert.equal(taskForAgent(plugin, { id: 'child-mapped' }), rootTask)
  assert.equal(taskForAgent(plugin, { id: 'unrelated' }), undefined)
})

test('taskForAgent asks the subagent runtime for the root before a worker id is recorded', () => {
  const child = { id: 'child-new' }
  const root = { id: 'root' }
  const calls = []
  const plugin = {
    ctx: {
      get(name) {
        if (name === 'subagents') {
          return {
            rootOf(agent) {
              calls.push(agent)
              return agent === child ? root : undefined
            },
          }
        }
        return undefined
      },
    },
    store: makeStore(),
  }
  assert.equal(taskForAgent(plugin, child), rootTask)
  assert.deepEqual(calls, [child])
  assert.equal(taskForAgent(plugin, { id: 'child-other' }), undefined)
})

test('taskForAgent tolerates missing services, invalid agents, and rootOf failures', () => {
  const plugin = {
    ctx: {
      get() {
        throw new Error('service registry unavailable')
      },
    },
    store: makeStore({ findTaskByAgentSession() { throw new Error('storage error') } }),
  }
  assert.equal(taskForAgent(plugin, { id: 'root' }), rootTask)
  assert.equal(taskForAgent(plugin, { id: 'child-x' }), undefined)
  assert.equal(taskForAgent(plugin, null), undefined)
  assert.equal(taskForAgent(plugin, { id: '' }), undefined)
  assert.equal(taskForAgent(null, { id: 'root' }), undefined)
})
