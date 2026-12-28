import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildTargets, planRangeBlocks } from '../src/compress-tool.ts'
import Engine from '../src/engine.ts'
import { estimateCheckpointCost } from '../src/compaction-metrics.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createTestSession } from './session-fixture.ts'

function fixture() {
  const events = new Map<number, any>()
  const surface: number[] = []
  const put = (seq: number, type: string, onSurface = false, source = 'user') => {
    const data = type === 'user/message'
      ? { source: { kind: source }, content: [{ type: 'text', text: `message ${seq}` }] }
      : type === 'assistant/message' ? { message: { content: [{ type: 'text', text: `message ${seq}` }] } } : {}
    events.set(seq, { seq, type, data })
    if (onSurface) surface.push(seq)
  }
  put(0, 'system/message', true)
  put(1, 'user/message', true)
  put(2, 'assistant/message', true)
  put(3, 'turn/start')
  put(4, 'step/start')
  put(5, 'user/message', true)
  for (let step = 0; step < 5; step++) {
    if (step > 0) put(5 + step * 4, 'step/start')
    put(6 + step * 4, 'user/message', true, 'dsh-span-compaction')
    events.get(6 + step * 4).data.source.form = 'nudge'
    put(7 + step * 4, 'assistant/message', true)
    put(8 + step * 4, 'step/end')
  }
  const session = { seq: 25, surface: { nodes: surface, replaceGeneration: 0 }, eventAt: (seq: number) => events.get(seq) }
  const ctx = { tokenMeter: { measure: () => ({ nodes: surface.map(seq => ({ seq, tokens: 3000 })), totalTokens: surface.length * 3000 }) } }
  return { session: session as any, ctx: ctx as any, put, surface, events }
}

test('range endpoints use surface order even across several checkpoint inversions', () => {
  const seqs = [0, 90, 12, 95, 14, 15, 16]
  const blocks = planRangeBlocks(seqs.map(seq => ({ seq })), [1, 2, 3, 4, 5, 6], Uint8Array.from([0, 1, 1, 1, 1, 1, 1]), 6, 6000, (a, b) => (b - a + 1) * 1000, 1, 1)
  assert.deepEqual(blocks, [{ from: 1, to: 6 }])
  assert.ok(seqs[blocks[0]!.from]! > seqs[blocks[0]!.to]!)
})

test('single balanced start remains eligible', () => {
  assert.deepEqual(planRangeBlocks([{ seq: 10 }, { seq: 2 }], [0], Uint8Array.from([0, 1]), 1, 6000, () => 6000), [{ from: 0, to: 1 }])
})

test('current turn is opt in and keeps request and recent steps', () => {
  const { ctx, session, surface } = fixture()
  const normal = buildTargets(ctx, session)
  assert.deepEqual(normal.currentTurnRanges, [])
  assert.deepEqual(normal.currentTurnTargets, [])
  assert.deepEqual(normal.ranges.map(x => [x.start, x.end]), [[1, 2]])
  const enabled = buildTargets(ctx, session, { currentTurnCandidates: true })
  assert.deepEqual(enabled.currentTurnTargets.map(x => x.start), [6, 7, 10, 11])
  assert.deepEqual(enabled.currentTurnRanges.map(x => [x.start, x.end]), [[6, 11]])
  for (const span of [...enabled.ranges, ...enabled.targets, ...enabled.currentTurnRanges, ...enabled.currentTurnTargets]) {
    assert.ok(!(surface.indexOf(span.start) <= surface.indexOf(5) && surface.indexOf(span.end) >= surface.indexOf(5)), 'the request inside step 1 must stay visible')
  }
  const retained = buildTargets(ctx, session, { currentTurnCandidates: true, currentTurnRetainSteps: 4 })
  assert.deepEqual(retained.currentTurnTargets.map(x => x.start), [6, 7])
  assert.deepEqual(buildTargets(ctx, session, { currentTurnCandidates: true, currentTurnRetainSteps: 5 }).currentTurnTargets, [])
})

for (const type of ['system/message', 'developer/message', 'unknown/message']) {
  test(`${type} inside a completed step splits candidates`, () => {
    const f = fixture()
    f.events.get(10).type = type
    const result = buildTargets(f.ctx, f.session, { currentTurnCandidates: true, currentTurnRetainSteps: 1 })
    const barrier = f.surface.indexOf(10)
    for (const span of [...result.currentTurnRanges, ...result.currentTurnTargets]) {
      assert.ok(!(f.surface.indexOf(span.start) <= barrier && f.surface.indexOf(span.end) >= barrier))
    }
    assert.ok(result.currentTurnTargets.some(span => span.start === 6))
    assert.ok(result.currentTurnTargets.some(span => span.start === 11))
  })
}

test('closed-step lookup handles non-monotonic surface positions', () => {
  const f = fixture()
  const index = f.surface.indexOf(6)
  f.surface.splice(index, 4, 10, 11, 6, 7)
  const result = buildTargets(f.ctx, f.session, { currentTurnCandidates: true })
  assert.deepEqual(result.currentTurnRanges.map(span => [span.start, span.end]), [[10, 7]])
})

test('later user messages split candidates and never appear in a range', () => {
  const f = fixture()
  f.events.get(10).data = { source: { kind: 'user' }, content: [{ type: 'text', text: 'new request' }] }
  const result = buildTargets(f.ctx, f.session, { currentTurnCandidates: true, currentTurnRetainSteps: 1 })
  for (const span of [...result.currentTurnRanges, ...result.currentTurnTargets]) {
    assert.ok(!(f.surface.indexOf(span.start) <= f.surface.indexOf(10) && f.surface.indexOf(span.end) >= f.surface.indexOf(10)))
  }
})

test('new checkpoint in old history does not move the turn boundary', () => {
  const f = fixture()
  f.put(26, 'user/message', false, 'compact-checkpoint')
  f.surface.splice(1, 1, 26)
  f.session.seq = 27
  const result = buildTargets(f.ctx, f.session, { currentTurnCandidates: true })
  assert.deepEqual(result.ranges.map(x => [x.start, x.end]), [[26, 2]])
  assert.deepEqual(result.currentTurnTargets.map(x => x.start), [6, 7, 10, 11])
})

test('steps without a closing event are never offered', () => {
  const f = fixture()
  f.events.delete(8)
  const result = buildTargets(f.ctx, f.session, { currentTurnCandidates: true })
  assert.deepEqual(result.currentTurnTargets.map(x => x.start), [10, 11])
})

test('a tool pair cannot be split at the retained-step boundary', () => {
  const f = fixture()
  f.events.get(11).data.message.content = [{ type: 'tool-call', id: 'call', name: 'read', arguments: '{}' }]
  f.events.get(14).type = 'tool/result'
  f.events.get(14).data = { message: { content: [] } }
  const result = buildTargets(f.ctx, f.session, { currentTurnCandidates: true })
  assert.ok(result.currentTurnRanges.every(span => span.end !== 11))
  assert.ok(result.currentTurnTargets.every(span => span.start !== 11))
})

test('range threshold counts only tokens after a delayed balanced start', () => {
  const f = fixture()
  f.events.get(2).data.message.content = [{ type: 'tool-call', id: 'call', name: 'read', arguments: '{}' }]
  f.events.get(6).type = 'tool/result'
  f.events.get(6).data = { message: { content: [] } }
  let firstIncluded = 1000
  f.ctx.tokenMeter.measure = () => ({
    nodes: f.surface.map(seq => ({ seq, tokens: seq === 6 ? 6000 : seq === 7 ? firstIncluded : 1000 })),
    totalTokens: 20000,
  })
  assert.deepEqual(buildTargets(f.ctx, f.session, { currentTurnCandidates: true }).currentTurnRanges, [])
  firstIncluded = 3000
  const ranges = buildTargets(f.ctx, f.session, { currentTurnCandidates: true }).currentTurnRanges
  assert.deepEqual(ranges.map(span => [span.start, span.end, span.tokens]), [[7, 11, 5000]])
})

test('range threshold counts only tokens before an early balanced end', () => {
  const f = fixture()
  f.events.get(11).data.message.content = [{ type: 'tool-call', id: 'call', name: 'read', arguments: '{}' }]
  f.events.get(14).type = 'tool/result'
  f.events.get(14).data = { message: { content: [] } }
  let firstIncluded = 1000
  f.ctx.tokenMeter.measure = () => ({
    nodes: f.surface.map(seq => ({ seq, tokens: seq === 11 ? 6000 : seq === 6 ? firstIncluded : 1000 })),
    totalTokens: 20000,
  })
  assert.deepEqual(buildTargets(f.ctx, f.session, { currentTurnCandidates: true }).currentTurnRanges, [])
  firstIncluded = 3000
  const ranges = buildTargets(f.ctx, f.session, { currentTurnCandidates: true }).currentTurnRanges
  assert.deepEqual(ranges.map(span => [span.start, span.end, span.tokens]), [[6, 10, 5000]])
})

test('earlier history also applies the threshold to the actual balanced range', () => {
  const f = fixture()
  f.events.get(0).type = 'assistant/message'
  f.events.get(0).data = { message: { content: [{ type: 'tool-call', id: 'call', name: 'read', arguments: '{}' }] } }
  f.events.get(1).type = 'tool/result'
  f.events.get(1).data = { message: { content: [] } }
  let included = 1000
  f.ctx.tokenMeter.measure = () => ({
    nodes: f.surface.map(seq => ({ seq, tokens: seq === 1 ? 6000 : seq === 2 ? included : 1000 })),
    totalTokens: 20000,
  })
  assert.deepEqual(buildTargets(f.ctx, f.session).ranges, [])
  included = 5000
  assert.deepEqual(buildTargets(f.ctx, f.session).ranges.map(span => [span.start, span.end, span.tokens]), [[2, 2, 5000]])
})

test('filtering a small segment preserves other qualifying current-turn ranges', () => {
  const f = fixture()
  f.events.get(10).type = 'developer/message'
  f.ctx.tokenMeter.measure = () => ({
    nodes: f.surface.map(seq => ({ seq, tokens: seq === 6 || seq === 7 ? 1000 : 3000 })),
    totalTokens: 30000,
  })
  const ranges = buildTargets(f.ctx, f.session, { currentTurnCandidates: true, currentTurnRetainSteps: 1 }).currentTurnRanges
  assert.deepEqual(ranges.map(span => [span.start, span.end]), [[11, 19]])
  assert.ok(ranges.every(span => span.tokens >= 5000))
})

test('many protected nodes do not create an unbounded candidate response', () => {
  const f = fixture()
  for (let i = 0; i < 50; i++) {
    const base = 30 + i * 5
    f.put(base, 'step/start')
    f.put(base + 1, 'assistant/message', true)
    f.put(base + 2, 'assistant/message', true)
    f.put(base + 3, 'developer/message', true)
    f.put(base + 4, 'step/end')
  }
  f.session.seq = 280
  const result = buildTargets(f.ctx, f.session, { currentTurnCandidates: true, currentTurnRetainSteps: 1 })
  assert.equal(result.currentTurnRanges.length, 5)
  assert.equal(result.currentTurnTargets.length, 40)
  assert.ok(result.currentTurnRanges.every(span => f.surface.indexOf(span.start) <= f.surface.indexOf(span.end)))
})

test('oversized old checkpoints are recursive candidates and net savings ranks earlier history', () => {
  const f = fixture()
  const tokens = new Map<number, number>([[1, 32_000], [2, 10_000]])
  f.events.get(1).type = 'user/message'
  f.events.get(1).data = {
    source: { kind: 'compact-checkpoint' },
    content: [{ type: 'text', text: 'large old checkpoint' }],
  }
  f.events.get(2).data = { message: { content: [{ type: 'text', text: 'assistant after checkpoint' }] } }
  f.ctx.tokenMeter.measure = () => ({
    nodes: f.surface.map(seq => ({ seq, tokens: tokens.get(seq) ?? 3000 })),
    totalTokens: f.surface.reduce((sum, seq) => sum + (tokens.get(seq) ?? 3000), 0),
  })
  const built = buildTargets(f.ctx, f.session)
  const checkpoint = built.targets.find(span => span.start === 1)
  assert.ok(checkpoint)
  assert.equal(checkpoint.replacesCheckpoint, true)
  const estimate = estimateCheckpointCost(32_000)
  assert.equal(checkpoint.estimatedCheckpointTokens, estimate.estimatedCheckpointTokens)
  assert.equal(checkpoint.estimatedNetTokensSaved, estimate.estimatedNetTokensSaved)
  // The wider range has the largest net saving; the old checkpoint is the next
  // best candidate and is explicitly marked for recursive compaction.
  assert.equal(built.candidates[0]!.kind, 'range')
  assert.equal(built.candidates[0]!.start, 1)
  assert.equal(built.candidates[0]!.end, 2)
  assert.equal(built.candidates[0]!.replacesCheckpoint, undefined)
  assert.equal(built.candidates[1]!.kind, 'target')
  assert.equal(built.candidates[1]!.start, 1)
  assert.equal(built.candidates[1]!.replacesCheckpoint, true)

  // A small checkpoint is not offered as a standalone target, while a range
  // containing it and real history still is.
  tokens.set(1, 600)
  const small = buildTargets(f.ctx, f.session)
  assert.equal(small.targets.some(span => span.start === 1), false)
  assert.ok(small.ranges.some(span => span.start === 1))
})

test('a checkpoint offered as both a range and a target uses one ranked slot', () => {
  const f = fixture()
  f.surface.splice(f.surface.indexOf(2), 1)
  f.events.get(1).data.source.kind = 'compact-checkpoint'
  f.ctx.tokenMeter.measure = () => ({
    nodes: f.surface.map(seq => ({ seq, tokens: 5_000 })),
    totalTokens: f.surface.length * 5_000,
  })
  const built = buildTargets(f.ctx, f.session)
  assert.equal(built.ranges.length, 1)
  assert.equal(built.targets.length, 1)
  assert.equal(built.candidates.length, 1)
  assert.equal(built.candidates[0]!.kind, 'range')
  assert.equal(built.candidates[0]!.replacesCheckpoint, true)
})

test('native transaction accepts descending checkpoint ranges and recompacts the resulting checkpoint', async () => {
  const session = createTestSession('candidates-checkpoint-order')
  session.append([['turn/start', { turn: 1 }]])
  const message = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  const first = session.append([['user/message', message('first'), { surfaceOp: 'append' }]])[0]!.seq
  const tail = session.append([['user/message', message('tail'), { surfaceOp: 'append' }]])[0]!.seq
  const checkpoint = session.append([['user/message', message('checkpoint'), {
    surfaceOp: { op: 'replace', startSeq: first, endSeq: first },
    sourceEventSeqs: [first],
  }]])[0]!.seq
  assert.ok(checkpoint > tail)
  const engine = Object.create(Engine.prototype) as Engine
  ;(engine as any).pressureFailures = new WeakMap()
  ;(engine as any).config = {
    thresholdRatio: 0.8,
    headroomTokens: 65_536,
    retainTail: false,
    retainRatio: 0.16,
    quoteRatio: 0.16,
    quoteTokens: 32_768,
    quoteBeforeSummary: false,
    includeFailedToolCalls: false,
    maxSummaryOmissions: 3,
    summaryToolResultLimits: { thresholdChars: 2048, headChars: 1536, tailChars: 448 },
    modelPolicies: [],
  }
  ;(engine as any).ctx = {
    tokenMeter: {
      measure: () => ({ nodes: session.surface.nodes.map(seq => ({ seq, tokens: 1000, heuristicTokens: 1000 })) }),
      estimateMessage: () => 1,
    },
    logger: { info: () => {} },
    waterfall: () => false,
  }
  const result = await engine.compactRangeWithSummary(checkpoint, tail, { session } as any, 'summary')
  assert.deepEqual(result.shadowedSeqs, [checkpoint, tail])
  const afterFirst = session.surface.nodes
  assert.equal(afterFirst.length, 1)
  const firstCheckpoint = afterFirst[0]!
  const again = await engine.compactRangeWithSummary(firstCheckpoint, firstCheckpoint, { session } as any, 'shorter')
  assert.deepEqual(again.shadowedSeqs, [firstCheckpoint])
})
