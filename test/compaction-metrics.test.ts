import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { Session } from '@deepseek-ai/dsh-session'
import type { TokenSurfaceNode } from '@deepseek-ai/dsh-token-meter'
import { measureCompaction } from '../src/compaction-metrics.ts'

const nodes = (values: number[][]): TokenSurfaceNode[] => values.map(([seq, tokens, heuristicTokens]) => ({ seq, tokens, heuristicTokens }) as TokenSurfaceNode)
const result = {
  summarySeq: 55, endSeq: 80, shadowedSeqs: [40, 3], shadowedRange: { start: 40, end: 3 }, shadowedTokenCount: 30,
} as unknown as CompactionResult
const replacement = (seq: number, summarySeq = 55): SessionEvent => ({
  seq, type: 'user/message', sourceEventSeqs: [summarySeq, 40, 3],
  surfaceOp: { op: 'replace', startSeq: 40, endSeq: 3 },
}) as unknown as SessionEvent
const before = nodes([[1, 5, 5], [40, 100, 10], [3, 50, 20], [4, 6, 6]])
const session = (events: readonly SessionEvent[]): Pick<Session, 'eventAt'> => ({
  eventAt: seq => events.find(event => event.seq === seq),
})

test('attributes positional span and cited replacement, even with concurrent appends', () => {
  const measured = measureCompaction(before, result, nodes([[1, 5, 5], [70, 25, 25], [4, 6, 6], [71, 90, 90]]),
    session([replacement(70), replacement(71, 999)]))
  assert.deepEqual(measured, { shadowedHeuristicTokens: 30, replacedRouteTokens: 150, checkpointTokens: 25, netEstimatedTokensSaved: 125 })
})

test('refuses incomplete, reordered or repriced snapshot', () => {
  for (const input of [nodes([[40, 100, 10]]), nodes([[3, 50, 20], [40, 100, 10]]), nodes([[40, 100, 11], [3, 50, 20]])]) {
    const measured = measureCompaction(input, result, nodes([[70, 25, 25]]), session([replacement(70)]))
    assert.equal(measured.replacedRouteTokens, undefined)
    assert.equal(measured.netEstimatedTokensSaved, undefined)
  }
})

test('does not guess a missing, shadowed or ambiguous replacement', () => {
  for (const [after, events] of [
    [nodes([[70, 25, 25]]), []],
    [nodes([[71, 25, 25]]), [replacement(70)]],
    [nodes([[70, 25, 25]]), [replacement(70), replacement(71)]],
  ] as const) {
    const measured = measureCompaction(before, result, after, session(events))
    assert.equal(measured.checkpointTokens, undefined)
    assert.equal(measured.netEstimatedTokensSaved, undefined)
  }
})

test('allows a negative estimated saving', () => {
  assert.equal(measureCompaction(before, result, nodes([[70, 200, 200]]), session([replacement(70)])).netEstimatedTokensSaved, -50)
})

test('does not scan an unexpectedly large log interval', () => {
  const large = { ...result, endSeq: 5000 as CompactionResult['endSeq'] }
  const noRead = { eventAt: () => { throw new Error('unexpected log scan') } }
  assert.equal(measureCompaction(before, large, nodes([[70, 25, 25]]), noRead).checkpointTokens, undefined)
})
