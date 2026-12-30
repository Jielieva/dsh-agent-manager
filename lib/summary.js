/**
 * Derive the Agent Manager view of one Session from its durable events.
 * The same accumulator drives live sessions incrementally and cold session
 * reads, keeping the page's todo list, activity log, and pending approvals
 * consistent.
 */

const TEXT_PREVIEW = 2000
const ARG_PREVIEW = 300
const RESULT_PREVIEW = 400

/**
 * @param {unknown} content
 * @returns {string}
 */
function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/**
 * @param {unknown} text
 * @param {number} max
 * @returns {string}
 */
function preview(text, max) {
  const value = String(text ?? '')
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseArgsPreview(raw) {
  if (typeof raw !== 'string') return preview(JSON.stringify(raw ?? null), ARG_PREVIEW)
  try {
    return preview(JSON.stringify(JSON.parse(raw)), ARG_PREVIEW)
  } catch {
    return preview(raw, ARG_PREVIEW)
  }
}

/**
 * @param {{ maxLogEntries?: number }} [options]
 */
export function createSummaryAccumulator(options = {}) {
  const maxLog = Number.isInteger(options.maxLogEntries) && options.maxLogEntries > 0
    ? options.maxLogEntries
    : 60
  let todos = null
  let log = []
  let lastAssistantText = ''
  let lastActivityAt = 0
  let turnCount = 0
  let seq = -1
  let openTurn = false

  function push(entry) {
    log.push(entry)
    if (log.length > maxLog) log.splice(0, log.length - maxLog)
  }

  function findRunningTool(callId) {
    for (let i = log.length - 1; i >= 0; i--) {
      const entry = log[i]
      if (entry.kind === 'tool' && entry.callId === callId && entry.status === 'running') return entry
    }
    return null
  }

  function findPendingApproval(id) {
    for (let i = log.length - 1; i >= 0; i--) {
      const entry = log[i]
      if (entry.kind === 'approval' && entry.id === id && entry.status === 'pending') return entry
    }
    return null
  }

  function apply(event) {
    if (!event || typeof event !== 'object') return
    if (typeof event.seq === 'number') seq = event.seq
    if (typeof event.time === 'number') lastActivityAt = event.time
    const type = event.type
    if (type === 'turn/start') {
      openTurn = true
      turnCount += 1
      const turn = Number.isFinite(event.data?.turn) ? event.data.turn : turnCount
      push({
        kind: 'turn', seq: event.seq, time: event.time, state: 'start', turn,
        text: `Turn ${turn} started`,
      })
      return
    }
    if (type === 'turn/end') {
      openTurn = false
      const reason = event.data?.reason?.kind ?? 'completed'
      const turn = Number.isFinite(event.data?.turn) ? event.data.turn : turnCount
      push({
        kind: 'turn', seq: event.seq, time: event.time, state: 'end', reason, turn,
        text: `Turn ended: ${reason}`,
      })
      return
    }
    if (type === 'user/message') {
      const msg = event.data
      const source = msg && typeof msg.source === 'object' ? msg.source : {}
      const isVerify = source.kind === 'agent-manager' && source.form === 'verify'
      const text = textOfContent(msg?.content)
      push({
        kind: isVerify ? 'verify' : 'user', seq: event.seq, time: event.time,
        text: preview(text, isVerify ? 1200 : TEXT_PREVIEW),
        sourceKind: typeof source.kind === 'string' ? source.kind : 'user',
      })
      return
    }
    if (type === 'todo/write') {
      const raw = Array.isArray(event.data?.todos) ? event.data.todos : []
      todos = raw.map(item => ({
        content: String(item?.content ?? ''),
        status: item?.status === 'completed' ? 'completed'
          : item?.status === 'in_progress' ? 'in_progress' : 'pending',
      }))
      return
    }
    if (type === 'assistant/message') {
      const text = textOfContent(event.data?.message?.content)
      if (text.trim()) {
        lastAssistantText = preview(text, TEXT_PREVIEW)
        push({ kind: 'assistant', seq: event.seq, time: event.time, text: preview(text, TEXT_PREVIEW) })
      }
      return
    }
    if (type === 'tool/call') {
      push({
        kind: 'tool', seq: event.seq, time: event.time,
        callId: typeof event.data?.callId === 'string' ? event.data.callId : '',
        name: String(event.data?.name ?? 'tool'),
        args: parseArgsPreview(event.data?.arguments),
        status: 'running',
      })
      return
    }
    if (type === 'tool/result') {
      const callId = event.data?.message?.toolCallId ?? event.data?.callId
      const resultText = textOfContent(event.data?.message?.content)
      const isError = event.data?.message?.isError === true || event.data?.error != null
      const errorText = event.data?.error
        ? `${event.data.error.name ?? 'Error'}: ${event.data.error.reason ?? event.data.error.code ?? ''}`
        : ''
      const entry = findRunningTool(callId)
      if (entry) {
        entry.status = isError ? 'error' : 'done'
        entry.ok = !isError
        entry.result = preview(resultText || errorText, RESULT_PREVIEW)
        entry.resultSeq = event.seq
      } else {
        push({
          kind: 'tool', seq: event.seq, time: event.time, callId,
          name: 'tool', args: '',
          result: preview(resultText || errorText, RESULT_PREVIEW),
          status: isError ? 'error' : 'done', ok: !isError,
        })
      }
      return
    }
    if (type === 'approval/asked') {
      push({
        kind: 'approval', seq: event.seq, time: event.time,
        id: String(event.data?.id ?? ''),
        toolName: String(event.data?.toolName ?? 'tool'),
        reason: typeof event.data?.reason === 'string' ? preview(event.data.reason, 300) : '',
        status: 'pending',
      })
      return
    }
    if (type === 'approval/decided') {
      const id = String(event.data?.id ?? '')
      const outcome = typeof event.data?.outcome === 'string' ? event.data.outcome : 'unknown'
      const entry = findPendingApproval(id)
      if (entry) {
        entry.status = outcome === 'allowed-once' ? 'allowed' : outcome
        entry.outcome = outcome
      } else {
        push({
          kind: 'approval', seq: event.seq, time: event.time, id,
          toolName: 'tool', reason: '', status: outcome, outcome,
        })
      }
    }
  }

  function snapshot() {
    return {
      todos: todos ? todos.map(item => ({ content: item.content, status: item.status })) : null,
      log: log.map(entry => ({ ...entry })),
      pendingApprovals: log
        .filter(entry => entry.kind === 'approval' && entry.status === 'pending')
        .map(entry => ({
          id: entry.id, toolName: entry.toolName, reason: entry.reason, time: entry.time,
        })),
      lastAssistantText,
      lastActivityAt,
      turnCount,
      seq,
      openTurn,
    }
  }

  return { apply, snapshot }
}

/**
 * Summarize a plain event array (cold sessions or tests).
 * @param {readonly any[]} events
 * @param {{ maxLogEntries?: number }} [options]
 */
export function summarizeEvents(events, options = {}) {
  const accumulator = createSummaryAccumulator(options)
  if (Array.isArray(events)) {
    for (const event of events) accumulator.apply(event)
  }
  return accumulator.snapshot()
}

/** Per-Session incremental caches (weak so disposed Session objects are collected). */
const liveCaches = new WeakMap()

/**
 * Summarize one live Session, advancing only the newly committed events.
 * @param {{ seq?: number, snapshotEvents(fromSeq?: number, toSeqExclusive?: number): readonly any[] }} session
 * @param {{ maxLogEntries?: number }} [options]
 */
export function liveSessionSummary(session, options = {}) {
  let record = liveCaches.get(session)
  if (!record) {
    record = { offset: 0, accumulator: createSummaryAccumulator(options) }
    liveCaches.set(session, record)
  }
  const total = Number(session?.seq ?? 0)
  if (Number.isFinite(total) && total > record.offset) {
    let events = []
    try {
      events = session.snapshotEvents(record.offset, total)
    } catch {
      events = []
    }
    for (const event of events) record.accumulator.apply(event)
    record.offset = total
  }
  return record.accumulator.snapshot()
}
