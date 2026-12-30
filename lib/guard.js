/**
 * Dangerous-operation classification for the Agent Manager.
 *
 * Pure functions only: the Host plugin uses these to decide whether a tool
 * call inside a managed task should ask for approval, and the same checks are
 * exercised by the unit tests.
 */
import path from 'node:path'

export const SHELL_TOOLS = new Set(['pwsh', 'bash', 'run_command'])
export const WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'write_file', 'apply_diff', 'delete_file'])

const DANGEROUS_SHELL_PATTERNS = [
  { re: /\brm\s+(?:-[^\s]+\s+)*--recursive\b/i, label: 'recursive delete (rm --recursive)' },
  { re: /\brm\s+(?:-[^\s]+\s+)*-[a-z]*r[a-z]*\b/i, label: 'recursive delete (rm -r)' },
  { re: /\b(?:del|erase)\b[^\n;|&]*\/s\b/i, label: 'recursive Windows delete (del /s)' },
  { re: /\b(?:rd|rmdir)\b[^\n;|&]*\/s\b/i, label: 'recursive Windows delete (rd /s)' },
  { re: /\b(?:Remove-Item|ri)\b[^\n;|&]*-Recurse\b/i, label: 'recursive PowerShell delete (Remove-Item -Recurse)' },
  { re: /\b(?:Remove-Item|ri)\b[^\n;|&]*-Force\b/i, label: 'forced PowerShell delete (Remove-Item -Force)' },
  { re: /\bgit\s+push(?=\s|$|[;&|])/i, label: 'git push' },
  { re: /\bgit\s+reset\s+--hard\b/i, label: 'git reset --hard' },
  { re: /\bgit\s+clean\b[^\n;|&]*-[a-z]*f/i, label: 'git clean -f' },
  { re: /\b(?:format|diskpart|mkfs(?:\.\w+)?|fdisk)\b/i, label: 'disk format/partition command' },
  { re: /\bdd\s+if=/i, label: 'raw disk write (dd if=)' },
  { re: /\b(?:shutdown|reboot|halt|poweroff|Restart-Computer|Stop-Computer)\b/i, label: 'power operation' },
  { re: /\breg\s+delete\b/i, label: 'registry delete' },
  {
    re: /\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]*\|\s*(?:sh|bash|zsh|pwsh|powershell|iex|Invoke-Expression)\b/i,
    label: 'remote script execution',
  },
]

/**
 * Return a human-readable reason when a shell command looks destructive.
 * @param {unknown} command
 * @returns {string | null}
 */
export function classifyShellCommand(command) {
  const text = typeof command === 'string' ? command.trim() : ''
  if (!text) return null
  for (const pattern of DANGEROUS_SHELL_PATTERNS) {
    if (pattern.re.test(text)) return `Dangerous command requires approval: ${pattern.label}`
  }
  return null
}

/**
 * Extract the paths a patch touches (`*** Add File`, `*** Update File`,
 * `*** Delete File`, `*** Move to`).
 * @param {unknown} patchText
 * @returns {string[]}
 */
export function parsePatchPaths(patchText) {
  const text = typeof patchText === 'string' ? patchText : ''
  const out = []
  for (const line of text.split(/\r?\n/)) {
    const match = /^\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/.exec(line)
    if (match && match[1]) out.push(match[1])
  }
  return out
}

/**
 * List raw target paths for a mutating file tool call.
 * @param {unknown} toolName
 * @param {unknown} args
 * @returns {string[]}
 */
export function collectWritePaths(toolName, args) {
  if (!args || typeof args !== 'object') return []
  const input = /** @type {Record<string, unknown>} */ (args)
  if (toolName === 'write' || toolName === 'edit') {
    return typeof input.file_path === 'string' && input.file_path.trim() ? [input.file_path] : []
  }
  if (toolName === 'write_file' || toolName === 'apply_diff' || toolName === 'delete_file') {
    return typeof input.path === 'string' && input.path.trim() ? [input.path] : []
  }
  if (toolName === 'apply_patch') {
    const text = typeof input.input === 'string' ? input.input : typeof input.patch === 'string' ? input.patch : ''
    return parsePatchPaths(text)
  }
  return []
}

/**
 * Whether `target` resolves inside `root` (case-insensitive on Windows).
 * @param {string} root
 * @param {string} target
 * @returns {boolean}
 */
export function isInsideDirectory(root, target) {
  const rootAbs = path.resolve(root)
  const targetAbs = path.resolve(target)
  const normalize = value => (process.platform === 'win32' ? value.toLowerCase() : value)
  const relative = path.relative(normalize(rootAbs), normalize(targetAbs))
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

const PROTECTED_BASENAME = [
  /^\.env($|\.)/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^id_rsa(\.pub)?$/i,
  /^id_ed25519(\.pub)?$/i,
  /\.(pem|key|p12|pfx)$/i,
  /^credentials?(\..*)?$/i,
  /^secrets?(\..*)?$/i,
]

const PROTECTED_SEGMENTS = new Set(['.git', '.ssh', '.aws', '.azure', '.kube', '.gnupg', '.terraform'])

/**
 * Whether a file is security-sensitive or lives in a sensitive directory.
 * @param {string} absPath
 * @returns {boolean}
 */
export function isProtectedTarget(absPath) {
  const normalized = absPath.replace(/\\/g, '/')
  const lower = normalized.toLowerCase()
  const segments = lower.split('/')
  if (segments.some(segment => PROTECTED_SEGMENTS.has(segment))) return true
  if (lower.includes('/.github/workflows/')) return true
  const base = segments[segments.length - 1] || ''
  return PROTECTED_BASENAME.some(re => re.test(base))
}

/**
 * Classify a write/patch call inside a task: writes outside the task working
 * directory and edits of protected files require approval.
 * @param {{ toolName?: string, args?: unknown, cwd: string }} input
 * @returns {string | null}
 */
export function classifyWriteOperation(input) {
  const { toolName, args, cwd } = input || {}
  if (!cwd) return null
  const paths = collectWritePaths(toolName, args)
  const reasons = []
  for (const raw of paths) {
    let abs
    try {
      abs = path.resolve(cwd, raw)
    } catch {
      continue
    }
    if (!isInsideDirectory(cwd, abs)) {
      reasons.push(`write outside the task working directory requires approval: ${abs}`)
    } else if (isProtectedTarget(abs)) {
      reasons.push(`modify protected file requires approval: ${abs}`)
    }
  }
  return reasons.length ? reasons.join('; ') : null
}

export const GUARD_EXPORTS_FOR_TEST = {
  DANGEROUS_SHELL_PATTERNS,
  PROTECTED_SEGMENTS,
  PROTECTED_BASENAME,
}
