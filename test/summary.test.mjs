import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeEvents, liveSessionSummary } from '../lib/summary.js'

const events = [
  { type: 'turn/start', seq: 0, time: 1000, data: { turn: 1 } },
  {
    type: 'user/message', seq: 1, time: 1001,
    data: { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'fix the bug' }] },
  },
  {
    type: 'todo/write', seq: 2, time: 1002,
    data: { todos: [
      { content: 'inspect files', status: 'completed' },
      { content: 'fix code', status: 'in_progress' },
    ] },
  },
  {
    type: 'tool/call', seq: 3, time: 1003,
    data: { callId: 'c1', name: 'run_command', arguments: '{"command":"npm test"}' },
  },
  {
    type: 'tool/result', seq: 4, time: 1004,
    data: {
      message: {
        toolCallId: 'c1', isError: true,
        content: [{ type: 'text', text: 'stderr: boom' }],
      },
    },
  },
  {
    type: 'assistant/message', seq: 5, time: 1005,
    data: { message: { content: [{ type: 'text', text: 'Updated the file.' }] } },
  },
  { type: 'approval/asked', seq: 6, time: 1006, data: { id: 'a1', toolName: 'pwsh', reason: 'dangerous command' } },
  { type: 'approval/decided', seq: 7, time: 1007, data: { id: 'a1', outcome: 'rejected' } },
  {
    type: 'user/message', seq: 8, time: 1008,
    data: {
      id: 'v1', role: 'user',
      source: { kind: 'agent-manager', form: 'verify' },
      content: [{ type: 'text', text: '[auto-verify] failed with boom' }],
    },
  },
  { type: 'turn/end', seq: 9, time: 1009, data: { turn: 1, reason: { kind: 'completed' } } },
]

test('summary folds todos, tool status, approvals, and verify messages', () => {
  const summary = summarizeEvents(events)
  assert.equal(summary.todos.length, 2)
  assert.equal(summary.todos[1].status, 'in_progress')
  assert.equal(summary.pendingApprovals.length, 0)
  assert.equal(summary.openTurn, false)
  assert.equal(summary.turnCount, 1)
  assert.equal(summary.lastAssistantText, 'Updated the file.')
  assert.equal(summary.seq, 9)

  const tool = summary.log.find(entry => entry.kind === 'tool' && entry.callId === 'c1')
  assert.equal(tool.status, 'error')
  assert.equal(tool.ok, false)
  assert.match(tool.result, /boom/)

  const approval = summary.log.find(entry => entry.kind === 'approval' && entry.id === 'a1')
  assert.equal(approval.status, 'rejected')

  const verify = summary.log.find(entry => entry.kind === 'verify')
  assert.match(verify.text, /\[auto-verify\]/)

  const user = summary.log.find(entry => entry.kind === 'user')
  assert.equal(user.text, 'fix the bug')
})

test('a pending approval stays visible until decided', () => {
  const summary = summarizeEvents([
    { type: 'approval/asked', seq: 0, time: 1, data: { id: 'a1', toolName: 'pwsh', reason: 'rm -rf' } },
  ])
  assert.equal(summary.pendingApprovals.length, 1)
  assert.equal(summary.pendingApprovals[0].toolName, 'pwsh')
  assert.equal(summary.pendingApprovals[0].reason, 'rm -rf')
})

test('live session summary advances incrementally', () => {
  const all = events.slice()
  const session = {
    seq: 4,
    snapshotEvents(from, to) {
      return all.slice(from, to)
    },
  }
  const first = liveSessionSummary(session)
  assert.equal(first.turnCount, 1)
  assert.equal(first.todos.length, 2)

  session.seq = all.length
  const second = liveSessionSummary(session)
  assert.equal(second.seq, 9)
  assert.equal(second.lastAssistantText, 'Updated the file.')
  assert.equal(second.pendingApprovals.length, 0)
})
