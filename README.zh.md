# dsh-span-compaction

简体中文 | [English](README.md)

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

一个把单次摘要请求限制在重放预算内的 DSH 压缩引擎。

原生引擎（`@deepseek-ai/dsh-compaction-basic`）选择会话表面开头到保留尾部之间的全部内容，再把这一整段作为摘要请求重放出去。会话一长，这个请求就携带了全部未压缩历史，任何拒绝超大旁路请求的通道都会在转发前把它打回：压缩失败，一分钟后重试循环拿着更长的历史再来一次，会话永远压不掉。

默认情况下，本插件按 `spanBudgetTokens` 重放预算把每次自动压缩缩短到所选区间的平衡前缀。每次只提交一次正常的持久化压缩，因此多轮压缩会逐步收敛。预算设为 `0` 时，使用原生引擎选中的完整区间。

它还提供两个面向模型的工具（`compact_targets`、`compact`），让模型用自己撰写的摘要压缩选中的区间——不会额外发出摘要请求。上下文变大时，一条压力提醒会提示模型主动压缩。自动压缩继续保留，作为溢出兜底。

## 它改了什么

只改一次压缩允许重放的那一段。区间选择、保留策略、稳定性检查、影子定价、检查点消息和提交路径保持与原生引擎兼容，所以 `/compact`、压力压缩、模型切换时的压缩和溢出恢复都照常工作。DSH 0.4 的原生压力路径会绕开 `compactRegion`；插件按已发布的压力规则计算预算，并通过原生事务提交每一轮压缩。

## 安装

```bash
dsh plugin --profile web add github:Mooling0602/dsh-span-compaction
```

把 `web` 换成你使用的 profile。仓库自带编译好的 JavaScript——宿主半的 `dists/index.js` 和浏览器半的 `dist/client.js`——所以安装过程不运行构建步骤，本机也不需要 Node 工具链。提交里的产物与 `npm run build` 的输出逐字节一致。

通过图形化界面安装时，只需要输入 `github:Mooling0602/dsh-span-compaction` 并确认即可。

卸载：

```bash
dsh plugin --profile web remove dsh-span-compaction
```

安装完成后重启服务。bundle patch 会插入一行 entry——注册模型工具和提醒的也是这一行——同时停用 profile 级的原生引擎：

```yaml
- insert:
    - id: span-compaction
      name: dsh-span-compaction
- id: compaction-basic
  disabled: true
```

插件挂载的一切都刻意放在这一行上：一个包只能作为一个 client module 行的来源，而 `client-modules` 会拒绝被两个活跃行同时解析的包，所以再加一行 hooks 会悄悄让这个 bundle 失去它的配置页。

必须禁用宿主层的原生引擎，才能由 Span Compaction 提供 `compaction` 服务。`auto: false` 只停用压力和溢出监听器，原生引擎仍会注册该服务。Profile 补丁不能直接修改 agent 预设内的引擎行；这些行由预设 gate 单独替换，并保留各自的 `auto` 设置。

`@deepseek-ai/cordis`、`@deepseek-ai/dsh-compaction`、`@deepseek-ai/dsh-compaction-basic` 和 `@deepseek-ai/schemastery` 是 peer 依赖：运行时从安装作用域解析它们，插件因此跟随宿主版本，而不是固定自己的一份。支持 DSH `0.3.0-alpha.1` 至 `0.4.x`。DSH 0.4 改变了压缩压力路径、保留策略和工具注册方式，因此不再支持 `0.2.x` 与 Cordis 4.1。CI 会启动该范围内每个已发布的运行时。

## 接管预设引擎

profile patch 无法定位嵌在 agent 预设内部的 entry，而每个会话的引擎都活在隔离 `compaction` 服务的预设组里。插件因此监听 `internal/config` 瀑布，在 loader 挂载之前把原生引擎行重命名到自己。传 `takeoverPresets: false` 可以保留预设使用原生引擎，只在 profile 明确点名的地方挂载本 entry。

隔离压缩组内的行即使被宿主标记为 `disabled` 也会被重命名，因为那正是本插件要覆盖的标记。其他位置的行只在宿主保持启用时才重命名。

## 关于请求层代理

在出口折叠请求的代理（[billion-context](https://github.com/ranxianglei/billion-context) 的 `bili-native`）和表面引擎会在两个不同的地方压缩同一个会话。两者只能有一个负责这个决定：表面引擎改写的是会话自己派生出的内容，所以每个消费者——周期报告、子代理、重放——看到的都是压缩后的历史；而请求层的折叠对所有消费者不可见。检测到已启用的不兼容插件包或正在运行的冲突组件时，本插件会拒绝启动；请停用或卸载冲突插件包，或停用冲突组件，然后重新加载本组件，或改用冲突插件。代码中的固定冲突名单目前包含插件 ID `billion-context`；`bili-native` 是该插件的一个组件。

## 模型驱动的压缩

最浅层的插件 entry 全局注册两个工具：

| 工具 | 用途 |
| --- | --- |
| `compact_targets` | 汇报会话总量和候选。`candidates` 把之前轮次排在前面，并在每个范围内按预计净节省 token 排序；体积异常的旧检查点可作为递归压缩目标，并标记 `replacesCheckpoint`。开启后当前轮次候选排在更早历史之后。候选不保证语义安全；`compact` 也接受其他平衡区间。 |
| `compact` | 用模型在 `summary` 参数里写好的摘要，通过原生压缩事务提交任意选中的区间。一个大的完整区间胜过许多小节点；较大的旧检查点可以再次压缩。提交后会自检实际的 `checkpointTokens` 与 `netEstimatedTokensSaved`，若结果仍然很大或收益过低会设置 `retrySuggested`。 |

模型撰写的摘要通过按调用隔离的 `summarize` 绑定交给 `BasicCompactionEngine.compactRegion()`，所以完整提交路径（平衡检查、收缩检查、检查点包装、表面替换）照常执行——但不会为了压缩历史而额外发一次 LLM 请求。这正是绕开「摘要请求过大」这一严格代理故障的做法。自动引擎和 `/compact` 行为不变；模型驱动路径只是增加了第二种、由模型掌控的入口。

工具结果里的 `shadowedTokens` 是被替换内容的兼容性**启发式估算**，不是实际账单，也不是净节省。可用时另行汇报被替换内容的路由计费估算、替换检查点估算和两者的差额；该差额是表面内容的估算减少量，不保证等于下一次请求的总量变化。摘要大小、固定上下文、计量锚点和并发变化都会影响观察值。

每次提交的压缩还会根据实测的 `checkpointTokens` 与 `netEstimatedTokensSaved` 自检。结果包含 `savingsRatio`、`checkpointStillLarge` 和 `retrySuggested`；回收不足被替换路由计费的一半，或新检查点仍达到 5,000 tokens 时，会设置 `retrySuggested`，并在消息中提示用更短的摘要再次压缩这个新检查点。能唯一定位新检查点时，返回的 `checkpointSeq` 可同时用作重试的 `start` 和 `end`；原区间的端点已经被替换。候选的净节省（`estimatedNetTokensSaved`）只是提交前估算：按区间内一成的假设检查点成本计算，并设 200-token 下限。

默认不推荐当前轮次。设置 `currentTurnCandidates: true` 后，还会列出当前轮次中结构平衡的较早工作，同时保留当前用户请求及最近 `currentTurnRetainSteps` 步。更早历史总是排在可选的当前轮次候选之前，每个范围内再按预计净节省排序。体积异常的旧检查点会计入可行动历史，其预览可用于再次压缩；只有低于 5,000-token 门槛的检查点不能单独触发候选门禁。切点平衡不代表工作已完成或摘要语义安全：模型仍须保留未完成工作、待处理决定，以及继续工作需要逐字保留的内容。候选仅供参考，并不是 `compact` 工具的语义守卫。

前置步骤提醒（`<span-compaction-reminder>`）在计费上下文同时达到模型窗口的 `nudgeRatio` **和** `nudgeMinTokens` 时，向模型报出读数。在真正注入任意提醒或弹出主动提醒确认前，插件会先在本地执行与 `compact_targets` 相同的 `buildTargets` 候选预检（不额外调用模型）；若当前不存在有价值的可压缩候选（至少 5,000 tokens 的会话历史或体积异常的旧检查点，含 `user`、`agent-message`、`team-message`、`user-question-reply`、`schedule`、`goal` 等会话消息、助手回复、工具结果和较大的 `compact-checkpoint` 摘要，但不含插件提醒与运行时/系统注入），则静默跳过，不消耗间隔冷却与连续强提醒次数，也不武装轮首工具拦截。它请模型在**安全停顿**处就地压缩——即下一步不依赖更早已完成历史的位置——而不是一直等到任务结束；模型延期时，只要实际计费上下文仍高于阈值，每隔 `nudgeEverySteps` 步再次提醒，不要求新增内容。新一轮开始时若上下文已经超限，会立即提醒一次（已超过 `nudgeStrongRatio` 时直接用强提醒），好让模型先压缩再开始新任务；达到 `nudgeStrongRatio` 后会连续发送 `nudgeStrongRepeats` 次强提醒（默认 `3` 次；开启 `nudgeInlineTargets` 时建议设为 `2`），然后进入冷却；首次提醒计入总次数。开启 `nudgeInlineTargets` 后，新轮首步提醒与每轮连续强提醒的第 1 次会附带本地计算的至多 5 条可行动候选快照（更早轮次优先，每个范围内按预计净节省排序，含 `earlier_turns` / `current_turn` 轮次归属与有界首尾预览，整体 JSON 不超过 4,096 字节）；体积异常的旧检查点可带 `replacesCheckpoint` 与预览，同一轮连续强提醒的后续条不再重复注入快照，仅引导参考前一条；结构边界已由插件初步校验，不代表语义安全。提醒本身不会执行压缩。若启用 `nudgeEnforce` 且新一轮开始时已达到强提醒阈值，会临时拦截除 `compact_targets` 和 `compact` 外的工具调用，但不改变工具列表；轮次进行中才达到阈值不会立即启用拦截。压缩尝试完成、任意候选查询结束或首次拦截其他工具调用后，会在下一步解除拦截；这不保证一定发起压缩。连续强提醒期间，候选查询或工具拦截不会提前中断提醒；压缩后若压力已降到强提醒阈值以下则停止连续提醒。连续次数用完后进入冷却，下一次提醒须距最后一次提醒或之后的检查至少 `nudgeEverySteps` 步；实际上下文占用而非增长决定是否继续提醒。压缩成功后立即清除冷却与当前强提醒批次，使仍然昂贵的上下文在下一步重新检查；新轮次也会重置。使用 `run_code` 传输模式时，第一次调用会被拦截，下一步解除拦截以免压缩工具不可达；这是一种开放式回退，不保证该模式下强制压缩。用户拒绝一次压缩审批后，只在当前轮次余下步骤暂停强提醒并解除拦截；`compact` 被 Auto 审查拒绝（`AUTO_REVIEW_DENIED`）后，会解除拦截并静默跳过当前轮次余下所有提醒与主动确认（不影响自动压缩兜底或 `/compact`）。直接以自然语言拒绝目前不能可靠触发自动解除。下一轮仍会先提醒，压力持续超限时强提醒恢复。步骤跨轮次计数，不受每轮 step 编号从 1 开始的影响。

连续强提醒用完后，如果模型仍执行其他工作且上下文压力仍高，插件会直接请求用户确认是否主动提醒；这不是模型发起的工具调用，完全权限模式也不会跳过。同一轮最多询问一次。确认弹窗复用官方共享审批卡片（`conversation.approval.card`），允许按钮使用本地化的“确定”/“Confirm”，拒绝按钮沿用官方审批卡片的“拒绝”/“Reject”，底层答案标签仍为“不用了”和“确定”。选择“确定”后，插件将 `Context window pressure is too high, please compact current context now.` 作为普通用户消息发给模型并显示为用户气泡；这是用户确认后由插件代发的消息。提醒正文保持英文原文，不随界面语言变化，i18n 只需维护界面文本。选择“拒绝”（对应底层“不用了”）、取消或无法取得确认时不会发送。消息不会自动执行压缩。

## 配置

所有设置都落在唯一的 `span-compaction` entry 上，因此只有一个命名空间、一个表单。配置页就是 **Plugins** 页里这个 bundle 自己卡片上的配置——一个按包名作键的 `plugins.bundle.config` entry，渲染在描述与组件列表之间，位于组件之外，不需要钻进去。它由官方设置原语构建：每个控件暂存草稿，一次保存把全部改动写进一个带 revision 栅栏的原子变更。离开页面会丢弃未保存的改动。

| 键 | 默认值 | 含义 |
| --- | --- | --- |
| `spanBudgetTokens` | `160000` | 单次自动压缩的重放预算（计费 token）；设为 `0` 不限重放。 |
| `thresholdRatio` | `0.8` | 在步骤边界触发自动压缩时，占路由模型上下文窗口的比例。 |
| `toolsEnabled` | `true` | 注册 `compact_targets` / `compact` 工具。 |
| `currentTurnCandidates` | `false` | 另外推荐当前轮次中结构平衡的较早片段；语义是否安全仍由模型判断。 |
| `currentTurnRetainSteps` | `3` | 当前轮次候选排除的最近步骤数，最小为 1。 |
| `nudgeEnabled` | `true` | 注入上下文压力提醒。 |
| `nudgeRatio` | `0.2` | 触发提醒所需的模型窗口占比。 |
| `nudgeStrongRatio` | `0.25` | 达到窗口该比例后触发连续强提醒；拒绝压缩只在当前轮次余下步骤暂停。 |
| `nudgeStrongRepeats` | `3` | 每次连续强提醒的总次数，首条计入；范围为 1–10，之后进入冷却。开启 `nudgeInlineTargets` 时建议设为 `2`。 |
| `nudgeInlineTargets` | `false` | 开启后在新轮首步提醒和每轮连续强提醒的第 1 次中附带至多 5 条本地候选快照。候选优先更早轮次并按预计净节省排序；预览包含体积异常的旧检查点，并标记为可再次压缩。 |
| `nudgeEnforce` | `false` | 开启后，新一轮开始时达到强提醒阈值则限制工具执行；关闭后仍保留提醒，并解除当前限制。 |
| `nudgeMinTokens` | `100000` | 低于该绝对 token 底线时不发提醒。 |
| `nudgeWindowRules` | `[]` | 可选的分窗口提醒阈值；空列表保留全局设置。 |
| `nudgeEverySteps` | `10` | 同一 agent 的提醒冷却步数；按实际计费上下文占用触发，而非只看新增内容；不限制连续强提醒期间的间隔。 |
| `approveCompact` | `true` | 控制模型的 `compact` 工具审批；关闭后跳过下游预执行策略，不影响内置 guard。若 Auto 审查先于该策略执行，仍可能审查。 |
| `exemptTargets` | `true` | `compact_targets` 跳过下游预执行策略（含自动审查）。 |
| `debugEnabled` | `false` | 打开“打开调试功能”：提供 `/span-compaction-debug` 预览压力确认弹窗，不产生实际影响；关闭后移除该命令。 |

`nudgeWindowRules` 的每条规则包含 `maxWindowTokens`、`ratio`、`strongRatio` 和 `minTokens`。为兼容早期本地构建创建的配置，保留 `maxWindowTokens` 键；它现在表示规则窗口值，而不是上限。当 `abs(模型窗口 - 规则窗口) / 规则窗口 <= 0.1` 时规则匹配；在匹配规则中选绝对差最小者，平局取较大的规则窗口值，不受列表顺序影响。规则窗口值必须是互不重复的正整数；两个比例均为 0.01 到 1，且 `strongRatio` 不小于 `ratio`；`minTokens` 必须是非负整数。没有匹配规则或窗口未知时，继续使用全局阈值及原有的未知窗口回退行为。请复核早期本地构建中的配置：例如 200,000 token 的模型窗口不再匹配 256,000 token 的规则，而会使用全局阈值。这些规则影响提醒和轮首工具守卫的阈值，但不改变自动压缩的 `thresholdRatio`。

### 审批门槛

开启 `approveCompact` 时，`compact` 会用摘要替换保留的历史，因此只要会话的审批策略是交互式的，模型就会先等你确认。该 `tools/pre-execute` 监听器只看会话的审批策略：“完全权限”（`never`）保持不弹窗的约定，其余 `ask` 档——包括 Auto——都会弹出审批卡。关闭 `approveCompact` 后，`compact` 工具会跳过下游预执行策略，但内置 guard 仍然生效。若 Auto 审查监听器先于该策略执行，仍可能进行审查。该设置只影响 `compact` 工具。`compact_targets` 则相反地豁免：它只列候选，所以会跳过下游链，包括位于其后的 Auto 审查——否则每次列候选都要把整段保留历史再发一遍；这一独立豁免由 `exemptTargets` 控制。

### 调试预览

打开“打开调试功能”开关（`debugEnabled`）会提供 `/span-compaction-debug` 命令，关闭后移除该命令。会话空闲时执行，会用与真实提醒相同的确认问题载荷和官方审批卡片弹出压力确认弹窗。点击确认或拒绝都只关闭弹窗：不会发送提醒消息、不会执行压缩，也不会改变任何压力提醒状态。命令不接受参数。会话正在运行时执行会返回错误且不弹窗，避免与真实提醒提示撞上。

默认的“工作区读写”（`workspace-write`）预设不是 Auto，审批策略为 `ask`：开启 `approveCompact` 时仍会请求确认；关闭后，通常可免确认执行 `compact`，但仍可能被内置 guard 或更早执行的预执行策略阻止。权限预设可由部署配置调整，实际行为以当前会话配置为准。

自动压缩在计费上下文达到**路由模型声明窗口**的 `thresholdRatio` 时触发。这个窗口通常远大于真实会话：原生 DeepSeek 适配器为 `deepseek-flash` 声明 1,048,576 token，`0.8` 就接近 840,000 token。单个会话会先碰到提醒（窗口的 0.2，或 `nudgeMinTokens`），远早于自动压缩；如果希望普通会话也能触发自动压缩，就把 `thresholdRatio` 调低。

键之所以是扁平的，是因为共享表单模型按控件自己的字段名在该 section 内寻址；嵌套对象不会有能编辑它的控件。所有键都是易变值，保存后对下一步或下一次压缩生效，无需重启 entry。

原生引擎的配置键依然全部有效，可以在 `cordis.patch.yml` 中设置：

```yaml
- id: span-compaction
  name: dsh-span-compaction
  config:
    spanBudgetTokens: 120000
    thresholdRatio: 0.7
```

DSH 0.4 移除了 `compactionRetries`，并把保留策略改为在检查点中引用近期对话，而不是保留原始尾部。在 0.4 上配置 `retainRatio` 或 `retainTokens` 时，同时设置 `retainTail: true` 可保留旧行为；没有明确选择时，入口会拒绝该配置。新的 `retainTail`、`quoteRatio`、`quoteTokens`、`quoteBeforeSummary`、`includeFailedToolCalls`、`minSummaryTokens`、`maxSummaryOmissions`、`summaryToolResultLimits` 和 `maxPressureFailures` 键会传给宿主。`compactionRetries` 在 DSH 0.3 上仍然可用。

留空或未设置 `spanBudgetTokens` 时，使用默认值 `160000`。设为 `0` 时，首次尝试不限制重放长度。预算为 `0` 或大于默认值时，如果自动压缩失败且未取消、未替换历史，插件会用默认预算重试一次，不修改已保存的设置。预算在 `1` 至 `160000` 之间时不额外重试。模型和代理的请求上限仍然有效，自动压缩阈值、历史保留规则、手动 `/compact` 和模型调用的 `compact` 均不受影响。

### 保存设置后会发生什么

只有上面这些字段是实时的：保存会就地更新正在运行的插件。预算会送达运行时里的每个 Span 引擎，包括由预设接管安装的那些，因为 profile entry 会发布它，而每次压缩都读取它，而不是使用预设挂载时捕获的值。工具与提醒阈值每一步都会重新读取。

有三点限制值得知道：

- 预算限制的是**自动**压缩重放的区间，不是整个请求的上限（系统提示、工具 schema 和保留尾部都在它之外），也不限制手动 `/compact`——后者沿用原生的整段区间选择。
- 提醒从不自行执行压缩，工具停用时也不会触发。新一轮开始时若达到强提醒阈值，守卫会临时拦截其他工具的执行而不改变工具列表；不会在轮次进行到一半时开始拦截。
- 提醒需要同时满足窗口的 `nudgeRatio` 和 `nudgeMinTokens`；窗口未知时需要两倍的 `nudgeMinTokens`。超过该线后，新一轮开始时立即提醒一次（已超过 `nudgeStrongRatio` 时用强提醒），达到 `nudgeStrongRatio` 后步骤通常附带简短提醒；查询、压缩结束或拦截后须等待 `nudgeEverySteps` 个放行步骤。实际计费上下文占用而非增长驱动提醒；压缩成功后会清除冷却，若上下文仍然昂贵可在下一步继续检查。未达到强提醒阈值时也使用相同的步数间隔。用户拒绝压缩只暂停当前轮次余下步骤的强提醒，轮首提醒与后续轮次不受影响。步骤跨轮次计数，所以轮边界不会压掉下一次提醒。

## 开发与 CI

使用 Node.js 24.22.3 在本地复现 CI 的测试阶段：

```sh
npm ci --ignore-scripts
npm run check
```

[CI 工作流](.github/workflows/ci.yml) 在推送到 `main`、打开或更新拉取请求以及手动触发时运行。它先构建宿主与客户端、检查类型并运行测试，再根据 `engines.dsh` 为每个匹配的已发布 DSH 版本启动无 Web 服务的临时 Profile，链接本地插件，验证插件激活和工具注册。全部通过后只在工作流内归档 npm 压缩包，不向 npm 发布，也不创建 Release。
