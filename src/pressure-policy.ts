/**
 * 0.4 pressure policy helpers.
 *
 * Newer BasicCompactionEngine versions keep pressure selection and policy
 * scaling private, so the span engine mirrors the published 0.4 rules while
 * supplying its own replay budget for each pass.
 */

import { isCompactCheckpointSource, toolPairingBalancedAfter } from '@deepseek-ai/dsh-compaction'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { TokenMeasurement } from '@deepseek-ai/dsh-token-meter'

/** A routed request header, reduced to the fields pressure pricing reads. */
export interface PressureHeader {
  config: {
    provider: string
    model: string
    maxTokens?: number
  }
}

/** Context-window policy for one exact provider/model route in DSH 0.4. */
export interface PressureTargetPolicy {
  provider: string
  model: string
  thresholdRatio: number
  headroomTokens: number
  retainTail: boolean
  retainRatio?: number
  retainTokens?: number
  quoteRatio: number
  quoteTokens: number
  quoteBeforeSummary: boolean
  includeFailedToolCalls: boolean
  maxSummaryOmissions: number
  summaryToolResultLimits: {
    thresholdChars: number
    headChars: number
    tailChars: number
  }
}

/** Concrete token budgets resolved for one routed model window. */
export interface PressureSpec extends PressureTargetPolicy {
  thresholdTokens: number
  retainTokens: number
  quoteTokens: number
}

/** A balanced, priced range that can be compacted at the next safe boundary. */
export interface PressureRange {
  start: SessionSeq
  end: SessionSeq
  tokens: number
}

interface LooseResolvedConfig extends Partial<PressureTargetPolicy> {
  modelPolicies?: Array<Partial<PressureTargetPolicy> & { provider?: string; model?: string }>
}

function targetPolicy(config: LooseResolvedConfig, provider: string, model: string): PressureTargetPolicy {
  const override = config.modelPolicies?.find(policy => policy.provider === provider && policy.model === model)
  const base = config as Partial<PressureTargetPolicy>
  const thresholdRatio = override?.thresholdRatio ?? base.thresholdRatio
  const headroomTokens = override?.headroomTokens ?? base.headroomTokens
  const retainTail = override?.retainTail ?? base.retainTail
  let retainRatio: number | undefined
  let retainTokens: number | undefined
  if (override?.retainTokens !== undefined) retainTokens = override.retainTokens
  else if (override?.retainRatio !== undefined) retainRatio = override.retainRatio
  else if (base.retainTokens !== undefined) retainTokens = base.retainTokens
  else retainRatio = base.retainRatio
  if (thresholdRatio === undefined || headroomTokens === undefined || retainTail === undefined
    || retainRatio === undefined && retainTokens === undefined
    || base.quoteRatio === undefined || base.quoteTokens === undefined
    || base.quoteBeforeSummary === undefined || base.includeFailedToolCalls === undefined
    || base.maxSummaryOmissions === undefined || base.summaryToolResultLimits === undefined) {
    throw new Error('SpanCompactionEngine: resolved pressure configuration is incomplete')
  }
  return {
    provider,
    model,
    thresholdRatio,
    headroomTokens,
    retainTail,
    ...(retainTokens === undefined ? { retainRatio } : { retainTokens }),
    quoteRatio: override?.quoteRatio ?? base.quoteRatio,
    quoteTokens: override?.quoteTokens ?? base.quoteTokens,
    quoteBeforeSummary: override?.quoteBeforeSummary ?? base.quoteBeforeSummary,
    includeFailedToolCalls: override?.includeFailedToolCalls ?? base.includeFailedToolCalls,
    maxSummaryOmissions: override?.maxSummaryOmissions ?? base.maxSummaryOmissions,
    summaryToolResultLimits: override?.summaryToolResultLimits ?? base.summaryToolResultLimits,
  }
}

/**
 * Resolve the 0.4 pressure thresholds and checkpoint options for one route.
 * Mirrors the stock policy scaling so the first pass and each later pass use
 * the same retention and quoting rules as the host.
 */
export function resolvePressureSpec(
  config: unknown,
  header: PressureHeader,
  contextWindow: number,
  reservedCompletionTokens: number,
): PressureSpec {
  const policy = targetPolicy(config as LooseResolvedConfig, header.config.provider, header.config.model)
  const targetKey = `${policy.provider}/${policy.model}`
  if (!Number.isInteger(contextWindow) || contextWindow <= 0) {
    throw new Error(`BasicCompactionConfig: contextWindow (${contextWindow}) must be a positive integer`)
  }
  if (!Number.isInteger(reservedCompletionTokens) || reservedCompletionTokens < 0) {
    throw new Error(`BasicCompactionConfig: reservedCompletionTokens (${reservedCompletionTokens}) must be a non-negative integer`)
  }
  const messageBudgetTokens = contextWindow - reservedCompletionTokens
  if (messageBudgetTokens <= 0) {
    throw new Error(`compaction-basic: ${targetKey} reserves ${reservedCompletionTokens} completion tokens of its ${contextWindow}-token context window`)
  }
  const pressureBudgetTokens = messageBudgetTokens - policy.headroomTokens
  if (pressureBudgetTokens <= 0) {
    throw new Error(`compaction-basic: ${targetKey} reserves ${reservedCompletionTokens} completion tokens and ${policy.headroomTokens} headroom tokens of its ${contextWindow}-token context window`)
  }
  const thresholdTokens = Math.floor(Math.min(contextWindow * policy.thresholdRatio, pressureBudgetTokens))
  let retainTokens = 0
  if (policy.retainTail) {
    retainTokens = policy.retainTokens ?? Math.floor(messageBudgetTokens * (policy.retainRatio ?? 0))
    if (retainTokens >= thresholdTokens) {
      throw new Error(`BasicCompactionConfig: ${targetKey} retainTokens (${retainTokens}) must be less than threshold tokens ${thresholdTokens}`)
    }
  }
  return {
    ...policy,
    thresholdTokens,
    retainTokens,
    quoteTokens: policy.retainTail
      ? 0
      : Math.min(policy.quoteTokens, Math.floor(contextWindow * policy.quoteRatio)),
  }
}

function surfaceEvent(session: Session, seq: SessionSeq): SessionEvent {
  const event = session.eventAt(seq)
  if (event === undefined) throw new Error(`compaction: session event ${seq} is unavailable`)
  return event
}

function isAssistantReply(session: Session, event: SessionEvent): boolean {
  return event.type === 'assistant/message' && session.deriveEventMessage(event) !== null
}

function unreadStepIndex(session: Session, surfaceNodes: readonly SessionSeq[]): number | undefined {
  let assistantIdx = -1
  let resultIdx = -1
  for (let index = surfaceNodes.length - 1; index >= 0; index -= 1) {
    const event = surfaceEvent(session, surfaceNodes[index]!)
    if (assistantIdx < 0 && isAssistantReply(session, event)) assistantIdx = index
    if (resultIdx < 0 && event.type === 'tool/result') resultIdx = index
    if (assistantIdx >= 0 && resultIdx >= 0) break
  }
  if (assistantIdx < 0 || resultIdx < assistantIdx) return undefined
  return toolPairingBalancedAfter(session, surfaceNodes[resultIdx]!) ? assistantIdx : undefined
}

/**
 * Select the stock 0.4 answered-history range, including its unread-tool and
 * retained-tail rules.
 */
export function selectPressureRange(
  session: Session,
  measurement: TokenMeasurement,
  retainTokens: number,
  keepUnread: boolean,
): PressureRange | null {
  const pricedNodes = measurement.nodes
  if (pricedNodes.length === 0) return null
  const surfaceNodes = session.surface.nodes
  if (surfaceNodes.length !== pricedNodes.length
    || surfaceNodes.some((seq, index) => seq !== pricedNodes[index]?.seq)) {
    throw new Error('compaction: token-meter surface does not match the current session surface')
  }
  const firstIdx = surfaceEvent(session, surfaceNodes[0]!).type === 'system/message' ? 1 : 0
  const unreadIdx = keepUnread ? unreadStepIndex(session, surfaceNodes) : undefined
  let keepFromIdx = surfaceNodes.length
  let retained = 0
  while (keepFromIdx > firstIdx && (keepFromIdx > (unreadIdx ?? surfaceNodes.length) || retained < retainTokens)) {
    keepFromIdx -= 1
    retained += pricedNodes[keepFromIdx]!.tokens
  }
  while (keepFromIdx > firstIdx) {
    const seq = surfaceNodes[keepFromIdx - 1]!
    const event = surfaceEvent(session, seq)
    const answered = isAssistantReply(session, event) || event.type === 'tool/result'
      || (keepFromIdx === unreadIdx && !(event.type === 'user/message' && isCompactCheckpointSource(event.data.source)))
    if (answered && toolPairingBalancedAfter(session, seq)) break
    keepFromIdx -= 1
  }
  if (keepFromIdx <= firstIdx) return null
  const first = surfaceNodes[firstIdx]!
  const cutoff = surfaceNodes[keepFromIdx - 1]!
  const tokens = pricedNodes.slice(firstIdx, keepFromIdx).reduce((total, node) => total + node.tokens, 0)
  return { start: first, end: cutoff, tokens }
}

/** Sum measured node tokens for an inclusive surface position range. */
export function pressureRangeTokens(
  measurement: TokenMeasurement,
  start: SessionSeq,
  end: SessionSeq,
): number {
  const startIndex = measurement.nodes.findIndex(node => node.seq === start)
  const endIndex = measurement.nodes.findIndex(node => node.seq === end)
  if (startIndex < 0 || endIndex < startIndex) return 0
  return measurement.nodes.slice(startIndex, endIndex + 1).reduce((total, node) => total + node.tokens, 0)
}
