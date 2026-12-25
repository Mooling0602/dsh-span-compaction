/**
 * Tests for local actionable-candidate pre-checking and empty-result backoff
 * before injecting compaction reminders or triggering user confirmation.
 * Run with `node --test test/nudge-precheck.test.ts`.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import {
  DEFAULT_NUDGE_MIN_CANDIDATE_TOKENS,
  evaluateActionableCandidates,
  inlineTargetPayload,
  isActionableCandidateNode,
  registerNudge,
} from '../src/nudge.ts'
import { previewInlineTarget, type CandidateOptions, type TargetsValue } from '../src/compress-tool.ts'

type EventSpec = {
  seq: number
  type: string
  tokens: number
  onSurface?: boolean
  source?: { kind: string; form?: string }
  text?: string
}

function makeSurfaceSession(initial: EventSpec[] = []) {
  const events = new Map<number, any>()
  const tokensBySeq = new Map<number, number>()
  const surface: number[] = []
  let maxSeq = -1
  let replaceGeneration = 0

  function add(spec: EventSpec) {
    const data = spec.type === 'user/message'
      ? {
          source: spec.source ?? { kind: 'user' },
          content: [{ type: 'text', text: spec.text ?? `user message ${spec.seq}` }],
        }
      : spec.type === 'assistant/message'
        ? { message: { content: [{ type: 'text', text: spec.text ?? `assistant message ${spec.seq}` }] } }
        : spec.type === 'tool/result'
          ? { message: { content: [{ type: 'text', text: spec.text ?? `tool result ${spec.seq}` }] } }
          : {}
    events.set(spec.seq, { seq: spec.seq, type: spec.type, data })
    tokensBySeq.set(spec.seq, spec.tokens)
    if (spec.onSurface !== false) surface.push(spec.seq)
    if (spec.seq > maxSeq) maxSeq = spec.seq
  }

  for (const spec of initial) add(spec)

  const session = {
    get seq() { return maxSeq + 1 },
    surface: {
      get nodes() { return surface },
      get replaceGeneration() { return replaceGeneration },
      set replaceGeneration(v: number) { replaceGeneration = v },
    },
    eventAt: (seq: number) => events.get(seq),
  }

  return {
    session: session as unknown as Session,
    add,
    surface,
    events,
    tokensBySeq,
    bumpGeneration() { replaceGeneration += 1 },
    measure() {
      const nodes = surface.map(seq => ({ seq: seq as unknown as SessionSeq, tokens: tokensBySeq.get(seq) ?? 0 }))
      const totalTokens = nodes.reduce((sum, node) => sum + node.tokens, 0)
      return { nodes, totalTokens }
    },
  }
}

function precheckHost(opts: {
  enforce?: boolean
  ratio?: number
  strongRatio?: number
  strongRepeats?: number
  inlineTargets?: boolean
  minTokens?: number
  everySteps?: number
  window?: number
  candidateOptions?: CandidateOptions
} = {}) {
  const handlers = new Map<string, (...args: any[]) => any>()
  let guard: ((...args: any[]) => any) | undefined
  let measureCalls = 0
  let askCalls = 0
  let candidateOpts: CandidateOptions = opts.candidateOptions ?? { currentTurnCandidates: false }
  const sessions = new WeakMap<object, ReturnType<typeof makeSurfaceSession>>()

  const ctx = {
    get: (name: string) => name === 'userQuestions'
      ? {
          ask: async () => {
            askCalls += 1
            return { answers: [{ id: 'span-compaction-pressure-confirm', selected: ['确定'] }] }
          },
        }
      : undefined,
    tokenMeter: {
      measure: (session: object) => {
        measureCalls += 1
        return sessions.get(session)!.measure()
      },
    },
    llm: {
      resolveModelInfo: async () => ({ context: { contextWindow: opts.window ?? 1_000_000 } }),
    },
    tools: {
      guard: (fn: (...args: any[]) => any) => { guard = fn; return () => { guard = undefined } },
      get: (name: string) => (name === 'compact_targets' || name === 'compact' ? { name } : undefined),
    },
    on: (name: string, fn: (...args: any[]) => any) => {
      handlers.set(name, fn)
      return () => { handlers.delete(name) }
    },
  }

  const dispose = registerNudge(
    ctx as unknown as Context,
    () => ({
      enabled: true,
      enforce: opts.enforce ?? false,
      ratio: opts.ratio ?? 0.2,
      strongRatio: opts.strongRatio ?? 0.3,
      strongRepeats: opts.strongRepeats ?? 2,
      inlineTargets: opts.inlineTargets ?? false,
      minTokens: opts.minTokens ?? 100_000,
      everySteps: opts.everySteps ?? 10,
    }),
    () => candidateOpts,
  )

  function createAgent(initial: EventSpec[]) {
    const s = makeSurfaceSession(initial)
    sessions.set(s.session as unknown as object, s)
    return { agent: { session: s.session } as any, store: s }
  }

  async function step(agent: any, turn: number, stepNum: number) {
    const listener = handlers.get('agent/pre-step')!
    return listener(
      { agent, turn, step: stepNum, modelSelection: { provider: 'p', model: 'm' }, signal: new AbortController().signal },
      async () => ({ kind: 'enter', messages: [], startsRequestSeries: true }),
    )
  }

  function workResult(agent: any, name = 'read') {
    const token = Symbol(name)
    const exec = { agent, name, token }
    handlers.get('tools/execute')!(exec, () => Promise.resolve({ isError: false, value: {}, content: [] }))
    handlers.get('tools/result')!(exec, { isError: false, value: {}, content: [] })
  }

  return {
    createAgent,
    step,
    workResult,
    denied: (agent: any, name = 'read') => guard?.({ agent, name }) !== undefined,
    measureCalls: () => measureCalls,
    resetMeasureCalls: () => { measureCalls = 0 },
    askCalls: () => askCalls,
    setCandidateOptions: (next: CandidateOptions) => { candidateOpts = next },
    dispose,
  }
}

test('evaluateActionableCandidates filters checkpoints, nudges and runtime/system injections', () => {
  const s = makeSurfaceSession([
    { seq: 0, type: 'system/message', tokens: 30_000 },
    { seq: 1, type: 'user/message', tokens: 518, source: { kind: 'compact-checkpoint' } },
    { seq: 2, type: 'user/message', tokens: 12_000, source: { kind: 'compact-checkpoint' } },
    { seq: 3, type: 'user/message', tokens: 6_000, source: { kind: 'dsh-span-compaction', form: 'nudge' } },
    { seq: 4, type: 'system/message', tokens: 30_036 },
    { seq: 5, type: 'user/message', tokens: 5_419, source: { kind: 'skill-catalog' } },
    { seq: 6, type: 'user/message', tokens: 1_080, source: { kind: 'subagent-settled' } },
    { seq: 7, type: 'user/message', tokens: 1_500, source: { kind: 'user' } },
    { seq: 8, type: 'user/message', tokens: 1_200, source: { kind: 'agent-message' } },
    { seq: 9, type: 'tool/result', tokens: 8_000 },
  ])
  assert.equal(isActionableCandidateNode(s.session, 1 as unknown as SessionSeq), false)
  assert.equal(isActionableCandidateNode(s.session, 3 as unknown as SessionSeq), false)
  assert.equal(isActionableCandidateNode(s.session, 4 as unknown as SessionSeq), false)
  assert.equal(isActionableCandidateNode(s.session, 5 as unknown as SessionSeq), false)
  assert.equal(isActionableCandidateNode(s.session, 6 as unknown as SessionSeq), false)
  assert.equal(isActionableCandidateNode(s.session, 7 as unknown as SessionSeq), true)
  assert.equal(isActionableCandidateNode(s.session, 8 as unknown as SessionSeq), true)
  assert.equal(isActionableCandidateNode(s.session, 9 as unknown as SessionSeq), true)

  const baseOffers: TargetsValue = {
    targets: [
      { start: 1 as unknown as SessionSeq, end: 1 as unknown as SessionSeq, tokens: 518, nodes: 1, preview: 'checkpoint' },
      { start: 2 as unknown as SessionSeq, end: 2 as unknown as SessionSeq, tokens: 12_000, nodes: 1, preview: 'checkpoint' },
      { start: 3 as unknown as SessionSeq, end: 3 as unknown as SessionSeq, tokens: 6_000, nodes: 1, preview: 'nudge' },
      { start: 4 as unknown as SessionSeq, end: 4 as unknown as SessionSeq, tokens: 30_036, nodes: 1, preview: 'sdk' },
      { start: 5 as unknown as SessionSeq, end: 5 as unknown as SessionSeq, tokens: 5_419, nodes: 1, preview: 'skill catalog' },
      { start: 6 as unknown as SessionSeq, end: 6 as unknown as SessionSeq, tokens: 1_080, nodes: 1, preview: 'subagent settled' },
    ],
    ranges: [],
    currentTurnTargets: [],
    currentTurnRanges: [],
    totalTokens: 300_000,
    compactableTokens: 55_053,
    note: '',
  }
  const noiseOnly = evaluateActionableCandidates(s.session, baseOffers)
  assert.equal(noiseOnly.actionable, false)
  assert.equal(noiseOnly.targets.length, 0)

  const tinyTarget = evaluateActionableCandidates(s.session, {
    ...baseOffers,
    targets: [
      ...baseOffers.targets,
      { start: 7 as unknown as SessionSeq, end: 7 as unknown as SessionSeq, tokens: 1_500, nodes: 1, preview: 'small' },
    ],
  })
  assert.equal(tinyTarget.actionable, false)
  assert.equal(tinyTarget.targets.length, 1)

  const worthwhileTarget = evaluateActionableCandidates(s.session, {
    ...baseOffers,
    targets: [
      ...baseOffers.targets,
      { start: 9 as unknown as SessionSeq, end: 9 as unknown as SessionSeq, tokens: 8_000, nodes: 1, preview: 'big tool output' },
    ],
  })
  assert.equal(worthwhileTarget.actionable, true)
  assert.equal(worthwhileTarget.bestTokens, 8_000)

  // A multi-node range starting at a checkpoint still qualifies when it covers real history.
  const mixedRange = evaluateActionableCandidates(s.session, {
    ...baseOffers,
    targets: [],
    ranges: [
      { start: 1 as unknown as SessionSeq, end: 9 as unknown as SessionSeq, tokens: 65_753, nodes: 9, preview: 'checkpoint' },
    ],
  })
  assert.equal(mixedRange.actionable, true)
  assert.equal(mixedRange.bestTokens, 65_753)

  // Current-turn ranges also satisfy the gate even when earlier history is empty.
  const currentTurnOnly = evaluateActionableCandidates(s.session, {
    targets: [],
    ranges: [],
    currentTurnTargets: [],
    currentTurnRanges: [
      { start: 7 as unknown as SessionSeq, end: 9 as unknown as SessionSeq, tokens: DEFAULT_NUDGE_MIN_CANDIDATE_TOKENS, nodes: 3, preview: 'turn work' },
    ],
    totalTokens: 250_000,
    compactableTokens: 0,
    note: '',
  })
  assert.equal(currentTurnOnly.actionable, true)
})

test('interval, turn and strong reminders are suppressed with zero candidates without consuming burst or guard', async () => {
  const h = precheckHost({ enforce: true, strongRepeats: 2 })
  const { agent, store } = h.createAgent([
    { seq: 0, type: 'system/message', tokens: 40_000 },
    { seq: 1, type: 'turn/start', tokens: 0, onSurface: false },
    { seq: 2, type: 'step/start', tokens: 0, onSurface: false },
    { seq: 3, type: 'user/message', tokens: 180_000, source: { kind: 'user' } },
  ])
  try {
    // 22% (turn-start weak reminder): suppressed because turn 1 has no earlier-turn candidates.
    assert.equal((await h.step(agent, 1, 1)).messages.length, 0)
    assert.equal(h.denied(agent), false)

    // Cross strong threshold (32%) mid-turn: still suppressed, no burst consumed.
    store.add({ seq: 4, type: 'assistant/message', tokens: 100_000 })
    assert.equal((await h.step(agent, 1, 2)).messages.length, 0)
    assert.equal((await h.step(agent, 1, 3)).messages.length, 0)
    assert.equal(h.denied(agent), false)

    // Turn 2 opens: turn 1 is now earlier history (280k tokens) -> strong reminder fires with full burst and guard.
    store.add({ seq: 5, type: 'turn/start', tokens: 0, onSurface: false })
    store.add({ seq: 6, type: 'user/message', tokens: 2_000, source: { kind: 'user' } })
    const t2s1 = await h.step(agent, 2, 1)
    assert.equal(t2s1.messages.length, 1)
    assert.match(t2s1.messages[0].content[0].text, /Context pressure is high/)
    assert.equal(h.denied(agent), true, 'turn-start guard must arm once actionable candidates exist')

    // Second step still gets the second reminder of the 2-reminder burst (previous suppressed steps did not spend it).
    const t2s2 = await h.step(agent, 2, 2)
    assert.equal(t2s2.messages.length, 1)
    assert.match(t2s2.messages[0].content[0].text, /Context pressure is high/)
    // Third step cools down.
    assert.equal((await h.step(agent, 2, 3)).messages.length, 0)
  } finally { h.dispose() }
})

test('strong reminder is suppressed when earlier history only holds a bare checkpoint', async () => {
  const h = precheckHost({ enforce: true, strongRepeats: 2 })
  const { agent } = h.createAgent([
    { seq: 0, type: 'system/message', tokens: 40_000 },
    { seq: 1, type: 'user/message', tokens: 518, source: { kind: 'compact-checkpoint' } },
    { seq: 2, type: 'turn/start', tokens: 0, onSurface: false },
    { seq: 3, type: 'user/message', tokens: 270_000, source: { kind: 'user' } },
  ])
  try {
    const decision = await h.step(agent, 2, 1)
    assert.equal(decision.messages.length, 0)
    assert.equal(h.denied(agent), false)
  } finally { h.dispose() }
})

test('empty pre-check backoff skips repeated buildTargets scans in the same turn and invalidates on option toggle', async () => {
  const h = precheckHost({ strongRepeats: 2 })
  const { agent, store } = h.createAgent([
    { seq: 0, type: 'system/message', tokens: 40_000 },
    { seq: 1, type: 'turn/start', tokens: 0, onSurface: false },
    { seq: 2, type: 'step/start', tokens: 0, onSurface: false },
    { seq: 3, type: 'user/message', tokens: 100_000, source: { kind: 'user' } },
    { seq: 4, type: 'assistant/message', tokens: 60_000 },
    { seq: 5, type: 'step/end', tokens: 0, onSurface: false },
    { seq: 6, type: 'step/start', tokens: 0, onSurface: false },
    { seq: 7, type: 'assistant/message', tokens: 60_000 },
    { seq: 8, type: 'step/end', tokens: 0, onSurface: false },
    { seq: 9, type: 'step/start', tokens: 0, onSurface: false },
    { seq: 10, type: 'assistant/message', tokens: 60_000 },
    { seq: 11, type: 'step/end', tokens: 0, onSurface: false },
    { seq: 12, type: 'step/start', tokens: 0, onSurface: false },
    { seq: 13, type: 'assistant/message', tokens: 10_000 },
    { seq: 14, type: 'step/end', tokens: 0, onSurface: false },
    { seq: 15, type: 'step/start', tokens: 0, onSurface: false },
  ])
  try {
    h.resetMeasureCalls()
    // First check runs evaluateNudge (1 measure) + buildTargets (1 measure) = 2 measures, then caches empty.
    assert.equal((await h.step(agent, 1, 5)).messages.length, 0)
    assert.equal(h.measureCalls(), 2)

    // Subsequent step in the same turn with currentTurnCandidates=false hits the O(1) backoff cache (only 1 measure for pressure).
    h.resetMeasureCalls()
    assert.equal((await h.step(agent, 1, 6)).messages.length, 0)
    assert.equal(h.measureCalls(), 1)

    // Toggling currentTurnCandidates=true mid-turn invalidates the backoff cache and finds the completed earlier step.
    h.setCandidateOptions({ currentTurnCandidates: true, currentTurnRetainSteps: 2 })
    const withCurrentTurn = await h.step(agent, 1, 7)
    assert.equal(withCurrentTurn.messages.length, 1)
    assert.match(withCurrentTurn.messages[0].content[0].text, /Context pressure is high/)
    void store
  } finally { h.dispose() }
})

test('user confirmation escalation is skipped when actionable candidates disappear', async () => {
  const h = precheckHost({ strongRepeats: 1 })
  const { agent, store } = h.createAgent([
    { seq: 0, type: 'system/message', tokens: 40_000 },
    { seq: 1, type: 'user/message', tokens: 150_000, source: { kind: 'user' } },
    { seq: 2, type: 'turn/start', tokens: 0, onSurface: false },
    { seq: 3, type: 'user/message', tokens: 150_000, source: { kind: 'user' } },
  ])
  try {
    // Step 1 emits the 1 strong reminder (exhausting burst and arming escalation).
    assert.equal((await h.step(agent, 2, 1)).messages.length, 1)
    h.workResult(agent, 'read')
    // Simulate earlier history being replaced by a tiny checkpoint before next step, while current turn stays high.
    store.surface.splice(1, 1)
    store.add({ seq: 4, type: 'user/message', tokens: 500, source: { kind: 'compact-checkpoint' }, onSurface: false })
    store.surface.splice(1, 0, 4)
    store.add({ seq: 5, type: 'assistant/message', tokens: 150_000 })
    store.bumpGeneration()

    const decision = await h.step(agent, 2, 2)
    assert.equal(h.askCalls(), 0, 'proactive user prompt must not fire without actionable candidates')
    assert.equal(decision.messages.length, 0)
  } finally { h.dispose() }
})

test('pre-check failure never interrupts a step', async () => {
  const h = precheckHost({ strongRepeats: 2 })
  const { agent, store } = h.createAgent([
    { seq: 0, type: 'system/message', tokens: 40_000 },
    { seq: 1, type: 'user/message', tokens: 300_000, source: { kind: 'user' } },
  ])
  store.session.eventAt = () => { throw new Error('corrupt event store') }
  try {
    const decision = await h.step(agent, 1, 1)
    assert.equal(decision.kind, 'enter')
    assert.equal(decision.messages.length, 0)
  } finally { h.dispose() }
})

test('inlineTargets injects snapshot on first strong reminder only, omits duplicate on second, then escalates to user', async () => {
  const h = precheckHost({ inlineTargets: true, strongRatio: 0.25, strongRepeats: 2 })
  const { agent } = h.createAgent([
    { seq: 0, type: 'system/message', tokens: 40_000 },
    { seq: 1, type: 'user/message', tokens: 600, source: { kind: 'compact-checkpoint' }, text: 'Old checkpoint' },
    { seq: 2, type: 'user/message', tokens: 5_419, source: { kind: 'skill-catalog' }, text: '<system-reminder> available skills' },
    { seq: 3, type: 'user/message', tokens: 80_000, source: { kind: 'user' }, text: 'Start of completed task 1' },
    { seq: 4, type: 'assistant/message', tokens: 120_000, text: 'Final summary of completed task 1' },
    { seq: 5, type: 'turn/start', tokens: 0, onSurface: false },
    { seq: 6, type: 'user/message', tokens: 60_000, source: { kind: 'user' }, text: 'Begin task 2' },
  ])
  try {
    // Step 1 (1st strong reminder in 2-repeat burst): includes inline candidate snapshot
    // and counts only actionable tokens (80,000 + 120,000 = 200,000, excluding checkpoint & skill-catalog).
    const first = await h.step(agent, 2, 1)
    assert.equal(first.messages.length, 1)
    assert.equal(first.messages[0].source.inlineTargets, true)
    const firstText = first.messages[0].content[0].text
    assert.match(firstText, /Up to 200,000 tokens of completed earlier turns/)
    assert.match(firstText, /pre-checked by the plugin/)
    const match = firstText.match(/<span-compaction-candidates>([\s\S]*?)<\/span-compaction-candidates>/)
    assert.ok(match, 'first strong reminder must embed inline candidate JSON')
    const snapshot = JSON.parse(match![1]!)
    assert.equal(snapshot.candidates[0].kind, 'range')
    assert.equal(snapshot.candidates[0].scope, 'earlier_turns')
    assert.equal(snapshot.candidates[0].start, 1)
    assert.equal(snapshot.candidates[0].end, 4)
    // Start node is a compact-checkpoint so startPreview is omitted by source allowlist,
    // while end node is an assistant reply so endPreview is shown.
    assert.equal('startPreview' in snapshot.candidates[0], false)
    assert.equal(snapshot.candidates[0].endPreview, 'Final summary of completed task 1')
    // Bare checkpoint node 1 and skill-catalog node 2 must not appear as standalone target candidates.
    assert.ok(snapshot.candidates.every((c: any) => !(c.kind === 'target' && (c.start === 1 || c.start === 2))))

    // Step 2 (2nd strong reminder in default 2-repeat burst): concise follow-up without duplicate JSON.
    const second = await h.step(agent, 2, 2)
    assert.equal(second.messages.length, 1)
    assert.equal(second.messages[0].source.inlineTargets, undefined)
    const secondText = second.messages[0].content[0].text
    assert.match(secondText, /already provided earlier in this reminder burst/)
    assert.doesNotMatch(secondText, /<span-compaction-candidates>/)

    // Model ignores both strong reminders and performs ordinary work -> Step 3 asks the user.
    h.workResult(agent, 'read')
    const third = await h.step(agent, 2, 3)
    assert.equal(h.askCalls(), 1)
    assert.equal(third.messages.length, 1)
    assert.equal(third.messages[0].source.kind, 'user')
  } finally { h.dispose() }
})

test('inlineTargets also covers turn-start reminders between ratio and strongRatio, quotes agent-message previews, and skips interval reminders', async () => {
  const h = precheckHost({ inlineTargets: true, ratio: 0.2, strongRatio: 0.3, everySteps: 2 })
  const { agent, store } = h.createAgent([
    { seq: 0, type: 'system/message', tokens: 40_000 },
    { seq: 1, type: 'user/message', tokens: 80_000, source: { kind: 'agent-message' }, text: 'Parent task handoff request' },
    { seq: 2, type: 'assistant/message', tokens: 100_000, text: 'Prior task completed reply' },
    { seq: 3, type: 'turn/start', tokens: 0, onSurface: false },
    { seq: 4, type: 'user/message', tokens: 5_000, source: { kind: 'agent-message' }, text: 'New task in 22.5% range' },
  ])
  try {
    // 22.5% on turn start -> turn reminder WITH inline candidate snapshot.
    const turnMsg = await h.step(agent, 2, 1)
    assert.equal(turnMsg.messages.length, 1)
    assert.equal(turnMsg.messages[0].source.inlineTargets, true)
    const turnText = turnMsg.messages[0].content[0].text
    assert.match(turnText, /A new task starts while context is still large/)
    assert.match(turnText, /<span-compaction-candidates>/)
    const match = turnText.match(/<span-compaction-candidates>([\s\S]*?)<\/span-compaction-candidates>/)
    assert.ok(match)
    const snapshot = JSON.parse(match![1]!)
    assert.equal(snapshot.candidates[0].startPreview, 'Parent task handoff request')
    assert.equal(snapshot.candidates[0].endPreview, 'Prior task completed reply')
    assert.equal(snapshot.candidates[0].scope, 'earlier_turns')

    // Later interval reminder at 24% -> plain interval reminder WITHOUT inline snapshot.
    await h.step(agent, 2, 2)
    store.add({ seq: 5, type: 'assistant/message', tokens: 15_000, text: 'Mid-turn work' })
    const intervalMsg = await h.step(agent, 2, 3)
    assert.equal(intervalMsg.messages.length, 1)
    assert.equal(intervalMsg.messages[0].source.inlineTargets, undefined)
    assert.doesNotMatch(intervalMsg.messages[0].content[0].text, /<span-compaction-candidates>/)
  } finally { h.dispose() }
})

test('evaluateActionableCandidates counts only actionable node tokens inside ranges when measuredNodes are provided', () => {
  const s = makeSurfaceSession([
    { seq: 1, type: 'user/message', tokens: 12_000, source: { kind: 'compact-checkpoint' }, text: 'Large checkpoint' },
    { seq: 2, type: 'user/message', tokens: 50, source: { kind: 'user' }, text: 'tiny follow-up' },
    { seq: 3, type: 'tool/result', tokens: 6_000, text: 'substantial tool result' },
  ])
  const measured = s.measure().nodes
  const checkpointDominated = evaluateActionableCandidates(
    s.session,
    {
      targets: [],
      ranges: [{ start: 1 as unknown as SessionSeq, end: 2 as unknown as SessionSeq, tokens: 12_050, nodes: 2, preview: 'checkpoint' }],
      currentTurnTargets: [],
      currentTurnRanges: [],
      totalTokens: 250_000,
      compactableTokens: 12_050,
      note: '',
    },
    DEFAULT_NUDGE_MIN_CANDIDATE_TOKENS,
    measured,
  )
  assert.equal(checkpointDominated.actionable, false)
  assert.equal(checkpointDominated.ranges.length, 0)
  assert.equal(checkpointDominated.bestTokens, 0)

  const mixedWithRealHistory = evaluateActionableCandidates(
    s.session,
    {
      targets: [],
      ranges: [{ start: 1 as unknown as SessionSeq, end: 3 as unknown as SessionSeq, tokens: 18_050, nodes: 3, preview: 'checkpoint' }],
      currentTurnTargets: [],
      currentTurnRanges: [],
      totalTokens: 250_000,
      compactableTokens: 18_050,
      note: '',
    },
    DEFAULT_NUDGE_MIN_CANDIDATE_TOKENS,
    measured,
  )
  assert.equal(mixedWithRealHistory.actionable, true)
  assert.equal(mixedWithRealHistory.ranges.length, 1)
  assert.equal(mixedWithRealHistory.bestTokens, 6_050)
  assert.equal(mixedWithRealHistory.earlierTurnsOnly, true)
})

test('conversational DSH 0.4 user/message source kinds are allowed by both precheck and inline previews', () => {
  const kinds = ['team-message', 'user-question-reply', 'schedule', 'goal'] as const
  const s = makeSurfaceSession(
    kinds.map((kind, index) => ({
      seq: index + 1,
      type: 'user/message',
      tokens: 6_000,
      source: { kind },
      text: `Message from ${kind}`,
    })),
  )
  const offers: TargetsValue = {
    targets: kinds.map((_, index) => ({
      start: (index + 1) as unknown as SessionSeq,
      end: (index + 1) as unknown as SessionSeq,
      tokens: 6_000,
      nodes: 1,
      preview: `preview ${index}`,
    })),
    ranges: [],
    currentTurnTargets: [],
    currentTurnRanges: [],
    totalTokens: 250_000,
    compactableTokens: 24_000,
    note: '',
  }
  for (let i = 0; i < kinds.length; i += 1) {
    const seq = (i + 1) as unknown as SessionSeq
    assert.equal(isActionableCandidateNode(s.session, seq), true, `${kinds[i]} must be actionable`)
    assert.equal(previewInlineTarget(s.session, seq), `Message from ${kinds[i]}`, `${kinds[i]} must be previewable`)
  }
  const summary = evaluateActionableCandidates(s.session, offers, DEFAULT_NUDGE_MIN_CANDIDATE_TOKENS, s.measure().nodes)
  assert.equal(summary.actionable, true)
  assert.equal(summary.targets.length, kinds.length)
  assert.equal(summary.bestTokens, 24_000)

  const payloadRaw = inlineTargetPayload(
    {
      ranges: summary.ranges,
      targets: summary.targets,
      currentTurnRanges: summary.currentTurnRanges,
      currentTurnTargets: summary.currentTurnTargets,
      totalTokens: offers.totalTokens,
      compactableTokens: offers.compactableTokens,
    },
    5,
    4096,
    seq => previewInlineTarget(s.session, seq as unknown as SessionSeq),
  )
  assert.ok(payloadRaw)
  const payload = JSON.parse(payloadRaw!)
  assert.equal(payload.candidates.length, kinds.length)
  assert.deepEqual(payload.candidates.map((c: any) => c.preview), kinds.map(kind => `Message from ${kind}`))
})
