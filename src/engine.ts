/**
 * Engine of `dsh-span-compaction`: the stock basic engine with a bounded
 * per-pass replay.
 *
 * The stock engine selects one range covering everything between the surface
 * head and the retained tail and replays that whole range as the
 * summarization request. On a long conversation that request carries hundreds
 * of thousands of tokens, so any lane that refuses oversized side requests
 * (proxy guards, periodic-report helpers) fails it outright and the retry loop
 * never converges. This engine narrows every pass to a balanced prefix of the
 * selected range that fits a budget, so each pass makes durable progress and
 * repeated passes converge.
 *
 * @module dsh-span-compaction/engine
 */

import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import type { BasicCompactionConfig } from '@deepseek-ai/dsh-compaction-basic'
import { ManualCompactionError, toolPairingBalancedAfter } from '@deepseek-ai/dsh-compaction'
import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { TokenMeasurement } from '@deepseek-ai/dsh-token-meter'
import z from '@deepseek-ai/schemastery'
import { planSpanCut } from './span.ts'
import { effectiveBudget, readLive, type LiveValue } from './live-config.ts'
import type { ResolvedConfig } from '@deepseek-ai/dsh-compaction-basic'
import { type HooksConfig } from './hooks.ts'
import type { ApprovalConfig } from './approval.ts'
import { DEFAULT_NUDGE_EVERY_STEPS, DEFAULT_NUDGE_MIN_TOKENS, DEFAULT_NUDGE_RATIO, DEFAULT_NUDGE_STRONG_RATIO, DEFAULT_NUDGE_STRONG_REPEATS, nudgeWindowRulesSchema } from './nudge.ts'
import { pressureRangeTokens, resolvePressureSpec, selectPressureRange, type PressureHeader, type PressureRange, type PressureSpec } from './pressure-policy.ts'
import { pruneUnsupportedSchemaValues } from './stock-config.ts'

/** Default per-pass replay budget, in route-priced tokens. */
export const DEFAULT_SPAN_BUDGET_TOKENS = 160_000

/**
 * Default share of the routed model's context window that triggers automatic
 * compaction. The stock engine resolves its policy once, so this plugin keeps
 * the value live instead: a saved setting applies at the next step boundary.
 */
export const DEFAULT_THRESHOLD_RATIO = 0.8

/** Model-policy overrides keep the stock plain number; the top-level key is live. */
const thresholdRatio = z.number()
const headroomTokens = z.number().step(1).min(0)
const retainRatio = z.number()
const retainTokens = z.number().step(1).min(0)
const retainTail = z.boolean()
const quoteRatio = z.number()
const quoteTokens = z.number().step(1).min(0)
const quoteBeforeSummary = z.boolean()
const includeFailedToolCalls = z.boolean()
const summarizationProvider = z.string()
const summarizationModel = z.string()
const maxTokens = z.number().step(1).min(1)
const minSummaryTokens = z.number().step(1).min(1)
const maxSummaryOmissions = z.number().step(1).min(0)
const summaryToolResultLimits = z.object({
  thresholdChars: z.number().step(1).min(1),
  headChars: z.number().step(1).min(0),
  tailChars: z.number().step(1).min(0),
})
const maxPressureFailures = z.number().step(1).min(1)
const compactionRetries = z.number().step(1).min(0)
const maxOverflowRetries = z.number().step(1).min(0)
const modelPolicy = z.object({
  provider: z.string().required(),
  model: z.string().required(),
  thresholdRatio,
  headroomTokens,
  retainTail,
  retainRatio,
  retainTokens,
  quoteRatio,
  quoteTokens,
  quoteBeforeSummary,
  includeFailedToolCalls,
  summarizationProvider,
  summarizationModel,
  maxTokens,
  minSummaryTokens,
  maxSummaryOmissions,
  summaryToolResultLimits,
  maxPressureFailures,
  compactionRetries,
  maxOverflowRetries,
})

/** Stock keys plus the keys this plugin owns. */
interface SpanCompactionConfig extends Omit<BasicCompactionConfig, 'thresholdRatio'>, HooksConfig, ApprovalConfig {
  /** Live because the settings page edits it; the stock resolver takes a number. */
  thresholdRatio?: LiveValue<number>
  spanBudgetTokens?: LiveValue<number>
  takeoverPresets?: boolean
}

export default class SpanCompactionEngine extends BasicCompactionEngine {
  static override inject = BasicCompactionEngine.inject

  /**
   * The stock keys are re-declared because the host schema has no `extend`, and
   * `resolveConfig` rejects keys it does not know. `spanBudgetTokens` bounds one
   * pass and is deliberately independent of the model window: it is the payload
   * a summarization request may carry, not the capacity of the model running it.
   *
   * Every key this plugin adds is volatile and flat: volatile because a saved
   * setting must apply without restarting the entry, flat because the settings
   * page's shared form model addresses a control by its own field name.
   */
  static override Config = z.object({
    thresholdRatio: z.number().min(0.1).max(1).default(DEFAULT_THRESHOLD_RATIO)
      .description('Automatic compaction threshold (0.1–1): share of the routed model\'s context window at which a step-boundary compaction runs.')
      .i18n({ zh: '自动压缩阈值（0.1–1）：计费上下文达到所路由模型窗口的这个比例时，在步边界自动压缩。' })
      .volatile(),
    headroomTokens,
    retainTail,
    retainRatio,
    retainTokens,
    quoteRatio,
    quoteTokens,
    quoteBeforeSummary,
    includeFailedToolCalls,
    summarizationProvider,
    summarizationModel,
    maxTokens,
    minSummaryTokens,
    maxSummaryOmissions,
    summaryToolResultLimits,
    maxPressureFailures,
    compactionRetries,
    maxOverflowRetries,
    modelPolicies: z.array(modelPolicy),
    auto: z.boolean(),
    spanBudgetTokens: z.number().step(1).min(0).default(DEFAULT_SPAN_BUDGET_TOKENS)
      .description('Automatic compaction replay budget (tokens). Zero means unlimited on the first attempt. If zero or above the default, retry failures once with the default. Does not affect manual /compact.')
      .i18n({ zh: '自动压缩重放预算（token）：0 表示首次尝试不限制重放。预算为 0 或超过默认值时，失败后用默认预算重试一次。不影响手动 /compact。' }).volatile(),
    takeoverPresets: z.boolean(),
    toolsEnabled: z.boolean().default(true)
      .description('Model compaction tools. Turning these off does not disable automatic compaction or /compact.')
      .i18n({ zh: '模型压缩工具：关闭后不影响自动压缩兜底或 /compact。' }).volatile(),
    currentTurnCandidates: z.boolean().default(false)
      .description('Offer structurally balanced earlier current-turn spans separately; semantic safety remains the model’s responsibility.')
      .i18n({ zh: '单独提供当前轮次较早的结构平衡候选；语义安全仍由模型判断。' }).volatile(),
    currentTurnRetainSteps: z.number().step(1).min(1).default(3)
      .description('Keep at least this many recent step starts out of current-turn candidates.')
      .i18n({ zh: '当前轮次候选至少保留的最近步数。' }).volatile(),
    nudgeEnabled: z.boolean().default(true)
      .description('Context-pressure reminder. Only reminds the model; never runs compaction by itself.')
      .i18n({ zh: '上下文压力提醒：只提醒模型，不会自行执行压缩；模型工具关闭时暂停提醒。' }).volatile(),
    nudgeEnforce: z.boolean().default(false)
      .description('At the start of a high-pressure turn, briefly block other tools; the guard releases on the next step after a candidate lookup, compaction result, or first blocked tool. Turning this off keeps reminders and approvals.')
      .i18n({ zh: '强提醒时在新轮次开始短暂拦截其他工具；查询候选结束、压缩结束或首次拦截其他工具后，下一步解除。关闭后仍保留提醒和审批。' }).volatile(),
    nudgeRatio: z.number().min(0.01).max(1).default(DEFAULT_NUDGE_RATIO)
      .description('Context window ratio (0.01–1). Both this ratio and the token floor must be reached.')
      .i18n({ zh: '上下文窗口占比（0.01–1）：需同时达到此比例和最低 token 数。' }).volatile(),
    nudgeStrongRatio: z.number().min(0.01).max(1).default(DEFAULT_NUDGE_STRONG_RATIO)
      .description('Strong reminder threshold (0.01–1): at this share of the window, eligible steps carry consecutive reminders before cooldown; a declined compaction pauses them for that turn.')
      .i18n({ zh: '强提醒阈值（0.01–1）：达到窗口该比例后，符合条件的步骤连续提醒指定次数，再进入冷却；用户拒绝压缩则暂停当前轮次的强提醒。' }).volatile(),
    nudgeStrongRepeats: z.number().step(1).min(1).max(10).default(DEFAULT_NUDGE_STRONG_REPEATS)
      .description('Consecutive strong reminders (integer 1–10, default 3), including the first reminder; after reminders on consecutive steps, the strong cadence enters cooldown. Setting 2 is recommended when nudgeInlineTargets is enabled.')
      .i18n({ zh: '连续强提醒总次数（1–10 的整数，默认 3），首条计入总次数；连续步骤提醒达到次数后进入冷却。开启 nudgeInlineTargets 时建议设为 2。' }).volatile(),
    nudgeInlineTargets: z.boolean().default(false)
      .description('Include a bounded locally computed snapshot of up to 5 actionable candidates on turn-start reminders and the first strong reminder of each burst. Earlier turns come first and each scope is ranked by estimated net savings; previews include large old checkpoints that can be recompressed. Structural boundaries are pre-checked by the plugin, not a guarantee of semantic safety; compact_targets remains available.')
      .i18n({ zh: '在新轮首步提醒与每轮连续强提醒的第 1 次中附带本地计算的至多 5 条可行动候选快照。更早轮次优先，每个范围内按预计净节省排序；预览包含可再次压缩的较大旧检查点。结构边界已由插件初步校验，不代表语义安全；compact_targets 仍可使用。' }).volatile(),
    nudgeMinTokens: z.number().step(1).min(0).default(DEFAULT_NUDGE_MIN_TOKENS)
      .description('Minimum tokens for a reminder. With an unknown window, twice this count is required.')
      .i18n({ zh: '提醒最低 token 数；模型窗口未知时，需达到该数值的两倍。' }).volatile(),
    nudgeWindowRules: nudgeWindowRulesSchema
      .description('Reminder rules match within 10% of the rule window value. The smallest absolute difference wins; ties favor the larger rule value. No match or unknown window uses global settings.')
      .i18n({ zh: '提醒规则在规则窗口值的 10% 容差内匹配，取绝对差最小者，平局取较大规则值；未匹配或窗口未知时使用全局设置。' }).volatile(),
    nudgeEverySteps: z.number().step(1).min(1).default(DEFAULT_NUDGE_EVERY_STEPS)
      .description('Cooldown in admitted steps between reminder bursts; actual priced context occupancy, not growth alone, triggers reminders. A strong burst is not limited by this interval.')
      .i18n({ zh: '提醒冷却步数；按实际计费上下文占用触发，而非只看新增内容；连续强提醒期间不受此间隔限制。' }).volatile(),
    approveCompact: z.boolean().default(true)
      .description('Ask for consent before the `compact` tool replaces retained history; Full access does not prompt. When off, the `compact` tool skips downstream pre-execute policy, but built-in guards still apply. Auto review may still run if it precedes this policy. This setting only affects the `compact` tool.')
      .i18n({ zh: '模型的 compact 工具用摘要替换历史前请求确认；“完全权限”档无需确认。关闭后，compact 工具跳过下游预执行策略，但内置 guard 仍然生效。若 Auto 审查先于该策略执行，仍可能审查。该设置只影响 compact 工具。' }).volatile(),
    exemptTargets: z.boolean().default(true)
      .description('Let `compact_targets` bypass downstream pre-execute policy, including Auto review. It only lists candidates.')
      .i18n({ zh: 'compact_targets 跳过下游预执行策略（含自动审查）：它只列出候选范围。' }).volatile(),
    debugEnabled: z.boolean().default(false)
      .description('Enable debugging: exposes /span-compaction-debug, which previews the pressure confirmation dialog without side effects; only available while the session is idle.')
      .i18n({ zh: '打开调试功能：提供 /span-compaction-debug 命令，仅预览压力确认弹窗且不产生实际影响；仅在会话空闲时可用。' }).volatile(),
  // The live threshold is a volatile reference, which the stock static type
  // cannot express: `BasicCompactionEngine.Config` declares a plain number. The
  // runtime schema is what the loader and the settings page read.
  }) as unknown as typeof BasicCompactionEngine.Config

  spanBudgetTokens: LiveValue<number>

  /** Saved pressure threshold, read on every pressure check rather than once. */
  private readonly thresholdRatio: LiveValue<number> | undefined

  constructor(ctx: Context, config: SpanCompactionConfig = {}) {
    // These keys belong to this plugin, not to the stock engine, and the stock
    // resolver rejects keys it does not know.
    const {
      spanBudgetTokens = DEFAULT_SPAN_BUDGET_TOKENS,
      thresholdRatio: thresholdRatioLive,
      takeoverPresets: _takeoverPresets,
      toolsEnabled: _toolsEnabled,
      currentTurnCandidates: _currentTurnCandidates,
      currentTurnRetainSteps: _currentTurnRetainSteps,
      nudgeEnabled: _nudgeEnabled,
      nudgeEnforce: _nudgeEnforce,
      nudgeRatio: _nudgeRatio,
      nudgeStrongRatio: _nudgeStrongRatio,
      nudgeStrongRepeats: _nudgeStrongRepeats,
      nudgeInlineTargets: _nudgeInlineTargets,
      nudgeMinTokens: _nudgeMinTokens,
      nudgeWindowRules: _nudgeWindowRules,
      nudgeEverySteps: _nudgeEverySteps,
      approveCompact: _approveCompact,
      exemptTargets: _exemptTargets,
      debugEnabled: _debugEnabled,
      ...stock
    } = config
    // The flat schema above owns keys from both host generations. The Loader
    // may materialize every schema key as an own property with value
    // `undefined`; remove those placeholders for keys the mounted stock engine
    // does not know, while letting an explicit unsupported value fail loudly.
    const stockDict = BasicCompactionEngine.Config.dict ?? {}
    const stockKeys = new Set(Object.keys(stockDict))
    const mutableStock = stock as unknown as Record<string, unknown> & {
      modelPolicies?: Array<Record<string, unknown>>
    }
    pruneUnsupportedSchemaValues(mutableStock, stockKeys)
    // In newer stock engines retention settings otherwise become no-ops by
    // default. Require an explicit choice instead of silently changing them.
    if (BasicCompactionEngine.Config.dict?.retainTail) {
      const current = stock as unknown as {
        retainRatio?: number
        retainTokens?: number
        retainTail?: boolean
        modelPolicies?: Array<{ retainTail?: boolean; retainRatio?: number; retainTokens?: number }>
      }
      if ((current.retainRatio !== undefined || current.retainTokens !== undefined) && current.retainTail === undefined) {
        throw new Error('SpanCompactionConfig: set retainTail explicitly when configuring retainRatio or retainTokens; use true to preserve the raw tail')
      }
      current.modelPolicies?.forEach((policy, index) => {
        if ((policy.retainRatio !== undefined || policy.retainTokens !== undefined)
          && policy.retainTail === undefined && current.retainTail === undefined) {
          throw new Error(`SpanCompactionConfig: modelPolicies[${index}] must set retainTail explicitly when configuring retainRatio or retainTokens; use true to preserve the raw tail`)
        }
      })
    }
    // The stock resolver compares numbers, so a volatile reference cannot ride
    // through it: the initial value is resolved once, and the live value is
    // applied on top of the resolved policy below.
    super(ctx, thresholdRatioLive === undefined
      ? stock
      : { ...stock, thresholdRatio: readLive(thresholdRatioLive) })
    this.spanBudgetTokens = spanBudgetTokens
    this.thresholdRatio = thresholdRatioLive
    const resolved = this.config
    // `compactPressure` reads `this.config.thresholdRatio` per check, so
    // replacing the resolved policy here is what makes a saved threshold apply
    // without remounting the entry.
    Object.defineProperty(this, 'config', {
      configurable: true,
      enumerable: true,
      get: () => withThreshold(resolved, this.thresholdRatio),
    })
    if (usesPressureRangePath()) {
      // Newer BasicCompactionEngine versions route both step pressure and
      // model-switch pressure through this (compiled as an ordinary) method.
      // Keep that entry point, but replace its one-shot implementation with
      // repeated budget-sized passes so a large history still converges.
      ;(this as unknown as PressureAdapterHost).compactPressure = (
        agent, header, signal, requireBelowThreshold, summaryPaused = false,
      ) => this.compactPressureWithinBudget(agent, header, signal, requireBelowThreshold, summaryPaused)
    }
  }

  /**
   * Compact an exact surface range with a summary written by the model itself.
   * Unlike `compactRegion`, this does not narrow the range: the authored summary
   * describes precisely the span the model selected.
   *
   * @param start - inclusive first surface-node seq chosen by the model.
   * @param end - inclusive last surface-node seq chosen by the model.
   * @param agent - owner of the target session.
   * @param summary - the model-written technical summary of the range.
   * @param signal - cancellation forwarded to the commit transaction.
   */
  async compactRangeWithSummary(
    start: SessionSeq,
    end: SessionSeq,
    agent: Agent,
    summary: string,
    signal?: AbortSignal,
  ): Promise<CompactionResult> {
    // Bind the static summary to this call only. A per-agent WeakMap lets
    // concurrent or reentrant calls overwrite or clear an active transaction's
    // summary, which could silently fall back to an auxiliary LLM request; an
    // ambient AsyncLocalStorage or receiver-identity check also breaks across
    // derived passes or Cordis proxy re-wrapping. A per-call scope carrying its
    // own summarize closure avoids shared state and has no LLM fallback path.
    const logger = this.ctx.logger
    const scope = Object.create(this) as SpanCompactionEngine
    Object.defineProperty(scope, 'summarize', {
      configurable: true,
      enumerable: false,
      writable: false,
      value: async (
        _input: Parameters<BasicCompactionEngine['summarize']>[0],
        owner: Agent,
      ): ReturnType<BasicCompactionEngine['summarize']> => {
        logger.info(
          `span compaction: using model-authored summary (${summary.length} chars) for ${owner.session.id}`,
        )
        return {
          summary: [{ type: 'text', text: summary }],
          provider: 'model',
          model: 'model-authored',
          rawOutput: [{ type: 'text', text: summary }],
        }
      },
    })
    // Call the grandparent implementation directly to skip span narrowing.
    // Its regionDependencies arrow resolves summarize on this per-call scope,
    // while the native lock, checks, framing and commit stay unchanged.
    return await BasicCompactionEngine.prototype.compactRegion.call(scope, start, end, agent, signal)
  }

  /**
   * Compact at most one budget-sized balanced prefix of the requested range.
   *
   * Narrowing here (rather than replacing the range selection) keeps the stock
   * retention policy, stability checks, pricing and commit path intact: every
   * pass still commits a normal durable compaction. A failed pass with an
   * unlimited or above-default budget retries once with the default budget.
   *
   * @param start - inclusive first surface-node seq of the selected range.
   * @param end - inclusive last surface-node seq of the selected range.
   * @param agent - owner of the target session, used by the summarizer.
   * @param signal - optional summarization cancellation signal.
   * @returns the successful durable compaction result.
   */
  override async compactRegion(start: SessionSeq, end: SessionSeq, agent: Agent, signal?: AbortSignal): Promise<CompactionResult> {
    const session = agent.session
    const budget = effectiveBudget(this.ctx, this.spanBudgetTokens)
    const narrowed = this.narrowRange(session, start, end, budget)
    if (narrowed !== end) {
      this.ctx.logger.info(
        `span compaction: replay budget ${budget} narrows seq ${start}-${end} to ${start}-${narrowed}`,
      )
    }
    const generation = session.surface.replaceGeneration
    try {
      return await super.compactRegion(start, narrowed, agent, signal)
    } catch (error) {
      // Never retry after a replacement, even if recording its close failed.
      if ((budget !== 0 && budget <= DEFAULT_SPAN_BUDGET_TOKENS)
        || signal?.aborted || session.surface.replaceGeneration !== generation
        || (error instanceof ManualCompactionError && error.code === 'busy')) throw error

      const retryEnd = this.narrowRange(session, start, end, DEFAULT_SPAN_BUDGET_TOKENS)
      this.ctx.logger.info(
        `span compaction: retrying with default replay budget ${DEFAULT_SPAN_BUDGET_TOKENS} (seq ${start}-${retryEnd})`,
      )
      try {
        return await super.compactRegion(start, retryEnd, agent, signal)
      } catch (retryError) {
        // A failed close can leave the native lock held without any replacement.
        // Preserve that original failure rather than reporting a new busy error.
        if (retryError instanceof ManualCompactionError && retryError.code === 'busy') throw error
        throw retryError
      }
    }
  }

  /**
   * Run step-boundary and model-switch pressure through budgeted passes on
   * hosts whose stock pressure path bypasses `compactRegion` (DSH 0.4).
   */
  private async compactPressureWithinBudget(
    agent: Agent,
    header: PressureHeader,
    signal: AbortSignal,
    requireBelowThreshold: boolean,
    summaryPaused = false,
  ): Promise<CompactionResult | null> {
    const session = agent.session
    const meter = this.ctx.tokenMeter
    const options = this.ctx as unknown as {
      llm: { resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<{ context?: { contextWindow: number }; defaultMaxTokens?: number }> }
      get(name: string): { pruneSession?: (session: Session) => void } | undefined
    }
    let measurement = meter.measure(session, header as never)
    const info = await options.llm.resolveModelInfo(header.config.provider, header.config.model, signal)
    if (info.context === undefined) {
      throw new Error(`compaction-basic: no context capacity for ${header.config.provider}/${header.config.model}`)
    }
    const spec = resolvePressureSpec(
      this.config,
      header,
      info.context.contextWindow,
      header.config.maxTokens ?? info.defaultMaxTokens ?? 0,
    )
    if (measurement.totalTokens < spec.thresholdTokens) return null
    const pruner = options.get('toolResultPruner')
    if (pruner?.pruneSession !== undefined) {
      pruner.pruneSession(session)
      measurement = meter.measure(session, header as never)
    }
    if (measurement.totalTokens < spec.thresholdTokens || summaryPaused) return null

    let result: CompactionResult | null = null
    while (measurement.totalTokens >= spec.thresholdTokens) {
      signal.throwIfAborted()
      const range = selectPressureRange(session, measurement, spec.retainTokens, true)
      if (range === null) {
        if (result === null && !requireBelowThreshold) return null
        throw new Error(
          'no safe compaction range can reduce context below threshold '
          + `(${measurement.totalTokens} estimated tokens >= threshold ${spec.thresholdTokens})`,
        )
      }
      const generation = session.surface.replaceGeneration
      result = await this.compactPressureRange(range, agent, signal, spec, measurement)
      measurement = meter.measure(session, header as never)
      if (measurement.totalTokens >= spec.thresholdTokens && session.surface.replaceGeneration === generation) {
        throw new Error('compaction did not replace the session surface')
      }
    }
    return result
  }

  /** Commit one budget-sized pressure pass, retrying once with the default budget on failure. */
  private async compactPressureRange(
    range: PressureRange,
    agent: Agent,
    signal: AbortSignal,
    spec: PressureSpec,
    measurement: TokenMeasurement,
  ): Promise<CompactionResult> {
    const session = agent.session
    const budget = effectiveBudget(this.ctx, this.spanBudgetTokens)
    const attempt = async (limit: number): Promise<CompactionResult> => {
      const selected = this.narrowRangeFromMeasurement(session, measurement.nodes, range.start, range.end, limit)
      if (selected.end !== range.end) {
        this.ctx.logger.info(
          `span compaction: replay budget ${limit} narrows seq ${range.start}-${range.end} to ${range.start}-${selected.end}`,
        )
      }
      const compactRange = (this as unknown as PressureAdapterHost).compactRange
      if (compactRange === undefined) throw new Error('compaction-basic: pressure transaction is unavailable')
      return compactRange.call(this, range.start, selected.end, agent, {
        owner: 'current-turn',
        stability: 'whole-surface',
        quoteTokens: spec.quoteTokens,
        quoteBeforeSummary: spec.quoteBeforeSummary,
        includeFailedToolCalls: spec.includeFailedToolCalls,
        checkpointLimitTokens: spec.thresholdTokens - (measurement.totalTokens - selected.tokens),
        maxSummaryOmissions: spec.maxSummaryOmissions,
        toolResultLimits: spec.summaryToolResultLimits,
      }, signal)
    }
    const generation = session.surface.replaceGeneration
    try {
      return await attempt(budget)
    } catch (error) {
      if ((budget !== 0 && budget <= DEFAULT_SPAN_BUDGET_TOKENS)
        || signal?.aborted || session.surface.replaceGeneration !== generation
        || (error instanceof ManualCompactionError && error.code === 'busy')) throw error

      this.ctx.logger.info(
        `span compaction: retrying pressure pass with default replay budget ${DEFAULT_SPAN_BUDGET_TOKENS}`,
      )
      try {
        return await attempt(DEFAULT_SPAN_BUDGET_TOKENS)
      } catch (retryError) {
        if (retryError instanceof ManualCompactionError && retryError.code === 'busy') throw error
        throw retryError
      }
    }
  }

  /**
   * Last seq of the largest balanced prefix of a range that fits the budget.
   * @param session - session owning the surface positions.
   * @param start - inclusive first surface-node seq of the selected range.
   * @param end - inclusive last surface-node seq of the selected range.
   * @param budget - explicit per-attempt limit; callers normally use the live setting.
   * @returns the seq to compact up to; `end` when the budget is disabled or the whole range fits.
   */
  narrowRange(session: Session, start: SessionSeq, end: SessionSeq, budget = effectiveBudget(this.ctx, this.spanBudgetTokens)): SessionSeq {
    if (budget === 0) return end
    const { nodes } = this.ctx.tokenMeter.measure(session)
    return this.narrowRangeFromMeasurement(session, nodes, start, end, budget).end
  }

  private narrowRangeFromMeasurement(
    session: Session,
    nodes: TokenMeasurement['nodes'],
    start: SessionSeq,
    end: SessionSeq,
    budget: number,
  ): { end: SessionSeq; tokens: number } {
    const fullTokens = pressureRangeTokens({ nodes } as TokenMeasurement, start, end)
    if (budget === 0) return { end, tokens: fullTokens }
    const startIndex = nodes.findIndex(node => node.seq === start)
    const endIndex = nodes.findIndex(node => node.seq === end)
    if (startIndex < 0 || endIndex <= startIndex) return { end, tokens: fullTokens }
    const range = nodes.slice(startIndex, endIndex + 1)
    const cut = planSpanCut(
      range.map(node => node.tokens ?? 0),
      budget,
      index => toolPairingBalancedAfter(session, range[index]!.seq),
    )
    const selectedEnd = cut === null ? end : range[cut]!.seq
    const tokens = cut === null ? fullTokens : range.slice(0, cut + 1).reduce((total, node) => total + (node.tokens ?? 0), 0)
    return { end: selectedEnd, tokens }
  }
}

interface PressureAdapterHost {
  compactPressure?: (
    agent: Agent,
    header: PressureHeader,
    signal: AbortSignal,
    requireBelowThreshold: boolean,
    summaryPaused?: boolean,
  ) => Promise<CompactionResult | null>
  compactRange?: (
    start: SessionSeq,
    end: SessionSeq,
    agent: Agent,
    options: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<CompactionResult>
}

/** Whether the stock engine takes the 0.4 one-shot compactRange pressure path. */
function usesPressureRangePath(): boolean {
  const dict = (BasicCompactionEngine.Config as unknown as { dict?: Record<string, unknown> }).dict
  return Boolean(dict?.retainTail && dict?.maxPressureFailures)
}

/**
 * The resolved policy with the saved threshold applied.
 *
 * The stock contract requires the threshold above the retained share, so a
 * saved value below it is raised: otherwise every pressure pass would throw and
 * be logged per step instead of compacting.
 * @param resolved - policy resolved when the entry mounted.
 * @param live - saved threshold reference, when the field is live.
 * @returns the resolved policy, or a copy carrying the current threshold.
 */
export function withThreshold(resolved: ResolvedConfig, live: LiveValue<number> | undefined): ResolvedConfig {
  const value = readLive(live)
  if (typeof value !== 'number' || !Number.isFinite(value)) return resolved
  // Old stock engines always retain a tail; newer ones may instead quote it.
  const retainTail = (resolved as ResolvedConfig & { retainTail?: boolean }).retainTail !== false
  const floor = retainTail ? Math.min(0.99, (resolved.retainRatio ?? 0) + 0.01) : 0
  const thresholdRatio = Math.min(1, Math.max(floor, value))
  return thresholdRatio === resolved.thresholdRatio ? resolved : { ...resolved, thresholdRatio }
}

export { SpanCompactionEngine }
