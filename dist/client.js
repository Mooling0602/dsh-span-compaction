window.__ModuleLoader__.load({
  id: "dsh-span-compaction",
  factory: (require) => {
    var module = { exports: {} };
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.ts
var index_exports = {};
__export(index_exports, {
  BUNDLE_NAME: () => BUNDLE_NAME,
  ENTRY_ID: () => ENTRY_ID,
  FIELDS: () => FIELDS,
  LOCALE_NS: () => LOCALE_NS,
  SpanCardController: () => SpanCardController,
  SpanSettingsPage: () => SpanSettingsPage,
  apply: () => apply,
  dictionaryFor: () => dictionaryFor,
  en: () => en,
  formLabels: () => formLabels,
  mountSettingsPage: () => mountSettingsPage,
  settingsBooleanField: () => settingsBooleanField,
  zh: () => zh
});
module.exports = __toCommonJS(index_exports);

// src/client/locales.ts
var LOCALE_NS = "dsh-span-compaction";
var en = {
  title: "Span compaction",
  summary: "Replay budget, model compaction tools, and the context-pressure reminder.",
  budget: "Replay budget (tokens)",
  budgetHint: "Default 160,000. Set 0 for unlimited replay on the first automatic compaction attempt. With 0 or a value above the default, a failure retries once at the default. Model and proxy limits still apply. This does not affect manual /compact.",
  threshold: "Automatic compaction threshold",
  thresholdHint: "Default 0.8: share of the routed model window at which a step-boundary compaction runs. A model that declares a 1M-token window puts 0.8 near 840,000 tokens, so only a much smaller value fires on ordinary sessions.",
  tools: "Compaction tools",
  toolsHint: "Default on. Hiding the tools does not disable the automatic compaction fallback, and reminders pause while they are hidden.",
  currentTurn: "Suggest earlier parts of the current turn",
  currentTurnHint: "Default off. When enabled, the candidate tool may offer structurally balanced older parts of the current turn. This does not establish semantic safety: the model must preserve the request, pending work and anything still needed.",
  retainSteps: "Recent current-turn steps to retain",
  retainStepsHint: "Default 3; at least 1. Recent steps are excluded from current-turn suggestions, which also protect the current user request.",
  nudge: "Context-pressure reminder",
  nudgeHint: "Default on. Reminders never compact by themselves.",
  enforce: "Enforce strong reminders",
  enforceHint: "Default off. A high-pressure new turn briefly blocks other tools. A candidate lookup, compaction result, or first blocked call releases the guard on the next step; it does not guarantee a compaction attempt. Turning this off lifts the block without disabling reminders.",
  ratio: "Reminder context ratio",
  ratioHint: "Default 0.2. Above 0 and at most 1; the token floor must be reached as well.",
  strongRatio: "Strong reminder threshold",
  strongRatioHint: "Default 0.25. At this share of the window eligible steps carry consecutive reminders before cooldown; a declined compaction pauses them for the rest of that turn.",
  strongRepeats: "Consecutive strong reminders",
  strongRepeatsHint: "Default 3; integer 1–10. The first reminder counts toward the total; after reminders on consecutive steps reach this count, the strong cadence enters cooldown. Setting 2 is recommended when inline candidate snapshots are enabled.",
  inlineTargets: "Inline candidate snapshot",
  inlineTargetsHint: "Default off. Includes up to 5 locally pre-checked candidates on turn-start reminders and the first strong reminder of each burst. Earlier turns come first and each scope is ranked by estimated net savings; large old checkpoints can appear as recompression targets. Structural boundaries are pre-checked by the plugin, not a guarantee of semantic safety.",
  minTokens: "Minimum tokens before a reminder",
  minTokensHint: "Default 100,000. With an unknown context window, twice this count is required.",
  everySteps: "Steps between reminders",
  everyStepsHint: "Default 10. Actual priced context occupancy, not growth alone, triggers reminders; cooldown does not apply within a strong-reminder burst.",
  windowRules: "Window-specific reminder rules",
  windowRulesHint: "Default: no rules. Window values must be unique. A rule matches when the absolute difference from the model window is at most 10% of the rule window value. The smallest difference wins; ties favor the larger rule value. If none matches or the window is unknown, the global reminder settings apply.",
  windowRulesInvalid: "Use unique positive integer window values, ratios from 0.01 to 1, a strong ratio at least as large as the ratio, and non-negative integer minimum tokens.",
  windowMax: "Rule window tokens",
  windowRatio: "Ratio",
  windowStrong: "Strong ratio",
  windowMin: "Minimum tokens",
  rule: "Rule",
  addRule: "Add rule",
  removeRule: "Remove rule",
  noRules: "No window-specific rules.",
  approval: "Ask before compacting",
  approvalHint: "Default on. Interactive policies request approval for compact; Full access does not prompt. When off, the plugin skips downstream pre-execute policies for compact. Auto review can still run if it comes first, including after a reload. Built-in guards still apply.",
  targets: "Exempt the candidate list",
  targetsHint: "Default on. The plugin skips downstream pre-execute policies for compact_targets. Auto review can still run if it comes first.",
  debug: "Enable debugging",
  debugHint: "Default off. Exposes /span-compaction-debug, which previews the pressure confirmation dialog. Reject and confirm both only close the dialog: no reminder is sent, nothing is compacted, and no state changes. The command returns an error while the session is running; turning this off removes it.",
  overridden: "Overridden",
  reset: "Reset to inherited value",
  invalid: "Enter a number, or leave blank to use the default.",
  unavailable: "This plugin is not loaded, so it cannot be configured right now.",
  readOnly: "This deployment stores settings read-only.",
  saveFailed: "The deployment did not accept these values; they were left for you to correct.",
  save: "Save",
  saving: "Saving…"
};
var zh = {
  title: "分段压缩",
  summary: "重放预算、模型压缩工具与上下文压力提醒。",
  budget: "重放预算（token）",
  budgetHint: "默认 160,000。设为 0 时，自动压缩不限制重放长度。预算为 0 或超过默认值时，失败后用默认预算重试一次。仍受模型和代理的请求上限约束，不影响手动 /compact。",
  threshold: "自动压缩阈值",
  thresholdHint: "默认 0.8：计费上下文达到所路由模型窗口的这个比例时，在步边界自动压缩。模型窗口声明为 1M 时，0.8 约等于 840,000 token，普通会话只有明显调小才会触发。",
  tools: "压缩工具",
  toolsHint: "默认开启。关闭工具不会停止自动压缩兜底；工具关闭期间提醒也会暂停。",
  currentTurn: "推荐当前轮次较早片段",
  currentTurnHint: "默认关闭。开启后，候选工具可推荐当前轮次中结构完整的较早片段；结构完整不代表内容安全，模型仍须保留用户请求、待办及继续工作所需的信息。",
  retainSteps: "当前轮次保留的最近步数",
  retainStepsHint: "默认 3，最少 1。当前轮次候选排除最近这些步骤，并保护本轮用户请求。",
  nudge: "上下文压力提醒",
  nudgeHint: "默认开启。提醒不会自行压缩。",
  enforce: "强提醒工具拦截",
  enforceHint: "默认关闭。新一轮开始时若达到强提醒阈值，会短暂拦截其他工具；候选查询结束、压缩结束或首次拦截后，下一步解除，不保证一定执行压缩。关闭本开关会解除拦截，提醒不受影响。",
  ratio: "提醒上下文比例",
  ratioHint: "默认 0.2。大于 0 且不超过 1，并需同时达到最低 token 数。",
  strongRatio: "强提醒阈值",
  strongRatioHint: "默认 0.25。达到窗口该比例后符合条件的步骤连续提醒指定次数，再进入冷却；用户拒绝压缩只暂停当前轮次的强提醒。",
  strongRepeats: "连续强提醒次数",
  strongRepeatsHint: "默认 3，范围为 1–10 的整数。首条提醒计入总次数；连续步骤提醒达到此次数后进入冷却。开启提醒内联候选快照时建议设为 2。",
  inlineTargets: "提醒内联候选快照",
  inlineTargetsHint: "默认关闭。开启后在新轮首步提醒和每轮连续强提醒的第 1 次中附带至多 5 条本地候选；更早轮次优先，每个范围内按预计净节省排序，较大的旧检查点可作为再次压缩目标。结构边界已由插件初步校验，不代表语义安全。",
  minTokens: "触发提醒的最少 token",
  minTokensHint: "默认 100,000。模型窗口未知时，需达到该数值的两倍。",
  everySteps: "提醒间隔步数",
  everyStepsHint: "默认 10。按实际计费上下文占用触发，而非只看新增内容；连续强提醒期间不受间隔限制。",
  windowRules: "分窗口提醒规则",
  windowRulesHint: "默认无规则。规则窗口值不得重复；模型窗口与规则窗口值的绝对差不超过规则窗口值的 10% 时匹配。取绝对差最小的规则，平局取较大规则窗口值；未匹配或窗口未知时使用全局提醒设置。",
  windowRulesInvalid: "规则窗口值须为不重复的正整数；比例须为 0.01 至 1，强提醒比例不得低于提醒比例；最低 token 须为非负整数。",
  windowMax: "规则窗口 token",
  windowRatio: "提醒比例",
  windowStrong: "强提醒比例",
  windowMin: "最低 token",
  rule: "规则",
  addRule: "添加规则",
  removeRule: "删除规则",
  noRules: "暂无分窗口规则。",
  approval: "压缩前请求确认",
  approvalHint: "默认开启。交互式策略下 compact 会请求确认；“完全权限”档无需确认。关闭后，插件会为 compact 跳过其后的预执行策略。Auto 审查若先执行（包括重载后），仍可能触发。内置 guard 不受此设置影响。",
  targets: "候选列表免审查",
  targetsHint: "默认开启。插件会为 compact_targets 跳过其后的预执行策略；Auto 审查若先执行，仍可能触发。",
  debug: "打开调试功能",
  debugHint: "默认关闭。开启后提供 /span-compaction-debug 命令，只预览压力确认弹窗；点击拒绝或确认都只关闭弹窗，不发送提醒、不压缩，也不改变任何状态。会话运行中执行会返回错误；关闭后移除该命令。",
  overridden: "已覆盖",
  reset: "恢复继承值",
  invalid: "请输入数字；留空表示使用默认值。",
  unavailable: "此插件当前未加载，无法配置。",
  readOnly: "此部署的配置为只读。",
  saveFailed: "部署没有接受这些值，已保留给你修改。",
  save: "保存",
  saving: "正在保存…"
};
function dictionaryFor(language) {
  return typeof language === "string" && language.toLowerCase().startsWith("zh") ? zh : en;
}
function formLabels(t) {
  return {
    unavailable: t("unavailable"),
    readOnly: t("readOnly"),
    saveFailed: t("saveFailed"),
    save: t("save"),
    saving: t("saving")
  };
}

// src/client/settings-controller.ts
var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");

// src/client/fields.ts
var FIELDS = [
  { field: "spanBudgetTokens", kind: "number", label: "budget", hint: "budgetHint" },
  { field: "thresholdRatio", kind: "number", label: "threshold", hint: "thresholdHint" },
  { field: "toolsEnabled", kind: "switch", label: "tools", hint: "toolsHint" },
  { field: "currentTurnCandidates", kind: "switch", label: "currentTurn", hint: "currentTurnHint" },
  { field: "currentTurnRetainSteps", kind: "number", label: "retainSteps", hint: "retainStepsHint" },
  { field: "nudgeEnabled", kind: "switch", label: "nudge", hint: "nudgeHint" },
  { field: "nudgeEnforce", kind: "switch", label: "enforce", hint: "enforceHint" },
  { field: "nudgeRatio", kind: "number", label: "ratio", hint: "ratioHint" },
  { field: "nudgeStrongRatio", kind: "number", label: "strongRatio", hint: "strongRatioHint" },
  { field: "nudgeStrongRepeats", kind: "number", label: "strongRepeats", hint: "strongRepeatsHint" },
  { field: "nudgeInlineTargets", kind: "switch", label: "inlineTargets", hint: "inlineTargetsHint" },
  { field: "nudgeMinTokens", kind: "number", label: "minTokens", hint: "minTokensHint" },
  { field: "nudgeEverySteps", kind: "number", label: "everySteps", hint: "everyStepsHint" },
  { field: "approveCompact", kind: "switch", label: "approval", hint: "approvalHint" },
  { field: "exemptTargets", kind: "switch", label: "targets", hint: "targetsHint" },
  { field: "debugEnabled", kind: "switch", label: "debug", hint: "debugHint" }
];
var RULE_FIELD = "nudgeWindowRules";
var RULE_COLUMNS = ["maxWindowTokens", "ratio", "strongRatio", "minTokens"];
function settingsStrongRepeatsField() {
  return {
    field: "nudgeStrongRepeats",
    format: (value) => typeof value === "number" ? String(value) : "",
    parse: (text) => {
      const trimmed = text.trim();
      if (!trimmed) return { kind: "clear" };
      const value = Number(trimmed);
      return Number.isInteger(value) && value >= 1 && value <= 10 ? { kind: "set", value } : void 0;
    }
  };
}
function readRuleDrafts(text) {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
function settingsWindowRulesField() {
  return {
    field: RULE_FIELD,
    format: (value) => JSON.stringify(Array.isArray(value) ? value : []),
    parse: (text) => {
      let rows;
      try {
        rows = JSON.parse(text);
      } catch {
        return void 0;
      }
      if (!Array.isArray(rows)) return void 0;
      const seen = /* @__PURE__ */ new Set();
      const rules = [];
      for (const row of rows) {
        if (!row || typeof row !== "object") return void 0;
        const values = RULE_COLUMNS.map((key) => {
          const value = row[key];
          return typeof value === "number" || typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
        });
        const [maxWindowTokens, ratio, strongRatio, minTokens] = values;
        if (!Number.isSafeInteger(maxWindowTokens) || maxWindowTokens <= 0 || seen.has(maxWindowTokens) || !Number.isFinite(ratio) || ratio < 0.01 || ratio > 1 || !Number.isFinite(strongRatio) || strongRatio < ratio || strongRatio > 1 || !Number.isSafeInteger(minTokens) || minTokens < 0) return void 0;
        seen.add(maxWindowTokens);
        rules.push({ maxWindowTokens, ratio, strongRatio, minTokens });
      }
      return { kind: "set", value: rules };
    }
  };
}
function settingsBooleanField(field) {
  return {
    field,
    format: (value) => value === true ? "on" : value === false ? "off" : "",
    parse: (text) => {
      if (text === "on") return { kind: "set", value: true };
      if (text === "off") return { kind: "set", value: false };
      return void 0;
    }
  };
}

// src/client/settings-controller.ts
var SPECS = [...FIELDS.map((field) => field.kind === "switch" ? settingsBooleanField(field.field) : field.field === "nudgeStrongRepeats" ? settingsStrongRepeatsField() : (0, import_dsh_client_ui_primitives.settingsNumberField)(field.field)), settingsWindowRulesField()];
var SpanCardController = class {
  form;
  store;
  /** @param scope - the shared configuration form of this bundle's Host entry. */
  constructor(scope) {
    this.form = new import_dsh_client_ui_primitives.SettingsFormModel(scope, SPECS);
    this.store = this.form.bind(() => this.projection());
  }
  /**
   * Project the form onto the page's state.
   *
   * Rebuilt from the scope and the local drafts together, so a Host write and a
   * staged edit both reach the page through one snapshot.
   * @returns the frame's state plus one state per control.
   */
  projection() {
    const states = {};
    for (const field of FIELDS) states[field.field] = this.form.field(field.field);
    states[RULE_FIELD] = this.form.field(RULE_FIELD);
    return { ...this.form.shell(), ...states };
  }
  /**
   * Build the face the page's slot registration injects.
   * @returns the page's snapshot and the form's own actions.
   */
  inject() {
    return { hooks: { spanCard: this.store }, ...this.form.actions() };
  }
  /** Release the form's accepted-value subscription. */
  dispose() {
    this.form.dispose();
  }
};

// src/client/settings-page.tsx
var import_dsh_client_ui_primitives2 = require("@deepseek-ai/dsh-client-ui-primitives");
var import_jsx_runtime = require("react/jsx-runtime");
var STYLE = {
  field: { display: "flex", flexDirection: "column", gap: 6, padding: "12px 0", borderBottom: "0.5px solid var(--dsw-alias-border-l2)" },
  head: { display: "flex", alignItems: "center", gap: 8 },
  labelGroup: { display: "flex", alignItems: "center", gap: 4, flex: 1, minWidth: 0 },
  label: { fontSize: 13, fontWeight: 500, lineHeight: 1.5, color: "var(--dsw-alias-label-primary)" },
  badges: { display: "inline-flex", alignItems: "center", gap: 8 },
  reset: { border: "none", background: "none", padding: 0, font: "inherit", fontSize: 12, lineHeight: 1.5, color: "var(--dsw-alias-label-secondary)", cursor: "pointer" },
  hint: { margin: 0, fontSize: 12, lineHeight: 1.5, color: "var(--dsw-alias-label-tertiary)" },
  tag: { padding: "0 6px", border: "0.5px solid var(--dsw-alias-border-l2)", borderRadius: "var(--dsw-radius-sm)", fontSize: 12, lineHeight: "20px", color: "var(--dsw-alias-label-secondary)" },
  ruleList: { display: "flex", flexDirection: "column", gap: 12, margin: 0, padding: 0, listStyle: "none" },
  ruleCard: { minWidth: 0, border: "0.5px solid var(--dsw-alias-border-l4)", borderRadius: "var(--dsw-radius-lg)", padding: 12 },
  ruleHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12 },
  ruleTitle: { fontSize: 14, lineHeight: "22px", color: "var(--dsw-alias-label-primary)" },
  ruleGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 160px), 1fr))", gap: "12px 8px" },
  ruleLabel: { display: "flex", flexDirection: "column", minWidth: 0, gap: 6, color: "var(--dsw-alias-label-tertiary)", fontSize: 12, lineHeight: "18px" },
  input: { width: "100%", minWidth: 0, boxSizing: "border-box", height: 32, padding: "0 10px", border: "0.5px solid var(--dsw-alias-border-l4)", borderRadius: "var(--dsw-radius-md)", background: "var(--dsw-alias-bg-layer-1)", font: "inherit", fontSize: 14, lineHeight: "22px", color: "var(--dsw-alias-label-primary)" },
  action: { boxSizing: "border-box", display: "inline-flex", alignItems: "center", minHeight: 32, padding: "0 10px", border: "0.5px solid var(--dsw-alias-border-l3)", borderRadius: "var(--dsw-radius-md)", background: "transparent", color: "var(--dsw-alias-label-primary)", font: "inherit", fontSize: 12, lineHeight: "18px", cursor: "pointer" },
  empty: { margin: 0, padding: 12, border: "1px dashed var(--dsw-alias-border-l3)", borderRadius: "var(--dsw-radius-lg)", color: "var(--dsw-alias-label-tertiary)", fontSize: 12, lineHeight: "18px" },
  error: { margin: 0, fontSize: 12, lineHeight: "18px", color: "var(--dsw-alias-state-error-primary)" }
};
function SwitchField(props) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: STYLE.field, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: STYLE.head, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: STYLE.labelGroup, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: STYLE.label, children: props.label }) }),
      props.state.overridden ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { style: STYLE.badges, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: STYLE.tag, children: props.overriddenLabel }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: STYLE.reset, disabled: props.disabled, onClick: props.onReset, children: props.resetLabel })
      ] }) : null,
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        import_dsh_client_ui_primitives2.Switch,
        {
          checked: props.state.text === "on",
          label: props.label,
          disabled: props.disabled,
          onChange: props.onChange
        }
      )
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { style: STYLE.hint, children: props.hint })
  ] });
}
function SpanSettingsPage(props) {
  const state = props.useSpanCard((snapshot) => snapshot);
  const { t } = props;
  if (props.view === "summary") return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_jsx_runtime.Fragment, { children: t("summary") });
  const disabled = !state.writable || state.saving;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_dsh_client_ui_primitives2.SettingsForm, { labels: formLabels(t), state, onSave: props.save, onDiscard: props.discard, children: [
    FIELDS.map((field) => field.kind === "switch" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
      SwitchField,
      {
        label: t(field.label),
        hint: t(field.hint),
        state: state[field.field],
        disabled,
        overriddenLabel: t("overridden"),
        resetLabel: t("reset"),
        onChange: (next) => {
          props.edit(field.field, next ? "on" : "off");
        },
        onReset: () => {
          props.resetField(field.field);
        }
      },
      field.field
    ) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
      ValueField,
      {
        field,
        state: state[field.field],
        t,
        disabled,
        onEdit: (text) => {
          props.edit(field.field, text);
        },
        onReset: () => {
          props.resetField(field.field);
        }
      },
      field.field
    )),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
      WindowRulesField,
      {
        state: state.nudgeWindowRules,
        disabled,
        t,
        onEdit: (text) => {
          props.edit(RULE_FIELD, text);
        },
        onReset: () => {
          props.resetField(RULE_FIELD);
        }
      }
    )
  ] });
}
function WindowRulesField(props) {
  const { state, disabled, t } = props;
  const rows = readRuleDrafts(state.text);
  const labels = [t("windowMax"), t("windowRatio"), t("windowStrong"), t("windowMin")];
  const update = (next) => {
    props.onEdit(JSON.stringify(next));
  };
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: STYLE.field, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: STYLE.head, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: STYLE.labelGroup, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: STYLE.label, children: t("windowRules") }) }),
      state.overridden ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { style: STYLE.badges, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: STYLE.tag, children: t("overridden") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: STYLE.reset, disabled, onClick: props.onReset, children: t("reset") })
      ] }) : null
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { style: STYLE.hint, children: t("windowRulesHint") }),
    rows.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { style: STYLE.empty, children: t("noRules") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { style: STYLE.ruleList, children: rows.map((row, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { style: STYLE.ruleCard, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: STYLE.ruleHead, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { style: STYLE.ruleTitle, children: [
          t("rule"),
          " ",
          index + 1
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            style: STYLE.action,
            disabled,
            "aria-label": `${t("removeRule")} ${index + 1}`,
            onClick: () => update(rows.filter((_, i) => i !== index)),
            children: t("removeRule")
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: STYLE.ruleGrid, children: RULE_COLUMNS.map((column, columnIndex) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { style: STYLE.ruleLabel, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: labels[columnIndex] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "input",
          {
            type: "number",
            "aria-label": `${labels[columnIndex]} ${index + 1}`,
            value: row[column] ?? "",
            "aria-describedby": state.invalid ? "span-window-rules-error" : void 0,
            style: STYLE.input,
            min: column === "maxWindowTokens" ? 1 : column === "minTokens" ? 0 : 0.01,
            max: column === "ratio" || column === "strongRatio" ? 1 : void 0,
            step: column === "ratio" || column === "strongRatio" ? "any" : 1,
            disabled,
            onChange: (event) => update(rows.map((item, i) => i === index ? { ...item, [column]: event.currentTarget.value } : item))
          }
        )
      ] }, column)) })
    ] }, index)) }),
    state.invalid ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: "span-window-rules-error", role: "alert", style: STYLE.error, children: t("windowRulesInvalid") }) : null,
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", style: STYLE.action, disabled, onClick: () => update([...rows, { maxWindowTokens: "", ratio: "", strongRatio: "", minTokens: "" }]), children: [
      "＋ ",
      t("addRule")
    ] }) })
  ] });
}
function ValueField(props) {
  const { t, field } = props;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    import_dsh_client_ui_primitives2.SettingsValueField,
    {
      id: `plugin-config-span-${field.field}`,
      label: t(field.label),
      hint: t(field.hint),
      overriddenLabel: t("overridden"),
      resetLabel: t("reset"),
      invalidLabel: t("invalid"),
      disabled: props.disabled,
      numeric: field.kind === "number",
      ...props.state,
      onEdit: props.onEdit,
      onReset: props.onReset
    }
  );
}

// src/client/pressure-approval.tsx
var PRESSURE_CONFIRM_ID = "span-compaction-pressure-confirm";
function selectPressureApproval(owner) {
  const pending = owner.pendingInteraction;
  if (!pending || pending.kind !== "question" || !Array.isArray(pending.questions) || pending.questions.length !== 1 || pending.review !== void 0) return null;
  const item = pending.questions[0];
  const intent = item?.intent;
  if (!item || item.id !== PRESSURE_CONFIRM_ID || intent?.kind !== "approval" || item.multiSelect === true || intent.always !== void 0 || intent.remember !== void 0 || typeof pending.answer !== "function" || typeof pending.getSnapshot !== "function") return null;
  const { approve, reject } = intent;
  const options = item.options ?? [];
  if (approve !== "确定" || reject !== "不用了" || options?.length !== 2 || !options.some((option) => option.label === approve) || !options.some((option) => option.label === reject)) return null;
  return { pending, item, approve, reject };
}
function PressureApproval({ matched: { pending, item, approve, reject }, renderFactorySlot, resolveText }) {
  const display = item.intent?.display;
  const localize = resolveText ?? ((text) => text.en);
  const title = display?.question === void 0 ? item.question : localize(display.question);
  const description = display?.detail === void 0 ? item.detail : localize(display.detail);
  const allowLabel = display?.approve === void 0 ? approve : localize(display.approve);
  const answer = (label) => pending.answer({ answers: [{ id: item.id, selected: [label] }] });
  return renderFactorySlot("conversation.approval.card", {
    requestKey: pending.key,
    title,
    ...description === void 0 ? {} : { description },
    allowLabel,
    canAnswer: () => {
      const snapshot = pending.getSnapshot();
      return snapshot.channel !== "none" && !snapshot.closed;
    },
    onAllow: () => answer(approve),
    onReject: () => answer(reject)
  });
}
function mountPressureApproval(ctx) {
  ctx.inject(["slots", "uiSession", "locale"], (scope) => {
    if (!scope.get("uiSession")) return;
    const slots = scope.slots;
    slots.inject("conversation.composer", () => slots.register({
      name: "conversation.composer",
      priority: -1,
      select: selectPressureApproval,
      inject: () => ({ resolveText: (text) => scope.locale.resolveText(text) })
    }, PressureApproval));
  });
}

// src/client/index.ts
var BUNDLE_NAME = "dsh-span-compaction";
var ENTRY_ID = "span-compaction";
function apply(ctx) {
  try {
    mountSettingsPage(ctx);
  } catch (error) {
    console.error("dsh-span-compaction: settings page failed to mount", error);
  }
  try {
    mountPressureApproval(ctx);
  } catch (error) {
    console.error("dsh-span-compaction: approval card failed to mount", error);
  }
}
function mountSettingsPage(ctx) {
  ctx.inject(["slots", "configForms", "locale"], (inner) => inner.effect(() => {
    let releaseDicts;
    try {
      releaseDicts = inner.locale.register(LOCALE_NS, { en, zh });
    } catch (error) {
      console.warn("dsh-span-compaction: settings copy fell back to its own dictionaries", error);
    }
    const t = resolveCopy(inner);
    const disposePage = inner.configForms.whileServed([ENTRY_ID], () => {
      const controller = new SpanCardController(inner.configForms.get(ENTRY_ID));
      const disposeSlot = inner.slots.inject("plugins.bundle.config", () => inner.slots.register({
        name: "plugins.bundle.config",
        key: BUNDLE_NAME,
        locale: LOCALE_NS,
        inject: () => ({ t, ...controller.inject() })
      }, SpanSettingsPage));
      return () => {
        disposeSlot?.();
        controller.dispose();
      };
    });
    return () => {
      disposePage?.();
      releaseDicts?.();
    };
  }, "dsh-span-compaction: settings page"));
}
function resolveCopy(ctx) {
  try {
    const bound = ctx.locale.bind(LOCALE_NS);
    if (bound("title") !== "title") return (key) => bound(key);
  } catch {
  }
  return (key) => {
    let language;
    try {
      language = ctx.locale.getSnapshot().active;
    } catch {
    }
    return dictionaryFor(language)[key] ?? key;
  };
}

    return module.exports;
  }
});
