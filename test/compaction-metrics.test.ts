import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { Session } from '@deepseek-ai/dsh-session'
import type { TokenSurfaceNode } from '@deepseek-ai/dsh-token-meter'
import {
  assessCompactionMetrics,
  estimateCheckpointCost,
  measureCompaction,
  MIN_CHECKPOINT_RECOMPACT_TOKENS,
} from '../src/compaction-metrics.ts'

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
  assert.deepEqual(measured, { shadowedHeuristicTokens: 30, replacedRouteTokens: 150, checkpointSeq: 70, checkpointTokens: 25, netEstimatedTokensSaved: 125 })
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
    assert.equal(measured.checkpointSeq, undefined)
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

test('candidate cost estimates use a ten percent summary target with a framing floor', () => {
  assert.deepEqual(estimateCheckpointCost(0), { estimatedCheckpointTokens: 0, estimatedNetTokensSaved: 0 })
  assert.deepEqual(estimateCheckpointCost(100), { estimatedCheckpointTokens: 100, estimatedNetTokensSaved: 0 })
  assert.deepEqual(estimateCheckpointCost(518), { estimatedCheckpointTokens: 200, estimatedNetTokensSaved: 318 })
  assert.deepEqual(estimateCheckpointCost(5_000), { estimatedCheckpointTokens: 500, estimatedNetTokensSaved: 4_500 })
  assert.deepEqual(estimateCheckpointCost(32_387), { estimatedCheckpointTokens: 3_239, estimatedNetTokensSaved: 29_148 })
})

test('self-check suggests another pass for low savings or a still-large checkpoint', () => {
  assert.deepEqual(assessCompactionMetrics({}), {
    savingsRatio: undefined,
    lowSavings: false,
    checkpointStillLarge: false,
    retrySuggested: false,
  })
  assert.deepEqual(assessCompactionMetrics({ replacedRouteTokens: 100_000, checkpointTokens: 1_000, netEstimatedTokensSaved: 99_000 }), {
    savingsRatio: 0.99,
    lowSavings: false,
    checkpointStillLarge: false,
    retrySuggested: false,
  })
  const low = assessCompactionMetrics({ replacedRouteTokens: 10_000, checkpointTokens: 6_000, netEstimatedTokensSaved: 4_000 })
  assert.equal(low.savingsRatio, 0.4)
  assert.equal(low.lowSavings, true)
  assert.equal(low.retrySuggested, true)
  const large = assessCompactionMetrics({
    replacedRouteTokens: 100_000,
    checkpointTokens: MIN_CHECKPOINT_RECOMPACT_TOKENS,
    netEstimatedTokensSaved: 95_000,
  })
  assert.equal(large.lowSavings, false)
  assert.equal(large.checkpointStillLarge, true)
  assert.equal(large.retrySuggested, true)
  const negative = assessCompactionMetrics({ replacedRouteTokens: 1_000, checkpointTokens: 500, netEstimatedTokensSaved: -100 })
  assert.equal(negative.lowSavings, true)
  assert.equal(negative.retrySuggested, true)
})
