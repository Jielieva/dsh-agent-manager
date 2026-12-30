/**
 * Agent Manager Host plugin entry.
 *
 * Registers five managed-task tools, the session verification loop, the
 * dangerous-operation approval/snapshot hook, and the UI RPC channel.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { createTaskStore } from './store.js'
import { createVerifyManager } from './verify.js'
import { installTools, installSwarmTools, installAgentManagerTool } from './tools.js'
import { installRpc, createRpcHandler } from './rpc.js'
import { createApiAdapter } from './api-adapter.js'
import { API_PROVIDER, apiProviderRoute, LEGACY_API_PROFILE_ID } from './api-constants.js'
import { createWorkerCoordinator } from './workers.js'
import { createDeepDiveCoordinator } from './deep-dive.js'
import { createSwarmCoordinator } from './swarm.js'
import { taskForAgent } from './agent-scope.js'
import {
  SHELL_TOOLS,
  WRITE_TOOLS,
  classifyShellCommand,
  classifyWriteOperation,
  collectWritePaths,
} from './guard.js'

export const name = 'agent-manager'
export const inject = ['tools']

const DEFAULTS = {
  maxTasks: 50,
  maxVerifyAttempts: 3,
  verifyTimeoutMs: 120000,
  autoVerify: true,
  guardDangerousCommands: true,
  guardOutsideWorkspaceWrites: true,
  snapshotMaxFileBytes: 262144,
  snapshotMaxTotalBytes: 4194304,
  maxLogEntries: 60,
  deepDiveMaxRounds: 3,
  deepDiveRoleTimeoutMs: 300000,
  deepDiveRoleRetries: 1,
  apiRequestTimeoutMs: 60000,
  apiMaxRetries: 3,
  apiRetryBaseDelayMs: 500,
  swarmMaxConcurrency: 3,
  swarmMaxWorkers: 12,
  swarmMaxPlanAttempts: 2,
  swarmWorkerTimeoutMs: 300000,
  swarmVerifierTimeoutMs: 300000,
  swarmWaitTimeoutMs: 120000,
}

function boundedInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

function normalizeConfig(raw) {
  const config = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    maxTasks: boundedInt(config.maxTasks, DEFAULTS.maxTasks, 5, 200),
    maxVerifyAttempts: boundedInt(config.maxVerifyAttempts, DEFAULTS.maxVerifyAttempts, 1, 10),
    verifyTimeoutMs: boundedInt(config.verifyTimeoutMs, DEFAULTS.verifyTimeoutMs, 5000, 600000),
    autoVerify: config.autoVerify !== false,
    guardDangerousCommands: config.guardDangerousCommands !== false,
    guardOutsideWorkspaceWrites: config.guardOutsideWorkspaceWrites !== false,
    snapshotMaxFileBytes: boundedInt(config.snapshotMaxFileBytes, DEFAULTS.snapshotMaxFileBytes, 1024, 2097152),
    snapshotMaxTotalBytes: boundedInt(config.snapshotMaxTotalBytes, DEFAULTS.snapshotMaxTotalBytes, 65536, 33554432),
    maxLogEntries: boundedInt(config.maxLogEntries, DEFAULTS.maxLogEntries, 10, 300),
    deepDiveMaxRounds: boundedInt(config.deepDiveMaxRounds, DEFAULTS.deepDiveMaxRounds, 1, 10),
    deepDiveRoleTimeoutMs: boundedInt(config.deepDiveRoleTimeoutMs, DEFAULTS.deepDiveRoleTimeoutMs, 5000, 3600000),
    deepDiveRoleRetries: boundedInt(config.deepDiveRoleRetries, DEFAULTS.deepDiveRoleRetries, 0, 3),
    apiRequestTimeoutMs: boundedInt(config.apiRequestTimeoutMs, DEFAULTS.apiRequestTimeoutMs, 5000, 600000),
    apiMaxRetries: boundedInt(config.apiMaxRetries, DEFAULTS.apiMaxRetries, 0, 5),
    apiRetryBaseDelayMs: boundedInt(config.apiRetryBaseDelayMs, DEFAULTS.apiRetryBaseDelayMs, 100, 10000),
    swarmMaxConcurrency: boundedInt(config.swarmMaxConcurrency, DEFAULTS.swarmMaxConcurrency, 1, 10),
    swarmMaxWorkers: boundedInt(config.swarmMaxWorkers, DEFAULTS.swarmMaxWorkers, 1, 30),
    swarmMaxPlanAttempts: boundedInt(config.swarmMaxPlanAttempts, DEFAULTS.swarmMaxPlanAttempts, 1, 10),
    swarmWorkerTimeoutMs: boundedInt(config.swarmWorkerTimeoutMs, DEFAULTS.swarmWorkerTimeoutMs, 5000, 3600000),
    swarmVerifierTimeoutMs: boundedInt(config.swarmVerifierTimeoutMs, DEFAULTS.swarmVerifierTimeoutMs, 5000, 3600000),
    swarmWaitTimeoutMs: boundedInt(config.swarmWaitTimeoutMs, DEFAULTS.swarmWaitTimeoutMs, 1000, 600000),
  }
}

function resolveDshHome(ctx) {
  try {
    const profile = typeof ctx.get === 'function' ? ctx.get('profileContext') : undefined
    if (profile !== null && typeof profile === 'object' && typeof profile.home === 'string' && profile.home.trim()) {
      return profile.home.trim()
    }
  } catch {}
  const env = process.env.DSH_HOME
  if (typeof env === 'string' && env.trim()) return env.trim()
  return path.join(homedir(), '.dsh')
}

function makeLogger(ctx) {
  return (level, message) => {
    try {
      const logger = ctx.logger
      if (logger && typeof logger === 'object' && typeof logger[level] === 'function') logger[level](message)
      else if (logger && typeof logger === 'object' && typeof logger.warn === 'function') logger.warn(message)
      else console.warn(message)
    } catch {}
  }
}

export async function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const log = makeLogger(ctx)
  const dir = path.join(resolveDshHome(ctx), 'plugins-data', 'dsh-agent-manager')
  const store = createTaskStore({
    dir,
    log,
    defaultMaxAttempts: config.maxVerifyAttempts,
    limits: {
      snapshotMaxFileBytes: config.snapshotMaxFileBytes,
      snapshotMaxTotalBytes: config.snapshotMaxTotalBytes,
    },
  })
  try {
    await store.load()
  } catch (error) {
    log('warn', `agent-manager: could not load task state: ${error?.message ?? String(error)}`)
  }

  const workers = createWorkerCoordinator({ ctx, store, log })
  const deepDive = createDeepDiveCoordinator({ ctx, store, config, log })
  const swarm = createSwarmCoordinator({
    ctx, store, config, log,
    verifyTask: task => deepDive.verifyNow(task.id),
  })
  const verifyManager = createVerifyManager({
    ctx, store, config, log,
    isTaskBusy: task => workers.isTaskBusy(task),
  })

  function maskApiKey(key) {
    if (typeof key !== 'string' || !key) return ''
    return key.length <= 4 ? '••••' : `••••${key.slice(-4)}`
  }

  function envApiKey() {
    return process.env.AGENT_MANAGER_API_KEY || process.env.DSH_AGENT_MANAGER_API_KEY || ''
  }

  function effectiveKeyForProfile(profile) {
    return profile.apiKey || envApiKey()
  }

  function findProfileForProvider(provider) {
    const profiles = store.listApiProfiles()
    if (provider === API_PROVIDER) {
      return profiles.find(profile => profile.id === LEGACY_API_PROFILE_ID) || profiles[0] || null
    }
    const prefix = `${API_PROVIDER}-`
    if (typeof provider === 'string' && provider.startsWith(prefix)) {
      const id = provider.slice(prefix.length)
      return profiles.find(profile => profile.id === id) || null
    }
    return null
  }

  function getApiConfigForProvider(provider) {
    const profile = findProfileForProvider(provider)
    if (!profile) return null
    return { ...profile, apiKey: effectiveKeyForProfile(profile) }
  }

  function listPublicApiProfiles() {
    return store.listApiProfiles().map(profile => {
      const key = effectiveKeyForProfile(profile)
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
        apiKeyHint: maskApiKey(key),
      }
    })
  }

  function apiProviderRoutes() {
    const routes = [API_PROVIDER]
    for (const profile of store.listApiProfiles()) {
      const route = apiProviderRoute(profile.id)
      if (!routes.includes(route)) routes.push(route)
    }
    return routes
  }

  const plugin = {
    ctx, store, config, log, workers, deepDive, swarm, verifyManager,
    listPublicApiProfiles,
    getApiConfigForProvider,
    getEnvApiKey: envApiKey,
    apiAdapterRegistered: false,
    syncApiAdapterRoutes: () => false,
  }

  let adapterHandle = null
  const llm = (() => {
    try { return typeof ctx.get === 'function' ? ctx.get('llm') : undefined } catch { return undefined }
  })()
  if (llm && typeof llm.registerAdapter === 'function') {
    try {
      const adapter = createApiAdapter({
        getConfig: getApiConfigForProvider,
        describe: provider => {
          const profile = findProfileForProvider(provider)
          return profile ? { name: `API · ${profile.name}` } : undefined
        },
        log,
        timeoutMs: config.apiRequestTimeoutMs,
        maxRetries: config.apiMaxRetries,
        baseDelayMs: config.apiRetryBaseDelayMs,
      })
      adapterHandle = llm.registerAdapter(apiProviderRoutes(), adapter)
      plugin.apiAdapterRegistered = true
      plugin.syncApiAdapterRoutes = function syncApiAdapterRoutes() {
        if (!adapterHandle) return false
        try {
          adapterHandle.replace(apiProviderRoutes())
          return true
        } catch (error) {
          log('warn', `agent-manager: could not update API model routes: ${error?.message ?? String(error)}`)
          return false
        }
      }
      ctx.effect(() => () => {
        try { if (typeof adapterHandle === 'function') adapterHandle() } catch {}
        adapterHandle = null
      })
      log('info', `agent-manager: registered API model routes (${apiProviderRoutes().join(', ')})`)
    } catch (error) {
      log('warn', `agent-manager: could not register API model provider: ${error?.message ?? String(error)}`)
    }
  } else {
    log('warn', 'agent-manager: llm service is unavailable; API model support is disabled')
  }

  const handleOperation = createRpcHandler(plugin)

  installTools(plugin)
  installSwarmTools(plugin)
  installAgentManagerTool(plugin, handleOperation)

  ctx.on('session/event', (session, event) => {
    try {
      deepDive.onSessionEvent(session, event)
    } catch (error) {
      log('warn', `agent-manager: deep-dive event handling failed: ${error?.message ?? String(error)}`)
    }
    try {
      swarm.onSessionEvent(session, event)
    } catch (error) {
      log('warn', `agent-manager: swarm event handling failed: ${error?.message ?? String(error)}`)
    }
    try {
      verifyManager.onSessionEvent(session, event)
    } catch (error) {
      log('warn', `agent-manager: session event handling failed: ${error?.message ?? String(error)}`)
    }
  })

  const captureLocks = new Map()

  async function captureBefore(task, exec, base = task.cwd) {
    const paths = collectWritePaths(exec.name, exec.arguments)
    if (paths.length === 0) return
    for (const raw of paths) {
      let abs
      try {
        abs = path.resolve(base, String(raw))
      } catch {
        continue
      }
      const key = `${task.id}\u0000${abs}`
      let promise = captureLocks.get(key)
      if (!promise) {
        promise = (async () => {
          const existing = store.getSnapshots(task.id)
          if (Object.prototype.hasOwnProperty.call(existing, abs)) return
          let before = null
          let existed = false
          try {
            const stat = await fs.stat(abs)
            if (!stat.isFile()) return
            if (stat.size > config.snapshotMaxFileBytes) {
              log('warn', `agent-manager: skipped snapshot of ${abs}: file is larger than the configured limit`)
              return
            }
            const text = await fs.readFile(abs, 'utf8')
            if (text.includes('\u0000')) {
              log('warn', `agent-manager: skipped snapshot of ${abs}: binary file`)
              return
            }
            before = text
            existed = true
          } catch (error) {
            if (!error || error.code !== 'ENOENT') {
              log('warn', `agent-manager: could not snapshot ${abs}: ${error?.message ?? String(error)}`)
              return
            }
            before = null
            existed = false
          }
          if (!store.setSnapshot(task.id, abs, { before, existed })) {
            log('warn', `agent-manager: snapshot for ${abs} was not stored (size limit)`)
          }
        })().catch(error => {
          log('warn', `agent-manager: snapshot capture failed: ${error?.message ?? String(error)}`)
        }).finally(() => {
          captureLocks.delete(key)
        })
        captureLocks.set(key, promise)
      }
      await promise
    }
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    const task = taskForAgent(plugin, exec && exec.agent)
    if (!task) return next()

    let snapshotBase = task.cwd
    let skipSnapshot = false
    if (task.mode === 'swarm' && plugin.swarm) {
      const toolName = String(exec && exec.name)
      if (!['swarm_board_read', 'swarm_board_post', 'swarm_board_wait'].includes(toolName)) {
        try {
          const pulled = await plugin.swarm.pullUnreadForAgent(exec.agent, task)
          if (pulled && Array.isArray(pulled.messages) && pulled.messages.length > 0) {
            return {
              kind: 'deny',
              reason: `Unread shared-board messages for ${pulled.worker} were auto-pulled and marked read before this tool call:\n${pulled.messages.map(message => JSON.stringify(message)).join('\n')}\nRead them and retry your tool call. Use swarm_board_read to pull messages explicitly.`,
            }
          }
        } catch (error) {
          log('warn', `agent-manager: swarm board auto-pull failed: ${error?.message ?? String(error)}`)
        }
      }
      try {
        const decision = plugin.swarm.guardWorkerTool(task, exec.agent, toolName, exec.arguments, exec.callId || exec.rootCallId)
        if (decision) return decision
      } catch (error) {
        log('warn', `agent-manager: swarm guard failed: ${error?.message ?? String(error)}`)
        return { kind: 'deny', reason: 'Swarm scope guard failed; the tool call was denied for safety.' }
      }
      try {
        const info = plugin.swarm.workerBaseForAgent(task, exec.agent)
        snapshotBase = info.base || task.cwd
        skipSnapshot = Boolean(info.worktree)
      } catch {}
    }

    const mutating = WRITE_TOOLS.has(exec && exec.name) || (task.mode === 'swarm' && exec && exec.name === 'delete_file')
    const shell = SHELL_TOOLS.has(exec && exec.name)
    if (!mutating && !shell) return next()

    if (mutating && !skipSnapshot) {
      try {
        await captureBefore(task, exec, snapshotBase)
      } catch (error) {
        log('warn', `agent-manager: pre-edit snapshot failed: ${error?.message ?? String(error)}`)
      }
    }

    const decision = await next()
    if (!decision || decision.kind !== 'allow') return decision

    try {
      if (shell && config.guardDangerousCommands) {
        const command = exec.arguments && typeof exec.arguments === 'object'
          ? exec.arguments.command
          : ''
        const reason = classifyShellCommand(command)
        if (reason) {
          return {
            kind: 'ask',
            reason,
            displayReason: {
              en: reason,
              zh: `危险命令需要确认：${reason}`,
            },
          }
        }
      }
      if (mutating && config.guardOutsideWorkspaceWrites) {
        const reason = classifyWriteOperation({ toolName: exec.name, args: exec.arguments, cwd: snapshotBase })
        if (reason) {
          return {
            kind: 'ask',
            reason,
            displayReason: {
              en: reason,
              zh: `危险的文件修改需要确认：${reason}`,
            },
          }
        }
      }
    } catch (error) {
      log('warn', `agent-manager: operation guard failed: ${error?.message ?? String(error)}`)
    }
    return decision
  })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      if (exec && plugin.swarm) plugin.swarm.releaseToolLocks(exec.callId || exec.rootCallId)
    } catch (error) {
      log('warn', `agent-manager: swarm lock release failed: ${error?.message ?? String(error)}`)
    }
    return decision
  })

  installRpc(plugin, handleOperation)

  ctx.effect(() => () => {
    try { swarm.dispose() } catch {}
    try { deepDive.dispose() } catch {}
    try { verifyManager.dispose() } catch {}
    try { workers.dispose() } catch {}
    try { captureLocks.clear() } catch {}
    try { store.dispose() } catch {}
  })

  log('info', `agent-manager: ready (${store.listTasks().length} saved task(s))`)
}

export const PLUGIN_TEST = { normalizeConfig, DEFAULTS }
