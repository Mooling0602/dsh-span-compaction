import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import Engine from '../src/engine.ts'
import { registerCompressTools } from '../src/compress-tool.ts'
import { createTestSession } from './session-fixture.ts'
import type { Session } from '@deepseek-ai/dsh-session'

function fixture(failAt?: 'before' | 'after') {
  const session = createTestSession(`metrics-${failAt ?? 'normal'}`)
  session.append([['turn/start', { turn: 1 }]])
  const append = (text: string) => session.append([['user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text }],
  }), { surfaceOp: 'append' }]])[0]!.seq
  const start = append('old history '.repeat(500))
  const end = append('more history '.repeat(500))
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
  ;(engine as any).modelSummaries = new WeakMap()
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
  const run = () => tool.execute({ start, end, summary: 'Short durable summary.' }, {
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
    assert.equal(result.checkpointTokens, after[0]!.tokens)
    assert.equal(result.netEstimatedTokensSaved, replaced - after[0]!.tokens)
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
      assert.equal('checkpointTokens' in result, false)
      assert.equal('netEstimatedTokensSaved' in result, false)
    } finally { f.dispose() }
  })
}
