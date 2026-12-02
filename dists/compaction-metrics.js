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
        checkpointTokens,
        netEstimatedTokensSaved: replacedRouteTokens === undefined || checkpointTokens === undefined
            ? undefined : replacedRouteTokens - checkpointTokens,
    };
}
