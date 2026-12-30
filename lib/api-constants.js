/** Provider route used by the Agent Manager API adapters. */
export const API_PROVIDER = 'agent-manager-api'
export const LEGACY_API_PROFILE_ID = 'legacy'

/**
 * Map one stored API profile id to its DSH LLM provider route.
 * The legacy profile keeps the original single-API route so old tasks
 * continue to resolve after upgrading to multiple API profiles.
 * @param {string} profileId
 * @returns {string}
 */
export function apiProviderRoute(profileId) {
  const id = typeof profileId === 'string' ? profileId.trim() : ''
  if (!id || id === LEGACY_API_PROFILE_ID) return API_PROVIDER
  return `${API_PROVIDER}-${id}`
}
