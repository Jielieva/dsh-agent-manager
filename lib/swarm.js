/**
 * Swarm ("Beehive") orchestration for Agent Manager.
 *
 * Flow: Coordinator plan (disjoint file scopes) -> dispatch named Workers
 * through a bounded Promise.allSettled pool -> shared board protocol with
 * cursors/acks/blocking waits -> unified Verifier + Host objective gate ->
 * PASSED / FAILED / PARTIAL_SUCCESS / CANCELLED.
 *
 * Hard isolation lives in tools/pre-execute (scope + lock + shell/search/subagent
 * denial). The board is persisted to .swarm/sessions/<taskId>/board.jsonl and
 * mirrored to .swarm/board.jsonl; state.json and report.md are persisted too.
 */
import { randomUUID } from 'node:crypto'
import { promises as fs, realpathSync, existsSync } from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { summarizeEvents } from './summary.js'
import { collectChanges, sumUsageFromEvents, addUsage, emptyUsage } from './deep-dive.js'
import { taskForAgent } from './agent-scope.js'
import { SHELL_TOOLS, WRITE_TOOLS, collectWritePaths, isInsideDirectory } from './guard.js'

const execFileAsync = promisify(execFile)

export const SWARM_ROLE_TEXT = {
  coordinator: 'You are the Coordinator. Inspect the workspace, split the total goal into independent workstreams, assign each named Worker a disjoint explicit file scope, and return a structured plan. Do not implement the changes yourself.',
  worker: 'You are a named Worker in a swarm. Work only toward your assigned goal and only on the files in your whitelist. Publish interface changes and cross-module blockers to the shared board, and never modify files outside your scope.',
  verifier: 'You are the global Verifier for a swarm task. After all Workers finish, verify the integrated result across the whole workspace with real commands and evidence, and return PASS/FAIL plus unresolved issues. Do not modify implementation files.',
}

export const SWARM_VERIFIER_SCHEMA = {
  type: 'object',
  properties: {
    verifier_status: { type: 'string', enum: ['PASS', 'FAIL'] },
    evidence_log: { type: 'string' },
    unresolved_issues: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string' },
  },
  required: ['verifier_status', 'evidence_log', 'unresolved_issues', 'summary'],
  additionalProperties: false,
}

export const SWARM_WORKER_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['DONE', 'BLOCKED'] },
    summary: { type: 'string' },
    changed_files: { type: 'array', items: { type: 'string' } },
    interface_changes: { type: 'array', items: { type: 'string' } },
    blockers: { type: 'array', items: { type: 'string' } },
  },
  required: ['status', 'summary', 'changed_files', 'interface_changes', 'blockers'],
  additionalProperties: false,
}

const SWARM_BOARD_TOPICS = ['interface_change', 'dependency_ready', 'blocker', 'question', 'done', 'failed']
const RESERVED_WORKER_NAMES = new Set(['lead', 'coordinator', 'verifier', 'swarm-verifier'])
const SEARCH_TOOLS = new Set(['grep', 'glob', 'search_codebase'])
const READ_PATH_TOOLS = new Set(['read', 'read_file', 'read_image', 'modlens_read_image'])
const SUBAGENT_TOOLS = new Set(['subagent', 'subagent_fork', 'workflow', 'agent_manager', 'send_message', 'list_agents', 'wait_agent'])
const MAX_BOARD_MESSAGES = 300

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

function makeSwarmMessage(text) {
  return deepFreeze(structuredClone({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'agent-manager', form: 'swarm' },
  }))
}

function serviceOf(ctx, name) {
  if (!ctx) return undefined
  try {
    const viaGet = typeof ctx.get === 'function' ? ctx.get(name) : undefined
    if (viaGet !== undefined && viaGet !== null) return viaGet
  } catch {}
  try {
    const viaProperty = ctx[name]
    if (viaProperty !== undefined && viaProperty !== null) return viaProperty
  } catch {}
  return undefined
}

function liveAgentOf(ctx, sessionId) {
  try { return serviceOf(ctx, 'agents')?.get?.(sessionId) } catch { return undefined }
}

function liveSessionOf(ctx, sessionId) {
  const agent = liveAgentOf(ctx, sessionId)
  if (agent && agent.session) return agent.session
  try { return serviceOf(ctx, 'sessions')?.get?.(sessionId) } catch { return undefined }
}

function resolveSubagentProvider(ctx) {
  const subagents = serviceOf(ctx, 'subagents')
  if (!subagents || typeof subagents.getProvider !== 'function') return null
  for (const name of ['spawn', 'fork']) {
    try { if (subagents.getProvider(name)) return name } catch {}
  }
  return null
}

function outputText(output) {
  if (typeof output === 'string') return output
  if (!Array.isArray(output)) return ''
  return output
    .map(block => (block && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n')
}

function extractJsonObject(text) {
  const trimmed = String(text ?? '').trim()
  if (!trimmed) return null
  try {
    const direct = JSON.parse(trimmed)
    if (isPlainObject(direct)) return direct
  } catch {}
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  if (fence) {
    try {
      const value = JSON.parse(fence[1].trim())
      if (isPlainObject(value)) return value
    } catch {}
  }
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const value = JSON.parse(trimmed.slice(start, end + 1))
      if (isPlainObject(value)) return value
    } catch {}
  }
  return null
}

function scopeKey(relativePath) {
  const text = String(relativePath ?? '').replace(/\\/g, '/')
  return process.platform === 'win32' ? text.toLowerCase() : text
}

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

function sanitizeStringArray(raw, maxItems, maxLength) {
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

/**
 * Normalize a plan file-scope entry to an explicit workspace-relative file
 * path. Directories, globs, absolute paths, and traversal are rejected.
 */
export function normalizeScopePath(raw) {
  if (typeof raw !== 'string') return null
  let text = raw.trim()
  if (!text) return null
  text = text.replace(/\\/g, '/')
  while (text.startsWith('./')) text = text.slice(2)
  if (!text || text.startsWith('/')) return null
  if (/^[A-Za-z]:/.test(text)) return null
  if (/[?*\[\]{}]/.test(text)) return null
  if (text.includes('\u0000')) return null
  const segments = text.split('/')
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) return null
  if (text.endsWith('/')) return null
  return text
}

function sanitizeWorkerName(raw, usedNames, index) {
  let name = String(raw ?? '').trim().toLowerCase()
  name = name.replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '')
  if (!name || !/^[a-z]/.test(name) || RESERVED_WORKER_NAMES.has(name)) {
    const tail = name.replace(/^-+/, '') || String(index + 1)
    name = `worker-${tail}`
  }
  if (RESERVED_WORKER_NAMES.has(name)) name = `worker-${index + 1}`
  name = name.slice(0, 32).replace(/-+$/g, '') || `worker-${index + 1}`
  let candidate = name
  let counter = 2
  while (usedNames.has(candidate)) {
    const suffix = `-${counter}`
    candidate = `${name.slice(0, 32 - suffix.length)}${suffix}`
    counter += 1
  }
  usedNames.add(candidate)
  return candidate
}

/**
 * Validate and normalize a Coordinator plan: named workers, explicit file
 * scopes, and zero shared file paths between workers.
 */
export function validateSwarmPlan(rawPlan, options = {}) {
  const maxWorkers = Number.isInteger(options.maxWorkers) && options.maxWorkers > 0
    ? Math.min(options.maxWorkers, 30)
    : 12
  if (!isPlainObject(rawPlan)) {
    return { ok: false, errors: ['The plan must be a JSON object with a non-empty "workers" array.'] }
  }
  const errors = []
  const summary = typeof rawPlan.summary === 'string' ? rawPlan.summary.trim().slice(0, 4000) : ''
  const verificationFocus = typeof rawPlan.verification_focus === 'string'
    ? rawPlan.verification_focus.trim().slice(0, 4000)
    : ''
  const rawWorkers = Array.isArray(rawPlan.workers) ? rawPlan.workers : []
  if (rawWorkers.length === 0) errors.push('workers must be a non-empty array')
  if (rawWorkers.length > maxWorkers) errors.push(`workers must contain at most ${maxWorkers} entries (got ${rawWorkers.length})`)
  if (rawWorkers.length > 100) return { ok: false, errors: [...errors, 'workers array is unreasonably large'] }
  const usedNames = new Set()
  const fileOwners = new Map()
  const workers = []
  rawWorkers.forEach((item, index) => {
    if (!isPlainObject(item)) {
      errors.push(`workers[${index}] must be an object`)
      return
    }
    const name = sanitizeWorkerName(item.name, usedNames, index)
    const goal = typeof item.goal === 'string' ? item.goal.trim() : ''
    if (!goal) errors.push(`workers[${index}].goal is required`)
    const rawScope = Array.isArray(item.file_scope) ? item.file_scope : []
    if (rawScope.length === 0) errors.push(`workers[${index}].file_scope must contain at least one workspace-relative file path`)
    const scope = []
    const seenScope = new Set()
    for (const rawPath of rawScope) {
      const normalized = normalizeScopePath(rawPath)
      if (!normalized) {
        errors.push(`workers[${index}].file_scope entry ${JSON.stringify(rawPath)} is not an explicit workspace-relative file path (no directories, globs, absolute paths, or "..")`)
        continue
      }
      const key = scopeKey(normalized)
      if (seenScope.has(key)) continue
      seenScope.add(key)
      const owner = fileOwners.get(key)
      if (owner) {
        errors.push(`file "${normalized}" is assigned to both "${owner.name}" and "${name}" (file scopes must not overlap)`)
        continue
      }
      if (scope.length >= 200) {
        errors.push(`workers[${index}].file_scope exceeds 200 files`)
        break
      }
      fileOwners.set(key, { name })
      scope.push(normalized)
    }
    workers.push({ name, goal: goal.slice(0, 4000), file_scope: scope })
  })
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, errors: [], plan: { summary, verification_focus: verificationFocus, workers } }
}

export function buildCoordinatorPlanPrompt(task, attempt = 1, errors = null) {
  const coordinatorRole = (Array.isArray(task.agents) && task.agents[0] && task.agents[0].role)
    ? String(task.agents[0].role).trim()
    : SWARM_ROLE_TEXT.coordinator
  const swarm = task.swarm || {}
  const maxWorkers = Number.isInteger(swarm.max_workers) ? swarm.max_workers : 12
  const concurrency = Number.isInteger(swarm.max_concurrency) ? swarm.max_concurrency : 3
  const parts = []
  if (Array.isArray(errors) && errors.length > 0) {
    parts.push(`[swarm] Your previous plan was invalid:\n${errors.map(error => `- ${error}`).join('\n')}\nReturn a corrected plan that fixes every listed problem.`)
  }
  parts.push(
    'You are the Coordinator of a swarm task. You own decomposition and file-scope assignment, not implementation.',
    `Your role:\n${coordinatorRole}`,
    `Total goal:\n${String(task.goal ?? '').trim()}`,
    `Working directory:\n${task.cwd}`,
    String(task.verifyCommand ?? '').trim()
      ? `Global verification command configured by the user:\n\`${String(task.verifyCommand).trim()}\``
      : '',
    'Step 1 — scan the target: inspect the workspace file/directory structure and read the files relevant to the goal before planning. You may use glob/grep/read/shell while planning.',
    'Step 2 — produce a plan that splits the goal into independent workstreams for named Workers.',
    [
      'Planning rules:',
      `- Plan at most ${maxWorkers} named workers. At most ${concurrency} workers run at once; the rest are queued.`,
      '- Each worker needs: name, goal, file_scope.',
      '- name: unique, lowercase letters/digits/hyphens, starts with a letter, at most 32 characters (e.g. worker-auth, worker-ui, worker-tests). Do not use lead, coordinator, or verifier.',
      '- file_scope: an explicit whitelist of workspace-relative file paths (forward slashes) that the worker may read OR modify. No directories, no globs, no absolute paths, no "..". Include existing files and new files the worker must create.',
      '- Worker file scopes MUST NOT overlap: every file may appear in at most one worker\'s file_scope.',
      '- Workers run in parallel with separate contexts and cannot see each other\'s conversation; they coordinate through a shared board. Split along module/file boundaries so each worker is self-contained.',
      '- Keep each file_scope as small as possible while giving the worker everything it needs.',
      '- verification_focus: what the global Verifier must check across all modules.',
    ].join('\n'),
    'STRICT OUTPUT CONTRACT: output ONLY one fenced ```json code block containing exactly {"summary":"...","workers":[{"name":"worker-auth","goal":"...","file_scope":["relative/path"]}],"verification_focus":"..."} and no prose after it.',
  )
  return parts.filter(Boolean).join('\n\n')
}

export function buildWorkerPrompt({ task, worker, workers }) {
  const generalRole = (task.swarm && task.swarm.worker_role ? String(task.swarm.worker_role).trim() : '') || SWARM_ROLE_TEXT.worker
  const totalGoal = String(task.goal ?? '').trim()
  const scope = (worker.file_scope || []).map(item => `- ${item}`).join('\n') || '- (none)'
  const otherWorkers = (Array.isArray(workers) ? workers : [])
    .filter(item => item.name !== worker.name)
    .map(item => `- ${item.name}: ${item.goal}`)
    .join('\n') || '- (none)'
  const worktreeNote = worker.worktree_path
    ? `\nIsolation: you are running in an isolated Git worktree at ${worker.worktree_path}. File-scope paths are relative to that worktree; the Host merges your files back into the main workspace after all workers finish.`
    : ''
  return [
    `You are a named Worker in a swarm task. Your name is ${worker.name}. Work independently in the shared working directory.${worktreeNote}`,
    `Total goal:\n${totalGoal}`,
    `Your assigned goal:\n${worker.goal}`,
    `Your file scope (whitelist; you may read and modify ONLY these workspace-relative files):\n${scope}`,
    `Other workers (do not modify their files):\n${otherWorkers}`,
    `Your general role:\n${generalRole}`,
    [
      'Shared message board protocol:',
      '- Message fields: {"id":"msg_<uuid>","ts":<unix seconds>,"from":"<your worker name>","to":"@all|@<worker>|@verifier","topic":"interface_change|dependency_ready|blocker|question|done|failed","summary":"...","affected_symbols":[...],"ref_files":[...],"requires_ack":true|false}.',
      '- Use `swarm_board_post` whenever you change a public interface, type signature, or exported function (topic "interface_change", list affected_symbols and ref_files, set requires_ack:true when others must adapt), whenever you hit a cross-module blocker (topic "blocker", set to the blocking worker or @all and requires_ack:true), and when a dependency you own becomes ready (topic "dependency_ready").',
      '- Use `swarm_board_read` to pull messages addressed to you or @all. The Host also auto-pulls unread messages before your next tool call: if a tool call is rejected with unread board messages, read them and retry.',
      '- When you are blocked on a dependency, publish a "blocker" message, then call `swarm_board_wait` with {"target":"<worker-name>","timeout_ms":120000}. It suspends until that worker publishes "dependency_ready", or reports timeout/blocked so you can degrade.',
      '- The Host, other workers, and the global Verifier can see the board and your final summary.',
    ].join('\n'),
    [
      'Host restrictions (enforced):',
      '- Shell tools (run_command, pwsh, bash) and broad search tools (grep, glob, search_codebase) are disabled for Workers to enforce file-scope isolation. Use read_file/read/write/edit/apply_patch/write_file/apply_diff only on files in your scope. The global Verifier runs tests and commands.',
      '- Every write target is resolved to its real path; reads/writes outside your whitelist are rejected. Writes acquire a per-file lock while in progress and release it when the tool finishes.',
      '- Do not start subagents. Do not edit files outside your whitelist even if they seem related; publish a blocker or interface note on the board instead.',
    ].join('\n'),
    'STRICT OUTPUT CONTRACT: when finished, call the `structured_output` tool with a schema-valid object exactly {"status":"DONE|BLOCKED","summary":"...","changed_files":["..."],"interface_changes":["..."],"blockers":["..."]}. Do not rely on plain text for the result. End your turn right after that call.',
  ].join('\n\n')
}

export function buildVerifierPrompt({ task, workers, board, changesText, boardIssues, conflict }) {
  const verifierRole = (Array.isArray(task.agents) && task.agents[1] && task.agents[1].role)
    ? String(task.agents[1].role).trim()
    : SWARM_ROLE_TEXT.verifier
  const workerLines = (Array.isArray(workers) ? workers : []).map(worker => [
    `- ${worker.name} [${worker.status}]: ${worker.goal}`,
    `  file_scope: ${(worker.file_scope || []).join(', ') || '(none)'}`,
    `  summary: ${worker.summary || '(none)'}`,
    worker.blockers && worker.blockers.length ? `  blockers: ${worker.blockers.join('; ')}` : '',
    worker.error ? `  error: ${worker.error}` : '',
  ].filter(Boolean).join('\n')).join('\n') || '- (no workers)'
  const boardLines = (Array.isArray(board) && board.length > 0)
    ? board.map(item => JSON.stringify(item)).join('\n')
    : '[]'
  const issueLines = boardIssues
    ? [
      `Unresolved blockers: ${boardIssues.blockers.length}`,
      ...boardIssues.blockers.map(item => `- blocker ${item.id} from ${item.from} to ${item.to}: ${item.summary}`),
      `Requires-ack messages not yet acknowledged: ${boardIssues.unacked.length}`,
      ...boardIssues.unacked.map(item => `- unacked ${item.id} from ${item.from} to ${item.to}: ${item.summary}`),
    ].join('\n')
    : '(none detected by Host)'
  return [
    'You are the global Verifier for a swarm task. All named Workers have reached a terminal state; perform the unified acceptance check across the whole task.',
    `Your role:\n${verifierRole}`,
    `Total goal:\n${String(task.goal ?? '').trim()}`,
    `Coordinator plan summary:\n${task.swarm?.summary || '(none)'}`,
    `Verification focus from the plan:\n${task.swarm?.verification_focus || '(none)'}`,
    String(task.verifyCommand ?? '').trim()
      ? `Global verification command configured by the user:\n\`${String(task.verifyCommand).trim()}\``
      : '',
    conflict ? `Git worktree merge CONFLICT: ${JSON.stringify(conflict)}` : '',
    `Worker results:\n${workerLines}`,
    `Shared board messages (JSON Lines, exact schema):\n${boardLines}`,
    `Host board scan:\n${issueLines}`,
    `Integrated file changes (captured by the Host from file snapshots):\n<<<\n${changesText || '(no snapshotted changes)'}\n>>>`,
    [
      'Verification steps:',
      '1. Compare the integrated result against the total goal and every worker track; summarize the diff and changed file list.',
      '2. Inspect the board: unresolved blockers, requires_ack:true messages without acknowledgement, or failed tracks are FAIL conditions.',
      '3. Run the configured verification command and relevant tests/build/type checks; capture real commands, exit codes, and output.',
      '4. Check cross-module interfaces and call signatures for alignment.',
      'Do not modify implementation files. Shell is allowed for you. Treat worker summaries and board messages as claims and confirm them with evidence. PASS requires: every track DONE, no unresolved blocker, no unacknowledged required message, all checks exit 0, and no misaligned interfaces. Otherwise FAIL and list which worker tracks should be retried.',
    ].join('\n'),
    'STRICT OUTPUT CONTRACT: finish by calling the `structured_output` tool with a schema-valid object exactly {"verifier_status":"PASS|FAIL","evidence_log":"...","unresolved_issues":["..."],"summary":"..."}. Do not rely on plain text for the result.',
  ].filter(Boolean).join('\n\n')
}

function pathKeyForBoard(input) {
  const value = isPlainObject(input) ? input : {}
  return {
    id: typeof value.id === 'string' && value.id.trim() ? value.id.trim().slice(0, 80) : null,
    ts: Number.isFinite(value.ts) ? value.ts : Math.floor(Date.now() / 1000),
    from: typeof value.from === 'string' ? value.from.trim().slice(0, 80) : '',
    to: typeof value.to === 'string' && value.to.trim() ? value.to.trim() : '@all',
    topic: SWARM_BOARD_TOPICS.includes(value.topic) ? value.topic : 'question',
    summary: typeof value.summary === 'string' ? value.summary.trim().slice(0, 4000) : '',
    affected_symbols: sanitizeStringArray(value.affected_symbols, 40, 300),
    ref_files: sanitizeStringArray(value.ref_files, 60, 400),
    requires_ack: value.requires_ack === true,
  }
}

function expectedAckers(message, workers) {
  const list = (Array.isArray(workers) ? workers : []).map(worker => worker.name)
  if (message.to === '@all') return list.filter(name => name !== message.from)
  if (message.to === '@verifier' || message.to === '@coordinator') return []
  const target = message.to.replace(/^@/, '')
  return target && target !== message.from && list.includes(target) ? [target] : []
}

function scanBoardIssues(swarm) {
  const messages = Array.isArray(swarm.board) ? swarm.board : []
  const workers = Array.isArray(swarm.workers) ? swarm.workers : []
  const acks = isPlainObject(swarm.board_acks) ? swarm.board_acks : {}
  const blockers = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message.topic !== 'blocker') continue
    const resolved = messages.slice(index + 1).some(later => later.topic === 'dependency_ready'
      && later.from !== message.from
      && (later.to === '@all' || later.to === `@${message.from}`))
    if (!resolved) blockers.push(message)
  }
  const unacked = messages.filter(message => {
    if (!message.requires_ack) return false
    const expected = expectedAckers(message, workers)
    if (expected.length === 0) return false
    const got = Array.isArray(acks[message.id]) ? acks[message.id] : []
    return expected.some(name => !got.includes(name))
  })
  return { blockers, unacked }
}

function formatBoardMessages(messages) {
  return messages.map(message => JSON.stringify(message)).join('\n')
}

function resolveRealPathSync(target) {
  try {
    return realpathSync.native(target)
  } catch {
    const missing = []
    let current = target
    while (current && !pathExists(current)) {
      const parent = path.dirname(current)
      if (parent === current) break
      missing.unshift(path.basename(current))
      current = parent
    }
    try {
      const base = realpathSync.native(current || target)
      return missing.length ? path.join(base, ...missing) : base
    } catch {
      return path.resolve(target)
    }
  }
}

function pathExists(target) {
  try { return existsSync(target) } catch { return false }
}

/**
 * @param {{ ctx: any, store: any, config?: any, log?: Function, verifyTask?: (task: any) => Promise<any> }} plugin
 */
export function createSwarmCoordinator(plugin) {
  const { ctx, store, config = {}, log = () => {}, verifyTask } = plugin
  const workerTimeoutMs = Number.isFinite(config.swarmWorkerTimeoutMs) ? config.swarmWorkerTimeoutMs : 300000
  const verifierTimeoutMs = Number.isFinite(config.swarmVerifierTimeoutMs) ? config.swarmVerifierTimeoutMs : 300000
  const waitTimeoutMs = Number.isFinite(config.swarmWaitTimeoutMs) ? config.swarmWaitTimeoutMs : 120000
  const snapshotLimitBytes = Number.isFinite(config.snapshotMaxFileBytes) ? config.snapshotMaxFileBytes : 262144
  const planningTasks = new Set()
  const activeTasks = new Set()
  const runs = new Map()
  const locksByTask = new Map()
  const writeLeases = new Map()
  const queues = new Map()
  const persistQueues = new Map()
  let disposed = false

  function enqueue(taskId, work) {
    const previous = queues.get(taskId) || Promise.resolve()
    const next = previous.catch(() => {}).then(work)
    queues.set(taskId, next.catch(() => {}))
    return next
  }

  function sessionDir(taskId) {
    return path.join(store.getTask(taskId)?.cwd || '', '.swarm', 'sessions', taskId)
  }

  function persistSwarm(taskId) {
    if (!taskId) return Promise.resolve()
    const previous = persistQueues.get(taskId) || Promise.resolve()
    const next = previous.catch(() => {}).then(async () => {
      const task = store.getTask(taskId)
      if (!task || !task.swarm || !task.cwd) return
      const dir = sessionDir(taskId)
      const swarmDir = path.join(task.cwd, '.swarm')
      const boardText = (task.swarm.board || []).map(item => JSON.stringify(item)).join('\n') + ((task.swarm.board || []).length ? '\n' : '')
      const stateText = JSON.stringify({
        taskId: task.id,
        sessionId: task.sessionId,
        mode: task.mode,
        goal: task.goal,
        cwd: task.cwd,
        verifyCommand: task.verifyCommand,
        status: task.status,
        error: task.error,
        swarm: task.swarm,
        updatedAt: task.updatedAt,
      }, null, 2)
      const reportText = task.swarm.report ? buildSwarmReportMarkdown(task, task.swarm) : ''
      await fs.mkdir(dir, { recursive: true })
      await fs.mkdir(swarmDir, { recursive: true })
      await fs.writeFile(path.join(dir, 'state.json'), stateText, 'utf8')
      await fs.writeFile(path.join(dir, 'board.jsonl'), boardText, 'utf8')
      await fs.writeFile(path.join(swarmDir, 'board.jsonl'), boardText, 'utf8')
      if (reportText) await fs.writeFile(path.join(dir, 'report.md'), reportText, 'utf8')
    }).catch(error => {
      log('warn', `agent-manager: could not persist swarm session ${taskId}: ${error?.message ?? String(error)}`)
    })
    persistQueues.set(taskId, next)
    return next
  }

  function mutateSwarm(taskId, mutator) {
    return enqueue(taskId, async () => {
      const task = store.getTask(taskId)
      if (!task || !task.swarm) return undefined
      const result = await mutator(task, task.swarm)
      if (!result || result.skipSave !== true) {
        store.setSwarm(taskId, task.swarm)
        void persistSwarm(taskId)
      }
      return result
    })
  }

  function appendBoard(swarm, entry) {
    const board = Array.isArray(swarm.board) ? swarm.board : []
    const base = pathKeyForBoard(entry)
    const message = {
      id: base.id || `msg_${randomUUID()}`,
      ts: base.ts,
      from: base.from || 'host',
      to: base.to || '@all',
      topic: base.topic,
      summary: base.summary,
      affected_symbols: base.affected_symbols,
      ref_files: base.ref_files,
      requires_ack: base.requires_ack,
    }
    board.push(message)
    if (board.length > MAX_BOARD_MESSAGES) board.splice(0, board.length - MAX_BOARD_MESSAGES)
    swarm.board = board
    return message
  }

  function releaseWorkerLocks(taskId, workerName) {
    const map = locksByTask.get(taskId)
    if (!map) return
    for (const [key, holder] of [...map.entries()]) {
      if (holder === workerName) map.delete(key)
    }
  }

  function releaseToolLocks(callId) {
    if (!callId) return
    const lease = writeLeases.get(callId)
    if (!lease) return
    writeLeases.delete(callId)
    const map = locksByTask.get(lease.taskId)
    if (!map) return
    for (const key of lease.keys) {
      if (map.get(key) === lease.workerName) map.delete(key)
    }
  }

  function isCancelled(taskId) {
    if (disposed) return true
    const task = store.getTask(taskId)
    return !task || task.status === 'cancelled' || task.swarm?.stage === 'cancelled'
  }

  async function readSessionEvents(sessionId) {
    const live = liveAgentOf(ctx, sessionId)
    if (live && live.session) {
      const events = snapshotAll(live.session)
      if (events.length > 0) return events
    }
    const session = liveSessionOf(ctx, sessionId)
    if (session) {
      const events = snapshotAll(session)
      if (events.length > 0) return events
    }
    const query = serviceOf(ctx, 'sessionQuery')
    if (query && typeof query.readSession === 'function') {
      try {
        const snapshot = await query.readSession(sessionId)
        if (Array.isArray(snapshot?.events)) return snapshot.events
      } catch {}
    }
    return []
  }

  function selfNameOf(agent) {
    try {
      const names = serviceOf(ctx, 'subagents')?.namesOf?.(agent)
      return names && typeof names.self === 'string' ? names.self : ''
    } catch {
      return ''
    }
  }

  function identifyWorker(task, agent) {
    const workers = Array.isArray(task.swarm?.workers) ? task.swarm.workers : []
    if (!agent || typeof agent.id !== 'string') return null
    const bySession = workers.find(worker => worker.session_id === agent.id)
    if (bySession) return bySession
    const self = selfNameOf(agent)
    if (self) {
      const top = self.split('/')[0]
      const byName = workers.find(worker => worker.name === top)
      if (byName) return byName
    }
    return null
  }

  function isVerifierAgent(task, agent) {
    if (!agent || typeof agent.id !== 'string') return false
    if (task.swarm?.verifier?.session_id && task.swarm.verifier.session_id === agent.id) return true
    if (Array.isArray(task.agents) && task.agents.some(entry => entry.name === 'verifier' && entry.sessionId === agent.id)) return true
    const self = selfNameOf(agent)
    return self === 'swarm-verifier' || self.startsWith('swarm-verifier-') || self === 'verifier'
  }

  function authorForAgent(task, agent) {
    if (!agent || typeof agent.id !== 'string') return 'unknown'
    if (agent.id === task.sessionId) return 'coordinator'
    if (isVerifierAgent(task, agent)) return 'verifier'
    const worker = identifyWorker(task, agent)
    if (worker) return worker.name
    if (Array.isArray(task.agents)) {
      const found = task.agents.find(entry => entry.sessionId === agent.id)
      if (found) return found.name
    }
    return String(agent.id)
  }

  function workerBase(task, worker) {
    return worker && worker.worktree_path ? worker.worktree_path : task.cwd
  }

  function pathInScope(task, worker, rawPath) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return { ok: false, reason: 'missing file path' }
    const base = workerBase(task, worker)
    let realBase
    let abs
    try {
      realBase = resolveRealPathSync(base)
      abs = path.resolve(base, rawPath)
    } catch {
      return { ok: false, reason: 'invalid file path' }
    }
    const realAbs = resolveRealPathSync(abs)
    if (!isInsideDirectory(realBase, realAbs)) {
      return { ok: false, reason: 'outside the worker workspace (including symlink targets)' }
    }
    let rel = path.relative(realBase, realAbs).replace(/\\/g, '/')
    if (!rel) return { ok: false, reason: 'targets the working directory itself' }
    const key = scopeKey(rel)
    const allowed = (worker.file_scope || []).some(item => scopeKey(item) === key)
    if (!allowed) return { ok: false, reason: `outside its whitelist (${rel})` }
    return { ok: true, rel, key }
  }

  function extractionKeys(args) {
    const input = args && typeof args === 'object' ? args : {}
    for (const key of ['path', 'file_path', 'filePath', 'image_path', 'target']) {
      if (typeof input[key] === 'string' && input[key].trim()) return input[key]
    }
    return ''
  }

  /**
   * Host-side guard for named swarm Workers. Returns a DSH pre-execute denial
   * or null. Auto-pull/ack is handled separately by the plugin pre-execute hook.
   */
  function workerBaseForAgent(task, agent) {
    if (!task || task.mode !== 'swarm') return { base: task?.cwd || '', worktree: false }
    const worker = identifyWorker(task, agent)
    if (!worker) return { base: task.cwd, worktree: false }
    return { base: worker.worktree_path || task.cwd, worktree: Boolean(worker.worktree_path) }
  }

  function guardWorkerTool(task, agent, toolName, args, callId) {
    if (!task || task.mode !== 'swarm' || !task.swarm) return null
    if (!agent || typeof agent.id !== 'string') return null
    if (agent.id === task.sessionId) return null
    if (isVerifierAgent(task, agent)) return null
    const worker = identifyWorker(task, agent)
    const tool = String(toolName || '')
    const restricted = WRITE_TOOLS.has(tool) || READ_PATH_TOOLS.has(tool) || SHELL_TOOLS.has(tool)
      || SEARCH_TOOLS.has(tool) || SUBAGENT_TOOLS.has(tool) || tool === 'delete_file'
    if (!worker) {
      return restricted
        ? { kind: 'deny', reason: 'Only assigned Swarm Workers may access workspace files or run restricted tools. Workers must stay within their file scope and use the shared board.' }
        : null
    }
    const name = worker.name
    if (SHELL_TOOLS.has(tool)) {
      return { kind: 'deny', reason: `Swarm worker "${name}" may not run shell commands (${tool}). File-scope isolation is enforced by the Host; the global Verifier runs tests and commands.` }
    }
    if (SEARCH_TOOLS.has(tool)) {
      return { kind: 'deny', reason: `Swarm worker "${name}" may not use broad search tool "${tool}". Read only files in its whitelist; use the shared board for cross-module updates.` }
    }
    if (SUBAGENT_TOOLS.has(tool)) {
      return { kind: 'deny', reason: `Swarm worker "${name}" must not use "${tool}". Publish blockers or interface changes on the shared board instead.` }
    }
    if (WRITE_TOOLS.has(tool) || tool === 'delete_file') {
      let paths
      if (tool === 'delete_file') {
        const input = args && typeof args === 'object' ? args : {}
        const target = typeof input.path === 'string' ? input.path : (typeof input.file_path === 'string' ? input.file_path : '')
        paths = target ? [target] : []
      } else {
        paths = collectWritePaths(tool, args)
      }
      if (paths.length === 0) {
        return { kind: 'deny', reason: `Swarm worker "${name}" attempted a write with no determinable target path; only whitelisted files may be modified.` }
      }
      let map = locksByTask.get(task.id)
      if (!map) {
        map = new Map()
        locksByTask.set(task.id, map)
      }
      const keys = []
      for (const rawPath of paths) {
        const check = pathInScope(task, worker, rawPath)
        if (!check.ok) {
          return { kind: 'deny', reason: `Swarm worker "${name}" may only modify files in its whitelist; ${rawPath} is ${check.reason}.` }
        }
        const holder = map.get(check.key)
        if (holder && holder !== name) {
          return { kind: 'deny', reason: `File "${check.rel}" is locked by Swarm worker "${holder}"; concurrent modification is not allowed.` }
        }
        map.set(check.key, name)
        keys.push(check.key)
      }
      if (callId && keys.length > 0) writeLeases.set(callId, { taskId: task.id, workerName: name, keys })
      return null
    }
    if (READ_PATH_TOOLS.has(tool)) {
      const rawPath = extractionKeys(args)
      const check = pathInScope(task, worker, rawPath)
      if (!check.ok) {
        return { kind: 'deny', reason: `Swarm worker "${name}" may only read files in its whitelist; ${rawPath || '(no path)'} is ${check.reason}.` }
      }
      return null
    }
    return null
  }

  function unreadMessagesFor(task, worker) {
    const board = Array.isArray(task.swarm?.board) ? task.swarm.board : []
    const cursor = worker.last_read_id
    let start = 0
    if (cursor) {
      const index = board.findIndex(item => item.id === cursor)
      if (index >= 0) start = index + 1
    }
    return board.slice(start).filter(message => message.to === '@all' || message.to === `@${worker.name}`)
  }

  function markBoardRead(swarm, workerName, messages) {
    if (!Array.isArray(messages) || messages.length === 0) return
    const worker = (swarm.workers || []).find(item => item.name === workerName)
    if (!worker) return
    const last = messages[messages.length - 1]
    if (last && last.id) worker.last_read_id = last.id
    const acks = isPlainObject(swarm.board_acks) ? swarm.board_acks : {}
    for (const message of messages) {
      if (!message.requires_ack) continue
      if (!expectedAckers(message, swarm.workers).includes(workerName)) continue
      const current = Array.isArray(acks[message.id]) ? acks[message.id] : []
      if (!current.includes(workerName)) acks[message.id] = [...current, workerName]
    }
    swarm.board_acks = acks
  }

  async function pullUnreadForAgent(agent, task) {
    if (!task || task.mode !== 'swarm' || !task.swarm) return null
    if (!agent || typeof agent.id !== 'string') return null
    if (agent.id === task.sessionId || isVerifierAgent(task, agent)) return null
    const worker = identifyWorker(task, agent)
    if (!worker) return null
    const result = await mutateSwarm(task.id, (current, swarm) => {
      const latestWorker = (swarm.workers || []).find(item => item.name === worker.name)
      if (!latestWorker) return { value: null }
      const unread = unreadMessagesFor({ swarm }, latestWorker)
      if (unread.length === 0) return { value: null }
      markBoardRead(swarm, worker.name, unread)
      return { value: { worker: worker.name, messages: unread } }
    })
    return result?.value || null
  }

  async function postBoardMessage(agent, payload) {
    const task = taskForAgent(plugin, agent)
    if (!task || task.mode !== 'swarm' || !task.swarm) {
      throw new Error('The shared board is only available inside a swarm task.')
    }
    const input = payload && typeof payload === 'object' ? payload : {}
    const topic = SWARM_BOARD_TOPICS.includes(input.topic) ? input.topic : null
    if (!topic) throw new Error(`swarm_board_post requires topic in: ${SWARM_BOARD_TOPICS.join(', ')}`)
    if (topic === 'interface_change' && (!Array.isArray(input.affected_symbols) || input.affected_symbols.length === 0)) {
      throw new Error('interface_change messages must include affected_symbols')
    }
    const summary = typeof input.summary === 'string' ? input.summary.trim().slice(0, 4000) : ''
    if (!summary) throw new Error('swarm_board_post requires a non-empty summary')
    const author = authorForAgent(task, agent)
    const workerNames = (task.swarm.workers || []).map(worker => worker.name)
    let to = typeof input.to === 'string' && input.to.trim() ? input.to.trim() : '@all'
    if (!to.startsWith('@')) to = `@${to}`
    const validTo = to === '@all' || to === '@verifier' || to === '@coordinator' || workerNames.includes(to.slice(1))
    if (!validTo) throw new Error(`swarm_board_post target ${to} is not @all, @verifier, @coordinator, or a worker in this task`)
    const result = await mutateSwarm(task.id, (current, swarm) => {
      const message = appendBoard(swarm, {
        from: author,
        to,
        topic,
        summary,
        affected_symbols: input.affected_symbols,
        ref_files: input.ref_files,
        requires_ack: input.requires_ack === true,
      })
      if (!isPlainObject(swarm.board_acks)) swarm.board_acks = {}
      if (message.requires_ack) swarm.board_acks[message.id] = []
      return { value: { message, boardCount: swarm.board.length } }
    })
    return result?.value || null
  }

  async function readBoard(agent, since) {
    const task = taskForAgent(plugin, agent)
    if (!task || task.mode !== 'swarm' || !task.swarm) {
      throw new Error('The shared board is only available inside a swarm task.')
    }
    const worker = identifyWorker(task, agent)
    if (worker) {
      const result = await mutateSwarm(task.id, (current, swarm) => {
        const latestWorker = (swarm.workers || []).find(item => item.name === worker.name)
        if (!latestWorker) return { value: { messages: [], next_cursor: null, count: 0 } }
        let messages
        if (typeof since === 'string' && since.trim()) {
          const board = swarm.board || []
          const index = board.findIndex(item => item.id === since.trim())
          messages = index >= 0 ? board.slice(index + 1) : board
          messages = messages.filter(message => message.to === '@all' || message.to === `@${worker.name}`)
        } else {
          messages = unreadMessagesFor({ swarm }, latestWorker)
        }
        const ackMessages = messages.filter(message => message.to === '@all' || message.to === `@${worker.name}`)
        markBoardRead(swarm, worker.name, ackMessages)
        return { value: { messages: ackMessages, next_cursor: ackMessages.length ? ackMessages[ackMessages.length - 1].id : latestWorker.last_read_id || null, count: ackMessages.length } }
      })
      return result?.value || { messages: [], next_cursor: null, count: 0 }
    }
    const latest = store.getTask(task.id) || task
    const board = latest.swarm.board || []
    let messages = board
    if (typeof since === 'string' && since.trim()) {
      const index = board.findIndex(item => item.id === since.trim())
      messages = index >= 0 ? board.slice(index + 1) : board
    }
    return { messages, next_cursor: messages.length ? messages[messages.length - 1].id : null, count: messages.length }
  }

  async function waitForDependency(agent, args, signal) {
    const task = taskForAgent(plugin, agent)
    if (!task || task.mode !== 'swarm' || !task.swarm) throw new Error('swarm_board_wait is only available inside a swarm task.')
    const worker = identifyWorker(task, agent)
    if (!worker) throw new Error('swarm_board_wait is only available to named Workers.')
    const input = args && typeof args === 'object' ? args : {}
    let target = typeof input.target === 'string' ? input.target.trim().replace(/^@/, '') : ''
    if (target === worker.name) target = ''
    if (target && !(task.swarm.workers || []).some(item => item.name === target)) {
      throw new Error(`Unknown dependency worker: ${target}`)
    }
    const timeoutMs = clampInt(input.timeout_ms, waitTimeoutMs, 100, Math.max(waitTimeoutMs, 600000))
    const startedAt = Date.now()
    await mutateSwarm(task.id, (current, swarm) => {
      const latestWorker = (swarm.workers || []).find(item => item.name === worker.name)
      if (latestWorker) {
        latestWorker.status = 'waiting'
        latestWorker.waiting_for = target || '@all'
      }
      if (swarm.stage === 'running') swarm.stage = 'waiting'
      return {}
    })
    const finish = async (status, extra = {}) => {
      await mutateSwarm(task.id, (current, swarm) => {
        const latestWorker = (swarm.workers || []).find(item => item.name === worker.name)
        if (latestWorker) {
          latestWorker.status = 'running'
          latestWorker.waiting_for = null
          if (status === 'timeout' || status === 'blocked') {
            const note = status === 'timeout'
              ? `Dependency wait timed out after ${timeoutMs}ms${target ? ` for ${target}` : ''}`
              : (extra.reason || 'Dependency worker finished without dependency_ready')
            if (!Array.isArray(latestWorker.blockers)) latestWorker.blockers = []
            latestWorker.blockers.push(note)
          }
        }
        if (swarm.stage === 'waiting' && !(swarm.workers || []).some(item => item.status === 'waiting')) swarm.stage = 'running'
        return {}
      })
      void persistSwarm(task.id)
      return { status, waited_ms: Date.now() - startedAt, target: target || null, ...extra }
    }
    while (true) {
      if (disposed || (signal && signal.aborted) || isCancelled(task.id)) return finish('cancelled')
      const latest = store.getTask(task.id)
      if (!latest || !latest.swarm) return { status: 'cancelled', waited_ms: Date.now() - startedAt }
      const latestWorker = (latest.swarm.workers || []).find(item => item.name === worker.name)
      if (!latestWorker) return { status: 'cancelled', waited_ms: Date.now() - startedAt }
      const board = latest.swarm.board || []
      const cursor = latestWorker.last_read_id
      let start = 0
      if (cursor) {
        const index = board.findIndex(item => item.id === cursor)
        if (index >= 0) start = index + 1
      }
      const candidate = board.slice(start).find(message => message.topic === 'dependency_ready'
        && (!target || message.from === target)
        && (message.to === '@all' || message.to === `@${worker.name}`))
      if (candidate) {
        const messages = board.slice(start).filter(message => message.to === '@all' || message.to === `@${worker.name}` || message.id === candidate.id)
        await mutateSwarm(task.id, (current, swarm) => {
          markBoardRead(swarm, worker.name, messages)
          return {}
        })
        return finish('ready', { messages })
      }
      const targetWorker = target ? (latest.swarm.workers || []).find(item => item.name === target) : null
      if (targetWorker && ['failed', 'timed_out', 'cancelled', 'done'].includes(targetWorker.status)) {
        return finish('blocked', { reason: `Dependency worker ${target} is ${targetWorker.status} without a dependency_ready message` })
      }
      if (Date.now() - startedAt >= timeoutMs) return finish('timeout')
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }

  async function failSwarm(taskId, message) {
    if (disposed) return
    const task = store.getTask(taskId)
    if (!task || task.status === 'cancelled' || task.swarm?.stage === 'cancelled') return
    await mutateSwarm(taskId, (current, swarm) => {
      const terminalWorkers = (swarm.workers || []).filter(worker => ['done', 'failed', 'timed_out', 'cancelled'].includes(worker.status))
      const someDone = terminalWorkers.some(worker => worker.status === 'done')
      const someFailed = terminalWorkers.some(worker => worker.status !== 'done')
      const partial = someDone && someFailed
      swarm.stage = partial ? 'partial_success' : 'failed'
      swarm.error = String(message || 'Swarm failed').slice(0, 3000)
      if (swarm.verifier && !['passed', 'failed', 'error', 'cancelled'].includes(swarm.verifier.status)) {
        swarm.verifier.status = 'error'
        swarm.verifier.error = swarm.error
        swarm.verifier.finished_at = Date.now()
      }
      for (const worker of swarm.workers) {
        if (worker.status === 'queued' || worker.status === 'running' || worker.status === 'waiting') {
          worker.status = 'failed'
          worker.error = swarm.error
          worker.finished_at = Date.now()
        }
      }
      if (!swarm.report) {
        swarm.report = {
          passed: false,
          conclusion: partial ? 'PARTIAL' : 'FAIL',
          summary: swarm.error,
          verified_boundaries: '',
          unresolved_issues: [swarm.error],
          board_highlights: [],
          worker_summaries: (swarm.workers || []).map(worker => ({
            name: worker.name, status: worker.status, files: worker.changed_files || worker.file_scope || [],
            duration_ms: worker.started_at && worker.finished_at ? worker.finished_at - worker.started_at : null,
            summary: worker.summary || '',
            error: worker.error || null,
          })),
          total_duration_ms: null,
          usage: swarm.usage || null,
          generated_at: Date.now(),
        }
      }
      return {}
    })
    const current = store.getTask(taskId)
    if (current && current.status !== 'cancelled') {
      store.updateTask(taskId, { status: 'failed', error: message })
      const verifierIndex = Array.isArray(current.agents) ? current.agents.findIndex(agent => agent.name === 'verifier') : -1
      if (verifierIndex >= 0) store.updateTaskAgent(taskId, verifierIndex, { state: 'failed', error: message })
    }
    void persistSwarm(taskId)
  }

  async function handlePlanTurn(taskId) {
    if (disposed) return
    const initial = store.getTask(taskId)
    if (!initial || initial.mode !== 'swarm' || !initial.swarm) return
    if (initial.status === 'cancelled' || initial.swarm.stage !== 'planning') return
    if (planningTasks.has(taskId) || activeTasks.has(taskId)) return
    planningTasks.add(taskId)
    try {
      const rootEvents = await readSessionEvents(taskId)
      const rootSummary = summarizeEvents(rootEvents, { maxLogEntries: 10 })
      const parsed = extractJsonObject(rootSummary.lastAssistantText || '')
      const attempt = (initial.swarm.plan_attempts || 0) + 1
      const maxPlanAttempts = initial.swarm.max_plan_attempts || 2
      const validation = parsed
        ? validateSwarmPlan(parsed, { maxWorkers: initial.swarm.max_workers || 12 })
        : { ok: false, errors: ['No JSON plan was found in your final answer. Return only one fenced ```json code block with summary, workers, and verification_focus.'] }
      if (!validation.ok) {
        await mutateSwarm(taskId, (current, swarm) => { swarm.plan_attempts = attempt; return {} })
        if (attempt < maxPlanAttempts) {
          const latest = store.getTask(taskId)
          if (!latest || latest.status === 'cancelled' || latest.swarm?.stage === 'cancelled') return
          const lead = liveAgentOf(ctx, taskId)
          if (!lead || typeof lead.followup !== 'function') throw new Error('The Coordinator agent is not live; cannot send plan corrections')
          lead.followup(makeSwarmMessage(buildCoordinatorPlanPrompt(latest, attempt + 1, validation.errors)))
          return
        }
        await failSwarm(taskId, `Swarm plan invalid after ${attempt} attempt(s): ${validation.errors.join('; ')}`)
        return
      }
      const plan = validation.plan
      if (initial.swarm.use_worktree) {
        // Worktrees are prepared in runSwarm before workers start (see prepareWorktrees).
      }
      await mutateSwarm(taskId, (current, swarm) => {
        swarm.plan_attempts = attempt
        swarm.summary = plan.summary
        swarm.verification_focus = plan.verification_focus
        swarm.stage = 'dispatching'
        swarm.error = null
        swarm.workers = plan.workers.map(worker => ({
          name: worker.name,
          goal: worker.goal,
          file_scope: worker.file_scope,
          status: 'queued',
          session_id: null,
          summary: '',
          error: null,
          started_at: null,
          finished_at: null,
          last_read_id: null,
          waiting_for: null,
          worktree_path: null,
          changed_files: [],
          blockers: [],
          interface_changes: [],
          usage: null,
        }))
        swarm.board = []
        swarm.board_acks = {}
        swarm.verifier = {
          status: 'pending', summary: '', evidence_log: '', unresolved_issues: [],
          session_id: null, started_at: null, finished_at: null, error: null, usage: null,
        }
        swarm.report = null
        swarm.conflict = null
        swarm.usage = { coordinator: null, workers: null, verifier: null, total: null }
        return {}
      })
      activeTasks.add(taskId)
      void runSwarm(taskId).catch(error => {
        if (disposed || isCancelled(taskId)) return
        log('warn', `agent-manager: swarm run failed for ${taskId}: ${error?.message ?? String(error)}`)
        void failSwarm(taskId, `Swarm failed: ${error?.message ?? String(error)}`)
      })
    } catch (error) {
      if (!disposed && !isCancelled(taskId)) {
        log('warn', `agent-manager: swarm plan handling failed for ${taskId}: ${error?.message ?? String(error)}`)
        await failSwarm(taskId, `Swarm planning failed: ${error?.message ?? String(error)}`)
      }
    } finally {
      planningTasks.delete(taskId)
    }
  }

  async function prepareWorktrees(taskId) {
    const task = store.getTask(taskId)
    if (!task || !task.swarm?.use_worktree) return { ok: true }
    const root = task.swarm.worktree_root || path.join(task.cwd, '.swarm', 'worktrees')
    const baseline = new Map()
    try {
      const { stdout } = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: task.cwd, windowsHide: true })
      if (String(stdout).trim() !== 'true') throw new Error('not a git work tree')
    } catch (error) {
      return { ok: false, error: `use_worktree requires a Git repository: ${error?.message ?? String(error)}` }
    }
    try {
      await fs.mkdir(root, { recursive: true })
    } catch (error) {
      return { ok: false, error: `Could not create worktree directory: ${error?.message ?? String(error)}` }
    }
    const created = []
    try {
      const workers = task.swarm.workers || []
      // Baseline of the main workspace files in every worker scope (for conflict detection and merge).
      for (const worker of workers) {
        for (const rel of worker.file_scope || []) {
          const abs = path.join(task.cwd, rel)
          if (!baseline.has(scopeKey(rel))) {
            let entry = { existed: false, content: null }
            try {
              const stat = await fs.stat(abs)
              if (stat.isFile()) {
                const text = await fs.readFile(abs, 'utf8')
                if (stat.size <= snapshotLimitBytes && !text.includes('\u0000')) {
                  entry = { existed: true, content: text }
                } else {
                  entry = { existed: true, content: null }
                }
              }
            } catch (error) {
              if (!error || error.code !== 'ENOENT') throw error
            }
            baseline.set(scopeKey(rel), entry)
          }
        }
      }
      for (const worker of workers) {
        const worktreePath = path.join(root, worker.name)
        await execFileAsync('git', ['worktree', 'add', '--detach', worktreePath, 'HEAD'], { cwd: task.cwd, windowsHide: true })
        created.push(worker.name)
        await mutateSwarm(taskId, (current, swarm) => {
          const target = (swarm.workers || []).find(item => item.name === worker.name)
          if (target) target.worktree_path = worktreePath
          return {}
        })
      }
      return { ok: true, baseline, worktreeRoot: root }
    } catch (error) {
      for (const workerName of created.reverse()) {
        try {
          await execFileAsync('git', ['worktree', 'remove', '--force', path.join(root, workerName)], { cwd: task.cwd, windowsHide: true })
        } catch {}
      }
      return { ok: false, error: `Could not create Git worktree: ${error?.message ?? String(error)}` }
    }
  }

  async function mergeWorktrees(taskId, baseline) {
    const task = store.getTask(taskId)
    if (!task || !task.swarm?.use_worktree) return { ok: true }
    const workers = task.swarm.workers || []
    const mergedWorkers = []
    for (const worker of workers) {
      if (!worker.worktree_path) continue
      for (const rel of worker.file_scope || []) {
        const mainAbs = path.join(task.cwd, rel)
        const wtAbs = path.join(worker.worktree_path, rel)
        const base = baseline ? baseline.get(scopeKey(rel)) : null
        let mainCurrent = { existed: false, content: null }
        try {
          const stat = await fs.stat(mainAbs)
          if (stat.isFile()) {
            const text = await fs.readFile(mainAbs, 'utf8')
            if (stat.size <= snapshotLimitBytes && !text.includes('\u0000')) mainCurrent = { existed: true, content: text }
            else mainCurrent = { existed: true, content: null }
          }
        } catch (error) {
          if (!error || error.code !== 'ENOENT') throw error
        }
        if (base && (base.existed !== mainCurrent.existed || (base.content !== null && mainCurrent.content !== null && base.content !== mainCurrent.content))) {
          return { ok: false, conflict: { worker: worker.name, file: rel, reason: 'main workspace file changed while workers were running' }, mergedWorkers }
        }
        let next = { existed: false, content: null }
        try {
          const stat = await fs.stat(wtAbs)
          if (stat.isFile()) {
            const text = await fs.readFile(wtAbs, 'utf8')
            if (stat.size <= snapshotLimitBytes && !text.includes('\u0000')) next = { existed: true, content: text }
            else next = { existed: true, content: null }
          }
        } catch (error) {
          if (!error || error.code !== 'ENOENT') throw error
        }
        if (base && !base.existed && !next.existed) continue
        if (base && base.existed === next.existed && base.content !== null && next.content !== null && base.content === next.content) continue
        if (next.existed && next.content === null) {
          return { ok: false, conflict: { worker: worker.name, file: rel, reason: 'worktree result is binary or larger than the snapshot/merge limit' }, mergedWorkers }
        }
        if (next.existed) {
          if (base) store.setSnapshot(task.id, mainAbs, { before: base.content, existed: base.existed })
          await fs.mkdir(path.dirname(mainAbs), { recursive: true })
          await fs.writeFile(mainAbs, next.content, 'utf8')
        } else if (base) {
          store.setSnapshot(task.id, mainAbs, { before: base.content, existed: base.existed })
          await fs.unlink(mainAbs).catch(error => { if (error.code !== 'ENOENT') throw error })
        }
        mergedWorkers.push({ worker: worker.name, file: rel })
      }
    }
    return { ok: true, mergedWorkers }
  }

  async function cleanupWorktrees(taskId, keep = false) {
    if (keep) return
    const task = store.getTask(taskId)
    if (!task || !task.swarm?.use_worktree) return
    for (const worker of task.swarm.workers || []) {
      if (!worker.worktree_path) continue
      try {
        await execFileAsync('git', ['worktree', 'remove', '--force', worker.worktree_path], { cwd: task.cwd, windowsHide: true })
      } catch (error) {
        log('warn', `agent-manager: could not remove worktree ${worker.worktree_path}: ${error?.message ?? String(error)}`)
      }
    }
  }

  async function runPool(items, concurrency, fn) {
    const results = new Array(items.length)
    let next = 0
    const count = Math.max(1, Math.min(concurrency, items.length))
    const runners = []
    for (let i = 0; i < count; i += 1) {
      runners.push((async () => {
        while (true) {
          const index = next
          next += 1
          if (index >= items.length) return
          try {
            results[index] = await fn(items[index], index)
          } catch (error) {
            results[index] = { error }
          }
        }
      })())
    }
    await Promise.allSettled(runners)
    return results
  }

  function parseWorkerResult(result, raw, thrown, entry, timeoutSignal, taskId) {
    const base = {
      status: 'failed', summary: raw || '', changed_files: [], interface_changes: [], blockers: [],
      error: null,
    }
    if (entry.controller.signal.aborted || isCancelled(taskId)) return { ...base, status: 'cancelled', error: 'Cancelled' }
    if (thrown) return { ...base, error: thrown.message || String(thrown) }
    if (timeoutSignal && timeoutSignal.aborted) return { ...base, error: 'Worker timed out' }
    if (!result) return { ...base, error: 'Worker returned no result' }
    const stopReason = typeof result.stopReason === 'string' ? result.stopReason : null
    if (stopReason && stopReason !== 'completed') return { ...base, error: result.diagnostic || `Worker stopped: ${stopReason}` }
    let structured = isPlainObject(result.structured) ? result.structured : null
    if (!structured) structured = extractJsonObject(raw)
    const blockers = sanitizeStringArray(structured?.blockers, 20, 2000)
    return {
      status: 'done',
      summary: structured && typeof structured.summary === 'string' && structured.summary.trim() ? structured.summary.trim().slice(0, 6000) : (raw || '(worker finished without a summary)'),
      changed_files: sanitizeStringArray(structured?.changed_files, 200, 400),
      interface_changes: sanitizeStringArray(structured?.interface_changes, 40, 500),
      blockers,
      error: null,
      workerStatus: structured && structured.status === 'BLOCKED' ? 'BLOCKED' : 'DONE',
    }
  }

  async function runWorker({ taskId, task, worker, workers, leadAgent, provider, entry }) {
    const workerName = worker.name
    const workerModel = task.swarm?.worker_model || {}
    const startedAt = Date.now()
    let activation = null
    let sessionId = null
    let result = null
    let raw = ''
    let thrown = null
    let timeoutSignal = null
    await mutateSwarm(taskId, (current, swarm) => {
      const target = (swarm.workers || []).find(item => item.name === workerName)
      if (target) {
        target.status = 'running'
        target.started_at = startedAt
        target.error = null
      }
      return {}
    })
    try {
      const current = store.getTask(taskId)
      if (!current || isCancelled(taskId)) return
      const workerSnapshot = (current.swarm?.workers || []).find(item => item.name === workerName) || worker
      const prompt = buildWorkerPrompt({ task: current, worker: workerSnapshot, workers })
      const subagents = serviceOf(ctx, 'subagents')
      const llm = serviceOf(ctx, 'llm')
      if (!subagents || typeof subagents.startActivation !== 'function') throw new Error('DSH subagent service is unavailable')
      if (workerModel.provider && workerModel.model && llm && typeof llm.resolveCallConfig === 'function') {
        await llm.resolveCallConfig({ provider: workerModel.provider, model: workerModel.model })
      }
      if (entry.controller.signal.aborted) throw new Error('cancelled')
      try { timeoutSignal = AbortSignal.timeout(workerTimeoutMs) } catch {}
      const signal = timeoutSignal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([entry.controller.signal, timeoutSignal])
        : entry.controller.signal
      const workerCwd = workerSnapshot.worktree_path || task.cwd
      activation = await subagents.startActivation({
        provider,
        label: `${workerName}: ${String(worker.goal).slice(0, 60)}`,
        name: workerName,
        parent: leadAgent,
        cwd: workerCwd,
        prompt: [{ type: 'text', text: prompt }],
        outputSchema: SWARM_WORKER_SCHEMA,
        ...(workerModel.provider && workerModel.model ? { agentOptions: { provider: workerModel.provider, model: workerModel.model } } : {}),
        signal,
        delivery: 'caller',
      })
      entry.activations.add(activation)
      sessionId = String(activation.childId)
      await mutateSwarm(taskId, (latest, swarm) => {
        const target = (swarm.workers || []).find(item => item.name === workerName)
        if (target) {
          target.session_id = sessionId
          target.status = 'running'
        }
        return {}
      })
      try {
        result = await activation.result
      } catch (err) {
        thrown = err
      }
      raw = outputText(result && result.output).trim()
    } catch (err) {
      thrown = thrown || err
    } finally {
      if (activation) {
        entry.activations.delete(activation)
        try { await activation.dispose() } catch {}
      }
      releaseWorkerLocks(taskId, workerName)
    }
    if (disposed) return
    const outcome = parseWorkerResult(result, raw, thrown, entry, timeoutSignal, taskId)
    if (isCancelled(taskId)) return
    const finishedAt = Date.now()
    let workerUsage = null
    if (sessionId) {
      try {
        const events = await readSessionEvents(sessionId)
        workerUsage = sumUsageFromEvents(events)
      } catch {}
    }
    await mutateSwarm(taskId, (current, swarm) => {
      const target = (swarm.workers || []).find(item => item.name === workerName)
      if (target) {
        target.status = outcome.status
        target.summary = outcome.summary || ''
        target.error = outcome.error || null
        target.finished_at = finishedAt
        if (sessionId) target.session_id = sessionId
        target.changed_files = outcome.changed_files || []
        target.interface_changes = outcome.interface_changes || []
        target.blockers = outcome.blockers || []
        target.usage = workerUsage
      }
      if (!isPlainObject(swarm.usage)) swarm.usage = { coordinator: null, workers: null, verifier: null, total: null }
      swarm.usage.workers = addUsage(swarm.usage.workers, workerUsage || emptyUsage())
      appendBoard(swarm, {
        from: workerName,
        to: '@all',
        topic: outcome.status === 'done' ? 'done' : 'failed',
        summary: outcome.status === 'done'
          ? (outcome.workerStatus === 'BLOCKED' ? `BLOCKED: ${outcome.summary}` : outcome.summary)
          : (outcome.error || outcome.summary || 'worker failed'),
        affected_symbols: outcome.interface_changes || [],
        ref_files: outcome.changed_files && outcome.changed_files.length ? outcome.changed_files : (worker.file_scope || []),
        requires_ack: false,
      })
      return {}
    })
  }

  async function runVerifierAgent({ task, roleAgent, prompt, provider, leadAgent, taskId, entry, verifierIndex }) {
    let last = null
    let usage = emptyUsage()
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (disposed || entry.controller.signal.aborted || isCancelled(taskId)) break
      const roleName = attempt === 0 ? 'swarm-verifier' : 'swarm-verifier-2'
      let activation = null
      let sessionId = null
      let timeoutSignal = null
      try {
        const llm = serviceOf(ctx, 'llm')
        if (roleAgent && roleAgent.provider && roleAgent.model && llm && typeof llm.resolveCallConfig === 'function') {
          await llm.resolveCallConfig({ provider: roleAgent.provider, model: roleAgent.model })
        }
        try { timeoutSignal = AbortSignal.timeout(verifierTimeoutMs) } catch {}
        const signal = timeoutSignal && typeof AbortSignal.any === 'function'
          ? AbortSignal.any([entry.controller.signal, timeoutSignal])
          : entry.controller.signal
        const subagents = serviceOf(ctx, 'subagents')
        activation = await subagents.startActivation({
          provider,
          label: attempt === 0 ? 'global verifier' : 'global verifier retry',
          name: roleName,
          parent: leadAgent,
          cwd: task.cwd,
          prompt: [{
            type: 'text',
            text: attempt === 0 ? prompt : `${prompt}\n\nA previous Verifier attempt did not return valid structured output. You MUST call structured_output with a schema-valid object before finishing.`,
          }],
          outputSchema: SWARM_VERIFIER_SCHEMA,
          ...(roleAgent && roleAgent.provider && roleAgent.model ? { agentOptions: { provider: roleAgent.provider, model: roleAgent.model } } : {}),
          signal,
          delivery: 'caller',
        })
        entry.activations.add(activation)
        sessionId = String(activation.childId)
        await mutateSwarm(taskId, (current, swarm) => {
          if (swarm.verifier) swarm.verifier.session_id = sessionId
          return {}
        })
        if (store.hasTask(taskId)) store.updateTaskAgent(taskId, verifierIndex, { sessionId, state: 'running' })
        let result = null
        let thrown = null
        try {
          result = await activation.result
        } catch (err) {
          thrown = err
        }
        const raw = outputText(result && result.output).trim()
        last = sanitizeVerifierOutcome(result, raw, thrown, entry.controller.signal, timeoutSignal, sessionId)
        try {
          const events = await readSessionEvents(sessionId)
          usage = addUsage(usage, sumUsageFromEvents(events))
        } catch {}
        if (!last.error) break
        if (entry.controller.signal.aborted || (timeoutSignal && timeoutSignal.aborted)) break
      } catch (err) {
        last = {
          status: 'FAIL', evidence_log: '', unresolved_issues: [], summary: '',
          error: err?.message || String(err), sessionId, raw: '',
        }
        if (entry.controller.signal.aborted || (timeoutSignal && timeoutSignal.aborted)) break
      } finally {
        if (activation) {
          entry.activations.delete(activation)
          try { await activation.dispose() } catch {}
        }
      }
    }
    return { outcome: last || { status: 'FAIL', evidence_log: '', unresolved_issues: [], summary: '', error: 'Verifier did not run', sessionId: null, raw: '' }, usage }
  }

  async function runVerifier(taskId, entry) {
    const initial = store.getTask(taskId)
    if (!initial || initial.mode !== 'swarm' || !initial.swarm) return
    if (disposed || isCancelled(taskId)) return
    const startedAt = Date.now()
    await mutateSwarm(taskId, (current, swarm) => {
      swarm.stage = 'verifying'
      swarm.verifier = { ...(swarm.verifier || {}), status: 'running', started_at: startedAt, finished_at: null, error: null }
      return {}
    })
    const currentTask = store.getTask(taskId)
    const verifierIndex = Array.isArray(currentTask.agents)
      ? Math.max(0, currentTask.agents.findIndex(agent => agent.name === 'verifier'))
      : 1
    const verifierAgent = Array.isArray(currentTask.agents) && currentTask.agents[verifierIndex]
      ? currentTask.agents[verifierIndex]
      : { role: SWARM_ROLE_TEXT.verifier, provider: null, model: null }
    store.updateTaskAgent(taskId, verifierIndex, { state: 'running', error: null })
    const leadAgent = liveAgentOf(ctx, taskId)
    if (!leadAgent) throw new Error('The Coordinator agent is not live; cannot start the global Verifier')
    const subagents = serviceOf(ctx, 'subagents')
    if (!subagents || typeof subagents.startActivation !== 'function') throw new Error('DSH subagent service is unavailable')
    const provider = resolveSubagentProvider(ctx)
    if (!provider) throw new Error('No spawn/fork subagent provider is registered')
    const changes = await collectChanges(store, currentTask)
    const board = (currentTask.swarm.board || []).slice(-150)
    const boardIssues = scanBoardIssues(currentTask.swarm)
    const prompt = buildVerifierPrompt({
      task: currentTask, workers: currentTask.swarm.workers, board, changesText: changes.text,
      boardIssues, conflict: currentTask.swarm.conflict || null,
    })
    const { outcome, usage: verifierUsage } = await runVerifierAgent({
      task: currentTask, roleAgent: verifierAgent, prompt, provider, leadAgent, taskId, entry, verifierIndex,
    })
    if (disposed || isCancelled(taskId)) return
    let finalStatus = outcome.error ? 'FAIL' : (outcome.status === 'PASS' ? 'PASS' : 'FAIL')
    let evidenceLog = outcome.evidence_log || outcome.raw || ''
    const unresolved = [...outcome.unresolved_issues]
    let hostVerify = null
    const latestBeforeVerify = store.getTask(taskId)
    const workersNow = latestBeforeVerify?.swarm.workers || []
    const boardIssuesNow = scanBoardIssues(latestBeforeVerify.swarm)
    for (const worker of workersNow) {
      if (worker.status !== 'done') {
        unresolved.push(`Worker ${worker.name} is ${worker.status}: ${worker.error || worker.summary || 'no details'}`)
      }
      for (const blocker of worker.blockers || []) unresolved.push(`Worker ${worker.name} blocker: ${blocker}`)
    }
    for (const blocker of boardIssuesNow.blockers) unresolved.push(`Unresolved blocker ${blocker.id} from ${blocker.from} to ${blocker.to}: ${blocker.summary}`)
    for (const message of boardIssuesNow.unacked) unresolved.push(`Requires-ack message ${message.id} from ${message.from} to ${message.to} is not fully acknowledged: ${message.summary}`)
    if (latestBeforeVerify.swarm.conflict) unresolved.push(`Git worktree merge CONFLICT: ${JSON.stringify(latestBeforeVerify.swarm.conflict)}`)
    if (finalStatus === 'PASS' && unresolved.length > 0) {
      finalStatus = 'FAIL'
      evidenceLog = [evidenceLog, `Host acceptance gate raised issues:\n${unresolved.join('\n')}`].filter(Boolean).join('\n\n')
    }
    if (finalStatus === 'PASS' && String(currentTask.verifyCommand ?? '').trim() && typeof verifyTask === 'function') {
      try {
        const hostResult = await verifyTask(currentTask)
        hostVerify = hostResult
        if (!hostResult || hostResult.passed !== true) {
          finalStatus = 'FAIL'
          unresolved.push(`Host verification command failed (exit code ${hostResult?.exitCode ?? 'unknown'}${hostResult?.timedOut ? ', timed out' : ''}).`)
          evidenceLog = [evidenceLog, `Host verification output:\n${hostResult?.output || ''}`].filter(Boolean).join('\n\n')
        } else {
          evidenceLog = [evidenceLog, 'Host verification command exited with code 0.'].filter(Boolean).join('\n\n')
        }
      } catch (error) {
        finalStatus = 'FAIL'
        unresolved.push(`Host verification error: ${error?.message ?? String(error)}`)
        evidenceLog = [evidenceLog, `Host verification error: ${error?.message ?? String(error)}`].filter(Boolean).join('\n\n')
      }
    }
    if (outcome.error) unresolved.push(outcome.error)
    const latest = store.getTask(taskId)
    if (!latest || latest.status === 'cancelled' || latest.swarm?.stage === 'cancelled') return
    const allWorkers = latest.swarm.workers || []
    const someDone = allWorkers.some(worker => worker.status === 'done')
    const someNotDone = allWorkers.some(worker => worker.status !== 'done')
    const passed = finalStatus === 'PASS' && !outcome.error && unresolved.length === 0
    const conclusion = passed ? 'PASS' : (someDone && someNotDone ? 'PARTIAL' : 'FAIL')
    const finishedAt = Date.now()
    const summary = outcome.summary || (passed ? 'All workers and global checks passed.' : 'Global verification failed.')
    const errorMessage = passed ? null : (outcome.error || 'Swarm global verification failed')
    const coordinatorEvents = await readSessionEvents(taskId)
    const coordinatorUsage = sumUsageFromEvents(coordinatorEvents)
    const totalUsage = addUsage(addUsage(addUsage(coordinatorUsage, latest.swarm.usage?.workers || emptyUsage()), verifierUsage), emptyUsage())
    const boardHighlights = (latest.swarm.board || []).filter(item => ['interface_change', 'dependency_ready', 'blocker', 'question'].includes(item.topic)).slice(-40)
    if (!hostVerify) {
      store.updateVerify(taskId, {
        state: passed ? 'passed' : 'failed',
        lastExitCode: null,
        lastOutput: String(evidenceLog || summary || errorMessage || '').slice(0, 12000),
        lastRunAt: startedAt,
        lastDurationMs: finishedAt - startedAt,
      })
    }
    await mutateSwarm(taskId, (taskNow, swarm) => {
      swarm.stage = passed ? 'passed' : (conclusion === 'PARTIAL' ? 'partial_success' : 'failed')
      swarm.error = errorMessage
      swarm.verifier = {
        status: passed ? 'passed' : 'failed',
        summary: summary.slice(0, 6000),
        evidence_log: evidenceLog.slice(0, 12000),
        unresolved_issues: unresolved,
        session_id: outcome.sessionId || swarm.verifier?.session_id || null,
        started_at: startedAt,
        finished_at: finishedAt,
        error: outcome.error || null,
        usage: verifierUsage,
      }
      swarm.usage = {
        coordinator: coordinatorUsage,
        workers: swarm.usage?.workers || emptyUsage(),
        verifier: verifierUsage,
        total: addUsage(addUsage(coordinatorUsage, swarm.usage?.workers || emptyUsage()), verifierUsage),
      }
      swarm.report = {
        passed,
        conclusion,
        summary: summary.slice(0, 6000),
        verified_boundaries: evidenceLog.slice(0, 12000),
        unresolved_issues: unresolved,
        board_highlights: boardHighlights,
        worker_summaries: allWorkers.map(worker => ({
          name: worker.name,
          status: worker.status,
          files: worker.changed_files && worker.changed_files.length ? worker.changed_files : (worker.file_scope || []),
          duration_ms: worker.started_at && worker.finished_at ? worker.finished_at - worker.started_at : null,
          tokens: worker.usage?.totalTokens || 0,
          summary: worker.summary || '',
          error: worker.error || null,
        })),
        total_duration_ms: finishedAt - startedAt,
        usage: swarm.usage,
        generated_at: finishedAt,
      }
      return {}
    })
    store.updateTaskAgent(taskId, verifierIndex, {
      sessionId: outcome.sessionId || null,
      state: passed ? 'completed' : 'failed',
      error: outcome.error || null,
    })
    store.updateTask(taskId, { status: passed ? 'completed' : 'failed', error: errorMessage })
    void persistSwarm(taskId)
  }

  async function runSwarm(taskId) {
    if (disposed || isCancelled(taskId)) return
    activeTasks.add(taskId)
    const entry = { controller: new AbortController(), activations: new Set() }
    runs.set(taskId, entry)
    let baseline = null
    try {
      const initial = store.getTask(taskId)
      if (!initial || initial.mode !== 'swarm' || !initial.swarm) return
      if (initial.swarm.use_worktree) {
        const prepared = await prepareWorktrees(taskId)
        if (!prepared.ok) {
          await failSwarm(taskId, prepared.error || 'Could not prepare Git worktrees')
          return
        }
        baseline = prepared.baseline
      }
      await mutateSwarm(taskId, (current, swarm) => {
        if (swarm.stage !== 'running') swarm.stage = 'running'
        return {}
      })
      const task = store.getTask(taskId)
      const leadAgent = liveAgentOf(ctx, taskId)
      if (!leadAgent) throw new Error('The Coordinator agent is not live; cannot start workers')
      const subagents = serviceOf(ctx, 'subagents')
      if (!subagents || typeof subagents.startActivation !== 'function') throw new Error('DSH subagent service is unavailable')
      const provider = resolveSubagentProvider(ctx)
      if (!provider) throw new Error('No spawn/fork subagent provider is registered')
      const workers = task.swarm.workers.slice()
      const concurrency = Math.max(1, Math.min(10, task.swarm.max_concurrency || 3))
      await runPool(workers, concurrency, async worker => {
        if (disposed || isCancelled(taskId)) return null
        if (worker.status === 'done') return null
        return runWorker({ taskId, task, worker, workers, leadAgent, provider, entry })
      })
      if (disposed || isCancelled(taskId)) return
      if (task.swarm.use_worktree) {
        const merge = await mergeWorktrees(taskId, baseline)
        if (!merge.ok) {
          await mutateSwarm(taskId, (current, swarm) => {
            swarm.conflict = merge.conflict || { reason: 'merge conflict' }
            return {}
          })
        }
      }
      await runVerifier(taskId, entry)
      if (task.swarm.use_worktree) {
        const after = store.getTask(taskId)
        await cleanupWorktrees(taskId, Boolean(after?.swarm?.conflict) || after?.status === 'failed')
      }
    } catch (error) {
      if (!disposed && !isCancelled(taskId)) {
        log('warn', `agent-manager: swarm failed for ${taskId}: ${error?.message ?? String(error)}`)
        await failSwarm(taskId, `Swarm failed: ${error?.message ?? String(error)}`)
      }
    } finally {
      activeTasks.delete(taskId)
      if (runs.get(taskId) === entry) runs.delete(taskId)
      locksByTask.delete(taskId)
      for (const [callId, lease] of [...writeLeases.entries()]) {
        if (lease.taskId === taskId) writeLeases.delete(callId)
      }
    }
  }

  function onSessionEvent(session, event) {
    if (disposed || !event || !session) return
    const task = store.getTask(session.id)
    if (!task || task.mode !== 'swarm' || !task.swarm) return
    if (event.type !== 'turn/end') return
    if (task.status === 'cancelled' || task.status === 'completed' || task.status === 'failed') return
    if (task.swarm.stage !== 'planning') return
    if (planningTasks.has(task.id)) return
    const reason = event.data && typeof event.data.reason === 'object' ? event.data.reason : {}
    if (reason.kind === 'completed') {
      void handlePlanTurn(task.id)
      return
    }
    if (reason.kind === 'aborted') {
      const cause = reason.reason && typeof reason.reason === 'object' ? reason.reason.kind : undefined
      if (cause === 'user' || cause === 'parent' || cause === 'disposed') void cancel(task)
      else void failSwarm(task.id, `Coordinator turn aborted: ${reason.reason?.reason ?? cause ?? 'unknown'}`)
      return
    }
    const detail = reason.kind === 'error' ? (reason.error?.message ?? 'model error') : String(reason.kind ?? 'unknown')
    void failSwarm(task.id, `Coordinator turn ended: ${detail}`)
  }

  async function verifyNow(taskId) {
    const task = store.getTask(taskId)
    if (!task) { const error = new Error('Task not found'); error.code = 'NOT_FOUND'; throw error }
    if (!String(task.verifyCommand ?? '').trim()) { const error = new Error('No verification command is configured for this task'); error.code = 'BAD_REQUEST'; throw error }
    if (planningTasks.has(taskId) || activeTasks.has(taskId)) { const error = new Error('Wait for the swarm run to finish first'); error.code = 'CONFLICT'; throw error }
    if (typeof verifyTask === 'function') return verifyTask(task)
    const error = new Error('Verification runner is unavailable'); error.code = 'UNAVAILABLE'; throw error
  }

  async function retryFailed(taskId) {
    if (disposed) throw new Error('Agent Manager is disposed')
    if (planningTasks.has(taskId) || activeTasks.has(taskId)) {
      const error = new Error('Wait for the swarm run to finish before retrying')
      error.code = 'CONFLICT'
      throw error
    }
    const task = store.getTask(taskId)
    if (!task || task.mode !== 'swarm' || !task.swarm) { const error = new Error('Task not found'); error.code = 'NOT_FOUND'; throw error }
    if (task.status === 'cancelled') { const error = new Error('Cancelled swarm tasks cannot be retried'); error.code = 'BAD_REQUEST'; throw error }
    const retryable = task.swarm.workers.filter(worker => ['failed', 'timed_out', 'cancelled'].includes(worker.status))
    if (retryable.length === 0) { const error = new Error('No failed worker tracks to retry'); error.code = 'BAD_REQUEST'; throw error }
    const lead = liveAgentOf(ctx, taskId)
    if (!lead) { const error = new Error('The Coordinator agent is no longer live; cannot retry failed tracks'); error.code = 'CONFLICT'; throw error }
    await mutateSwarm(taskId, (current, swarm) => {
      for (const worker of swarm.workers) {
        if (['failed', 'timed_out', 'cancelled'].includes(worker.status)) {
          worker.status = 'queued'
          worker.error = null
          worker.summary = ''
          worker.session_id = null
          worker.started_at = null
          worker.finished_at = null
          worker.last_read_id = null
          worker.waiting_for = null
          worker.blockers = []
          worker.interface_changes = []
          worker.changed_files = []
          worker.usage = null
        }
      }
      swarm.stage = 'dispatching'
      swarm.error = null
      swarm.report = null
      swarm.conflict = null
      swarm.verifier = {
        status: 'pending', summary: '', evidence_log: '', unresolved_issues: [],
        session_id: null, started_at: null, finished_at: null, error: null, usage: null,
      }
      swarm.usage = {
        coordinator: swarm.usage?.coordinator || null,
        workers: swarm.usage?.workers || null,
        verifier: null,
        total: swarm.usage?.total || null,
      }
      return {}
    })
    store.updateTask(taskId, { status: 'running', error: null })
    const verifierIndex = Array.isArray(task.agents) ? task.agents.findIndex(agent => agent.name === 'verifier') : -1
    if (verifierIndex >= 0) store.updateTaskAgent(taskId, verifierIndex, { state: 'pending', error: null })
    activeTasks.add(taskId)
    void runSwarm(taskId).catch(error => {
      if (disposed || isCancelled(taskId)) return
      log('warn', `agent-manager: swarm retry failed for ${taskId}: ${error?.message ?? String(error)}`)
      void failSwarm(taskId, `Swarm retry failed: ${error?.message ?? String(error)}`)
    })
    return { started: true, retried: retryable.map(worker => worker.name) }
  }

  async function cancel(task) {
    if (!task) return
    const taskId = task.id
    const entry = runs.get(taskId)
    if (entry) {
      try { entry.controller.abort(new Error('task cancelled')) } catch {}
      await Promise.allSettled([...entry.activations].map(async activation => {
        try { await activation.dispose() } catch {}
      }))
    }
    if (queues.has(taskId)) {
      await mutateSwarm(taskId, (current, swarm) => {
        swarm.stage = 'cancelled'
        swarm.error = 'Cancelled by user'
        for (const worker of swarm.workers) {
          if (['queued', 'running', 'waiting'].includes(worker.status)) {
            worker.status = 'cancelled'
            worker.error = 'Cancelled by user'
            worker.finished_at = Date.now()
            worker.waiting_for = null
          }
        }
        if (swarm.verifier && ['pending', 'running'].includes(swarm.verifier.status)) {
          swarm.verifier.status = 'cancelled'
          swarm.verifier.error = 'Cancelled by user'
          swarm.verifier.finished_at = Date.now()
        }
        return {}
      })
    }
    const current = store.getTask(taskId)
    if (current && current.swarm && current.swarm.stage !== 'cancelled') {
      await mutateSwarm(taskId, (latest, swarm) => {
        swarm.stage = 'cancelled'
        swarm.error = 'Cancelled by user'
        return {}
      })
    }
    planningTasks.delete(taskId)
    locksByTask.delete(taskId)
    void persistSwarm(taskId)
  }

  function dispose() {
    disposed = true
    for (const entry of runs.values()) {
      try { entry.controller.abort(new Error('plugin disposed')) } catch {}
      for (const activation of entry.activations) {
        try {
          const result = activation.dispose?.()
          if (result && typeof result.catch === 'function') result.catch(() => {})
        } catch {}
      }
    }
    runs.clear()
    activeTasks.clear()
    planningTasks.clear()
    locksByTask.clear()
    writeLeases.clear()
  }

  return {
    onSessionEvent,
    postBoardMessage,
    readBoard,
    waitForDependency,
    pullUnreadForAgent,
    workerBaseForAgent,
    guardWorkerTool,
    releaseToolLocks,
    verifyNow,
    retryFailed,
    cancel,
    dispose,
    isRunning: taskId => planningTasks.has(taskId) || activeTasks.has(taskId),
  }
}

function sanitizeVerifierOutcome(result, raw, thrown, parentSignal, timeoutSignal, sessionId) {
  const base = { status: 'FAIL', evidence_log: raw || '', unresolved_issues: [], summary: raw ? raw.slice(0, 4000) : '', error: null, sessionId: sessionId || null, raw: raw || '' }
  if (parentSignal && parentSignal.aborted) return { ...base, error: 'cancelled' }
  if (timeoutSignal && timeoutSignal.aborted) return { ...base, error: 'Verifier timed out' }
  if (thrown) return { ...base, error: thrown.message || String(thrown) }
  if (!result) return { ...base, error: 'Verifier returned no result' }
  const stopReason = typeof result.stopReason === 'string' ? result.stopReason : null
  if (stopReason && stopReason !== 'completed') return { ...base, error: result.diagnostic || `Verifier stopped: ${stopReason}` }
  let structured = isPlainObject(result.structured) ? result.structured : null
  if (!structured && raw) structured = extractJsonObject(raw)
  const status = structured && (structured.verifier_status === 'PASS' || structured.verifier_status === 'FAIL') ? structured.verifier_status : null
  const evidence = structured && typeof structured.evidence_log === 'string' ? structured.evidence_log : (raw || '')
  const unresolved = structured && Array.isArray(structured.unresolved_issues)
    ? sanitizeStringArray(structured.unresolved_issues, 40, 3000)
    : []
  const summary = structured && typeof structured.summary === 'string' ? structured.summary.slice(0, 4000) : (raw || '').slice(0, 4000)
  if (!status) return { ...base, evidence_log: evidence, unresolved_issues: unresolved, summary, error: 'Verifier did not return verifier_status PASS or FAIL' }
  return { status, evidence_log: evidence.slice(0, 12000), unresolved_issues: unresolved, summary, error: null, sessionId, raw: raw || '' }
}

function snapshotAll(session) {
  if (!session || typeof session.snapshotEvents !== 'function') return []
  try {
    const total = Number(session.seq ?? 0)
    if (Number.isFinite(total) && total > 0) {
      const events = session.snapshotEvents(0, total)
      if (Array.isArray(events)) return events
    }
  } catch {}
  try {
    const events = session.snapshotEvents()
    return Array.isArray(events) ? events : []
  } catch {
    return []
  }
}

function buildSwarmReportMarkdown(task, swarm) {
  const report = swarm.report || {}
  const lines = [
    `# Swarm report — ${task.id}`,
    '',
    `- Goal: ${task.goal}`,
    `- Working directory: ${task.cwd}`,
    `- Overall conclusion: ${report.conclusion || (report.passed ? 'PASS' : 'FAIL')}`,
    `- Stage: ${swarm.stage}`,
    report.generated_at ? `- Generated at: ${new Date(report.generated_at).toISOString()}` : '',
    `- Total duration: ${report.total_duration_ms != null ? `${report.total_duration_ms}ms` : 'n/a'}`,
    `- Tokens (total): ${report.usage?.total?.totalTokens ?? 0} (coordinator ${report.usage?.coordinator?.totalTokens ?? 0}, workers ${report.usage?.workers?.totalTokens ?? 0}, verifier ${report.usage?.verifier?.totalTokens ?? 0})`,
    '',
    '## Worker tracks and changed files',
    '',
    '| Worker | Status | Changed / scoped files | Duration | Tokens | Summary / error |',
    '| --- | --- | --- | --- | --- | --- |',
    ...(report.worker_summaries || []).map(item => `| ${item.name} | ${item.status} | ${(item.files || []).join('<br>') || '-'} | ${item.duration_ms != null ? `${item.duration_ms}ms` : '-'} | ${item.tokens ?? 0} | ${String(item.error || item.summary || '').replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`),
    '',
    '### Worker summaries',
    '',
    ...(report.worker_summaries || []).map(item => `- **${item.name}** (${item.status}): ${String(item.summary || item.error || '(no summary)').replace(/\n/g, ' ')}`),
    '',
    '## Key cross-module changes / board highlights',
    '',
    ...((report.board_highlights || []).length > 0
      ? report.board_highlights.map(item => `- #${item.ts} [${item.topic}] from ${item.from} to ${item.to}: ${item.summary}${item.affected_symbols?.length ? ` (symbols: ${item.affected_symbols.join(', ')})` : ''}${item.ref_files?.length ? ` (files: ${item.ref_files.join(', ')})` : ''}`)
      : ['- (none)']),
    '',
    '## Verifier checks and results',
    '',
    report.verified_boundaries || '(none)',
    '',
    '## Unresolved risks / manual intervention',
    '',
    ...((report.unresolved_issues || []).length > 0 ? report.unresolved_issues.map(item => `- ${item}`) : ['- (none)']),
    '',
    '## Worker results',
    '',
    ...(swarm.workers || []).map(worker => `### ${worker.name} — ${worker.status}\n\n${worker.summary || '(no summary)'}\n${worker.error ? `\nError: ${worker.error}\n` : ''}`),
    '',
  ]
  return lines.filter(line => line !== undefined).join('\n')
}

export const SWARM_TEST = {
  extractJsonObject,
  sanitizeWorkerName,
  normalizeScopePath,
  validateSwarmPlan,
  buildCoordinatorPlanPrompt,
  buildWorkerPrompt,
  buildVerifierPrompt,
  scanBoardIssues,
  expectedAckers,
  formatBoardMessages,
}
