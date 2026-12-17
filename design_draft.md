# `/skills` 交互回环、默认 Pin 设置与首次使用引导

*   **Author:** Brra1n0
*   **Status:** Implemented (2026-12-17)
*   **Date:** 2026-12-17

--------------------------------------------------------------------------------

## Overview

`pi-skills-defer` 通过 `/skills` 命令管理技能档位。本设计在现有插件上增加五项能力：TUI `/skills` 选择器回环、新技能默认 pin 策略（`/skills setting`）、首次安装与配置不完整时的引导、按 pin 状态过滤的技能列表、在 `/skills` 页面按技能名称与描述搜索。`/skills init` 历史对话分析不在本轮范围内。

核心语义如下：

*   **用户视角的 pin 是三类**：`default` / `auto` / `deferred`。用户选择 `auto` 时同样写入 `pin: auto`；`auto` 技能的实际档位由插件在每个 epoch 内按现有评分规则动态计算，结果只保存在内存/分类结果中，不回写 pin。
*   **插件渲染视角的档位仍是两档**：`default` / `deferred`。所有显式 `pin: default` 的技能都保留完整描述，且每个都占用 `defaultSkillCount` 名额；自动档可用名额为 `max(0, defaultSkillCount - pinnedDefault.size)`。
*   **有 pin 即已分类，无 pin 即未处理**。`usage` 只用于自动评分，不参与是否已分类的判定。`disableModelInvocation` 技能全程跳过。
*   **配置缺失或存在未 pin 可见技能时插件完全 passthrough**：不修改 skills/sections、事件路径不自动写入任何文件，由 pi 原生渲染接手；每个会话只提示一次运行 `/skills`。此时 `/skills`（无参数）进入引导/设置流程而不是显示技能列表。设置写入后提示 `/reload`，由重载后的新扩展实例重新判断“配置齐全且全部可见技能都有 pin”并开始工作。
*   **命令侧使用 effective policy，运行时等待 `/reload`**：命令处理器用一个实例级 effective config 判断写入是否完成并决定是否提示 `/reload`；它不修改工厂期 `config`，也不在当前会话改变 prompt 或缓存。
*   **`enabled: false` 时完全静默**：不提示、不引导、不写文件、不修改 skills 页面，一切按 pi 默认行为处理。

交互方式：TUI 使用 `ctx.ui.custom()` + `@earendil-works/pi-tui` 组件实现列表回环、filter 快捷键（复用 `/tree` 的键位 ID 并显示 hint）与搜索；RPC 用 `ctx.ui.select` / `ctx.ui.input` 菜单实现行为等价的操作；print / JSON 模式仍使用文本子命令，输出走 stderr。

## The Problem

1.  **TUI 操作后丢失上下文。** 当前 `/skills` 在 TUI 中选择技能、执行“Pin to default / Pin to deferred / Clear pin / Show description”后命令直接结束。技能多时逐个修改需要反复输入 `/skills` 并重新定位。
2.  **新技能的默认归属不可配置。** 目前新发现的技能没有 pin，只能等自动分类；用户无法表达“所有新技能默认进 `default` / `auto` / `deferred`”的偏好。
3.  **首次安装与配置不完整缺少引导。** 升级或首次安装时，技能目录里可能已存在大量技能，且没有发生过任何 pin；此时插件无法判断新技能应归入哪个类别，需要一次性引导用户设置新技能默认策略并完成既有技能的分类。
4.  **技能列表缺少按 pin 状态过滤。** 技能数量大时，需要按 `all` / `default` / `auto` / `deferred` 查看；过滤不应改变技能在列表中的原有顺序。
5.  **技能列表缺少搜索。** pi 的默认技能入口是 `/skill:` 命令补全，其 `fuzzyFilter` 只匹配命令名（不匹配 `description`），pi 也没有独立的技能管理列表界面。因此 `/skills` 页面需要自行提供按 `name + description` 的搜索；由于没有现成可复用的列表搜索实现，采用 pi-tui 的 `fuzzyFilter`，按匹配度排序。
6.  **历史数据初始化被推迟。** 利用安装插件前的 pi 对话历史建立初始使用分数（`/skills init`）需要先确定会话存储格式与评分可信度，本轮不实现。

## Goals

*   **TUI 列表回环**：在 `/skills` 的 TUI 列表中选择技能并执行 pin / auto / defer / 查看描述后，返回刷新后的技能列表；只有在一级列表于搜索词为空时显式取消才退出命令。
*   **可配置的新技能默认 pin**：新增 `/skills setting` 子命令与 `config.json` 字段 `newSkillDefaultPin`（`auto` / `default` / `deferred`）。默认策略应用于“没有 pin 的可见技能”（新发现或尚未分类的技能）；已有 pin 的技能不被改写（除非用户在引导的批量步骤中显式选择，见下文）。设置只落盘，修改命令侧 effective policy，不修改当前实例内存配置；运行时生效点是 `/reload`。
*   **首次使用引导与不完整状态处理**：当 `enabled: true` 且（缺少默认策略字段，或存在未 pin 的可见技能）时，插件完全 passthrough，每个会话提示一次运行 `/skills`。`/skills`（无参数）在此时进入引导/设置流程，不显示技能列表；完成后提示 `/reload`。
*   **按 pin 状态过滤**：`/skills` 列表支持 `all` / `default` / `auto` / `deferred` 四种 filter，按技能的 pin 值精确匹配；默认从 `all` 开始。过滤只筛选、不重排：无搜索词时保持 pi 发现顺序。列表仅在“配置齐全且全部可见技能都有 pin”时显示，因此列表中没有缺失 pin 的条目。
*   **快捷键模仿 `/tree`**：复用 `app.tree.filter.*` 键位 ID，支持直接切换到各 filter 与向前/向后循环切换，并在界面中显示当前配置下的 shortcut hint。
*   **按名称和描述搜索**：`/skills` 列表提供简单文本匹配搜索，匹配对象为 `name` 与 `description`，使用 `@earendil-works/pi-tui` 的 `fuzzyFilter` 实现，结果按匹配得分排序（低分在前，同分保持原有发现顺序）；搜索与 filter 为 AND 叠加；搜索词为空时恢复发现顺序。
*   **三类 pin 与预算规则**：显式 `pin: default` 不受 `defaultSkillCount` 预算影响，全部保留完整描述并占用名额；自动档名额为 `max(0, defaultSkillCount - pinnedDefault.size)`；当显式 default 已占满预算时，`auto` 技能分数再高也不会进入 default。
*   **保持既有不变量**：不改动系统提示词 section 的字节稳定性与缓存 epoch 规则；不污染 stdout；不改变 pi 原生 `/skill:` 命令与技能渲染；持久化继续遵守文件锁与 fail-soft 读约定；`enabled: false` 时完全静默。
*   **可执行的交互契约**：所有新增对话框、通知、错误与列表输出按 `UI Copy and Message Catalog` 的逐字文本实现。

## Non-Goals

*   不实现 `/skills init`：不扫描历史对话，不建立历史使用分数，不定义其持久化格式或命令行契约。
*   不修改 `search.ts` 的检索算法、`triggers.ts` 的解析规则或 `defaultSkillCount` 的自动分类公式（仅把 `pin: auto` 纳入自动候选池）。
*   不改变 pi 自身的技能发现、`/skill:` 命令列表、原生 `<skills>` 块渲染，也不改变技能发现顺序。
*   不为 `print` / JSON 等无交互模式弹出或阻塞引导流程；它们只输出文本提示。
*   不实现多选控件或通用批量编辑器：引导只能用单选对话框表达“全部既有技能选同一类别”或“未 pin 技能应用同一默认策略”。
*   不在 filter 中引入自定义排序规则；不实现三栏并排布局。
*   不在 `/skills` 页面搜索中复用面向模型的 `skills_search` BM25 / 触发词评分逻辑。
*   不新增 keybindings 命名 ID（pi 不允许扩展向 `keybindings.json` 注册新 ID），只复用现有的 `app.tree.filter.*` 键位 ID。
*   不保留 `unpin` 墓碑语义；不实现旧 `data.json` 中 `tier: null` 的迁移（插件尚未正式发布）。
*   非 UI 模式的 `list` 子命令不增加搜索参数。
*   本轮不新增“把默认策略批量应用到未 pin 技能”的非交互子命令；非交互初始化由 `/skills setting` 与逐个 `/skills pin|auto|defer` 完成。
*   本轮不实现延迟可撤销的 `skills_search` 工具能力；工厂期注册在 passthrough 行为下按 D4 的定义为空命中。

## Design Decisions

### D1. Pin 模型与分类语义

用户视角的 pin 值类型为 `PinValue = "default" | "auto" | "deferred"`，持久化在 `data.json` 的 `pins[name]`：

| pin 值 | 持久化结构 | 分类含义 |
|---|---|---|
| `default` | `{ "tier": "default", "updatedAtMs": n }` | 固定 `default` 档，保留完整描述，占用 `defaultSkillCount` 名额 |
| `auto` | `{ "tier": "auto", "updatedAtMs": n }` | 自动候选，按评分竞争剩余自动档名额；分类结果仅内存维护 |
| `deferred` | `{ "tier": "deferred", "updatedAtMs": n }` | 固定 `deferred` 档，在提示词中只列 name + location，进入 `skills_search` 索引 |

规则：

*   每个可见技能最终必须有一个 pin 值。**无 pin 表示“从未被插件处理过”**，不是 `auto`；`usage` 记录的存在与否不影响该判定。
*   插件内部的 `Tier` 仍为 `"default" | "deferred"`；`classify()` 每个 epoch 依据当前 `pins`、`usage`、`config` 与 `now` 计算 `tierByName` / `defaultNames` / `deferredNames`，不把自动分类结果写回 `pins`。
*   不再产生 `tier: null` 墓碑；`normalizePinEntry` 接受 `{ tier: PinValue, updatedAtMs }`，兼容旧普通字符串形式 pin（`"default"` / `"deferred"` / `"auto"` → `updatedAtMs: 0`）；读取到 `null` 或未知 pin 值返回 `undefined`，该条目在读取时被丢弃，该技能视为无 pin（从而触发初始化/引导）。
*   `isPinValue(value): value is PinValue` 在 `src/types.ts` 定义并由 `src/catalog.ts` 重新导出；`store`、`config`、`guide` 共用同一守卫。
*   `PinEntry` 固定为 `{ tier: PinValue; updatedAtMs: number }`，不区分 pin 的来源（用户显式设置 vs 引导批量写入 vs 默认策略写入）。
*   `disableModelInvocation` 技能在可见列表中过滤掉，不参与引导、就绪判定、列表、搜索与分类。

### D2. 预算与自动档名额

沿用现有 `classify()` 的结构与确定性排序，仅将 `auto` 纳入自动候选池：

*   `pinnedDefault = { s | pin(s) === "default" }`
*   `pinnedDeferred = { s | pin(s) === "deferred" }`
*   `automatic = { s | pin(s) === "auto" }`；`pin` 缺失或非法（`store` 读取阶段已丢弃）也按自动候选处理，保证纯函数行为确定
*   `slots = max(0, defaultSkillCount - pinnedDefault.length)`
*   自动候选按 `scoreOf(usage, now, config)` 降序 → `firstSeenAtMs` 升序（缺失视为最大值）→ `name` 升序排序，取前 `slots` 个进入 `default` 档，其余为 `deferred` 档。
*   输出仍按 pi 传入的发现顺序生成 `defaultNames` / `deferredNames`。

含义：

*   所有显式 `pin: default` 技能不受预算限制，全部以完整描述渲染，并各占一个名额。
*   若 `pinnedDefault.length >= defaultSkillCount`（包括等号），则 `slots = 0`：无论 `auto` 技能分数多高，都不会进入 default 档；`defaultSkillCount === 0` 时所有 `auto` 技能进入 deferred。
*   显式 `pin: deferred` 永不计入 default 档。

### D3. 配置字段、就绪判定与配置写回

`config.json` 新增字段：

```json
{
  "newSkillDefaultPin": "auto"
}
```

*   取值范围为 `"auto" | "default" | "deferred"`。`resolveConfig()` 解析该字段；缺失、无效、文件不存在/无法解析、或 `version` 不为 `1` 时解析为 `newSkillDefaultPin: null`（`DEFAULT_CONFIG` 中也为 `null`），表示“未配置默认策略”。
*   **就绪判定（纯函数）**：

    `isCatalogReady(config, visible, store) := config.enabled && config.newSkillDefaultPin !== null && unpinnedSkills(visible, store).length === 0`

    其中 `visible` 必须已按 `!disableModelInvocation` 过滤且保持发现顺序；`unpinnedSkills` 只检查 `store.pins[name]?.tier` 是否为合法 `PinValue`。空 `visible` 集合在 `enabled` 且策略非空时为就绪（空集真）。
*   **effective policy**：
    *   扩展工厂读取一次 `config`，作为运行时配置；`config.newSkillDefaultPin` 不在工厂运行期间被重新读取。
    *   每个扩展实例维护 `effectivePolicy: PinValue | null`，初值为工厂期 `config.newSkillDefaultPin`。
    *   命令侧使用 `effectiveConfig = { ...config, newSkillDefaultPin: effectivePolicy }` 进行 `planSetup`/`isCatalogReady`/`/reload` 提示判断。
    *   `writeNewSkillDefaultPin` 成功落盘后仅更新 `effectivePolicy`；不修改内存 `config`，不触发当前实例的 `before_agent_start` 行为变化。运行时激活仍由 `/reload` 创建的新扩展实例完成（`sessionPassthrough` 在实例内粘滞，见 D4）。
*   **配置写回契约**（`src/config.ts` 的 `writeNewSkillDefaultPin(path, value)`，使用 `src/atomic.ts` 的 `writeFileAtomic`）：
    1.  校验 `isPinValue(value)`；不合法时抛出 `Internal error: Invalid newSkillDefaultPin value: <String(value)>.`（命令入口已先校验，运行时保护仍保留）。
    2.  尝试以 UTF-8 读取文件：
        *   文件不存在（`ENOENT`）：创建父目录（由 `writeFileAtomic` 递归 `mkdirSync`），写入 `{ "version": 1, "newSkillDefaultPin": value }` 的 `JSON.stringify(..., null, 2) + "\n"`。
        *   其他读取错误：抛出 `Could not read config.json: <message>`。
    3.  解析失败：抛出 `config.json is not valid JSON: <message>`。
    4.  解析结果不是普通对象（数组、`null`、原始值）：抛出 `config.json must contain a JSON object.`。
    5.  `version` 存在且不等于 `1`：抛出 `Unsupported config.json version: <String(version)>. Expected version 1.`。
    6.  其他情况保留既有 JSON 对象的所有字段（包括未知键）与 `version` 缺省状态，只更新 `newSkillDefaultPin` 为 `value`（`{ ...parsed, newSkillDefaultPin: value }`），以 2 空格缩进加尾随换行的格式经 `writeFileAtomic` 原子写入（临时文件 `${path}.tmp-${pid}-${counter}`，成功后 `renameSync`；失败清理临时文件并重新抛出；写入/重命名错误包装为 `Could not write config.json: <message>`）。
    7.  文件损坏或版本不符时绝不覆盖用户文件；`/skills` 捕获错误并输出 `The setting was not saved: <message>`，若错误属于损坏/版本不符再输出恢复指引 `Fix or remove config.json, run /reload, and retry /skills.`（见 `UI Copy and Message Catalog`）。
    8.  配置写回没有额外的跨进程锁；并发 `/skills` 引导以最后写入为准（初始化是低频显式操作）。`data.json` 的 pin 合并继续使用既有跨进程锁与时间戳规则。

### D4. 未初始化状态：passthrough、每会话一次提示与 `/reload`

触发条件（`enabled: true` 时）：`!isCatalogReady(effectiveConfig, visible, store)`，即缺少默认策略字段（`effectivePolicy === null`）或当前可见技能中存在没有合法 pin 的技能。

处于该状态时，插件完全 passthrough：

*   **锁存与清理**：扩展实例维护 `sessionPassthrough: boolean`（初值 `false`）、`incompleteNotified: boolean`（初值 `false`）与 `effectivePolicy`。`latchPassthrough()` 在首次检测到未就绪时执行一次：
    *   `sessionPassthrough = true`
    *   `classification = undefined; skills = []; searchIndex = undefined`
    *   不修改 `store` / `delta`
*   **锁存入口**：
    *   `before_agent_start`：每次先计算 `visible` 与 `effectiveConfig`；若 `!sessionPassthrough && !isCatalogReady(effectiveConfig, visible, store)` 调用 `latchPassthrough()`。如果实例已经 passthrough，即使 effective config 随后写入成功也保持 passthrough，直到新实例。
    *   `/skills` 命令 handler：在任何子命令路由之前用 `planSetup(visible, store, effectiveConfig)` 判定；`stage !== "S4"` 时调用 `latchPassthrough()`。因此 slash 命令在首个 `before_agent_start` 之前执行时也不会漏锁存。
    *   `session_start`：重置 `incompleteNotified = false`、清空缓存与 `skills`/`fingerprint`、`epochDirty = true`，并重新读取 `store`；**不重置** `sessionPassthrough` 与 `effectivePolicy`（实例内粘滞直到 `/reload` 创建新实例）。
*   **`before_agent_start(event, ctx)` 规则**：

    ```ts
    if (!config.enabled) return;
    const options = event.systemPromptOptions;
    const current = toSkillInfos(options.skills ?? []);
    const visible = current.filter((skill) => !skill.disableModelInvocation);
    const effectiveConfig = { ...config, newSkillDefaultPin: effectivePolicy };
    if (!sessionPassthrough && !isCatalogReady(effectiveConfig, visible, store)) {
      latchPassthrough();
    }
    if (sessionPassthrough) {
      if (!incompleteNotified && !isCatalogReady(effectiveConfig, visible, store)) {
        incompleteNotified = true;
        notifyUnready(ctx);
      }
      return; // 不赋值 skills，不 markSeen，不修改 options/sections
    }
    skills = current;
    // ...既有 fingerprint/classification/applyCatalog/sections 逻辑不变...
    ```

*   **`notifyUnready(ctx)`**：`ctx.hasUI` 为真（TUI / RPC）时使用 `ctx.ui.notify("Skills catalog is not ready yet. Run /skills to finish setup.", "warning")`；print / JSON 模式写入 stderr：`[pi-skills-defer] Skills catalog is not ready yet. Run /skills to finish setup.\n`。`incompleteNotified` 在通知发出后置位；`/skills` 引导保存成功或发出 reload 提示时也置位（`markSetupNotified`），确保每会话最多一次“未就绪”提示，且完成设置后不再重复“run /skills”。
*   **事件路径不写入**：
    *   `before_agent_start` 在 passthrough 时 early return：不调用 `markSeenSkills`，不生成 classification/search index，不修改 `options.skills` / `options.sections`。
    *   `tool_result` 首行判断 `if (!config.enabled || sessionPassthrough) return;`，再判断 `event.isError`；不产生 usage 增量。
    *   `classificationFor(list)` 在 `config.enabled && !sessionPassthrough` 时才调用 `markSeenSkills(list)`；未就绪/ passthrough 路径不调用 classification。
    *   上述“不写 data.json / config.json”的规则只约束事件处理路径；显式子命令 `pin/auto/defer/setting` 与引导流程在 passthrough 期间仍允许写盘（写入后仍保持 `sessionPassthrough = true`，只提示 `/reload`）。
*   **`skills_search`**：
    *   扩展工厂只在 `config.enabled && config.newSkillDefaultPin !== null` 时注册 `skills_search`（缺默认策略的实例不暴露该工具）。`/reload` 是工具注册变化的时机。
    *   已注册的实例若在 passthrough（例如中途出现未 pin 的新技能），工具保持暴露但 `ensureSearchIndex()` 在 `sessionPassthrough` 时返回 `buildSearchIndex([])`；`execute` 在 `sessionPassthrough` 时直接返回空命中，文本与正常无命中一致：`No deferred skill matched "<query>". Try different wording, or read a candidate skill file directly if its name looks relevant.`，`details: { hits: [] }`（`query` 先按 `config.queryMaxChars` 截断）。
*   **提示与取消**：
    *   每个会话首次检测到未就绪状态时提示一次（见上）。
    *   用户在任何一步取消引导时不写入任何内容，通知 `Setup canceled. No changes were saved.`（warning）并保持 passthrough 状态（插件本就未修改 skills，无需“回退”）。
*   **生效路径**：引导或子命令写入配置与 pin 后提示 `/reload`。reload 重新运行扩展工厂读取 `config.json`，并在 `session_start` 重新读取 `data.json`；新实例若满足就绪判定，即开始正常的分类与渲染。插件不会在当前会话直接修改 message 上下文。
*   **新技能出现**：技能列表一般在 `session start` 或 `/reload` 时随资源重新加载更新；新技能没有 pin 会使新实例判定未就绪，回到 passthrough 并提示 `/skills`。
*   **已知边界的明确行为**：若配置已经齐全且 `skills_search` 在工厂期已注册，但后续 `before_agent_start` 发现新出现的未 pin 可见技能，实例锁存 passthrough 并清空 `classification`/`skills`/`searchIndex`；工具仍暴露但命中为空，直到用户完成设置并 `/reload`。这是工厂期工具注册无法撤销带来的已知边界，设计接受，本轮不引入延迟可撤销机制。

### D5. `/skills` 入口路由与引导流程

`/skills`（无参数）按以下顺序处理：

1.  `enabled: false` → 输出 `pi-skills-defer is disabled in its configuration.` 并返回，不显示列表、不引导、不写入（disabled 优先于未就绪）。
2.  取当前全量技能 `allSkills = toSkillInfos(ctx.getSystemPromptOptions().skills ?? [])`，可见技能 `visible = allSkills.filter(s => !s.disableModelInvocation)`，`effectiveConfig = { ...config, newSkillDefaultPin: effectivePolicy }`。
3.  调用 `planSetup(visible, store, effectiveConfig)`；若 `stage !== "S4"`，调用 `latchPassthrough()`。
4.  **未就绪（`stage !== "S4"`）** → 进入引导/设置流程，不显示列表：
    *   TUI / RPC（`ctx.hasUI`）执行 `runSetupFlow(ctx, state, plan)`。
    *   print / JSON 输出非 UI 指引文本（见 `UI Copy and Message Catalog` 的 `setupNotReadyReason`，并使用 `emit` 走 stderr）。
5.  **就绪但当前实例 passthrough（`stage === "S4" && sessionPassthrough`）** → 输出 `Setup saved. Run /reload to apply the changes.`（info）并返回；不调用 classification，不显示列表。
6.  **就绪且非 passthrough** → 按模式进入列表：`ctx.mode === "tui"` 用自定义组件；`ctx.mode === "rpc"` 用 `select/input` 菜单；`!ctx.hasUI`（print / JSON）打印计数文本。

引导/设置流程由纯函数 `planSetup(visible, store, config)` 分类，再由 `ctx.ui.select` 对话框执行（TUI 与 RPC 都支持 `ctx.ui.select`）。类型与完整签名见 `Technical Plan` 的 `src/guide.ts`。

`planSetup` 的分支规则（唯一规则，按顺序判定）：
1. `policy !== null && unpinnedNames.length === 0` → `S4`
2. 否则 `policy === null && pinnedVisibleCount === 0` → `S1`
3. 否则 `policy === null` → `S2`
4. 否则 → `S3`

其中 `pinnedVisibleCount` 只统计可见技能中 `isPinValue(store.pins[name]?.tier)` 为真的条目；隐藏/已删除技能的历史 pin 只进入 `ignoredPinNames`，不参与阶段判定或计数。`visible` 必须已按 `!disableModelInvocation` 过滤并保持发现顺序；`unpinnedNames` 为可见技能中无合法 pin 的技能名（发现顺序）。空可见技能集：`policy === null` 时为 `S1`（只询问策略，跳过批量选择），`policy !== null` 时为 `S4`。

引导流程：

*   **S1：首次安装**（`newSkillDefaultPin === null` 且没有任何可见技能带既有 pin）
    1.  选择新技能默认策略：`ctx.ui.select("Choose the default pin for newly discovered skills:", ["auto", "default", "deferred"])`。
    2.  若存在可见技能：选择“全部现有可见技能归入的同一类别”：`ctx.ui.select("Choose a pin for all <N> existing skills:", ["auto", "default", "deferred"])`；`N === 0` 时跳过。
    3.  确认后先调用 `state.setNewSkillDefaultPin(policy)`；成功且存在可见技能时再调用 `state.setPins(plan.unpinnedNames.map(name => ({ name, pin: bulk })))`。
    4.  成功后（见统一成功规则）提示 `/reload`；若溢出谓词为真，先发非阻塞警告。
*   **S2：混合状态**（缺少默认策略，但已有部分可见技能带 pin）
    1.  显示提示（嵌入对话框 title）：`Choose the default pin for <M> unpinned skills (<N> existing pins will be kept):`。
    2.  只询问新技能默认策略（`auto` / `default` / `deferred`）。
    3.  确认后用 `state.setNewSkillDefaultPin(policy)` 写入配置，再对 `unpinnedNames` 对应的技能调用 `state.setPins(entries)`；已有 pin 保持不变。
    4.  成功规则、溢出提示同 S1（`finalPinnedDefaultCount` 含已有 default pin 与 `policy === "default"` 时的未 pin 数量）。
*   **S3：默认策略已配置但存在未 pin 技能**（例如新增技能后）
    1.  显示当前默认策略与未 pin 技能数量：`ctx.ui.select("Default pin is \"<policy>\". Apply it to <M> unpinned skills?", ["Apply", "Cancel"])`。
    2.  选择 `Apply` 后只对 `unpinnedNames` 调用 `state.setPins(entries)`；不写配置。
    3.  成功规则、溢出提示同 S1（`finalPinnedDefaultCount` 含已有 default pin 与 `policy === "default"` 时的未 pin 数量）。
*   **S4：就绪** → 不进入引导。

`runSetupFlow` 的取消、失败与成功规则：

*   任一 `ctx.ui.select` 返回 `undefined`（取消）或 S3 选择 `Cancel`：不执行任何写入；调用 `state.latchPassthrough()`；通知 `Setup canceled. No changes were saved.`（warning）；返回 `false`。
*   配置写回抛错：通知 `The setting was not saved: <message>`（error）；若错误属于 `config.json` 损坏/版本不符，再通知 `Fix or remove config.json, run /reload, and retry /skills.`（warning）；调用 `state.latchPassthrough()`；返回 `false`，不写 pins、不发成功/reload 提示。
*   配置写回成功但 `state.setPins` 抛错：通知 `The pin was not saved: <message>`（error）；调用 `state.latchPassthrough()`；返回 `false`，不写成功/reload 提示（配置若已落盘则保留，下一次 `/skills` 按 S3 处理）。
*   全部写入成功：若 `overflowWarningNeeded(finalPinnedDefaultCount, config.defaultSkillCount)` 为真，先通知溢出警告；再通知 `Setup saved. Run /reload to apply the changes.`（info）；调用 `state.markSetupNotified()` 与 `state.latchPassthrough()`；返回 `true`。
*   溢出谓词：`finalPinnedDefaultCount > 0 && finalPinnedDefaultCount >= config.defaultSkillCount`，统一用于 S1/S2/S3（包含等号）。`finalPinnedDefaultCount` 为写入后可见技能中最终 pin 为 `default` 的数量：S1 为 `bulk === "default" ? visibleCount : 0`；S2/S3 为“已有可见技能中 pin 为 default 的数量（不含未 pin）”加上 `policy === "default" ? unpinnedNames.length : 0`。
*   引导中的批量写入通过一次 delta + 一次 `flushStore()` 完成，仍然在既有文件锁内与最新磁盘状态合并；配置写回是独立的原子文件写。

其他约定：

*   所有选择完成前不写入磁盘；写入失败时报告错误，命令侧与事件路径保持 passthrough。
*   没有可见技能时，S1 只询问新技能默认策略；写入配置后即满足“全部可见技能都有 pin”（空集真），提示 `/reload`。
*   非 UI 模式（print / JSON）无法交互：`/skills` 无参数输出未就绪原因与操作指引（见 `UI Copy and Message Catalog`），不弹出引导。

### D6. 子命令

子命令集合为 `SUBCOMMANDS = ["list", "pin", "auto", "defer", "show", "setting"]`；移除 `unpin`（插件未发布，`auto` 取代其语义，设置永远是三选一，没有清空状态）。

*   `/skills pin <name>` → 写 `pin: default`；`/skills auto <name>` → 写 `pin: auto`；`/skills defer <name>` → 写 `pin: deferred`。
*   `/skills setting auto|default|deferred` → 只写 `config.json` 的 `newSkillDefaultPin`，不改动任何既有 pin；成功后提示需要 `/reload` 生效。
*   `/skills setting`（无参数）：
    *   TUI / RPC（`ctx.hasUI`）弹出 `ctx.ui.select("Choose the default pin for newly discovered skills:", ["auto", "default", "deferred"])`；取消则不写盘并返回。
    *   非 UI 打印当前 effective policy：已设置时输出 `Current default pin for new skills: <value>.`，未设置时输出 `Current default pin for new skills: unset. Use /skills setting <auto|default|deferred>.`。
*   `/skills` 路由矩阵：

    | 状态 | 无参数 | `list` | `show <name>` | `pin/auto/defer <name>` | `setting [value]` | 未知子命令 |
    |---|---|---|---|---|---|---|
    | `enabled: false` | disabled warning，返回 | disabled warning，返回 | disabled warning，返回 | disabled warning，返回 | disabled warning，返回 | disabled warning，返回（先判禁用） |
    | 未就绪（`stage !== "S4"`） | 引导（TUI/RPC）或未就绪指引（非 UI） | 未就绪文本诊断（`<N> skills · not ready`） | 校验/显示技能信息 | 允许校验并写入（仍 passthrough） | 允许校验/选择并写配置（仍 passthrough） | `Unknown subcommand "<subcommand>".` |
    | 就绪且 `sessionPassthrough` | `Setup saved. Run /reload to apply the changes.` | reload 待应用文本诊断（`<N> skills · reload pending`） | 校验/显示技能信息 | 允许写入；若使 effective 目录就绪则成功文案追加 reload 提示 | 允许写配置并返回成功/reload 文案 | `Unknown subcommand "<subcommand>".` |
    | 就绪且非 passthrough | TUI/RPC 列表或非 UI 计数文本 | 完整分类文本（tier/score/pin） | 校验/显示技能信息 | 允许写入并输出 `<name> pinned to <pin>.` | 允许写配置并返回成功/reload 文案 | `Unknown subcommand "<subcommand>".` |

*   参数解析与校验：
    *   `trimmed = args.trim()`；空字符串走无参数路由。否则 `tokens = trimmed.split(/\s+/)`，`subcommand = tokens[0]`，`argument = tokens.slice(1).join(" ").trim()`，`tokenCount = tokens.length - 1`。
    *   `pin` / `auto` / `defer`：`tokenCount === 0` → `Usage: /skills <subcommand> <skill-name>.`（error）；找不到技能 → `No skill named "<argument>".`（error）；成功写入 → `<name> pinned to <pin>.`（info）；若当前实例 `isPassthrough()` 且写入后 `isReady()` 为真，成功文案追加 ` Run /reload to apply the changes.`；失败 → `The pin was not saved: <message>`（error）。
    *   `show`：`tokenCount === 0` → `Usage: /skills show <skill-name>.`（error）；找不到 → `No skill named "<argument>".`（error）；成功 → `<name>\n<description>\n<filePath>`（info）；任意 enabled 状态可用（包括未就绪/passthrough），不写盘。
    *   `setting`：
        *   `tokenCount === 0`：按上文 UI 选择/非 UI 当前值输出。
        *   `tokenCount > 1` → `Usage: /skills setting <auto|default|deferred>.`（error）。
        *   `tokenCount === 1` 且 `argument` 不是 `"auto"|"default"|"deferred"` → `Invalid default pin "<argument>". Use auto, default, or deferred.`（error）。
        *   合法值调用 `setNewSkillDefaultPin(value)`；成功 → `Default pin for new skills set to <value>. Run /reload to apply the setting.`（info）；失败 → `The setting was not saved: <message>`（error），若属损坏/版本不符再追加恢复指引（warning）。
    *   `list`：不写盘；未就绪或 `sessionPassthrough` 路径不调用 classification。
        *   就绪且非 passthrough：输出 `${default} default / ${deferred} deferred\n${visible.map(describeSkill).join("\n")}`，其中 `describeSkill` 为 `${name} — ${tier} · score ${score.toFixed(2)} · pin ${pin}`（pin 一定合法）。
        *   未就绪（`stage !== "S4"`）：输出 `<visible.length> skills · not ready`，若存在技能则换行后逐行 `${name} — pin ${store.pins[name]?.tier ?? "unset"}`；空集合时只输出 header。
        *   就绪且 `sessionPassthrough`：输出 `<visible.length> skills · reload pending`，若存在技能则换行后逐行 `${name} — pin <pin>`（空集合时只输出 header）。
    *   `describeSkill` 不再出现 `unpin` 字样；无 pin 只用 `pin unset`，且仅用于未就绪/待 reload 的文本 `list` 诊断。
*   `pi.registerCommand` 的 `description` 改为 `"Inspect the skill catalog, pin skills to default, auto, or deferred, and set the default pin for new skills"`；`completeSkillsCommand` 的 `SUBCOMMANDS` 同步更新；`getArgumentCompletions` 继续按前缀过滤 `SUBCOMMANDS`。
*   错误消息沿用现有风格（`The pin was not saved: ...`、`The setting was not saved: ...`）。
*   所有输出通过 `emit`：`ctx.hasUI` 时 `ctx.ui.notify(message, level)`；否则写入 stderr（不写 stdout）。

### D7. `/skills` 列表交互

列表仅在就绪且非 passthrough 时展示，因此每一行都有合法 pin 值；filter 直接按 pin 值匹配，不存在缺失情况。

#### 数据推导

1.  取当前可见技能（`!disableModelInvocation`），保持 pi 传入的发现顺序。
2.  按 filter 筛选：`all`（全部）、`default`（`pin === "default"`）、`auto`（`pin === "auto"`）、`deferred`（`pin === "deferred"`）。
3.  若 `query.trim() !== ""`：对筛选后的列表调用 `fuzzyFilter(rows, query.trim(), (row) => \`${row.name} ${row.description}\`)`，按匹配得分升序返回（同分保持原顺序）；`query.trim() === ""`（含纯空白）保持发现顺序。
4.  行文本显示技能名、当前档位（`tierByName`）、分数与 pin：`${name} — ${tier} · score ${score.toFixed(2)} · pin ${pin}`，使用 `truncateToWidth` 适配终端宽度。
5.  行数据通过 `state.rows()` getter 每次循环重新读取，避免 pin 写入后显示陈旧 store/classification。

#### TUI（`ctx.mode === "tui"`）

*   使用 `ctx.ui.custom()` 渲染自定义列表组件；工厂回调提供 `tui`、`theme`、`keybindings` 与 `done`。完整类型、渲染窗口与输入契约见 `Technical Plan` 的 `src/skills-ui.ts`。
*   外层循环持有 `filter: FilterValue = "all"` 与 `query = ""`；每轮用当前 values 创建新的 `SkillsListComponent` 实例，组件通过 `done` 返回 `{ type: "select", name, filter, query }` 或 `{ type: "exit", filter, query }`；操作完成后由外层循环重新打开列表组件，并保留返回的 `filter`/`query`。
*   输入处理顺序：6 个 filter 快捷键优先于其余按键；其后依次处理 `tui.select.cancel`（Esc：搜索词非空时先清空搜索词，搜索词为空时退出命令）、`tui.select.up/down`（0 行忽略，否则环绕移动选中项）、`tui.select.confirm`（Enter：0 行忽略，否则选中技能）、`tui.editor.deleteCharBackward`（删除搜索词末尾字符）；可打印字符先由 `@earendil-works/pi-tui` 的 `decodePrintableKey` 识别并追加到搜索词（选中项归 0），未识别但长度 > 0 且不含控制字符的普通文本同样追加（与 pi `tree-selector` 一致），其他输入忽略。任何状态变更后调用 `invalidate()` 与 `tui.requestRender()`。
*   Filter 键位复用 `/tree` 的键位 ID，以便继承用户在 `keybindings.json` 中的重映射（pi 不允许扩展注册新的命名 ID）：

    | 动作 | 复用的 keybinding ID | 默认键 |
    |---|---|---|
    | filter `all` | `app.tree.filter.all` | `ctrl+a` |
    | filter `default` | `app.tree.filter.default` | `ctrl+d` |
    | filter `auto` | `app.tree.filter.noTools` | `ctrl+t` |
    | filter `deferred` | `app.tree.filter.userOnly` | `ctrl+u` |
    | 向前循环 | `app.tree.filter.cycleForward` | `ctrl+o` |
    | 向后循环 | `app.tree.filter.cycleBackward` | `shift+ctrl+o` |

    `app.tree.filter.labeledOnly` 不使用。循环顺序为 `all → default → auto → deferred → all`（反向为逆序）。Hint 通过 `keybindings.getKeys(id)` 取当前配置的按键数组，以 `keys.join("/")` 格式化后用 ` · ` 连接各段；`keybindings.matches(data, id)` 负责匹配。
*   Enter 后由外层用 `ctx.ui.select(name, ["Pin to default", "Pin to auto", "Pin to deferred", "Show description", "Back"])` 进入操作菜单：
    *   Pin 操作调用 `state.setPin(name, pin)` 并持久化，成功后 `state.notify(\`${name} pinned to ${pin}.\`, "info")` 并重新打开列表（保持 filter/query）；失败时 `state.notify(\`The pin was not saved: ${message}\`, "error")` 并重新打开列表。
    *   `Show description` 展示 `${name}\n${description}\n${filePath}` 后返回列表。
    *   `Back` 或取消操作菜单返回列表。
    *   只有一级列表在搜索词为空时的 `tui.select.cancel` 才退出 `/skills` 命令。
*   组件渲染规则：第 1 行为 `Skills — filter: ${filter} · search: ${query === "" ? "(none)" : query} · ${displayed.length}/${rows.length}`；第 2 行为 hint；技能列表最多显示 12 行窗口（以选中项居中并夹紧），0 行时显示 `No skills match the current filter/search.`；所有行经 `truncateToWidth` 适配宽度；选中项前缀 `> `，其余 `  `。
*   实现注意：`setPin`/`setPins` 会替换模块级 `store` 引用，组件/命令状态必须通过 getter（`getStore()`、`getConfig()`、`getClassification()`、`getRows()`、`isReady()`、`isPassthrough()`）读取最新值，避免刷新后显示陈旧数据。

#### RPC（`ctx.mode === "rpc"`）

不使用 `ctx.ui.custom()`（RPC 下返回 `undefined`），改用 `ctx.ui.select` / `ctx.ui.input` 循环实现行为等价：

*   主菜单 `select` 标题：`Skills (${displayed.length}/${rows.length})`；项顺序固定为：
    1. `Filter: ${filter}`
    2. `Search: ${query === "" ? "(none)" : query}`
    3. 若 `query !== ""`：`Clear search`
    4. 技能行：`${index + 1}. ${name} — ${tier} · score ${score.toFixed(2)} · pin ${pin}`（`index` 为 `displayed` 中 0-based 下标）
*   顶层取消（`select` 返回 `undefined`）即退出命令。
*   选 `Filter:` → `ctx.ui.select("Filter skills:", ["all","default","auto","deferred"])`；取消保持原 filter；选择后更新并回到主菜单。
*   选 `Search:` → `ctx.ui.input("Search skills (empty clears):", query)`；`undefined`（取消）保持原 query；字符串则 `query = input.trim()`（空串清除搜索）并回到主菜单。
*   选 `Clear search` → `query = ""` 并回到主菜单。
*   选技能行 → 按固定 label 数组的下标映射到 `displayed[index]`（不通过拆分 label 字符串恢复技能名，避免重名/歧义），进入与 TUI 相同的 5 项操作菜单（`Pin to default` / `Pin to auto` / `Pin to deferred` / `Show description` / `Back`）；`Back` 或取消返回主菜单；Pin 成功/失败调用 `state.notify`，随后回到主菜单；`Show description` 调用 `state.notify` 后回到主菜单。
*   空过滤结果时主菜单仍保留固定项与 0 个技能行；循环持续到用户在顶层取消。

#### 非 UI（print / JSON）

保持文本子命令行为（输出走 `stderr`），不提供交互列表或搜索参数；`/skills` 无参数在就绪时打印 default/deferred 计数，在未就绪时打印初始化指引，在就绪但 passthrough 时打印 reload 待应用文本。

### D8. 持久化、并发与失败处理

*   Pin 写入沿用 `data.json` 的增量 delta + 跨进程文件锁 + 原子写；合并按 `updatedAtMs` 后写覆盖，继续保证并发会话不会互相复活旧 pin。
*   引导/批量应用策略时，多个技能 pin 放在同一次 delta 中，使用同一时间戳，单次 `flushStore()` 完成。
*   `setPins(entries)` 在失败时回滚内存 `store` 到调用前快照并向上抛出；`performFlush` 仍按既有行为把 pending delta 合回队列等待后续重试。调用方必须把 `setPins` 抛错视为该次写入失败；当前实例保持 passthrough 直到 `/reload`。
*   配置写回是独立的原子文件写（`writeFileAtomic`）；并发 `/skills` 引导以最后写入为准（初始化是低频显式操作，不引入额外的配置锁）。
*   引导写入顺序固定为：S1/S2 先写配置（`setNewSkillDefaultPin`），成功后再写 pins（`setPins`）；S3 只写 pins。配置写失败不写 pins；配置成功但 pins 失败时保留已写入配置，下次 `/skills` 进入 S3。
*   写盘失败必须上报：pin 使用 `The pin was not saved: ...`，配置使用 `The setting was not saved: ...`，并遵循 `UI Copy and Message Catalog` 的恢复指引；不宣称设置成功；未就绪状态不因失败而改变。
*   `writeStore` 与配置写回共用 `src/atomic.ts` 的 `writeFileAtomic`（目录递归创建、同目录临时文件、`renameSync` 原子替换、失败清理临时文件）。

### D9. `enabled: false` 与跳过项

*   `enabled: false`：不注册 `skills_search`，不修改 skills/sections，事件路径不写配置/data，不做未初始化提示与引导；用户显式运行 `/skills`（任意子命令或无参数）时仅输出 `pi-skills-defer is disabled in its configuration.`（warning）并返回，不展示列表、不校验技能名、不写入。
*   `disableModelInvocation` 技能：无论插件处于何种状态都跳过（不要求 pin、不参与引导、不出现在列表与搜索中、不参与就绪判定与分类）；`classificationFor` 仍以包含这些技能的全量 `allSkills` 计算 fingerprint（与 `before_agent_start` 一致），`visible` 列表单独过滤。

### D10. `/skills init`（不实现）

历史对话分析、历史使用分数与相关持久化格式继续作为未来改进记录，不在本设计范围。

## UI Copy and Message Catalog

实现必须逐字匹配以下文本与占位符（`<...>` 为运行时值）。

### 会话与系统提示

| 场景 | 通道 | 精确文本 |
|---|---|---|
| 每会话未就绪提示 | UI `ctx.ui.notify(..., "warning")` | `Skills catalog is not ready yet. Run /skills to finish setup.` |
| 每会话未就绪提示 | stderr（print / JSON） | `[pi-skills-defer] Skills catalog is not ready yet. Run /skills to finish setup.` |
| 引导取消 | warning | `Setup canceled. No changes were saved.` |
| 引导保存成功 | info | `Setup saved. Run /reload to apply the changes.` |
| 就绪但实例 passthrough 时 `/skills` | info | `Setup saved. Run /reload to apply the changes.` |
| 溢出非阻塞提示 | warning | `With <finalDefaultCount> default-pinned skills, defaultSkillCount (<config.defaultSkillCount>) leaves no slots for auto skills; all explicit default pins are kept.` |

### 引导对话框

| 场景 | 标题 / 选项 |
|---|---|
| S1 策略选择 | title `Choose the default pin for newly discovered skills:`；options `["auto", "default", "deferred"]` |
| S1 批量选择 | title `Choose a pin for all <N> existing skills:`；options `["auto", "default", "deferred"]`（N=0 时跳过） |
| S2 策略选择 | title `Choose the default pin for <M> unpinned skills (<N> existing pins will be kept):`；options `["auto", "default", "deferred"]` |
| S3 确认 | title `Default pin is "<policy>". Apply it to <M> unpinned skills?`；options `["Apply", "Cancel"]` |
| `/skills setting` 无参数（UI） | title `Choose the default pin for newly discovered skills:`；options `["auto", "default", "deferred"]` |

### 非 UI 指引

`pi-skills-defer is not ready: <reason>. Run /skills in TUI or RPC mode to finish setup, or use /skills setting <auto|default|deferred> and /skills pin|auto|defer <skill-name>.`

`<reason>`：
*   仅缺策略：`the default pin for new skills is not set`
*   仅缺 pin：`<M> visible skills have no pin`
*   两者均缺：`the default pin for new skills is not set and <M> visible skills have no pin`

### 命令输出

| 场景 | 级别 | 精确文本 |
|---|---|---|
| 禁用 | warning | `pi-skills-defer is disabled in its configuration.` |
| 未知子命令 | error | `Unknown subcommand "<subcommand>".` |
| 未知技能 | error | `No skill named "<argument>".` |
| `pin/auto/defer` 缺技能名 | error | `Usage: /skills <subcommand> <skill-name>.` |
| `show` 缺技能名 | error | `Usage: /skills show <skill-name>.` |
| pin 写入成功 | info | `<name> pinned to <pin>.`；若 passthrough 且写入后 `isReady()` 为真，整句追加 ` Run /reload to apply the changes.` |
| pin 写入失败 | error | `The pin was not saved: <message>` |
| `setting` 成功 | info | `Default pin for new skills set to <value>. Run /reload to apply the setting.` |
| `setting` 失败 | error | `The setting was not saved: <message>`；若错误属于损坏/版本不符，随后 warning：`Fix or remove config.json, run /reload, and retry /skills.` |
| `setting` 非法值 | error | `Invalid default pin "<argument>". Use auto, default, or deferred.` |
| `setting` 参数过多 | error | `Usage: /skills setting <auto|default|deferred>.` |
| `setting` 无参数（非 UI，已设置） | info | `Current default pin for new skills: <value>.` |
| `setting` 无参数（非 UI，未设置） | info | `Current default pin for new skills: unset. Use /skills setting <auto|default|deferred>.` |
| `show` 成功 | info | `<name>\n<description>\n<filePath>` |
| `list` 就绪且非 passthrough header | info | `<default> default / <deferred> deferred`（随后逐行 `describeSkill`：`<name> — <tier> · score <score.toFixed(2)> · pin <pin>`） |
| `list` 未就绪 header | info | `<visible.length> skills · not ready`；有技能时换行后逐行 `<name> — pin <pin 或 "unset">` |
| `list` 就绪且 passthrough header | info | `<visible.length> skills · reload pending`；有技能时换行后逐行 `<name> — pin <pin>` |
| 无参数 `/skills`（非 UI，就绪） | info | `<default> default / <deferred> deferred` |
| TUI/RPC 技能行 | — | `<name> — <tier> · score <score.toFixed(2)> · pin <pin>` |
| TUI/RPC 操作菜单选项 | — | `["Pin to default", "Pin to auto", "Pin to deferred", "Show description", "Back"]` |
| `Show description` | info | `<name>\n<description>\n<filePath>` |
| TUI 列表标题行 | — | `Skills — filter: <filter> · search: <query 或 "(none)"> · <displayed.length>/<rows.length>` |
| TUI 空列表行 | — | `No skills match the current filter/search.` |
| RPC 主菜单标题 | — | `Skills (<displayed.length>/<rows.length>)` |
| RPC 固定项 | — | `Filter: <filter>`；`Search: <query 或 "(none)">`；仅有搜索词时增加 `Clear search` |
| RPC 技能行 | — | `<index + 1>. <name> — <tier> · score <score.toFixed(2)> · pin <pin>` |
| RPC Filter 子菜单 | — | 标题 `Filter skills:`；options `["all","default","auto","deferred"]` |
| RPC Search 输入框 | — | 标题 `Search skills (empty clears):`，占位/初值当前 query |

### 配置写回报错（`writeNewSkillDefaultPin` 抛出文本）

*   `Internal error: Invalid newSkillDefaultPin value: <String(value)>.`
*   `Could not read config.json: <message>`
*   `config.json is not valid JSON: <message>`
*   `config.json must contain a JSON object.`
*   `Unsupported config.json version: <String(version)>. Expected version 1.`
*   `Could not write config.json: <message>`

## Verified pi Host Facts

以下事实已在 pi 1.10.0（本机全局安装）与仓库依赖的 pi 1.9.1 源码/文档中核对；标为一致之处两版本相同：

*   **pi 没有技能数量上限或 name-only 降级**：两版本 `dist/core/skills.js:283-308` 的 `formatSkillsForPrompt` 遍历所有 `!disableModelInvocation` 技能，始终输出完整 `<description>`；无预算截断。`defaultSkillCount`（默认 8）是插件自身的约束。
*   **`ctx.ui` 与模式边界**：`ExtensionContext` 提供 `ui`、`mode`、`hasUI`（`dist/core/extensions/types.d.ts`）；TUI 与 RPC 的 `hasUI` 为 `true`，但 `ctx.ui.custom()` 仅在 `ctx.mode === "tui"` 可用，RPC 下返回 `undefined`（`docs/rpc-extension-ui.md:16,25`）；`select` / `confirm` / `input` / `notify` 在 TUI 与 RPC 均可用。
*   **`ctx.ui.custom()` 工厂与组件生命周期**：签名为 `custom<T>(factory: (tui, theme, keybindings, done) => (Component & { dispose?(): void }) | Promise<...>, options?)`（`types.d.ts:138`），`options` 支持 `overlay` 与 `blocked`；`Component` 要求 `render(width): readonly string[]` 与 `invalidate(): void`（`pi-tui/dist/tui.d.ts:68–94`）；`docs/tui.md:88–148` 的自定义屏幕示例要求在状态变化后调用 `invalidate()` 与 `tui.requestRender()`，并说明每个 custom component 实例只属于一次交互。
*   **`@earendil-works/pi-tui` 能力**：导出 `SelectList`、`Input`、`ScrollView`、`SettingsList`、`fuzzyFilter`、`truncateToWidth`、`decodePrintableKey`、`KeybindingsManager` 等；没有现成多选组件。`SelectList.setFilter` 只是前缀过滤；`fuzzyFilter(items, query, getText, getPenalty?)` 按空白与 `/` 拆词、要求所有词按序子序列匹配（大小写不敏感），分数越低越靠前，返回排序后的数组（同分顺序稳定，由稳定排序保持）。`decodePrintableKey(data): string | undefined` 由 `pi-tui/dist/keys.d.ts:182` 定义并在 `index.d.ts:23` 导出，`tree-selector.js` 用它追加搜索字符。`KeybindingsManager.getKeys(keybinding): KeyId[]`（`keybindings.d.ts:264`）返回键列表，不是格式化 hint；调用方用 `join("/")` 格式化。
*   **`/tree` filter 键位（两版本一致）**：`dist/core/keybindings.js:131-158` 定义 `app.tree.filter.default=ctrl+d`、`noTools=ctrl+t`、`userOnly=ctrl+u`、`labeledOnly=ctrl+l`、`all=ctrl+a`、`cycleForward=ctrl+o`、`cycleBackward=shift+ctrl+o`。`tree-selector.js` 用 `kb.matches` 处理、用 `getKeys` 生成 hint；`keybindings.json` 中不在已定义集合里的 ID 会被忽略（`pi-tui/dist/keybindings.js` 的 `rebuild`），因此扩展只能复用已有 ID。`pi.registerShortcut(shortcut: KeyId, options)` 接收原始 `KeyId`（`dist/core/extensions/types.d.ts:1298`，1.10.0），不是可命名的键位 ID。
*   **`/skill:` 补全**：`interactive-mode.js:622` 构造 `skill:<name>` 并附 description，但 `pi-tui/dist/autocomplete.js:246-248` 的 `fuzzyFilter` 只搜索命令名，不匹配 description；pi 没有内建技能管理列表。
*   **命令与事件上下文**：命令处理器的 `ctx.getSystemPromptOptions()` 返回 pi 的基础选项（包含全部技能，含 deferred 技能）；`before_agent_start` 的事件带有可变的 `systemPromptOptions` 与 `ctx`（`ExtensionHandler` 签名 `(event, ctx) => ...`），但普通事件上下文没有 `getSystemPromptOptions()`。
*   **`skills_search` 注册与配置读取时机**：扩展工厂只在初始化时读取一次 `config.json`（`src/index.ts:32-39`），`skills_search` 也在工厂期按 `enabled && newSkillDefaultPin !== null` 条件注册（`src/index.ts:399-452`）；因此 `/reload` 是配置生效与工具注册变化的唯一时机。
*   **`packages.md` 依赖规则**：`@earendil-works/pi-ai`、`pi-agent-core`、`pi-coding-agent`、`pi-tui`、`typebox` 为宿主提供包，应写入 `peerDependencies` 且范围为 `"*"`，不得放入 `dependencies`（`docs/packages.md:104–114`）。当前 `package.json` 已声明 `@earendil-works/pi-agent-core` / `pi-ai` / `pi-coding-agent` 为 `>=1.9.0 <2.0.0`、`typebox` 为 `>=1.3.0 <2.0.0`、`@earendil-works/pi-tui` 为 `"*"`（dev 固定 `1.9.1`）；既有 peer 范围保持不动，本设计仅新增 pi-tui。

## Technical Plan (Architecture)

### File Boundary

| 动作 | 仓库相对路径 |
|---|---|
| Create | `src/atomic.ts`、`src/guide.ts`、`src/skills-ui.ts`、`test/guide.test.ts`、`test/skills-ui.test.ts` |
| Modify | `src/types.ts`、`src/config.ts`、`src/store.ts`、`src/catalog.ts`、`src/index.ts`、`src/command.ts`、`test/config.test.ts`、`test/store.test.ts`、`test/catalog.test.ts`、`test/command.test.ts`、`test/e2e.test.ts`、`test/packaging.test.ts`、`test/behavior/run-behavior.mjs`、`package.json`、`bun.lock`、`README.md`、`CLAUDE.md`、`CHANGELOG.md`、`test/README.md`、`test/behavior/README.md`、`pi-skills-defer-设计.md` |
| Delete | 无 |

### `src/atomic.ts`（新文件）

导出：

```ts
export function writeFileAtomic(path: string, payload: string): void;
```

规则：`mkdirSync(dirname(path), { recursive: true })`；临时路径 `${path}.tmp-${process.pid}-${++counter}`；`writeFileSync(tempPath, payload, "utf-8")`；`renameSync(tempPath, path)`；写入或 rename 失败时 `unlinkSync(tempPath)`（忽略 unlink 错误）并重新抛出原错误。`src/store.ts` 的 `writeStore` 改为调用该 helper；`src/config.ts` 的配置写回同样使用它。

### `src/types.ts`

```ts
export type PinValue = "default" | "auto" | "deferred";
export const PIN_VALUES: readonly PinValue[] = ["auto", "default", "deferred"];
export function isPinValue(value: unknown): value is PinValue;
export type Tier = "default" | "deferred";
export interface PinEntry {
  tier: PinValue;
  updatedAtMs: number;
}
export interface Config {
  version: 1;
  enabled: boolean;
  renderMode: "separate" | "takeover";
  defaultSkillCount: number;
  protectionDays: number;
  halfLifeDays: number;
  triggerThreshold: number;
  maxSearchResults: number;
  maxSearchResultsHardLimit: number;
  queryMaxChars: number;
  newSkillDefaultPin: PinValue | null;
}
```

### `src/config.ts`

*   `DEFAULT_CONFIG.newSkillDefaultPin = null`；`DEFAULT_CONFIG` 其余字段不变。
*   `resolveConfig(raw)`：现有字段解析逻辑不变；新增解析 `newSkillDefaultPin`，仅接受 `isPinValue(value)`，否则（缺失/非法/版本不符/文件无效）为 `null`。
*   新增 `writeNewSkillDefaultPin(path: string, value: PinValue): void`，契约见 D3（缺失文件创建 `{version:1,newSkillDefaultPin:value}`、已有对象保留字段、损坏/版本不符拒绝、2 空格缩进 + 尾随换行、原子写、精确错误文本）。写回不修改内存 config。
*   不重新读取 `config.json` 到当前实例；不新增配置锁。

### `src/store.ts`

*   `normalizePinEntry`：接受旧字符串 `"default"|"deferred"|"auto"`（`updatedAtMs: 0`）与 `{ tier: "default"|"auto"|"deferred", updatedAtMs: number }`；`tier: null`、未知值、非法 `updatedAtMs` 返回 `undefined`。
*   新增/修改签名：

    ```ts
    export function setPin(data: StoreData, name: string, pin: PinValue, nowMs: number): StoreData;
    export function setPins(
      data: StoreData,
      entries: ReadonlyArray<{ name: string; pin: PinValue }>,
      nowMs: number,
    ): StoreData;
    ```

    `setPins` 浅拷贝 `usage` 与 `pins`，按 entries 顺序写入 `{ tier: pin, updatedAtMs: nowMs }`（同批共享 `nowMs`）；不写 `null`；`setPin` 委托 `setPins(data, [{ name, pin }], nowMs)`；输入对象不被修改。
*   `mergeDeltas` / `applyDelta` 不变（按 `updatedAtMs` 后写覆盖）。
*   `writeStore` 使用 `writeFileAtomic`。
*   测试替换：删除墓碑测试，改为三值往返、旧字符串兼容、`null`/未知值丢弃、批量共享时间戳、输入不可变、后写时间戳覆盖。

### `src/catalog.ts`

*   导入并重新导出 `isPinValue`（来自 `./types.ts`）。
*   `classify()`：`pinnedDefault` 仍为 `pin.tier === "default"`；`automatic` 条件为缺失 pin、非法 `tier` 或 `pin.tier === "auto"`（`!isPinValue(pin?.tier) || pin.tier === "auto"`）；`pinnedDeferred` 不参与 default 候选；`slots = Math.max(0, config.defaultSkillCount - pinnedDefault.length)`；排序与发现顺序输出不变。
*   新增 helper：

    ```ts
    export function unpinnedSkills(
      visible: readonly SkillInfo[],
      store: StoreData,
    ): SkillInfo[];
    export function isCatalogReady(
      config: Config,
      visible: readonly SkillInfo[],
      store: StoreData,
    ): boolean;
    ```

    `visible` 约定为调用者已过滤 `disableModelInvocation` 且保持发现顺序的列表；`unpinnedSkills` 返回 `!isPinValue(store.pins[skill.name]?.tier)` 的技能对象，保持发现顺序（非法/缺失均视为无 pin）；`isCatalogReady` 返回 `config.enabled && config.newSkillDefaultPin !== null && unpinnedSkills(visible, store).length === 0`（空可见集时仅由前两项决定）。

### `src/guide.ts`（新文件）

```ts
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Config, PinValue, SkillInfo, StoreData } from "./types.ts";

export interface SetupPlan {
  stage: "S1" | "S2" | "S3" | "S4";
  visibleCount: number;
  pinnedVisibleCount: number;
  pinnedDefaultCount: number;
  unpinnedNames: string[];
  ignoredPinNames: string[];
  policy: PinValue | null;
}

export interface SetupState {
  defaultSkillCount: number;
  setPins: (entries: Array<{ name: string; pin: PinValue }>) => Promise<void>;
  setNewSkillDefaultPin: (value: PinValue) => Promise<void>;
  isReady: () => boolean;
  notify: (message: string, level?: "info" | "warning" | "error") => void;
  latchPassthrough: () => void;
  markSetupNotified: () => void;
}

export function planSetup(visible: SkillInfo[], store: StoreData, config: Config): SetupPlan;
export async function runSetupFlow(
  ctx: ExtensionCommandContext,
  state: SetupState,
  plan: SetupPlan,
): Promise<boolean>;
export function renderSetupGuidance(plan: SetupPlan, store: StoreData): string;
```

*   `planSetup`：按 D5 的 4 条分支顺序判定；`visible` 已过滤隐藏技能并保持发现顺序；`ignoredPinNames = Object.keys(store.pins).filter(name => !visibleNames.has(name)).sort()`；`pinnedVisibleCount` 只统计可见技能中的合法 pin；`unpinnedNames` 保持发现顺序；策略来自 `config.newSkillDefaultPin`。
*   `runSetupFlow`：按 D5 的 S1/S2/S3 对话框与写入顺序执行；每个拒绝/取消/失败分支严格按 D5 与 `UI Copy and Message Catalog` 输出并调用 `state.latchPassthrough()`；成功时执行溢出判断、成功通知、`markSetupNotified()`、`latchPassthrough()` 并返回 `true`。
*   `renderSetupGuidance`：根据 `plan.policy` 与 `plan.unpinnedNames.length` 生成 D5 的 `setupNotReadyReason`（见 `UI Copy and Message Catalog`）；供 `command.ts` 在非 UI 未就绪路径使用。

### `src/skills-ui.ts`（新文件）

```ts
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Classification } from "./catalog.ts";
import type { PinValue, SkillInfo, StoreData, Tier } from "./types.ts";

export type FilterValue = "all" | PinValue;
export interface SkillRow {
  name: string;
  description: string;
  filePath: string;
  pin: PinValue;
  tier: Tier;
  score: number;
}
export interface SkillsUiState {
  rows: () => SkillRow[];
  setPin: (name: string, pin: PinValue) => Promise<void>;
  notify: (message: string, level?: "info" | "warning" | "error") => void;
}
export type TuiListResult =
  | { type: "select"; name: string; filter: FilterValue; query: string }
  | { type: "exit"; filter: FilterValue; query: string };
export interface SkillsListOptions {
  rows: readonly SkillRow[];
  filter: FilterValue;
  query: string;
  keybindings: KeybindingsManager; // 由 ctx.ui.custom 工厂提供
  done: (result: TuiListResult) => void;
}
export class SkillsListComponent implements Component {
  constructor(options: {
    rows: readonly SkillRow[];
    filter: FilterValue;
    query: string;
    keybindings: KeybindingsManager;
    tui: TUI;
    theme: Theme;
    done: (result: TuiListResult) => void;
  });
  render(width: number): readonly string[];
  handleInput(data: string): void;
  invalidate(): void;
}
export function filterSkills(rows: readonly SkillRow[], filter: FilterValue): SkillRow[];
export function searchSkills(rows: readonly SkillRow[], query: string): SkillRow[];
export async function runTuiSkillsList(
  ctx: ExtensionCommandContext,
  state: SkillsUiState,
): Promise<void>;
export async function runRpcSkillsMenu(
  ctx: ExtensionCommandContext,
  state: SkillsUiState,
): Promise<void>;
```

（`Component`、`TUI`、`Theme`、`KeybindingsManager`、`fuzzyFilter`、`truncateToWidth`、`decodePrintableKey` 从 `@earendil-works/pi-tui` 导入；类型名按 pi-tui 1.9.1 导出。）

*   `filterSkills`：`all` 返回输入顺序；否则 `row.pin === filter`。
*   `searchSkills`：`const q = query.trim(); if (q === "") return [...rows]; return fuzzyFilter([...rows], q, (row) => \`${row.name} ${row.description}\`);`（`fuzzyFilter` 稳定排序；同分保持输入顺序）。
*   行文本：`${row.name} — ${row.tier} · score ${row.score.toFixed(2)} · pin ${row.pin}`。
*   `SkillsListComponent`：
    *   构造时保存 `allRows`、`filter`、`query`、`selectedIndex = 0`、`keybindings`、`tui`、`done`；内部派生 `displayed`。
    *   `invalidate()` 清空渲染缓存；每次状态变更后调用 `this.invalidate(); this.tui.requestRender();`。
    *   `handleInput(data)` 严格按 D7 的顺序处理：6 个 filter 键位（直接设置或循环；`selectedIndex = 0`）→ `tui.select.cancel`（query 非空清空 query、选中归 0；否则 `done({type:"exit", filter, query})`）→ `tui.select.up`/`down`（0 行忽略，环绕）→ `tui.select.confirm`（0 行忽略，否则 `done({type:"select", name, filter, query})`）→ `tui.editor.deleteCharBackward`（删末尾字符、选中归 0）→ `decodePrintableKey(data)`（非 `undefined` 则追加、选中归 0）→ 长度 > 0 且不含控制字符的普通文本同样追加（选中归 0，与 pi `tree-selector` 一致）→ 其他忽略。filter/query 变化时把 `selectedIndex` 重置为 0 并重算 `displayed`；`refresh()` 仍会把它夹紧到 `0..displayed.length-1`。
    *   `render(width)`：第 1 行标题 `${...}`（D7）；第 2 行 hint 按 `getKeys(id).join("/") + " " + label` 生成，段间 ` · `，顺序 `all`、`default`、`auto`、`deferred`、`next`、`prev`、`clear/exit`、`select`；0 行输出 `No skills match the current filter/search.`；否则 12 行窗口（以选中项居中，起点 `clamp(selectedIndex - Math.floor(12/2), 0, max(0, displayed.length - 12))`），行前缀 `> `/`  `，内容 `truncateToWidth(rowText, width - 2)`；所有行再 `truncateToWidth(line, width)`。
*   `runTuiSkillsList`：外层 `filter`/`query` 循环；每轮 `rows = state.rows()`，`displayed = searchSkills(filterSkills(rows, filter), query)`；通过 `ctx.ui.custom<TuiListResult>((tui, theme, keybindings, done) => new SkillsListComponent({...}))` 取得结果；`exit` 或 `undefined` 返回；`select` 后用最新 `state.rows()` 查找技能，执行 `ctx.ui.select(skill.name, ["Pin to default","Pin to auto","Pin to deferred","Show description","Back"])`；按 D7 处理动作、成功/失败通知并保留 `filter`/`query` 继续循环。
*   `runRpcSkillsMenu`：按 D7 的固定项顺序、label 下标映射、`select`/`input` 取消与空串语义、`Clear search`、操作菜单与通知实现循环；顶层 `select` 返回 `undefined` 退出。

### `src/command.ts`

```ts
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Classification } from "./catalog.ts";
import type { Config, PinValue, SkillInfo, StoreData } from "./types.ts";
import type { SkillRow } from "./skills-ui.ts";

export interface SkillsCommandState {
  visible: SkillInfo[];
  getStore: () => StoreData;
  getConfig: () => Config; // effective config
  enabled: boolean;
  isPassthrough: () => boolean;
  isReady: () => boolean;
  getClassification: () => Classification; // 仅允许 isReady() && !isPassthrough() 时调用
  getRows: () => SkillRow[]; // 仅允许 isReady() && !isPassthrough() 时调用
  setPins: (entries: ReadonlyArray<{ name: string; pin: PinValue }>) => Promise<void>;
  setNewSkillDefaultPin: (value: PinValue) => Promise<void>;
  latchPassthrough: () => void;
  markIncompleteNotified: () => void;
}
```

*   `SUBCOMMANDS = ["list", "pin", "auto", "defer", "show", "setting"]`；移除 `unpin`；`completeSkillsCommand` 同步使用该数组。
*   `emit(ctx, message, level = "info")`：`ctx.hasUI` 用 `ctx.ui.notify(message, level)`，否则 `process.stderr.write(\`${message}\n\`)`；绝不写 stdout。
*   `describeSkill(skill, classification, store)` 输出 `${name} — ${tier} · score ${score.toFixed(2)} · pin ${pin}`（仅就绪且非 passthrough 路径调用，pin 必为合法 `PinValue`）；未就绪/待 reload 的文本 `list` 使用独立行格式 `${name} — pin ${pin ?? "unset"}`（见 D6）。
*   `handleSkillsCommand(args, ctx, state)` 按 D6 路由矩阵与参数校验实现：
    *   先处理禁用（所有子命令/无参数统一返回 disabled warning）。
    *   按无参数 / `pin|auto|defer` / `show` / `setting` / `list` / 未知子命令分派。
    *   未就绪与 passthrough 下的 `list` 不调用 `getClassification()`；仅就绪且非 passthrough 的 `list`/无参数列表路径使用 `state.getClassification()`/`state.getRows()`。
    *   `setting` 成功更新 effective policy 后使用 B4 reload 文案；`pin|auto|defer` 成功后在 `state.isPassthrough() && state.isReady()` 时追加 reload。
    *   引导路由：无参数未就绪时调用 `runSetupFlow(ctx, state, planSetup(state.visible, state.getStore(), state.getConfig()))`；非 UI 调用 `renderSetupGuidance` 并通过 `emit` 输出。
    *   列表路由：就绪且非 passthrough 时按 `ctx.mode` 选择 `runTuiSkillsList`（`tui`）、`runRpcSkillsMenu`（`rpc`）或非 UI 计数文本。
*   `describeCatalog`：`${default} default / ${deferred} deferred\n${visible.map(describeSkill).join("\n")}`。

### `src/index.ts`

*   扩展工厂读取 `config` 后保持只读；新增 `let effectivePolicy: PinValue | null = config.newSkillDefaultPin;`、`let sessionPassthrough = false;`、`let incompleteNotified = false;`。
*   `latchPassthrough()`：若已为真直接返回；否则置真并清空 `classification`、`skills`、`searchIndex`（见 D4）。
*   `notifyUnready(ctx)`：按 `UI Copy and Message Catalog` 输出；`session_start` 时 `incompleteNotified = false`（不清除 `sessionPassthrough` 与 `effectivePolicy`）。
*   `setPins(entries)`：按 M5/B5 契约更新 store/delta/`epochDirty`/清理缓存并单次 `flushStore()`；失败时回滚 `store` 并抛出。`setPin(name, pin)` 委托 `setPins([{ name, pin }])`。
*   `setNewSkillDefaultPin(value)`：调用 `writeNewSkillDefaultPin(configPath, value)`；成功后 `effectivePolicy = value`；失败原样抛出，不更新 `effectivePolicy`。
*   `classificationFor(list)`：仅 `config.enabled && !sessionPassthrough` 时调用 `markSeenSkills(list)`；按现有逻辑计算 classification/fingerprint 并清空 `searchIndex`。
*   `getRows(allSkills)`：仅就绪且非 passthrough 命令路径使用；内部以 `allSkills` 计算 `visible`（过滤 `disableModelInvocation`）与 `classificationFor(allSkills)`，用最新 `store.pins` 组装 `SkillRow[]`。
*   `before_agent_start(event, ctx)` 按 D4 伪代码实现；normal 路径仍使用 `allSkills` 当前列表、fingerprint/epoch 规则与 `applyCatalog` 不变。
*   `tool_result`：`if (!config.enabled || sessionPassthrough) return; if (event.isError) return; ...`。
*   `session_start`：flush、重新读取 store、重置 `incompleteNotified`/缓存/`skills`/`fingerprint`/`epochDirty`/`searchIndex`；不重置 `sessionPassthrough`/`effectivePolicy`。
*   `skills_search`：工厂注册条件 `config.enabled && config.newSkillDefaultPin !== null`；`ensureSearchIndex()` 在 `sessionPassthrough` 时返回空索引；`execute` 在 `sessionPassthrough` 时直接返回空命中文本与 `details.hits = []`（query 按 `queryMaxChars` 截断）。
*   命令 handler 组装 `SkillsCommandState`：
    *   `allSkills = toSkillInfos(ctx.getSystemPromptOptions().skills ?? [])`
    *   `visible = allSkills.filter(s => !s.disableModelInvocation)`
    *   `effectiveConfig = { ...config, newSkillDefaultPin: effectivePolicy }`
    *   `getConfig: () => ({ ...config, newSkillDefaultPin: effectivePolicy })`
    *   `getStore: () => store`
    *   `isPassthrough: () => sessionPassthrough`
    *   `isReady: () => isCatalogReady({ ...config, newSkillDefaultPin: effectivePolicy }, visible, store)`
    *   前置：若 `config.enabled`，用 `planSetup(visible, store, effectiveConfig)` 计算；`stage !== "S4"` 时调用 `latchPassthrough()`。
    *   `getClassification: () => classificationFor(allSkills)`（保持全量技能列表参与 fingerprint，含 `disableModelInvocation`）
    *   `getRows: () => getRows(allSkills)`
    *   `setPins`、`setNewSkillDefaultPin`、`latchPassthrough`、`markIncompleteNotified: () => { incompleteNotified = true; }`
*   `pi.registerCommand` description 改为 `"Inspect the skill catalog, pin skills to default, auto, or deferred, and set the default pin for new skills"`；`getArgumentCompletions` 使用更新后的 `SUBCOMMANDS`。

### 打包与依赖

*   `package.json`：
    *   `peerDependencies` 增加 `"@earendil-works/pi-tui": "*"`；`devDependencies` 增加 `"@earendil-works/pi-tui": "1.9.1"`。
    *   既有 peer 保持不动：`@earendil-works/pi-agent-core`、`@earendil-works/pi-ai`、`@earendil-works/pi-coding-agent` 为 `>=1.9.0 <2.0.0`；`typebox` 为 `>=1.3.0 <2.0.0`（既有偏差，记录于 Verified pi Host Facts，本轮不修改）。
    *   不把任何 pi 宿主包放入 `dependencies`；所有新增/修改源码 import 保持 `.ts` 扩展名写法。
*   `test/packaging.test.ts`：
    *   sorted tarball allowlist 精确增加 `"package/src/atomic.ts"`、`"package/src/guide.ts"`、`"package/src/skills-ui.ts"`。
    *   增加 `expect(pkg.peerDependencies?.["@earendil-works/pi-tui"]).toBe("*")`；保留 `dependencies` 为空断言。
*   更新 `bun.lock`（执行 `bun install`）。
*   文档同步：`README.md`、`CLAUDE.md`、`CHANGELOG.md`、`test/README.md`（含 TUI 手工验收清单）、`test/behavior/README.md`、`pi-skills-defer-设计.md`（新命令集合、无 `unpin`、未就绪与 `skills_search` 边界、新测试清单）。

## Alternatives Considered

1.  **`auto` 不写 pin，仅靠无 pin / usage 记录判断**：被否。这样无法区分用户选择的 `auto` 与从未处理过的技能，并把分类状态与评分状态耦合。改为 `pin: auto` 持久化，自动分类结果只留在内存的 `classify()` 结果里；插件内部 `Tier` 与用户视角 `PinValue` 解耦。
2.  **保留 `unpin` 与 `tier: null` 墓碑**：被否。用户视角设置永远是三选一，没有清空状态；插件未正式发布，也没有旧数据兼容需求。`/skills auto` 取代 `unpin`，读取到非法/空 pin 统一视为未处理。
3.  **配置齐全后在 `session_start` / `before_agent_start` 自动把默认策略写进未 pin 技能**：被否。这会在用户未确认时产生写入并改变 skills 处理，违反“未配置或存在未 pin 技能时完全 passthrough、pi 原生接手”的统一规则；改为由 `/skills` 引导或显式子命令应用策略，再通过 `/reload` 生效。
4.  **混合状态覆盖已有显式 pin**：被否。混合状态下已有 pin 可能来自默认策略、引导或单技能设置；流程只补齐未 pin 的技能，不根据 pin 存在推断用户意图。
5.  **Filter 按最终档位而不是 pin 值**：被否。按最终档位过滤无法表达用户的 `auto` 设置；列表只在就绪时显示（全部可见技能都有 pin），按 pin 值过滤无需处理缺失值。
6.  **搜索保持发现顺序、不做评分排序**：被否。pi 的 `fuzzyFilter` 本身就是按匹配得分排序；既然 pi 没有现成的技能管理列表搜索，用户选择用匹配度排序搜索。仅在搜索词为空时保持发现顺序。
7.  **TUI 也用 `ctx.ui.select` 逐级菜单**：被否。`select` 无法在一次交互中提供 filter 快捷键、实时搜索和 hint；TUI 使用 `ctx.ui.custom()`。RPC 下 `custom()` 返回 `undefined`，因此 RPC 用 `select` / `input` 实现等价操作。
8.  **通过 `pi.registerShortcut` 或 `keybindings.json` 新 ID 定义 filter 键**：被否（两个独立原因）。`pi.registerShortcut` 接收原始 `KeyId`（`types.d.ts:1298`），不是可命名键位 ID；`keybindings.json` 中未在 definitions 里定义的 ID 会被忽略。复用 `app.tree.filter.*` 可以继承用户重映射并沿用 `/tree` 的交互模型。
9.  **配置写回使用 `resolveConfig()` 的输出重写整个文件**：被否。`resolveConfig()` 会丢弃未知键，并把无效字段回退为默认值；改为读取原始 JSON 对象、只更新目标字段并保留其他字段。
10. **未就绪仍显示技能列表并加行内警告**：被否。列表只在就绪时显示且全部可见技能都有 pin；未就绪直接进入引导/设置，避免维护两条入口路径。

## Detailed Implementation Plan

每个阶段结束时代码库必须通过类型检查与测试：`bun run typecheck` 退出码 0，且该阶段列出的测试/验证命令全部通过；不得把调用点或夹具迁移留到后续阶段。

### Phase 1 — 数据类型、配置写回、持久化基础与基础分类

*   **Create:** `src/atomic.ts`。
*   **Modify:** `src/types.ts`、`src/config.ts`、`src/store.ts`、`src/catalog.ts`、`src/index.ts`（pin 写入调用与 import 迁移）、`src/command.ts`（`SUBCOMMANDS` 移除 `unpin`、加入 `auto`；命令状态改用 `PinValue` 与 `setPins(entries)` 契约，`setting` 路由在 Phase 3 加入）、`test/config.test.ts`、`test/store.test.ts`、`test/catalog.test.ts`、`test/command.test.ts`、`test/behavior/run-behavior.mjs`（`pin/unpin` 场景改为 `pin/auto` 并更新 store 断言）、`test/packaging.test.ts`（allowlist 增加 `package/src/atomic.ts`）。
*   **Verify:** `bun run typecheck && bun run test`；行为测试命令同 Phase 2（本阶段修改了 `test/behavior/run-behavior.mjs`）。
*   阶段结束条件：`PinEntry.tier` 无 `null`，原墓碑用例已改为非法 pin 值丢弃测试（不再保留墓碑测试）、配置写回缺失文件/父目录/损坏/异版本行为与文案通过断言；`writeStore` 与配置写回共用 `writeFileAtomic`。

### Phase 2 — 就绪判定、passthrough 与事件接线

*   **Modify:** `src/index.ts`（`effectivePolicy`、`sessionPassthrough`、`incompleteNotified`、`latchPassthrough`、`setPins`/`setNewSkillDefaultPin`、`notifyUnready`、`classificationFor` 保护、`before_agent_start`/`tool_result`/`session_start`、`skills_search` 注册与空命中守卫）、`test/e2e.test.ts`（所有既有 harness fixture 改为 ready 基线：config 含 `newSkillDefaultPin: "auto"`，可见技能在 store 中有合法 pin；新增 passthrough/缓存/跨会话提示等用例，命令先于事件锁存在 Phase 3 接入命令 handler 后补充）、`test/behavior/run-behavior.mjs`（`SEPARATE_CONFIG`/`preseedStore()` 等全部插件场景改为 ready 基线）。
*   **Verify:** `bun run typecheck && bun run test test/e2e.test.ts && bun run test`；行为测试按 README 执行：`podman build -t pi-skills-defer-behavior:local -f test/behavior/Containerfile .` 与 `mkdir -p test/behavior/artifacts && podman run --rm -e CAPTURE_DIR=/artifacts/captures -e REPORT_PATH=/artifacts/report.json -v "$PWD/test/behavior/artifacts:/artifacts:Z" pi-skills-defer-behavior:local`。
*   阶段结束条件：未就绪时事件路径不修改 prompt/skills、不写 delta；缺默认策略时工厂期不注册 `skills_search`，已注册实例因存在未 pin 技能进入 passthrough 时工具保持暴露但命中为空；每会话提示一次且跨 `session_start` 重置提示标记但不解除实例 passthrough；`enabled:false` 静默。

### Phase 3 — 引导流程、命令完整路由与配置设置

*   **Create:** `src/guide.ts`、`test/guide.test.ts`。
*   **Modify:** `src/command.ts`（`SUBCOMMANDS` 增加 `setting`；`SkillsCommandState` 扩展 getter/callback；D6 路由矩阵、参数校验、输出文案、`setting`/`list`/`show`/无参数路由；TUI/RPC 就绪列表在 Phase 4 替换，本阶段可保留现有列表动作但必须使用新 pin 值）、`src/index.ts`（命令 handler state 组装、`planSetup` 前置与 `latchPassthrough`、`markIncompleteNotified`、reload 提示、全量 `allSkills` fingerprint）、`test/command.test.ts`（旧状态迁移、路由矩阵与文案）、`test/e2e.test.ts`（`/skills` 先于首个事件锁存 passthrough、命令写入后当前实例保持 passthrough、`/reload` 新实例激活）、`test/behavior/run-behavior.mjs`（强制 print 与 JSON 的未就绪/已就绪、`setting`、`pin/auto/defer`、`list`、`show`、guidance 与 reload 提示场景（reload 提示由 print 与 RPC 覆盖）；print 断言 stdout 为空，JSON 断言 stdout 为合法 JSONL 且不含插件文本，stderr 精确文案）、`test/packaging.test.ts`（allowlist 增加 `package/src/guide.ts`）。
*   **Verify:** `bun run typecheck && bun run test test/guide.test.ts test/command.test.ts test/packaging.test.ts && bun run test`；行为测试命令同 Phase 2。
*   阶段结束条件：S1/S2/S3/S4 分支、取消、部分失败、溢出谓词、disabled 路由、参数校验与全部文案逐字通过；引导保存后当前实例保持 passthrough。

### Phase 4 — TUI 自定义列表、RPC 菜单与 pi-tui 依赖

*   **Create:** `src/skills-ui.ts`、`test/skills-ui.test.ts`。
*   **Modify:** `src/command.ts`（就绪且非 passthrough 列表路由到 `runTuiSkillsList`/`runRpcSkillsMenu`）、`src/index.ts`（`getRows` 实现与 state 组装）、`package.json`（`@earendil-works/pi-tui` peer `"*"` 与 dev `1.9.1`）、`bun.lock`、`test/packaging.test.ts`（allowlist 增加 `package/src/skills-ui.ts`，增加 pi-tui peer 断言）、`test/behavior/run-behavior.mjs`（RPC 菜单自动化场景）、`test/README.md`（若 TUI 自动化不在范围内，写入逐键手工验收清单）。
*   **Verify:** `bun run typecheck && bun run test test/skills-ui.test.ts test/packaging.test.ts && bun run test`；行为测试命令同 Phase 2；`bun pm pack` 冒烟。
*   阶段结束条件：`filterSkills`/`searchSkills` 纯函数用例、组件 `handleInput`/`render` 生命周期（含 `invalidate`/`requestRender`）、RPC 菜单映射与取消语义通过；pi-tui 依赖声明与打包 allowlist 精确。

### Phase 5 — 文档同步与最终验证

*   **Modify:** `README.md`、`CLAUDE.md`、`CHANGELOG.md`、`test/README.md`、`test/behavior/README.md`、`pi-skills-defer-设计.md`（同步新命令集合、`newSkillDefaultPin`、无 `unpin`、未就绪与 `skills_search` 边界、测试清单、packaging 说明）；复核 `package.json`、`bun.lock`。
*   **Verify:** `bun install && bun run typecheck && bun run test`；`bun pm pack`；行为测试构建与运行命令同 Phase 2。

### Test Matrix

*   **`test/config.test.ts`：** `resolveConfig` 的缺失/非法/版本不符与未知键忽略；`writeNewSkillDefaultPin` 的缺失文件创建精确 JSON、缺失父目录递归创建、已有字段与未知字段保留、`version` 缺省保留、损坏 JSON 拒绝且不覆盖、非对象拒绝、版本不符拒绝、固定错误文案与前缀断言、写失败清理临时文件；`writeFileAtomic` 直接单测，`writeStore` 经 `store.test.ts` 覆盖共用行为。
*   **`test/store.test.ts`：** `normalizePinEntry` 经 `readStore` 间接覆盖（私有函数），接受三值对象与旧字符串；`tier:null`/未知值/非法时间戳丢弃；`setPin`/`setPins` 共享时间戳、不可变更新、后写覆盖；原墓碑用例已改为非法 pin 值丢弃测试，不再保留墓碑测试。
*   **`test/catalog.test.ts`：** `pin:auto` 与非法 pin 参与自动档；显式 default 保留并占名额；`pinnedDefault >= defaultSkillCount`（含等号）时 `slots=0`；`defaultSkillCount=0`；`deferred` 固定；`unpinnedSkills`/`isCatalogReady` 的空集合、非法 pin、发现顺序与 enabled/策略条件；隐藏技能过滤在 `classify` 与指纹用例中覆盖；不再保留墓碑测试。
*   **`test/guide.test.ts`：** `planSetup` S1/S2/S3/S4 全分支（含空可见集、orphan/hidden pin、非法 pin 丢弃）、`renderSetupGuidance` 三种原因文案；每个对话框取消不写入、S1/S2 配置写失败（无 pin 写入/无 reload 提示/恢复指引）、配置成功但 pin flush 失败、溢出警告（S1/S2/S3 的等号与 `defaultSkillCount=0`，以及 S1 零可见与非 default 不警告）、已有 pin 保留、成功与 reload 文案；`setPins` 写盘失败后的内存回滚由 `test/e2e.test.ts` 覆盖。
*   **`test/command.test.ts`：** D6 路由矩阵逐项断言（disabled 所有子命令拒绝；未就绪/就绪且 passthrough/就绪活跃下的无参数、`list`、`show`、`setting`、未知子命令；`pin/auto/defer` 的写入、错误与 reload 追加）；参数校验错误；completion 列表与过滤；非 UI 只走 stderr、UI 走 notify；`setting` 无参数 UI/非 UI 文案；不再有 `unpin` 用例。命令注册与 description 断言在 `test/e2e.test.ts`。
*   **`test/skills-ui.test.ts`：** `filterSkills` 四类过滤与发现顺序；`searchSkills` 匹配 name/description、大小写无关、空白 query、同分顺序、filter+search AND；`SkillsListComponent` 假 `tui`/`theme`/`keybindings` 覆盖输入分派顺序（filter 优先于 cancel、delete 优先于普通文本）、filter 循环、Esc 清空再退出、Enter 0 行/有行、deleteCharBackward、`decodePrintableKey` 与普通文本回退、`invalidate`+`requestRender`、标题/hint/12 行窗口/空列表/`truncateToWidth`；`runTuiSkillsList` 操作后重开列表并保留 filter/query、Show description 返回、写失败通知、undefined/exit 退出；RPC 脚本化 `select`/`input` 覆盖 Filter、Search 取消/空串清空、`Clear search`、label 下标映射、操作菜单、Show description、失败提示、顶层取消与空结果固定项。
*   **`test/e2e.test.ts`：** 全部既有场景迁移为 ready 基线；passthrough 时 `before_agent_start` 不改 skills/sections、不产生 delta、不调用 markSeen；每会话一次提示及跨 `session_start` 重置；`/skills` 在首个事件前运行锁存 passthrough；命令写入后当前实例仍 passthrough、新实例才激活；`enabled:false` 静默；`skills_search` 注册条件、passthrough 空结果与缓存清理；存在 `disableModelInvocation` 技能时 `/skills` 与 `before_agent_start` fingerprint 一致不回归；`setPins` 刷盘失败回滚内存 store。
*   **`test/behavior/run-behavior.mjs`：** 强制覆盖 print 与 JSON 两种非 UI 模式：`/skills setting`、`/skills pin/auto/defer`、`/skills list`、`/skills show`、无参数未就绪指引/就绪计数、禁用提示；print 模式断言 stdout 为空，JSON 模式断言 stdout 为合法 JSONL 且不含插件文本；仅每会话未就绪警告在 stderr 带 `[pi-skills-defer]` 前缀，指引文本不带前缀；reload 提示覆盖 print 与 RPC（无 JSON 专用 reload 场景）；迁移 `SEPARATE_CONFIG` 与 `preseedStore()` 为 ready 基线；更新 `pin/unpin` 场景为 `auto`；新增 RPC 自动化菜单场景（filter/search/clear/操作/失败）。TUI 若不自动化，在 `test/README.md` 提供逐键手工验收清单（启动条件、按键序列、预期 hint/行文本/选中项/退出点、`/reload` 提示）。

## Resolved Defaults

原 Open Questions 已全部关闭并落实为可执行决定：

1.  **UI 文案**：采用 `UI Copy and Message Catalog` 的逐字文本；所有新增通知、对话框标题/选项、成功/失败消息、非 UI 指引与配置写回错误均不得临场改写。
2.  **Filter 键位**：保持 `all→app.tree.filter.all`、`default→app.tree.filter.default`、`auto→app.tree.filter.noTools`、`deferred→app.tree.filter.userOnly`、`cycleForward`/`cycleBackward` 循环；不使用 `labeledOnly`，不提供降级方案。
3.  **非交互初始化**：不新增批量应用默认策略的子命令；使用 `/skills setting <value>` 与逐个 `/skills pin|auto|defer <name>`。
4.  **`skills_search` 边界**：缺默认策略时工厂期不注册该工具；已注册的实例若进入 passthrough（例如中途出现未 pin 的新技能），工具保持暴露但返回空命中（缓存清空且 execute 守卫）。本轮不实现延迟可撤销工具，README/设计文档记录该可观察行为。
