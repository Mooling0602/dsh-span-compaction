/**
 * Checks the model-driven compaction features: the nudge decision, the
 * one-shot model summary injection, and the target list builder.
 * Run with `node test/features.test.ts`.
 */

import assert from 'node:assert/strict'
import {
  boundInlinePreview,
  buildReminder,
  buildStrongReminder,
  buildTurnReminder,
  DEFAULT_NUDGE_STRONG_REPEATS,
  inlineTargetPayload,
  MAX_INLINE_PREVIEW_CHARS,
  nextStepCounter,
  nudgeConfigForWindow,
  nudgePressure,
  nudgeWindowRulesSchema,
  serializeInlinePayload,
} from '../src/nudge.ts'
import type { NudgeConfig, NudgeState } from '../src/nudge.ts'
import { planRangeBlocks } from '../src/compress-tool.ts'

let passed = 0
function test(name: string, body: () => void) {
  try {
    body()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    console.error(`FAIL ${name}\n${(error as Error).stack}`)
    process.exitCode = 1
  }
}
async function atest(name: string, body: () => Promise<void>) {
  try {
    await body()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    console.error(`FAIL ${name}\n${(error as Error).stack}`)
    process.exitCode = 1
  }
}

const cfg = (over: Partial<Required<NudgeConfig>> = {}): Required<NudgeConfig> => ({
  enabled: true,
  enforce: true,
  ratio: 0.7,
  strongRatio: 0.25,
  minTokens: 50_000,
  everySteps: 8,
  strongRepeats: 3,
  inlineTargets: false,
  windowRules: [],
  ...over,
})

test('strong repeat default is three and window rules preserve its configured value', () => {
  assert.equal(DEFAULT_NUDGE_STRONG_REPEATS, 3)
  const config = cfg({ strongRepeats: 10, windowRules: [{ maxWindowTokens: 1000, ratio: 0.2, strongRatio: 0.5, minTokens: 0 }] })
  assert.equal(nudgeConfigForWindow(config, 1000).strongRepeats, 10)
})

test('inline candidate payload escapes markup, prioritizes earlier history, includes scope and previews, and respects byte budget', () => {
  const emoji = '🚀'.repeat(MAX_INLINE_PREVIEW_CHARS + 10)
  const bounded = boundInlinePreview(`  hello\u0000\nworld  ${emoji}`)
  assert.equal(Array.from(bounded).length, MAX_INLINE_PREVIEW_CHARS)
  assert.equal(bounded.includes('\u0000'), false)

  const escaped = serializeInlinePayload({ text: '</span-compaction-candidates>&\u2028\u2029' })
  assert.equal(escaped.includes('</span-compaction-candidates>'), false)
  assert.match(escaped, /\\u003c\/span-compaction-candidates\\u003e\\u0026\\u2028\\u2029/)

  const raw = inlineTargetPayload(
    {
      ranges: [{ start: 10, end: 50, tokens: 120_000, nodes: 18 }],
      currentTurnRanges: [{ start: 60, end: 80, tokens: 40_000, nodes: 6 }],
      targets: [{ start: 12, end: 12, tokens: 8_000, nodes: 1 }],
      currentTurnTargets: [],
      totalTokens: 310_000,
      compactableTokens: 120_000,
    },
    5,
    4096,
    seq => ({ 10: 'Start of turn 1', 50: 'Final reply of turn 1', 60: 'Step 1', 80: 'Step 4', 12: 'Single node' }[seq]),
  )
  assert.ok(raw)
  const parsed = JSON.parse(raw!)
  assert.match(parsed.note, /pre-checked by the plugin/)
  assert.equal(parsed.candidates.length, 3)
  assert.deepEqual(parsed.candidates[0], {
    kind: 'range',
    scope: 'earlier_turns',
    start: 10,
    end: 50,
    tokens: 120_000,
    nodes: 18,
    estimatedCheckpointTokens: 12_000,
    estimatedNetTokensSaved: 108_000,
    startPreview: 'Start of turn 1',
    endPreview: 'Final reply of turn 1',
  })
  // Earlier-turn spans stay ahead of current-turn spans even though the
  // current-turn range is larger than the earlier single node.
  assert.equal(parsed.candidates[1].scope, 'earlier_turns')
  assert.equal(parsed.candidates[1].preview, 'Single node')
  assert.equal('startPreview' in parsed.candidates[1], false)
  assert.equal(parsed.candidates[2].scope, 'current_turn')
  assert.equal(parsed.candidates[2].startPreview, 'Step 1')
  assert.equal(parsed.candidates[2].endPreview, 'Step 4')

  const tight = inlineTargetPayload(
    {
      ranges: [{ start: 10, end: 50, tokens: 120_000, nodes: 18 }],
      currentTurnRanges: [],
      targets: [{ start: 12, end: 12, tokens: 8_000, nodes: 1 }],
      currentTurnTargets: [],
      totalTokens: 310_000,
      compactableTokens: 120_000,
    },
    5,
    460,
    () => 'x'.repeat(200),
  )
  assert.ok(tight)
  assert.ok(new TextEncoder().encode(tight!).length <= 460)

  const strongInline = buildStrongReminder(
    { tokens: 300_000, window: 1_000_000, ratio: 0.2 },
    { inlineTargets: raw, actionableTokens: 120_000, earlierTurnsOnly: true },
  )
  assert.match(strongInline, /Up to 120,000 tokens of completed earlier turns/)
  assert.match(strongInline, /pre-checked by the plugin/)
  assert.match(strongInline, /<span-compaction-candidates>/)

  const strongFollowUp = buildStrongReminder(
    { tokens: 305_000, window: 1_000_000, ratio: 0.2 },
    { inlineFollowUp: true },
  )
  assert.match(strongFollowUp, /already provided earlier in this reminder burst/)
  assert.doesNotMatch(strongFollowUp, /<span-compaction-candidates>/)

  const turnInline = buildTurnReminder(
    { tokens: 220_000, window: 1_000_000, ratio: 0.2 },
    { inlineTargets: raw, actionableTokens: 120_000, earlierTurnsOnly: true },
  )
  assert.match(turnInline, /Up to 120,000 tokens of completed earlier turns/)
  assert.match(turnInline, /<span-compaction-candidates>/)
})

test('window rules validate all fields and reject duplicates or inverted thresholds', () => {
  const rule = { maxWindowTokens: 1000, ratio: 0.2, strongRatio: 0.5, minTokens: 0 }
  assert.deepEqual(nudgeWindowRulesSchema(undefined), [])
  assert.deepEqual(nudgeWindowRulesSchema([rule]), [rule])
  for (const invalid of [
    [rule, rule], [{ ...rule, strongRatio: 0.1 }], [{ ...rule, maxWindowTokens: 0 }],
    [{ ...rule, maxWindowTokens: 1.5 }], [{ ...rule, minTokens: -1 }],
    [{ ...rule, minTokens: 0.5 }], [{ ...rule, ratio: 0 }],
    [{ ...rule, strongRatio: 1.1 }], [{ ...rule, ratio: NaN }],
    [{ ...rule, minTokens: undefined }],
  ]) assert.throws(() => nudgeWindowRulesSchema(invalid))
})

test('window selection uses the nearest rule within ten percent and preserves global fallback', () => {
  const small = { maxWindowTokens: 1000, ratio: 0.3, strongRatio: 0.4, minTokens: 100 }
  const large = { maxWindowTokens: 2000, ratio: 0.6, strongRatio: 0.8, minTokens: 200 }
  const config = cfg({ windowRules: [large, small] })
  assert.equal(nudgeConfigForWindow(config, 1000).ratio, 0.3)
  assert.equal(nudgeConfigForWindow(config, 1001).ratio, 0.3)
  assert.equal(nudgeConfigForWindow(config, 2000).minTokens, 200)
  for (const window of [undefined, 0, -1, NaN, Infinity, 1101, 2201]) {
    assert.equal(nudgeConfigForWindow(config, window), config)
  }
  for (const window of [900, 1100]) assert.equal(nudgeConfigForWindow(config, window).ratio, 0.3)
  assert.equal(nudgeConfigForWindow(config, 899), config)
  assert.equal(nudgeConfigForWindow(config, 2200).ratio, 0.6)
  const nearby = { ...large, maxWindowTokens: 1200 }
  for (const rules of [[small, nearby], [nearby, small]]) {
    const overlapping = cfg({ windowRules: rules })
    assert.equal(nudgeConfigForWindow(overlapping, 1090).ratio, 0.3)
    assert.equal(nudgeConfigForWindow(overlapping, 1100).ratio, 0.6)
    assert.equal(nudgeConfigForWindow(overlapping, 1110).ratio, 0.6)
  }
  const terra = cfg({ windowRules: [{ ...small, maxWindowTokens: 512_000 }] })
  assert.equal(nudgeConfigForWindow(terra, 475_000).ratio, 0.3)
  const binary = cfg({ windowRules: [{ ...small, maxWindowTokens: 524_288 }] })
  assert.equal(nudgeConfigForWindow(binary, 475_000).ratio, 0.3)
  assert.equal(nudgePressure(299, 1000, 1, undefined, nudgeConfigForWindow(config, 1000)).nudge, false)
  assert.equal(nudgePressure(300, 1000, 1, undefined, nudgeConfigForWindow(config, 1000)).reason, 'interval')
  assert.equal(nudgePressure(400, 1000, 1, undefined, nudgeConfigForWindow(config, 1000)).reason, 'strong')
})

test('nudge stays silent below the absolute token floor', () => {
  const r = nudgePressure(10_000, 100_000, 5, undefined, cfg())
  assert.equal(r.nudge, false)
  assert.equal(r.state, undefined)
})

test('nudge stays silent below the window ratio', () => {
  const r = nudgePressure(60_000, 100_000, 5, undefined, cfg())
  assert.equal(r.nudge, false)
})

test('nudge fires above the ratio with no prior state', () => {
  const r = nudgePressure(80_000, 100_000, 5, undefined, cfg())
  assert.equal(r.nudge, true)
  assert.deepEqual(r.state, { lastStep: 5, lastTokens: 80_000 })
})

test('nudge respects the step frequency limit', () => {
  const state: NudgeState = { lastStep: 4, lastTokens: 80_000 }
  assert.equal(nudgePressure(90_000, 100_000, 8, state, cfg(), { strongEnabled: false }).nudge, false)
  assert.equal(nudgePressure(90_000, 100_000, 12, state, cfg(), { strongEnabled: false }).nudge, true)
})

test('nudge repeats by actual cost after the step interval without new growth', () => {
  const state: NudgeState = { lastStep: 1, lastTokens: 80_000 }
  assert.equal(nudgePressure(80_500, 100_000, 20, state, cfg(), { strongEnabled: false }).nudge, true)
  assert.equal(nudgePressure(80_500, 100_000, 8, state, cfg(), { strongEnabled: false }).nudge, false)
})

test('unknown window falls back to twice the token floor', () => {
  assert.equal(nudgePressure(60_000, undefined, 3, undefined, cfg()).nudge, false)
  assert.equal(nudgePressure(120_000, undefined, 3, undefined, cfg()).nudge, true)
})

test('the step counter keeps counting across turn boundaries', () => {
  // A turn reports steps 1..3, the next turn starts over at 1. The counter the
  // reminder compares against must not restart with it.
  let counter: number | undefined
  const seen: number[] = []
  for (const turn of [1, 2]) {
    for (let step = 1; step <= 3; step += 1) {
      counter = nextStepCounter(counter)
      seen.push(counter)
    }
    assert.equal(turn >= 1, true)
  }
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6])
})

test('a reminder after a turn boundary is measured on the counter, not the turn step', () => {
  const state: NudgeState = { lastStep: 3, lastTokens: 80_000 }
  // The event's own step restarts at 1, which would make the interval negative.
  assert.equal(nudgePressure(90_000, 100_000, 1, state, cfg(), { strongEnabled: false }).nudge, false)
  // The monotonic counter reports the real interval, so the reminder fires.
  assert.equal(nudgePressure(90_000, 100_000, 6, state, cfg({ everySteps: 3 }), { strongEnabled: false }).nudge, true)
})

// --- engine one-shot model summary injection ---

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let Engine: any = null
try {
  Engine = (await import('../src/engine.ts')).default
} catch (error) {
  console.log(`skip engine summary checks: ${(error as Error).message}`)
}

if (Engine !== null) {
  function engineStub() {
    const engine = Object.create(Engine.prototype)
    engine.ctx = { logger: { info: () => {} } }
    return engine
  }

  await atest('compactRangeWithSummary binds a per-call summarize closure without shared state', async () => {
    const { BasicCompactionEngine } = await import('@deepseek-ai/dsh-compaction-basic')
    const engine = engineStub()
    const agent = { session: { id: 's1' } }
    const original = BasicCompactionEngine.prototype.compactRegion
    let captured: unknown
    BasicCompactionEngine.prototype.compactRegion = async function (this: any, _start, _end, owner) {
      assert.notEqual(this, engine)
      assert.equal(Object.getPrototypeOf(this), engine)
      assert.equal(Object.prototype.propertyIsEnumerable.call(this, 'summarize'), false)
      captured = await this.summarize({ messages: [] }, owner, undefined)
      return {} as never
    }
    try {
      await engine.compactRangeWithSummary(1, 2, agent, 'crystallized summary')
    } finally {
      BasicCompactionEngine.prototype.compactRegion = original
    }
    const result = captured as { summary: Array<{ text: string }>; provider: string; model: string; llmStreamCall?: unknown }
    assert.equal(result.summary[0]?.text, 'crystallized summary')
    assert.equal(result.provider, 'model')
    assert.equal(result.model, 'model-authored')
    assert.equal(result.llmStreamCall, undefined)
    assert.equal('modelSummaries' in engine, false)
  })

  await atest('stock summarize path stays untouched without any queued model summary', async () => {
    const engine = engineStub()
    const agent = { session: { id: 's2' } }
    let threw = false
    try {
      await (engine as any).summarize({ messages: [] }, agent, undefined)
    } catch {
      // A bare stub has no real parent dependencies; the stock fallback is
      // expected to throw here rather than returning any phantom summary.
      threw = true
    }
    assert.equal(threw, true)
  })
}

test('the reminder quotes the reading instead of a vague warning', () => {
  const text = buildReminder({ tokens: 212_043, window: 1_048_576, ratio: 0.2 })
  assert.match(text, /212,043 priced tokens/)
  assert.match(text, /about 20% of the 1,048,576-token window/)
  assert.match(text, /reminder ratio 20%/)
})

test('the reminder says the target list is not the limit of what may be compacted', () => {
  const text = buildReminder({ tokens: 1, window: undefined, ratio: 0.2 })
  assert.match(text, /candidates with earlier turns first/)
  assert.match(text, /separate ranges and nodes are not the limit/)
  assert.match(text, /ONE large, contiguous, completed block/)
  assert.match(text, /model window unknown/)
})

test('the interval reminder compacts at a safe pause instead of waiting for the end', () => {
  const text = buildReminder({ tokens: 1, window: 2, ratio: 0.2 })
  assert.match(text, /Compact at a safe pause rather than waiting for the task to end/)
  assert.match(text, /If compacting now would interrupt the current work, defer/)
  assert.match(text, /revisit at the next safe pause and before sending your final reply/)
  assert.match(text, /Make one attempt with normal approval/)
  assert.match(text, /if declined, send the final reply without asking again/)
  assert.match(text, /Older finished turns are fair game even while the task continues/)
  assert.match(text, /earlier finished stages of the current turn may also be considered when the tool exposes them/)
  assert.match(text, /Keep out: the current request and unfinished work/)
  assert.doesNotMatch(text, /Keep out: the current turn/)
  assert.match(text, /old checkpoints are summaries, not guarantees of compactness/i)
  assert.match(text, /large checkpoint.*valid recompression target/i)
  assert.match(text, /Only small injected reminders can be skipped/)
  assert.doesNotMatch(text, /Compact now, in this turn/)
})

test('the strong reminder prioritizes a safe attempt after the current edit', () => {
  const text = buildStrongReminder({ tokens: 1, window: 2, ratio: 0.2 })
  assert.match(text, /Prioritize a compaction attempt now/)
  assert.match(text, /finish the current edit to a coherent state, then check for a safe range before starting another edit or other work/)
  assert.match(text, /If you are not editing a file, check now/)
  assert.match(text, /Call compact_targets, then call compact/)
  assert.match(text, /Candidate suggestions are not proof of safety/)
  assert.match(text, /Never guess sequence numbers/)
  assert.match(text, /unanswered questions, pending decisions/)
  assert.match(text, /Keep the current request, unresolved work/)
  assert.doesNotMatch(text, /compact the current task/)
  assert.match(text, /continue the task normally and revisit at a later safe pause/)
  assert.match(text, /If the user declined compaction or asked you not to retry/)
  assert.match(text, /Use normal approval when required/)
  assert.match(text, /large old checkpoint is a valid recompression target/i)
})

test('the turn reminder compacts before the new task starts', () => {
  const text = buildTurnReminder({ tokens: 1, window: 2, ratio: 0.2 })
  assert.match(text, /A new task starts while context is still large/)
  assert.match(text, /Before you begin/)
  assert.match(text, /Keep the current request, unfinished work/)
  assert.match(text, /start the task normally/)
  assert.match(text, /Old checkpoints are not automatically compact/i)
})

test('a new turn above the threshold nudges without waiting for the step interval', () => {
  const state = { lastStep: 100, lastTokens: 90_000 }
  const r = nudgePressure(90_000, 100_000, 101, state, cfg({ ratio: 0.5, strongRatio: 0.95 }), { turnStart: true })
  assert.equal(r.nudge, true)
  assert.equal(r.reason, 'turn')
  assert.deepEqual(r.state, { lastStep: 101, lastTokens: 90_000 })
})

test('a turn start above the strong threshold opens with the strong cadence', () => {
  const state = { lastStep: 100, lastTokens: 90_000 }
  const r = nudgePressure(80_000, 100_000, 101, state, cfg({ ratio: 0.2, strongRatio: 0.75 }), { turnStart: true })
  assert.equal(r.nudge, true)
  assert.equal(r.reason, 'strong')
})

test('the strong threshold nudges on every step', () => {
  const state = { lastStep: 100, lastTokens: 90_000 }
  const r = nudgePressure(80_000, 100_000, 101, state, cfg({ ratio: 0.2, strongRatio: 0.75 }))
  assert.equal(r.nudge, true)
  assert.equal(r.reason, 'strong')
})

test('below the strong threshold the same step waits for the interval', () => {
  const state = { lastStep: 100, lastTokens: 90_000 }
  const r = nudgePressure(80_000, 100_000, 101, state, cfg({ ratio: 0.2, strongRatio: 0.9 }))
  assert.equal(r.nudge, false)
  assert.equal(r.reason, undefined)
})

test('a declined compaction pauses only the current turn strong cadence', () => {
  const state = { lastStep: 100, lastTokens: 70_000 }
  const paused = nudgePressure(80_000, 100_000, 101, state, cfg({ ratio: 0.2, strongRatio: 0.75 }), { strongEnabled: false })
  assert.equal(paused.nudge, false)
  const resumed = nudgePressure(80_000, 100_000, 102, state, cfg({ ratio: 0.2, strongRatio: 0.75 }), { strongEnabled: true })
  assert.equal(resumed.nudge, true)
  assert.equal(resumed.reason, 'strong')
})

test('the turn-start reminder survives a declined compaction', () => {
  const state = { lastStep: 100, lastTokens: 70_000 }
  const r = nudgePressure(80_000, 100_000, 101, state, cfg({ ratio: 0.2, strongRatio: 0.75 }), { strongEnabled: false, turnStart: true })
  assert.equal(r.nudge, true)
  assert.equal(r.reason, 'turn')
})

test('an interval reminder still follows while strong is paused', () => {
  const state = { lastStep: 100, lastTokens: 70_000 }
  const ready = nudgePressure(90_000, 100_000, 110, state, cfg({ ratio: 0.2, strongRatio: 0.75, everySteps: 5 }), { strongEnabled: false })
  assert.equal(ready.nudge, true)
  assert.equal(ready.reason, 'interval')
})

test('the strong cadence needs a known window', () => {
  const state = { lastStep: 1, lastTokens: 90_000 }
  const r = nudgePressure(120_000, undefined, 2, state, cfg({ ratio: 0.2, strongRatio: 0.25, minTokens: 50_000 }))
  assert.equal(r.nudge, false)
})

test('ranges split monotonic history into seq intervals', () => {
  const seqs = Array.from({ length: 20 }, (_, index) => 100 + index)
  const nodes = seqs.map(seq => ({ seq, tokens: 1_000 }))
  const canStart = seqs.map((_, index) => index).slice(1)
  const canEnd = Uint8Array.from(seqs.map((_, index) => index === 0 ? 0 : 1))
  const mass = (from: number, to: number) => (to - from + 1) * 1_000
  const blocks = planRangeBlocks(nodes, canStart, canEnd, seqs.length - 1, 19_000, mass)
  assert.ok(blocks.length > 0)
  for (const block of blocks) assert.ok(seqs[block.from]! <= seqs[block.to]!)
  assert.equal(blocks[0]!.from, 1)
  assert.equal(blocks[blocks.length - 1]!.to, seqs.length - 1)
})

test('a checkpoint with a newer seq can start a surface-order range', () => {
  const seqs = [8884, 9107, 8737, 8741, 8750, 8760, 8770, 8780, 8790, 8800]
  const nodes = seqs.map(seq => ({ seq, tokens: 1_000 }))
  const canStart = seqs.map((_, index) => index).slice(1)
  const canEnd = Uint8Array.from(seqs.map((_, index) => index === 0 ? 0 : 1))
  const mass = (from: number, to: number) => (to - from + 1) * 1_000
  const blocks = planRangeBlocks(nodes, canStart, canEnd, seqs.length - 1, 9_000, mass)
  assert.ok(blocks.length > 0)
  assert.equal(blocks[0]!.from, 1)
  assert.ok(seqs[blocks[0]!.from]! > seqs[blocks[0]!.to]!)
  assert.equal(blocks.at(-1)!.to, seqs.length - 1)
})

console.log(`\n${passed} checks passed`)
