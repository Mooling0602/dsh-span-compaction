import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import Engine from '../src/engine.ts'
import { resolvePressureSpec, selectPressureRange } from '../src/pressure-policy.ts'
import { pruneUnsupportedSchemaValues } from '../src/stock-config.ts'

function event(seq: number, tokens: number, type = 'assistant/message', calls = 0) {
  if (type === 'tool/result') {
    return { seq, tokens, type, data: { turn: 1, step: 1, message: { content: [] } } }
  }
  if (type === 'system/message') {
    return { seq, tokens, type, data: { content: [{ type: 'text', text: 'system' }] } }
  }
  return {
    seq,
    tokens,
    type,
    data: {
      message: {
        content: Array.from({ length: calls }, (_, index) => ({
          type: 'tool-call',
          id: `call-${seq}-${index}`,
          name: 'read',
          arguments: '{}',
        })),
      },
    },
  }
}

function fakeSession(items: Array<ReturnType<typeof event>>) {
  const events = new Map(items.map(item => [item.seq, item]))
  const session = {
    surface: {
      nodes: items.map(item => item.seq),
      replaceGeneration: 0,
    },
    eventAt: (seq: number) => events.get(seq),
    deriveEventMessage: (value: { type?: string }) => value.type === 'assistant/message' ? {} : null,
  }
  return { session, events }
}

const baseConfig = {
  thresholdRatio: 0.2,
  headroomTokens: 100,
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

test('pressure spec resolves routed policy, retention, and quote budgets', () => {
  const header = { config: { provider: 'p', model: 'm' } }
  const quoted = resolvePressureSpec(baseConfig, header, 1000, 0)
  assert.equal(quoted.thresholdTokens, 200)
  assert.equal(quoted.retainTokens, 0)
  assert.equal(quoted.quoteTokens, 160)

  const tail = resolvePressureSpec({ ...baseConfig, retainTail: true, retainRatio: 0.1 }, header, 1000, 0)
  assert.equal(tail.retainTokens, 100)
  assert.equal(tail.quoteTokens, 0)

  const override = resolvePressureSpec({
    ...baseConfig,
    modelPolicies: [{ provider: 'p', model: 'm', thresholdRatio: 0.3, quoteTokens: 12 }],
  }, header, 1000, 0)
  assert.equal(override.thresholdTokens, 300)
  assert.equal(override.quoteTokens, 12)
})

test('unsupported schema placeholders are removed without hiding explicit settings', () => {
  const config = {
    retainTail: undefined,
    summaryToolResultLimits: {},
    quoteTokens: 12,
    modelPolicies: [{
      provider: 'p',
      model: 'm',
      retainTail: undefined,
      summaryToolResultLimits: {},
      quoteTokens: 0,
    }],
  }
  pruneUnsupportedSchemaValues(config, new Set([
    'thresholdRatio', 'retainRatio', 'modelPolicies',
  ]))
  assert.deepEqual(config, {
    quoteTokens: 12,
    modelPolicies: [{ provider: 'p', model: 'm', quoteTokens: 0 }],
  })
})

test('pressure selection starts after a system head and preserves an unread tool step', () => {
  const normal = { ...fakeSession([
    event(1, 10, 'system/message'),
    event(2, 20),
    event(3, 30),
  ]) }
  const range = selectPressureRange(normal.session as never, {
    totalTokens: 60,
    nodes: [{ seq: 1, tokens: 10 }, { seq: 2, tokens: 20 }, { seq: 3, tokens: 30 }],
  } as never, 0, true)
  assert.deepEqual(range, { start: 2, end: 3, tokens: 50 })

  const unread = fakeSession([
    event(1, 10),
    event(2, 20, 'assistant/message', 1),
    event(3, 30, 'tool/result'),
  ])
  const kept = selectPressureRange(unread.session as never, {
    totalTokens: 60,
    nodes: [{ seq: 1, tokens: 10 }, { seq: 2, tokens: 20 }, { seq: 3, tokens: 30 }],
  } as never, 0, true)
  assert.deepEqual(kept, { start: 1, end: 1, tokens: 10 })
})

function pressureHarness(options: { budget: number; failure?: Error } = { budget: 300 }) {
  const sessionState = fakeSession(Array.from({ length: 8 }, (_, index) => event(index + 1, 100)))
  let nextSeq = 100
  let totalTokens = 800
  const calls: Array<{ start: number; end: number; selectedTokens: number; options: Record<string, unknown> }> = []
  const engine = Object.create(Engine.prototype) as Record<string, any>
  engine.spanBudgetTokens = options.budget
  engine.config = baseConfig
  const measure = () => ({
    totalTokens,
    nodes: sessionState.session.surface.nodes.map(seq => ({
      seq,
      tokens: sessionState.events.get(seq)?.tokens ?? 0,
    })),
  })
  engine.ctx = {
    tokenMeter: { measure },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 1000 } }) },
    get: () => undefined,
    logger: { info: () => {} },
  }
  engine.compactRange = async (start: number, end: number, _agent: unknown, transaction: Record<string, unknown>) => {
    const nodes = sessionState.session.surface.nodes
    const startIndex = nodes.indexOf(start)
    const endIndex = nodes.indexOf(end)
    const selected = measure().nodes.slice(startIndex, endIndex + 1).reduce((total, node) => total + node.tokens, 0)
    calls.push({ start, end, selectedTokens: selected, options: transaction })
    if (options.failure !== undefined && calls.length === 1) throw options.failure
    const checkpoint = event(nextSeq++, 50)
    sessionState.events.set(checkpoint.seq, checkpoint)
    nodes.splice(startIndex, endIndex - startIndex + 1, checkpoint.seq)
    sessionState.session.surface.replaceGeneration += 1
    totalTokens = measure().nodes.reduce((total, node) => total + node.tokens, 0)
    return { shadowedSeqs: [start], shadowedTokenCount: selected }
  }
  return {
    engine,
    session: sessionState.session,
    calls,
    run: () => engine.compactPressureWithinBudget(
      { session: sessionState.session, id: 'agent' },
      { config: { provider: 'p', model: 'm' } },
      new AbortController().signal,
      false,
    ) as Promise<unknown>,
  }
}

test('new host pressure path repeats budgeted passes until below threshold', async () => {
  const harness = pressureHarness()
  const result = await harness.run()
  assert.equal(harness.calls.length, 3)
  const last = harness.calls.at(-1)!
  assert.deepEqual(result, { shadowedSeqs: [last.start], shadowedTokenCount: last.selectedTokens })
  for (const call of harness.calls) {
    assert.ok(call.selectedTokens <= 300, `selected ${call.selectedTokens} exceeds budget`)
    assert.equal(call.options.quoteTokens, 160)
    assert.equal(typeof call.options.checkpointLimitTokens, 'number')
  }
})

test('0.4 stock compactIfNeeded dispatches pressure through the budgeted adapter', async () => {
  const modern = Boolean((BasicCompactionEngine.Config as unknown as { dict?: Record<string, unknown> }).dict?.maxPressureFailures)
  if (!modern) return
  const sessionState = fakeSession(Array.from({ length: 8 }, (_, index) => event(index + 1, 100)))
  const header = { config: { provider: 'p', model: 'm' } }
  const session = Object.assign(sessionState.session, { requestHeader: () => header })
  let nextSeq = 100
  let totalTokens = 800
  const calls: number[] = []
  const measure = () => ({
    totalTokens,
    nodes: session.surface.nodes.map(seq => ({
      seq,
      tokens: sessionState.events.get(seq)?.tokens ?? 0,
    })),
  })
  const ctx = new Context()
  ctx.provide('sessionProjections', { register: async () => ({}) } as never)
  ctx.provide('tokenMeter', { measure } as never)
  ctx.provide('llm', { resolveModelInfo: async () => ({ context: { contextWindow: 1000 } }) } as never)
  ctx.provide('sessions', {} as never)
  const engine = new Engine(ctx, {
    auto: true,
    thresholdRatio: 0.2,
    headroomTokens: 100,
    retainTail: false,
    spanBudgetTokens: 300,
  })
  ;(engine as unknown as {
    compactRange: (start: number, end: number, agent: unknown, options: unknown, signal: AbortSignal) => Promise<unknown>
  }).compactRange = async (start: number, end: number) => {
    calls.push(start)
    const nodes = session.surface.nodes
    const startIndex = nodes.indexOf(start as never)
    const endIndex = nodes.indexOf(end as never)
    const checkpoint = event(nextSeq++, 50)
    sessionState.events.set(checkpoint.seq, checkpoint)
    nodes.splice(startIndex, endIndex - startIndex + 1, checkpoint.seq)
    session.surface.replaceGeneration += 1
    totalTokens = measure().nodes.reduce((total, node) => total + node.tokens, 0)
    return { shadowedSeqs: [start], shadowedRange: { start, end }, shadowedTokenCount: 0 } as never
  }
  const result = await engine.compactIfNeeded(
    { session, id: 'agent' } as never,
    'pressure',
    new AbortController().signal,
  )
  assert.ok(result)
  assert.equal(calls.length, 3)
  assert.equal(totalTokens, 150)
})

test('0.4 model-switch pre-step dispatches through the budgeted adapter', async () => {
  const modern = Boolean((BasicCompactionEngine.Config as unknown as { dict?: Record<string, unknown> }).dict?.maxPressureFailures)
  if (!modern) return
  const sessionState = fakeSession(Array.from({ length: 8 }, (_, index) => event(index + 1, 100)))
  const header = { config: { provider: 'p', model: 'm' } }
  const session = Object.assign(sessionState.session, { requestHeader: () => header })
  let nextSeq = 100
  let totalTokens = 800
  const calls: number[] = []
  const measure = () => ({
    totalTokens,
    nodes: session.surface.nodes.map(seq => ({
      seq,
      tokens: sessionState.events.get(seq)?.tokens ?? 0,
    })),
  })
  const ctx = new Context()
  ctx.provide('sessionProjections', { register: async () => ({}) } as never)
  ctx.provide('tokenMeter', { measure } as never)
  ctx.provide('llm', { resolveModelInfo: async () => ({ context: { contextWindow: 1000 } }) } as never)
  ctx.provide('sessions', {} as never)
  const engine = new Engine(ctx, {
    auto: true,
    thresholdRatio: 0.2,
    headroomTokens: 100,
    retainTail: false,
    spanBudgetTokens: 300,
  })
  ;(engine as unknown as {
    compactRange: (start: number, end: number, agent: unknown, options: unknown, signal: AbortSignal) => Promise<unknown>
  }).compactRange = async (start: number, end: number) => {
    calls.push(start)
    const nodes = session.surface.nodes
    const startIndex = nodes.indexOf(start as never)
    const endIndex = nodes.indexOf(end as never)
    const checkpoint = event(nextSeq++, 50)
    sessionState.events.set(checkpoint.seq, checkpoint)
    nodes.splice(startIndex, endIndex - startIndex + 1, checkpoint.seq)
    session.surface.replaceGeneration += 1
    totalTokens = measure().nodes.reduce((total, node) => total + node.tokens, 0)
    return { shadowedSeqs: [start], shadowedRange: { start, end }, shadowedTokenCount: 0 }
  }
  const agent = { session, id: 'agent' }
  const signal = new AbortController().signal
  const waterfall = ctx.waterfall as unknown as (
    carrier: unknown,
    name: 'agent/pre-step',
    payload: unknown,
    next: () => Promise<{ kind: string }>,
  ) => Promise<{ kind: string }>
  const decision = await waterfall(scopeTarget(agent as never, agent as never), 'agent/pre-step', {
    agent,
    messages: [],
    turn: 1,
    step: 1,
    signal,
    modelSelection: { provider: 'p', model: 'm2' },
  }, async () => ({ kind: 'enter' as const, messages: [], startsRequestSeries: true as const }))
  assert.equal(decision.kind, 'enter')
  assert.equal(calls.length, 3)
  assert.equal(totalTokens, 150)
})

test('unlimited new-host pressure retries a failed pass with the default budget', async () => {
  const sessionState = fakeSession([
    event(1, 100_000),
    event(2, 100_000),
    event(3, 100_000),
    event(4, 100_000),
  ])
  let nextSeq = 100
  let totalTokens = 400_000
  const calls: Array<{ end: number }> = []
  const engine = Object.create(Engine.prototype) as Record<string, any>
  engine.spanBudgetTokens = 0
  engine.config = { ...baseConfig, thresholdRatio: 0.32 }
  const measure = () => ({
    totalTokens,
    nodes: sessionState.session.surface.nodes.map(seq => ({
      seq,
      tokens: sessionState.events.get(seq)?.tokens ?? 0,
    })),
  })
  engine.ctx = {
    tokenMeter: { measure },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 1_000_000 } }) },
    get: () => undefined,
    logger: { info: () => {} },
  }
  engine.compactRange = async (start: number, end: number) => {
    calls.push({ end })
    if (calls.length === 1) throw new Error('temporary summarizer failure')
    const nodes = sessionState.session.surface.nodes
    const startIndex = nodes.indexOf(start)
    const endIndex = nodes.indexOf(end)
    const checkpoint = event(nextSeq++, 10_000)
    sessionState.events.set(checkpoint.seq, checkpoint)
    nodes.splice(startIndex, endIndex - startIndex + 1, checkpoint.seq)
    sessionState.session.surface.replaceGeneration += 1
    totalTokens = measure().nodes.reduce((total, node) => total + node.tokens, 0)
    return { shadowedSeqs: [start], shadowedTokenCount: 100_000 }
  }
  await engine.compactPressureWithinBudget(
    { session: sessionState.session, id: 'agent' },
    { config: { provider: 'p', model: 'm' } },
    new AbortController().signal,
    true,
  )
  assert.deepEqual(calls, [{ end: 4 }, { end: 1 }])
})
