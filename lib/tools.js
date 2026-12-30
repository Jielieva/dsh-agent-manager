/**
 * Standard tools exposed only to managed task sessions.
 *
 * read_file / write_file / apply_diff / run_command / search_codebase are
 * intentionally thin wrappers over Node primitives. Safety checks (dangerous
 * commands, outside-workspace writes, protected files), snapshots, and
 * approval flow happen in the Host's tools/pre-execute hook.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { taskForAgent } from './agent-scope.js'

const IGNORED_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', '.venv', 'venv',
  '__pycache__', '.turbo', '.cache', 'coverage',
])
const MAX_SEARCH_FILE_BYTES = 512 * 1024
const MAX_SEARCH_FILES = 5000

function serviceOf(ctx, name) {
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

function cwdOfExec(ctx, exec) {
  try {
    const session = exec?.agent?.session
    if (session) {
      const viaService = serviceOf(ctx, 'workingDirectory')?.get?.(session)
      if (typeof viaService === 'string' && viaService) return viaService
      if (typeof session.header?.cwd === 'string' && session.header.cwd) return session.header.cwd
    }
  } catch {}
  return process.cwd()
}

function requireString(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be a non-empty string`)
  return value
}

function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

function runShell(command, cwd, signal, timeoutMs) {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer
    let child
    try {
      child = spawn(command, { cwd, shell: true, windowsHide: true, env: process.env })
    } catch (error) {
      resolve({ exitCode: null, stdout: '', stderr: '', timedOut: false, error: error?.message ?? String(error) })
      return
    }
    const finish = outcome => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve({
        exitCode: outcome.exitCode ?? null,
        stdout: stdout.slice(-120000),
        stderr: stderr.slice(-120000),
        timedOut: outcome.timedOut === true,
        ...(outcome.error ? { error: outcome.error?.message ?? String(outcome.error) } : {}),
      })
    }
    const onAbort = () => {
      try { child.kill() } catch {}
      finish({ exitCode: null, error: 'aborted' })
    }
    child.stdout?.on('data', chunk => {
      stdout += String(chunk)
      if (stdout.length > 400000) stdout = stdout.slice(-200000)
    })
    child.stderr?.on('data', chunk => {
      stderr += String(chunk)
      if (stderr.length > 400000) stderr = stderr.slice(-200000)
    })
    child.on('error', error => finish({ exitCode: null, error }))
    child.on('close', code => finish({ exitCode: code }))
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

async function readFileForTool(target) {
  const stat = await fs.stat(target)
  if (!stat.isFile()) throw new Error(`not a file: ${target}`)
  const maxBytes = 512 * 1024
  const length = Math.min(stat.size, maxBytes)
  const handle = await fs.open(target, 'r')
  try {
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, 0)
    const content = buffer.toString('utf8')
    if (content.includes('\u0000')) throw new Error(`binary file cannot be read as text: ${target}`)
    return { content, truncated: stat.size > maxBytes, bytes: stat.size }
  } finally {
    await handle.close()
  }
}

async function searchCodebase(cwd, query, subdir, maxResults) {
  const root = subdir ? path.resolve(cwd, subdir) : cwd
  const matches = []
  let scanned = 0
  let truncated = false
  const stack = [root]
  while (stack.length > 0 && !truncated) {
    const dir = stack.pop()
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) stack.push(full)
        continue
      }
      if (!entry.isFile()) continue
      scanned++
      if (scanned > MAX_SEARCH_FILES) { truncated = true; break }
      let stat
      try { stat = await fs.stat(full) } catch { continue }
      if (stat.size > MAX_SEARCH_FILE_BYTES) continue
      let text
      try { text = await fs.readFile(full, 'utf8') } catch { continue }
      if (text.includes('\u0000')) continue
      const lines = text.split(/\r?\n/)
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index]
        if (!line.includes(query)) continue
        matches.push({
          path: path.relative(cwd, full).replace(/\\/g, '/'),
          line: index + 1,
          text: line.trim().slice(0, 240),
        })
        if (matches.length >= maxResults) { truncated = true; break }
      }
      if (truncated) break
    }
  }
  return { matches, scannedFiles: scanned, truncated }
}

/**
 * @param {{ ctx: any, store: any, config: any, log?: Function }} plugin
 */
export function installTools(plugin) {
  const { ctx, store, log = () => {} } = plugin

  const definitions = [
    {
      name: 'read_file',
      description: 'Read a UTF-8 text file. Paths are resolved relative to the task working directory. Large files are truncated.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path, relative to the task working directory or absolute.' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      async execute(args, exec) {
        const cwd = cwdOfExec(ctx, exec)
        const target = path.resolve(cwd, requireString(args.path, 'path'))
        const result = await readFileForTool(target)
        return { path: target, content: result.content, truncated: result.truncated, bytes: result.bytes }
      },
    },
    {
      name: 'write_file',
      description: 'Create or fully replace a UTF-8 text file. Parent directories are created recursively. Existing files are snapshotted first for Undo.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path, relative to the task working directory or absolute.' },
          content: { type: 'string', description: 'Complete file contents.' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      async execute(args, exec) {
        const cwd = cwdOfExec(ctx, exec)
        const target = path.resolve(cwd, requireString(args.path, 'path'))
        const content = typeof args.content === 'string' ? args.content : ''
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(target, content, 'utf8')
        return { ok: true, path: target, bytes: Buffer.byteLength(content, 'utf8') }
      },
    },
    {
      name: 'apply_diff',
      description: 'Replace an exact literal snippet in a UTF-8 text file. By default the snippet must occur exactly once; set replace_all to replace every occurrence. The file is snapshotted first for Undo.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path, relative to the task working directory or absolute.' },
          old_string: { type: 'string', description: 'Exact text to replace.' },
          new_string: { type: 'string', description: 'Replacement text.' },
          replace_all: { type: 'boolean', description: 'Replace every occurrence. Defaults to false.' },
        },
        required: ['path', 'old_string', 'new_string'],
        additionalProperties: false,
      },
      async execute(args, exec) {
        const cwd = cwdOfExec(ctx, exec)
        const target = path.resolve(cwd, requireString(args.path, 'path'))
        const oldString = requireString(args.old_string, 'old_string')
        const newString = typeof args.new_string === 'string' ? args.new_string : ''
        const replaceAll = args.replace_all === true
        const original = await fs.readFile(target, 'utf8')
        const occurrences = original.split(oldString).length - 1
        if (occurrences === 0) throw new Error('old_string was not found in the file')
        if (occurrences > 1 && !replaceAll) {
          throw new Error(`old_string occurs ${occurrences} times; provide more context or set replace_all to true`)
        }
        const next = replaceAll
          ? original.split(oldString).join(newString)
          : original.replace(oldString, () => newString)
        await fs.writeFile(target, next, 'utf8')
        return { ok: true, path: target, replaced: replaceAll ? occurrences : 1 }
      },
    },
    {
      name: 'delete_file',
      description: 'Delete a file inside the task working directory. The file is snapshotted first for Undo; missing files are reported as deleted=false.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the task working directory or absolute.' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      async execute(args, exec) {
        const cwd = cwdOfExec(ctx, exec)
        const target = path.resolve(cwd, requireString(args.path, 'path'))
        try {
          const stat = await fs.stat(target)
          if (!stat.isFile()) throw new Error('delete_file only deletes regular files')
          await fs.unlink(target)
          return { ok: true, path: target, deleted: true }
        } catch (error) {
          if (error && error.code === 'ENOENT') return { ok: true, path: target, deleted: false }
          throw error
        }
      },
    },
    {
      name: 'run_command',
      description: 'Run a shell command in the task working directory and return stdout, stderr, exitCode, and timedOut. Long output is truncated from the front.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Command line to run.' },
          timeout_ms: { type: 'number', description: 'Timeout in milliseconds (default 120000, max 600000).' },
        },
        required: ['command'],
        additionalProperties: false,
      },
      async execute(args, exec) {
        const cwd = cwdOfExec(ctx, exec)
        const command = requireString(args.command, 'command')
        const timeoutMs = Number.isFinite(args.timeout_ms)
          ? Math.min(600000, Math.max(1000, Math.floor(args.timeout_ms)))
          : 120000
        const result = await runShell(command, cwd, exec?.signal, timeoutMs)
        return { cwd, ...result }
      },
    },
    {
      name: 'search_codebase',
      description: 'Search for a literal string in text files under the task working directory. Skips common dependency and build directories.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Literal text to search for (case-sensitive).' },
          path: { type: 'string', description: 'Optional subdirectory relative to the task working directory.' },
          max_results: { type: 'number', description: 'Maximum matches to return (default 50, max 200).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      async execute(args, exec) {
        const cwd = cwdOfExec(ctx, exec)
        const query = requireString(args.query, 'query')
        const maxResults = Number.isFinite(args.max_results)
          ? Math.min(200, Math.max(1, Math.floor(args.max_results)))
          : 50
        const subdir = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : ''
        const result = await searchCodebase(cwd, query, subdir, maxResults)
        return { query, ...result }
      },
    },
  ]

  for (const definition of definitions) {
    const dispose = ctx.tools.register({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        try {
          return await definition.execute(args !== null && typeof args === 'object' ? args : {}, exec)
        } catch (error) {
          log('warn', `agent-manager: tool ${definition.name} failed: ${error?.message ?? String(error)}`)
          throw error
        }
      },
    }, {
      when: context => {
        try {
          return Boolean(taskForAgent(plugin, context?.agent))
        } catch {
          return false
        }
      },
    })
    void dispose
  }
}

/**
 * Register the swarm shared-board tools. They are visible only to agents that
 * belong to a swarm task (Coordinator, named Workers, and the global Verifier).
 * @param {{ ctx: any, log?: Function, swarm?: any }} plugin
 */
export function installSwarmTools(plugin) {
  const { ctx, log = () => {} } = plugin
  const definitions = [
    {
      name: 'swarm_board_post',
      description: 'Publish a message to the swarm shared message board. Required when you change a public interface/type signature/export (topic=interface_change, include affected_symbols and ref_files, usually requires_ack=true), when you hit a cross-module blocker (topic=blocker), or when a dependency you own becomes ready (topic=dependency_ready). Message schema: {"id":"msg_uuid","ts":unix,"from":"<you>","to":"@all|@worker|@verifier","topic":"interface_change|dependency_ready|blocker|question|done|failed","summary":"...","affected_symbols":[...],"ref_files":[...],"requires_ack":true|false}. The Host fills id/ts/from.',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', description: 'Target: @all (default), @<worker-name>, @verifier, or @coordinator.' },
          topic: { type: 'string', enum: ['interface_change', 'dependency_ready', 'blocker', 'question', 'done', 'failed'], description: 'Message topic.' },
          summary: { type: 'string', description: 'One-sentence summary of the change or blocker.' },
          affected_symbols: { type: 'array', items: { type: 'string' }, description: 'Affected exported symbols / interfaces (required for interface_change).' },
          ref_files: { type: 'array', items: { type: 'string' }, description: 'Related workspace-relative files.' },
          requires_ack: { type: 'boolean', description: 'Whether recipients must acknowledge by reading the message.' },
        },
        required: ['topic', 'summary'],
        additionalProperties: false,
      },
      async execute(args, exec) {
        return plugin.swarm.postBoardMessage(exec?.agent, args)
      },
    },
    {
      name: 'swarm_board_read',
      description: 'Pull unread shared-board messages addressed to you or @all (Workers use a last_read_id cursor). Reading marks addressed requires_ack messages as acknowledged. The Host also auto-pulls unread messages before your next non-board tool call.',
      parameters: {
        type: 'object',
        properties: {
          since: { type: 'string', description: 'Optional message id; return messages after it instead of using your cursor.' },
        },
        additionalProperties: false,
      },
      async execute(args, exec) {
        return plugin.swarm.readBoard(exec?.agent, args?.since)
      },
    },
    {
      name: 'swarm_board_wait',
      description: 'Block while waiting for a dependency worker to publish topic=dependency_ready. Marks your worker as WAITING_DEP, polls the board until ready, timeout (default 120s), or the target worker terminates; returns {status: ready|timeout|blocked|cancelled, messages?, reason?}. On timeout/blocked the Host records a blocker on your track.',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Worker name (with or without @) to wait for; omit to accept any worker dependency_ready.' },
          timeout_ms: { type: 'number', description: 'Wait timeout in milliseconds (default 120000, capped at 600000).' },
        },
        additionalProperties: false,
      },
      async execute(args, exec) {
        return plugin.swarm.waitForDependency(exec?.agent, args, exec?.signal)
      },
    },
  ]
  for (const definition of definitions) {
    ctx.tools.register({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        try {
          return await definition.execute(args !== null && typeof args === 'object' ? args : {}, exec)
        } catch (error) {
          log('warn', `agent-manager: tool ${definition.name} failed: ${error?.message ?? String(error)}`)
          throw error
        }
      },
    }, {
      when: context => {
        try {
          const task = taskForAgent(plugin, context?.agent)
          return Boolean(task && task.mode === 'swarm')
        } catch {
          return false
        }
      },
    })
  }
}

/**
 * Register the model-facing `agent_manager` tool. It calls the same Host
 * operation handler as the UI (RPC), so UI and agent actions share one path.
 * @param {{ ctx: any }} plugin
 * @param {(method: string, payload: unknown) => Promise<{ ok: boolean, value?: any, error?: any }>} handle
 */
export function installAgentManagerTool(plugin, handle) {
  const { ctx } = plugin
  ctx.tools.register({
    name: 'agent_manager',
    description: 'Manage Agent Manager tasks. Each created task runs as an isolated DSH session (the lead agent) with its own goal, working directory, verification command, and managed file/shell tools. A task may configure additional worker agents or run in a special mode. mode="deep-dive" runs an adversarial Solver → Critic → Verifier loop with structured findings/evidence, retries, and a circuit breaker. mode="swarm" runs the Swarm (Beehive) mode: the Coordinator root session scans the workspace and returns a zero-overlap file-scope plan, named Workers run in parallel (max_concurrency, default 3) with hard scope/lock guards and a persisted shared message board (swarm_board_post/read/wait), then one global Verifier checks the integrated result and the Host runs the verification command. Swarm tasks support use_worktree (optional Git worktree isolation, merged back in plan order with CONFLICT detection) and retry_failed. Actions: list; list_apis; create (goal, cwd, verify_command?, auto_verify?, mode?, repro?, max_rounds?, max_concurrency?, use_worktree?, agents?, use_api?); cancel (task_id); verify (task_id); set_verify (task_id, verify_command, auto_verify); retry_failed (task_id); accept_changes (task_id); undo_changes (task_id); remove (task_id).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'list_apis', 'create', 'cancel', 'verify', 'set_verify', 'retry_failed', 'accept_changes', 'undo_changes', 'remove'],
          description: 'Operation to perform.',
        },
        task_id: { type: 'string', description: 'Task identifier (the DSH session id). Required except for list/list_apis/create.' },
        goal: { type: 'string', description: 'For create: task goal text (deep-dive: problem statement; swarm: total goal to decompose).' },
        cwd: { type: 'string', description: 'For create: existing absolute working directory.' },
        verify_command: { type: 'string', description: 'For create/set_verify: optional shell command. In deep-dive and swarm modes it is the Host objective verification gate run after Verifier PASS.' },
        auto_verify: { type: 'boolean', description: 'For create/set_verify: run verification automatically after completed turns (standard mode only; deep-dive/swarm orchestrate their own verification).' },
        mode: { type: 'string', enum: ['standard', 'deep-dive', 'swarm'], description: 'For create: standard team task (default), deep-dive Solver/Critic/Verifier loop, or swarm Coordinator/parallel Workers/global Verifier.' },
        repro: { type: 'string', description: 'For create in deep-dive mode: optional reproduction clues (failing command, logs, expected vs actual, steps).' },
        max_rounds: { type: 'number', description: 'For create in deep-dive mode: maximum Solver/Critic/Verifier rounds (1-10, default 3).' },
        max_concurrency: { type: 'number', description: 'For create in swarm mode: maximum parallel Workers (1-10, default 3).' },
        use_worktree: { type: 'boolean', description: 'For create in swarm mode: create a Git worktree per Worker and merge back in plan order (requires a Git repository; default false).' },
        agents: {
          type: 'array',
          description: 'For create: optional ordered agent roster. Standard mode: the first entry is the lead root session; each additional entry starts a DSH worker subagent. Deep-dive mode: up to three entries in order [Solver, Critic, Verifier]. Swarm mode: up to three entries in order [Coordinator, default Worker model, Verifier]; named Workers inherit the default Worker model. Omitted entries use the default role prompts and model choice.',
          items: {
            type: 'object',
            properties: {
              role: { type: 'string', description: 'Role and instructions for this agent.' },
              api_profile_id: { type: 'string', description: 'Optional API profile id from list_apis; omit or use an empty string for the DSH default model.' },
            },
            additionalProperties: false,
          },
        },
        use_api: { type: 'boolean', description: 'For create without agents: run the lead agent on the first configured API profile instead of the DSH default model. In deep-dive/swarm modes without agents it assigns the first configured API profile to all three role slots.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      const action = String(args.action || '')
      const taskId = typeof args.task_id === 'string' ? args.task_id.trim() : ''
      let method
      let payload
      switch (action) {
        case 'list':
        case 'list_apis':
          method = 'snapshot'
          payload = {}
          break
        case 'create':
          method = 'createTask'
          payload = {
            goal: args.goal,
            cwd: args.cwd,
            verifyCommand: args.verify_command,
            autoVerify: args.auto_verify,
            mode: args.mode === 'deep-dive' ? 'deep-dive' : (args.mode === 'swarm' ? 'swarm' : 'standard'),
            useApi: args.use_api === true,
            ...(typeof args.repro === 'string' ? { repro: args.repro } : {}),
            ...(args.max_rounds !== undefined ? { maxRounds: args.max_rounds } : {}),
            ...(args.max_concurrency !== undefined ? { maxConcurrency: args.max_concurrency } : {}),
            ...(args.use_worktree !== undefined ? { useWorktree: args.use_worktree === true } : {}),
            ...(Array.isArray(args.agents) ? { agents: args.agents } : {}),
          }
          break
        case 'cancel':
          method = 'cancelTask'
          payload = { taskId }
          break
        case 'verify':
          method = 'runVerify'
          payload = { taskId }
          break
        case 'retry_failed':
          method = 'retrySwarmFailed'
          payload = { taskId }
          break
        case 'set_verify':
          method = 'setVerify'
          payload = {
            taskId,
            ...(args.verify_command === undefined ? {} : { verifyCommand: args.verify_command }),
            ...(args.auto_verify === undefined ? {} : { autoVerify: args.auto_verify }),
          }
          break
        case 'accept_changes':
          method = 'acceptChanges'
          payload = { taskId }
          break
        case 'undo_changes':
          method = 'undoChanges'
          payload = { taskId }
          break
        case 'remove':
          method = 'removeTask'
          payload = { taskId }
          break
        default:
          throw new Error(`unknown action: ${action}`)
      }
      const result = await handle(method, payload)
      if (!result || result.ok !== true) {
        throw new Error(result?.error?.message ? String(result.error.message) : 'Agent Manager request failed')
      }
      if (action === 'list_apis') {
        return { apis: result.value && Array.isArray(result.value.apis) ? result.value.apis : [] }
      }
      if (action === 'list' && result.value && Array.isArray(result.value.tasks)) {
        return {
          tasks: result.value.tasks.map(task => ({
            taskId: task.taskId,
            title: task.title,
            status: task.status,
            displayStatus: task.displayStatus,
            cwd: task.cwd,
            verifyCommand: task.verifyCommand,
            autoVerify: task.autoVerify,
            verify: task.verify,
            todoCounts: task.todoCounts,
            pendingApprovals: task.pendingApprovals,
            changes: task.changes,
            lastActivityAt: task.lastActivityAt,
            error: task.error,
            useApi: task.useApi,
            llmProvider: task.llmProvider,
            llmModel: task.llmModel,
            agentCount: task.agentCount,
            agents: task.agents,
            mode: task.mode,
            deepDive: task.deepDive,
            swarm: task.swarm,
          })),
        }
      }
      return result.value
    },
  })
}

export const TOOL_TEST = { textOfContent, runShell, searchCodebase }
