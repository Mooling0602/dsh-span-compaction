import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import Engine from '../src/engine.ts'
import { registerCompressTools } from '../src/compress-tool.ts'
import { createTestSession } from './session-fixture.ts'
import type { Session } from '@deepseek-ai/dsh-session'

function fixture(
  failAt?: 'before' | 'after',
  options: { historyRepeats?: number; summary?: string } = {},
) {
  const session = createTestSession(`metrics-${failAt ?? 'normal'}-${options.historyRepeats ?? 500}`)
  session.append([['turn/start', { turn: 1 }]])
  const repeats = options.historyRepeats ?? 500
  const append = (text: string) => session.append([['user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text }],
  }), { surfaceOp: 'append' }]])[0]!.seq
  const start = append('old history '.repeat(repeats))
  const end = append('more history '.repeat(repeats))
  const meter = new TokenMeter(new Context())
  const before = meter.measure(session).nodes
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
  ;(engine as any).ctx = { tokenMeter: meter, logger: { info: () => {} }, waterfall: () => false }
  let measurements = 0
  const registered = new Map<string, any>()
  const ctx = {
    tools: { register: (tool: any) => { registered.set(tool.name, tool); return () => registered.delete(tool.name) } },
    tokenMeter: { measure: (value: Session) => {
      measurements++
      if ((failAt === 'before' && measurements === 1) || (failAt === 'after' && measurements === 2)) throw new Error('measurement unavailable')
      return meter.measure(value)
    } },
    get: (name: string) => name === 'compaction' ? engine : undefined,
  }
  const dispose = registerCompressTools(ctx as never)
  const tool = registered.get('compact')
  assert.ok(tool)
  const run = (summary = options.summary ?? 'Short durable summary.', range = { start, end }) => tool.execute({ ...range, summary }, {
    agent: { session }, signal: new AbortController().signal,
  }) as Promise<Record<string, any>>
  return { session, meter, before, start, end, run, dispose }
}

test('registered compact reports routed replacement and framed checkpoint from actual transaction', async () => {
  const f = fixture()
  try {
    const result = await f.run()
    assert.equal(result.ok, true, result.message)
    assert.equal(result.shadowedNodes, 2)
    assert.ok(result.shadowedTokens > 0)
    assert.match(result.message, /gross fixed-heuristic estimate/)
    const replaced = f.before.filter(node => node.seq === f.start || node.seq === f.end).reduce((sum, node) => sum + node.tokens, 0)
    const after = f.meter.measure(f.session).nodes
    assert.equal(after.length, 1)
    const checkpoint = f.session.eventAt(after[0]!.seq)
    assert.equal(checkpoint?.type, 'user/message')
    if (checkpoint?.type !== 'user/message') throw new Error('checkpoint missing')
    assert.equal(checkpoint.data.source.kind, 'compact-checkpoint')
    assert.equal(result.replacedRouteTokens, replaced)
    assert.equal(result.checkpointSeq, after[0]!.seq)
    assert.equal(result.checkpointTokens, after[0]!.tokens)
    assert.equal(result.netEstimatedTokensSaved, replaced - after[0]!.tokens)
    assert.equal(result.checkpointStillLarge, false)
    assert.equal(result.retrySuggested, false)
    assert.doesNotMatch(result.message, /Self-check:/)
  } finally { f.dispose() }
})

test('registered compact self-checks a still-large checkpoint and suggests a shorter follow-up', async () => {
  const summary = 'summary '.repeat(4000)
  const f = fixture(undefined, { historyRepeats: 5000, summary })
  try {
    const result = await f.run()
    assert.equal(result.ok, true, result.message)
    assert.ok(result.checkpointTokens >= 5000, `expected a large checkpoint, got ${result.checkpointTokens}`)
    assert.equal(result.checkpointStillLarge, true)
    assert.equal(result.retrySuggested, true)
    assert.match(result.message, /Self-check: the framed checkpoint is still/)
    assert.match(result.message, /compact that checkpoint again with a shorter summary/)
  } finally { f.dispose() }
})

test('registered compact self-checks low savings even when the checkpoint is not large', async () => {
  const f = fixture(undefined, { historyRepeats: 1000, summary: 'summary '.repeat(2000) })
  try {
    const result = await f.run()
    assert.equal(result.ok, true, result.message)
    assert.equal(result.checkpointStillLarge, false)
    assert.equal(result.retrySuggested, true)
    assert.ok(result.savingsRatio < 0.5, `expected a low savings ratio, got ${result.savingsRatio}`)
    assert.match(result.message, /Self-check: the new checkpoint reclaims only/)
    assert.match(result.message, /Retry with a significantly shorter summary/)
    const seq = f.session.surface.nodes[0]!
    assert.equal(result.checkpointSeq, seq)
    assert.ok(result.message.includes(`start=${seq} and end=${seq}`))
    const retry = await f.run('Shorter summary.', { start: result.checkpointSeq, end: result.checkpointSeq })
    assert.equal(retry.ok, true, retry.message)
    assert.equal(retry.replacedRouteTokens, result.checkpointTokens)
    assert.equal(retry.checkpointSeq, f.session.surface.nodes[0])
    assert.notEqual(retry.checkpointSeq, seq)
  } finally { f.dispose() }
})

for (const failure of ['before', 'after'] as const) {
  test(`${failure} measurement failure does not misreport a committed compaction`, async () => {
    const f = fixture(failure)
    try {
      const result = await f.run()
      assert.equal(result.ok, true, result.message)
      assert.equal(result.shadowedNodes, 2)
      assert.equal(f.session.surface.nodes.length, 1)
      const checkpoint = f.session.eventAt(f.session.surface.nodes[0]!)
      assert.equal(checkpoint?.type, 'user/message')
      if (checkpoint?.type !== 'user/message') throw new Error('checkpoint missing')
      assert.equal(checkpoint.data.source.kind, 'compact-checkpoint')
      assert.equal('replacedRouteTokens' in result, false)
      assert.equal('checkpointSeq' in result, false)
      assert.equal('checkpointTokens' in result, false)
      assert.equal('netEstimatedTokensSaved' in result, false)
    } finally { f.dispose() }
  })
}

test('concurrent compactRangeWithSummary calls are isolated per call and survive Cordis proxy re-wrapping', async () => {
  const sessionA = createTestSession('isolation-a')
  const sessionB = createTestSession('isolation-b')
  for (const session of [sessionA, sessionB]) {
    session.append([['turn/start', { turn: 1 }]])
    session.append([['user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'history '.repeat(400) }] }), { surfaceOp: 'append' }]])
    session.append([['user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'more '.repeat(400) }] }), { surfaceOp: 'append' }]])
  }
  const meter = new TokenMeter(new Context())
  const engine = Object.create(Engine.prototype) as Engine
  ;(engine as any).pressureFailures = new WeakMap()
  ;(engine as any).config = {
    thresholdRatio: 0.8, headroomTokens: 65_536, retainTail: false, retainRatio: 0.16,
    quoteRatio: 0.16, quoteTokens: 32_768, quoteBeforeSummary: false, includeFailedToolCalls: false,
    maxSummaryOmissions: 3, summaryToolResultLimits: { thresholdChars: 2048, headChars: 1536, tailChars: 448 }, modelPolicies: [],
  }
  let stockSummarizeCalls = 0
  ;(engine as any).summarize = async () => {
    stockSummarizeCalls++
    return { summary: [{ type: 'text', text: 'stock-llm-summary' }], provider: 'stock', model: 'stock' }
  }
  ;(engine as any).ctx = {
    tokenMeter: {
      measure: (s: Session) => meter.measure(s),
      estimateMessage: (msg: unknown) => (meter as any).estimateMessage(msg),
    },
    logger: { info: () => {} },
    waterfall: () => false,
  }
  // Simulate Cordis re-wrapping the service receiver on every method lookup.
  const proxied = new Proxy(engine, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? (...args: unknown[]) => value.apply(new Proxy(target, {}), args) : value
    },
  })
  const agentA = { session: sessionA } as never
  const agentB = { session: sessionB } as never
  const [startA, endA] = [sessionA.surface.nodes[0]!, sessionA.surface.nodes[1]!]
  const [startB, endB] = [sessionB.surface.nodes[0]!, sessionB.surface.nodes[1]!]

  // Call A appends compaction/start and suspends awaiting summarize().
  const first = proxied.compactRangeWithSummary(startA, endA, agentA, 'Summary for call A.')
  // A second overlapping call on the same agent fails with busy before A
  // commits and must not overwrite or clear A's static summary.
  const colliding = proxied.compactRangeWithSummary(startA, endA, agentA, 'Summary for colliding call B.')
  // Another agent running concurrently keeps its own independent summary.
  const other = proxied.compactRangeWithSummary(startB, endB, agentB, 'Summary for session B.')

  await assert.rejects(colliding, /busy|in progress|active|already/i)
  const [committedA, committedB] = await Promise.all([first, other])

  assert.equal(stockSummarizeCalls, 0, 'model-authored compaction must never fall back to stock summarize')
  const summaryEventA = sessionA.snapshotEvents().find(e => e.type === 'compaction/summary')
  const summaryEventB = sessionB.snapshotEvents().find(e => e.type === 'compaction/summary')
  assert.equal((summaryEventA as any)?.data.summary[0].text, 'Summary for call A.')
  assert.equal((summaryEventB as any)?.data.summary[0].text, 'Summary for session B.')
  assert.ok(committedA.shadowedSeqs.length === 2 && committedB.shadowedSeqs.length === 2)
})

test('concurrent compactRangeWithSummary calls stay isolated through a real Cordis service proxy', async () => {
  const ctx = new Context()
  new TokenMeter(ctx)
  ctx.provide('llm', {
    resolveModelInfo: async () => ({ context: { contextWindow: 128_000 } }),
    stream: () => { throw new Error('model-authored compaction must never call llm.stream') },
  } as never)
  ctx.provide('sessions', {} as never)
  ctx.provide('sessionProjections', { register: () => () => {} } as never)
  const fiber = ctx.plugin(Engine, { retainTail: false })
  await new Promise(resolve => setImmediate(resolve))
  try {
    const compaction = ctx.get('compaction') as Engine | undefined
    assert.ok(compaction, 'SpanCompactionEngine must register the compaction service on Cordis')

    const sessionA = createTestSession('cordis-proxy-a')
    const sessionB = createTestSession('cordis-proxy-b')
    for (const session of [sessionA, sessionB]) {
      session.append([['turn/start', { turn: 1 }]])
      session.append([['user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'history '.repeat(400) }] }), { surfaceOp: 'append' }]])
      session.append([['user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'more '.repeat(400) }] }), { surfaceOp: 'append' }]])
    }
    const agentA = { session: sessionA } as never
    const agentB = { session: sessionB } as never
    const [startA, endA] = [sessionA.surface.nodes[0]!, sessionA.surface.nodes[1]!]
    const [startB, endB] = [sessionB.surface.nodes[0]!, sessionB.surface.nodes[1]!]

    const first = compaction.compactRangeWithSummary(startA, endA, agentA, 'Cordis summary A.')
    const colliding = compaction.compactRangeWithSummary(startA, endA, agentA, 'Cordis colliding summary B.')
    const other = compaction.compactRangeWithSummary(startB, endB, agentB, 'Cordis summary B.')

    await assert.rejects(colliding, /busy|in progress|active|already/i)
    const [committedA, committedB] = await Promise.all([first, other])

    const summaryEventA = sessionA.snapshotEvents().find(e => e.type === 'compaction/summary')
    const summaryEventB = sessionB.snapshotEvents().find(e => e.type === 'compaction/summary')
    assert.equal((summaryEventA as any)?.data.summary[0].text, 'Cordis summary A.')
    assert.equal((summaryEventB as any)?.data.summary[0].text, 'Cordis summary B.')
    assert.equal(committedA.shadowedSeqs.length, 2)
    assert.equal(committedB.shadowedSeqs.length, 2)
  } finally {
    await fiber.dispose()
  }
})
