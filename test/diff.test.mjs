import test from 'node:test'
import assert from 'node:assert/strict'
import { lineDiff, splitLines } from '../lib/diff.js'

test('line diff counts an added and a deleted line', () => {
  const result = lineDiff('a\nb\nc\n', 'a\nB\nc\n')
  assert.equal(result.added, 1)
  assert.equal(result.deleted, 1)
  assert.equal(result.truncated, false)
  assert.ok(result.ops.some(op => op.type === 'del' && op.text === 'b'))
  assert.ok(result.ops.some(op => op.type === 'add' && op.text === 'B'))
  assert.ok(result.ops.some(op => op.type === 'equal' && op.text === 'a'))
})

test('identical text produces no changes', () => {
  const result = lineDiff('one\ntwo', 'one\ntwo')
  assert.equal(result.added, 0)
  assert.equal(result.deleted, 0)
  assert.equal(result.ops.every(op => op.type === 'equal'), true)
})

test('empty before and non-empty after is an addition', () => {
  const result = lineDiff('', 'x\ny')
  assert.equal(result.added, 2)
  assert.equal(result.deleted, 0)
})

test('truncation keeps full added/deleted counts', () => {
  const before = Array.from({ length: 20 }, (_, i) => `old-${i}`).join('\n')
  const after = Array.from({ length: 20 }, (_, i) => `new-${i}`).join('\n')
  const result = lineDiff(before, after, 3)
  assert.equal(result.added, 20)
  assert.equal(result.deleted, 20)
  assert.equal(result.ops.length, 3)
  assert.equal(result.truncated, true)
})

test('splitLines handles empty strings and trailing newlines', () => {
  assert.deepEqual(splitLines(''), [])
  assert.deepEqual(splitLines('a\nb\n'), ['a', 'b'])
  assert.deepEqual(splitLines('a\r\nb'), ['a', 'b'])
})
