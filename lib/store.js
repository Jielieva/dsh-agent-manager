/**
 * Durable task records and pre-edit file snapshots for Agent Manager.
 * All state lives in one JSON file under the plugin data directory.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'

const STATE_VERSION = 1
const TASK_STATUSES = new Set(['running', 'completed', 'failed', 'cancelled'])
const VERIFY_STATES = new Set(['idle', 'running', 'passed', 'failed', 'exhausted'])
const AGENT_STATES = new Set(['pending', 'spawning', 'running', 'completed', 'failed', 'cancelled'])
const DEEP_DIVE_STAGES = new Set([
  'idle', 'solving', 'criticizing', 'verifying', 'repairing',
  'done', 'circuit-broken', 'failed', 'cancelled',
])
const FINDING_SEVERITIES = new Set(['high', 'medium', 'low'])
const SWARM_STAGES = new Set(['idle', 'planning', 'dispatching', 'running', 'waiting', 'verifying', 'passed', 'failed', 'partial_success', 'cancelled'])
const SWARM_WORKER_STATES = new Set(['queued', 'running', 'waiting', 'done', 'failed', 'timed_out', 'cancelled'])
const SWARM_BOARD_TOPICS = new Set(['interface_change', 'dependency_ready', 'blocker', 'question', 'done', 'failed'])
const SWARM_VERIFIER_STATES = new Set(['pending', 'running', 'passed', 'failed', 'error', 'cancelled'])
const LEGACY_API_PROFILE_ID = 'legacy'
const DEFAULT_API_PROFILE = {
  contextWindow: 128000,
  maxTokens: 8192,
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function boundedString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

function boundedInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

function makeApiProfileId(usedIds) {
  let id
  do {
    id = `api-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  } while (usedIds && usedIds.has(id))
  return id
}

function normalizeApiProfile(raw, index = 0, usedIds) {
  const value = isPlainObject(raw) ? raw : {}
  let id = boundedString(value.id).trim()
  if (!id) id = makeApiProfileId(usedIds)
  return {
    id,
    name: (boundedString(value.name).trim() || `API ${index + 1}`).slice(0, 80),
    baseURL: boundedString(value.baseURL).trim(),
    apiKey: boundedString(value.apiKey).trim(),
    model: boundedString(value.model).trim(),
    contextWindow: boundedInt(value.contextWindow, DEFAULT_API_PROFILE.contextWindow, 1024, 4000000),
    maxTokens: boundedInt(value.maxTokens, DEFAULT_API_PROFILE.maxTokens, 1, 200000),
  }
}

function normalizeTaskAgent(raw, index) {
  const value = isPlainObject(raw) ? raw : {}
  const isLead = index === 0
  const name = boundedString(value.name).trim() || (isLead ? 'lead' : `worker-${index}`)
  const rawState = boundedString(value.state).trim()
  const sessionId = boundedString(value.sessionId).trim()
  let state = AGENT_STATES.has(rawState) ? rawState : (isLead ? 'running' : 'pending')
  if (!isLead && state === 'running' && !sessionId) state = 'pending'
  return {
    name,
    role: boundedString(value.role).slice(0, 8000),
    isLead,
    provider: typeof value.provider === 'string' && value.provider ? value.provider : null,
    model: typeof value.model === 'string' && value.model ? value.model : null,
    apiProfileId: typeof value.apiProfileId === 'string' && value.apiProfileId ? value.apiProfileId : null,
    apiProfileName: typeof value.apiProfileName === 'string' && value.apiProfileName ? value.apiProfileName : null,
    teamTaskId: typeof value.teamTaskId === 'string' && value.teamTaskId ? value.teamTaskId : null,
    sessionId: sessionId || null,
    state,
    error: typeof value.error === 'string' && value.error ? value.error : null,
  }
}

function normalizeVerify(raw, fallbackMaxAttempts) {
  const value = isPlainObject(raw) ? raw : {}
  const attempts = Number.isInteger(value.attempts) && value.attempts >= 0 ? value.attempts : 0
  const maxAttempts = Number.isInteger(value.maxAttempts) && value.maxAttempts >= 1
    ? value.maxAttempts
    : fallbackMaxAttempts
  return {
    state: VERIFY_STATES.has(value.state) ? value.state : 'idle',
    attempts,
    maxAttempts,
    lastExitCode: Number.isFinite(value.lastExitCode) ? value.lastExitCode : null,
    lastOutput: boundedString(value.lastOutput),
    lastRunAt: Number.isFinite(value.lastRunAt) ? value.lastRunAt : null,
    lastDurationMs: Number.isFinite(value.lastDurationMs) ? value.lastDurationMs : null,
  }
}

function normalizeStringArray(raw, maxItems = 20, maxLength = 2000) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const text = item.trim()
    if (!text) continue
    out.push(text.slice(0, maxLength))
    if (out.length >= maxItems) break
  }
  return out
}

function normalizeUsage(raw) {
  const value = isPlainObject(raw) ? raw : {}
  const inputTokens = boundedInt(value.inputTokens, 0, 0, 1_000_000_000_000)
  const outputTokens = boundedInt(value.outputTokens, 0, 0, 1_000_000_000_000)
  const cacheReadTokens = boundedInt(value.cacheReadTokens, 0, 0, 1_000_000_000_000)
  const cacheWriteTokens = boundedInt(value.cacheWriteTokens, 0, 0, 1_000_000_000_000)
  const reasoningTokens = boundedInt(value.reasoningTokens, 0, 0, 1_000_000_000_000)
  const explicitTotal = boundedInt(value.totalTokens, -1, -1, 4_000_000_000_000)
  const totalTokens = explicitTotal >= 0
    ? explicitTotal
    : inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
  return { inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens }
}

function normalizeDeepDiveUsage(raw) {
  const value = isPlainObject(raw) ? raw : {}
  return {
    solver: normalizeUsage(value.solver),
    critic: normalizeUsage(value.critic),
    verifier: normalizeUsage(value.verifier),
    total: normalizeUsage(value.total),
  }
}

function normalizeCriticFinding(raw) {
  const value = isPlainObject(raw) ? raw : {}
  return {
    severity: FINDING_SEVERITIES.has(value.severity) ? value.severity : 'medium',
    counter_example: boundedString(value.counter_example).slice(0, 6000),
  }
}

function normalizeHostVerify(raw) {
  if (!isPlainObject(raw)) return null
  return {
    ran: raw.ran === true,
    exit_code: Number.isFinite(raw.exit_code) ? raw.exit_code : null,
    timed_out: raw.timed_out === true,
    output: boundedString(raw.output).slice(0, 8000),
  }
}

function normalizeRoundUsage(raw) {
  const value = isPlainObject(raw) ? raw : {}
  return {
    solver: normalizeUsage(value.solver),
    critic: normalizeUsage(value.critic),
    verifier: normalizeUsage(value.verifier),
  }
}

function normalizeDeepDiveRound(raw, index) {
  const value = isPlainObject(raw) ? raw : {}
  return {
    round: Number.isInteger(value.round) && value.round >= 1 ? value.round : index + 1,
    hypothesis: boundedString(value.hypothesis).slice(0, 16000),
    patch_diff: boundedString(value.patch_diff).slice(0, 16000),
    critic_findings: Array.isArray(value.critic_findings)
      ? value.critic_findings.filter(isPlainObject).slice(0, 20).map(normalizeCriticFinding)
      : [],
    verifier_status: value.verifier_status === 'PASS' ? 'PASS' : 'FAIL',
    evidence_log: boundedString(value.evidence_log).slice(0, 12000),
    critic_summary: boundedString(value.critic_summary).slice(0, 4000),
    residual_risks: normalizeStringArray(value.residual_risks, 20, 3000),
    changes_summary: boundedString(value.changes_summary).slice(0, 4000),
    host_verify: normalizeHostVerify(value.host_verify),
    round_usage: normalizeRoundUsage(value.round_usage),
    verdict: ['passed', 'continue', 'circuit-broken', 'failed'].includes(value.verdict)
      ? value.verdict
      : 'continue',
    error: typeof value.error === 'string' && value.error ? value.error.slice(0, 3000) : null,
    started_at: Number.isFinite(value.started_at) ? value.started_at : null,
    finished_at: Number.isFinite(value.finished_at) ? value.finished_at : null,
  }
}

function normalizeDeepDiveReport(raw, fallbackRoundCount = 0) {
  if (!isPlainObject(raw)) return null
  return {
    converged: raw.converged === true,
    circuit_broken: raw.circuit_broken === true,
    breaker_reason: ['max-rounds', 'repeated-verifier-failure'].includes(raw.breaker_reason)
      ? raw.breaker_reason
      : null,
    best_round: Number.isInteger(raw.best_round) && raw.best_round >= 0 ? raw.best_round : 0,
    rounds: Number.isInteger(raw.rounds) && raw.rounds >= 0 ? raw.rounds : fallbackRoundCount,
    final_solution: boundedString(raw.final_solution).slice(0, 16000),
    change_summary: boundedString(raw.change_summary).slice(0, 8000),
    patch_diff: boundedString(raw.patch_diff).slice(0, 16000),
    verified_boundaries: boundedString(raw.verified_boundaries).slice(0, 12000),
    uncovered_risks: boundedString(raw.uncovered_risks).slice(0, 12000),
    generated_at: Number.isFinite(raw.generated_at) ? raw.generated_at : null,
  }
}

function normalizeDeepDive(raw, defaultMaxRounds = 3) {
  const value = isPlainObject(raw) ? raw : {}
  const maxRounds = boundedInt(value.max_rounds, defaultMaxRounds, 1, 10)
  const rounds = Array.isArray(value.rounds)
    ? value.rounds.slice(-maxRounds).map(normalizeDeepDiveRound)
    : []
  return {
    max_rounds: maxRounds,
    round: boundedInt(value.round, 0, 0, 100),
    stage: DEEP_DIVE_STAGES.has(value.stage) ? value.stage : 'idle',
    rounds,
    report: normalizeDeepDiveReport(value.report, rounds.length),
    error: typeof value.error === 'string' && value.error ? value.error.slice(0, 3000) : null,
    usage: normalizeDeepDiveUsage(value.usage),
  }
}

function normalizeSwarmBoardMessage(raw) {
  const value = isPlainObject(raw) ? raw : {}
  const topic = boundedString(value.topic).trim()
  const to = boundedString(value.to).trim()
  return {
    id: boundedString(value.id, `msg_${Math.random().toString(36).slice(2)}`).slice(0, 80),
    ts: Number.isFinite(value.ts) ? value.ts : Math.floor(Date.now() / 1000),
    from: boundedString(value.from).slice(0, 80),
    to: (to || '@all').slice(0, 80),
    topic: SWARM_BOARD_TOPICS.has(topic) ? topic : 'question',
    summary: boundedString(value.summary).slice(0, 4000),
    affected_symbols: normalizeStringArray(value.affected_symbols, 40, 300),
    ref_files: normalizeStringArray(value.ref_files, 60, 400),
    requires_ack: value.requires_ack === true,
  }
}

function normalizeSwarmWorker(raw, index) {
  const value = isPlainObject(raw) ? raw : {}
  const state = boundedString(value.status).trim()
  return {
    name: (boundedString(value.name, `worker-${index + 1}`).trim() || `worker-${index + 1}`).slice(0, 64),
    goal: boundedString(value.goal).slice(0, 4000),
    file_scope: normalizeStringArray(value.file_scope, 200, 400),
    status: SWARM_WORKER_STATES.has(state) ? state : 'queued',
    session_id: typeof value.session_id === 'string' && value.session_id ? value.session_id : null,
    summary: boundedString(value.summary).slice(0, 6000),
    error: typeof value.error === 'string' && value.error ? value.error.slice(0, 2000) : null,
    started_at: Number.isFinite(value.started_at) ? value.started_at : null,
    finished_at: Number.isFinite(value.finished_at) ? value.finished_at : null,
    last_read_id: typeof value.last_read_id === 'string' && value.last_read_id ? value.last_read_id : null,
    waiting_for: typeof value.waiting_for === 'string' && value.waiting_for ? value.waiting_for : null,
    worktree_path: typeof value.worktree_path === 'string' && value.worktree_path ? value.worktree_path : null,
    changed_files: normalizeStringArray(value.changed_files, 200, 400),
    blockers: normalizeStringArray(value.blockers, 40, 2000),
    interface_changes: normalizeStringArray(value.interface_changes, 40, 500),
    usage: normalizeUsage(value.usage),
  }
}

function normalizeSwarmBoard(raw) {
  if (!Array.isArray(raw)) return []
  return raw.slice(-300).filter(isPlainObject).map(normalizeSwarmBoardMessage)
}

function normalizeSwarmAcks(raw) {
  const out = {}
  if (!isPlainObject(raw)) return out
  for (const [id, list] of Object.entries(raw).slice(0, 300)) {
    out[String(id).slice(0, 80)] = normalizeStringArray(list, 30, 80)
  }
  return out
}

function normalizeSwarmVerifier(raw) {
  const value = isPlainObject(raw) ? raw : {}
  const state = boundedString(value.status).trim()
  return {
    status: SWARM_VERIFIER_STATES.has(state) ? state : 'pending',
    summary: boundedString(value.summary).slice(0, 6000),
    evidence_log: boundedString(value.evidence_log).slice(0, 12000),
    unresolved_issues: normalizeStringArray(value.unresolved_issues, 40, 3000),
    session_id: typeof value.session_id === 'string' && value.session_id ? value.session_id : null,
    started_at: Number.isFinite(value.started_at) ? value.started_at : null,
    finished_at: Number.isFinite(value.finished_at) ? value.finished_at : null,
    error: typeof value.error === 'string' && value.error ? value.error.slice(0, 2000) : null,
    usage: normalizeUsage(value.usage),
  }
}

function normalizeSwarmReport(raw) {
  if (!isPlainObject(raw)) return null
  const conclusion = ['PASS', 'FAIL', 'PARTIAL'].includes(raw.conclusion)
    ? raw.conclusion
    : (raw.passed === true ? 'PASS' : 'FAIL')
  return {
    passed: raw.passed === true,
    conclusion,
    summary: boundedString(raw.summary).slice(0, 6000),
    verified_boundaries: boundedString(raw.verified_boundaries).slice(0, 12000),
    unresolved_issues: normalizeStringArray(raw.unresolved_issues, 40, 3000),
    board_highlights: Array.isArray(raw.board_highlights) ? raw.board_highlights.filter(isPlainObject).slice(-40).map(normalizeSwarmBoardMessage) : [],
    worker_summaries: Array.isArray(raw.worker_summaries)
      ? raw.worker_summaries.filter(isPlainObject).slice(0, 30).map(item => ({
        name: boundedString(item.name).slice(0, 64),
        status: boundedString(item.status).slice(0, 30),
        files: normalizeStringArray(item.files, 200, 400),
        duration_ms: Number.isFinite(item.duration_ms) ? item.duration_ms : null,
        tokens: Number.isFinite(item.tokens) ? item.tokens : 0,
        summary: boundedString(item.summary).slice(0, 6000),
        error: typeof item.error === 'string' && item.error ? item.error.slice(0, 2000) : null,
      }))
      : [],
    total_duration_ms: Number.isFinite(raw.total_duration_ms) ? raw.total_duration_ms : null,
    usage: isPlainObject(raw.usage) ? {
      coordinator: normalizeUsage(raw.usage.coordinator),
      workers: normalizeUsage(raw.usage.workers),
      verifier: normalizeUsage(raw.usage.verifier),
      total: normalizeUsage(raw.usage.total),
    } : null,
    generated_at: Number.isFinite(raw.generated_at) ? raw.generated_at : null,
  }
}

function normalizeSwarm(raw) {
  const value = isPlainObject(raw) ? raw : {}
  const workerModel = isPlainObject(value.worker_model) ? value.worker_model : {}
  return {
    stage: SWARM_STAGES.has(value.stage) ? value.stage : 'idle',
    plan_attempts: boundedInt(value.plan_attempts, 0, 0, 20),
    max_plan_attempts: boundedInt(value.max_plan_attempts, 2, 1, 10),
    max_concurrency: boundedInt(value.max_concurrency, 3, 1, 10),
    max_workers: boundedInt(value.max_workers, 12, 1, 30),
    use_worktree: value.use_worktree === true,
    worktree_root: typeof value.worktree_root === 'string' && value.worktree_root ? value.worktree_root : null,
    summary: boundedString(value.summary).slice(0, 4000),
    verification_focus: boundedString(value.verification_focus).slice(0, 4000),
    worker_role: boundedString(value.worker_role).slice(0, 8000),
    worker_model: {
      provider: typeof workerModel.provider === 'string' && workerModel.provider ? workerModel.provider : null,
      model: typeof workerModel.model === 'string' && workerModel.model ? workerModel.model : null,
      apiProfileId: typeof workerModel.apiProfileId === 'string' && workerModel.apiProfileId ? workerModel.apiProfileId : null,
      apiProfileName: typeof workerModel.apiProfileName === 'string' && workerModel.apiProfileName ? workerModel.apiProfileName : null,
    },
    workers: Array.isArray(value.workers) ? value.workers.filter(isPlainObject).slice(0, 30).map(normalizeSwarmWorker) : [],
    board: normalizeSwarmBoard(value.board),
    board_acks: normalizeSwarmAcks(value.board_acks),
    verifier: normalizeSwarmVerifier(value.verifier),
    report: normalizeSwarmReport(value.report),
    conflict: isPlainObject(value.conflict) ? {
      worker: boundedString(value.conflict.worker).slice(0, 64),
      file: boundedString(value.conflict.file).slice(0, 400),
      reason: boundedString(value.conflict.reason).slice(0, 2000),
    } : null,
    usage: isPlainObject(value.usage) ? {
      coordinator: normalizeUsage(value.usage.coordinator),
      workers: normalizeUsage(value.usage.workers),
      verifier: normalizeUsage(value.usage.verifier),
      total: normalizeUsage(value.usage.total),
    } : {
      coordinator: normalizeUsage(null),
      workers: normalizeUsage(null),
      verifier: normalizeUsage(null),
      total: normalizeUsage(null),
    },
    error: typeof value.error === 'string' && value.error ? value.error.slice(0, 3000) : null,
  }
}

function normalizeTask(raw, defaultMaxAttempts) {
  if (!isPlainObject(raw)) return null
  const id = boundedString(raw.id).trim()
  const sessionId = boundedString(raw.sessionId, id).trim()
  if (!id || !sessionId) return null
  const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now()
  const rawAgents = Array.isArray(raw.agents) ? raw.agents.filter(isPlainObject).slice(0, 8) : []
  let agents
  if (rawAgents.length > 0) {
    agents = rawAgents.map((agent, index) => normalizeTaskAgent(agent, index))
  } else {
    const leadState = raw.status === 'completed' ? 'completed'
      : raw.status === 'failed' ? 'failed'
        : raw.status === 'cancelled' ? 'cancelled' : 'running'
    agents = [normalizeTaskAgent({
      name: 'lead', role: '', isLead: true,
      provider: raw.llmProvider ?? null,
      model: raw.llmModel ?? null,
      apiProfileId: raw.apiProfileId ?? null,
      apiProfileName: raw.apiProfileName ?? null,
      sessionId,
      state: leadState,
    }, 0)]
  }
  agents[0].sessionId = sessionId
  const lead = agents[0]
  return {
    id,
    sessionId,
    title: boundedString(raw.title, 'Untitled task').slice(0, 120) || 'Untitled task',
    goal: boundedString(raw.goal),
    repro: boundedString(raw.repro).slice(0, 8000),
    mode: raw.mode === 'deep-dive' ? 'deep-dive' : raw.mode === 'swarm' ? 'swarm' : 'standard',
    cwd: boundedString(raw.cwd),
    status: TASK_STATUSES.has(raw.status) ? raw.status : 'running',
    verifyCommand: boundedString(raw.verifyCommand),
    autoVerify: raw.autoVerify !== false,
    maxAttempts: Number.isInteger(raw.maxAttempts) && raw.maxAttempts >= 1 ? raw.maxAttempts : defaultMaxAttempts,
    createdAt,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt,
    error: typeof raw.error === 'string' && raw.error ? raw.error : null,
    agents,
    useApi: raw.useApi === true || Boolean(lead.apiProfileId),
    llmProvider: lead.provider ?? (typeof raw.llmProvider === 'string' && raw.llmProvider ? raw.llmProvider : null),
    llmModel: lead.model ?? (typeof raw.llmModel === 'string' && raw.llmModel ? raw.llmModel : null),
    apiProfileId: lead.apiProfileId,
    apiProfileName: lead.apiProfileName,
    deepDive: raw.mode === 'deep-dive' || isPlainObject(raw.deepDive)
      ? normalizeDeepDive(raw.deepDive)
      : null,
    swarm: raw.mode === 'swarm' || isPlainObject(raw.swarm)
      ? normalizeSwarm(raw.swarm)
      : null,
    verify: normalizeVerify(raw.verify, defaultMaxAttempts),
  }
}

function normalizeSnapshots(raw) {
  const out = {}
  if (!isPlainObject(raw)) return out
  for (const [taskId, entries] of Object.entries(raw)) {
    if (!isPlainObject(entries)) continue
    const taskSnapshots = {}
    for (const [absPath, entry] of Object.entries(entries)) {
      if (!isPlainObject(entry)) continue
      if (typeof absPath !== 'string' || !absPath) continue
      if (entry.existed !== true && entry.existed !== false) continue
      taskSnapshots[absPath] = {
        existed: entry.existed,
        before: typeof entry.before === 'string' ? entry.before : null,
        updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
      }
    }
    if (Object.keys(taskSnapshots).length > 0) out[taskId] = taskSnapshots
  }
  return out
}

function normalizeState(raw, defaultMaxAttempts) {
  const source = isPlainObject(raw) ? raw : {}
  const tasks = {}
  const rawTasks = isPlainObject(source.tasks) ? source.tasks : {}
  for (const [id, rawTask] of Object.entries(rawTasks)) {
    const task = normalizeTask(rawTask, defaultMaxAttempts)
    if (task) tasks[id] = task
  }
  const apis = []
  const usedIds = new Set()
  const rawApis = Array.isArray(source.apis) ? source.apis : []
  for (const rawProfile of rawApis) {
    if (!isPlainObject(rawProfile)) continue
    const candidateId = boundedString(rawProfile.id).trim()
    if (candidateId && usedIds.has(candidateId)) continue
    const profile = normalizeApiProfile(rawProfile, apis.length, usedIds)
    if (usedIds.has(profile.id)) continue
    usedIds.add(profile.id)
    apis.push(profile)
  }
  if (apis.length === 0 && isPlainObject(source.api)) {
    const legacy = source.api
    if (boundedString(legacy.baseURL).trim() || boundedString(legacy.model).trim() || boundedString(legacy.apiKey).trim()) {
      apis.push(normalizeApiProfile({
        ...legacy,
        id: LEGACY_API_PROFILE_ID,
        name: boundedString(legacy.name).trim() || 'API 1',
      }, 0, usedIds))
    }
  }
  return {
    version: STATE_VERSION,
    tasks,
    snapshots: normalizeSnapshots(source.snapshots),
    apis,
  }
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value)
}

/**
 * @param {{
 *   dir: string,
 *   log?: (level: string, message: string) => void,
 *   limits?: { snapshotMaxFileBytes?: number, snapshotMaxTotalBytes?: number },
 *   defaultMaxAttempts?: number,
 * }} options
 */
export function createTaskStore(options) {
  const { dir, log = () => {}, limits = {}, defaultMaxAttempts = 3 } = options || {}
  if (typeof dir !== 'string' || !dir) throw new Error('createTaskStore requires a dir')
  const file = join(dir, 'state.json')
  const snapshotMaxFileBytes = Number.isFinite(limits.snapshotMaxFileBytes)
    ? limits.snapshotMaxFileBytes
    : 262144
  const snapshotMaxTotalBytes = Number.isFinite(limits.snapshotMaxTotalBytes)
    ? limits.snapshotMaxTotalBytes
    : 4194304

  let state = { version: STATE_VERSION, tasks: {}, snapshots: {}, apis: [] }
  let loaded = false
  let loading = null
  let saveTimer = null
  let saveChain = Promise.resolve()
  let disposed = false

  async function load() {
    if (loaded) return state
    if (loading) return loading
    loading = (async () => {
      try {
        const text = await fs.readFile(file, 'utf8')
        state = normalizeState(JSON.parse(text), defaultMaxAttempts)
      } catch (error) {
        if (error && error.code !== 'ENOENT') {
          log('warn', `agent-manager: could not read ${file}: ${error?.message ?? String(error)}; starting with an empty task list`)
          try {
            await fs.rename(file, `${file}.bad-${Date.now()}`)
          } catch {}
        }
        state = { version: STATE_VERSION, tasks: {}, snapshots: {}, apis: [] }
      }
      loaded = true
      return state
    })()
    try {
      return await loading
    } finally {
      loading = null
    }
  }

  function scheduleSave() {
    if (disposed) return
    if (saveTimer) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      queuePersist()
    }, 60)
    if (typeof saveTimer.unref === 'function') saveTimer.unref()
  }

  function queuePersist() {
    const snapshot = JSON.stringify(state)
    saveChain = saveChain.then(async () => {
      await fs.mkdir(dir, { recursive: true })
      const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
      try {
        await fs.writeFile(tmp, snapshot, 'utf8')
        await fs.rename(tmp, file)
      } catch (error) {
        try { await fs.unlink(tmp) } catch {}
        throw error
      }
    }).catch(error => {
      log('warn', `agent-manager: could not save ${file}: ${error?.message ?? String(error)}`)
    })
    return saveChain
  }

  function listApiProfiles() {
    return state.apis.map(clone)
  }

  function getApiProfile(id) {
    if (typeof id !== 'string' || !id) return undefined
    const profile = state.apis.find(item => item.id === id)
    return profile ? clone(profile) : undefined
  }

  function saveApiProfile(input) {
    if (!isPlainObject(input)) return undefined
    const requestedId = boundedString(input.id).trim()
    const usedIds = new Set(state.apis.map(profile => profile.id))
    let index = requestedId ? state.apis.findIndex(profile => profile.id === requestedId) : -1
    if (requestedId && index === -1) {
      const error = new Error(`API profile not found: ${requestedId}`)
      error.code = 'NOT_FOUND'
      throw error
    }
    const base = index >= 0
      ? state.apis[index]
      : { id: makeApiProfileId(usedIds), name: `API ${state.apis.length + 1}`, baseURL: '', apiKey: '', model: '', ...DEFAULT_API_PROFILE }
    const merged = {
      ...base,
      ...(typeof input.name === 'string' ? { name: input.name } : {}),
      ...(typeof input.baseURL === 'string' ? { baseURL: input.baseURL } : {}),
      ...(typeof input.apiKey === 'string' ? { apiKey: input.apiKey } : {}),
      ...(typeof input.model === 'string' ? { model: input.model } : {}),
      ...(input.contextWindow !== undefined ? { contextWindow: input.contextWindow } : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
    }
    merged.id = base.id
    const next = normalizeApiProfile(merged, index >= 0 ? index : state.apis.length, usedIds)
    if (index >= 0) state.apis[index] = next
    else state.apis.push(next)
    scheduleSave()
    return clone(next)
  }

  function deleteApiProfile(id) {
    if (typeof id !== 'string' || !id) return false
    const index = state.apis.findIndex(profile => profile.id === id)
    if (index === -1) return false
    state.apis.splice(index, 1)
    scheduleSave()
    return true
  }

  function getTask(id) {
    if (typeof id !== 'string' || !id) return undefined
    const task = state.tasks[id]
    return task ? clone(task) : undefined
  }

  function hasTask(id) {
    return typeof id === 'string' && Object.prototype.hasOwnProperty.call(state.tasks, id)
  }

  function listTasks() {
    return Object.values(state.tasks)
      .map(clone)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  function createTask(record) {
    const task = normalizeTask(record, defaultMaxAttempts)
    if (!task) throw new Error('createTask requires id and sessionId')
    state.tasks[task.id] = task
    scheduleSave()
    return clone(task)
  }

  function updateTask(id, patch) {
    const task = state.tasks[id]
    if (!task || !isPlainObject(patch)) return undefined
    if (typeof patch.title === 'string') task.title = patch.title.slice(0, 120) || task.title
    if (typeof patch.goal === 'string') task.goal = patch.goal
    if (typeof patch.cwd === 'string') task.cwd = patch.cwd
    if (TASK_STATUSES.has(patch.status)) {
      task.status = patch.status
      if (Array.isArray(task.agents) && task.agents[0]) task.agents[0].state = patch.status
    }
    if (typeof patch.verifyCommand === 'string') task.verifyCommand = patch.verifyCommand
    if (typeof patch.autoVerify === 'boolean') task.autoVerify = patch.autoVerify
    if (Number.isInteger(patch.maxAttempts) && patch.maxAttempts >= 1) task.maxAttempts = patch.maxAttempts
    if (typeof patch.error === 'string') task.error = patch.error
    else if (patch.error === null) task.error = null
    task.updatedAt = Number.isFinite(patch.updatedAt) ? patch.updatedAt : Date.now()
    scheduleSave()
    return clone(task)
  }

  function updateTaskAgent(id, index, patch) {
    const task = state.tasks[id]
    if (!task || !Array.isArray(task.agents) || !Number.isInteger(index) || index < 0 || index >= task.agents.length) return undefined
    if (!isPlainObject(patch)) return clone(task)
    const agent = task.agents[index]
    if (typeof patch.state === 'string' && AGENT_STATES.has(patch.state)) agent.state = patch.state
    if (typeof patch.sessionId === 'string' && patch.sessionId) agent.sessionId = patch.sessionId
    else if (patch.sessionId === null) agent.sessionId = null
    if (typeof patch.error === 'string') agent.error = patch.error
    else if (patch.error === null) agent.error = null
    if (typeof patch.role === 'string') agent.role = patch.role
    if (typeof patch.provider === 'string') agent.provider = patch.provider
    else if (patch.provider === null) agent.provider = null
    if (typeof patch.model === 'string') agent.model = patch.model
    else if (patch.model === null) agent.model = null
    if (typeof patch.apiProfileId === 'string') agent.apiProfileId = patch.apiProfileId
    else if (patch.apiProfileId === null) agent.apiProfileId = null
    if (typeof patch.apiProfileName === 'string') agent.apiProfileName = patch.apiProfileName
    else if (patch.apiProfileName === null) agent.apiProfileName = null
    if (typeof patch.teamTaskId === 'string' && patch.teamTaskId) agent.teamTaskId = patch.teamTaskId
    else if (patch.teamTaskId === null) agent.teamTaskId = null
    task.updatedAt = Date.now()
    scheduleSave()
    return clone(task)
  }

  function findTaskByAgentSession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return undefined
    if (state.tasks[sessionId]) return clone(state.tasks[sessionId])
    for (const task of Object.values(state.tasks)) {
      if (Array.isArray(task.agents) && task.agents.some(agent => agent.sessionId === sessionId)) {
        return clone(task)
      }
      if (task.mode === 'swarm' && Array.isArray(task.swarm?.workers)
        && task.swarm.workers.some(worker => worker.session_id === sessionId)) {
        return clone(task)
      }
    }
    return undefined
  }

  function updateVerify(id, patch) {
    const task = state.tasks[id]
    if (!task || !isPlainObject(patch)) return undefined
    const current = task.verify
    const next = { ...current }
    if (VERIFY_STATES.has(patch.state)) next.state = patch.state
    if (Number.isInteger(patch.attempts) && patch.attempts >= 0) next.attempts = patch.attempts
    if (Number.isInteger(patch.maxAttempts) && patch.maxAttempts >= 1) {
      next.maxAttempts = patch.maxAttempts
      task.maxAttempts = patch.maxAttempts
    }
    if (patch.lastExitCode === null || Number.isFinite(patch.lastExitCode)) next.lastExitCode = patch.lastExitCode
    if (typeof patch.lastOutput === 'string') next.lastOutput = patch.lastOutput
    if (patch.lastRunAt === null || Number.isFinite(patch.lastRunAt)) next.lastRunAt = patch.lastRunAt
    if (patch.lastDurationMs === null || Number.isFinite(patch.lastDurationMs)) next.lastDurationMs = patch.lastDurationMs
    task.verify = next
    task.updatedAt = Date.now()
    scheduleSave()
    return clone(task)
  }

  function setDeepDive(id, deepDive) {
    const task = state.tasks[id]
    if (!task) return undefined
    task.deepDive = normalizeDeepDive(deepDive, task.deepDive?.max_rounds ?? 3)
    task.updatedAt = Date.now()
    scheduleSave()
    return clone(task)
  }

  function setSwarm(id, swarm) {
    const task = state.tasks[id]
    if (!task) return undefined
    task.swarm = normalizeSwarm(swarm)
    task.updatedAt = Date.now()
    scheduleSave()
    return clone(task)
  }

  function removeTask(id) {
    if (!hasTask(id)) return false
    delete state.tasks[id]
    delete state.snapshots[id]
    scheduleSave()
    return true
  }

  function getSnapshots(taskId) {
    const entries = state.snapshots[taskId]
    return entries ? clone(entries) : {}
  }

  function setSnapshot(taskId, absPath, snapshot) {
    if (typeof taskId !== 'string' || typeof absPath !== 'string' || !absPath) return false
    if (!isPlainObject(snapshot)) return false
    const existing = state.snapshots[taskId] || {}
    if (Object.prototype.hasOwnProperty.call(existing, absPath)) return false
    const before = typeof snapshot.before === 'string' ? snapshot.before : null
    const beforeBytes = before === null ? 0 : Buffer.byteLength(before, 'utf8')
    if (beforeBytes > snapshotMaxFileBytes) return false
    let total = 0
    for (const entry of Object.values(existing)) {
      if (typeof entry.before === 'string') total += Buffer.byteLength(entry.before, 'utf8')
    }
    if (total + beforeBytes > snapshotMaxTotalBytes) return false
    state.snapshots[taskId] = {
      ...existing,
      [absPath]: {
        existed: snapshot.existed === true,
        before,
        updatedAt: Date.now(),
      },
    }
    scheduleSave()
    return true
  }

  function removeSnapshot(taskId, absPath) {
    const entries = state.snapshots[taskId]
    if (!entries || !Object.prototype.hasOwnProperty.call(entries, absPath)) return false
    delete entries[absPath]
    if (Object.keys(entries).length === 0) delete state.snapshots[taskId]
    scheduleSave()
    return true
  }

  function clearSnapshots(taskId) {
    const entries = state.snapshots[taskId]
    const count = entries ? Object.keys(entries).length : 0
    if (entries) {
      delete state.snapshots[taskId]
      scheduleSave()
    }
    return count
  }

  async function flush() {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
      queuePersist()
    }
    await saveChain
  }

  async function dispose() {
    if (disposed) return
    disposed = true
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    try {
      await queuePersist()
    } catch {}
  }

  return {
    file,
    load,
    listApiProfiles,
    getApiProfile,
    saveApiProfile,
    deleteApiProfile,
    getTask,
    hasTask,
    findTaskByAgentSession,
    listTasks,
    createTask,
    updateTask,
    updateTaskAgent,
    updateVerify,
    setDeepDive,
    setSwarm,
    removeTask,
    // Swarm persistence helpers
    getSnapshots,
    setSnapshot,
    removeSnapshot,
    clearSnapshots,
    flush,
    dispose,
  }
}
