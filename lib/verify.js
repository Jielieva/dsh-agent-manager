/**
 * Verification loop for managed sessions.
 *
 * Auto mode triggers after a completed turn in the DSH Session log. A failing
 * verification command is injected back into the live Agent as a user message
 * with a non-`user` source, so a fresh user message resets the retry counter
 * while our injected repair rounds do not. After the configured number of
 * failed retries the task is marked exhausted and no further message is sent.
 */
import { randomUUID } from 'node:crypto'
import { spawn as spawnChild } from 'node:child_process'

const VERIFY_SOURCE = { kind: 'agent-manager', form: 'verify' }

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

/**
 * Build the user message injected after a failed verification.
 * @param {string} text
 */
export function makeVerifyMessage(text) {
  return deepFreeze(structuredClone({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: VERIFY_SOURCE,
  }))
}

/**
 * @param {{ command: string, exitCode: number | null, timedOut?: boolean, output: string, attempt: number, maxAttempts: number }} input
 * @returns {string}
 */
export function buildVerifyPrompt(input) {
  const { command, exitCode, timedOut, output, attempt, maxAttempts } = input
  const exitText = timedOut ? 'timed out' : `exit code ${exitCode === null ? 'unknown' : exitCode}`
  const body = String(output ?? '').trim() || '(no output)'
  return [
    `[auto-verify] Verification command \`${command}\` failed with ${exitText}.`,
    `Attempt ${attempt}/${maxAttempts}. Fix the failure and finish the task again.`,
    '',
    body,
  ].join('\n')
}

function tail(text, max) {
  const value = String(text ?? '')
  return value.length > max ? value.slice(-max) : value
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

/**
 * @param {{
 *   ctx: any,
 *   store: ReturnType<import('./store.js').createTaskStore>,
 *   config: { maxVerifyAttempts?: number, verifyTimeoutMs?: number, autoVerify?: boolean },
 *   log?: (level: string, message: string) => void,
 *   isTaskBusy?: (task: any) => boolean,
 * }} options
 */
export function createVerifyManager(options) {
  const { ctx, store, config, log = () => {} } = options
  const isTaskBusy = typeof options.isTaskBusy === 'function' ? options.isTaskBusy : () => false
  const running = new Map()
  const pendingChecks = new Set()
  let disposed = false
  const maxAttemptsDefault = Number.isInteger(config?.maxVerifyAttempts) && config.maxVerifyAttempts >= 1
    ? config.maxVerifyAttempts
    : 3
  const timeoutMs = Number.isFinite(config?.verifyTimeoutMs) && config.verifyTimeoutMs >= 1000
    ? config.verifyTimeoutMs
    : 120000

  function liveAgentOf(sessionId) {
    try {
      return serviceOf(ctx, 'agents')?.get?.(sessionId)
    } catch {
      return undefined
    }
  }

  function liveSessionOf(sessionId) {
    const agent = liveAgentOf(sessionId)
    if (agent && agent.session) return agent.session
    try {
      return serviceOf(ctx, 'sessions')?.get?.(sessionId)
    } catch {
      return undefined
    }
  }

  async function resolveAgent(sessionId) {
    const live = liveAgentOf(sessionId)
    if (live) return live
    const controller = serviceOf(ctx, 'sessionController')
    if (controller && typeof controller.resolveAgent === 'function') {
      try {
        const result = await controller.resolveAgent(sessionId)
        if (result && result.agent) return result.agent
      } catch (error) {
        log('warn', `agent-manager: could not resume the agent for ${sessionId}: ${error?.message ?? String(error)}`)
      }
    }
    return undefined
  }

  /**
   * @param {any} task
   */
  function verifyStateOf(task) {
    const raw = task && typeof task.verify === 'object' && task.verify ? task.verify : {}
    return {
      state: ['idle', 'running', 'passed', 'failed', 'exhausted'].includes(raw.state) ? raw.state : 'idle',
      attempts: Number.isInteger(raw.attempts) && raw.attempts >= 0 ? raw.attempts : 0,
      maxAttempts: Number.isInteger(raw.maxAttempts) && raw.maxAttempts >= 1
        ? raw.maxAttempts
        : (Number.isInteger(task?.maxAttempts) && task.maxAttempts >= 1 ? task.maxAttempts : maxAttemptsDefault),
      lastExitCode: Number.isFinite(raw.lastExitCode) ? raw.lastExitCode : null,
      lastOutput: typeof raw.lastOutput === 'string' ? raw.lastOutput : '',
      lastRunAt: Number.isFinite(raw.lastRunAt) ? raw.lastRunAt : null,
      lastDurationMs: Number.isFinite(raw.lastDurationMs) ? raw.lastDurationMs : null,
    }
  }

  async function executeViaShell(task, signal) {
    const shell = serviceOf(ctx, 'shell')
    if (!shell || typeof shell.resolve !== 'function' || typeof shell.execute !== 'function') return null
    let sandboxPolicy
    try {
      const session = liveSessionOf(task.sessionId)
      if (session) sandboxPolicy = serviceOf(ctx, 'sandboxPolicy')?.resolve?.({ session })
    } catch {}
    const spec = shell.resolve({
      command: task.verifyCommand,
      workdir: task.cwd,
      timeoutMs,
      onExpiry: 'kill',
      stdoutMaxBytes: 65536,
      signal,
      ...(sandboxPolicy ? { sandboxPolicy } : {}),
    })
    const execution = await shell.execute(spec)
    const result = await execution.result()
    return {
      exitCode: result.exitCode ?? null,
      signal: result.signal ?? null,
      timedOut: result.timedOut === true,
      aborted: result.aborted === true || signal.aborted,
      stdout: result.stdout?.text ?? '',
      stderr: result.stderr?.text ?? '',
    }
  }

  function executeWithChildProcess(task, signal) {
    return new Promise(resolve => {
      let stdout = ''
      let stderr = ''
      let settled = false
      let timer
      let child
      try {
        child = spawnChild(task.verifyCommand, {
          cwd: task.cwd,
          shell: true,
          windowsHide: true,
          env: process.env,
        })
      } catch (error) {
        resolve({
          exitCode: null, signal: null, timedOut: false, aborted: false,
          stdout: '', stderr: '', error,
        })
        return
      }
      const finish = outcome => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', onAbort)
        resolve({
          exitCode: outcome.exitCode ?? null,
          signal: outcome.signal ?? null,
          timedOut: outcome.timedOut === true,
          aborted: signal ? signal.aborted === true : false,
          stdout,
          stderr,
          ...(outcome.error ? { error: outcome.error } : {}),
        })
      }
      const onAbort = () => {
        try { child.kill() } catch {}
        finish({ exitCode: null, timedOut: false, error: signal?.reason })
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
        try { child.kill() } catch {}
        finish({ exitCode: null, timedOut: true })
      }, timeoutMs)
      if (timer && typeof timer.unref === 'function') timer.unref()
      if (signal) {
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }

  async function executeCommand(task, signal) {
    try {
      const viaShell = await executeViaShell(task, signal)
      if (viaShell) return viaShell
    } catch (error) {
      if (signal.aborted) {
        return { exitCode: null, signal: null, timedOut: false, aborted: true, stdout: '', stderr: '', error }
      }
      log('warn', `agent-manager: shell verification failed, falling back to child_process: ${error?.message ?? String(error)}`)
    }
    return executeWithChildProcess(task, signal)
  }

  /**
   * Run verification for one task and return its final verify state.
   * @param {string} taskId
   * @param {{ manual?: boolean }} [options]
   */
  async function run(taskId, options = {}) {
    const task = store.getTask(taskId)
    if (!task) return null
    if (disposed) return verifyStateOf(task)
    const command = String(task.verifyCommand ?? '').trim()
    if (!command) {
      if (options.manual) throw new Error('No verification command is configured for this task')
      return verifyStateOf(task)
    }
    if (running.has(taskId)) return verifyStateOf(store.getTask(taskId) ?? task)

    const controller = new AbortController()
    running.set(taskId, controller)
    const attemptsMax = Number.isInteger(task.maxAttempts) && task.maxAttempts >= 1
      ? task.maxAttempts
      : maxAttemptsDefault
    const startedAt = Date.now()
    const auto = task.autoVerify !== false && config?.autoVerify !== false
    store.updateVerify(taskId, {
      state: 'running',
      maxAttempts: attemptsMax,
      lastRunAt: startedAt,
    })
    if (options.manual) {
      const current = store.getTask(taskId)
      if (current && current.status !== 'cancelled') store.updateTask(taskId, { status: 'running' })
    }

    try {
      const execution = await executeCommand(task, controller.signal)
      const duration = Date.now() - startedAt
      const outputParts = []
      if (typeof execution.stdout === 'string' && execution.stdout.trim()) outputParts.push(`stdout:\n${execution.stdout.trim()}`)
      if (typeof execution.stderr === 'string' && execution.stderr.trim()) outputParts.push(`stderr:\n${execution.stderr.trim()}`)
      if (execution.timedOut) outputParts.push(`[timed out after ${timeoutMs}ms]`)
      if (execution.error && !outputParts.some(part => part.includes('error:'))) {
        outputParts.push(`error: ${execution.error?.message ?? String(execution.error)}`)
      }
      const output = tail(outputParts.join('\n'), 8000)
      const exitCode = Number.isFinite(execution.exitCode) ? execution.exitCode : null

      if (controller.signal.aborted) {
        store.updateVerify(taskId, {
          state: 'idle', lastExitCode: exitCode, lastOutput: output, lastDurationMs: duration,
        })
        return verifyStateOf(store.getTask(taskId) ?? task)
      }

      const passed = exitCode === 0 && execution.timedOut !== true
      if (passed) {
        store.updateVerify(taskId, {
          state: 'passed', attempts: 0, lastExitCode: 0, lastOutput: output,
          lastDurationMs: duration, maxAttempts: attemptsMax,
        })
        const current = store.getTask(taskId)
        if (current && current.status !== 'cancelled') {
          store.updateTask(taskId, { status: 'completed', error: null })
        }
        return verifyStateOf(store.getTask(taskId) ?? task)
      }

      const current = store.getTask(taskId) ?? task
      const previous = verifyStateOf(current)
      if (!auto) {
        store.updateVerify(taskId, {
          state: 'failed', attempts: previous.attempts, maxAttempts: attemptsMax,
          lastExitCode: exitCode, lastOutput: output, lastDurationMs: duration,
        })
        if (current.status !== 'cancelled') {
          store.updateTask(taskId, { status: 'failed', error: `Verification failed: ${command}` })
        }
        return verifyStateOf(store.getTask(taskId) ?? task)
      }
      if (previous.attempts >= attemptsMax) {
        store.updateVerify(taskId, {
          state: 'exhausted', attempts: previous.attempts, maxAttempts: attemptsMax,
          lastExitCode: exitCode, lastOutput: output, lastDurationMs: duration,
        })
        if (current.status !== 'cancelled') {
          store.updateTask(taskId, {
            status: 'failed',
            error: `Verification failed after ${attemptsMax} retries: ${command}`,
          })
        }
        return verifyStateOf(store.getTask(taskId) ?? task)
      }

      const attempt = previous.attempts + 1
      store.updateVerify(taskId, {
        state: 'failed', attempts: attempt, maxAttempts: attemptsMax,
        lastExitCode: exitCode, lastOutput: output, lastDurationMs: duration,
      })

      const agent = await resolveAgent(task.sessionId)
      if (agent && typeof agent.followup === 'function') {
        const message = makeVerifyMessage(buildVerifyPrompt({
          command, exitCode, timedOut: execution.timedOut === true, output,
          attempt, maxAttempts: attemptsMax,
        }))
        try {
          agent.followup(message)
          const latest = store.getTask(taskId)
          if (latest && latest.status !== 'cancelled') {
            store.updateTask(taskId, { status: 'running', error: null })
          }
        } catch (error) {
          log('warn', `agent-manager: could not inject verification failure into ${taskId}: ${error?.message ?? String(error)}`)
          store.updateTask(taskId, {
            status: 'failed',
            error: `Verification failed and the failure could not be delivered to the agent: ${error?.message ?? String(error)}`,
          })
        }
      } else {
        store.updateTask(taskId, {
          status: 'failed',
          error: 'Verification failed; no live agent is available to repair the failure',
        })
      }
      return verifyStateOf(store.getTask(taskId) ?? task)
    } catch (error) {
      log('warn', `agent-manager: verification failed for ${taskId}: ${error?.message ?? String(error)}`)
      store.updateVerify(taskId, {
        state: 'failed',
        lastOutput: tail(error?.message ?? String(error), 4000),
        lastDurationMs: Date.now() - startedAt,
      })
      return verifyStateOf(store.getTask(taskId) ?? task)
    } finally {
      if (running.get(taskId) === controller) running.delete(taskId)
    }
  }

  function start(taskId, options = {}) {
    const task = store.getTask(taskId)
    if (!task) return Promise.resolve(null)
    if (running.has(taskId)) return Promise.resolve(verifyStateOf(task))
    return run(taskId, options).catch(error => {
      log('warn', `agent-manager: verification failed for ${taskId}: ${error?.message ?? String(error)}`)
      return verifyStateOf(store.getTask(taskId) ?? task)
    })
  }

  function waitForMultiAgentCheck(taskId) {
    return new Promise(resolve => {
      const entry = { taskId, timer: null, resolve }
      entry.timer = setTimeout(() => {
        pendingChecks.delete(entry)
        resolve()
      }, 500)
      if (entry.timer && typeof entry.timer.unref === 'function') entry.timer.unref()
      pendingChecks.add(entry)
    })
  }

  function dropPendingChecks(taskId) {
    for (const entry of [...pendingChecks]) {
      if (taskId && entry.taskId !== taskId) continue
      clearTimeout(entry.timer)
      pendingChecks.delete(entry)
      entry.resolve()
    }
  }

  async function scheduleAutoVerify(task) {
    if (disposed) return
    try {
      if (isTaskBusy(task)) return
    } catch (error) {
      log('warn', `agent-manager: could not check worker activity: ${error?.message ?? String(error)}`)
    }
    const multiAgent = Array.isArray(task.agents) && task.agents.some(agent => agent && !agent.isLead)
    if (!multiAgent) {
      await start(task.id, { manual: false })
      return
    }
    // A multi-agent lead may have just ended its turn while a worker's
    // completion notice is queued or starts another turn. Recheck briefly so
    // verification runs only when the lead has settled with all workers done.
    await waitForMultiAgentCheck(task.id)
    if (disposed) return
    const latest = store.getTask(task.id)
    if (!latest || latest.status === 'cancelled') return
    try {
      if (isTaskBusy(latest)) return
    } catch {}
    const lead = liveAgentOf(latest.sessionId)
    if (lead && typeof lead.status === 'string' && lead.status === 'running') return
    await start(task.id, { manual: false })
  }

  function onSessionEvent(session, event) {
    if (disposed || !event || !session) return
    const task = store.getTask(session.id)
    if (!task || task.mode === 'deep-dive') return

    if (event.type === 'user/message') {
      const source = event.data && typeof event.data.source === 'object' ? event.data.source : {}
      if (source.kind === 'user') {
        const current = store.getTask(task.id) ?? task
        const verify = verifyStateOf(current)
        if (verify.attempts > 0 || verify.state === 'failed' || verify.state === 'exhausted') {
          store.updateVerify(task.id, {
            attempts: 0,
            state: 'idle',
            lastExitCode: null,
            lastOutput: '',
            lastDurationMs: null,
          })
        }
        if (current.status !== 'running' && current.status !== 'cancelled') {
          store.updateTask(task.id, { status: 'running', error: null })
        }
      }
      return
    }

    if (event.type !== 'turn/end') return
    const current = store.getTask(task.id)
    if (!current || current.status === 'cancelled') return

    const reason = event.data && typeof event.data.reason === 'object' ? event.data.reason : {}
    const kind = reason.kind

    if (kind === 'completed') {
      const command = String(current.verifyCommand ?? '').trim()
      const auto = current.autoVerify !== false && config?.autoVerify !== false
      if (command && auto) {
        scheduleAutoVerify(current).catch(error => {
          log('warn', `agent-manager: auto verification failed for ${current.id}: ${error?.message ?? String(error)}`)
        })
      } else {
        store.updateTask(current.id, { status: 'completed', error: null })
      }
      return
    }

    if (kind === 'aborted') {
      const cause = reason.reason && typeof reason.reason === 'object' ? reason.reason.kind : undefined
      if (cause === 'user' || cause === 'parent' || cause === 'disposed') {
        store.updateTask(current.id, { status: 'cancelled', error: 'Cancelled' })
      } else {
        store.updateTask(current.id, {
          status: 'failed',
          error: `Turn aborted: ${reason.reason?.reason ?? cause ?? 'unknown'}`,
        })
      }
      return
    }

    const detail = kind === 'error'
      ? (reason.error?.message ?? 'model error')
      : String(kind ?? 'unknown')
    store.updateTask(current.id, { status: 'failed', error: `Turn ended: ${detail}` })
  }

  function cancel(taskId) {
    const task = store.getTask(taskId)
    if (!task) return false
    dropPendingChecks(taskId)
    const controller = running.get(taskId)
    if (controller) {
      try { controller.abort(new Error('cancelled by user')) } catch {}
      running.delete(taskId)
    }
    try {
      const sessionController = serviceOf(ctx, 'sessionController')
      if (sessionController && typeof sessionController.cancel === 'function') {
        sessionController.cancel({ sessionId: task.sessionId })
      } else {
        const agent = liveAgentOf(task.sessionId)
        if (agent && typeof agent.cancel === 'function') agent.cancel({ kind: 'user' })
      }
    } catch (error) {
      log('warn', `agent-manager: could not cancel session ${task.sessionId}: ${error?.message ?? String(error)}`)
    }
    store.updateTask(taskId, { status: 'cancelled', error: 'Cancelled by user' })
    const verify = verifyStateOf(store.getTask(taskId) ?? task)
    if (verify.state === 'running') {
      store.updateVerify(taskId, { state: 'idle', lastOutput: '' })
    }
    return true
  }

  function dispose() {
    disposed = true
    dropPendingChecks()
    for (const controller of running.values()) {
      try { controller.abort(new Error('plugin disposed')) } catch {}
    }
    running.clear()
  }

  return {
    run,
    start,
    onSessionEvent,
    cancel,
    dispose,
    verifyStateOf,
    isRunning: taskId => running.has(taskId),
  }
}
