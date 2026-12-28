/**
 * Expected summary cost used only to pre-rank candidates. A model-authored
 * summary targets about one tenth of the replaced span, with a small framing
 * floor. The actual cost is measured after a committed compaction.
 */
export const ESTIMATED_SUMMARY_RATIO = 0.1;
/** Smallest assumed framed checkpoint, in route-priced tokens. */
export const MIN_ESTIMATED_CHECKPOINT_TOKENS = 200;
/** A checkpoint worth considering for recursive compaction. */
export const MIN_CHECKPOINT_RECOMPACT_TOKENS = 5_000;
/** Reclaiming less than half of the replaced span suggests another pass. */
export const LOW_SAVINGS_RATIO = 0.5;
/** Pre-estimate the framed checkpoint and net savings for one span. */
export function estimateCheckpointCost(spanTokens) {
    if (!Number.isFinite(spanTokens) || spanTokens <= 0) {
        return { estimatedCheckpointTokens: 0, estimatedNetTokensSaved: 0 };
    }
    const estimatedCheckpointTokens = Math.min(spanTokens, Math.max(MIN_ESTIMATED_CHECKPOINT_TOKENS, Math.ceil(spanTokens * ESTIMATED_SUMMARY_RATIO)));
    return {
        estimatedCheckpointTokens,
        estimatedNetTokensSaved: spanTokens - estimatedCheckpointTokens,
    };
}
/**
 * Judge a committed compaction from its actual checkpoint price and net
 * savings. A large resulting checkpoint is worth another pass even when the
 * first pass saved a healthy share of a large span.
 */
export function assessCompactionMetrics(metrics) {
    const replaced = metrics.replacedRouteTokens;
    const net = metrics.netEstimatedTokensSaved;
    const checkpoint = metrics.checkpointTokens;
    const savingsRatio = replaced !== undefined && replaced > 0 && net !== undefined && Number.isFinite(net)
        ? net / replaced
        : undefined;
    const lowSavings = savingsRatio !== undefined && savingsRatio < LOW_SAVINGS_RATIO;
    const checkpointStillLarge = checkpoint !== undefined && checkpoint >= MIN_CHECKPOINT_RECOMPACT_TOKENS;
    return {
        savingsRatio,
        lowSavings,
        checkpointStillLarge,
        retrySuggested: lowSavings || checkpointStillLarge,
    };
}
/**
 * Attribute prices to a committed compaction without relying on seq ordering.
 * Capture `before` immediately before calling the engine. `after` and `session`
 * must be from the same session after the operation. A missing,
 * ambiguous, rewritten, or subsequently shadowed node is not guessed.
 */
export function measureCompaction(before, result, after, session) {
    const seqs = result.shadowedSeqs;
    const start = before.findIndex(node => node.seq === seqs[0]);
    const selected = start < 0 ? [] : before.slice(start, start + seqs.length);
    const selectedSeqs = new Set(seqs);
    const validPrice = (n) => Number.isFinite(n) && n >= 0;
    const matches = seqs.length > 0 && selected.length === seqs.length
        && selectedSeqs.size === seqs.length
        && selected.every((node, i) => node.seq === seqs[i] && validPrice(node.tokens) && validPrice(node.heuristicTokens))
        && before.filter(node => selectedSeqs.has(node.seq)).length === seqs.length
        && seqs[0] === result.shadowedRange.start && seqs[seqs.length - 1] === result.shadowedRange.end
        && selected.reduce((sum, node) => sum + node.heuristicTokens, 0) === result.shadowedTokenCount;
    const replacedRouteTokens = matches ? selected.reduce((sum, node) => sum + node.tokens, 0) : undefined;
    // The durable summary event is not the surface message: the latter cites it.
    // These seqs locate the durable log, not positions on the surface. Bound the
    // scan to avoid traversing a long log, even under unexpected concurrency.
    const from = Number(result.summarySeq) + 1;
    const to = Number(result.endSeq) + 1;
    const replacements = [];
    if (Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && to >= from && to - from <= 1024) {
        for (let seq = from; seq < to; seq++) {
            const event = session.eventAt(seq);
            if (event?.type === 'user/message'
                && event.sourceEventSeqs?.includes(result.summarySeq)
                && typeof event.surfaceOp === 'object'
                && event.surfaceOp.op === 'replace'
                && event.surfaceOp.startSeq === result.shadowedRange.start
                && event.surfaceOp.endSeq === result.shadowedRange.end)
                replacements.push(event);
        }
    }
    const replacement = replacements.length === 1 ? replacements[0] : undefined;
    const prices = replacement === undefined ? [] : after.filter(node => node.seq === replacement.seq);
    const checkpointTokens = prices.length === 1 && validPrice(prices[0].tokens) ? prices[0].tokens : undefined;
    return {
        shadowedHeuristicTokens: result.shadowedTokenCount,
        replacedRouteTokens,
        checkpointSeq: prices.length === 1 ? prices[0].seq : undefined,
        checkpointTokens,
        netEstimatedTokensSaved: replacedRouteTokens === undefined || checkpointTokens === undefined
            ? undefined : replacedRouteTokens - checkpointTokens,
    };
}
