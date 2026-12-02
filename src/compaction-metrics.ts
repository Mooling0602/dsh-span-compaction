import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type { TokenSurfaceNode } from '@deepseek-ai/dsh-token-meter'

/** Estimates use the captured pre-compaction route and post-compaction meter. */
export interface CompactionMetrics {
  /** Fixed-heuristic shadow price reported by the compaction engine, not route pricing. */
  shadowedHeuristicTokens: number
  /** Route-priced sum of the replaced nodes in the pre-compaction snapshot. */
  replacedRouteTokens: number | undefined
  /** Meter price of this compaction's framed replacement user message. */
  checkpointTokens: number | undefined
  /** Replaced route price minus checkpoint price; may be negative. */
  netEstimatedTokensSaved: number | undefined
}

/**
 * Attribute prices to a committed compaction without relying on seq ordering.
 * Capture `before` immediately before calling the engine. `after` and `session`
 * must be from the same session after the operation. A missing,
 * ambiguous, rewritten, or subsequently shadowed node is not guessed.
 */
export function measureCompaction(
  before: readonly TokenSurfaceNode[],
  result: CompactionResult,
  after: readonly TokenSurfaceNode[],
  session: Pick<Session, 'eventAt'>,
): CompactionMetrics {
  const seqs = result.shadowedSeqs
  const start = before.findIndex(node => node.seq === seqs[0])
  const selected = start < 0 ? [] : before.slice(start, start + seqs.length)
  const selectedSeqs = new Set(seqs)
  const validPrice = (n: number): boolean => Number.isFinite(n) && n >= 0
  const matches = seqs.length > 0 && selected.length === seqs.length
    && selectedSeqs.size === seqs.length
    && selected.every((node, i) => node.seq === seqs[i] && validPrice(node.tokens) && validPrice(node.heuristicTokens))
    && before.filter(node => selectedSeqs.has(node.seq)).length === seqs.length
    && seqs[0] === result.shadowedRange.start && seqs[seqs.length - 1] === result.shadowedRange.end
    && selected.reduce((sum, node) => sum + node.heuristicTokens, 0) === result.shadowedTokenCount
  const replacedRouteTokens = matches ? selected.reduce((sum, node) => sum + node.tokens, 0) : undefined

  // The durable summary event is not the surface message: the latter cites it.
  // These seqs locate the durable log, not positions on the surface. Bound the
  // scan to avoid traversing a long log, even under unexpected concurrency.
  const from = Number(result.summarySeq) + 1
  const to = Number(result.endSeq) + 1
  const replacements = []
  if (Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && to >= from && to - from <= 1024) {
    for (let seq = from; seq < to; seq++) {
      const event = session.eventAt(seq as SessionSeq)
      if (event?.type === 'user/message'
        && event.sourceEventSeqs?.includes(result.summarySeq)
        && typeof event.surfaceOp === 'object'
        && event.surfaceOp.op === 'replace'
        && event.surfaceOp.startSeq === result.shadowedRange.start
        && event.surfaceOp.endSeq === result.shadowedRange.end) replacements.push(event)
    }
  }
  const replacement = replacements.length === 1 ? replacements[0] : undefined
  const prices = replacement === undefined ? [] : after.filter(node => node.seq === replacement.seq)
  const checkpointTokens = prices.length === 1 && validPrice(prices[0]!.tokens) ? prices[0]!.tokens : undefined
  return {
    shadowedHeuristicTokens: result.shadowedTokenCount,
    replacedRouteTokens,
    checkpointTokens,
    netEstimatedTokensSaved: replacedRouteTokens === undefined || checkpointTokens === undefined
      ? undefined : replacedRouteTokens - checkpointTokens,
  }
}
