/**
 * Model-facing compaction tools and the context-pressure reminder, plus the
 * configuration keys both read.
 *
 * These used to be a second Loader row of this package. A package may be the
 * source of only one client module row — `client-modules` refuses a package
 * that two active rows resolve to — so the hooks live in the engine entry and
 * register from there.
 *
 * The keys are flat, one per control on the settings page: the shared
 * `SettingsFormModel` addresses a field by its own name inside the section, so a
 * nested object would have no control that could edit it.
 *
 * @module dsh-span-compaction/hooks
 */

import type { Context } from '@deepseek-ai/cordis'
import { registerCompressTools } from './compress-tool.ts'
import { registerNudge, type NudgeWindowRule } from './nudge.ts'
import { readLive, type LiveValue } from './live-config.ts'

/** Configuration this module reads; every key is a volatile reference. */
export interface HooksConfig {
  /** Whether the model sees the compaction tools. */
  toolsEnabled?: LiveValue<boolean>
  currentTurnCandidates?: LiveValue<boolean>
  currentTurnRetainSteps?: LiveValue<number>
  /** Whether the context-pressure reminder may fire. */
  nudgeEnabled?: LiveValue<boolean>
  /** Whether strong reminders enforce a tool guard at turn start. */
  nudgeEnforce?: LiveValue<boolean>
  /** Context window ratio the reminder waits for. */
  nudgeRatio?: LiveValue<number>
  /** Share of the window from which eligible steps use the strong cadence. */
  nudgeStrongRatio?: LiveValue<number>
  /** Consecutive strong reminders, including the first. */
  nudgeStrongRepeats?: LiveValue<number>
  /** Include a bounded local candidate snapshot on turn-start and first strong reminders. */
  nudgeInlineTargets?: LiveValue<boolean>
  /** Absolute token floor the reminder waits for. */
  nudgeMinTokens?: LiveValue<number>
  nudgeWindowRules?: LiveValue<NudgeWindowRule[]>
  /** Admitted steps between two reminders. */
  nudgeEverySteps?: LiveValue<number>
  /** Whether the debug preview command is offered. */
  debugEnabled?: LiveValue<boolean>
}

/**
 * Register the tools and the reminder.
 *
 * Values are read through their volatile references on every step, so a saved
 * setting applies to the next step without restarting the entry.
 * @param ctx - context carrying `tools`; `tokenMeter` and `llm` reach it through inheritance.
 * @param config - resolved plugin configuration.
 * @returns a disposer removing both registrations.
 */
export function mountHooks(ctx: Context, config: HooksConfig): () => void {
  const toolsEnabled = () => readLive(config.toolsEnabled) !== false
  const candidateOptions = () => ({
    currentTurnCandidates: readLive(config.currentTurnCandidates) === true,
    currentTurnRetainSteps: readLive(config.currentTurnRetainSteps),
  })
  const stopTools = registerCompressTools(ctx, toolsEnabled, candidateOptions)
  // A reminder without the tools would point the model at two tools it cannot
  // call, so hiding the tools pauses the reminder instead of leaving it to fire.
  const stopNudge = registerNudge(ctx, () => ({
    enabled: toolsEnabled() && readLive(config.nudgeEnabled) !== false,
    enforce: readLive(config.nudgeEnforce),
    ratio: readLive(config.nudgeRatio),
    strongRatio: readLive(config.nudgeStrongRatio),
    strongRepeats: readLive(config.nudgeStrongRepeats),
    inlineTargets: readLive(config.nudgeInlineTargets),
    minTokens: readLive(config.nudgeMinTokens),
    windowRules: readLive(config.nudgeWindowRules),
    everySteps: readLive(config.nudgeEverySteps),
  }), candidateOptions)
  return () => {
    stopNudge()
    stopTools()
  }
}
