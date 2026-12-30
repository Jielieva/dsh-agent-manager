/**
 * Deep-dive ("Deep Boost") adversarial orchestration for Agent Manager.
 *
 * The Solver is the task's root DSH session. After each Solver turn ends, this
 * coordinator runs a deterministic loop with two fresh, isolated subagents:
 *
 *   Solver -> Critic -> Verifier -> (feedback to Solver on failure)
 *
 * Critic and Verifier never see the Solver conversation; they receive only the
 * structured handoff (hypothesis, patch diff, and—for Verifier—the Critic's
 * structured findings). Both must finish through DSH's `structured_output`
 * tool, so their verdicts are schema-validated instead of parsed from prose.
 *
 * Success: no high-severity Critic finding AND Verifier PASS (plus the
 * optional host verification command exits 0).
 * Circuit breakers: max rounds, or two consecutive Verifier FAIL rounds with
 * highly repetitive evidence logs.
 */
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { spawn as spawnChild } from 'node:child_process'
import { summarizeEvents } from './summary.js'
import { lineDiff } from './diff.js'

export const DEEP_DIVE_ROLE_TEXT = {
  solver: 'Own the root-cause analysis and fix. Investigate the problem, reproduce it, identify the root cause, implement the smallest sound fix, and explain evidence, changes, and remaining uncertainties.',
  critic: 'Attack the solution. Construct concrete counterexamples, race conditions, privilege/security issues, rollback/migration risks, edge cases, and missing validation. Inspect the actual code and only report substantiated findings; separate confirmed flaws from residual risks. Never answer with vague approval.',
  verifier: 'Verify the solution with evidence. Run the reproduction, unit tests, stress checks, and static checks that matter. Report exact commands, exit codes, observed results, and any failures; never claim a check passed without running it.',
}

export const CRITIC_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
          counter_example: { type: 'string' },
        },
        required: ['severity', 'counter_example'],
        additionalProperties: false,
      },
    },
    residual_risks: { type: 'array', items: { type: 'string' } },
  },
  required: ['summary', 'findings', 'residual_risks'],
  additionalProperties: false,
}

export const VERIFIER_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    verifier_status: { type: 'string', enum: ['PASS', 'FAIL'] },
    evidence_log: { type: 'string' },
  },
  required: ['verifier_status', 'evidence_log'],
  additionalProperties: false,
}

const DEEP_DIVE_SOURCE = { kind: 'agent-manager', form: 'deep-dive' }

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function boundedInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

function makeDeepDiveMessage(text) {
  return deepFreeze(structuredClone({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: DEEP_DIVE_SOURCE,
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

function parseSolverAnswer(rawText) {
  const raw = String(rawText ?? '').trim()
  const parsed = extractJsonObject(raw)
  if (parsed && typeof parsed.hypothesis === 'string' && parsed.hypothesis.trim()) {
    const hypothesis = parsed.hypothesis.trim()
    const extras = []
    if (typeof parsed.evidence === 'string' && parsed.evidence.trim()) extras.push(`Evidence: ${parsed.evidence.trim()}`)
    if (typeof parsed.uncertainties === 'string' && parsed.uncertainties.trim()) extras.push(`Uncertainties: ${parsed.uncertainties.trim()}`)
    return extras.length > 0 ? `${hypothesis}\n\n${extras.join('\n')}` : hypothesis
  }
  return raw || '(The Solver finished its turn without a final text answer.)'
}

function normalizeFindings(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (!isPlainObject(item)) continue
    if (!['high', 'medium', 'low'].includes(item.severity)) continue
    const counter = typeof item.counter_example === 'string' ? item.counter_example.trim() : ''
    if (!counter) continue
    out.push({ severity: item.severity, counter_example: counter.slice(0, 6000) })
    if (out.length >= 20) break
  }
  return out
}

function normalizeRisks(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const text = item.trim()
    if (!text) continue
    out.push(text.slice(0, 4000))
    if (out.length >= 20) break
  }
  return out
}

export function emptyUsage() {
  return {
    inputTokens: 0, outputTokens: 0, totalTokens: 0,
    cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
  }
}

export function addUsage(a, b) {
  const left = isPlainObject(a) ? a : {}
  const right = isPlainObject(b) ? b : {}
  const out = {}
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']) {
    const x = Number.isFinite(left[key]) ? left[key] : 0
    const y = Number.isFinite(right[key]) ? right[key] : 0
    out[key] = Math.max(0, x + y)
  }
  return out
}

function subtractUsage(a, b) {
  const left = isPlainObject(a) ? a : {}
  const right = isPlainObject(b) ? b : {}
  const out = {}
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']) {
    const x = Number.isFinite(left[key]) ? left[key] : 0
    const y = Number.isFinite(right[key]) ? right[key] : 0
    out[key] = Math.max(0, x - y)
  }
  return out
}

export function sumUsageFromEvents(events) {
  const total = emptyUsage()
  if (!Array.isArray(events)) return total
  for (const event of events) {
    if (!event || event.type !== 'assistant/message') continue
    const usage = event.data && event.data.usage
    if (!isPlainObject(usage)) continue
    const input = Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0
    const output = Number.isFinite(usage.outputTokens) ? usage.outputTokens : 0
    const cacheRead = Number.isFinite(usage.cacheReadTokens) ? usage.cacheReadTokens : 0
    const cacheWrite = Number.isFinite(usage.cacheWriteTokens) ? usage.cacheWriteTokens : 0
    const reasoning = Number.isFinite(usage.reasoningTokens) ? usage.reasoningTokens : 0
    const explicitTotal = Number.isFinite(usage.totalTokens) ? usage.totalTokens : null
    const turnTotal = explicitTotal !== null ? explicitTotal : input + output + cacheRead + cacheWrite
    total.inputTokens += input
    total.outputTokens += output
    total.cacheReadTokens += cacheRead
    total.cacheWriteTokens += cacheWrite
    total.reasoningTokens += reasoning
    total.totalTokens += turnTotal
  }
  return total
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

function resolveSubagentProvider(ctx) {
  const subagents = serviceOf(ctx, 'subagents')
  if (!subagents || typeof subagents.getProvider !== 'function') return null
  for (const name of ['spawn', 'fork']) {
    try {
      if (subagents.getProvider(name)) return name
    } catch {}
  }
  return null
}

function agentIndexFor(task, role) {
  const index = Array.isArray(task.agents) ? task.agents.findIndex(agent => agent && agent.name === role) : -1
  if (index >= 0) return index
  return role === 'solver' ? 0 : role === 'critic' ? 1 : 2
}

function agentByRole(task, role) {
  const index = agentIndexFor(task, role)
  return Array.isArray(task.agents) ? task.agents[index] : undefined
}

function formatChangesSummary(changes) {
  return changes.files.length > 0 ? changes.files.join(', ') : 'No snapshotted file changes.'
}

export async function collectChanges(store, task, maxChars = 8000) {
  const snapshots = store.getSnapshots(task.id)
  const files = []
  const parts = []
  let used = 0
  for (const [absPath, snapshot] of Object.entries(snapshots || {})) {
    let before = snapshot.existed === true ? (typeof snapshot.before === 'string' ? snapshot.before : '') : ''
    let after = ''
    let exists = false
    try {
      const stat = await fs.stat(absPath)
      if (stat.isFile() && stat.size <= 512 * 1024) {
        after = await fs.readFile(absPath, 'utf8')
        if (!after.includes('\u0000')) exists = true
      }
    } catch {}
    const existedBefore = snapshot.existed === true
    let status
    if (existedBefore && !exists) status = 'deleted'
    else if (!existedBefore && exists) status = 'created'
    else if (existedBefore && exists) {
      if (before === after) continue
      status = 'modified'
    } else continue
    const relative = task.cwd ? (path.relative(task.cwd, absPath) || absPath).replace(/\\/g, '/') : absPath
    files.push(`${relative} (${status})`)
    if (used >= maxChars) continue
    const diff = lineDiff(before, exists ? after : '', 160)
    const lines = diff.ops.map(op => `${op.type === 'add' ? '+' : op.type === 'del' ? '-' : ' '}${op.text}`)
    if (diff.truncated) lines.push('… diff truncated …')
    const block = `### ${relative} (${status})\n${lines.join('\n')}`
    const remaining = maxChars - used
    parts.push(block.length > remaining ? block.slice(0, Math.max(0, remaining)) + '\n…' : block)
    used += Math.min(block.length, remaining)
  }
  if (parts.length === 0) {
    return { text: '(no snapshotted file changes yet)', files, summary: 'No snapshotted file changes.' }
  }
  return { text: parts.join('\n\n'), files, summary: formatChangesSummary({ files }) }
}

function briefTaskProblem(task) {
  const lines = [`Problem:\n${String(task.goal ?? '').trim() || '(no goal text)'}`]
  if (String(task.repro ?? '').trim()) lines.push(`Reproduction clues:\n${String(task.repro).trim()}`)
  if (String(task.verifyCommand ?? '').trim()) {
    lines.push(`Verification command configured by the user: \`${String(task.verifyCommand).trim()}\``)
  }
  return lines.join('\n\n')
}

export function buildInitialSolverPrompt(task) {
  const maxRounds = task.deepDive?.max_rounds || 3
  const solverRole = (agentByRole(task, 'solver')?.role || DEEP_DIVE_ROLE_TEXT.solver).trim()
  return [
    'You are the Solver in a deep-dive problem-solving team. You own the investigation, the root-cause hypothesis, and the fix.',
    `Your role:\n${solverRole}`,
    briefTaskProblem(task),
    [
      'How this team works:',
      '- After each of your turns, an independent Critic with a clean context will attack your final solution and a Verifier will run objective checks.',
      '- If the Critic reports high-severity counterexamples or the Verifier fails, you will receive their structured evidence and must revise your solution and finish your turn again.',
      `- You have at most ${maxRounds} round(s). The task converges only when the Critic reports no high-severity findings and the Verifier returns PASS.`,
      '- Do not start additional subagents; the Critic and Verifier are managed automatically.',
      '- Inspect the real code and environment, make the fix, and verify your own work where useful.',
    ].join('\n'),
    'STRICT OUTPUT CONTRACT: when you finish this turn, end with one fenced ```json code block containing exactly {"hypothesis":"...","change_summary":"...","evidence":"...","uncertainties":"..."} and do not put prose after it. The host combines your hypothesis with the patch diff it captured from file snapshots; explain your exact changes in change_summary and the evidence you gathered in evidence.',
  ].join('\n\n')
}

export function buildCriticPrompt({ task, round, hypothesis, patchDiff, role }) {
  const roleText = (role || DEEP_DIVE_ROLE_TEXT.critic).trim()
  return [
    `You are the Critic in a deep-dive problem-solving team (round ${round}). You have a clean context and do not see the Solver's reasoning; judge only the final proposal and the real code.`,
    `Your role:\n${roleText}`,
    briefTaskProblem(task),
    `Solver's final answer / hypothesis:\n<<<\n${hypothesis}\n>>>`,
    `Current patch diff (captured by the host from file snapshots):\n<<<\n${patchDiff}\n>>>`,
    [
      'Your job: try to break this solution. Construct concrete, reproducible counterexamples or explicit attack vectors for race conditions, boundary cases, privilege/security issues, rollback/migration risks, and missing validation.',
      'Inspect the actual files and run small non-mutating experiments where useful. Do not modify project files.',
      'Do not give vague praise or vague concerns. Every finding must include a severity (high, medium, or low) and a concrete counter_example with inputs, sequence, or attack path. Put broader concerns that are not confirmed findings into residual_risks.',
      'If you find no substantive flaw, return an empty findings array and explain what you inspected in summary.',
    ].join('\n'),
    'STRICT OUTPUT CONTRACT: finish by calling the `structured_output` tool with a schema-valid object exactly of the form {"summary":"...","findings":[{"severity":"high|medium|low","counter_example":"..."}],"residual_risks":["..."]}. Do not rely on plain text; the structured_output call is your result.',
  ].join('\n\n')
}

export function buildVerifierPrompt({ task, round, hypothesis, patchDiff, criticFindings, criticSummary, role }) {
  const roleText = (role || DEEP_DIVE_ROLE_TEXT.verifier).trim()
  const findings = Array.isArray(criticFindings) && criticFindings.length > 0
    ? criticFindings.map(item => `- [${item.severity}] ${item.counter_example}`).join('\n')
    : '- (Critic reported no concrete findings.)'
  return [
    `You are the Verifier in a deep-dive problem-solving team (round ${round}). You do not debate; you produce objective evidence with your tools.`,
    `Your role:\n${roleText}`,
    briefTaskProblem(task),
    `Solver's final answer / hypothesis:\n<<<\n${hypothesis}\n>>>`,
    `Current patch diff (captured by the host from file snapshots):\n<<<\n${patchDiff}\n>>>`,
    `Critic's structured findings to verify (treat as claims, not facts):\n<<<\n${criticSummary ? `Critic summary: ${criticSummary}\n` : ''}${findings}\n>>>`,
    [
      'Run the reproduction, the configured verification command (if any), unit tests, stress checks, and static analysis that matter. Use terminal/file tools to inspect the real environment and observe real results.',
      'Do not modify implementation files. Prefer read-only checks; temporary test scripts are acceptable only if needed, and remove them before finishing.',
      'Return PASS only when the goal is actually satisfied and checks pass. Return FAIL otherwise, with the exact commands, exit codes, and observed output in evidence_log.',
    ].join('\n'),
    'STRICT OUTPUT CONTRACT: finish by calling the `structured_output` tool with a schema-valid object exactly of the form {"verifier_status":"PASS|FAIL","evidence_log":"..."}. Do not rely on plain text; the structured_output call is your result.',
  ].join('\n\n')
}

export function buildFeedbackPrompt({
  task, round, maxRounds, criticFindings, residualRisks, criticError,
  verifierStatus, evidenceLog, verifierError, hostVerify,
}) {
  const findings = Array.isArray(criticFindings) && criticFindings.length > 0
    ? criticFindings.map(item => `- [${item.severity}] ${item.counter_example}`).join('\n')
    : '- None'
  const risks = Array.isArray(residualRisks) && residualRisks.length > 0
    ? residualRisks.map(item => `- ${item}`).join('\n')
    : '- None'
  const parts = [
    `[deep-dive] Round ${round}/${maxRounds} did not converge. The Critic and Verifier re-checked your latest solution.`,
    `Critic high/medium/low findings:\n${findings}`,
    `Critic residual risks / questions:\n${risks}`,
    criticError ? `Critic error: ${criticError}` : '',
    `Verifier status: ${verifierStatus}${verifierError ? ` (error: ${verifierError})` : ''}`,
    `Verifier evidence log:\n<<<\n${evidenceLog || '(no evidence log)'}\n>>>`,
    hostVerify && hostVerify.ran
      ? `Host verification command \`${String(task.verifyCommand ?? '').trim()}\` exited with code ${hostVerify.exit_code}${hostVerify.timed_out ? ' (timed out)' : ''}.\n${hostVerify.output || ''}`
      : '',
    'Revise the solution so that high-severity findings are eliminated (or rebutted with concrete evidence) and the Verifier passes. Do not merely restate the previous answer: make the needed code or test changes. Then end your turn with an updated hypothesis, changes, and evidence.',
  ].filter(Boolean)
  return parts.join('\n\n')
}

function normalizeLog(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/[0-9a-f]{8,}/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Deterministic "highly repetitive error log" check used by the circuit
 * breaker. Numbers, hex ids, and whitespace are normalized; then line/sentence
 * sets are compared with Jaccard similarity.
 */
export function logsHighlySimilar(a, b) {
  const na = normalizeLog(a)
  const nb = normalizeLog(b)
  if (!na && !nb) return true
  if (na === nb) return true
  const split = value => [...new Set(value.split(/[.;\n]+/).map(item => item.trim()).filter(Boolean))]
  const left = split(na)
  const right = split(nb)
  if (left.length === 0 || right.length === 0) return false
  const rightSet = new Set(right)
  let intersection = 0
  for (const item of left) if (rightSet.has(item)) intersection += 1
  const union = left.length + right.length - intersection
  return union > 0 && intersection / union >= 0.8
}

function highFindings(round) {
  return Array.isArray(round?.critic_findings)
    ? round.critic_findings.filter(item => item.severity === 'high').length
    : 0
}

function chooseBestRound(rounds) {
  if (!Array.isArray(rounds) || rounds.length === 0) return null
  const score = round => [
    -highFindings(round),
    round.verifier_status === 'PASS' ? 1 : 0,
    -(Array.isArray(round.critic_findings) ? round.critic_findings.length : 0),
    round.round,
  ]
  return rounds.reduce((best, round) => {
    if (!best) return round
    const a = score(round)
    const b = score(best)
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return a[i] > b[i] ? round : best
    }
    return round.round > best.round ? round : best
  }, null)
}

function buildReport({ rounds, converged, breakerReason, error }) {
  const list = Array.isArray(rounds) ? rounds : []
  const best = converged ? list[list.length - 1] : chooseBestRound(list)
  const risks = []
  if (breakerReason === 'max-rounds') risks.push('Circuit breaker: reached the maximum number of rounds without convergence.')
  if (breakerReason === 'repeated-verifier-failure') risks.push('Circuit breaker: the Verifier failed twice with highly repetitive evidence.')
  if (error) risks.push(error)
  if (best) {
    for (const finding of best.critic_findings || []) risks.push(`[${finding.severity}] ${finding.counter_example}`)
    for (const risk of best.residual_risks || []) risks.push(risk)
    if (best.verifier_status !== 'PASS') risks.push(`Verifier: FAIL${best.evidence_log ? ` — ${String(best.evidence_log).split(/\r?\n/).filter(Boolean)[0]?.slice(0, 300) ?? ''}` : ''}`)
    if (best.host_verify && best.host_verify.ran && (best.host_verify.exit_code !== 0 || best.host_verify.timed_out)) {
      risks.push(`Host verification failed (exit code ${best.host_verify.exit_code}${best.host_verify.timed_out ? ', timed out' : ''}).`)
    }
  } else {
    risks.push('No completed evaluation round is available.')
  }
  const verified = best && best.verifier_status === 'PASS'
    ? [
        best.evidence_log || 'Verifier returned PASS without a detailed log.',
        best.host_verify && best.host_verify.ran
          ? `Host verification command exited with code ${best.host_verify.exit_code}${best.host_verify.timed_out ? ' (timed out)' : ''}.`
          : '',
      ].filter(Boolean).join('\n\n')
    : 'No round passed verification; see the unresolved risk report.'
  return {
    converged: converged === true,
    circuit_broken: Boolean(breakerReason),
    breaker_reason: breakerReason || null,
    best_round: best ? best.round : 0,
    rounds: list.length,
    final_solution: best ? best.hypothesis : '',
    change_summary: best ? (best.changes_summary || '') : '',
    patch_diff: best ? best.patch_diff : '',
    verified_boundaries: verified,
    uncovered_risks: risks.length > 0 ? risks.join('\n') : 'None reported.',
    generated_at: Date.now(),
  }
}

/**
 * @param {{ ctx: any, store: any, config?: any, log?: (level: string, message: string) => void }} plugin
 */
export function createDeepDiveCoordinator(plugin) {
  const { ctx, store, config = {}, log = () => {} } = plugin
  const roleTimeoutMs = boundedInt(config.deepDiveRoleTimeoutMs, 300000, 5000, 3600000)
  const maxRetries = boundedInt(config.deepDiveRoleRetries, 1, 0, 3)
  const verifyTimeoutMs = boundedInt(config.verifyTimeoutMs, 120000, 5000, 600000)
  /** @type {Map<string, { controller: AbortController, activations: Set<any> }>} */
  const evaluations = new Map()
  let disposed = false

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

  async function runHostVerify(task, signal) {
    const command = String(task.verifyCommand ?? '').trim()
    if (!command) return null
    const startedAt = Date.now()
    const formatOutput = result => {
      const parts = []
      const stdout = typeof result?.stdout?.text === 'string' ? result.stdout.text.trim() : ''
      const stderr = typeof result?.stderr?.text === 'string' ? result.stderr.text.trim() : ''
      if (stdout) parts.push(`stdout:\n${stdout}`)
      if (stderr) parts.push(`stderr:\n${stderr}`)
      if (result?.timedOut) parts.push(`[timed out after ${verifyTimeoutMs}ms]`)
      return parts.join('\n').slice(0, 8000)
    }
    const shell = serviceOf(ctx, 'shell')
    if (shell && typeof shell.resolve === 'function' && typeof shell.execute === 'function') {
      try {
        const spec = shell.resolve({
          command,
          workdir: task.cwd,
          timeoutMs: verifyTimeoutMs,
          onExpiry: 'kill',
          stdoutMaxBytes: 65536,
          signal,
        })
        const execution = await shell.execute(spec)
        const result = await execution.result()
        return {
          ran: true,
          exit_code: Number.isFinite(result.exitCode) ? result.exitCode : null,
          timed_out: result.timedOut === true,
          output: formatOutput(result),
          duration_ms: Date.now() - startedAt,
        }
      } catch (error) {
        if (signal.aborted) {
          return { ran: true, exit_code: null, timed_out: false, output: 'aborted', duration_ms: Date.now() - startedAt }
        }
        log('warn', `agent-manager: deep-dive host verification failed, falling back to child_process: ${error?.message ?? String(error)}`)
      }
    }
    return new Promise(resolve => {
      let stdout = ''
      let stderr = ''
      let settled = false
      let timer = null
      let child = null
      const finish = outcome => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', onAbort)
        const parts = []
        if (stdout.trim()) parts.push(`stdout:\n${stdout.trim()}`)
        if (stderr.trim()) parts.push(`stderr:\n${stderr.trim()}`)
        if (outcome.timedOut) parts.push(`[timed out after ${verifyTimeoutMs}ms]`)
        if (outcome.error) parts.push(`error: ${outcome.error?.message ?? String(outcome.error)}`)
        resolve({
          ran: true,
          exit_code: outcome.exitCode ?? null,
          timed_out: outcome.timedOut === true,
          output: parts.join('\n').slice(0, 8000),
          duration_ms: Date.now() - startedAt,
        })
      }
      const onAbort = () => {
        try { child?.kill() } catch {}
        finish({ exitCode: null, error: signal?.reason })
      }
      try {
        child = spawnChild(command, { cwd: task.cwd, shell: true, windowsHide: true, env: process.env })
      } catch (error) {
        finish({ exitCode: null, error })
        return
      }
      child.stdout?.on('data', chunk => {
        stdout += String(chunk)
        if (stdout.length > 300000) stdout = stdout.slice(-150000)
      })
      child.stderr?.on('data', chunk => {
        stderr += String(chunk)
        if (stderr.length > 300000) stderr = stderr.slice(-150000)
      })
      child.on('error', error => finish({ exitCode: null, error }))
      child.on('close', (code, signalName) => finish({ exitCode: code, signal: signalName }))
      timer = setTimeout(() => {
        try { child?.kill() } catch {}
        finish({ exitCode: null, timedOut: true })
      }, verifyTimeoutMs)
      if (timer && typeof timer.unref === 'function') timer.unref()
      if (signal) {
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }

  async function runRoleAttempt({
    task, role, roleAgent, prompt, schema, round, attempt, entry, provider, leadAgent, parentSignal,
  }) {
    const subagents = serviceOf(ctx, 'subagents')
    const llm = serviceOf(ctx, 'llm')
    let timeoutSignal = null
    try { timeoutSignal = AbortSignal.timeout(roleTimeoutMs) } catch {}
    const attemptSignal = timeoutSignal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([parentSignal, timeoutSignal])
      : parentSignal
    let activation = null
    let childId = null
    let raw = ''
    const base = {
      role,
      findings: [],
      residual_risks: [],
      summary: '',
      verifier_status: 'FAIL',
      evidence_log: '',
      error: null,
      sessionId: null,
      usage: emptyUsage(),
      raw: '',
      retryable: false,
    }
    try {
      if (roleAgent && roleAgent.provider && roleAgent.model && llm && typeof llm.resolveCallConfig === 'function') {
        await llm.resolveCallConfig({ provider: roleAgent.provider, model: roleAgent.model })
      }
      if (attemptSignal.aborted) throw new Error('cancelled or timed out before the role started')
      activation = await subagents.startActivation({
        provider,
        label: `${role} · round ${round}${attempt > 0 ? ' · retry' : ''}`,
        name: `${role}-r${round}${attempt > 0 ? `-${attempt}` : ''}`,
        parent: leadAgent,
        cwd: task.cwd,
        prompt: [{
          type: 'text',
          text: attempt > 0
            ? `${prompt}\n\nA previous attempt did not return valid structured output. You MUST report the final result by calling structured_output with a schema-valid object before finishing.`
            : prompt,
        }],
        outputSchema: schema,
        ...(roleAgent && roleAgent.provider && roleAgent.model
          ? { agentOptions: { provider: roleAgent.provider, model: roleAgent.model } }
          : {}),
        signal: attemptSignal,
        delivery: 'caller',
      })
      entry.activations.add(activation)
      childId = String(activation.childId)
      if (store.hasTask(task.id)) {
        store.updateTaskAgent(task.id, agentIndexFor(task, role), { sessionId: childId, state: 'running', error: null })
      }
      let result = null
      let thrown = null
      try {
        result = await activation.result
      } catch (error) {
        thrown = error
      }
      const childEvents = await readSessionEvents(childId)
      const usage = sumUsageFromEvents(childEvents)
      raw = outputText(result && result.output).trim()
      let structured = result && isPlainObject(result.structured) ? result.structured : null
      if (!structured && raw) structured = extractJsonObject(raw)
      const stopReason = result && typeof result.stopReason === 'string' ? result.stopReason : null
      const diagnostic = result && typeof result.diagnostic === 'string' ? result.diagnostic : ''
      let error = thrown
        ? (thrown.message || String(thrown))
        : (!result ? 'The role run returned no result' : null)
      if (!error && stopReason && stopReason !== 'completed') {
        error = diagnostic || `Worker stopped: ${stopReason}`
      }
      if (!error && !structured) error = 'Worker did not return the required structured output.'
      const canRetry = Boolean(error)
        && !parentSignal.aborted
        && !(timeoutSignal && timeoutSignal.aborted)
        && !attemptSignal.aborted
        && (!result || stopReason === 'completed' || thrown !== null)
      if (role === 'critic') {
        return {
          ...base,
          role,
          sessionId: childId,
          usage,
          findings: normalizeFindings(structured && structured.findings),
          residual_risks: normalizeRisks(structured && structured.residual_risks),
          summary: structured && typeof structured.summary === 'string' ? structured.summary.slice(0, 4000) : raw.slice(0, 4000),
          error,
          raw,
          retryable: canRetry,
        }
      }
      const verifierStatus = structured && (structured.verifier_status === 'PASS' || structured.verifier_status === 'FAIL')
        ? structured.verifier_status
        : null
      const evidence = structured && typeof structured.evidence_log === 'string' ? structured.evidence_log : raw
      if (!verifierStatus && !error) error = 'Verifier did not return verifier_status PASS or FAIL.'
      return {
        ...base,
        role,
        sessionId: childId,
        usage,
        verifier_status: verifierStatus || 'FAIL',
        evidence_log: (evidence || '').slice(0, 12000),
        error,
        raw,
        retryable: canRetry,
      }
    } catch (error) {
      const aborted = parentSignal.aborted || (timeoutSignal && timeoutSignal.aborted) || (attemptSignal && attemptSignal.aborted)
      const message = parentSignal.aborted
        ? 'cancelled'
        : (timeoutSignal && timeoutSignal.aborted)
          ? 'timed out'
          : (error?.message ?? String(error))
      return {
        ...base,
        role,
        sessionId: childId,
        error: message,
        retryable: !aborted,
      }
    } finally {
      if (activation) {
        entry.activations.delete(activation)
        try { await activation.dispose() } catch {}
      }
    }
  }

  async function runRole(args) {
    let usage = emptyUsage()
    let last = null
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (args.entry.controller.signal.aborted) break
      const result = await runRoleAttempt({ ...args, attempt })
      usage = addUsage(usage, result.usage)
      last = { ...result, usage }
      if (!result.retryable || args.entry.controller.signal.aborted) break
      log('warn', `agent-manager: deep-dive ${args.role} round ${args.round} attempt ${attempt + 1} failed: ${result.error}; retrying`)
    }
    if (!last) {
      return {
        role: args.role, findings: [], residual_risks: [], summary: '',
        verifier_status: 'FAIL', evidence_log: '', error: 'cancelled',
        sessionId: null, usage, raw: '',
      }
    }
    return last
  }

  function isCancelled(taskId) {
    if (disposed) return true
    const task = store.getTask(taskId)
    return !task || task.status === 'cancelled' || task.deepDive?.stage === 'cancelled'
  }

  function failTask(taskId, message, deepDiveOverride) {
    if (disposed) return
    const task = store.getTask(taskId)
    if (!task || task.status === 'cancelled' || task.deepDive?.stage === 'cancelled') return
    const dd = deepDiveOverride || task.deepDive || { max_rounds: 3, round: 0, stage: 'failed', rounds: [], report: null, error: null, usage: {} }
    const rounds = Array.isArray(dd.rounds) ? dd.rounds : []
    const report = buildReport({ rounds, converged: false, breakerReason: null, error: message })
    store.setDeepDive(taskId, { ...dd, stage: 'failed', report, error: message })
    store.updateTask(taskId, { status: 'failed', error: message })
    const current = store.getTask(taskId)
    if (current && Array.isArray(current.agents)) {
      current.agents.forEach((agent, index) => {
        if (!agent.isLead && ['pending', 'spawning', 'running'].includes(agent.state)) {
          store.updateTaskAgent(taskId, index, { state: 'failed', error: message })
        }
      })
    }
  }

  async function runEvaluation(taskId) {
    if (disposed) return
    const initialTask = store.getTask(taskId)
    if (!initialTask || initialTask.mode !== 'deep-dive' || !initialTask.deepDive) return
    if (['evaluating', 'criticizing', 'verifying', 'done', 'circuit-broken', 'failed', 'cancelled'].includes(initialTask.deepDive.stage)) return
    if (evaluations.has(taskId)) return
    const entry = { controller: new AbortController(), activations: new Set() }
    evaluations.set(taskId, entry)
    const startedAt = Date.now()
    const initialDive = initialTask.deepDive
    const round = (initialDive.round || 0) + 1
    const maxRounds = initialDive.max_rounds || 3
    try {
      store.setDeepDive(taskId, { ...initialDive, round, stage: 'criticizing', error: null })
      store.updateTaskAgent(taskId, 0, { state: 'completed', sessionId: initialTask.sessionId, error: null })
      const leadAgent = liveAgentOf(ctx, taskId)
      if (!leadAgent) throw new Error('The Solver agent is not live; cannot run the deep-dive round')
      const subagents = serviceOf(ctx, 'subagents')
      if (!subagents || typeof subagents.startActivation !== 'function') throw new Error('DSH subagent service is unavailable')
      const provider = resolveSubagentProvider(ctx)
      if (!provider) throw new Error('No spawn/fork subagent provider is registered')
      const rootEvents = await readSessionEvents(taskId)
      const rootSummary = summarizeEvents(rootEvents, { maxLogEntries: 10 })
      const hypothesis = parseSolverAnswer(rootSummary.lastAssistantText || '')
      const solverCumulative = sumUsageFromEvents(rootEvents)
      const previousUsage = initialDive.usage || {}
      const solverDelta = subtractUsage(solverCumulative, previousUsage.solver || emptyUsage())
      const changes = await collectChanges(store, initialTask)
      const criticAgent = agentByRole(initialTask, 'critic')
      const verifierAgent = agentByRole(initialTask, 'verifier')

      store.updateTaskAgent(taskId, agentIndexFor(initialTask, 'critic'), { state: 'running', error: null })
      const criticRun = await runRole({
        task: initialTask,
        role: 'critic',
        roleAgent: criticAgent,
        prompt: buildCriticPrompt({ task: initialTask, round, hypothesis, patchDiff: changes.text, role: criticAgent?.role }),
        schema: CRITIC_OUTPUT_SCHEMA,
        round,
        entry,
        provider,
        leadAgent,
        parentSignal: entry.controller.signal,
      })
      let latest = store.getTask(taskId)
      if (isCancelled(taskId) || !latest) return
      store.updateTaskAgent(taskId, agentIndexFor(latest, 'critic'), {
        sessionId: criticRun.sessionId || null,
        state: criticRun.error ? 'failed' : 'completed',
        error: criticRun.error || null,
      })
      store.setDeepDive(taskId, { ...latest.deepDive, round, stage: 'verifying', error: null })
      store.updateTaskAgent(taskId, agentIndexFor(latest, 'verifier'), { state: 'running', error: null })
      const verifierRun = await runRole({
        task: initialTask,
        role: 'verifier',
        roleAgent: verifierAgent,
        prompt: buildVerifierPrompt({
          task: initialTask, round, hypothesis, patchDiff: changes.text,
          criticFindings: criticRun.findings, criticSummary: criticRun.summary,
          role: verifierAgent?.role,
        }),
        schema: VERIFIER_OUTPUT_SCHEMA,
        round,
        entry,
        provider,
        leadAgent,
        parentSignal: entry.controller.signal,
      })
      latest = store.getTask(taskId)
      if (isCancelled(taskId) || !latest) return

      let hostVerify = null
      if (!verifierRun.error && verifierRun.verifier_status === 'PASS' && String(initialTask.verifyCommand ?? '').trim()) {
        hostVerify = await runHostVerify(initialTask, entry.controller.signal)
        if (isCancelled(taskId)) return
        if (hostVerify && hostVerify.ran && (hostVerify.exit_code !== 0 || hostVerify.timed_out)) {
          verifierRun.verifier_status = 'FAIL'
          verifierRun.evidence_log = [
            verifierRun.evidence_log,
            '',
            `Host verification command \`${String(initialTask.verifyCommand).trim()}\` ${hostVerify.timed_out ? 'timed out' : `exited with code ${hostVerify.exit_code}`}.`,
            hostVerify.output || '',
          ].filter(Boolean).join('\n').slice(0, 12000)
        }
      }
      latest = store.getTask(taskId)
      if (isCancelled(taskId) || !latest) return

      const prevUsage = latest.deepDive.usage || previousUsage
      const newUsage = {
        solver: addUsage(prevUsage.solver || emptyUsage(), solverDelta),
        critic: addUsage(prevUsage.critic || emptyUsage(), criticRun.usage || emptyUsage()),
        verifier: addUsage(prevUsage.verifier || emptyUsage(), verifierRun.usage || emptyUsage()),
        total: addUsage(
          addUsage(prevUsage.total || emptyUsage(), solverDelta),
          addUsage(criticRun.usage || emptyUsage(), verifierRun.usage || emptyUsage()),
        ),
      }
      const findings = criticRun.findings || []
      const high = findings.filter(item => item.severity === 'high')
      const criticOk = !criticRun.error
      const verifierOk = !verifierRun.error
      const verifierPass = verifierOk && verifierRun.verifier_status === 'PASS'
      const converged = criticOk && verifierOk && high.length === 0 && verifierPass
      const previousRounds = Array.isArray(latest.deepDive.rounds) ? latest.deepDive.rounds : []
      const record = {
        round,
        hypothesis,
        patch_diff: changes.text,
        critic_findings: findings,
        verifier_status: verifierRun.verifier_status === 'PASS' ? 'PASS' : 'FAIL',
        evidence_log: verifierRun.evidence_log || '',
        critic_summary: criticRun.summary || '',
        residual_risks: criticRun.residual_risks || [],
        changes_summary: changes.summary,
        host_verify: hostVerify
          ? { ran: true, exit_code: hostVerify.exit_code, timed_out: hostVerify.timed_out, output: hostVerify.output || '' }
          : null,
        round_usage: {
          solver: solverDelta,
          critic: criticRun.usage || emptyUsage(),
          verifier: verifierRun.usage || emptyUsage(),
        },
        verdict: converged ? 'passed' : 'continue',
        error: criticRun.error || verifierRun.error || null,
        started_at: startedAt,
        finished_at: Date.now(),
      }
      let breakerReason = null
      if (!converged) {
        const previous = previousRounds[previousRounds.length - 1]
        if (previous && previous.verifier_status === 'FAIL' && record.verifier_status === 'FAIL'
          && logsHighlySimilar(previous.evidence_log, record.evidence_log)) {
          breakerReason = 'repeated-verifier-failure'
        } else if (round >= maxRounds) {
          breakerReason = 'max-rounds'
        }
        if (breakerReason) record.verdict = 'circuit-broken'
      }
      const rounds = [...previousRounds, record]

      store.updateTaskAgent(taskId, agentIndexFor(latest, 'critic'), {
        sessionId: criticRun.sessionId || null,
        state: criticRun.error ? 'failed' : 'completed',
        error: criticRun.error || null,
      })
      store.updateTaskAgent(taskId, agentIndexFor(latest, 'verifier'), {
        sessionId: verifierRun.sessionId || null,
        state: verifierRun.error ? 'failed' : (verifierRun.verifier_status === 'PASS' ? 'completed' : 'failed'),
        error: verifierRun.error || null,
      })

      if (converged) {
        const report = buildReport({ rounds, converged: true, breakerReason: null, error: null })
        store.setDeepDive(taskId, {
          ...latest.deepDive, max_rounds: maxRounds, round, stage: 'done',
          rounds, report, error: null, usage: newUsage,
        })
        store.updateVerify(taskId, {
          state: 'passed', attempts: 0,
          lastExitCode: hostVerify && hostVerify.ran ? hostVerify.exit_code : 0,
          lastOutput: hostVerify && hostVerify.ran ? hostVerify.output : (verifierRun.evidence_log || ''),
          lastRunAt: hostVerify?.started_at ?? Date.now(),
          lastDurationMs: hostVerify?.duration_ms ?? null,
        })
        store.updateTask(taskId, { status: 'completed', error: null })
        return
      }

      if (breakerReason) {
        const errorMessage = breakerReason === 'max-rounds'
          ? `Deep-dive circuit breaker: reached the maximum of ${maxRounds} round(s) without convergence`
          : 'Deep-dive circuit breaker: Verifier failed twice with highly repetitive evidence'
        const report = buildReport({ rounds, converged: false, breakerReason, error: errorMessage })
        store.setDeepDive(taskId, {
          ...latest.deepDive, max_rounds: maxRounds, round, stage: 'circuit-broken',
          rounds, report, error: errorMessage, usage: newUsage,
        })
        store.updateVerify(taskId, {
          state: 'failed',
          lastExitCode: hostVerify && hostVerify.ran ? hostVerify.exit_code : null,
          lastOutput: hostVerify && hostVerify.ran ? hostVerify.output : (verifierRun.evidence_log || ''),
          lastRunAt: hostVerify?.started_at ?? Date.now(),
          lastDurationMs: hostVerify?.duration_ms ?? null,
        })
        store.updateTask(taskId, { status: 'failed', error: errorMessage })
        return
      }

      const feedback = buildFeedbackPrompt({
        task: initialTask, round, maxRounds,
        criticFindings: findings,
        residualRisks: criticRun.residual_risks,
        criticError: criticRun.error,
        verifierStatus: verifierRun.verifier_status,
        evidenceLog: verifierRun.evidence_log,
        verifierError: verifierRun.error,
        hostVerify,
      })
      store.setDeepDive(taskId, {
        ...latest.deepDive, max_rounds: maxRounds, round, stage: 'repairing',
        rounds, report: null, error: null, usage: newUsage,
      })
      store.updateTaskAgent(taskId, 0, { state: 'running', sessionId: initialTask.sessionId, error: null })
      const lead = liveAgentOf(ctx, taskId)
      if (!lead || typeof lead.followup !== 'function') {
        throw new Error('The Solver agent is not live; cannot deliver the round feedback')
      }
      lead.followup(makeDeepDiveMessage(feedback))
      store.updateTask(taskId, { status: 'running', error: null })
    } catch (error) {
      if (disposed || isCancelled(taskId)) {
        return
      }
      const message = `Deep-dive evaluation failed: ${error?.message ?? String(error)}`
      log('warn', `agent-manager: ${message}`)
      failTask(taskId, message)
    } finally {
      if (evaluations.get(taskId) === entry) evaluations.delete(taskId)
    }
  }

  function onSessionEvent(session, event) {
    if (disposed || !event || !session) return
    const task = store.getTask(session.id)
    if (!task || task.mode !== 'deep-dive') return
    if (event.type !== 'turn/end') return
    if (task.status === 'cancelled' || task.status === 'completed' || task.status === 'failed') return
    const dd = task.deepDive
    if (!dd) return
    if (evaluations.has(task.id)) return
    if (!['solving', 'repairing'].includes(dd.stage)) return
    const reason = event.data && typeof event.data.reason === 'object' ? event.data.reason : {}
    if (reason.kind === 'completed') {
      runEvaluation(task.id).catch(error => {
        if (disposed || isCancelled(task.id)) return
        log('warn', `agent-manager: deep-dive evaluation failed for ${task.id}: ${error?.message ?? String(error)}`)
        failTask(task.id, `Deep-dive evaluation failed: ${error?.message ?? String(error)}`, dd)
      })
      return
    }
    if (reason.kind === 'aborted') {
      const cause = reason.reason && typeof reason.reason === 'object' ? reason.reason.kind : undefined
      if (cause === 'user' || cause === 'parent' || cause === 'disposed') {
        store.setDeepDive(task.id, { ...dd, stage: 'cancelled', error: 'Cancelled' })
        store.updateTask(task.id, { status: 'cancelled', error: 'Cancelled' })
      } else {
        failTask(task.id, `Solver turn aborted: ${reason.reason?.reason ?? cause ?? 'unknown'}`, dd)
      }
      return
    }
    const detail = reason.kind === 'error'
      ? (reason.error?.message ?? 'model error')
      : String(reason.kind ?? 'unknown')
    failTask(task.id, `Solver turn ended: ${detail}`, dd)
  }

  /**
   * Run the task's objective verification command once and report the result
   * without injecting a repair message or mutating the deep-dive loop state.
   * Used by the visible "Verify now" UI for deep-dive tasks.
   */
  async function verifyNow(taskId) {
    const task = store.getTask(taskId)
    if (!task) {
      const error = new Error('Task not found')
      error.code = 'NOT_FOUND'
      throw error
    }
    const command = String(task.verifyCommand ?? '').trim()
    if (!command) {
      const error = new Error('No verification command is configured for this task')
      error.code = 'BAD_REQUEST'
      throw error
    }
    if (evaluations.has(taskId)) {
      const error = new Error('Wait for the deep-dive evaluation to finish first')
      error.code = 'CONFLICT'
      throw error
    }
    const startedAt = Date.now()
    store.updateVerify(taskId, { state: 'running', lastRunAt: startedAt })
    try {
      const result = await runHostVerify(task, new AbortController().signal)
      const durationMs = Date.now() - startedAt
      const passed = Boolean(result && result.ran && result.exit_code === 0 && !result.timed_out)
      store.updateVerify(taskId, {
        state: passed ? 'passed' : 'failed',
        lastExitCode: result && result.ran ? result.exit_code : null,
        lastOutput: result && result.output ? result.output : '',
        lastRunAt: startedAt,
        lastDurationMs: durationMs,
      })
      return {
        passed,
        exitCode: result?.exit_code ?? null,
        timedOut: result?.timed_out === true,
        output: result?.output || '',
        durationMs,
      }
    } catch (error) {
      store.updateVerify(taskId, {
        state: 'failed',
        lastOutput: String(error?.message ?? error),
        lastRunAt: startedAt,
        lastDurationMs: Date.now() - startedAt,
      })
      throw error
    }
  }

  async function cancel(task) {
    if (!task) return
    const entry = evaluations.get(task.id)
    if (entry) {
      try { entry.controller.abort(new Error('task cancelled')) } catch {}
      await Promise.allSettled([...entry.activations].map(async activation => {
        try { await activation.dispose() } catch {}
      }))
    }
    const latest = store.getTask(task.id)
    if (latest && latest.deepDive) {
      store.setDeepDive(task.id, { ...latest.deepDive, stage: 'cancelled', error: 'Cancelled by user' })
    }
    const current = store.getTask(task.id)
    if (current && Array.isArray(current.agents)) {
      current.agents.forEach((agent, index) => {
        if (!agent.isLead && ['pending', 'spawning', 'running'].includes(agent.state)) {
          store.updateTaskAgent(task.id, index, { state: 'cancelled' })
        }
      })
    }
  }

  function dispose() {
    disposed = true
    for (const entry of evaluations.values()) {
      try { entry.controller.abort(new Error('plugin disposed')) } catch {}
      for (const activation of entry.activations) {
        try {
          const result = activation.dispose?.()
          if (result && typeof result.catch === 'function') result.catch(() => {})
        } catch {}
      }
    }
    evaluations.clear()
  }

  return {
    onSessionEvent,
    verifyNow,
    cancel,
    dispose,
    isRunning: taskId => evaluations.has(taskId),
  }
}

export const DEEP_DIVE_TEST = {
  emptyUsage,
  addUsage,
  subtractUsage,
  sumUsageFromEvents,
  normalizeLog,
  logsHighlySimilar,
  chooseBestRound,
  buildReport,
  collectChanges,
  extractJsonObject,
  parseSolverAnswer,
}
