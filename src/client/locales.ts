/**
 * The settings page's copy.
 *
 * The dictionaries are TypeScript constants rather than the `locale/*.json`
 * files in this repository, because the locale service's `register` takes
 * dictionaries by value and nothing in the client bundle reads a JSON file at
 * runtime. The JSON files stay the translator-facing source for the plugin
 * listing's `meta`, which the Host reads.
 *
 * @module dsh-span-compaction/client/locales
 */

import type { SettingsFormLabels } from '@deepseek-ai/dsh-client-ui-primitives'

/** Locale namespace this bundle owns. */
export const LOCALE_NS = 'dsh-span-compaction'

/** Locale keys the page renders. */
export type LocaleKey =
  | 'title' | 'summary'
  | 'budget' | 'budgetHint'
  | 'threshold' | 'thresholdHint'
  | 'tools' | 'toolsHint'
  | 'currentTurn' | 'currentTurnHint' | 'retainSteps' | 'retainStepsHint'
  | 'nudge' | 'nudgeHint'
  | 'enforce' | 'enforceHint'
  | 'ratio' | 'ratioHint'
  | 'strongRatio' | 'strongRatioHint'
  | 'strongRepeats' | 'strongRepeatsHint'
  | 'inlineTargets' | 'inlineTargetsHint'
  | 'minTokens' | 'minTokensHint'
  | 'everySteps' | 'everyStepsHint'
  | 'windowRules' | 'windowRulesHint' | 'windowRulesInvalid' | 'windowMax' | 'windowRatio' | 'windowStrong' | 'windowMin' | 'rule' | 'addRule' | 'removeRule' | 'noRules'
  | 'approval' | 'approvalHint' | 'targets' | 'targetsHint'
  | 'debug' | 'debugHint'
  | 'overridden' | 'reset' | 'invalid'
  | 'unavailable' | 'readOnly' | 'saveFailed' | 'save' | 'saving'

/** English copy. */
export const en: Record<LocaleKey, string> = {
  title: 'Span compaction',
  summary: 'Replay budget, model compaction tools, and the context-pressure reminder.',
  budget: 'Replay budget (tokens)',
  budgetHint: 'Default 160,000. Set 0 for unlimited replay on the first automatic compaction attempt. With 0 or a value above the default, a failure retries once at the default. Model and proxy limits still apply. This does not affect manual /compact.',
  threshold: 'Automatic compaction threshold',
  thresholdHint: 'Default 0.8: share of the routed model window at which a step-boundary compaction runs. A model that declares a 1M-token window puts 0.8 near 840,000 tokens, so only a much smaller value fires on ordinary sessions.',
  tools: 'Compaction tools',
  toolsHint: 'Default on. Hiding the tools does not disable the automatic compaction fallback, and reminders pause while they are hidden.',
  currentTurn: 'Suggest earlier parts of the current turn',
  currentTurnHint: 'Default off. When enabled, the candidate tool may offer structurally balanced older parts of the current turn. This does not establish semantic safety: the model must preserve the request, pending work and anything still needed.',
  retainSteps: 'Recent current-turn steps to retain',
  retainStepsHint: 'Default 3; at least 1. Recent steps are excluded from current-turn suggestions, which also protect the current user request.',
  nudge: 'Context-pressure reminder',
  nudgeHint: 'Default on. Reminders never compact by themselves.',
  enforce: 'Enforce strong reminders',
  enforceHint: 'Default off. A high-pressure new turn briefly blocks other tools. A candidate lookup, compaction result, or first blocked call releases the guard on the next step; it does not guarantee a compaction attempt. Turning this off lifts the block without disabling reminders.',
  ratio: 'Reminder context ratio',
  ratioHint: 'Default 0.2. Above 0 and at most 1; the token floor must be reached as well.',
  strongRatio: 'Strong reminder threshold',
  strongRatioHint: 'Default 0.25. At this share of the window eligible steps carry consecutive reminders before cooldown; a declined compaction pauses them for the rest of that turn.',
  strongRepeats: 'Consecutive strong reminders',
  strongRepeatsHint: 'Default 3; integer 1–10. The first reminder counts toward the total; after reminders on consecutive steps reach this count, the strong cadence enters cooldown. Setting 2 is recommended when inline candidate snapshots are enabled.',
  inlineTargets: 'Inline candidate snapshot',
  inlineTargetsHint: 'Default off. Includes up to 5 locally pre-checked candidates on turn-start reminders and the first strong reminder of each burst. Earlier turns come first and each scope is ranked by estimated net savings; large old checkpoints can appear as recompression targets. Structural boundaries are pre-checked by the plugin, not a guarantee of semantic safety.',
  minTokens: 'Minimum tokens before a reminder',
  minTokensHint: 'Default 100,000. With an unknown context window, twice this count is required.',
  everySteps: 'Steps between reminders',
  everyStepsHint: 'Default 10. Actual priced context occupancy, not growth alone, triggers reminders; cooldown does not apply within a strong-reminder burst.',
  windowRules: 'Window-specific reminder rules',
  windowRulesHint: 'Default: no rules. Window values must be unique. A rule matches when the absolute difference from the model window is at most 10% of the rule window value. The smallest difference wins; ties favor the larger rule value. If none matches or the window is unknown, the global reminder settings apply.',
  windowRulesInvalid: 'Use unique positive integer window values, ratios from 0.01 to 1, a strong ratio at least as large as the ratio, and non-negative integer minimum tokens.',
  windowMax: 'Rule window tokens', windowRatio: 'Ratio', windowStrong: 'Strong ratio', windowMin: 'Minimum tokens',
  rule: 'Rule', addRule: 'Add rule', removeRule: 'Remove rule', noRules: 'No window-specific rules.',
  approval: 'Ask before compacting',
  approvalHint: 'Default on. Interactive policies request approval for compact; Full access does not prompt. When off, the plugin skips downstream pre-execute policies for compact. Auto review can still run if it comes first, including after a reload. Built-in guards still apply.',
  targets: 'Exempt the candidate list',
  targetsHint: 'Default on. The plugin skips downstream pre-execute policies for compact_targets. Auto review can still run if it comes first.',
  debug: 'Enable debugging',
  debugHint: 'Default off. Exposes /span-compaction-debug, which previews the pressure confirmation dialog. Reject and confirm both only close the dialog: no reminder is sent, nothing is compacted, and no state changes. The command returns an error while the session is running; turning this off removes it.',
  overridden: 'Overridden',
  reset: 'Reset to inherited value',
  invalid: 'Enter a number, or leave blank to use the default.',
  unavailable: 'This plugin is not loaded, so it cannot be configured right now.',
  readOnly: 'This deployment stores settings read-only.',
  saveFailed: 'The deployment did not accept these values; they were left for you to correct.',
  save: 'Save',
  saving: 'Saving…',
}

/** Simplified Chinese copy. */
export const zh: Record<LocaleKey, string> = {
  title: '分段压缩',
  summary: '重放预算、模型压缩工具与上下文压力提醒。',
  budget: '重放预算（token）',
  budgetHint: '默认 160,000。设为 0 时，自动压缩不限制重放长度。预算为 0 或超过默认值时，失败后用默认预算重试一次。仍受模型和代理的请求上限约束，不影响手动 /compact。',
  threshold: '自动压缩阈值',
  thresholdHint: '默认 0.8：计费上下文达到所路由模型窗口的这个比例时，在步边界自动压缩。模型窗口声明为 1M 时，0.8 约等于 840,000 token，普通会话只有明显调小才会触发。',
  tools: '压缩工具',
  toolsHint: '默认开启。关闭工具不会停止自动压缩兜底；工具关闭期间提醒也会暂停。',
  currentTurn: '推荐当前轮次较早片段',
  currentTurnHint: '默认关闭。开启后，候选工具可推荐当前轮次中结构完整的较早片段；结构完整不代表内容安全，模型仍须保留用户请求、待办及继续工作所需的信息。',
  retainSteps: '当前轮次保留的最近步数',
  retainStepsHint: '默认 3，最少 1。当前轮次候选排除最近这些步骤，并保护本轮用户请求。',
  nudge: '上下文压力提醒',
  nudgeHint: '默认开启。提醒不会自行压缩。',
  enforce: '强提醒工具拦截',
  enforceHint: '默认关闭。新一轮开始时若达到强提醒阈值，会短暂拦截其他工具；候选查询结束、压缩结束或首次拦截后，下一步解除，不保证一定执行压缩。关闭本开关会解除拦截，提醒不受影响。',
  ratio: '提醒上下文比例',
  ratioHint: '默认 0.2。大于 0 且不超过 1，并需同时达到最低 token 数。',
  strongRatio: '强提醒阈值',
  strongRatioHint: '默认 0.25。达到窗口该比例后符合条件的步骤连续提醒指定次数，再进入冷却；用户拒绝压缩只暂停当前轮次的强提醒。',
  strongRepeats: '连续强提醒次数',
  strongRepeatsHint: '默认 3，范围为 1–10 的整数。首条提醒计入总次数；连续步骤提醒达到此次数后进入冷却。开启提醒内联候选快照时建议设为 2。',
  inlineTargets: '提醒内联候选快照',
  inlineTargetsHint: '默认关闭。开启后在新轮首步提醒和每轮连续强提醒的第 1 次中附带至多 5 条本地候选；更早轮次优先，每个范围内按预计净节省排序，较大的旧检查点可作为再次压缩目标。结构边界已由插件初步校验，不代表语义安全。',
  minTokens: '触发提醒的最少 token',
  minTokensHint: '默认 100,000。模型窗口未知时，需达到该数值的两倍。',
  everySteps: '提醒间隔步数',
  everyStepsHint: '默认 10。按实际计费上下文占用触发，而非只看新增内容；连续强提醒期间不受间隔限制。',
  windowRules: '分窗口提醒规则',
  windowRulesHint: '默认无规则。规则窗口值不得重复；模型窗口与规则窗口值的绝对差不超过规则窗口值的 10% 时匹配。取绝对差最小的规则，平局取较大规则窗口值；未匹配或窗口未知时使用全局提醒设置。',
  windowRulesInvalid: '规则窗口值须为不重复的正整数；比例须为 0.01 至 1，强提醒比例不得低于提醒比例；最低 token 须为非负整数。',
  windowMax: '规则窗口 token', windowRatio: '提醒比例', windowStrong: '强提醒比例', windowMin: '最低 token',
  rule: '规则', addRule: '添加规则', removeRule: '删除规则', noRules: '暂无分窗口规则。',
  approval: '压缩前请求确认',
  approvalHint: '默认开启。交互式策略下 compact 会请求确认；“完全权限”档无需确认。关闭后，插件会为 compact 跳过其后的预执行策略。Auto 审查若先执行（包括重载后），仍可能触发。内置 guard 不受此设置影响。',
  targets: '候选列表免审查',
  targetsHint: '默认开启。插件会为 compact_targets 跳过其后的预执行策略；Auto 审查若先执行，仍可能触发。',
  debug: '打开调试功能',
  debugHint: '默认关闭。开启后提供 /span-compaction-debug 命令，只预览压力确认弹窗；点击拒绝或确认都只关闭弹窗，不发送提醒、不压缩，也不改变任何状态。会话运行中执行会返回错误；关闭后移除该命令。',
  overridden: '已覆盖',
  reset: '恢复继承值',
  invalid: '请输入数字；留空表示使用默认值。',
  unavailable: '此插件当前未加载，无法配置。',
  readOnly: '此部署的配置为只读。',
  saveFailed: '部署没有接受这些值，已保留给你修改。',
  save: '保存',
  saving: '正在保存…',
}

/**
 * Pick this bundle's dictionary for a language tag.
 * @param language - the client's active language tag.
 * @returns the dictionary to read.
 */
export function dictionaryFor(language: unknown): Record<string, string> {
  return typeof language === 'string' && language.toLowerCase().startsWith('zh') ? zh : en
}

/**
 * The form frame's copy.
 * @param t - the bound copy resolver.
 * @returns the labels `SettingsForm` renders.
 */
export function formLabels(t: (key: LocaleKey) => string): SettingsFormLabels {
  return {
    unavailable: t('unavailable'),
    readOnly: t('readOnly'),
    saveFailed: t('saveFailed'),
    save: t('save'),
    saving: t('saving'),
  }
}
