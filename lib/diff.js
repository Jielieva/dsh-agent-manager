/**
 * Small line-based diff helper used by the changes review panel.
 */

/**
 * @param {unknown} text
 * @returns {string[]}
 */
export function splitLines(text) {
  const value = String(text ?? '')
  if (value === '') return []
  const lines = value.split(/\r?\n/)
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/**
 * Produce a line diff with bounded stored operations. Added/deleted counts
 * always describe the full diff, even when `ops` is truncated.
 * @param {unknown} before
 * @param {unknown} after
 * @param {number} maxOps
 * @returns {{ ops: Array<{type: 'equal'|'add'|'del', text: string}>, added: number, deleted: number, truncated: boolean }}
 */
export function lineDiff(before, after, maxOps = 600) {
  const a = splitLines(before)
  const b = splitLines(after)
  const ops = []
  let added = 0
  let deleted = 0
  let truncated = false
  const limit = Number.isFinite(maxOps) && maxOps >= 0 ? Math.floor(maxOps) : 600

  const push = (type, text) => {
    if (type === 'add') added++
    else if (type === 'del') deleted++
    if (ops.length < limit) ops.push({ type, text })
    else if (type !== 'equal') truncated = true
  }

  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length - 1
  let endB = b.length - 1
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--
    endB--
  }

  for (let i = 0; i < start; i++) push('equal', a[i])

  const midA = a.slice(start, endA + 1)
  const midB = b.slice(start, endB + 1)

  if (midA.length === 0) {
    for (const text of midB) push('add', text)
  } else if (midB.length === 0) {
    for (const text of midA) push('del', text)
  } else if (midA.length * midB.length > 250000) {
    for (const text of midA) push('del', text)
    for (const text of midB) push('add', text)
  } else {
    const rows = midA.length
    const cols = midB.length
    const dp = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1))
    for (let i = rows - 1; i >= 0; i--) {
      for (let j = cols - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < rows && j < cols) {
      if (midA[i] === midB[j]) {
        push('equal', midA[i])
        i++
        j++
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        push('del', midA[i])
        i++
      } else {
        push('add', midB[j])
        j++
      }
    }
    while (i < rows) {
      push('del', midA[i])
      i++
    }
    while (j < cols) {
      push('add', midB[j])
      j++
    }
  }

  for (let i = endA + 1; i < a.length; i++) {
    // Equal trailing context stays out of stored ops once the budget is spent.
    if (ops.length < limit) ops.push({ type: 'equal', text: a[i] })
  }

  return { ops, added, deleted, truncated }
}
