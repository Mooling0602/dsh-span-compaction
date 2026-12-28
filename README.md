# dsh-span-compaction

English | [简体中文](README.zh.md)

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

A DSH compaction engine that keeps one summarization call inside a replay budget.

The stock engine (`@deepseek-ai/dsh-compaction-basic`) selects everything between
the surface head and the retained tail, then replays that whole span as the
summarization request. On a long session that request carries the entire
uncompacted history, so any lane that refuses oversized side requests rejects it
before forwarding — the pass fails, the retry loop fires again one minute later
with an even longer history, and the conversation never gets compacted.

By default, this plugin narrows each automatic pass to a balanced prefix of the selected span based on the `spanBudgetTokens` replay budget. Each pass commits a normal durable compaction, so repeated passes converge. Set the budget to `0` to use the full span selected by the stock engine.

It also exposes two model-facing tools (`compact_targets`, `compact`) so the model
can compact a chosen span with a summary it writes itself — no auxiliary
summarization request is sent. A pressure nudge reminds the model when context
grows large. Automatic compaction stays enabled as an overflow safety net.

## What it changes

Only the span a pass is allowed to replay. Range selection, retention policy,
stability checks, shadow pricing, the checkpoint message and the commit path stay
compatible with the stock engine, so `/compact`, pressure compaction, model-switch
compaction and overflow recovery keep working. On DSH 0.4 the stock pressure path
bypasses `compactRegion`; the plugin mirrors the published pressure rules and
commits each budget-sized pass through the stock transaction.

## Install

```sh
dsh plugin --profile web add github:Mooling0602/dsh-span-compaction
```

Replace `web` with the profile you use. The repository ships the compiled
JavaScript — `dists/index.js` for the Host half and `dist/client.js` for the
browser half — so the install runs no build step and needs no Node toolchain on
this machine. The committed output is byte for byte what `npm run build`
produces.

In the graphical plugin installer you only need to enter
`github:Mooling0602/dsh-span-compaction` and confirm.

To remove it:

```sh
dsh plugin --profile web remove dsh-span-compaction
```

Restart the service afterwards. The bundle patch installs one entry, which is
also the one that registers the model-facing tools and the nudge, and disables the
profile-level stock engine:

```yaml
- insert:
    - id: span-compaction
      name: dsh-span-compaction
- id: compaction-basic
  disabled: true
```

Everything the plugin mounts lives on that single row on purpose: a package may be
the source of only one client module row, and `client-modules` refuses a package
that two active rows resolve to, so a second hooks row would silently cost the
bundle its settings page.

The profile-level stock engine must be disabled so Span Compaction can own the `compaction` service. Setting `auto: false` only stops the stock engine's pressure and overflow listeners; it still registers the service. Profile patches cannot target engine rows nested in agent presets. The preset gate replaces those rows separately, preserving their `auto` settings.

`@deepseek-ai/cordis`, `@deepseek-ai/dsh-compaction`,
`@deepseek-ai/dsh-compaction-basic` and `@deepseek-ai/schemastery` are
peer dependencies: the runtime resolves them from the installation scope, so the
plugin tracks the host version instead of pinning its own copy. Supported hosts are
DSH `0.3.0-alpha.1` through `0.4.x`. Support for `0.2.x` and Cordis 4.1 was dropped
when DSH 0.4 changed compaction pressure routing, retention, and tool registration.
CI boots every published runtime in that range.

## Taking over preset engines

A profile patch cannot address entries nested inside an agent preset, and every
session's engine lives in a preset group that isolates the `compaction` service.
The plugin therefore watches the `internal/config` waterfall and renames stock
engine rows to itself before the loader mounts them. Pass
`takeoverPresets: false` to keep the stock engine for presets and only mount this
entry where the profile names it explicitly.

Rows inside an isolated compaction group are renamed even when the host marked
them `disabled`, because that mark is what this plugin is there to override. Rows
anywhere else are renamed only when the host left them enabled.

## Note on request-layer proxies

A proxy that folds requests on the way out ([billion-context](https://github.com/ranxianglei/billion-context)'s `bili-native`) and
a surface engine compact the same session in two different places. Only one of
them can own that decision: the surface engine rewrites what the session itself
derives, so every consumer — periodic reports, subagents, replay — sees the
compacted history, while a request-layer fold is invisible to all of them. The plugin refuses to start when a listed incompatible bundle is enabled or a competing plugin is running; disable or uninstall the competing bundle, or disable its competing component, and reload this component, or use the competing plugin instead. The hard-coded conflict list currently includes the plugin ID `billion-context`; `bili-native` is one of its components.

## Model-driven compaction

Two tools are registered globally by the shallowest plugin entry:

| Tool | Purpose |
| --- | --- |
| `compact_targets` | Report total context and candidate spans. `candidates` puts earlier-turn spans first and ranks within each scope by estimated net tokens saved; large old checkpoints are valid recursive-compaction targets marked `replacesCheckpoint`. When enabled, opt-in current-turn suggestions follow earlier history. Suggestions are not a semantic safety guarantee; `compact` accepts other balanced ranges too. |
| `compact` | Commit any chosen range using a summary the model writes in `summary`, via the native compaction transaction. One large completed block beats many small nodes; a large old checkpoint may be compacted again. Actual `checkpointTokens`/`netEstimatedTokensSaved` are self-checked, with `retrySuggested` when the result is still large or barely smaller. |

The model-written summary is fed to `BasicCompactionEngine.compactRegion()` through a
per-call scoped `summarize` binding, so the full commit path (balance checks, shrink check,
checkpoint framing, surface replace) still runs — but no extra LLM request is
issued just to condense history. This is what avoids the oversized-summary
request that fails on strict proxies. The automatic engine and `/compact` are
unchanged; the model-driven path simply adds a second, model-controlled way in.

`shadowedTokens` is a legacy **heuristic** estimate of replaced content, not the actual bill or net saving. Route-priced estimates and the replacement checkpoint estimate are reported separately when available; their difference estimates the reduction in surface content, not necessarily the change in the next request's total price. Summary size, fixed context, token-meter anchoring and concurrent changes can affect observed totals.

Every committed compaction is self-checked from the measured `checkpointTokens` and `netEstimatedTokensSaved`. The result includes `savingsRatio`, `checkpointStillLarge`, and `retrySuggested`; reclaiming less than half of the replaced route price or leaving a checkpoint of at least 5,000 tokens sets `retrySuggested`, and the message suggests compacting the new checkpoint again with a shorter summary. When the new surface checkpoint is uniquely identified, `checkpointSeq` gives both `start` and `end` for that retry; the original endpoints have been replaced. Candidate net savings (`estimatedNetTokensSaved`) are only pre-commit estimates: they subtract an assumed framed checkpoint of one tenth of the span, with a 200-token floor.

By default, candidates exclude the current turn. Set `currentTurnCandidates: true` to also list structurally balanced earlier current-turn work, while retaining the current user request and the most recent `currentTurnRetainSteps` steps. Earlier history always sorts ahead of opt-in current-turn spans; within each scope candidates are ranked by estimated net savings. Large old checkpoints count as actionable history and may be previewed or recompressed; only checkpoints below the 5,000-token floor stay out of the candidate gate on their own. A balanced cut is not evidence that the work is complete or semantically safe to summarize: the model must preserve unresolved work, pending decisions, and everything still needed verbatim. These are suggestions, not a semantic guard on the `compact` tool.

A pre-step nudge (`<span-compaction-reminder>`) quotes the context reading once priced context crosses `nudgeRatio` of the model window **and** `nudgeMinTokens`. Before injecting any reminder or asking the user to send a proactive reminder, the plugin runs the same local `buildTargets` candidate check as `compact_targets` (no model call). If there are no actionable candidates worth compacting (at least 5,000 tokens of conversational history or oversized old checkpoints, including `user`, `agent-message`, `team-message`, `user-question-reply`, `schedule`, and `goal` messages, assistant replies, tool results, and large `compact-checkpoint` summaries, but excluding plugin reminders and runtime/system injections), the reminder is skipped without consuming step cooldowns, strong-reminder bursts, or arming the turn-start tool guard. It asks the model to compact at a safe pause — a point where the next step does not depend on older finished history — instead of waiting for the task to end, and while the model defers it repeats after `nudgeEverySteps` whenever the actual priced total remains above the thresholds, without requiring new growth. A new turn that opens above the threshold gets one reminder immediately — the strong reminder when it is already at `nudgeStrongRatio` — so the model can compact before starting the task, and at `nudgeStrongRatio` the plugin sends `nudgeStrongRepeats` consecutive strong reminders before cooldown (default `3`; setting `2` is recommended when `nudgeInlineTargets` is enabled), including the first reminder in the count. When `nudgeInlineTargets` is enabled, turn-start reminders and the first strong reminder of each burst include a bounded local candidate snapshot (up to 5 spans, earlier turns first and ranked by estimated net savings within each scope, with explicit `earlier_turns` / `current_turn` scope and bounded start/end previews, capped at 4,096 UTF-8 bytes); large old checkpoints may appear with `replacesCheckpoint` and a preview, and subsequent strong reminders in the same burst omit the duplicate snapshot and refer back to it. Structural boundaries are pre-checked by the plugin, not a guarantee of semantic safety. The nudge never runs compaction itself. When `nudgeEnforce` is enabled and a new turn starts above the strong threshold, tool execution is temporarily restricted to `compact_targets` and `compact` without changing the tool list; crossing the threshold mid-turn does not start the restriction. The guard releases on the next step after a compaction attempt, any candidate lookup, or the first blocked non-compaction tool call; it does not guarantee a compaction attempt. During a strong-reminder burst, a lookup or blocked call does not end the burst; compaction stops it if pressure falls below the strong threshold. After the configured number of reminders, a cooldown requires `nudgeEverySteps` admitted steps; actual occupancy, not growth, decides the next reminder. A successful compaction clears that cooldown and the current burst so a still-expensive context is rechecked on the next step, and a new turn resets them too. In the `run_code` transport, its first call is denied and the guard releases on the next step because otherwise the compaction tools would be unreachable; this is a fail-open fallback, not enforcement for that mode. A user who declines a compaction approval releases the guard and pauses the strong cadence for the rest of that turn only; an `AUTO_REVIEW_DENIED` rejection on `compact` releases the guard and silently skips all reminders and proactive confirmation for the rest of that turn (without affecting automatic compaction or `/compact`). A refusal expressed only in natural language does not reliably release the guard automatically. The next turn still opens with its reminder, and the strong cadence resumes while pressure stays above the threshold. Steps count across turns even though each turn's step numbering restarts at 1.

After a strong-reminder burst is exhausted, if the model continues other work while pressure remains high, the plugin asks the user directly whether to send an active reminder. This is not a model tool call and is not skipped in Full access mode. It asks at most once per turn. The prompt reuses the official shared approval card (`conversation.approval.card`), with a localized allow button and the card's standard reject button; the underlying answer labels stay `不用了` and `确定`. On explicit confirmation the plugin sends `Context window pressure is too high, please compact current context now.` as a plain user message, displayed as a user bubble and delivered by the plugin on the user's behalf. The reminder text stays in English rather than following UI locales, so i18n covers only interface text. Declining, cancellation, or an unavailable confirmation sends nothing. The message does not itself compact anything.

## Configuration

Every setting lives on the one `span-compaction` entry, so there is one namespace
and one form. The page is the bundle's own configuration on its card in
**Plugins** — a `plugins.bundle.config` entry keyed by the package name, rendered
between the description and the component list, so it is outside the components
and needs no drilling into one. It is built from the official settings primitives:
each control stages a draft, and one save writes them all inside a single
revision-fenced mutation. Leaving the page drops whatever was not saved.

| Key | Default | Meaning |
| --- | --- | --- |
| `spanBudgetTokens` | `160000` | Replay budget in route-priced tokens per automatic pass. Set `0` to disable this budget. |
| `thresholdRatio` | `0.8` | Share of the routed model's context window at which a step-boundary automatic compaction runs. |
| `toolsEnabled` | `true` | Register the `compact_targets` / `compact` tools. |
| `currentTurnCandidates` | `false` | Also suggest structurally balanced earlier parts of the current turn. The model still judges semantic safety. |
| `currentTurnRetainSteps` | `3` | Number of recent current-turn steps excluded from those suggestions; minimum 1. |
| `nudgeEnabled` | `true` | Inject the context-pressure reminder. |
| `nudgeRatio` | `0.2` | Fraction of the model window that starts the reminder. |
| `nudgeStrongRatio` | `0.25` | Share of the window that triggers consecutive strong reminders; a declined compaction pauses them for the rest of that turn. |
| `nudgeStrongRepeats` | `3` | Total consecutive strong reminders per burst, including the first; integer 1–10, followed by cooldown. Setting `2` is recommended when `nudgeInlineTargets` is enabled. |
| `nudgeInlineTargets` | `false` | Include a bounded local snapshot of up to 5 actionable candidates on turn-start reminders and the first strong reminder of each burst. Candidates put earlier turns first and rank by estimated net savings; previews include large old checkpoints, which are marked as recompression targets. |
| `nudgeEnforce` | `false` | Restrict tool execution when a turn opens above the strong threshold. Disabling this leaves reminders enabled and releases an active restriction. |
| `nudgeMinTokens` | `100000` | Absolute token floor below which no reminder fires. |
| `nudgeWindowRules` | `[]` | Optional per-window reminder thresholds; an empty list preserves the global settings. |
| `nudgeEverySteps` | `10` | Cooldown in admitted steps between reminder bursts for one agent; actual priced context occupancy, not growth alone, triggers reminders. Does not limit reminders within a strong burst. |
| `approveCompact` | `true` | Control approval for the model's `compact` tool; when off, skip downstream pre-execute policy, not built-in guards. Auto review may still run if it precedes this policy. |
| `exemptTargets` | `true` | Let `compact_targets` bypass downstream pre-execute policy, including Auto review. |
| `debugEnabled` | `false` | Expose `/span-compaction-debug`, which previews the pressure-confirmation dialog without side effects; turning it off removes the command. |

Each `nudgeWindowRules` entry specifies `maxWindowTokens`, `ratio`, `strongRatio`, and `minTokens`. The key `maxWindowTokens` is retained for configurations created with earlier local builds, but now denotes a rule window value, not an upper bound. A rule matches when `abs(model window - rule window) / rule window <= 0.1`. Among matching rules, the smallest absolute difference wins, with ties favoring the larger rule window, regardless of list order. Rule window values must be unique positive integers, ratios must be between 0.01 and 1 with `strongRatio` at least `ratio`, and `minTokens` must be a nonnegative integer. If no rule matches or the window is unknown, the global thresholds and the existing unknown-window fallback apply. Review configurations from earlier local builds: for example, a 200,000-token model window no longer matches a 256,000-token rule and instead uses global thresholds. These rules affect reminders and the turn-start tool guard threshold; they do not change automatic compaction's `thresholdRatio`.

Automatic compaction fires when the priced context reaches `thresholdRatio` of
the *routed model's declared* window. That window is often much larger than a
real session: the stock DeepSeek adapter declares 1,048,576 tokens for
`deepseek-flash`, which puts `0.8` near 840,000 tokens. A single session reaches
the reminder (0.2 of the window, or `nudgeMinTokens`) long before it reaches the
automatic pass, so lower `thresholdRatio` when automatic passes should happen on
ordinary sessions.

The keys are flat because the shared form model addresses a control by its own
field name inside the section; a nested object would have no control that could
edit it. Every key is volatile, so a save applies to the next step or the next
compaction pass without restarting the entry.

### Approval gate

With `approveCompact` enabled, `compact` replaces retained history, so under an interactive approval policy the
model waits for your consent before the call runs. The `tools/pre-execute` listener
reads the session's approval policy: Full access
(`never`) keeps its no-prompt contract, and every `ask` preset — including Auto —
shows the approval card. When `approveCompact` is disabled, the `compact` tool skips downstream pre-execute policy, but built-in guards still apply. Auto review may still run if its listener executes before this policy. This setting only affects the `compact` tool. `compact_targets` is exempt instead: it only lists
candidates, so it skips the downstream chain, including any later Auto review
request that would otherwise resend the retained history for every listing.
`exemptTargets` controls that separate exemption.

### Debug preview

Turning on `Enable debugging` (`debugEnabled`) provides the `/span-compaction-debug` command; turning it off removes the command. While the session is idle, the command opens the same pressure-confirmation prompt as a real reminder, using the shared question payload and official approval card. Approve and reject both only close the dialog: no reminder message is sent, nothing is compacted, and no pressure-reminder state changes. The command takes no arguments. If the session is running, it returns an error without showing a dialog, so it cannot collide with a real reminder prompt.

The default workspace-write preset is not Auto and uses the `ask` approval policy: with `approveCompact` enabled, `compact` still asks for confirmation. With it disabled, `compact` normally runs without confirmation, but built-in guards or earlier pre-execute policies can still block it. Deployments can customize presets, so the current session's configuration governs the actual behavior.

Every stock engine key still applies and can be set in `cordis.patch.yml`:

```yaml
- id: span-compaction
  name: dsh-span-compaction
  config:
    spanBudgetTokens: 120000
    thresholdRatio: 0.7
```

DSH 0.4 removed `compactionRetries` and changed retention so recent dialogue is
quoted instead of keeping a raw tail. If you configure `retainRatio` or
`retainTokens` on 0.4, also set `retainTail: true` to retain the old behavior; the
entry rejects this setting when the choice is ambiguous. The new `retainTail`,
`quoteRatio`, `quoteTokens`, `quoteBeforeSummary`, `includeFailedToolCalls`,
`minSummaryTokens`, `maxSummaryOmissions`, `summaryToolResultLimits`, and
`maxPressureFailures` keys are passed to the host. `compactionRetries` remains
available on DSH 0.3.

Leaving `spanBudgetTokens` unset uses the default of `160000`. Setting it to `0` removes the replay limit on the first attempt. If the budget is `0` or above the default and automatic compaction fails without cancellation or a history replacement, the plugin retries once at the default without changing the saved setting. Budgets from `1` through `160000` do not get this extra retry. Model and proxy limits still apply; automatic thresholds, retention, manual `/compact`, and model-authored `compact` are unchanged.

### What a saved setting changes

Only the fields above are live: a save updates the running plugin in place. The
budget reaches every Span engine in the runtime, including the ones the preset
takeover installed, because the profile entry publishes it and each pass reads it
instead of the value captured when the preset was mounted. Tools and reminder
thresholds are read on every step.

Three limits are worth knowing:

- The budget bounds the replayed region of an **automatic** pass. It is not a cap
  on the whole request (system prompt, tool schemas and the retained tail are
  outside it) and it does not limit the manual `/compact`, which keeps the stock
  whole-range selection.
- A reminder never compacts anything and is suppressed while the tools are disabled. At a new turn above the strong threshold, a guard temporarily denies other tool executions without changing the tool list; it does not start blocking halfway through a turn.
- A reminder needs both `nudgeRatio` of the window and `nudgeMinTokens`; with an
  unknown window it needs twice `nudgeMinTokens`. A new turn that opens above it
  gets one reminder immediately (the strong reminder once above
  `nudgeStrongRatio`). At the strong threshold, up to `nudgeStrongRepeats` consecutive steps carry reminders before the cooldown of `nudgeEverySteps` admitted steps; below the strong threshold the same step interval applies. The actual priced total, not growth alone, drives both, and a successful compaction clears the cooldown so another pass can follow while context is still expensive. A declined compaction pauses the strong cadence for the rest of that
  turn only; turn-start reminders and later turns still fire. Steps are counted
  across turns, so a turn boundary cannot suppress the next reminder.

## Development and CI

Use Node.js 24.22.3 to reproduce CI locally:

```sh
npm ci --ignore-scripts
npm run check
```

The [CI workflow](.github/workflows/ci.yml) runs on pushes to `main`, pull requests, and manual dispatch. It checks the Host and client builds, type checks, and runs the tests. It then boots each published DSH version admitted by `engines.dsh` with a temporary profile and links the local plugin to verify activation and tool registration. After all checks pass, it attaches an npm tarball to the workflow run without publishing a package or release.
