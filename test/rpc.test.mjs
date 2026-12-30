import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTaskStore } from '../lib/store.js'
import { createVerifyManager } from '../lib/verify.js'
import { createRpcHandler } from '../lib/rpc.js'
import { apiProviderRoute } from '../lib/api-constants.js'
import { DEEP_DIVE_ROLE_TEXT } from '../lib/deep-dive.js'
import { SWARM_ROLE_TEXT } from '../lib/swarm.js'

async function makePlugin(ctx = { get() {} }) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-'))
  const store = createTaskStore({ dir })
  await store.load()
  const config = { maxTasks: 50, maxVerifyAttempts: 3, verifyTimeoutMs: 5000, maxLogEntries: 60, autoVerify: true }
  const verifyManager = createVerifyManager({ ctx, store, config, log: () => {} })
  const plugin = { ctx, store, config, log: () => {}, verifyManager }
  const handler = createRpcHandler(plugin)
  return { dir, store, verifyManager, plugin, handler }
}

function addTask(store, dir, id = 'task-1') {
  store.createTask({
    id, sessionId: id, title: 'Task', goal: 'Do the work', cwd: dir,
    status: 'completed', verifyCommand: '', autoVerify: true, maxAttempts: 3,
    verify: { state: 'idle', attempts: 0, maxAttempts: 3 },
  })
}

function makeDeepDiveCtx(dir) {
  const prompts = []
  const selected = []
  const resolved = []
  const leadAgent = {
    id: 'session-dd',
    status: 'idle',
    session: { id: 'session-dd', header: { cwd: dir }, seq: 0, snapshotEvents() { return [] } },
    model: { select(selection) { selected.push(selection) } },
  }
  const ctx = {
    get(name) {
      if (name === 'sessionController') {
        return {
          async create() { return { sessionId: 'session-dd' } },
          async prompt(request) { prompts.push(request); return { accepted: true } },
        }
      }
      if (name === 'agents') return { get: id => (id === 'session-dd' ? leadAgent : undefined) }
      if (name === 'llm') {
        return {
          async resolveCallConfig(selection) { resolved.push(selection); return { config: selection } },
        }
      }
      if (name === 'agentDefaultModel') {
        return { currentSelection() { return { provider: 'deepseek', model: 'deepseek-chat' } } }
      }
      return undefined
    },
  }
  return { ctx, prompts, selected, resolved, leadAgent }
}

function attachApi(plugin, store, options = {}) {
  const envKey = typeof options.envKey === 'string' ? options.envKey : ''
  plugin.apiAdapterRegistered = options.registered !== false
  plugin.getEnvApiKey = () => envKey
  plugin.syncApiAdapterRoutes = () => true
  plugin.listPublicApiProfiles = () => store.listApiProfiles().map(profile => {
    const key = profile.apiKey || envKey
    return {
      id: profile.id,
      name: profile.name,
      provider: apiProviderRoute(profile.id),
      baseURL: profile.baseURL,
      model: profile.model,
      contextWindow: profile.contextWindow,
      maxTokens: profile.maxTokens,
      configured: Boolean(profile.baseURL && profile.model),
      hasApiKey: Boolean(key),
      apiKeySource: profile.apiKey ? 'stored' : key ? 'env' : 'none',
      apiKeyHint: key ? '••••' + key.slice(-4) : '',
    }
  })
  plugin.getApiConfigForProvider = provider => {
    const profile = store.listApiProfiles().find(item => apiProviderRoute(item.id) === provider)
    if (!profile) return null
    return { ...profile, apiKey: profile.apiKey || envKey }
  }
}

test('unknown RPC methods return a structured failure', async () => {
  const { handler } = await makePlugin()
  const result = await handler('missing', {})
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'BAD_REQUEST')
})

test('undoChanges restores modified files and removes created files', async () => {
  const { dir, store, handler } = await makePlugin()
  addTask(store, dir)
  const modified = path.join(dir, 'modified.txt')
  const created = path.join(dir, 'created.txt')
  await fs.writeFile(modified, 'new content', 'utf8')
  await fs.writeFile(created, 'created content', 'utf8')
  store.setSnapshot('task-1', modified, { before: 'old content', existed: true })
  store.setSnapshot('task-1', created, { before: null, existed: false })

  const result = await handler('undoChanges', { taskId: 'task-1' })
  assert.equal(result.ok, true)
  assert.equal(await fs.readFile(modified, 'utf8'), 'old content')
  await assert.rejects(() => fs.stat(created))
  assert.equal(result.value.restored.length, 1)
  assert.equal(result.value.removed.length, 1)
  assert.deepEqual(store.getSnapshots('task-1'), {})
})

test('acceptChanges clears snapshots without touching files', async () => {
  const { dir, store, handler } = await makePlugin()
  addTask(store, dir)
  const file = path.join(dir, 'file.txt')
  await fs.writeFile(file, 'changed', 'utf8')
  store.setSnapshot('task-1', file, { before: 'before', existed: true })
  const result = await handler('acceptChanges', { taskId: 'task-1' })
  assert.equal(result.ok, true)
  assert.equal(result.value.cleared, 1)
  assert.equal(await fs.readFile(file, 'utf8'), 'changed')
  assert.deepEqual(store.getSnapshots('task-1'), {})
})

test('setVerify updates the command and resets verification state', async () => {
  const { dir, store, handler } = await makePlugin()
  addTask(store, dir)
  store.updateVerify('task-1', { state: 'failed', attempts: 2, lastOutput: 'boom' })
  const result = await handler('setVerify', { taskId: 'task-1', verifyCommand: ' npm test ', autoVerify: false })
  assert.equal(result.ok, true)
  const task = store.getTask('task-1')
  assert.equal(task.verifyCommand, 'npm test')
  assert.equal(task.autoVerify, false)
  assert.equal(task.verify.state, 'idle')
  assert.equal(task.verify.attempts, 0)
  assert.equal(task.verify.lastOutput, '')
})

test('removeTask rejects running tasks and removes finished ones', async () => {
  const { dir, store, handler } = await makePlugin()
  addTask(store, dir)
  store.updateTask('task-1', { status: 'running' })
  const rejected = await handler('removeTask', { taskId: 'task-1' })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error.code, 'CONFLICT')
  store.updateTask('task-1', { status: 'completed' })
  const removed = await handler('removeTask', { taskId: 'task-1' })
  assert.equal(removed.ok, true)
  assert.equal(store.hasTask('task-1'), false)
})

test('createTask creates a session, stores the task, and sends the goal prompt', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-create-'))
  const calls = { create: [], prompt: [] }
  const ctx = {
    get(name) {
      if (name === 'sessionController') {
        return {
          async create(request) {
            calls.create.push(request)
            return { sessionId: 'session-new' }
          },
          async prompt(request) {
            calls.prompt.push(request)
            return { accepted: true }
          },
        }
      }
      return undefined
    },
  }
  const { store, handler } = await makePlugin(ctx)
  const result = await handler('createTask', {
    goal: 'Fix the flaky test',
    cwd: dir,
    verifyCommand: 'npm test',
    autoVerify: true,
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.taskId, 'session-new')
  assert.equal(calls.create.length, 1)
  assert.equal(calls.create[0].cwd, dir)
  assert.equal(calls.prompt.length, 1)
  assert.equal(calls.prompt[0].sessionId, 'session-new')
  assert.equal(calls.prompt[0].mode, 'queue')
  assert.match(calls.prompt[0].content[0].text, /Fix the flaky test/)
  assert.match(calls.prompt[0].content[0].text, /npm test/)
  const task = store.getTask('session-new')
  assert.ok(task)
  assert.equal(task.status, 'running')
  assert.equal(task.verifyCommand, 'npm test')
  assert.equal(task.title, 'Fix the flaky test')
})

test('detail returns todos, log, approvals, and a diff for snapshotted changes', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-detail-'))
  const file = path.join(dir, 'answer.txt')
  await fs.writeFile(file, '42', 'utf8')
  const events = [
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    {
      type: 'user/message', seq: 1, time: 2,
      data: { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'fix it' }] },
    },
    { type: 'todo/write', seq: 2, time: 3, data: { todos: [{ content: 'fix', status: 'completed' }] } },
    { type: 'assistant/message', seq: 3, time: 4, data: { message: { content: [{ type: 'text', text: 'done' }] } } },
    { type: 'approval/asked', seq: 4, time: 5, data: { id: 'a1', toolName: 'pwsh', reason: 'danger' } },
    { type: 'turn/end', seq: 5, time: 6, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const session = {
    id: 'task-detail',
    header: { cwd: dir },
    seq: events.length,
    snapshotEvents(from, to) { return events.slice(from, to) },
  }
  const agent = { id: 'task-detail', status: 'idle', session }
  const ctx = {
    get(name) {
      if (name === 'agents') return { get: id => (id === session.id ? agent : undefined) }
      if (name === 'sessions') return { get: id => (id === session.id ? session : undefined) }
      if (name === 'workingDirectory') return { get: () => dir, defaultDirectory: dir }
      return undefined
    },
  }
  const { store, handler } = await makePlugin(ctx)
  addTask(store, dir, 'task-detail')
  store.setSnapshot('task-detail', file, { before: '0', existed: true })

  const result = await handler('detail', { taskId: 'task-detail' })
  assert.equal(result.ok, true)
  const detail = result.value
  assert.equal(detail.taskId, 'task-detail')
  assert.equal(detail.todos.length, 1)
  assert.equal(detail.todos[0].content, 'fix')
  assert.equal(detail.approvals.length, 1)
  assert.equal(detail.approvals[0].toolName, 'pwsh')
  assert.equal(detail.pendingApprovals, 1)
  assert.ok(detail.log.some(entry => entry.kind === 'user' && entry.text === 'fix it'))
  assert.equal(detail.changes.length, 1)
  assert.equal(detail.changes[0].status, 'modified')
  assert.equal(detail.changes[0].added, 1)
  assert.equal(detail.changes[0].deleted, 1)
})

test('saveApiProfile validates settings, supports multiple profiles, and never returns keys', async () => {
  const { store, plugin, handler } = await makePlugin()
  attachApi(plugin, store)

  const saved = await handler('saveApiProfile', {
    name: 'DeepSeek',
    baseURL: 'https://api.example.com/v1',
    model: 'mock-model',
    apiKey: 'secret-key',
    contextWindow: 65536,
    maxTokens: 4096,
  })
  assert.equal(saved.ok, true)
  assert.equal(saved.value.profile.name, 'DeepSeek')
  assert.equal(saved.value.profile.provider, apiProviderRoute(saved.value.profile.id))
  assert.equal(saved.value.profile.hasApiKey, true)
  assert.equal(JSON.stringify(saved.value).includes('secret-key'), false)
  const firstId = saved.value.profile.id
  assert.equal(store.getApiProfile(firstId).apiKey, 'secret-key')
  assert.equal(store.getApiProfile(firstId).contextWindow, 65536)
  assert.equal(store.getApiProfile(firstId).maxTokens, 4096)

  const second = await handler('saveApiProfile', {
    name: 'Local',
    baseURL: 'http://127.0.0.1:1234/v1',
    model: 'local-model',
  })
  assert.equal(second.ok, true)
  assert.equal(second.value.apis.length, 2)
  const secondId = second.value.profile.id
  assert.notEqual(secondId, firstId)

  const updated = await handler('saveApiProfile', { id: firstId, model: 'mock-model-2' })
  assert.equal(updated.ok, true)
  assert.equal(updated.value.profile.id, firstId)
  assert.equal(updated.value.profile.name, 'DeepSeek')
  assert.equal(updated.value.profile.baseURL, 'https://api.example.com/v1')
  assert.equal(updated.value.profile.model, 'mock-model-2')
  assert.equal(store.getApiProfile(firstId).apiKey, 'secret-key')

  const invalidUrl = await handler('saveApiProfile', { baseURL: 'ftp://bad', model: 'x' })
  assert.equal(invalidUrl.ok, false)
  assert.equal(invalidUrl.error.code, 'BAD_REQUEST')

  const missingModel = await handler('saveApiProfile', { baseURL: 'https://api.example.com/v1', model: '' })
  assert.equal(missingModel.ok, false)
  assert.equal(missingModel.error.code, 'BAD_REQUEST')

  const missingId = await handler('saveApiProfile', { id: 'missing', model: 'x' })
  assert.equal(missingId.ok, false)
  assert.equal(missingId.error.code, 'NOT_FOUND')

  const cleared = await handler('saveApiProfile', { id: firstId, clearApiKey: true })
  assert.equal(cleared.ok, true)
  assert.equal(store.getApiProfile(firstId).apiKey, '')

  store.createTask({
    id: 'task-uses-api', sessionId: 'task-uses-api', title: 'API task', goal: 'work', cwd: 'C:/tmp',
    status: 'completed', agents: [{
      name: 'lead', isLead: true, apiProfileId: firstId,
      provider: apiProviderRoute(firstId), model: 'mock-model-2',
    }],
  })
  const blocked = await handler('deleteApiProfile', { id: firstId })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error.code, 'CONFLICT')
  store.removeTask('task-uses-api')
  const deleted = await handler('deleteApiProfile', { id: firstId })
  assert.equal(deleted.ok, true)
  assert.equal(deleted.value.apis.length, 1)
  assert.equal(deleted.value.apis[0].id, secondId)
})

test('createTask with useApi selects the first configured API profile', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-api-'))
  const resolved = []
  const selected = []
  const prompts = []
  const agent = {
    id: 'session-api',
    status: 'idle',
    session: { id: 'session-api', header: { cwd: dir }, seq: 0, snapshotEvents() { return [] } },
    model: { select(selection) { selected.push(selection) } },
  }
  const ctx = {
    get(name) {
      if (name === 'sessionController') {
        return {
          async create() { return { sessionId: 'session-api' } },
          async prompt(request) { prompts.push(request); return { accepted: true } },
        }
      }
      if (name === 'agents') return { get: id => (id === 'session-api' ? agent : undefined) }
      if (name === 'llm') {
        return {
          async resolveCallConfig(selection) { resolved.push(selection); return { config: selection } },
        }
      }
      return undefined
    },
  }
  const { store, plugin, handler } = await makePlugin(ctx)
  attachApi(plugin, store)
  const profile = store.saveApiProfile({ name: 'DeepSeek', baseURL: 'https://api.example.com/v1', model: 'mock-model' })
  const provider = apiProviderRoute(profile.id)

  const result = await handler('createTask', { goal: 'Run through API', cwd: dir, useApi: true })
  assert.equal(result.ok, true)
  assert.equal(result.value.task.useApi, true)
  assert.equal(result.value.task.llmProvider, provider)
  assert.equal(result.value.task.llmModel, 'mock-model')
  assert.equal(result.value.task.apiProfileId, profile.id)
  assert.equal(result.value.task.apiProfileName, 'DeepSeek')
  assert.equal(result.value.task.agentCount, 1)
  assert.deepEqual(resolved[0], { provider, model: 'mock-model' })
  assert.deepEqual(selected[0], { provider, model: 'mock-model' })
  const task = store.getTask('session-api')
  assert.equal(task.useApi, true)
  assert.equal(task.llmProvider, provider)
  assert.equal(task.llmModel, 'mock-model')
  assert.equal(task.agents[0].apiProfileId, profile.id)
  assert.equal(prompts.length, 1)
})

test('createTask with useApi rejects an unconfigured API', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-api-missing-'))
  const { store, plugin, handler } = await makePlugin()
  attachApi(plugin, store)
  const result = await handler('createTask', { goal: 'Run through API', cwd: dir, useApi: true })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'API_NOT_CONFIGURED')
})

test('createTask with multiple agents starts a team with per-agent models and team tasks', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-team-'))
  const prompts = []
  const resolved = []
  const selected = []
  const leadAgent = {
    id: 'session-team',
    status: 'idle',
    session: { id: 'session-team', header: { cwd: dir }, seq: 0, snapshotEvents() { return [] } },
    model: { select(selection) { selected.push(selection) } },
  }
  const ctx = {
    get(name) {
      if (name === 'sessionController') {
        return {
          async create() { return { sessionId: 'session-team' } },
          async prompt(request) { prompts.push(request); return { accepted: true } },
        }
      }
      if (name === 'agents') return { get: id => (id === 'session-team' ? leadAgent : undefined) }
      if (name === 'llm') {
        return {
          async resolveCallConfig(selection) { resolved.push(selection); return { config: selection } },
        }
      }
      if (name === 'agentDefaultModel') {
        return { currentSelection() { return { provider: 'deepseek', model: 'deepseek-chat' } } }
      }
      return undefined
    },
  }
  const { store, plugin, handler } = await makePlugin(ctx)
  attachApi(plugin, store)
  const profileA = store.saveApiProfile({ name: 'DeepSeek', baseURL: 'https://api.deepseek.com', model: 'deepseek-chat', apiKey: 'key-a' })
  const profileB = store.saveApiProfile({ name: 'OpenAI', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: 'key-b' })
  const teamPrepared = []
  const spawnCalls = []
  plugin.workers = {
    async prepareTeam(task, lead) {
      teamPrepared.push(task.id)
      task.agents.forEach((agent, index) => {
        if (!agent.isLead) store.updateTaskAgent(task.id, index, { teamTaskId: String(index + 10) })
      })
    },
    async spawnWorkers(task, lead) {
      spawnCalls.push({ task, lead })
    },
    isTaskBusy: () => false,
    async cancelTask() {},
  }

  const result = await handler('createTask', {
    goal: 'Ship the feature',
    cwd: dir,
    agents: [
      { role: 'Coordinate the team' },
      { role: 'Research the codebase', apiProfileId: profileA.id },
      { role: 'Test the result', apiProfileId: profileB.id },
    ],
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.task.agentCount, 3)

  const task = store.getTask('session-team')
  assert.equal(task.agents.length, 3)
  assert.equal(task.agents[0].name, 'lead')
  assert.equal(task.agents[0].isLead, true)
  assert.equal(task.agents[0].role, 'Coordinate the team')
  assert.equal(task.agents[0].provider, 'deepseek')
  assert.equal(task.agents[0].model, 'deepseek-chat')
  assert.equal(task.agents[0].apiProfileId, null)
  assert.equal(task.agents[1].name, 'worker-1')
  assert.equal(task.agents[1].isLead, false)
  assert.equal(task.agents[1].provider, apiProviderRoute(profileA.id))
  assert.equal(task.agents[1].model, 'deepseek-chat')
  assert.equal(task.agents[1].apiProfileId, profileA.id)
  assert.equal(task.agents[1].apiProfileName, 'DeepSeek')
  assert.equal(task.agents[1].teamTaskId, '11')
  assert.equal(task.agents[1].state, 'pending')
  assert.equal(task.agents[2].name, 'worker-2')
  assert.equal(task.agents[2].provider, apiProviderRoute(profileB.id))
  assert.equal(task.agents[2].model, 'gpt-4o-mini')
  assert.equal(task.agents[2].apiProfileName, 'OpenAI')
  assert.equal(task.agents[2].teamTaskId, '12')
  assert.equal(task.llmProvider, 'deepseek')
  assert.equal(task.llmModel, 'deepseek-chat')
  assert.equal(task.useApi, false)

  assert.equal(prompts.length, 1)
  const promptText = prompts[0].content[0].text
  assert.match(promptText, /multi-agent task/)
  assert.match(promptText, /worker-1: Research the codebase/)
  assert.match(promptText, /worker-2: Test the result/)
  assert.match(promptText, /Team task tools and a shared team task board/)
  assert.match(promptText, /Coordinate the team/)
  assert.equal(teamPrepared.length, 1)
  assert.equal(spawnCalls.length, 1)
  assert.equal(spawnCalls[0].task.id, 'session-team')
  assert.equal(spawnCalls[0].lead, leadAgent)
  assert.equal(selected.length, 0)
  assert.ok(resolved.some(selection => selection.provider === apiProviderRoute(profileA.id) && selection.model === 'deepseek-chat'))
  assert.ok(resolved.some(selection => selection.provider === apiProviderRoute(profileB.id) && selection.model === 'gpt-4o-mini'))

  const detail = await handler('detail', { taskId: 'session-team' })
  assert.equal(detail.ok, true)
  assert.equal(detail.value.agents.length, 3)
  assert.equal(detail.value.agents[1].apiProfileName, 'DeepSeek')
  assert.equal(detail.value.agents[1].teamTaskId, '11')
  assert.equal(detail.value.agents[2].status, 'pending')
})

test('createTask with agents rejects unknown or unconfigured API profiles', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-team-bad-'))
  const { store, plugin, handler } = await makePlugin()
  attachApi(plugin, store)
  const unknown = await handler('createTask', {
    goal: 'Team', cwd: dir,
    agents: [{ role: 'Lead' }, { role: 'Worker', apiProfileId: 'missing' }],
  })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.error.code, 'BAD_REQUEST')

  const unconfigured = store.saveApiProfile({ name: 'Broken', baseURL: '', model: '' })
  const result = await handler('createTask', {
    goal: 'Team', cwd: dir,
    agents: [{ role: 'Lead' }, { role: 'Worker', apiProfileId: unconfigured.id }],
  })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'BAD_REQUEST')
})

test('createTask in deep-dive mode builds Solver/Critic/Verifier without standard team spawning', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-deep-'))
  const { ctx, prompts, selected, resolved } = makeDeepDiveCtx(dir)
  const { store, plugin, handler } = await makePlugin(ctx)
  attachApi(plugin, store)
  let prepared = 0
  let spawned = 0
  plugin.workers = {
    async prepareTeam() { prepared += 1 },
    async spawnWorkers() { spawned += 1 },
    isTaskBusy: () => false,
    async cancelTask() {},
  }
  const profile = store.saveApiProfile({ name: 'Qwen', baseURL: 'https://api.example.com/v1', model: 'qwen-test', apiKey: 'k' })
  const result = await handler('createTask', {
    goal: 'Fix the bug',
    repro: 'node test.js -> expected 42',
    cwd: dir,
    mode: 'deep-dive',
    maxRounds: 2,
    verifyCommand: 'node verify.js',
    autoVerify: false,
    agents: [
      { role: 'Custom solver role' },
      { role: '', apiProfileId: profile.id },
      { role: 'Custom verifier role' },
    ],
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.task.mode, 'deep-dive')
  assert.equal(result.value.task.agentCount, 3)
  assert.equal(result.value.task.deepDive.max_rounds, 2)
  assert.equal(result.value.task.deepDive.stage, 'solving')

  const task = store.getTask('session-dd')
  assert.equal(task.mode, 'deep-dive')
  assert.equal(task.repro, 'node test.js -> expected 42')
  assert.equal(task.deepDive.max_rounds, 2)
  assert.equal(task.deepDive.round, 0)
  assert.equal(task.deepDive.stage, 'solving')
  assert.deepEqual(task.agents.map(agent => agent.name), ['solver', 'critic', 'verifier'])
  assert.equal(task.agents[0].isLead, true)
  assert.equal(task.agents[0].role, 'Custom solver role')
  assert.equal(task.agents[0].provider, 'deepseek')
  assert.equal(task.agents[0].model, 'deepseek-chat')
  assert.equal(task.agents[1].isLead, false)
  assert.equal(task.agents[1].role, DEEP_DIVE_ROLE_TEXT.critic)
  assert.equal(task.agents[1].provider, apiProviderRoute(profile.id))
  assert.equal(task.agents[1].model, 'qwen-test')
  assert.equal(task.agents[1].apiProfileName, 'Qwen')
  assert.equal(task.agents[1].state, 'pending')
  assert.equal(task.agents[2].role, 'Custom verifier role')
  assert.equal(task.agents[2].provider, 'deepseek')
  assert.equal(task.agents[2].state, 'pending')
  assert.equal(task.agents[0].state, 'running')
  assert.equal(selected.length, 0)
  assert.ok(resolved.some(selection => selection.provider === apiProviderRoute(profile.id) && selection.model === 'qwen-test'))
  assert.equal(prompts.length, 1)
  const prompt = prompts[0].content[0].text
  assert.match(prompt, /You are the Solver in a deep-dive problem-solving team/)
  assert.match(prompt, /Custom solver role/)
  assert.match(prompt, /Fix the bug/)
  assert.match(prompt, /expected 42/)
  assert.match(prompt, /at most 2 round/)
  assert.match(prompt, /node verify\.js/)
  assert.equal(prepared, 0)
  assert.equal(spawned, 0)

  const detail = await handler('detail', { taskId: 'session-dd' })
  assert.equal(detail.ok, true)
  assert.equal(detail.value.repro, 'node test.js -> expected 42')
  assert.equal(detail.value.deepDive.max_rounds, 2)
  assert.equal(detail.value.deepDive.rounds.length, 0)
  assert.equal(detail.value.agents.length, 3)
})

test('createTask deep-dive with useApi assigns the first API profile to all three roles', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-deep-api-'))
  const { ctx, selected, resolved } = makeDeepDiveCtx(dir)
  const { store, plugin, handler } = await makePlugin(ctx)
  attachApi(plugin, store)
  const profile = store.saveApiProfile({ name: 'Qwen', baseURL: 'https://api.example.com/v1', model: 'qwen-test', apiKey: 'k' })
  const result = await handler('createTask', {
    goal: 'Fix the bug', cwd: dir, mode: 'deep-dive', useApi: true,
  })
  assert.equal(result.ok, true)
  const task = store.getTask('session-dd')
  assert.equal(task.deepDive.max_rounds, 3)
  for (const agent of task.agents) {
    assert.equal(agent.provider, apiProviderRoute(profile.id))
    assert.equal(agent.model, 'qwen-test')
    assert.equal(agent.apiProfileId, profile.id)
    assert.equal(agent.apiProfileName, 'Qwen')
  }
  assert.equal(task.useApi, true)
  assert.equal(task.llmProvider, apiProviderRoute(profile.id))
  assert.equal(task.llmModel, 'qwen-test')
  assert.deepEqual(selected, [{ provider: apiProviderRoute(profile.id), model: 'qwen-test' }])
  assert.ok(resolved.filter(selection => selection.provider === apiProviderRoute(profile.id)).length >= 3)
})

test('createTask deep-dive rejects invalid max rounds and more than three agents', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-deep-bad-'))
  const { ctx } = makeDeepDiveCtx(dir)
  const { plugin, handler } = await makePlugin(ctx)
  const badRounds = await handler('createTask', {
    goal: 'Fix the bug', cwd: dir, mode: 'deep-dive', maxRounds: 11,
  })
  assert.equal(badRounds.ok, false)
  assert.equal(badRounds.error.code, 'BAD_REQUEST')

  const tooMany = await handler('createTask', {
    goal: 'Fix the bug', cwd: dir, mode: 'deep-dive',
    agents: [{ role: 'a' }, { role: 'b' }, { role: 'c' }, { role: 'd' }],
  })
  assert.equal(tooMany.ok, false)
  assert.equal(tooMany.error.code, 'BAD_REQUEST')

  const missingProfile = await handler('createTask', {
    goal: 'Fix the bug', cwd: dir, mode: 'deep-dive',
    agents: [{ role: 'a' }, { role: 'b', apiProfileId: 'missing' }],
  })
  assert.equal(missingProfile.ok, false)
  assert.equal(missingProfile.error.code, 'BAD_REQUEST')
})

test('runVerify in deep-dive mode delegates to the coordinator and reports completion', async () => {
  const { store, plugin, handler } = await makePlugin()
  store.createTask({
    id: 'dd', sessionId: 'dd', title: 'Deep dive', goal: 'Fix it', cwd: 'C:/tmp',
    mode: 'deep-dive', status: 'running', verifyCommand: 'node verify.js',
    agents: [{ name: 'solver' }, { name: 'critic' }, { name: 'verifier' }],
    deepDive: { max_rounds: 3, round: 0, stage: 'solving', rounds: [] },
  })
  const calls = []
  plugin.deepDive = {
    isRunning: () => false,
    async verifyNow(taskId) {
      calls.push(taskId)
      store.updateVerify(taskId, { state: 'passed', lastExitCode: 0, lastOutput: 'ok' })
      return { passed: true, exitCode: 0, output: 'ok' }
    },
  }
  const result = await handler('runVerify', { taskId: 'dd' })
  assert.equal(result.ok, true)
  assert.equal(result.value.started, true)
  assert.equal(result.value.completed, true)
  assert.equal(result.value.verify.passed, true)
  assert.deepEqual(calls, ['dd'])
  assert.equal(store.getTask('dd').verify.state, 'passed')
  assert.equal(store.getTask('dd').status, 'running')
})

test('createTask in swarm mode builds Coordinator and Verifier and stores worker scope settings', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-swarm-'))
  const { ctx, prompts, selected, resolved } = makeDeepDiveCtx(dir)
  const { store, plugin, handler } = await makePlugin(ctx)
  attachApi(plugin, store)
  let prepared = 0
  let spawned = 0
  plugin.workers = {
    async prepareTeam() { prepared += 1 },
    async spawnWorkers() { spawned += 1 },
    isTaskBusy: () => false,
    async cancelTask() {},
  }
  const profile = store.saveApiProfile({ name: 'Qwen', baseURL: 'https://api.example.com/v1', model: 'qwen-test', apiKey: 'k' })
  const result = await handler('createTask', {
    goal: 'Build auth and UI',
    cwd: dir,
    mode: 'swarm',
    maxConcurrency: 2,
    useWorktree: true,
    verifyCommand: 'node verify.js',
    agents: [
      { role: 'Custom coordinator role' },
      { role: 'Custom worker role', apiProfileId: profile.id },
      { role: 'Custom verifier role' },
    ],
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.task.mode, 'swarm')
  assert.equal(result.value.task.swarm.stage, 'planning')
  assert.equal(result.value.task.swarm.max_concurrency, 2)
  assert.equal(result.value.task.agentCount, 2)
  assert.equal(result.value.task.swarm.worker_count, 0)

  const task = store.getTask('session-dd')
  assert.equal(task.mode, 'swarm')
  assert.deepEqual(task.agents.map(agent => agent.name), ['coordinator', 'verifier'])
  assert.equal(task.agents[0].isLead, true)
  assert.equal(task.agents[0].role, 'Custom coordinator role')
  assert.equal(task.agents[1].isLead, false)
  assert.equal(task.agents[1].role, 'Custom verifier role')
  assert.equal(task.agents[1].state, 'pending')
  assert.equal(task.swarm.stage, 'planning')
  assert.equal(task.swarm.max_concurrency, 2)
  assert.equal(task.swarm.use_worktree, true)
  assert.equal(task.swarm.worker_role, 'Custom worker role')
  assert.equal(task.swarm.worker_model.provider, apiProviderRoute(profile.id))
  assert.equal(task.swarm.worker_model.model, 'qwen-test')
  assert.equal(task.swarm.worker_model.apiProfileName, 'Qwen')
  assert.equal(selected.length, 0)
  assert.ok(resolved.some(selection => selection.provider === apiProviderRoute(profile.id) && selection.model === 'qwen-test'))
  assert.equal(prompts.length, 1)
  const prompt = prompts[0].content[0].text
  assert.match(prompt, /You are the Coordinator of a swarm task/)
  assert.match(prompt, /Custom coordinator role/)
  assert.match(prompt, /Build auth and UI/)
  assert.match(prompt, /Zero|zero|MUST NOT overlap/)
  assert.equal(prepared, 0)
  assert.equal(spawned, 0)
  const detail = await handler('detail', { taskId: 'session-dd' })
  assert.equal(detail.ok, true)
  assert.equal(detail.value.swarm.stage, 'planning')
  assert.equal(detail.value.swarm.max_concurrency, 2)
})

test('createTask swarm with useApi assigns the first API profile to all three role slots', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-swarm-api-'))
  const { ctx, selected, resolved } = makeDeepDiveCtx(dir)
  const { store, plugin, handler } = await makePlugin(ctx)
  attachApi(plugin, store)
  const profile = store.saveApiProfile({ name: 'Qwen', baseURL: 'https://api.example.com/v1', model: 'qwen-test', apiKey: 'k' })
  const result = await handler('createTask', { goal: 'Build it', cwd: dir, mode: 'swarm', useApi: true })
  assert.equal(result.ok, true)
  const task = store.getTask('session-dd')
  assert.equal(task.swarm.max_concurrency, 3)
  for (const agent of task.agents) {
    assert.equal(agent.provider, apiProviderRoute(profile.id))
    assert.equal(agent.model, 'qwen-test')
    assert.equal(agent.apiProfileId, profile.id)
  }
  assert.equal(task.swarm.worker_model.provider, apiProviderRoute(profile.id))
  assert.equal(task.swarm.worker_model.model, 'qwen-test')
  assert.equal(task.swarm.worker_role, SWARM_ROLE_TEXT.worker)
  assert.equal(task.useApi, true)
  assert.deepEqual(selected, [{ provider: apiProviderRoute(profile.id), model: 'qwen-test' }])
  assert.ok(resolved.filter(selection => selection.provider === apiProviderRoute(profile.id)).length >= 3)
})

test('createTask swarm rejects invalid concurrency, too many agents, and unknown profiles', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'am-rpc-swarm-bad-'))
  const { ctx } = makeDeepDiveCtx(dir)
  const { handler } = await makePlugin(ctx)
  const badConcurrency = await handler('createTask', { goal: 'Build it', cwd: dir, mode: 'swarm', maxConcurrency: 11 })
  assert.equal(badConcurrency.ok, false)
  assert.equal(badConcurrency.error.code, 'BAD_REQUEST')
  const tooMany = await handler('createTask', {
    goal: 'Build it', cwd: dir, mode: 'swarm',
    agents: [{ role: 'a' }, { role: 'b' }, { role: 'c' }, { role: 'd' }],
  })
  assert.equal(tooMany.ok, false)
  assert.equal(tooMany.error.code, 'BAD_REQUEST')
  const missingProfile = await handler('createTask', {
    goal: 'Build it', cwd: dir, mode: 'swarm',
    agents: [{ role: 'a' }, { role: 'b', apiProfileId: 'missing' }],
  })
  assert.equal(missingProfile.ok, false)
  assert.equal(missingProfile.error.code, 'BAD_REQUEST')
})

test('swarm verify and retry RPCs delegate to the coordinator', async () => {
  const { store, plugin, handler } = await makePlugin()
  store.createTask({
    id: 'sw', sessionId: 'sw', title: 'Swarm', goal: 'Build it', cwd: 'C:/tmp', mode: 'swarm',
    status: 'running', verifyCommand: 'node verify.js',
    agents: [{ name: 'coordinator' }, { name: 'verifier' }],
    swarm: { stage: 'planning', workers: [], board: [] },
  })
  const calls = []
  plugin.swarm = {
    isRunning: () => false,
    async verifyNow(taskId) {
      calls.push(['verify', taskId])
      store.updateVerify(taskId, { state: 'passed', lastExitCode: 0, lastOutput: 'ok' })
      return { passed: true, exitCode: 0, output: 'ok' }
    },
    async retryFailed(taskId) {
      calls.push(['retry', taskId])
      return { started: true, retried: ['worker-ui'] }
    },
  }
  const verified = await handler('runVerify', { taskId: 'sw' })
  assert.equal(verified.ok, true)
  assert.equal(verified.value.completed, true)
  assert.equal(verified.value.verify.passed, true)
  const retried = await handler('retrySwarmFailed', { taskId: 'sw' })
  assert.equal(retried.ok, true)
  assert.equal(retried.value.started, true)
  assert.deepEqual(retried.value.retried, ['worker-ui'])
  assert.deepEqual(calls, [['verify', 'sw'], ['retry', 'sw']])
})

test('createTask rejects missing goal, missing directory, and missing session controller', async () => {
  const { dir, handler } = await makePlugin()
  const noGoal = await handler('createTask', { goal: '   ', cwd: dir })
  assert.equal(noGoal.ok, false)
  assert.equal(noGoal.error.code, 'BAD_REQUEST')
  const noCwd = await handler('createTask', { goal: 'work', cwd: path.join(dir, 'missing-dir') })
  assert.equal(noCwd.ok, false)
  assert.equal(noCwd.error.code, 'BAD_REQUEST')
  const noController = await handler('createTask', { goal: 'work', cwd: dir })
  assert.equal(noController.ok, false)
  assert.equal(noController.error.code, 'UNAVAILABLE')
})
