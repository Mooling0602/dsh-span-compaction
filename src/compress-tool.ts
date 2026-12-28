/**
 * Model-facing compaction tools for `dsh-span-compaction` (DCP-style).
 *
 * `compact_targets` lists the current surface spans the model may compress,
 * with a short preview and priced token counts. `compact` commits one chosen
 * span using a summary the model writes itself in the tool arguments, so no
 * auxiliary summarization request is issued and no oversized history is ever
 * sent to the model just to condense it.
 *
 * The actual commit reuses the session's own compaction engine via the native
 * `compactRangeWithSummary` transaction, so every surface consumer (timeline,
 * subagents, the next request) sees the same compacted history.
 *
 * @module dsh-span-compaction/compress-tool
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import { deriveEventMessage } from '@deepseek-ai/dsh-session'
import { toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import type { TokenMeasurement } from '@deepseek-ai/dsh-token-meter'
import * as toolRuntime from '@deepseek-ai/dsh-tools'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { SpanCompactionEngine } from './engine.ts'
import {
  assessCompactionMetrics,
  estimateCheckpointCost,
  measureCompaction,
  MIN_CHECKPOINT_RECOMPACT_TOKENS,
} from './compaction-metrics.ts'

/** Maximum characters of a node's text preview shown to the model. */
const PREVIEW_CHARS = 160
/** Maximum number of single-node cut points returned in one call. */
const MAX_TARGETS = 40
/** Maximum number of aggregated ranges returned in one call. */
const MAX_RANGES = 5
/** Maximum number of globally ranked candidates returned in one call. */
const MAX_CANDIDATES = 10
/** Minimum priced tokens a span must cover before it is offered as a cut point. */
const MIN_TARGET_TOKENS = 500
/** Smallest aggregated range worth offering on its own. */
export const MIN_RANGE_TOKENS = 5_000

// Early 0.2.2 candidates do not export the dedicated context error.
const ToolContextUnavailableError = toolRuntime.ToolContextUnavailableError ?? Error
/** One priced, compactable span. */
export interface TargetSpan {
  start: SessionSeq
  end: SessionSeq
  tokens: number
  nodes: number
  preview: string
  /** Pre-estimated framed checkpoint price, based on an assumed summary budget. */
  estimatedCheckpointTokens?: number
  /** Pre-estimated route tokens saved after that assumed checkpoint. */
  estimatedNetTokensSaved?: number
  /** True when the span consists only of old checkpoints that can be recompressed. */
  replacesCheckpoint?: boolean
}

/** Kind of one span in the globally ranked candidate shortlist. */
export type CandidateKind = 'range' | 'target' | 'current-turn-range' | 'current-turn-target'

/** Explicit turn-boundary provenance of a ranked candidate. */
export type CandidateScope = 'earlier_turns' | 'current_turn'

/** One candidate in the globally ranked shortlist. */
export interface CandidateSpan extends TargetSpan {
  kind: CandidateKind
  scope: CandidateScope
}

/** Keep the highest-ranked offer for each surface interval before applying limits. */
export function uniqueSpanFilter() {
  const seen = new Set<string>()
  return (scope: CandidateScope, span: { start: number; end: number }): boolean => {
    const key = `${scope}:${span.start}:${span.end}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }
}

/** Result value of `compact_targets`. */
export interface TargetsValue {
  /** Single safe cut points, largest first. */
  targets: TargetSpan[]
  /** Suggested balanced ranges in the finished history. */
  ranges: TargetSpan[]
  currentTurnTargets: TargetSpan[]
  currentTurnRanges: TargetSpan[]
  /** All offered spans ranked by estimated net route tokens saved. */
  candidates: CandidateSpan[]
  totalTokens: number
  compactableTokens: number
  note: string
}

/** Schema of one offered span, shared by cut points and ranges. */
const spanSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    start: { type: 'number', required: true },
    end: { type: 'number', required: true },
    tokens: { type: 'number', required: true },
    nodes: { type: 'number', required: true },
    preview: { type: 'string', required: true },
    estimatedCheckpointTokens: { type: 'number' },
    estimatedNetTokensSaved: { type: 'number' },
    replacesCheckpoint: { type: 'boolean' },
  },
} as const

/** Schema of one globally ranked candidate. */
const candidateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...spanSchema.properties,
    kind: { type: 'string', required: true },
    scope: { type: 'string', required: true },
  },
} as const

const targetsOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      targets: { type: 'array', items: spanSchema, required: true },
      ranges: { type: 'array', items: spanSchema, required: true },
      currentTurnTargets: { type: 'array', items: spanSchema, required: true },
      currentTurnRanges: { type: 'array', items: spanSchema, required: true },
      candidates: { type: 'array', items: candidateSchema, required: true },
      totalTokens: { type: 'number', required: true },
      compactableTokens: { type: 'number', required: true },
      note: { type: 'string', required: true },
    },
  } as const,
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
}

const compactOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean', required: true },
      start: { type: 'number', required: true },
      end: { type: 'number', required: true },
      shadowedNodes: { type: 'number', required: true },
      shadowedTokens: { type: 'number', required: true },
      replacedRouteTokens: { type: 'number' },
      checkpointSeq: { type: 'number' },
      checkpointTokens: { type: 'number' },
      netEstimatedTokensSaved: { type: 'number' },
      savingsRatio: { type: 'number' },
      checkpointStillLarge: { type: 'boolean' },
      retrySuggested: { type: 'boolean' },
      message: { type: 'string', required: true },
    },
  } as const,
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
}

/**
 * Resolve the span-compaction engine owned by one agent.
 *
 * The engine lives in the agent's isolated preset group; prefer the agent's own
 * context, then fall back to the preset registry's `serviceFor` bridge.
 *
 * @param ctx - this plugin's context (holds `agentPresets` when available).
 * @param agent - the calling agent.
 * @returns the engine, or undefined when the session is not using this plugin.
 */
function engineFor(ctx: Context, agent: Agent): SpanCompactionEngine | undefined {
  // `agent.ctx` belongs to the agent's preset realm, which is where the
  // compaction engine actually lives. Property access on that proxy is gated by
  // inject; `get(name, false)` is the supported non-strict read that bypasses
  // the requirement without triggering `cannot get property ... without inject`.
  const fromAgent = (agent as unknown as { ctx?: Context }).ctx
  let viaAgent: unknown
  try {
    viaAgent = fromAgent?.get('compaction', false)
  } catch {
    viaAgent = undefined
  }
  if (isSpanEngine(viaAgent)) return viaAgent
  // Fall back to this plugin's own realm (host-level engine, when not isolated).
  let viaHost: unknown
  try {
    viaHost = ctx.get('compaction', false)
  } catch {
    viaHost = undefined
  }
  return isSpanEngine(viaHost) ? viaHost : undefined
}

/** Whether a resolved service is this plugin's engine (has the new method). */
function isSpanEngine(value: unknown): value is SpanCompactionEngine {
  return value !== null && typeof value === 'object'
    && typeof (value as SpanCompactionEngine).compactRangeWithSummary === 'function'
}

/**
 * Read a short text preview of one surface node.
 * @param session - owner of the node.
 * @param seq - surface seq to preview.
 * @returns up to PREVIEW_CHARS of the node's text, with whitespace collapsed.
 */
function previewNode(session: Session, seq: SessionSeq): string {
  const event = session.eventAt(seq)
  if (event === undefined) return ''
  const message = deriveEventMessage(event)
  if (message === null) return ''
  const parts: string[] = []
  for (const block of message.content) {
    if (block.type === 'text' && block.text.trim().length > 0) parts.push(block.text)
  }
  const text = parts.join(' ').replace(/\s+/g, ' ').trim()
  if (text.length > 0) return Array.from(text).slice(0, PREVIEW_CHARS).join('')
  // Tool-bearing nodes often carry no text block; a role label still identifies them.
  return `⟨${message.role} message⟩`
}

/**
 * `user/message` source kinds that represent genuine conversational or task
 * input worth considering as compaction candidates and safe to quote as
 * reference previews. Runtime/system injections (`skill-catalog`, `ptc-mode`,
 * `runtime-context`, `time-context`, `subagent-settled`, `compact-checkpoint`,
 * `dsh-span-compaction`, etc.) are intentionally excluded.
 */
export const ACTIONABLE_USER_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'user',
  'agent-message',
  'team-message',
  'user-question-reply',
  'schedule',
  'goal',
])

/**
 * Whether a surface node is a compaction checkpoint, i.e. a summary that may
 * itself still be worth recompressing.
 */
export function isCompactionCheckpointNode(session: Session, seq: SessionSeq): boolean {
  const event = session.eventAt(seq)
  return event?.type === 'user/message' && event.data.source?.kind === 'compact-checkpoint'
}

/**
 * Whether a single surface node represents conversational history the model
 * may compact: ordinary user/agent/team/question-reply/schedule/goal messages,
 * assistant replies, tool results, or an old compaction checkpoint. Checkpoints
 * are eligible for recursive compaction because a summary is not guaranteed to
 * stay small. Plugin reminders and runtime/system injections remain excluded.
 *
 * Shared by reminder pre-checking and inline snapshot preview allowlisting so
 * both paths apply the exact same source rules.
 */
export function isActionableCandidateNode(session: Session, seq: SessionSeq): boolean {
  const event = session.eventAt(seq)
  if (event === undefined) return false
  if (event.type === 'assistant/message' || event.type === 'tool/result') return true
  if (event.type === 'user/message') {
    const kind = event.data.source?.kind as string | undefined
    return kind === undefined || ACTIONABLE_USER_SOURCE_KINDS.has(kind) || kind === 'compact-checkpoint'
  }
  return false
}

/**
 * Read a bounded preview for an inline reminder candidate.
 *
 * Reuses {@link isActionableCandidateNode} so only conversational history
 * already visible to the model may be quoted as reference data. Large old
 * checkpoints are included because they are valid recursive-compaction
 * targets. Plugin reminders, runtime context and other source kinds are
 * excluded rather than guessed from their text. Truncation counts Unicode code
 * points via {@link previewNode}.
 *
 * @param session - session owning the candidate node.
 * @param seq - surface seq to preview (range start, range end, or single node).
 * @returns a bounded preview, or undefined when the node is not quotable.
 */
export function previewInlineTarget(session: Session, seq: SessionSeq): string | undefined {
  if (!isActionableCandidateNode(session, seq)) return undefined
  const preview = previewNode(session, seq)
  return preview.length > 0 ? preview : undefined
}

/**
 * Whether a cut immediately before `seq` is tool-pairing balanced.
 * @param session - owner of the node.
 * @param seq - surface seq to check.
 * @returns true when no tool call crosses the leading cut.
 */
function safeBalancedBefore(session: Session, seq: SessionSeq): boolean {
  try {
    return toolPairingBalancedBefore(session, seq)
  } catch {
    return false
  }
}

/**
 * Whether a cut immediately after `seq` is tool-pairing balanced.
 * @param session - owner of the node.
 * @param seq - surface seq to check.
 * @returns true when no tool call crosses the trailing cut.
 */
function safeBalancedAfter(session: Session, seq: SessionSeq): boolean {
  try {
    return toolPairingBalancedAfter(session, seq)
  } catch {
    return false
  }
}

/**
 * Find the log seq of the durable `turn/start` marker that opened the current turn.
 *
 * The marker is positional truth: every event appended during the turn has a
 * larger seq, so the turn's own content can be excluded without guessing from
 * message text (runtime reminders, checkpoint cards and tool-schema notices all
 * arrive as user-role messages too).
 *
 * @param session - session whose log is scanned.
 * @returns the seq of the newest `turn/start`, or undefined when the log has none.
 */
function currentTurnStart(session: Session): SessionSeq | undefined {
  for (let seq = (session.seq as number) - 1; seq >= 0; seq -= 1) {
    const event = session.eventAt(seq as SessionSeq)
    if (event !== undefined && event.type === 'turn/start') return seq as SessionSeq
  }
  return undefined
}

/**
 * Priced tokens of one inclusive index range in the surface node list.
 * @param prefix - running totals, `prefix[i]` summing nodes `0..i`.
 * @param from - inclusive first node index.
 * @param to - inclusive last node index.
 * @returns the summed route price of the range.
 */
function spanTokens(prefix: readonly number[], from: number, to: number): number {
  return prefix[to]! - (from > 0 ? prefix[from - 1]! : 0)
}

/** One surface-order block that is expressible as a single seq interval. */
export interface RangeBlock {
  /** First surface index of the block. */
  readonly from: number
  /** Last surface index of the block. */
  readonly to: number
}

/**
 * Choose ready-made range blocks over a surface segment.
 *
 * Block size is a suggestion: the model writes the summary and nothing is
 * replayed, so the replay budget does not apply here. With multiple slots, each
 * block aims for a share of the supplied mass; the last slot uses the last
 * balanced end. Unbalanced edges and gaps can leave parts uncovered, and an
 * individual block can be smaller than the minimum.
 *
 * Seq values identify endpoints; their numeric order is irrelevant. Native
 * compaction resolves both on the surface and selects the intervening nodes.
 *
 * @param nodes - surface nodes in head-to-tail order.
 * @param canStart - surface indices whose leading cut is balanced.
 * @param canEnd - one flag per surface index whose trailing cut is balanced.
 * @param lastIndex - last surface index that may end a block.
 * @param compactableTokens - priced tokens used to size and gate the plan.
 * @param mass - priced tokens between two surface indices, inclusive.
 * @param maxRanges - maximum blocks to emit; one selects the widest balanced block.
 * @param minRangeTokens - minimum supplied mass needed to plan blocks.
 * @returns the blocks, in surface order.
 */
export function planRangeBlocks(
  nodes: readonly { readonly seq: number }[],
  canStart: readonly number[],
  canEnd: Uint8Array,
  lastIndex: number,
  compactableTokens: number,
  mass: (from: number, to: number) => number,
  maxRanges: number = MAX_RANGES,
  minRangeTokens: number = MIN_RANGE_TOKENS,
): RangeBlock[] {
  const blocks: RangeBlock[] = []
  if (canStart.length === 0 || compactableTokens < minRangeTokens || maxRanges < 1 || lastIndex >= nodes.length) return blocks
  const lastBalancedEnd = (from: number): number => {
    for (let index = lastIndex; index >= from; index -= 1) {
      if (canEnd[index] === 1) return index
    }
    return -1
  }
  const targetMass = Math.max(minRangeTokens, Math.round(compactableTokens / maxRanges))
  let cursor = 1
  let startIndex = canStart[0]!
  while (blocks.length < maxRanges && cursor <= canStart.length) {
    let endIndex = -1
    if (blocks.length === maxRanges - 1) {
      endIndex = lastBalancedEnd(startIndex)
    } else {
      for (let index = startIndex; index <= lastIndex; index += 1) {
        if (canEnd[index] === 1 && mass(startIndex, index) >= targetMass) {
          endIndex = index
          break
        }
      }
      if (endIndex < 0) endIndex = lastBalancedEnd(startIndex)
    }
    if (endIndex < startIndex) {
      if (cursor >= canStart.length) break
      startIndex = canStart[cursor]!
      cursor += 1
      continue
    }
    blocks.push({ from: startIndex, to: endIndex })
    while (cursor < canStart.length && canStart[cursor]! <= endIndex) cursor += 1
    if (cursor >= canStart.length) break
    startIndex = canStart[cursor]!
    cursor += 1
  }
  return blocks
}

/** Options for opt-in current-turn candidate discovery. */
export interface CandidateOptions {
  currentTurnCandidates?: boolean
  currentTurnRetainSteps?: number
}

/**
 * Build priced, structurally balanced span offers for one session.
 * Earlier history gets at most one range and single-node targets; optional
 * current-turn candidates cover eligible earlier completed steps separately.
 * Oversized old checkpoints are offered for recursive compaction. `candidates`
 * ranks all offered spans by estimated net route tokens saved; those estimates
 * are not guarantees, and actual savings are measured after a commit.
 * These offers are not exhaustive or a guarantee of semantic safety.
 * @param ctx - plugin context supplying the token meter.
 * @param session - session whose surface is inspected.
 * @param options - current-turn candidate settings.
 * @returns the target value for the model.
 */
export function buildTargets(ctx: Context, session: Session, options: CandidateOptions = {}): TargetsValue {
  const measurement: TokenMeasurement = ctx.tokenMeter.measure(session)
  const nodes = measurement.nodes
  const turnStart = currentTurnStart(session)

  // Surface order is positional, not seq order: a compaction can insert a
  // fresh high-seq checkpoint into old history. Find the first current-turn
  // node, ignoring those checkpoints, to mark the end of finished history.
  let finished = 1
  if (turnStart === undefined) {
    finished = nodes.length
  } else {
    const marker = turnStart as number
    const firstCurrent = nodes.findIndex((node, index) => {
      if (index === 0 || (node.seq as number) <= marker) return false
      const event = session.eventAt(node.seq)
      // A new checkpoint may have replaced old history during this turn.
      return !(event?.type === 'user/message' && event.data.source?.kind === 'compact-checkpoint')
    })
    finished = firstCurrent < 0 ? nodes.length : firstCurrent
  }

  const prefix: number[] = []
  let running = 0
  for (const node of nodes) {
    running += node.tokens
    prefix.push(running)
  }

  // A range may START where the leading cut is balanced and END where the
  // trailing cut is balanced; a single-node target needs both. Requiring both
  // at once for every edge would hide most of a long history from the model.
  const canStart: number[] = []
  const canEnd = new Uint8Array(nodes.length)
  let compactableTokens = 0
  for (let index = 1; index < finished; index += 1) {
    const node = nodes[index]!
    compactableTokens += node.tokens
    if (safeBalancedBefore(session, node.seq)) canStart.push(index)
    if (safeBalancedAfter(session, node.seq)) canEnd[index] = 1
  }

  const withEstimates = (span: TargetSpan, replacesCheckpoint: boolean): TargetSpan => ({
    ...span,
    ...estimateCheckpointCost(span.tokens),
    ...(replacesCheckpoint ? { replacesCheckpoint: true } : {}),
  })

  const isCheckpointSpan = (from: number, to: number): boolean => {
    for (let index = from; index <= to; index += 1) {
      if (!isCompactionCheckpointNode(session, nodes[index]!.seq)) return false
    }
    return true
  }

  const makeTargets = (starts: number[], ends: Uint8Array): TargetSpan[] => starts
    .filter(index => ends[index] === 1
      && nodes[index]!.tokens >= MIN_TARGET_TOKENS
      && (!isCompactionCheckpointNode(session, nodes[index]!.seq)
        || nodes[index]!.tokens >= MIN_CHECKPOINT_RECOMPACT_TOKENS))
    .sort((left, right) => nodes[right]!.tokens - nodes[left]!.tokens)
    .slice(0, MAX_TARGETS)
    .sort((left, right) => left - right)
    .map(index => withEstimates({
      start: nodes[index]!.seq,
      end: nodes[index]!.seq,
      tokens: nodes[index]!.tokens,
      nodes: 1,
      preview: previewNode(session, nodes[index]!.seq),
    }, isCompactionCheckpointNode(session, nodes[index]!.seq)))

  const makeRanges = (starts: number[], ends: Uint8Array, last: number, tokens: number): TargetSpan[] => planRangeBlocks(
    nodes,
    starts,
    ends,
    last,
    tokens,
    (from, to) => spanTokens(prefix, from, to),
    1,
  ).filter(block => spanTokens(prefix, block.from, block.to) >= MIN_RANGE_TOKENS).map(block => withEstimates({
    start: nodes[block.from]!.seq,
    end: nodes[block.to]!.seq,
    tokens: spanTokens(prefix, block.from, block.to),
    nodes: block.to - block.from + 1,
    preview: previewNode(session, nodes[block.from]!.seq),
  }, isCheckpointSpan(block.from, block.to)))

  const targets = makeTargets(canStart, canEnd)
  const ranges = makeRanges(canStart, canEnd, finished - 1, compactableTokens)
  const currentTurnTargets: TargetSpan[] = []
  const currentTurnRanges: TargetSpan[] = []
  if (options.currentTurnCandidates && turnStart !== undefined) {
    const stepStarts: number[] = []
    const closedSteps: Array<{ start: number; end: number }> = []
    let openStep: number | undefined
    for (let seq = (turnStart as number) + 1; seq < (session.seq as number); seq += 1) {
      const event = session.eventAt(seq as SessionSeq)
      if (event?.type === 'step/start') {
        stepStarts.push(seq)
        openStep = seq
      } else if (event?.type === 'step/end' && openStep !== undefined) {
        closedSteps.push({ start: openStep, end: seq })
        openStep = undefined
      }
    }
    const requested = options.currentTurnRetainSteps
    const retain = typeof requested === 'number' && Number.isSafeInteger(requested) && requested >= 1 ? requested : 3
    const cutoff = stepStarts.length > retain ? stepStarts[stepStarts.length - retain]! : undefined
    if (cutoff !== undefined && stepStarts[0] !== undefined) {
      const inClosedStep = (seq: number): boolean => {
        let low = 0
        let high = closedSteps.length
        while (low < high) {
          const middle = (low + high) >>> 1
          if (closedSteps[middle]!.start < seq) low = middle + 1
          else high = middle
        }
        const step = closedSteps[low - 1]
        return step !== undefined && seq < step.end && step.end < cutoff
      }
      // Only assistant messages, tool results, this plugin's tagged nudges and
      // old checkpoints are eligible. Instructions and unknown message kinds
      // split blocks.
      // Require a known first step and a known recent-step cutoff, otherwise fail closed.
      let starts: number[] = []
      const ends = new Uint8Array(nodes.length)
      let mass = 0
      let last = -1
      const flush = () => {
        if (last < 0) return
        currentTurnTargets.push(...makeTargets(starts, ends))
        currentTurnRanges.push(...makeRanges(starts, ends, last, mass))
        starts = []
        mass = 0
        last = -1
      }
      for (let index = finished; index < nodes.length; index += 1) {
        const node = nodes[index]!
        const seq = node.seq as number
        const event = session.eventAt(node.seq)
        const source = event?.type === 'user/message' ? event.data.source : undefined
        const ownNudge = source?.kind === 'dsh-span-compaction' && 'form' in source && source.form === 'nudge'
        const eligible = event?.type === 'assistant/message' || event?.type === 'tool/result' || ownNudge
          || isCompactionCheckpointNode(session, node.seq)
        if (seq >= cutoff || !inClosedStep(seq) || !eligible) {
          flush()
          continue
        }
        mass += node.tokens
        last = index
        if (safeBalancedBefore(session, node.seq)) starts.push(index)
        if (safeBalancedAfter(session, node.seq)) ends[index] = 1
      }
      flush()
    }
  }

  // Many protected instruction nodes may split a long turn into many blocks.
  // Bound the response globally, not just within each individual block.
  const positions = new Map(nodes.map((node, index) => [node.seq, index]))
  const largestInSurfaceOrder = (spans: TargetSpan[], limit: number): TargetSpan[] => spans
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, limit)
    .sort((a, b) => positions.get(a.start)! - positions.get(b.start)!)

  const limitedTurnTargets = largestInSurfaceOrder(currentTurnTargets, MAX_TARGETS)
  const limitedTurnRanges = largestInSurfaceOrder(currentTurnRanges, MAX_RANGES)
  const firstOffer = uniqueSpanFilter()
  const candidates: CandidateSpan[] = [
    ...ranges.map(span => ({ ...span, kind: 'range' as const, scope: 'earlier_turns' as const })),
    ...targets.map(span => ({ ...span, kind: 'target' as const, scope: 'earlier_turns' as const })),
    ...limitedTurnRanges.map(span => ({ ...span, kind: 'current-turn-range' as const, scope: 'current_turn' as const })),
    ...limitedTurnTargets.map(span => ({ ...span, kind: 'current-turn-target' as const, scope: 'current_turn' as const })),
  ]
    .sort((left, right) => (left.scope === right.scope ? 0 : left.scope === 'earlier_turns' ? -1 : 1)
      || (right.estimatedNetTokensSaved ?? 0) - (left.estimatedNetTokensSaved ?? 0)
      || right.tokens - left.tokens
      || positions.get(left.start)! - positions.get(right.start)!)
    .filter(span => firstOffer(span.scope, span))
    .slice(0, MAX_CANDIDATES)

  return {
    targets,
    ranges,
    currentTurnTargets: limitedTurnTargets,
    currentTurnRanges: limitedTurnRanges,
    candidates,
    totalTokens: measurement.totalTokens,
    compactableTokens,
    note: 'candidates puts earlier history first, then ranks within each scope by estimatedNetTokensSaved, an estimate based on an assumed summary budget, not a guarantee; actual savings are measured after compact. ranges and targets are earlier history; currentTurnRanges and currentTurnTargets are separate opt-in, structurally balanced earlier current-turn candidates. A large old checkpoint (replacesCheckpoint) is a valid recursive-compaction target and is not skipped by default. Structural balance does not imply semantic safety: the model must exclude the current request, unfinished work, unanswered questions, pending approvals and anything still needed verbatim. Endpoints identify surface positions, not numeric seq intervals. Candidates are not exhaustive.',
  }
}

/**
 * Register `compact_targets` and `compact` on the global tool registry.
 * @param ctx - plugin context.
 */
export function registerCompressTools(ctx: Context, enabled: () => boolean = () => true, options: () => CandidateOptions = () => ({})): () => void {
  // `tools` is declared in this plugin's static inject, so the property is the
  // live registry (the same access pattern the first-party tool plugins use).
  const tools = ctx.tools
  const targets = defineTool({
    name: 'compact_targets',
    description: [
      'List candidate spans for model-driven compaction, plus what this conversation actually costs.',
      'Proactive policy: compact as soon as a coherent block of work is finished and will not be needed verbatim — after a task, a review round or a debugging session, and before starting a new phase. Do not wait for the user to ask and do not wait for context pressure; raw history is paid for on every later request.',
      '`candidates` puts earlier-history spans first, then ranks within each scope by estimatedNetTokensSaved: gross tokens minus an assumed framed checkpoint price. It also includes opt-in current-turn spans, ranked after earlier history; `ranges`, `targets`, `currentTurnRanges`, and `currentTurnTargets` expose the same offers by category. Estimated savings are not guarantees. Old checkpoints are eligible: `replacesCheckpoint` marks a large checkpoint that can be recompressed, so do not skip it merely because it is already a summary.',
      'All offers are structurally balanced only, not necessarily semantically safe. The model must evaluate every candidate. Endpoints are surface positions, not numerical seq intervals. The lists are not exhaustive.',
      'compactableTokens is the priced total of earlier history, not an estimate of semantic safety. A healthy session keeps totalTokens near 10% of the model window.',
      'Never include in a range: the current user request, unfinished work, unanswered user questions, pending approvals, or anything still needed verbatim.',
    ].join(' '),
    parameters: {},
    output: targetsOutput,
    execute: async (_args, exec) => {
      const agent = exec.agent
      if (agent === undefined) {
        throw new ToolContextUnavailableError('compact_targets requires a calling agent')
      }
      return buildTargets(ctx, agent.session, options())
    },
  })

  const compact = defineTool({
    name: 'compact',
    description: [
      'Replace one conversation range with a durable technical summary you write yourself; no auxiliary summarization request is sent and the range is never replayed to the model.',
      'Use it proactively at every milestone: when a block of work is done (task complete, review finished, debugging closed) and its details will not be needed verbatim, fold it now. Do not wait for the user to ask and do not wait for a reminder.',
      'Choose the range to maximise net reduction: prefer one large, contiguous, completed block over many small nodes, and use `compact_targets` candidates, which put earlier history first and rank each scope by estimatedNetTokensSaved. Old checkpoints are not automatically compact: a large checkpoint (replacesCheckpoint) is a valid recursive-compaction target. shadowedTokens is a separate heuristic estimate, not net savings.',
      'start and end must be surface seqs that do not split a tool call/result pair; an unbalanced pair fails the call — read the error and adjust the edge.',
      'Keep out of the range: the current user request, unfinished work, unanswered user questions, pending approvals, or anything still needed verbatim — carry needed context in the summary instead. Earlier completed stages of the current turn may be considered. Injected reminders are cheap to skip; old checkpoints are different because a summary can still be large, so check its token count and recompress a bulky checkpoint rather than assuming it is already small.',
      'After the commit, the result reports actual checkpointTokens and netEstimatedTokensSaved and sets retrySuggested when the checkpoint is still large or the saving is low; for a shorter follow-up, use checkpointSeq as both start and end, not the replaced endpoints.',
      'Compaction is expected, not optional: a long session stays affordable only while finished work keeps being folded into summaries, and the checkpoint card preserves what a later turn needs.',
    ].join(' '),
    parameters: {
      start: {
        type: 'number',
        required: true,
        description: 'Inclusive first surface seq of the range. Any balanced seq works; compact_targets offers candidates.',
      },
      end: {
        type: 'number',
        required: true,
        description: 'Inclusive last surface seq of the range. It must follow start on the surface, even if its numeric seq is smaller.',
      },
      summary: {
        type: 'string',
        required: true,
        description: 'The technical summary that replaces the range: objectives, decisions and why, constraints, progress, files and paths touched, verification results, and open work. Read like a handoff brief for someone continuing this task. Keep it far shorter than the range — aim for well under a tenth of the replaced tokens — and leave out anything the session or the files still carry. A large old checkpoint can be compacted again with a shorter summary.',
      },
      topic: {
        type: 'string',
        description: 'Optional short label for the checkpoint card.',
      },
    },
    output: compactOutput,
    execute: async (args, exec) => {
      const agent = exec.agent
      if (agent === undefined) throw new ToolContextUnavailableError('compact requires a calling agent')
      const engine = engineFor(ctx, agent)
      if (engine === undefined) {
        throw new ToolContextUnavailableError('compact requires the dsh-span-compaction engine on this session')
      }
      const start = args.start as unknown as SessionSeq
      const end = args.end as unknown as SessionSeq
      const summary = (args.summary as string).trim()
      if (summary.length === 0) throw new Error('compact: summary must not be empty')
      // Metrics are best effort and must never prevent or misreport a commit.
      let before: TokenMeasurement['nodes'] | undefined
      try { before = ctx.tokenMeter.measure(agent.session).nodes } catch { /* unavailable */ }
      try {
        const result = await engine.compactRangeWithSummary(start, end, agent, summary, exec.signal)
        let metrics: ReturnType<typeof measureCompaction> | undefined
        if (before !== undefined) {
          try {
            metrics = measureCompaction(before, result, ctx.tokenMeter.measure(agent.session).nodes, agent.session)
          } catch { /* compaction already committed; omit unavailable estimates */ }
        }
        const selfCheck = metrics === undefined ? undefined : assessCompactionMetrics(metrics)
        const selfCheckNotes: string[] = []
        if (selfCheck?.lowSavings === true && metrics?.netEstimatedTokensSaved !== undefined
          && metrics.replacedRouteTokens !== undefined) {
          const reclaimed = Math.max(0, Math.round((selfCheck.savingsRatio ?? 0) * 100))
          selfCheckNotes.push(
            `Self-check: the new checkpoint reclaims only ${reclaimed}% of the replaced route price (net estimated saving ${metrics.netEstimatedTokensSaved} tokens). Retry with a significantly shorter summary on the new checkpoint if that benefit is too low.`,
          )
        }
        if (selfCheck?.checkpointStillLarge === true && metrics?.checkpointTokens !== undefined) {
          selfCheckNotes.push(
            `Self-check: the framed checkpoint is still ${metrics.checkpointTokens} tokens. If context pressure remains high, compact that checkpoint again with a shorter summary instead of assuming a checkpoint is already compact.`,
          )
        }
        if (selfCheck?.retrySuggested && metrics?.checkpointSeq !== undefined) {
          selfCheckNotes.push(`To retry on the new checkpoint, use start=${metrics.checkpointSeq} and end=${metrics.checkpointSeq}.`)
        }
        return {
          ok: true,
          start,
          end,
          shadowedNodes: result.shadowedSeqs.length,
          shadowedTokens: result.shadowedTokenCount,
          ...(metrics?.replacedRouteTokens === undefined ? {} : { replacedRouteTokens: metrics.replacedRouteTokens }),
          ...(metrics?.checkpointSeq === undefined ? {} : { checkpointSeq: metrics.checkpointSeq }),
          ...(metrics?.checkpointTokens === undefined ? {} : { checkpointTokens: metrics.checkpointTokens }),
          ...(metrics?.netEstimatedTokensSaved === undefined ? {} : { netEstimatedTokensSaved: metrics.netEstimatedTokensSaved }),
          ...(selfCheck?.savingsRatio === undefined ? {} : { savingsRatio: selfCheck.savingsRatio }),
          ...(selfCheck === undefined ? {} : {
            checkpointStillLarge: selfCheck.checkpointStillLarge,
            retrySuggested: selfCheck.retrySuggested,
          }),
          message: [
            `Compacted surface positions ${start} to ${end}. shadowedTokens is a gross fixed-heuristic estimate, not route price or net savings. Route and checkpoint estimates are included only when attributable; their difference is not necessarily the change in total request price.`,
            ...selfCheckNotes,
          ].join(' '),
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          ok: false,
          start,
          end,
          shadowedNodes: 0,
          shadowedTokens: 0,
          message: `Compaction failed: ${message}`,
        }
      }
    },
  })

  // Older tool services resolve `when` per model step. Newer registry roots
  // removed conditional registrations; publish or withdraw the definitions when
  // the owning Loader commits the volatile setting instead.
  if (typeof (tools as unknown as { include?: unknown }).include !== 'function') {
    const register = tools.register.bind(tools) as unknown as (
      tool: typeof targets | typeof compact, options: { when: () => boolean },
    ) => () => void
    const disposeTargets = register(targets, { when: enabled })
    let disposeCompact: () => void
    try {
      disposeCompact = register(compact, { when: enabled })
    } catch (error) {
      disposeTargets()
      throw error
    }
    return () => { disposeCompact(); disposeTargets() }
  }

  let disposers: Array<() => void> = []
  const update = () => {
    const active = enabled()
    if (active === (disposers.length !== 0)) return
    if (!active) {
      for (const dispose of disposers.reverse()) dispose()
      disposers = []
      return
    }
    const first = tools.register(targets)
    try {
      disposers = [first, tools.register(compact)]
    } catch (error) {
      first()
      throw error
    }
  }
  update()
  let offUpdate: () => void
  try {
    offUpdate = ctx.on('loader/volatile-update', update)
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }

  return () => {
    offUpdate()
    for (const dispose of disposers.reverse()) dispose()
    disposers = []
  }
}
