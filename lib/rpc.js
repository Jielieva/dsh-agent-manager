/**
 * Host RPC for the Agent Manager page.
 *
 * The preferred carrier is DSH's authenticated Connection RPC channel; the
 * same-origin loopback Web route is kept as a fallback for compositions
 * without the Connection service.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { liveSessionSummary, summarizeEvents } from './summary.js'
import { lineDiff } from './diff.js'
import { isInsideDirectory } from './guard.js'
import { apiProviderRoute } from './api-constants.js'
import { listApiModels, normalizeApiConfig } from './api-adapter.js'
import { DEEP_DIVE_ROLE_TEXT, buildInitialSolverPrompt } from './deep-dive.js'
import { SWARM_ROLE_TEXT, buildCoordinatorPlanPrompt } from './swarm.js'

export const RPC_CHANNEL = '/agent-manager'

function rpcError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function serviceOf(ctx, name) {
  if (!ctx) return undefined
  try {
    const viaGet = typeof ctx.get === 'function' ? ctx.get(name) : undefined
    if (viaGet !== undefined && viaGet !== null) return viaGet
  } catch {}
  try {
    const value = ctx[name]
    if (value !== undefined && value !== null) return value
  } catch {}
  return undefined
}

function liveAgentOf(ctx, sessionId) {
  try {
    return serviceOf(ctx, 'agents')?.get?.(sessionId)
  } catch {
    return undefined
  }
}

function liveSessionOf(ctx, sessionId) {
  const agent = liveAgentOf(ctx, sessionId)
  if (agent && agent.session) return agent.session
  try {
    return serviceOf(ctx, 'sessions')?.get?.(sessionId)
  } catch {
    return undefined
  }
}

function countTodos(todos) {
  const counts = { total: 0, pending: 0, inProgress: 0, completed: 0 }
  if (Array.isArray(todos)) {
    for (const item of todos) {
      counts.total += 1
      if (item?.status === 'completed') counts.completed += 1
      else if (item?.status === 'in_progress') counts.inProgress += 1
      else counts.pending += 1
    }
  }
  return counts
}

function titleFromGoal(goal) {
  const first = String(goal ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean) || ''
  const compact = first.replace(/\s+/g, ' ')
  if (!compact) return 'Untitled task'
  return compact.length > 52 ? `${compact.slice(0, 51)}…` : compact
}

function buildTaskPrompt(goal, verifyCommand, agents = []) {
  const lines = []
  const list = Array.isArray(agents) ? agents : []
  const workers = list.filter(agent => agent && !agent.isLead)
  if (workers.length > 0) {
    lines.push('You are the lead agent of a multi-agent task. Work in the shared working directory.')
    lines.push('Worker agents configured for this task:')
    for (const worker of workers) {
      const role = typeof worker.role === 'string' && worker.role.trim()
        ? worker.role.trim().replace(/\s+/g, ' ').slice(0, 280)
        : '(no specific role)'
      lines.push(`- ${worker.name}: ${role}`)
    }
    if (workers.some(worker => worker.teamTaskId)) {
      lines.push('Team task tools and a shared team task board are enabled for this task. Each worker assignment is listed as a team task; use the team task tools to track progress.')
    }
    lines.push('Each worker runs independently and its result is delivered to you automatically when it finishes. Wait for those results and integrate them into the final answer. Do not start additional subagents; use only the configured worker agents.')
  }
  const lead = list[0]
  if (lead && typeof lead.role === 'string' && lead.role.trim()) {
    lines.push(`Lead role / instructions:\n${lead.role.trim()}`)
  }
  lines.push(goal)
  if (verifyCommand) {
    lines.push(
      '',
      `Verification: when you believe the task is complete, end your turn. The Agent Manager will run \`${verifyCommand}\` automatically; if it fails, the errors are returned to you and you must fix the failure.`,
    )
  }
  return lines.join('\n\n')
}

async function defaultModelSelection(ctx) {
  const service = serviceOf(ctx, 'agentDefaultModel')
  if (!service || typeof service.currentSelection !== 'function') return null
  try {
    const selection = await Promise.resolve(service.currentSelection())
    if (selection
      && typeof selection.provider === 'string' && selection.provider
      && typeof selection.model === 'string' && selection.model) {
      return { provider: selection.provider, model: selection.model }
    }
  } catch {}
  return null
}

async function buildTaskSummary(plugin, task) {
  const { ctx, store, config, verifyManager } = plugin
  const agent = liveAgentOf(ctx, task.sessionId)
  const session = agent && agent.session ? agent.session : liveSessionOf(ctx, task.sessionId)
  let summary = null
  if (session) {
    try {
      summary = liveSessionSummary(session, { maxLogEntries: config.maxLogEntries })
    } catch {
      summary = null
    }
  }
  const verify = verifyManager.verifyStateOf(task)
  const pendingApprovals = summary?.pendingApprovals ?? []
  const agentStatus = agent
    ? (typeof agent.status === 'string' ? agent.status : (summary?.openTurn ? 'running' : 'idle'))
    : 'idle'
  const running = agentStatus === 'running'
  let displayStatus
  if (task.status === 'cancelled') displayStatus = 'cancelled'
  else if (pendingApprovals.length > 0) displayStatus = 'waiting_approval'
  else if (verify.state === 'running') displayStatus = 'verifying'
  else if (running) displayStatus = 'running'
  else if (task.status === 'completed') displayStatus = 'completed'
  else if (task.status === 'failed') displayStatus = 'failed'
  else if (task.status === 'running') displayStatus = 'running'
  else displayStatus = 'idle'
  const snapshots = store.getSnapshots(task.id)
  const todos = summary?.todos ?? null
  const agents = Array.isArray(task.agents) ? task.agents.map(agent => ({
    name: agent.name,
    isLead: agent.isLead,
    provider: agent.provider,
    model: agent.model,
    apiProfileId: agent.apiProfileId,
    apiProfileName: agent.apiProfileName,
    teamTaskId: agent.teamTaskId || null,
    sessionId: agent.sessionId,
    state: agent.state,
    error: agent.error,
  })) : []
  return {
    taskId: task.id,
    sessionId: task.sessionId,
    title: task.title,
    goal: task.goal,
    cwd: task.cwd,
    status: task.status,
    displayStatus,
    isLive: !!agent,
    agentStatus,
    verifyCommand: task.verifyCommand ?? '',
    autoVerify: task.autoVerify !== false,
    maxAttempts: verify.maxAttempts,
    verify: {
      state: verify.state,
      attempts: verify.attempts,
      maxAttempts: verify.maxAttempts,
      lastExitCode: verify.lastExitCode,
      lastRunAt: verify.lastRunAt,
      lastDurationMs: verify.lastDurationMs,
    },
    useApi: task.useApi === true,
    llmProvider: task.llmProvider ?? null,
    llmModel: task.llmModel ?? null,
    apiProfileId: task.apiProfileId ?? null,
    apiProfileName: task.apiProfileName ?? null,
    mode: task.mode ?? 'standard',
    deepDive: task.mode === 'deep-dive' && task.deepDive
      ? {
          max_rounds: task.deepDive.max_rounds,
          round: task.deepDive.round,
          stage: task.deepDive.stage,
          error: task.deepDive.error,
        }
      : null,
    swarm: task.mode === 'swarm' && task.swarm
      ? {
          stage: task.swarm.stage,
          max_concurrency: task.swarm.max_concurrency,
          worker_count: Array.isArray(task.swarm.workers) ? task.swarm.workers.length : 0,
          done_workers: Array.isArray(task.swarm.workers) ? task.swarm.workers.filter(worker => worker.status === 'done').length : 0,
          failed_workers: Array.isArray(task.swarm.workers) ? task.swarm.workers.filter(worker => ['failed', 'timed_out', 'cancelled'].includes(worker.status)).length : 0,
          board_count: Array.isArray(task.swarm.board) ? task.swarm.board.length : 0,
          verifier_status: task.swarm.verifier?.status ?? 'pending',
          use_worktree: task.swarm.use_worktree === true,
          error: task.swarm.error,
        }
      : null,
    agentCount: agents.length,
    agents,
    todos: todos ? todos.map(item => ({ content: item.content, status: item.status })) : null,
    todoCounts: countTodos(todos),
    pendingApprovals: pendingApprovals.length,
    changes: Object.keys(snapshots).length,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    lastActivityAt: summary?.lastActivityAt ?? task.updatedAt,
    error: task.error ?? null,
  }
}

async function readCurrentText(absPath) {
  try {
    const stat = await fs.stat(absPath)
    if (!stat.isFile()) return { exists: true, content: null, binary: true, oversized: false }
    if (stat.size > 1024 * 1024) return { exists: true, content: null, binary: false, oversized: true }
    const buffer = await fs.readFile(absPath)
    if (buffer.includes(0)) return { exists: true, content: null, binary: true, oversized: false }
    return { exists: true, content: buffer.toString('utf8'), binary: false, oversized: false }
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { exists: false, content: null, binary: false, oversized: false }
    }
    return {
      exists: true, content: null, binary: false, oversized: false,
      error: error?.message ?? String(error),
    }
  }
}

function displayPathFor(cwd, absPath) {
  if (cwd && isInsideDirectory(cwd, absPath)) {
    const relative = path.relative(cwd, absPath)
    return relative ? relative.replace(/\\/g, '/') : '.'
  }
  return absPath
}

async function buildChanges(task, snapshots) {
  const out = []
  let totalOps = 0
  for (const [absPath, snapshot] of Object.entries(snapshots || {})) {
    const current = await readCurrentText(absPath)
    const existedBefore = snapshot.existed === true
    const before = typeof snapshot.before === 'string' ? snapshot.before : null
    let status
    if (existedBefore && !current.exists) status = 'deleted'
    else if (!existedBefore && current.exists) status = 'created'
    else if (existedBefore && current.exists) {
      if (current.content !== null && current.content === before) continue
      if (current.error && current.content === null) continue
      status = 'modified'
    } else continue

    const beforeText = existedBefore ? (before ?? '') : ''
    const afterText = current.exists ? (current.content ?? '') : ''
    const binary = current.binary === true
    const oversized = current.oversized === true
    let diff = { ops: [], added: 0, deleted: 0, truncated: false }
    if (!binary && !oversized) {
      const remaining = Math.max(0, 500 - totalOps)
      diff = lineDiff(beforeText, afterText, remaining)
      totalOps += diff.ops.length
    }
    out.push({
      path: absPath,
      displayPath: displayPathFor(task.cwd, absPath),
      status,
      binary,
      oversized,
      added: diff.added,
      deleted: diff.deleted,
      ops: diff.ops,
      truncated: diff.truncated || totalOps >= 500,
      updatedAt: Number.isFinite(snapshot.updatedAt) ? snapshot.updatedAt : null,
    })
    if (out.length >= 40) break
  }
  out.sort((a, b) => a.displayPath.localeCompare(b.displayPath))
  return out
}

/**
 * Build the UI endpoint table over the plugin parts.
 * @param {{ ctx: any, store: any, config: any, log: Function, verifyManager: any }} plugin
 */
export function createRpcEndpoints(plugin) {
  const { ctx, store, config, verifyManager, log } = plugin

  function requireTask(taskId) {
    if (typeof taskId !== 'string' || !taskId.trim()) throw rpcError('BAD_REQUEST', 'taskId is required')
    const task = store.getTask(taskId)
    if (!task) throw rpcError('NOT_FOUND', `Task not found: ${taskId}`)
    return task
  }

  async function buildAgentDetails(task, rootBase, rootSummary) {
    const list = Array.isArray(task.agents) ? task.agents : []
    const result = []
    for (const agent of list) {
      const entry = {
        name: agent.name,
        role: agent.role,
        isLead: agent.isLead,
        provider: agent.provider,
        model: agent.model,
        apiProfileId: agent.apiProfileId,
        apiProfileName: agent.apiProfileName,
        teamTaskId: agent.teamTaskId || null,
        sessionId: agent.sessionId || (agent.isLead ? task.sessionId : null),
        state: agent.state,
        error: agent.error,
        status: 'pending',
        pendingApprovals: 0,
        lastAssistantText: '',
      }
      if (agent.isLead) {
        entry.status = rootBase.displayStatus
        entry.pendingApprovals = rootSummary.pendingApprovals?.length ?? 0
        entry.lastAssistantText = rootSummary.lastAssistantText || ''
        result.push(entry)
        continue
      }
      let summary = null
      const live = entry.sessionId ? liveAgentOf(ctx, entry.sessionId) : null
      if (entry.sessionId) {
        try {
          const session = live && live.session ? live.session : liveSessionOf(ctx, entry.sessionId)
          if (session) summary = liveSessionSummary(session, { maxLogEntries: 20 })
        } catch {
          summary = null
        }
        if (!summary && ['completed', 'failed', 'cancelled'].includes(agent.state)) {
          const query = serviceOf(ctx, 'sessionQuery')
          if (query && typeof query.readSession === 'function') {
            try {
              const snapValue = await query.readSession(entry.sessionId)
              summary = summarizeEvents(snapValue?.events ?? [], { maxLogEntries: 20 })
            } catch {
              summary = null
            }
          }
        }
      }
      let status = 'pending'
      if (agent.state === 'failed') status = 'failed'
      else if (agent.state === 'cancelled') status = 'cancelled'
      else if (agent.state === 'completed') status = 'completed'
      else if (agent.state === 'running') status = 'running'
      else if (agent.state === 'spawning') status = 'pending'
      if (summary) {
        entry.lastAssistantText = summary.lastAssistantText || ''
        entry.pendingApprovals = summary.pendingApprovals?.length ?? 0
        const liveStatus = live
          ? (typeof live.status === 'string' ? live.status : (summary.openTurn ? 'running' : 'idle'))
          : (summary.openTurn ? 'running' : 'idle')
        if (liveStatus === 'running' || summary.openTurn) status = 'running'
        else if (entry.pendingApprovals > 0) status = 'waiting_approval'
        else if (agent.state === 'failed') status = 'failed'
        else if (agent.state === 'cancelled') status = 'cancelled'
        else if (agent.state === 'completed') status = 'completed'
        else if (status === 'running') status = live ? 'idle' : 'completed'
      } else if (agent.state === 'running' && !live) {
        status = 'idle'
      }
      entry.status = status
      result.push(entry)
    }
    return result
  }

  async function snapshot() {
    const all = store.listTasks()
    const tasks = []
    for (const task of all.slice(0, config.maxTasks)) {
      tasks.push(await buildTaskSummary(plugin, task))
    }
    const running = tasks.filter(task =>
      task.displayStatus === 'running'
      || task.displayStatus === 'verifying'
      || task.displayStatus === 'waiting_approval').length
    const completed = tasks.filter(task => task.status === 'completed').length
    const failed = tasks.filter(task => task.status === 'failed').length
    let defaultCwd = ''
    try {
      defaultCwd = serviceOf(ctx, 'workingDirectory')?.defaultDirectory ?? ''
    } catch {}
    return {
      tasks,
      stats: {
        total: all.length, running, completed, failed,
        approvals: tasks.reduce((sum, task) => sum + (task.pendingApprovals || 0), 0),
      },
      config: {
        maxVerifyAttempts: config.maxVerifyAttempts,
        verifyTimeoutMs: config.verifyTimeoutMs,
        maxLogEntries: config.maxLogEntries,
        deepDiveMaxRounds: Number.isInteger(config.deepDiveMaxRounds) ? config.deepDiveMaxRounds : 3,
        swarmMaxConcurrency: Number.isInteger(config.swarmMaxConcurrency) ? config.swarmMaxConcurrency : 3,
        swarmMaxWorkers: Number.isInteger(config.swarmMaxWorkers) ? config.swarmMaxWorkers : 12,
        swarmMaxPlanAttempts: Number.isInteger(config.swarmMaxPlanAttempts) ? config.swarmMaxPlanAttempts : 2,
        defaultCwd,
      },
      apis: typeof plugin.listPublicApiProfiles === 'function' ? plugin.listPublicApiProfiles() : [],
      apiAdapterRegistered: plugin.apiAdapterRegistered === true,
    }
  }

  async function detail(payload) {
    const task = requireTask(payload.taskId)
    const base = await buildTaskSummary(plugin, task)
    let summary
    const session = liveSessionOf(ctx, task.sessionId)
    if (session) {
      try {
        summary = liveSessionSummary(session, { maxLogEntries: config.maxLogEntries })
      } catch {
        summary = null
      }
    }
    if (!summary) {
      const query = serviceOf(ctx, 'sessionQuery')
      if (query && typeof query.readSession === 'function') {
        try {
          const snapshotValue = await query.readSession(task.sessionId)
          summary = summarizeEvents(snapshotValue?.events ?? [], { maxLogEntries: config.maxLogEntries })
        } catch (error) {
          log('warn', `agent-manager: could not read session ${task.sessionId}: ${error?.message ?? String(error)}`)
        }
      }
    }
    if (!summary) {
      summary = {
        todos: null, log: [], pendingApprovals: [], lastAssistantText: '',
        lastActivityAt: task.updatedAt, turnCount: 0, seq: -1, openTurn: false,
      }
    }
    const verify = verifyManager.verifyStateOf(task)
    const changes = await buildChanges(task, store.getSnapshots(task.id))
    const agents = await buildAgentDetails(task, base, summary)
    return {
      ...base,
      repro: task.repro ?? '',
      deepDive: task.deepDive ?? null,
      swarm: task.swarm ?? null,
      verify: { ...base.verify, lastOutput: verify.lastOutput ?? '' },
      agents,
      todos: summary.todos ?? [],
      todoCounts: countTodos(summary.todos),
      approvals: summary.pendingApprovals ?? [],
      pendingApprovals: (summary.pendingApprovals ?? []).length,
      log: summary.log ?? [],
      changes,
      lastAssistantText: summary.lastAssistantText ?? '',
    }
  }

  async function resolveAgentSpecs(payload, mode = 'standard') {
    const defaultSelection = await defaultModelSelection(ctx)
    const rawList = Array.isArray(payload.agents)
      ? payload.agents.filter(agent => agent && typeof agent === 'object' && !Array.isArray(agent))
      : []
    const useApi = payload.useApi === true
    const requireAdapter = () => {
      if (plugin.apiAdapterRegistered !== true) {
        throw rpcError('API_UNAVAILABLE', 'The Agent Manager API model provider is not registered')
      }
    }
    const resolveProfileChoice = raw => {
      const profileIdRaw = typeof raw?.apiProfileId === 'string'
        ? raw.apiProfileId
        : (typeof raw?.api_profile_id === 'string' ? raw.api_profile_id : '')
      const apiProfileId = profileIdRaw.trim()
      if (!apiProfileId) return null
      const profile = store.getApiProfile(apiProfileId)
      if (!profile) throw rpcError('BAD_REQUEST', `API profile not found: ${apiProfileId}`)
      if (!profile.baseURL || !profile.model) throw rpcError('BAD_REQUEST', `API profile "${profile.name}" is not configured`)
      requireAdapter()
      return profile
    }
    const defaultAgent = (name, role, isLead) => ({
      name,
      role,
      isLead,
      provider: defaultSelection?.provider ?? null,
      model: defaultSelection?.model ?? null,
      apiProfileId: null,
      apiProfileName: null,
    })
    const profileAgent = (name, role, isLead, profile) => ({
      name,
      role,
      isLead,
      provider: apiProviderRoute(profile.id),
      model: profile.model,
      apiProfileId: profile.id,
      apiProfileName: profile.name,
    })

    let specs
    if (mode === 'deep-dive') {
      if (rawList.length > 3) throw rpcError('BAD_REQUEST', 'Deep-dive mode accepts at most 3 agents: Solver, Critic, Verifier')
      let defaultApiProfile = null
      if (useApi) {
        requireAdapter()
        defaultApiProfile = store.listApiProfiles().find(item => item.baseURL && item.model)
        if (!defaultApiProfile) throw rpcError('API_NOT_CONFIGURED', 'Configure an API profile with a base URL and model first')
      }
      const roles = [
        { name: 'solver', key: 'solver', isLead: true },
        { name: 'critic', key: 'critic', isLead: false },
        { name: 'verifier', key: 'verifier', isLead: false },
      ]
      specs = roles.map((role, index) => {
        const raw = rawList[index] || {}
        const roleText = typeof raw.role === 'string' && raw.role.trim()
          ? raw.role.trim().slice(0, 8000)
          : DEEP_DIVE_ROLE_TEXT[role.key]
        const profile = resolveProfileChoice(raw) || defaultApiProfile
        return profile
          ? profileAgent(role.name, roleText, role.isLead, profile)
          : defaultAgent(role.name, roleText, role.isLead)
      })
    } else if (mode === 'swarm') {
      if (rawList.length > 3) throw rpcError('BAD_REQUEST', 'Swarm mode accepts at most 3 agents: Coordinator, Worker (default model), Verifier')
      let defaultApiProfile = null
      if (useApi) {
        requireAdapter()
        defaultApiProfile = store.listApiProfiles().find(item => item.baseURL && item.model)
        if (!defaultApiProfile) throw rpcError('API_NOT_CONFIGURED', 'Configure an API profile with a base URL and model first')
      }
      const roles = [
        { name: 'coordinator', key: 'coordinator', isLead: true },
        { name: 'worker', key: 'worker', isLead: false },
        { name: 'verifier', key: 'verifier', isLead: false },
      ]
      specs = roles.map((role, index) => {
        const raw = rawList[index] || {}
        const roleText = typeof raw.role === 'string' && raw.role.trim()
          ? raw.role.trim().slice(0, 8000)
          : SWARM_ROLE_TEXT[role.key]
        const profile = resolveProfileChoice(raw) || defaultApiProfile
        return profile
          ? profileAgent(role.name, roleText, role.isLead, profile)
          : defaultAgent(role.name, roleText, role.isLead)
      })
    } else if (rawList.length > 0) {
      if (rawList.length > 8) throw rpcError('BAD_REQUEST', 'A task can configure at most 8 agents')
      specs = rawList.map((raw, index) => {
        const role = typeof raw.role === 'string' ? raw.role.trim().slice(0, 8000) : ''
        const name = index === 0 ? 'lead' : `worker-${index}`
        const profile = resolveProfileChoice(raw)
        return profile
          ? profileAgent(name, role, index === 0, profile)
          : defaultAgent(name, role, index === 0)
      })
    } else if (useApi) {
      requireAdapter()
      const profile = store.listApiProfiles().find(item => item.baseURL && item.model)
      if (!profile) throw rpcError('API_NOT_CONFIGURED', 'Configure an API profile with a base URL and model first')
      specs = [profileAgent('lead', '', true, profile)]
    } else {
      specs = [defaultAgent('lead', '', true)]
    }
    const llmService = serviceOf(ctx, 'llm')
    if (llmService && typeof llmService.resolveCallConfig === 'function') {
      for (const agent of specs) {
        if (!agent.apiProfileId) continue
        try {
          await llmService.resolveCallConfig({ provider: agent.provider, model: agent.model })
        } catch (error) {
          throw rpcError('API_MODEL_FAILED', `Could not resolve the API model for agent ${agent.name}: ${error?.message ?? String(error)}`)
        }
      }
    }
    return specs
  }

  async function createTask(payload) {
    const goal = typeof payload.goal === 'string' ? payload.goal.trim() : ''
    if (!goal) throw rpcError('BAD_REQUEST', 'Task goal is required')
    const rawCwd = typeof payload.cwd === 'string' ? payload.cwd.trim() : ''
    const cwd = rawCwd ? path.resolve(rawCwd) : ''
    if (!cwd) throw rpcError('BAD_REQUEST', 'Working directory is required')
    let stat
    try {
      stat = await fs.stat(cwd)
    } catch {
      throw rpcError('BAD_REQUEST', `Working directory does not exist: ${cwd}`)
    }
    if (!stat.isDirectory()) throw rpcError('BAD_REQUEST', `Working directory is not a directory: ${cwd}`)
    const verifyCommand = typeof payload.verifyCommand === 'string' ? payload.verifyCommand.trim() : ''
    const autoVerify = payload.autoVerify !== false
    const mode = payload.mode === 'deep-dive' ? 'deep-dive' : (payload.mode === 'swarm' ? 'swarm' : 'standard')
    const isDeepDive = mode === 'deep-dive'
    const isSwarm = mode === 'swarm'
    const repro = typeof payload.repro === 'string' ? payload.repro.trim().slice(0, 8000) : ''
    let deepDiveMaxRounds = 3
    if (isDeepDive) {
      const rawMax = payload.maxRounds !== undefined ? payload.maxRounds : payload.max_rounds
      if (rawMax !== undefined) {
        const number = Number(rawMax)
        if (!Number.isInteger(number) || number < 1 || number > 10) {
          throw rpcError('BAD_REQUEST', 'max_rounds must be an integer between 1 and 10')
        }
        deepDiveMaxRounds = number
      } else {
        deepDiveMaxRounds = Number.isInteger(config.deepDiveMaxRounds) ? config.deepDiveMaxRounds : 3
      }
    }
    let swarmMaxConcurrency = Number.isInteger(config.swarmMaxConcurrency) ? config.swarmMaxConcurrency : 3
    if (isSwarm) {
      const rawConcurrency = payload.maxConcurrency !== undefined ? payload.maxConcurrency : payload.max_concurrency
      if (rawConcurrency !== undefined) {
        const number = Number(rawConcurrency)
        if (!Number.isInteger(number) || number < 1 || number > 10) {
          throw rpcError('BAD_REQUEST', 'max_concurrency must be an integer between 1 and 10')
        }
        swarmMaxConcurrency = number
      }
    }
    const useWorktree = isSwarm && payload.useWorktree === true
    const allSpecs = await resolveAgentSpecs(payload, mode)
    const workerSpec = isSwarm ? allSpecs[1] : null
    const agents = isSwarm ? [allSpecs[0], allSpecs[2]] : allSpecs
    const controller = serviceOf(ctx, 'sessionController')
    if (!controller || typeof controller.create !== 'function' || typeof controller.prompt !== 'function') {
      throw rpcError('UNAVAILABLE', 'DSH session controller is not available')
    }

    let sessionId
    try {
      let workspaceId
      const registry = serviceOf(ctx, 'workspaceRegistry')
      if (registry && typeof registry.resolveByPath === 'function') {
        try {
          const workspace = await registry.resolveByPath(cwd)
          if (workspace && typeof workspace.path === 'string'
            && path.resolve(workspace.path).toLowerCase() === path.resolve(cwd).toLowerCase()) {
            workspaceId = workspace.id
          }
        } catch {}
      }
      const created = await controller.create(workspaceId ? { workspaceId } : { cwd })
      sessionId = created.sessionId
    } catch (error) {
      throw rpcError('CREATE_FAILED', `Could not create a DSH session: ${error?.message ?? String(error)}`)
    }

    const now = Date.now()
    const title = titleFromGoal(goal)
    const maxAttempts = config.maxVerifyAttempts
    const recordAgents = agents.map(agent => ({
      ...agent,
      sessionId: agent.isLead ? sessionId : null,
      state: agent.isLead ? 'running' : 'pending',
      error: null,
    }))
    const lead = recordAgents[0]
    store.createTask({
      id: sessionId,
      sessionId,
      title,
      goal,
      repro,
      mode,
      cwd,
      status: 'running',
      verifyCommand,
      autoVerify,
      maxAttempts,
      createdAt: now,
      updatedAt: now,
      agents: recordAgents,
      deepDive: isDeepDive
        ? { max_rounds: deepDiveMaxRounds, round: 0, stage: 'solving', rounds: [], report: null, error: null }
        : null,
      swarm: isSwarm
        ? {
            stage: 'planning',
            plan_attempts: 0,
            max_plan_attempts: Number.isInteger(config.swarmMaxPlanAttempts) ? config.swarmMaxPlanAttempts : 2,
            max_concurrency: swarmMaxConcurrency,
            max_workers: Number.isInteger(config.swarmMaxWorkers) ? config.swarmMaxWorkers : 12,
            use_worktree: useWorktree,
            worktree_root: useWorktree ? path.join(cwd, '.swarm', 'worktrees') : null,
            summary: '',
            verification_focus: '',
            worker_role: workerSpec ? workerSpec.role : SWARM_ROLE_TEXT.worker,
            worker_model: workerSpec
              ? {
                  provider: workerSpec.provider ?? null,
                  model: workerSpec.model ?? null,
                  apiProfileId: workerSpec.apiProfileId ?? null,
                  apiProfileName: workerSpec.apiProfileName ?? null,
                }
              : null,
            workers: [],
            board: [],
            board_acks: {},
            verifier: { status: 'pending' },
            report: null,
            conflict: null,
            usage: null,
            error: null,
          }
        : null,
      useApi: Boolean(lead.apiProfileId),
      llmProvider: lead.provider ?? null,
      llmModel: lead.model ?? null,
      apiProfileId: lead.apiProfileId ?? null,
      apiProfileName: lead.apiProfileName ?? null,
      verify: {
        state: 'idle', attempts: 0, maxAttempts,
        lastExitCode: null, lastOutput: '', lastRunAt: null, lastDurationMs: null,
      },
    })

    if (lead.apiProfileId) {
      try {
        const agent = liveAgentOf(ctx, sessionId)
        if (!agent || !agent.model || typeof agent.model.select !== 'function') {
          throw new Error('The task session has no live agent model to select')
        }
        const llmService = serviceOf(ctx, 'llm')
        if (llmService && typeof llmService.resolveCallConfig === 'function') {
          await llmService.resolveCallConfig({ provider: lead.provider, model: lead.model })
        }
        agent.model.select({ provider: lead.provider, model: lead.model })
      } catch (error) {
        store.updateTask(sessionId, {
          status: 'failed',
          error: `Could not select the API model: ${error?.message ?? String(error)}`,
        })
        throw rpcError('API_MODEL_FAILED', `Could not select the API model for agent ${lead.name}: ${error?.message ?? String(error)}`)
      }
    }

    try {
      const agent = liveAgentOf(ctx, sessionId)
      const titles = serviceOf(ctx, 'sessionTitle')
      if (agent && titles && typeof titles.rename === 'function') titles.rename(agent.session, title)
    } catch {}

    let promptText
    if (isDeepDive) {
      promptText = buildInitialSolverPrompt(store.getTask(sessionId))
    } else if (isSwarm) {
      promptText = buildCoordinatorPlanPrompt(store.getTask(sessionId), 1)
    } else {
      let promptAgents = recordAgents
      if (recordAgents.some(agent => !agent.isLead)) {
        const leadAgent = liveAgentOf(ctx, sessionId)
        if (leadAgent && plugin.workers && typeof plugin.workers.prepareTeam === 'function') {
          try {
            await plugin.workers.prepareTeam(store.getTask(sessionId), leadAgent)
          } catch (error) {
            log('warn', `agent-manager: could not prepare team mode for ${sessionId}: ${error?.message ?? String(error)}`)
          }
        }
        const refreshed = store.getTask(sessionId)
        if (refreshed && Array.isArray(refreshed.agents)) promptAgents = refreshed.agents
      }
      promptText = buildTaskPrompt(goal, verifyCommand, promptAgents)
    }

    try {
      await controller.prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: promptText }],
      }, new AbortController().signal)
    } catch (error) {
      const message = `Could not start the task: ${error?.message ?? String(error)}`
      store.updateTask(sessionId, { status: 'failed', error: message })
      if (isDeepDive) {
        const current = store.getTask(sessionId)
        if (current && current.deepDive) {
          store.setDeepDive(sessionId, { ...current.deepDive, stage: 'failed', error: message })
        }
      }
      if (isSwarm) {
        const current = store.getTask(sessionId)
        if (current && current.swarm) {
          store.setSwarm(sessionId, { ...current.swarm, stage: 'failed', error: message })
        }
      }
      throw rpcError('START_FAILED', `Task session was created but its prompt was rejected: ${error?.message ?? String(error)}`)
    }

    if (!isDeepDive && !isSwarm && recordAgents.some(agent => !agent.isLead)) {
      const leadAgent = liveAgentOf(ctx, sessionId)
      if (leadAgent && plugin.workers && typeof plugin.workers.spawnWorkers === 'function') {
        try {
          await plugin.workers.spawnWorkers(store.getTask(sessionId), leadAgent)
        } catch (error) {
          log('warn', `agent-manager: could not start worker agents for ${sessionId}: ${error?.message ?? String(error)}`)
        }
      } else {
        const current = store.getTask(sessionId)
        if (current && Array.isArray(current.agents)) {
          current.agents.forEach((agent, index) => {
            if (!agent.isLead) {
              store.updateTaskAgent(sessionId, index, {
                state: 'failed',
                error: 'The lead agent is not live; worker was not started',
              })
            }
          })
        }
      }
    }

    return {
      taskId: sessionId,
      task: await buildTaskSummary(plugin, store.getTask(sessionId)),
    }
  }

  async function cancelTask(payload) {
    const task = requireTask(payload.taskId)
    if (plugin.swarm && typeof plugin.swarm.cancel === 'function') {
      try {
        await plugin.swarm.cancel(task)
      } catch (error) {
        log('warn', `agent-manager: could not stop swarm run for ${task.id}: ${error?.message ?? String(error)}`)
      }
    }
    if (plugin.deepDive && typeof plugin.deepDive.cancel === 'function') {
      try {
        await plugin.deepDive.cancel(task)
      } catch (error) {
        log('warn', `agent-manager: could not stop deep-dive evaluation for ${task.id}: ${error?.message ?? String(error)}`)
      }
    }
    if (plugin.workers && typeof plugin.workers.cancelTask === 'function') {
      try {
        await plugin.workers.cancelTask(task)
      } catch (error) {
        log('warn', `agent-manager: could not stop worker agents for ${task.id}: ${error?.message ?? String(error)}`)
      }
    }
    verifyManager.cancel(task.id)
    return { task: await buildTaskSummary(plugin, store.getTask(task.id)) }
  }

  async function runVerify(payload) {
    const task = requireTask(payload.taskId)
    if (!String(task.verifyCommand ?? '').trim()) {
      throw rpcError('BAD_REQUEST', 'Set a verification command first')
    }
    if (task.mode === 'deep-dive' && plugin.deepDive && typeof plugin.deepDive.verifyNow === 'function') {
      const result = await plugin.deepDive.verifyNow(task.id)
      return {
        started: true,
        completed: true,
        verify: result,
        task: await buildTaskSummary(plugin, store.getTask(task.id)),
      }
    }
    if (task.mode === 'swarm' && plugin.swarm && typeof plugin.swarm.verifyNow === 'function') {
      const result = await plugin.swarm.verifyNow(task.id)
      return {
        started: true,
        completed: true,
        verify: result,
        task: await buildTaskSummary(plugin, store.getTask(task.id)),
      }
    }
    if (verifyManager.isRunning(task.id)) {
      return { started: false, task: await buildTaskSummary(plugin, task) }
    }
    void verifyManager.start(task.id, { manual: true })
    return { started: true, task: await buildTaskSummary(plugin, store.getTask(task.id)) }
  }

  async function retrySwarmFailed(payload) {
    const task = requireTask(payload.taskId)
    if (!plugin.swarm || typeof plugin.swarm.retryFailed !== 'function') {
      throw rpcError('UNAVAILABLE', 'Swarm retry is unavailable')
    }
    const result = await plugin.swarm.retryFailed(task.id)
    return { ...result, task: await buildTaskSummary(plugin, store.getTask(task.id)) }
  }

  async function setVerify(payload) {
    const task = requireTask(payload.taskId)
    if (verifyManager.isRunning(task.id)) {
      throw rpcError('CONFLICT', 'Verification is running; wait for it to finish or cancel the task first')
    }
    const verifyCommand = typeof payload.verifyCommand === 'string'
      ? payload.verifyCommand.trim()
      : task.verifyCommand
    const autoVerify = typeof payload.autoVerify === 'boolean' ? payload.autoVerify : task.autoVerify
    const changed = verifyCommand !== task.verifyCommand
    store.updateTask(task.id, { verifyCommand, autoVerify })
    if (changed) {
      const current = verifyManager.verifyStateOf(task)
      store.updateVerify(task.id, {
        state: 'idle', attempts: 0, lastExitCode: null, lastOutput: '', lastRunAt: null,
        lastDurationMs: null, maxAttempts: current.maxAttempts,
      })
    }
    return { task: await buildTaskSummary(plugin, store.getTask(task.id)) }
  }

  async function acceptChanges(payload) {
    const task = requireTask(payload.taskId)
    const cleared = store.clearSnapshots(task.id)
    return { cleared }
  }

  async function undoChanges(payload) {
    const task = requireTask(payload.taskId)
    const snapshots = store.getSnapshots(task.id)
    const restored = []
    const removed = []
    const failed = []
    for (const [absPath, snapshot] of Object.entries(snapshots)) {
      try {
        if (snapshot.existed === true) {
          await fs.mkdir(path.dirname(absPath), { recursive: true })
          await fs.writeFile(absPath, typeof snapshot.before === 'string' ? snapshot.before : '', 'utf8')
          restored.push(absPath)
        } else {
          try {
            await fs.unlink(absPath)
          } catch (error) {
            if (!error || error.code !== 'ENOENT') throw error
          }
          removed.push(absPath)
        }
        store.removeSnapshot(task.id, absPath)
      } catch (error) {
        failed.push({ path: absPath, message: error?.message ?? String(error) })
      }
    }
    return { restored, removed, failed }
  }

  async function removeTask(payload) {
    const task = requireTask(payload.taskId)
    if (task.status === 'running') throw rpcError('CONFLICT', 'Cancel the task before removing it')
    if (verifyManager.isRunning(task.id)) throw rpcError('CONFLICT', 'Wait for verification to finish first')
    if (verifyManager.verifyStateOf(task).state === 'running') {
      throw rpcError('CONFLICT', 'Wait for verification to finish first')
    }
    if (plugin.workers && typeof plugin.workers.isTaskBusy === 'function' && plugin.workers.isTaskBusy(task)) {
      throw rpcError('CONFLICT', 'Wait for worker agents to finish first')
    }
    if (plugin.deepDive && typeof plugin.deepDive.isRunning === 'function' && plugin.deepDive.isRunning(task.id)) {
      throw rpcError('CONFLICT', 'Wait for the deep-dive evaluation to finish or cancel the task first')
    }
    if (plugin.swarm && typeof plugin.swarm.isRunning === 'function' && plugin.swarm.isRunning(task.id)) {
      throw rpcError('CONFLICT', 'Wait for the swarm run to finish or cancel the task first')
    }
    store.removeTask(task.id)
    return { removed: true }
  }

  async function saveApiProfile(payload) {
    if (typeof plugin.listPublicApiProfiles !== 'function' || typeof store.saveApiProfile !== 'function') {
      throw rpcError('UNAVAILABLE', 'API settings are unavailable')
    }
    const id = typeof payload.id === 'string' ? payload.id.trim() : ''
    const existing = id ? store.getApiProfile(id) : null
    if (id && !existing) throw rpcError('NOT_FOUND', `API profile not found: ${id}`)
    const name = typeof payload.name === 'string' ? payload.name.trim() : (existing ? existing.name : '')
    const baseURL = typeof payload.baseURL === 'string' ? payload.baseURL.trim() : (existing ? existing.baseURL : '')
    const model = typeof payload.model === 'string' ? payload.model.trim() : (existing ? existing.model : '')
    if (!baseURL) throw rpcError('BAD_REQUEST', 'API base URL is required')
    if (!model) throw rpcError('BAD_REQUEST', 'API model is required')
    try {
      const url = new URL(baseURL)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('bad protocol')
    } catch {
      throw rpcError('BAD_REQUEST', 'API base URL must be a valid http(s) URL')
    }
    const input = { ...(id ? { id } : {}), name: name || model, baseURL, model }
    if (payload.clearApiKey === true) input.apiKey = ''
    else if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) input.apiKey = payload.apiKey.trim()
    if (payload.contextWindow !== undefined) {
      if (!Number.isFinite(Number(payload.contextWindow))) throw rpcError('BAD_REQUEST', 'contextWindow must be a number')
      input.contextWindow = Number(payload.contextWindow)
    }
    if (payload.maxTokens !== undefined) {
      if (!Number.isFinite(Number(payload.maxTokens))) throw rpcError('BAD_REQUEST', 'maxTokens must be a number')
      input.maxTokens = Number(payload.maxTokens)
    }
    let saved
    try {
      saved = store.saveApiProfile(input)
    } catch (error) {
      throw rpcError(error?.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'BAD_REQUEST', error?.message ?? String(error))
    }
    if (typeof plugin.syncApiAdapterRoutes === 'function') {
      try { plugin.syncApiAdapterRoutes() } catch {}
    }
    const apis = plugin.listPublicApiProfiles()
    return { profile: apis.find(profile => profile.id === saved.id) || null, apis }
  }

  async function deleteApiProfile(payload) {
    if (typeof store.deleteApiProfile !== 'function' || typeof plugin.listPublicApiProfiles !== 'function') {
      throw rpcError('UNAVAILABLE', 'API settings are unavailable')
    }
    const id = typeof payload.id === 'string' ? payload.id.trim() : ''
    if (!id) throw rpcError('BAD_REQUEST', 'id is required')
    const existing = store.getApiProfile(id)
    if (!existing) throw rpcError('NOT_FOUND', `API profile not found: ${id}`)
    const usedByTask = store.listTasks().some(task =>
      Array.isArray(task.agents)
        ? task.agents.some(agent => agent.apiProfileId === id)
        : task.apiProfileId === id)
    if (usedByTask) throw rpcError('CONFLICT', 'API profile is used by existing tasks')
    store.deleteApiProfile(id)
    if (typeof plugin.syncApiAdapterRoutes === 'function') {
      try { plugin.syncApiAdapterRoutes() } catch {}
    }
    return { apis: plugin.listPublicApiProfiles() }
  }

  async function testApiConfig(payload) {
    const id = typeof payload.id === 'string' ? payload.id.trim() : ''
    const existing = id ? store.getApiProfile(id) : null
    if (id && !existing) throw rpcError('NOT_FOUND', `API profile not found: ${id}`)
    const current = existing && typeof plugin.getApiConfigForProvider === 'function'
      ? (plugin.getApiConfigForProvider(apiProviderRoute(existing.id)) || {})
      : {}
    const envKey = typeof plugin.getEnvApiKey === 'function' ? plugin.getEnvApiKey() : ''
    const fallbackKey = current.apiKey || envKey
    const draft = normalizeApiConfig({
      ...current,
      ...(fallbackKey ? { apiKey: fallbackKey } : {}),
      ...(typeof payload.baseURL === 'string' ? { baseURL: payload.baseURL.trim() } : {}),
      ...(typeof payload.model === 'string' ? { model: payload.model.trim() } : {}),
      ...(typeof payload.apiKey === 'string' && payload.apiKey.trim() ? { apiKey: payload.apiKey.trim() } : {}),
      ...(payload.contextWindow !== undefined ? { contextWindow: payload.contextWindow } : {}),
      ...(payload.maxTokens !== undefined ? { maxTokens: payload.maxTokens } : {}),
    })
    if (!draft.baseURL) throw rpcError('BAD_REQUEST', 'API base URL is required')
    const controller = new AbortController()
    const timer = setTimeout(() => {
      try { controller.abort() } catch {}
    }, 15000)
    try {
      const models = await listApiModels(draft, controller.signal)
      return { models, count: models.length }
    } catch (error) {
      throw rpcError('API_TEST_FAILED', `API connection test failed: ${error?.message ?? String(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    snapshot,
    detail,
    createTask,
    cancelTask,
    runVerify,
    retrySwarmFailed,
    setVerify,
    acceptChanges,
    undoChanges,
    removeTask,
    saveApiProfile,
    deleteApiProfile,
    testApiConfig,
  }
}

/**
 * @param {{ ctx: any, store: any, config: any, log: Function, verifyManager: any }} plugin
 */
export function createRpcHandler(plugin) {
  const endpoints = createRpcEndpoints(plugin)
  return async function handler(method, payload) {
    try {
      if (typeof method !== 'string' || !Object.prototype.hasOwnProperty.call(endpoints, method)) {
        throw rpcError('BAD_REQUEST', `unknown method "${String(method)}"`)
      }
      const input = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
      const value = await endpoints[method](input)
      return { ok: true, value: value ?? {} }
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : 'INTERNAL'
      if (code === 'INTERNAL') {
        try { plugin.log('warn', `agent-manager: UI request failed: ${error?.stack ?? error}`) } catch {}
      }
      return {
        ok: false,
        error: {
          code,
          message: error?.message ? String(error.message) : 'Internal error while handling the Agent Manager request',
          details: {},
        },
      }
    }
  }
}

function readJsonBody(request, limitBytes = 1_048_576) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let settled = false
    const finish = (value, error) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(value)
    }
    request.on('data', chunk => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      total += buffer.length
      if (total > limitBytes) {
        finish(null)
        return
      }
      chunks.push(buffer)
    })
    request.on('end', () => {
      try {
        finish(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        finish(null)
      }
    })
    request.on('error', error => finish(null, error))
  })
}

function stripPort(host) {
  if (host.startsWith('[')) {
    const end = host.indexOf(']')
    return end === -1 ? host : host.slice(0, end + 1)
  }
  const colon = host.indexOf(':')
  return colon === -1 ? host : host.slice(0, colon)
}

function normalizeHost(value) {
  return String(value).trim().toLowerCase().replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '')
}

function isLoopbackName(hostname) {
  const name = normalizeHost(hostname)
  if (name === 'localhost' || name === '::1') return true
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name)) return true
  return /^::ffff:127\./.test(name)
}

function isTrustedLocalRequest(request, webServer) {
  const headers = request.headers ?? {}
  const rawHost = String(headers.host ?? '')
  if (rawHost.length === 0) return false
  const hostname = stripPort(rawHost)
  if (!isLoopbackName(hostname)) {
    let bindHost
    try {
      bindHost = webServer.host
    } catch {}
    if (typeof bindHost !== 'string' || normalizeHost(bindHost) !== normalizeHost(hostname)) return false
  }
  const site = String(headers['sec-fetch-site'] ?? '').toLowerCase()
  if (site === 'cross-site') return false
  const origin = headers.origin
  if (typeof origin === 'string' && origin.length > 0) {
    try {
      const parsed = new URL(origin)
      if (normalizeHost(parsed.host) !== normalizeHost(rawHost)) return false
    } catch {
      return false
    }
  }
  return true
}

function installWebRoute(handler, webServer, log) {
  const route = {
    kind: 'prefix',
    path: RPC_CHANNEL,
    async handler(request, response) {
      try {
        if (request.method !== 'POST') {
          response.writeHead(405, { 'content-type': 'text/plain' })
          response.end('method not allowed')
          return
        }
        if (!isTrustedLocalRequest(request, webServer)) {
          response.writeHead(403, { 'content-type': 'text/plain' })
          response.end('forbidden')
          return
        }
        const contentType = String(request.headers?.['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase()
        if (contentType !== 'application/json') {
          response.writeHead(415, { 'content-type': 'text/plain' })
          response.end('content type must be application/json')
          return
        }
        const body = await readJsonBody(request)
        if (body === null || typeof body !== 'object' || body.type !== 'client-request' || typeof body.method !== 'string') {
          response.writeHead(400, { 'content-type': 'text/plain' })
          response.end('invalid envelope')
          return
        }
        const prefix = `${RPC_CHANNEL}/`
        const pathname = String(request.url ?? '').split('?', 1)[0]
        if (!pathname.startsWith(prefix)) {
          response.writeHead(404, { 'content-type': 'text/plain' })
          response.end('not found')
          return
        }
        let method
        try {
          method = decodeURIComponent(pathname.slice(prefix.length))
        } catch {
          response.writeHead(400, { 'content-type': 'text/plain' })
          response.end('bad method')
          return
        }
        if (!method || method.includes('/') || method === '.' || method === '..') {
          response.writeHead(404, { 'content-type': 'text/plain' })
          response.end('not found')
          return
        }
        const result = await handler(method, body.payload)
        response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        response.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result }))
      } catch (error) {
        try { log('warn', `agent-manager: fallback RPC route failed: ${error?.message ?? String(error)}`) } catch {}
        if (!response.headersSent) response.writeHead(500, { 'content-type': 'text/plain' })
        response.end('internal error')
      }
    },
  }
  return webServer.register(route)
}

/**
 * Install the UI channel, preferring the authenticated Connection carrier.
 * @param {{ ctx: any, store: any, config: any, log: Function, verifyManager: any }} plugin
 */
export function installRpc(plugin, handlerArg) {
  const { ctx, log } = plugin
  const handler = typeof handlerArg === 'function' ? handlerArg : createRpcHandler(plugin)
  let dispose = null
  let carrier = 'none'

  const teardown = () => {
    if (dispose === null) return
    const current = dispose
    dispose = null
    carrier = 'none'
    try {
      const result = current()
      if (result !== null && typeof result === 'object' && typeof result.then === 'function') result.catch(() => {})
    } catch {}
  }

  const install = () => {
    if (dispose !== null) return
    const connection = serviceOf(ctx, 'connection')
    if (connection && connection.rpc && typeof connection.rpc.handle === 'function') {
      try {
        dispose = connection.rpc.handle(RPC_CHANNEL, (method, payload) => handler(method, payload))
        carrier = 'connection'
        return
      } catch (error) {
        try { log('warn', `agent-manager: Connection RPC registration failed; trying the Web route: ${error?.message ?? String(error)}`) } catch {}
      }
    }
    const webServer = serviceOf(ctx, 'webServer')
    if (webServer && typeof webServer.register === 'function') {
      try {
        dispose = installWebRoute(handler, webServer, log)
        carrier = 'webserver'
        return
      } catch (error) {
        try { log('warn', `agent-manager: fallback RPC route registration failed: ${error?.message ?? String(error)}`) } catch {}
      }
    }
    try { log('warn', 'agent-manager: no Host RPC carrier available; the Agent Manager page cannot load data') } catch {}
  }

  install()
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], () => {
      if (carrier === 'connection') return
      teardown()
      install()
    })
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => teardown, 'agent-manager: UI RPC')
  }
  return teardown
}

export const RPC_TEST = { buildChanges, buildTaskSummary, titleFromGoal, buildTaskPrompt }
