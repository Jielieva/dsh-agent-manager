/**
 * Worker-agent coordinator for multi-agent Agent Manager tasks.
 *
 * The task's root DSH session is the lead. Each additional configured agent is
 * started as a fresh local DSH subagent under the lead (provider `spawn`,
 * falling back to `fork`), with its own role prompt and optional per-agent DSH
 * or API model. Worker completion notices are delivered to the lead by DSH's
 * subagent runtime; this module only tracks startup and lifecycle so the UI,
 * verification loop, snapshots, and cancellation stay consistent.
 */
import { randomUUID } from 'node:crypto'

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

function makeAgentManagerMessage(text, form) {
  return deepFreeze(structuredClone({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'agent-manager', form },
  }))
}

export function buildWorkerPrompt(goal, role, teamTaskId) {
  const roleText = typeof role === 'string' ? role.trim() : ''
  const parts = [
    'You are a specialist worker agent in a multi-agent team. Work independently in the shared working directory and focus on your assigned role.',
    `Task goal:\n${goal}`,
    roleText
      ? `Your assigned role / instructions:\n${roleText}`
      : 'Your assigned role: complete the part of the task you judge most useful and report what you did.',
  ]
  if (typeof teamTaskId === 'string' && teamTaskId.trim()) {
    parts.push(`Team collaboration: your assignment is team task ${teamTaskId.trim()} on the shared team task board. Claim it when you start and mark it completed when you finish.`)
  }
  parts.push('When finished, end your turn with a concise summary of your work and findings. The team lead receives your final answer automatically. Do not start additional subagents.')
  return parts.join('\n\n')
}

function workerLabel(agent) {
  const role = typeof agent.role === 'string' ? agent.role.trim() : ''
  const firstLine = role.split(/\r?\n/).map(line => line.trim()).find(Boolean) || ''
  const text = firstLine || agent.name || 'worker'
  return text.length > 64 ? `${text.slice(0, 63)}…` : text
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
 * @param {{ ctx: any, store: any, log?: Function }} plugin
 */
export function createWorkerCoordinator(plugin) {
  const { ctx, store, log = () => {} } = plugin
  /** @type {Map<string, Set<any>>} */
  const active = new Map()
  let disposed = false

  function liveAgentOf(sessionId) {
    try {
      return serviceOf(ctx, 'agents')?.get?.(sessionId)
    } catch {
      return undefined
    }
  }

  function resolveSubagentProvider() {
    const subagents = serviceOf(ctx, 'subagents')
    if (!subagents || typeof subagents.getProvider !== 'function') return null
    for (const name of ['spawn', 'fork']) {
      try {
        if (subagents.getProvider(name)) return name
      } catch {}
    }
    return null
  }

  async function notifyLead(task, text) {
    try {
      let lead = liveAgentOf(task.sessionId)
      if (!lead) {
        const controller = serviceOf(ctx, 'sessionController')
        if (controller && typeof controller.resolveAgent === 'function') {
          const resolved = await controller.resolveAgent(task.sessionId)
          if (resolved && resolved.agent) lead = resolved.agent
        }
      }
      if (lead && typeof lead.followup === 'function') {
        lead.followup(makeAgentManagerMessage(text, 'worker-error'))
      }
    } catch (error) {
      log('warn', `agent-manager: could not notify lead about a worker failure: ${error?.message ?? String(error)}`)
    }
  }

  /**
   * Enable DSH's shared team task board for a multi-agent task and register
   * one team task per configured worker. Best-effort: when the Team service is
   * unavailable the task still runs with role prompts only.
   * @param {any} task task snapshot
   * @param {any} leadAgent live root Agent
   */
  async function prepareTeam(task, leadAgent) {
    if (disposed || !leadAgent) return
    const workers = Array.isArray(task.agents)
      ? task.agents.map((agent, index) => ({ agent, index })).filter(item => item.agent && !item.agent.isLead)
      : []
    if (workers.length === 0) return
    const teams = serviceOf(ctx, 'agentTeams')
    if (!teams || typeof teams.setEnabled !== 'function') return
    try {
      await teams.setEnabled(leadAgent, true)
    } catch (error) {
      log('warn', `agent-manager: could not enable team mode for ${task.id}: ${error?.message ?? String(error)}`)
      return
    }
    if (typeof teams.createTask !== 'function') return
    for (const { agent, index } of workers) {
      if (disposed || !store.hasTask(task.id)) break
      try {
        const role = typeof agent.role === 'string' ? agent.role.trim() : ''
        const firstLine = role.split(/\r?\n/).map(line => line.trim()).find(Boolean) || 'Worker agent'
        const subject = `${agent.name}: ${firstLine}`.slice(0, 120)
        const description = [
          `Task goal:\n${task.goal}`,
          role
            ? `Assigned role for ${agent.name}:\n${role}`
            : `Assigned role for ${agent.name}: complete the part of the task you judge most useful and report results.`,
        ].join('\n\n')
        const view = await teams.createTask(leadAgent, { subject, description })
        if (view && view.id !== undefined && view.id !== null) {
          store.updateTaskAgent(task.id, index, { teamTaskId: String(view.id) })
        }
      } catch (error) {
        log('warn', `agent-manager: could not create a team task for ${agent.name}: ${error?.message ?? String(error)}`)
      }
    }
  }

  /**
   * Start all configured worker agents for one task.
   * @param {any} task task snapshot with at least one lead agent
   * @param {any} leadAgent live root Agent
   */
  async function spawnWorkers(task, leadAgent) {
    if (disposed || !leadAgent) return
    const workers = Array.isArray(task.agents)
      ? task.agents.map((agent, index) => ({ agent, index })).filter(item => item.agent && !item.agent.isLead)
      : []
    if (workers.length === 0) return

    const subagents = serviceOf(ctx, 'subagents')
    const provider = resolveSubagentProvider()
    if (!subagents || typeof subagents.startActivation !== 'function' || !provider) {
      const message = !subagents || typeof subagents.startActivation !== 'function'
        ? 'DSH subagent service is unavailable'
        : 'No spawn/fork subagent provider is registered'
      for (const { index } of workers) {
        store.updateTaskAgent(task.id, index, { state: 'failed', error: `${message}; worker not started` })
      }
      await notifyLead(task, `[agent-manager] Worker agents could not start: ${message}. Continue the task alone and mention this if relevant.`)
      return
    }

    const llm = serviceOf(ctx, 'llm')
    for (const { agent, index } of workers) {
      if (disposed) break
      if (!store.hasTask(task.id)) break
      const record = {
        taskId: task.id,
        agentIndex: index,
        name: agent.name,
        controller: new AbortController(),
        activation: null,
      }
      let records = active.get(task.id)
      if (!records) {
        records = new Set()
        active.set(task.id, records)
      }
      records.add(record)
      store.updateTaskAgent(task.id, index, { state: 'spawning', error: null })
      try {
        if (agent.provider && agent.model && llm && typeof llm.resolveCallConfig === 'function') {
          await llm.resolveCallConfig({ provider: agent.provider, model: agent.model })
        }
        if (record.controller.signal.aborted) throw new Error('cancelled before start')
        const activation = await subagents.startActivation({
          provider,
          label: workerLabel(agent),
          name: agent.name,
          parent: leadAgent,
          prompt: [{ type: 'text', text: buildWorkerPrompt(task.goal, agent.role, agent.teamTaskId) }],
          signal: record.controller.signal,
          delivery: 'parent',
          ...(agent.provider && agent.model ? { agentOptions: { provider: agent.provider, model: agent.model } } : {}),
        })
        record.activation = activation
        const childId = String(activation.childId)
        if (!disposed && store.hasTask(task.id)) {
          store.updateTaskAgent(task.id, index, { sessionId: childId, state: 'running', error: null })
        }
        Promise.resolve(activation.result).then(result => {
          try {
            const stop = result && typeof result.stopReason === 'string' ? result.stopReason : 'completed'
            const state = stop === 'completed'
              ? 'completed'
              : (stop === 'aborted' ? 'cancelled' : 'failed')
            if (!disposed && store.hasTask(task.id)) {
              store.updateTaskAgent(task.id, index, {
                state,
                ...(state === 'failed'
                  ? { error: result?.diagnostic || `Worker stopped: ${stop}` }
                  : { error: null }),
              })
            }
          } catch (error) {
            log('warn', `agent-manager: could not record worker result: ${error?.message ?? String(error)}`)
          }
        }, error => {
          if (!disposed && store.hasTask(task.id)) {
            store.updateTaskAgent(task.id, index, {
              state: 'failed',
              error: `Worker run failed: ${error?.message ?? String(error)}`,
            })
          }
        }).finally(() => {
          const current = active.get(task.id)
          if (current) {
            current.delete(record)
            if (current.size === 0) active.delete(task.id)
          }
        })
      } catch (error) {
        const current = active.get(task.id)
        if (current) {
          current.delete(record)
          if (current.size === 0) active.delete(task.id)
        }
        if (!disposed && store.hasTask(task.id)) {
          store.updateTaskAgent(task.id, index, {
            state: 'failed',
            error: `Worker could not start: ${error?.message ?? String(error)}`,
          })
        }
        if (!disposed && !record.controller.signal.aborted) {
          await notifyLead(task, `[agent-manager] Worker "${agent.name}" could not start: ${error?.message ?? String(error)}. Continue the task without it.`)
        }
      }
    }
  }

  /**
   * Whether a task still has workers starting/running. Used to defer
   * auto-verification while the lead's subagents are active.
   * @param {any} task
   * @returns {boolean}
   */
  function isTaskBusy(task) {
    if (!task) return false
    const records = active.get(task.id)
    if (records && records.size > 0) return true
    if (!Array.isArray(task.agents)) return false
    for (const agent of task.agents) {
      if (!agent || agent.isLead || !agent.sessionId) continue
      const child = liveAgentOf(agent.sessionId)
      if (!child) continue
      if (typeof child.status === 'string') {
        if (child.status === 'running') return true
      } else {
        try {
          const boundary = serviceOf(ctx, 'agents')?.turnBoundaryOf?.(child.session)
          if (boundary && boundary.openTurnStartSeq !== null) return true
        } catch {}
      }
    }
    return false
  }

  /**
   * Abort and dispose every active worker of a task, and mark unfinished
   * worker entries cancelled.
   * @param {any} task
   */
  async function cancelTask(task) {
    if (!task) return
    const records = active.get(task.id)
    if (records) {
      active.delete(task.id)
      await Promise.allSettled([...records].map(async record => {
        try { record.controller.abort(new Error('task cancelled')) } catch {}
        if (record.activation && typeof record.activation.dispose === 'function') {
          try { await record.activation.dispose() } catch (error) {
            log('warn', `agent-manager: worker dispose failed: ${error?.message ?? String(error)}`)
          }
        }
      }))
    }
    const current = store.getTask(task.id)
    if (!current || !Array.isArray(current.agents)) return
    current.agents.forEach((agent, index) => {
      if (!agent.isLead && ['pending', 'spawning', 'running'].includes(agent.state)) {
        store.updateTaskAgent(task.id, index, { state: 'cancelled' })
      }
    })
  }

  function dispose() {
    disposed = true
    const allRecords = [...active.values()].flatMap(set => [...set])
    active.clear()
    for (const record of allRecords) {
      try { record.controller.abort(new Error('plugin disposed')) } catch {}
      if (record.activation && typeof record.activation.dispose === 'function') {
        Promise.resolve(record.activation.dispose()).catch(() => {})
      }
    }
  }

  return {
    prepareTeam,
    spawnWorkers,
    isTaskBusy,
    cancelTask,
    dispose,
  }
}

export const WORKER_TEST = { buildWorkerPrompt, workerLabel }
