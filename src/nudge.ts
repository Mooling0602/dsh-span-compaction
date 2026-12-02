/**
 * Model-driven compaction nudge for `dsh-span-compaction`.
 *
 * When the conversation approaches the model's context window, inject a short
 * reminder into the step telling the model it may compact a chosen range with
 * its own summary via `compact_targets` / `compact`. The nudge never compacts
 * anything itself. A strong reminder at turn start briefly guards other tool
 * calls while the model checks for a safe range. This is
 * the DCP-style counterpart to the automatic engine, which stays enabled as an
 * overflow safety net.
 *
 * Three cadences share that reminder. The interval cadence is the default:
 * `nudgeRatio`, `nudgeMinTokens`, `nudgeEverySteps` and a pressure delta. The
 * turn cadence fires on the first step of a new turn so the model can compact
 * before starting the task; when that step is already above `nudgeStrongRatio`
 * it uses the strong reminder. Above `nudgeStrongRatio`, eligible steps use the
 * strong cadence subject to cooldown. A user who declines a compaction approval stops
 * the strong cadence only for the rest of that turn: the next turn still opens
 * with its reminder, and the strong cadence resumes while pressure stays high.
 *
 * @module dsh-span-compaction/nudge
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-user-approval'
import z from '@deepseek-ai/schemastery'
import { APPROVAL_TOOL } from './approval.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'loader/volatile-update'(paths: readonly (readonly string[])[]): void
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-span-compaction': {
      kind: 'dsh-span-compaction'
      form: 'nudge'
      summary: string
    }
  }
}

/** Fraction of the model context window at which the nudge starts. */
export const DEFAULT_NUDGE_RATIO = 0.2
/** Share of the window from which eligible steps use the strong cadence. */
export const DEFAULT_NUDGE_STRONG_RATIO = 0.25
/** Absolute token floor below which no nudge is emitted. */
export const DEFAULT_NUDGE_MIN_TOKENS = 100_000
/** Minimum steps between two interval nudges for one agent. */
export const DEFAULT_NUDGE_EVERY_STEPS = 10

export interface NudgeWindowRule {
  maxWindowTokens: number
  ratio: number
  strongRatio: number
  minTokens: number
}

const windowRule = z.object({
  maxWindowTokens: z.number().step(1).min(1).required(),
  ratio: z.number().min(0.01).max(1).required(),
  strongRatio: z.number().min(0.01).max(1).required(),
  minTokens: z.number().step(1).min(0).required(),
})

export const nudgeWindowRulesSchema = z.transform(z.array(windowRule).required(), rules => {
  const limits = new Set<number>()
  for (const rule of rules) {
    if (typeof rule.maxWindowTokens !== 'number' || !Number.isSafeInteger(rule.maxWindowTokens) || rule.maxWindowTokens <= 0
      || typeof rule.minTokens !== 'number' || !Number.isSafeInteger(rule.minTokens) || rule.minTokens < 0
      || typeof rule.ratio !== 'number' || !Number.isFinite(rule.ratio) || rule.ratio < 0.01 || rule.ratio > 1
      || typeof rule.strongRatio !== 'number' || !Number.isFinite(rule.strongRatio) || rule.strongRatio < rule.ratio || rule.strongRatio > 1
      || limits.has(rule.maxWindowTokens)) throw new TypeError('Invalid or duplicate nudge window rule')
    limits.add(rule.maxWindowTokens)
  }
  return rules as NudgeWindowRule[]
}).default([])

// Settings serializes schemas across the Host/Client boundary; transform
// callbacks cannot survive JSON. Keep the validator on the Host schema and
// expose only the structural array schema to settings and its clients. Reuse
// the projection: a new schema gets a new id and would change every revision.
const windowRulesProjection = z.array(windowRule)
nudgeWindowRulesSchema.toJSON = function () {
  windowRulesProjection.meta = { ...this.meta }
  return windowRulesProjection.toJSON() as ReturnType<typeof nudgeWindowRulesSchema.toJSON>
}

export interface NudgeConfig {
  enabled?: boolean
  enforce?: boolean
  ratio?: number
  strongRatio?: number
  minTokens?: number
  everySteps?: number
  windowRules?: NudgeWindowRule[]
}

type ResolvedNudgeConfig = Required<Omit<NudgeConfig, 'enforce' | 'windowRules'>> & Pick<NudgeConfig, 'enforce' | 'windowRules'>

/** Pick the nearest rule within 10% of its window, preferring the larger on ties. */
export function nudgeConfigForWindow(config: ResolvedNudgeConfig, window: number | undefined): ResolvedNudgeConfig {
  if (window === undefined || !Number.isFinite(window) || window <= 0) return config
  const rule = config.windowRules?.reduce<NudgeWindowRule | undefined>((best, candidate) => {
    const distance = Math.abs(candidate.maxWindowTokens - window)
    if (distance > candidate.maxWindowTokens / 10) return best
    if (best === undefined) return candidate
    const bestDistance = Math.abs(best.maxWindowTokens - window)
    return distance < bestDistance || (distance === bestDistance && candidate.maxWindowTokens > best.maxWindowTokens)
      ? candidate : best
  }, undefined)
  return rule === undefined ? config : { ...config, ratio: rule.ratio, strongRatio: rule.strongRatio, minTokens: rule.minTokens }
}

/** Facts the reminder quotes, so the model decides from numbers instead of vibes. */
export interface ReminderFacts {
  /** Priced token count of the session. */
  tokens: number
  /** Model context window, when the adapter reports one. */
  window?: number | undefined
  /** Ratio of the window the reminder waits for. */
  ratio: number
}

/** What brought the reminder into this step. */
export type NudgeReason = 'interval' | 'turn' | 'strong'

/** Burst controls; `strongEnabled: false` leaves the turn and interval cadences. */
export interface NudgeBurst {
  /** Whether the strong per-step cadence remains available. */
  strongEnabled?: boolean
  /** Whether this step opens a new turn. */
  turnStart?: boolean
}

/** The reading sentence every reminder variant quotes. */
function pressureReading(facts: ReminderFacts): string {
  const share = facts.window !== undefined && facts.window > 0
    ? Math.round(facts.tokens / facts.window * 100)
    : undefined
  return share === undefined
    ? `${facts.tokens.toLocaleString('en-US')} priced tokens (model window unknown, floor is twice nudgeMinTokens)`
    : `${facts.tokens.toLocaleString('en-US')} priced tokens, about ${share}% of the ${facts.window!.toLocaleString('en-US')}-token window (reminder ratio ${Math.round(facts.ratio * 100)}%)`
}

/**
 * Build the interval reminder text for one pressure reading.
 *
 * The tool descriptions already explain the rules; the reminder repeats only
 * what decides this call: how much is priced, that one large completed block
 * beats many small nodes, and that a summary longer than its range is a loss.
 *
 * @param facts - priced tokens, window and ratio at the moment of the nudge.
 * @returns the user-visible reminder message.
 */
export function buildReminder(facts: ReminderFacts): string {
  return [
    '<span-compaction-reminder>',
    `Context pressure: ${pressureReading(facts)}. Every later request pays this again.`,
    'Compact at a safe pause rather than waiting for the task to end: you write the summary, compact() replaces the range with it, and no auxiliary summarization request is sent.',
    '- A safe pause is a point where the next step does not depend on the finished history you would replace. If compacting now would interrupt the current work, defer.',
    '- If deferred, revisit at the next safe pause and before sending your final reply. Make one attempt with normal approval when older finished history holds a worthwhile range. Skip it if the user asked you not to retry; if declined, send the final reply without asking again.',
    '- compact_targets gives boundary seqs with token counts; it lists single candidate nodes, not the limit of what may be compacted.',
    '- Prefer ONE large, contiguous, completed block over many small pieces. Compare route-priced estimates of the replaced content and framed checkpoint; shadowedTokens is a heuristic count, not net saving.',
    '- Keep out: the current request and unfinished work, unanswered user questions, pending decisions, and anything still needed verbatim. Older finished turns are fair game even while the task continues; earlier finished stages of the current turn may also be considered when the tool exposes them. Checkpoints and injected reminders are already compressed.',
    '- Do not wait for a new reminder: check finished history at safe milestones so priced history stays near 10% of the window.',
    '</span-compaction-reminder>',
  ].join('\n')
}

/**
 * Build the reminder for eligible steps above the strong threshold.
 * @param facts - priced tokens, window and ratio at the moment of the nudge.
 * @returns a short strong reminder.
 */
export function buildStrongReminder(facts: ReminderFacts): string {
  return [
    '<span-compaction-reminder>',
    `Context pressure is high: ${pressureReading(facts)}.`,
    'At the start of a high-pressure turn, other tools may briefly be blocked while you check compact_targets. Its suggestions are not proof that a range is safe, nor the only possible ranges.',
    'Judge whether a worthwhile completed block is safe to replace. If so, call compact with verified boundaries and your own summary. Never guess sequence numbers. Keep the current request, unresolved work, unanswered questions, pending decisions, and anything still needed verbatim out of the range.',
    '- If no safe worthwhile range can be identified, continue the task normally and revisit at a later safe pause.',
    '- If the user declined a compaction or asked you not to retry, ignore this and reply.',
    '</span-compaction-reminder>',
  ].join('\n')
}

/**
 * Build the reminder that opens a turn already above the threshold.
 * @param facts - priced tokens, window and ratio at the moment of the nudge.
 * @returns a reminder that asks for compaction before the task starts.
 */
export function buildTurnReminder(facts: ReminderFacts): string {
  return [
    '<span-compaction-reminder>',
    `A new task starts while context is still large: ${pressureReading(facts)}.`,
    'Before you begin, check whether older history holds a worthwhile completed block: call compact_targets, then compact only if you can identify a safe range with verified boundaries. Suggestions are not proof of semantic safety; never guess sequence numbers.',
    '- Keep the current request, unfinished work and anything still in use out of the range. If the user declined a compaction or asked you not to retry, start the task normally.',
    '</span-compaction-reminder>',
  ].join('\n')
}

const nudgeConfig = z.object({
  enabled: z.boolean(),
  enforce: z.boolean(),
  ratio: z.number(),
  strongRatio: z.number(),
  minTokens: z.number().step(1).min(0),
  everySteps: z.number().step(1).min(1),
  windowRules: nudgeWindowRulesSchema,
})

/** Per-agent rate-limit state. */
export interface NudgeState {
  /** Admitted steps counted across the whole session, not per turn. */
  lastStep: number
  lastTokens: number
}

/** Turn in which a session's user declined a compaction, when there is one. */
const rejectedTurns = new WeakMap<Session, number>()
/** Turn each session is currently in, so a rejection can name its turn. */
const sessionTurns = new WeakMap<Session, number>()
/** Approval requests for the compaction tool, paired with their session. */
const pendingCompactAsks = new Map<unknown, Session>()
const states = new WeakMap<Agent, NudgeState>()
const readings = new WeakMap<Agent, NudgeState>()
/**
 * Monotonic admitted-step counter per agent.
 *
 * `agent/pre-step` reports a step number that restarts at 1 on every turn, so
 * measuring the interval between two reminders with it makes the difference
 * negative as soon as a turn boundary falls between them, and the reminder stays
 * suppressed for the rest of the session. Counting admitted steps here keeps the
 * interval meaningful.
 */
const stepsSeen = new WeakMap<Agent, number>()
/** Last turn each agent was seen in, so a new turn is recognized by its number. */
const lastTurns = new WeakMap<Agent, number>()

/**
 * Advance the admitted-step counter.
 *
 * Exported because the turn-reset behaviour it compensates for is easy to
 * reintroduce: a caller that passes the event's own `step` suppresses every
 * reminder that would follow a turn boundary.
 * @param previous - counter value seen for this agent, if any.
 * @returns the next counter value.
 */
export function nextStepCounter(previous: number | undefined): number {
  return (previous ?? 0) + 1
}

/** Advance and read this agent's admitted-step counter. */
function nextStep(agent: Agent): number {
  const step = nextStepCounter(stepsSeen.get(agent))
  stepsSeen.set(agent, step)
  return step
}

/**
 * Pure nudge decision: given a priced session and the last nudge state, decide
 * whether to emit a reminder and compute the state to record. Kept separate
 * from context I/O so it can be tested without stubbing the host.
 *
 * @param totalTokens - priced token count of the session.
 * @param window - model context window, or undefined when unknown.
 * @param step - current step number (the monotonic counter, not the turn's own step).
 * @param state - state recorded at the previous nudge, if any.
 * @param config - resolved thresholds.
 * @param burst - turn-start request and whether the strong cadence remains allowed.
 *   A turn start above the strong threshold uses the strong reminder and still
 *   ignores the step interval.
 * @returns whether to nudge, the cadence that fired, and the state to store.
 */
export function nudgePressure(
  totalTokens: number,
  window: number | undefined,
  step: number,
  state: NudgeState | undefined,
  config: ResolvedNudgeConfig,
  burst: NudgeBurst = {},
): { nudge: boolean; reason: NudgeReason | undefined; state: NudgeState | undefined; tokens: number; window: number | undefined } {
  const quiet = { nudge: false, reason: undefined, state, tokens: totalTokens, window } as const
  if (totalTokens < config.minTokens) return quiet
  if (window !== undefined && window > 0 && totalTokens < window * config.ratio) return quiet
  if (window === undefined || window <= 0) {
    if (totalTokens < config.minTokens * 2) return quiet
  }
  const next = { lastStep: step, lastTokens: totalTokens }
  const strong = burst.strongEnabled !== false && config.strongRatio > 0
    && window !== undefined && window > 0 && totalTokens >= window * config.strongRatio
  if (burst.turnStart === true) {
    return { nudge: true, reason: strong ? 'strong' : 'turn', state: next, tokens: totalTokens, window }
  }
  if (strong) return { nudge: true, reason: 'strong', state: next, tokens: totalTokens, window }
  if (state !== undefined && step - state.lastStep < config.everySteps) return quiet
  if (state !== undefined && totalTokens < state.lastTokens * 1.02) return quiet
  return { nudge: true, reason: 'interval', state: next, tokens: totalTokens, window }
}

/**
 * Resolve model info, price the session and apply the pure nudge decision.
 */
async function shouldNudge(
  ctx: Context,
  agent: Agent,
  payload: { modelSelection: Readonly<{ provider: string; model: string }>; signal: AbortSignal; step: number; turn: number },
  config: ResolvedNudgeConfig,
  turnStart: boolean,
  checked: NudgeState | undefined,
  stillEnabled: () => boolean,
): Promise<{ nudge: boolean; reason: NudgeReason | undefined; tokens: number; window: number | undefined; ratio: number }> {
  const measured = ctx.tokenMeter.measure(agent.session)
  const info = await ctx.llm.resolveModelInfo(
    payload.modelSelection.provider,
    payload.modelSelection.model,
    payload.signal,
  )
  if (payload.signal.aborted || !stillEnabled()) throw new Error('nudge cancelled')
  const effective = nudgeConfigForWindow(config, info.context?.contextWindow)
  const step = nextStep(agent)
  readings.set(agent, { lastStep: step, lastTokens: measured.totalTokens })
  const coolingDown = !turnStart && checked !== undefined
    && (step - checked.lastStep < effective.everySteps || measured.totalTokens < checked.lastTokens * 1.02)
  const previous = states.get(agent)
  const baseline = !turnStart && checked !== undefined
    && (previous === undefined || checked.lastStep >= previous.lastStep) ? checked : previous
  const decision = nudgePressure(
    measured.totalTokens,
    info.context?.contextWindow,
    step,
    baseline,
    effective,
    { strongEnabled: !coolingDown && rejectedTurns.get(agent.session) !== payload.turn, turnStart },
  )
  if (decision.state !== undefined) states.set(agent, decision.state)
  return { nudge: decision.nudge, reason: decision.reason, tokens: decision.tokens, window: decision.window, ratio: effective.ratio }
}

/**
 * Register the pre-step nudge listener and the approval audit that pauses the
 * strong cadence for the rest of the turn in which a user declined a compaction.
 * @param ctx - plugin context.
 * @param raw - plugin-level nudge configuration.
 * @returns a disposer that removes both listeners.
 */
export function registerNudge(ctx: Context, raw: NudgeConfig | (() => NudgeConfig) = {}): () => void {
  // A settled attempt is released only at the next step, after the entire tool
  // batch has finished. Otherwise a concurrent call could slip past the guard.
  let locks = new WeakMap<Agent, { turn: number; settled: boolean }>()
  // A lookup cannot determine semantic safety. Cool down repeated reminders
  // until both the step interval and pressure growth justify another check.
  const checked = new WeakMap<Agent, NudgeState>()
  let lockGeneration = 0
  let enabledGeneration = 0
  // Loader emits this on the owning fiber after committing volatile references.
  const offConfig = ctx.on('loader/volatile-update', () => {
    const current = typeof raw === 'function' ? raw() : raw
    if (current.enabled === false) enabledGeneration++
    if (current.enabled === false || current.enforce !== true) {
      locks = new WeakMap()
      lockGeneration++
    }
  })
  const offGuard = ctx.tools.guard(exec => {
    if (exec.agent === undefined) return
    const lock = locks.get(exec.agent as Agent)
    if (lock === undefined) return
    const current = typeof raw === 'function' ? raw() : raw
    if (current.enabled === false || current.enforce !== true) {
      locks.delete(exec.agent as Agent)
      return
    }
    if (exec.name === 'compact_targets' || exec.name === 'compact') return
    // PTC exposes only run_code to the model, so denying it indefinitely would
    // make even the two compaction tools unreachable. Deny this call, but let
    // the next step proceed; never admit arbitrary code through the guard.
    lock.settled = true
    const reading = readings.get(exec.agent as Agent)
    if (reading !== undefined) checked.set(exec.agent as Agent, reading)
    if (exec.name === 'run_code') {
      return 'Context pressure: this run_code call was blocked and did not execute, so no candidates were queried and no compaction was performed by this call. Please use run_code to call compact_targets, then call compact only if you identify a safe worthwhile range with verified boundaries; otherwise continue normally.'
    }
    return 'Context pressure: this call was blocked and did not execute. Check compact_targets and compact only if you can identify a safe worthwhile range with verified boundaries; otherwise continue normally. You may retry this call on the next step.'
  })
  const offResult = ctx.on('tools/result', (exec) => {
    if (exec.agent === undefined) return
    if (exec.name === 'compact_targets' || exec.name === 'compact') {
      const previous = readings.get(exec.agent as Agent)
      if (previous !== undefined) {
        let tokens = previous.lastTokens
        if (exec.name === 'compact') {
          try { tokens = ctx.tokenMeter.measure((exec.agent as Agent).session).totalTokens } catch { /* keep the last reading */ }
        }
        const reading = { ...previous, lastTokens: tokens }
        // Sibling results and blocked calls in this step must not restore the
        // pre-compaction pressure after a newer measurement has been recorded.
        if (exec.name === 'compact') readings.set(exec.agent as Agent, reading)
        checked.set(exec.agent as Agent, reading)
      }
    }
    const lock = locks.get(exec.agent as Agent)
    if (lock === undefined) return
    if (exec.name === 'compact') {
      lock.settled = true
    } else if (exec.name === 'compact_targets') {
      lock.settled = true
    }
  }, { global: true })
  const offApproval = ctx.on('session/event', (session, event) => {
    if (event.type === 'approval/asked') {
      if (event.data.toolName === APPROVAL_TOOL) pendingCompactAsks.set(event.data.id, session)
      return
    }
    if (event.type !== 'approval/decided') return
    const asked = pendingCompactAsks.get(event.data.id)
    if (asked === undefined) return
    pendingCompactAsks.delete(event.data.id)
    if (event.data.outcome === 'rejected') rejectedTurns.set(asked, sessionTurns.get(asked) ?? -1)
  }, { global: true })

  const offStep = ctx.on('agent/pre-step', async (payload, next): Promise<PreStepDecision> => {
    const decision = await next()
    const parsed = nudgeConfig(typeof raw === 'function' ? raw() : raw)
    const config: ResolvedNudgeConfig = {
      enabled: parsed.enabled ?? true,
      enforce: parsed.enforce ?? false,
      ratio: parsed.ratio ?? DEFAULT_NUDGE_RATIO,
      strongRatio: parsed.strongRatio ?? DEFAULT_NUDGE_STRONG_RATIO,
      minTokens: parsed.minTokens ?? DEFAULT_NUDGE_MIN_TOKENS,
      everySteps: parsed.everySteps ?? DEFAULT_NUDGE_EVERY_STEPS,
      windowRules: parsed.windowRules,
    }
    const agent = payload.agent
    const turnStart = lastTurns.get(agent) !== payload.turn
    if (turnStart) checked.delete(agent)
    const lock = locks.get(agent)
    if (!config.enabled || !config.enforce || turnStart || lock?.settled || rejectedTurns.get(agent.session) === payload.turn) {
      locks.delete(agent)
    }
    if (decision.kind !== 'enter' || payload.signal.aborted) return decision
    lastTurns.set(agent, payload.turn)
    sessionTurns.set(agent.session, payload.turn)
    if (!config.enabled) return decision
    const generation = lockGeneration
    const enabledAtStart = enabledGeneration
    const stillEnabled = (): boolean => enabledGeneration === enabledAtStart
      && (typeof raw === 'function' ? raw() : raw).enabled !== false
    let pressure: { nudge: boolean; reason: NudgeReason | undefined; tokens: number; window: number | undefined; ratio: number }
    try {
      pressure = await shouldNudge(ctx, agent, payload, config, turnStart, checked.get(agent), stillEnabled)
    } catch {
      // Never break a step because the nudge could not price the model.
      return decision
    }
    if (!pressure.nudge || payload.signal.aborted || !stillEnabled()) return decision
    const current = typeof raw === 'function' ? raw() : raw
    if (generation === lockGeneration && config.enforce && current.enforce === true && current.enabled !== false
      && turnStart && payload.step === 1 && pressure.reason === 'strong'
      && ctx.tools.get('compact_targets', agent) !== undefined
      && ctx.tools.get('compact', agent) !== undefined) {
      locks.set(agent, { turn: payload.turn, settled: false })
    }

    const facts = { tokens: pressure.tokens, window: pressure.window, ratio: pressure.ratio }
    const text = pressure.reason === 'strong'
      ? buildStrongReminder(facts)
      : pressure.reason === 'turn'
        ? buildTurnReminder(facts)
        : buildReminder(facts)
    const reminder: UserMessage = createUserMessage({
      content: [{ type: 'text', text }],
      source: {
        kind: 'dsh-span-compaction',
        form: 'nudge',
        summary: pressure.reason === 'strong'
          ? 'context pressure: compact before finishing this turn'
          : pressure.reason === 'turn'
            ? 'context pressure: compact before starting this task'
            : 'context pressure: compact at a safe pause or revisit before the final reply',
      },
    })
    return { ...decision, messages: [...decision.messages, reminder] }
  }, { global: true })

  return () => {
    enabledGeneration++
    offStep()
    offConfig()
    offApproval()
    offResult()
    offGuard()
    pendingCompactAsks.clear()
  }
}
