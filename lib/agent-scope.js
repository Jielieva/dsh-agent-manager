/**
 * Resolve the Agent Manager task that owns a DSH agent.
 *
 * A task root session maps directly by task id. Worker subagents also map by
 * their recorded child session id, and — during the small window before a
 * freshly spawned child id is written back to the task record — by asking the
 * subagent runtime for the tree root.
 *
 * @param {{ ctx: any, store: any }} plugin
 * @param {any} agent live DSH Agent (or an object with an `id` string)
 * @returns {any | undefined}
 */
export function taskForAgent(plugin, agent) {
  if (!plugin || !agent || typeof agent.id !== 'string' || !agent.id) return undefined
  const { ctx, store } = plugin
  if (!store) return undefined
  try {
    if (typeof store.getTask === 'function') {
      const direct = store.getTask(agent.id)
      if (direct) return direct
    }
  } catch {}
  try {
    if (typeof store.findTaskByAgentSession === 'function') {
      const mapped = store.findTaskByAgentSession(agent.id)
      if (mapped) return mapped
    }
  } catch {}
  try {
    const subagents = typeof ctx?.get === 'function' ? ctx.get('subagents') : ctx?.subagents
    if (subagents && typeof subagents.rootOf === 'function') {
      const root = subagents.rootOf(agent)
      if (root && typeof root.id === 'string' && root.id !== agent.id && typeof store.getTask === 'function') {
        const task = store.getTask(root.id)
        if (task) return task
      }
    }
  } catch {}
  return undefined
}
