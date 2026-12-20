# pi-skills-defer：自动技能可用性更新设计

*   **Author:** Brra1n0
*   **Status:** Implemented (2026-12-20)
*   **Date:** 2026-12-20
*   **前驱设计:** [pi-skills-defer-设计.md](pi-skills-defer-设计.md)

**前驱设计引用说明**：本文中的 `C3`、`decision #44`、`§0`、`§2`、`§4.1`、`§4.2`、`§4.3`、`§4.4`、`§4.7`、`§5`、`§6`、`§8`、`§8.1`、`§9`、`§10`、`§11` 以及「契约 #12」均指前驱设计 `pi-skills-defer-设计.md` 的对应决策、概念或小节。

--------------------------------------------------------------------------------

## Overview

本设计修订现有 pi-skills-defer 设计，回退其中「取消自动 availability-update 通知」的决定（C3），恢复 `<system-availability-update>` 自动推送机制，与现有的 `skills_search` 工具并存。

被延迟（deferred）的技能在系统提示词中只出现名称与位置，不出现描述。若模型没有意识到某类任务存在对应技能，不会主动调用 `skills_search`。本设计在每次用户消息进入模型前评估一次相关技能，把命中技能写入一条 `<system-availability-update>` 消息：至多 `updateFullSkillCount` 条带完整描述，其余命中为 name-only 条目。自动推送对完整描述和 name-only 名称都去重；`skills_search` 工具保留为主动检索通道。模型主动调用 `skills_search` 返回的完整描述计入后续自动推送的去重，但工具本身不抑制显式的重复检索。

关键设计取舍是：推送内容留在对话历史中、不实现撤回；增长由触发阈值、完整描述名额与 name-only 按名称去重共同约束。超过完整名额的命中沿用 `<available_skills>` 的 `<skill>` 条目结构，只给名称与位置。

推送消息以 `custom` 角色写入会话并持久化元数据（`details.full` 与 `details.nameOnly`），使去重集合每轮从 pi 的 `buildSessionProjection()` 重建，覆盖上下文压缩、上下文编辑（`context_edit`）、`/reload`、会话恢复与 fork。请求构造时 pi 在 provider 适配前通过 `convertToLlm()` 把 `custom` 消息转为 `user` 文本块；在 `ctx.model.compat.supportsMidConvoSystemMessages === true` 且 `ctx.model.api` 属于已验证白名单（初始 `openai-completions`、`openai-responses`）的模型上，`context_with_system` 钩子按原索引把本插件自有 `customType` 消息原地映射为 `role: "system"`，以提升指令层级并保持前缀稳定；其余模型保持 `custom → user`。历史更新消息的索引与字节在后续轮次保持不变，不触发 pi 将中段 system 消息折叠进首条系统提示词的路径。各 provider 适配器对相邻同角色 `user` 消息的处理需由行为测试与 provider 矩阵验证（Open Question 2）。

--------------------------------------------------------------------------------

## The Problem

现有设计把 deferred 技能的发现完全交给 `skills_search` 工具，模型必须主动发起工具调用才能看到描述。这一决定（C3）的原始理由是自动推送存在四个问题：上下文只增不减、通知无法真正撤回、多扩展同时返回 message 的合并语义未核验、检索误召回会持续污染上下文。其中第二点与第四点属于可以接受的权衡或被阈值与去重控制的问题，第三点已在 pi 1.9.1 源码核验（`before_agent_start` 收集所有 handler 返回的 message，按顺序全部追加），只有「上下文增长」需要明确约束。

拉取模式的实际问题是漏召回：deferred 技能只有在模型主动调用 `skills_search` 时才会获得描述；如果模型没有意识到某类任务存在对应技能，它不会发起检索，因而不会看到技能描述。模型即使看到 name-only 列表，也只能凭名称猜测是否需要读取文件，无法判断技能内容是否匹配当前任务。本设计的前提假设是：模型在系统提示词中只看到 deferred 技能的 name/location 时，通常不会主动调用 `skills_search`；该假设通过行为测试与可选 opt-in 真实模型冒烟验证（观察模型是否在收到推送后直接读取命中技能，以及每轮推送的字符规模）。

同时，若恢复推送而不做去重，已经出现在 `<available_skills>` 中的 default 技能、已经推送过的 deferred 技能或已经通过 `skills_search` 返回过的技能会在上下文中重复出现完整描述，重复占用上下文 token 并重复呈现相同完整描述。若不控制每次推送的名额，一次宽泛的用户消息可能把大量 deferred 技能的完整描述一次推入上下文。只有在会话压缩后，旧消息不再保留于模型上下文，或者 `context_edit` 删除了对应消息，才应允许重新发送完整描述或重新列出 name-only 技能。

因此问题可归结为三点：

1. 如何恢复自动推送，使模型在每条消息开始时就能看到与当前任务相关的技能描述，同时保留 `skills_search` 作为主动检索通道？
2. 如何定义并实现「每段未压缩上下文中每个技能的完整信息只出现一次」的去重规则，包括压缩、上下文编辑、`/reload`、会话恢复、工具检索结果以及 name-only 边界？
3. 如何控制推送的触发阈值、每次命中的名额与降级形态，并在不改写系统提示词首部的前提下稳定前缀缓存？

--------------------------------------------------------------------------------

## Goals

1. **恢复自动推送并与主动检索并存**：在 `before_agent_start` 的 `messageType === "user"` 时评估一次技能索引；用户消息以 `event.prompt` 为查询（显式 `/skill:` 加载块除外）。custom 消息（包括本插件自己的 `customType`）不触发推送。命中结果写入 `<system-availability-update>` 消息；`skills_search` 工具保持注册并继续工作。
2. **完整描述与 name-only 去重不变量**：在档位保持不变的一段未压缩上下文中，自动推送通道（`<system-availability-update>`）不会对同一技能重复发送完整描述；`<available_skills>` 中的 default 技能不属于 deferred 搜索索引，不会成为推送命中。deferred→default 的档位切换（`/skills` pin 或 `/reload`）会在新的系统提示词中再次呈现该技能描述，这是档位变更的预期结果，见 Risks & Mitigations。重建已发送集合的来源包括本插件曾发送的 `<system-availability-update>` 完整条目，以及 `skills_search` 工具结果中返回过完整描述的技能；显式重复调用 `skills_search` 不受此限制，其返回的命中计入后续自动推送去重。上下文压缩后，仍在保留区内的条目继续计数，已被压缩移除的条目不再计数；被 `context_edit` 删除的条目不计数。name-only 条目同样按技能名去重：已列过的 name-only 技能不再在后续轮次重复列出，除非该技能进入完整名额并升级为完整描述。
3. **去重集合每轮从会话投影重建**：从 `ctx.sessionManager.buildSessionProjection().entries` 扫描当前模型仍能看到的投影条目（跳过 `messages` 为空的条目），读取本扩展 `custom_message` 条目的 `details.full` / `details.nameOnly`，以及本插件 `skills_search` 的 `toolResult` 记录中的 `details.hits`。`context_edit` 的最新编辑语义与压缩语义由 pi 的投影处理，不手写目标 ID 排除逻辑。`/reload`、resume 与 fork 由当前上下文视图决定，不依赖内存状态或持久化去重集合。
4. **可控的触发与名额**：复用 `searchSkills()` 的现行资格与排序（L1 精确触发词与技能名无条件入选，L2 受 `triggerThreshold` 约束，分数降序、同分按名称升序）。每次推送只限制完整描述名额；达到阈值但排在完整名额之外的命中以模仿 `<available_skills>` 结构的 name-only `<skill>` 条目列出（含名称与位置，不含描述），不设条目总数上限。name-only 条目按技能名去重；已列过的技能在后续轮次若进入完整名额可升级为完整描述，升级后不再出现。
5. **缓存与前缀稳定**：推送消息以 `custom` 消息落盘并追加在用户消息之后，不改动系统提示词 section。仅在 `ctx.model.compat.supportsMidConvoSystemMessages === true` 且 `ctx.model.api` 属于已验证白名单（初始 `openai-completions`、`openai-responses`）时，通过 `context_with_system` 将本插件自有 `customType` 的消息按原索引原地映射为 `role: "system"`；其余模型保持 `custom` 经 `convertToLlm` 转 `user` 文本。历史更新消息的索引与字节在后续轮次保持不变，不触发 pi 将中段 system 消息折叠进首条系统提示词的路径。
6. **保留现有设计不变量（含明确的 passthrough 例外）**：档位仍在 epoch 边界重算，section 归属规则、并发持久化与锁归属、usage 统计路径规范化、fail-soft、就绪与 passthrough、输出通道（诊断走 stderr）、`/skills` 命令与交互行为均不因本变更退化。**明确例外**：`sessionPassthrough` 下 `before_agent_start` 跳过新推送与 section/skills 修改，但 `context_with_system` 仍对历史自有 `custom_message` 执行请求期 system 角色映射，以避免历史 `system` 消息突然降回 `user` 导致前缀缓存断裂；该例外同步写入前驱设计 §4.1 与契约 #12。
7. **推送失败隔离**：推送评估自身的异常不得影响已完成的档位过滤与 section 写入，也不得中断会话；失败时本轮不推送，并每会话最多一次向 stderr 输出诊断。实现保留现有 `warnOnce(message)` 不变，新增 `warnOnceByKey(key, message)`（复用同一 `warned` 集合，固定键 `"availability-update-failed"`，由 helper 统一加 `[pi-skills-defer] ` 前缀）；`session_start` 只删除该键。
8. **可发现性验证与回退**：行为测试覆盖推送触发、去重与边界；opt-in 真实模型冒烟记录模型在收到推送后是否无需额外 `skills_search` 即读取至少一个命中技能，以及每轮推送的字符规模；若未观察到改善或推送开销不可接受，可在实现记录中报告并关闭插件（`enabled: false`），后续再决定是否提供独立开关。

--------------------------------------------------------------------------------

## Non-Goals

- 不修改 pi 本体，不依赖 pi 提供 `<system-availability-update>` 原生机制（已在 pi 1.9.0 / 1.9.1 / 1.10.0 核验不存在同名标签或机制）。
- 不通过修改 `systemPromptOptions.sections` 生成中段 system 更新来投递推送内容；该路径在默认不支持中段 system 消息的模型上会被折叠进首条系统提示词并产生包装文案，本设计不采用。
- 不实现已推送描述的撤回、过期（TTL）或「新通知取代旧通知」语义；推送内容随对话历史累积。
- 不实现负反馈降权（「推送后未被读取」不据此降低技能分数）。
- 不设 name-only 条目总数上限，也不实现基于 `ctx.model.contextWindow` 的 token 预算截断；name-only 去重语义见 Goals #2 / #4。
- 不改变 `searchSkills()` 的打分公式、L1 豁免规则或 `triggerThreshold` 默认值，也不为推送新增独立阈值配置。
- 不把去重集合持久化到 `data.json`，不按 session id 维护跨进程状态。
- 不把 `context_with_system` 的请求期 system 角色映射扩展到未通过出站 payload 与跨轮缓存实验的 API（`anthropic-messages` 的本地 stub 实验已完成但本次仍不加入生产白名单；见 Open Question 1 与前驱设计 §10 第十轮）。
- 不抑制模型主动重复调用 `skills_search` 时返回的完整描述，也不改变 `skills_search` 的工具返回契约；工具结果中的名称仍计入后续自动推送去重。
- 不改变 default/deferred 档位分类规则、pin 语义、`/skills` 命令与 TUI/RPC 交互行为。
- 不构建通用的多扩展消息合并机制；推送消息只使用本扩展自己的 `customType`。
- 不响应 `messageType === "custom"` 的消息触发推送；custom 消息（包括扩展生成的 `sendMessage` 消息）只在请求期按模型能力映射历史自有更新消息，不触发新的推送评估。
- 不为 availability-update 提供独立开关：`updateFullSkillCount: 0` 仍会发送 name-only 推送，只有 `enabled: false` 会完全关闭插件；若需要独立开关，后续另行设计。

--------------------------------------------------------------------------------

## Open Questions

*   **Question 1**: `anthropic-messages` 是否加入 `AVAILABILITY_SYSTEM_UPGRADE_APIS` 白名单，取决于 `test/behavior/run-anthropic-payload.mjs` 对本地 Anthropic-compatible stub 的出站 payload 与跨轮前缀一致性实验结果；实验前保持走 `custom → user`。**当前状态（2026-12-20）**：本地 stub 实验已完成，返回 `ok: true`、`suggestion: "add-whitelist"`（`update.request1Index = request2Index = 1`、`normalizedEqual: true`、`cacheControlMoved: true` 仅观察、`toolLoopOk: true`，记录于前驱设计 §10 第十轮）；本次变更后生产白名单仍为 `openai-completions`、`openai-responses`，加入 `anthropic-messages` 留待后续变更；live opt-in 未运行（`not run (opt-in)`）。
*   **Question 2**: 各 provider 适配器对相邻同角色 `user` 消息（触发消息 + `custom → user` 更新）的处理是否一致（接受、合并或重排）尚未全部验证；**当前状态（2026-12-20）**：本地 stub 行为测试已覆盖 `openai-completions` 与 `openai-responses`（含 `system`/`developer`/`user` 角色与跨轮稳定）；其余适配器（含真实 `anthropic-messages` 适配器）按 Provider Matrix 的具名清单继续记录；若某适配器重排或合并消息，记录实际影响并评估是否将该 API 从白名单排除。

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

### 术语与约定

- **epoch**：档位重算边界。E1 为扩展实例首次 `before_agent_start`，E2 为 `session_compact` 之后的下一次 `before_agent_start`，E3 为 `/skills` 显式 pin / auto / defer，E4 为技能集结构性变更（name 集合、`filePath` 或 `disableModelInvocation` 标记的 fingerprint 变化）。epoch 之间档位不变，以保证 section 字节稳定。
- **就绪（readiness）**：`enabled && newSkillDefaultPin !== null && 全部可见技能都有合法 pin`。未就绪时插件进入 passthrough。
- **passthrough**：扩展实例锁存的旁路状态；锁存后 `before_agent_start` 不修改 `options.skills` / `options.sections`、不写 store delta、不调用 `markSeenSkills`，直到 `/reload` 创建新实例。本设计有一项显式例外：`context_with_system` 仍对历史自有 `custom_message` 执行请求期 system 角色映射（见 Goals #6）。
- **separate / takeover**：两种渲染模式。`separate` 将 default 技能留给 pi 原生 `<available_skills>`，另写 `pi_skills_deferred` section 列出 deferred 的 name-only 条目；`takeover` 把 deferred name-only 条目合并进 pi 原生块（头部与锚点精确校验，失配 fail-open 回 separate）。
- **section**：`systemPromptOptions.sections` 的系统提示词命名空间。本插件只拥有 `pi_skills_deferred`；takeover 仅在 `sections.skills` 为空位时写入，永不删除他人 section。`forceSystemPrompt` 存在时整体跳过渲染与推送。
- **pin**：用户通过 `/skills` 写入的显式档位（`default` / `auto` / `deferred`）。`/skills` 是插件命令，`/skill:<name>` 是 pi 原生的显式技能展开语法，两者不同。
- **reader / FileReadTool**：pi 推导的技能文件读取工具，取值 `read` / `bash` / `indirect`（由 `resolveFileReadTool` 镜像 pi 的 selected/hidden tools 推导）；`undefined` 表示无读取工具，此时 pi 不渲染技能块，本设计也不生成推送。
- **usage 统计**：只统计成功的 `read` 工具调用（`isError` 为真或未执行的调用不计）；路径按 `ctx.cwd` 解析并 `realpathSync` 规范化，以相等或 `path.relative` 判定是否属于技能的 `SKILL.md` 或 `baseDir`。
- **搜索相关术语**：`L1` 精确触发词/技能名命中（1.0 / 0.9，无条件入选）、`L2` 相关性分数、`triggerThreshold`（默认 0.6，仅约束 L2）、`searchSkills()`、`SearchHit`、`ensureSearchIndex()`、`index.entries.size`、`maxSearchResults` 与 `parseSkillBlock()` 的既有定义见前驱设计 §4.4 与 `src/search.ts` / `src/index.ts`；本设计不改变其行为。

### pi 宿主接口与源码依据

下表是本文依赖的 pi 宿主行为，已核验 pi 1.9.0、1.9.1 与 1.10.0。路径相对仓库的 `node_modules/@earendil-works/`：

| 宿主接口/行为 | 核验位置 | 本文依赖的契约 |
|---|---|---|
| `before_agent_start` 事件与返回值 | `pi-coding-agent/dist/core/extensions/types.d.ts`、`dist/core/extensions/runner.js` | 每 run 一次；`messageType` 为 `user` 或 `custom`；返回的 `message` 以 `role: "custom"` 追加在触发消息之后，全部 handler 的 message 收集后追加 |
| `custom` 消息与 `convertToLlm()` | `pi-coding-agent/dist/core/messages.js` | `custom` 消息落盘为 `custom_message` 条目（保留 `customType`/`display`/`details`）；`convertToLlm()` 在 provider 适配前把 `custom` 转为 `role: "user"` 文本块 |
| `context_with_system` | `pi-coding-agent/dist/core/extensions/runner.js`、`types.d.ts` | 在 `context` handlers 与 `restoreSystemMessages()` 之后运行；返回 `{ messages }` 按原样进入 `convertToLlm()` 与 provider 适配器 |
| `renderSystemMessageUpdate()` | `pi-ai/dist/utils/text.js` | 只有 `content` 的 system 消息原样返回；带 `sections` 时才包装 `Updated system prompt section ...` |
| `resolveTranscript()` / `collapseSystemMessages()` | `pi-ai/dist/utils/transcript.js` | 默认（`supportsMidConvoSystemMessages` 为 false）把中段 system 消息折叠进首条 system prompt；本设计只在 `true` + 白名单时产生中段 system 消息 |
| `buildSessionProjection()` / `ProjectedSessionEntry` | `pi-coding-agent/dist/core/session-manager.js`、`dist/core/session-manager.d.ts` | 返回 `{ sourceEntry, messages }[]`，已处理分支、压缩保留区（`firstKeptEntryId` 之后）与最新 `context_edit`（`edits.set(targetId, edit)`）；`replacement === null` 使 `messages` 为空 |
| `formatSkillsForPrompt()` | `pi-coding-agent/dist/core/skills.js` | 技能条目结构为 `<available_skills>` 内缩进两空格的 `<skill>`；本插件的 deferred 块把 notice 作为块内第一行裸文本（不使用 `<notice>` 标签），与 pi 的裸文本风格一致 |
| `parseSkillBlock()` | `pi-coding-agent` 公开导出 | 识别 pi 展开的 `/skill:<name>` 技能块；返回块名用于显式使用判定 |

### 总体结构与数据流

本变更由一个新增的纯逻辑模块 `src/update.ts`、`src/index.ts` 中的事件接线，以及 `src/render.ts` / `src/takeover.ts` 的共享条目渲染重构组成；`search.ts` 的打分与资格逻辑、`catalog.ts` 的分类逻辑、`apply.ts` 的 section 决策保持不变。

```text
before_agent_start (每 run 一次；仅 messageType === "user" 时评估推送)
  │
  ├─ [既有] 就绪检查 / passthrough / epoch 与指纹判定 / 档位分类
  ├─ [既有] /skill: 展开块使用计数
  ├─ [既有] applyCatalog → 过滤 options.skills、写 deferred section
  ├─ [新增] 推送评估（整段 try/catch；失败只警告一次并放弃本轮推送）
  │     ├─ 排除非 user 消息、forceSystemPrompt、无读取工具、显式 /skill: 加载、空白查询
  │     ├─ query = event.prompt；截断到 config.queryMaxChars
  │     ├─ sent = collectSentSkills(
  │     │           ctx.sessionManager.buildSessionProjection().entries)
  │     │           → { full: Set<string>, nameOnly: Set<string> }
  │     ├─ hits = searchSkills(index, query, index.entries.size, config.triggerThreshold)
  │     ├─ { full, nameOnly } = selectAvailabilityUpdate(
  │     │           hits, sent.full, sent.nameOnly, config.updateFullSkillCount)
  │     └─ 若 full 或 nameOnly 非空：
  │            return { message: {
  │              customType: "pi-skills-defer-availability",
  │              content: renderAvailabilityUpdate(full, nameOnly, reader),
  │              display: false,
  │              details: { full: [names], nameOnly: [names] },
  │            } }
  │     pi 将该 custom 消息追加到用户消息之后并写入会话 custom_message 条目
  └─ 请求构造：pi 在 provider 适配前执行 convertToLlm()；未升级的 custom 转为 user 文本块

context_with_system (每次 LLM 请求前；在 context handlers 与系统恢复之后)
  │
  ├─ supportsSystemUpgrade(ctx.model) = model !== undefined && model.compat?.supportsMidConvoSystemMessages === true
  │  且 model.api ∈ AVAILABILITY_SYSTEM_UPGRADE_APIS（初始 "openai-completions"、"openai-responses"）
  └─ 将 event.messages 中 role === "custom"、customType === "pi-skills-defer-availability"、
     content 为字符串的消息按原索引替换为 { role: "system", content, timestamp }；
     其它消息对象原样保留；无匹配或模型不符合条件时返回 undefined
     → 后续 convertToLlm() 对 system 保持 system，对未升级的 custom 转成 user 文本
```

顺序依据（pi 1.9.0 / 1.9.1 / 1.10.0 源码）：`before_agent_start` 返回的 message 以 `role: "custom"` 追加在触发消息之后，并作为 `custom_message` 条目持久化；请求构造时先执行 `transformContext`（其中先跑所有 `context`，再跑所有 `context_with_system`），再执行 `convertToLlm()` 与 provider 适配器。因此 `context_with_system` 映射发生在 provider 转换之前，映射后的 `system` 消息不被 `convertToLlm` 降级，也不会进入 `restoreSystemMessages()` 的折叠路径。`buildSessionProjection()` 是 pi 提供的 compaction-aware、应用最新 `context_edit` 的模型上下文投影（`ReadonlySessionManager` 已暴露）。

`ensureSearchIndex()` 在每次推送评估时调用；索引按 epoch 缓存（`classificationFor` 重置 `searchIndex`），但每个 epoch 首次触发推送评估时会同步读取全部 deferred 技能的 `SKILL.md` 解析 `triggers`。原设计 §4.4 仅在 `skills_search` 被调用时惰性构建，因此这是冷启动延迟从「工具调用时」转移到「每个 epoch 首次推送评估」；单文件读取或解析异常在 `src/index.ts:227-231` 被捕获并降级为 `triggers = []`，不会阻断整轮对话。该耗时的 measurement 用例放在 `test/e2e.test.ts`（合成 331 技能 + 300 会话条目），结果记录设计文档 §10，不设机器相关硬阈值。

### 新模块 `src/update.ts`

纯函数模块，不持有会话状态、不依赖 pi 运行期对象，便于独立单测。文档统称该机制为“请求期 system 角色映射”；代码标识符保留 `AVAILABILITY_SYSTEM_UPGRADE_APIS` 与 `supportsSystemUpgrade` 现有命名。不导入 `@earendil-works/pi-coding-agent` / `@earendil-works/pi-ai` 的运行时或类型。

| 导出项 | 职责 | 关键规则 |
|---|---|---|
| `AVAILABILITY_UPDATE_TYPE` | 本插件推送消息的 `customType` 常量 | 值固定为 `pi-skills-defer-availability`；落盘与去重识别共用 |
| `AVAILABILITY_SYSTEM_UPGRADE_APIS` | 请求期 system 角色映射的 API 白名单 | `ReadonlySet<string>`，初始 `new Set(["openai-completions", "openai-responses"])`；`anthropic-messages` 实验通过前不在其中 |
| `collectSentSkills(projectedEntries)` | 从会话投影重建「已发送完整描述」与「已列出 name-only」技能名集合 | 入参 `readonly ProjectedEntryLike[]`；返回 `{ full: Set<string>; nameOnly: Set<string> }`；规则见下方细则 |
| `selectAvailabilityUpdate(hits, sentFull, sentNameOnly, fullLimit)` | 去重后分配完整名额与 name-only | `hits: readonly SearchHit[]`、`sentFull`/`sentNameOnly: ReadonlySet<string>`、`fullLimit: number`；返回 `{ full: SearchHit[]; nameOnly: SearchHit[] }`；过滤 `sentFull` 后按 `hits` 顺序前 `fullLimit` 个为 `full`；其余仅在不在 `sentNameOnly` 中时进入 `nameOnly`；不限制 nameOnly 数量；`fullLimit <= 0` 按 0 |
| `upgradeAvailabilityMessages(messages, eligible)` | 请求期 1:1 system 角色映射 | `upgradeAvailabilityMessages<T extends AvailabilityMessageLike>(messages: readonly T[], eligible: boolean): (T \| AvailabilitySystemMessage)[] \| undefined`；不合条件或没有匹配时返回 `undefined`；匹配时返回新数组，仅替换本插件消息 |
| `supportsSystemUpgrade(model)` | 判断模型是否满足请求期 system 角色映射条件 | `supportsSystemUpgrade(model: unknown): boolean`；完整守卫见下方“请求期 system 角色映射”；缺失字段返回 `false` |

渲染不在 `update.ts`：`src/render.ts` 负责 `renderAvailabilityUpdate` 与共享条目渲染；`update.ts` 只做收集、选择与请求期 system 角色映射。

投影条目最小结构约定（只描述可读取字段，不依赖 pi 运行期类）：

```ts
type ProjectedEntryLike = {
  messages: readonly unknown[];
  sourceEntry:
    | { type: "custom_message"; customType?: unknown; details?: unknown }
    | { type: "message"; message?: { role?: unknown; toolName?: unknown; isError?: unknown; details?: unknown } }
    | { type: string };
};
```

- `messages.length === 0` 表示该条目不在模型上下文投影中（被 `context_edit` 删除或为 state-only 条目），必须跳过。
- `sourceEntry.type === "custom_message"`：读取 `sourceEntry.customType`、`sourceEntry.details.full`、`sourceEntry.details.nameOnly`。
- `sourceEntry.type === "message"`：读取 `sourceEntry.message.role`、`sourceEntry.message.toolName`、`sourceEntry.message.isError`、`sourceEntry.message.details.hits`。

#### `collectSentSkills` 细则

1. 扫描 `ctx.sessionManager.buildSessionProjection().entries` 返回的 `{ sourceEntry, messages }` 条目。该投影已处理分支、压缩保留区（`firstKeptEntryId` 之后）与最新 `context_edit`；跳过任何 `messages.length === 0` 的投影条目（被 `context_edit` 删除的目标以及不参与模型的 state-only 条目）。
2. `sourceEntry.type === "custom_message"` 且 `customType === AVAILABILITY_UPDATE_TYPE`：从 `details.full` 中字符串数组的名字加入 `full`；从 `details.nameOnly` 中字符串数组的名字加入 `nameOnly`。`full` 与 `nameOnly` 各自独立校验：字段必须为字符串数组；字段缺失、不是数组或包含非字符串元素时只忽略该字段，不影响另一字段。
3. `sourceEntry.type === "message"` 且 `message.role === "toolResult"`、`toolName === "skills_search"`、`isError !== true`：仅当 `message.details` 为对象且 `details.hits` 为数组时遍历 `hits`；每个元素仅当为对象且 `name` 为字符串时加入 `full`；缺失、非对象、非数组、元素畸形或 `name` 非字符串一律忽略，不抛错。`isError` 字段缺失视为成功（pi 类型为必填 boolean，但会话文件解析不做校验）。现有 `skills_search` 工具的 `details` 已是 `{ hits: SearchHit[] }`，无需改动工具返回形状；空结果 `details.hits: []` 无影响。
4. `context_edit` 的 `replacement === null` 删除目标在投影中表现为 `messages.length === 0`，规则 1 自动跳过；`replacement` 非空时 pi 保留原消息元数据（`sourceEntry` 的 `details` 不变），该条目仍按规则 2/3 计数。仅依据 `details` 元数据，不重新解析替换后文本：即使替换缩短或改写了内容，仍按原元数据计为已发送；这是避免重复推送的保守取舍，可能使该技能在本段未压缩上下文中不再被自动推送；压缩后或删除投影条目后可重新推送。
5. 不并入 default 技能名：搜索索引只包含 deferred 技能，`hits` 不可能包含 default 技能，因此收集函数不需要 `defaultNames` 参数。
6. 不读取或修改任何内存 dedupe 状态，也不写盘。

#### `selectAvailabilityUpdate` 细则

- 入参 `hits` 是 `searchSkills()` 按分数降序、同分名称升序的完整命中列表；调用方以 `index.entries.size` 作为 limit 拿到全部达到阈值的 deferred 命中（不受 `maxSearchResults` 截断）。
- 先排除 `sentFull` 中的名字，再分配完整名额。这样已推送过完整描述的技能不会占用完整名额，后续排序靠前的未发送技能可以补位。
- 对剩余命中：前 `fullLimit` 个进入 `full`；其余命中中，不在 `sentNameOnly` 的名字进入 `nameOnly`，已在 `sentNameOnly` 中的名字本轮不重复列出。已列过 name-only 的技能若在后续轮次进入完整名额，会升级为完整描述；成为完整描述后其名字进入 `sentFull`，此后不再出现。
- `fullLimit` 为负时按 0 处理；`fullLimit` 为 0 时所有未发送且未列过的命中进入 `nameOnly`。
- `full` 与 `nameOnly` 都为空时不生成消息。

### 渲染复用与格式规范（`src/render.ts`）

`render.ts` 新增导出 `renderSkillEntry(entry: { name: string; description?: string; location: string }, includeDescription: boolean)` 与 `renderAvailabilityUpdate(full, nameOnly, reader)`。`LOAD_HINT` 保持模块内部私有；新增内部 helper `skillsSearchHint(reader)` 返回 `Use the skills_search tool to see what a skill does, then ${LOAD_HINT[reader]}.`，由 `buildNotice()` 与 `renderAvailabilityUpdate()` 共用。`renderDeferredSection` 与 `takeover.ts` 改用 `renderSkillEntry` 生成 name-only 条目；`takeover.ts` 的私有 `renderNameOnlyEntry` 改为委托 `renderSkillEntry`（不再复制 `<skill>` 模板），并移除不再使用的 `escapeXml` import。输出与现有实现逐字节一致，由 `test/render.test.ts` 的完整 golden 断言保证。`update.ts` 不包含渲染逻辑。

格式样例（name-only 与完整条目混排；notice 是块内第一行裸文本，不使用 `<notice>` 标签，notice 后不插空行）：

```text
<system-availability-update>
Some skills matching the current message are listed by name only: their descriptions are withheld. Use the skills_search tool to see what a skill does, then use the read tool to load a skill's file when the task matches its description.
  <skill>
    <name>pdf-tools</name>
    <description>Extract text and tables from PDF files.</description>
    <location>/home/u/.pi/skills/pdf-tools/SKILL.md</location>
  </skill>
  <skill>
    <name>chart-tools</name>
    <location>/home/u/.pi/skills/chart-tools/SKILL.md</location>
  </skill>
</system-availability-update>
```

- 条目缩进与标签结构逐字模仿 pi 的 `<available_skills>`：完整条目含 `<name>`、`<description>`、`<location>`；name-only 条目为同标签省略 `<description>`，保留 `<name>` 与 `<location>`，统一由 `renderSkillEntry` 生成。条目顺序固定为 `full` 条目在前（保持 `hits` 原顺序），随后 `nameOnly` 条目（保持 `hits` 原顺序）。
- notice 文案按 `reader` 镜像 pi 的加载提示句，按是否存在 name-only 条目二选一，且不使用「deferred」等内部档位名（与既有设计 decision #44 一致）：
  - 存在 name-only 条目（`nameOnly.length > 0`）：`Some skills matching the current message are listed by name only: their descriptions are withheld. Use the skills_search tool to see what a skill does, then <LOAD_HINT>.`
  - 仅有完整条目：`The following skills match the current message; <LOAD_HINT>.`
  - `<LOAD_HINT>` 三种变体（`src/render.ts:9-13`）：`read` → `use the read tool to load a skill's file when the task matches its description`；`bash` → `use bash to load a skill's file when the task matches its description`；`indirect` → `load a skill's file when the task matches its description`。
  - `updateFullSkillCount: 0` 时全部条目为 name-only，使用第一套 notice（单测覆盖）。全 name-only 仍使用 `Some skills matching...`：更新块只列出当前消息匹配技能中未发送/未列过的部分，可能仍有匹配技能因已发送而未列出，与 separate 块全量列出当前全部 deferred 技能的语境不同。
- 所有 name / description / location 经 `escapeXml` 转义；不截断 description（与 pi `formatSkillsForPrompt` 一致）。pi 加载 description 超过 1024 字符时只打 warning 仍加载技能，1024 不是运行时硬上界；本渲染同样不截断。
- 无读取工具（`reader === undefined`）时不生成消息，镜像 pi 无读取工具时不渲染技能块的语义。
- 调用方仅在 `full.length + nameOnly.length > 0` 时调用 `renderAvailabilityUpdate`；渲染器不定义空块分支。

### 请求期 system 角色映射

`src/update.ts` 的结构类型与函数签名：

```ts
export type AvailabilityMessageLike = {
  role: string;
  customType?: string;
  content?: unknown;
  timestamp: number;
};

export type AvailabilitySystemMessage = {
  role: "system";
  content: string;
  timestamp: number;
};

export function upgradeAvailabilityMessages<T extends AvailabilityMessageLike>(
  messages: readonly T[],
  eligible: boolean,
): (T | AvailabilitySystemMessage)[] | undefined;

export function supportsSystemUpgrade(model: unknown): boolean;
```

- `eligible = supportsSystemUpgrade(model)`；完整守卫为：`model !== undefined && model !== null && typeof model === "object"`，再取 `candidate = model as { api?: unknown; compat?: { supportsMidConvoSystemMessages?: unknown } | null }`，返回 `candidate.compat?.supportsMidConvoSystemMessages === true && typeof candidate.api === "string" && AVAILABILITY_SYSTEM_UPGRADE_APIS.has(candidate.api)`；缺失字段视为不支持。
- 仅映射 `role === "custom"`、`customType === AVAILABILITY_UPDATE_TYPE` 且 `content` 为字符串的消息；构造 `{ role: "system", content: message.content, timestamp: message.timestamp }` 替换原对象，其余消息原样传递（泛型保留原元素类型）。
- 其它 `customType` 的 custom 消息、system、user、assistant、toolResult 全部原样传递；首条 system 消息永不改动。
- 没有任何匹配时返回 `undefined`，让请求路径保持原样；有匹配时返回新的 `messages` 数组；重复调用幂等。

### `src/index.ts` 接线

#### `before_agent_start` 推送

- 位置：在既有的就绪/passthrough 检查、epoch 分类、`/skill:` 使用识别与 `applyCatalog` 之后、handler 返回之前。
- 跳过条件（任一成立不推送）：
  - `config.enabled` 为假或已 passthrough（既有提前返回已覆盖）。
  - `event.messageType !== "user"`（`messageType === "custom"` 的消息，包括本插件自己的 `customType`，不触发推送）。
  - `options.forceSystemPrompt !== undefined`（与既有渲染跳过保持一致）。
  - `reader === undefined`。
  - `event.messageType === "user"` 且 `parseSkillBlock(event.prompt)` 返回块且块名存在于当前技能目录；复用既有显式使用判定，避免陈旧或畸形 `/skill:` 块跳过推送。整轮跳过，不剥离块后残余文本，也不把展开的技能正文作为 BM25 查询词。
  - 查询文本去空白后为空。
  takeover 与 separate 模式都推送，使用同一 `reader`。
- 查询文本：`event.prompt`；截断到 `config.queryMaxChars`。
- 调用 `ensureSearchIndex()` 确保基于当前 epoch 分类的 deferred 索引可用；通过 `searchSkills(index, query, index.entries.size, config.triggerThreshold)` 取得全部达到阈值的命中。
- 从 `ctx.sessionManager.buildSessionProjection().entries` 调用 `collectSentSkills` 重建 `sentFull` 与 `sentNameOnly`，再调用 `selectAvailabilityUpdate` 与 `renderAvailabilityUpdate`。
- 有结果时返回 `{ message: { customType: AVAILABILITY_UPDATE_TYPE, content: renderAvailabilityUpdate(full, nameOnly, reader), display: false, details: { full: [names], nameOnly: [names] } } }`；无结果返回 `undefined`（不改变现有返回行为）。
- **fail-soft**：仅将新增的推送评估与消息构造包在 `try/catch` 中；`applyCatalog` 与 options 写回不受影响。任何异常导致本轮不推送，并通过 `warnOnceByKey` 输出 `[pi-skills-defer] availability update failed; skipping this turn: <message>`。诊断 helper 的规则：
  - 保留现有 `warnOnce(message)` 不变；
  - 新增 `warnOnceByKey(key: string, message: string)`，复用同一 `warned: Set<string>`，检查并写入 `key`，输出 `[pi-skills-defer] ${message}`（`message` 不含前缀）；
  - 固定键为 `"availability-update-failed"`；调用 `warnOnceByKey("availability-update-failed", \`availability update failed; skipping this turn: ${message}\`)`。

#### `context_with_system` handler

- 在扩展工厂中注册：`pi.on("context_with_system", (event, ctx) => ...)`；`config.enabled` 为假时不注册。
- 从 `ctx.model` 计算 `eligible = supportsSystemUpgrade(ctx.model)`，调用 `upgradeAvailabilityMessages(event.messages, eligible)`；返回 `{ messages }` 或 `undefined`。
- 该 handler 不读写会话存储、不修改系统提示词选项、不依赖 passthrough/epoch 状态：历史 `custom_message` 条目仍按当前模型能力决定是否执行请求期 system 角色映射；模型切换时按新模型重新判断。**显式例外**：`sessionPassthrough` 下不停止对历史自有 `custom_message` 执行请求期 system 角色映射，以免历史 `system` 消息突然降回 `user` 导致前缀缓存断裂（见 Goals #6；同步写入前驱设计 §4.1 与契约 #12）。
- 依赖 `ctx.model` 的 `compat` 字段做运行时结构检查，不直接假定任意 API 的 `compat` 类型都暴露该字段。

#### 现有工具与事件

- `skills_search` 工具：保持注册条件与执行逻辑不变；`details: { hits }` 现有形状已满足去重读取需求。显式重复搜索可能重复返回描述，这是模型主动检索的预期行为，由 Goals #2 的自动推送侧不变量与 Non-Goals 界定；搜索结果仍计入后续自动推送去重。补充测试确认工具结果条目持久化后带 `toolName`、`isError`（成功为 `false` 或缺失）与 `details.hits`。
- `session_start` / `session_compact` / `session_shutdown`：无需新增内存去重状态；`session_compact` 既有 `epochDirty = true` 与索引清理保留；去重集合每轮从 `buildSessionProjection()` 重建，自动反映压缩与上下文编辑。`session_start` 只执行 `warned.delete("availability-update-failed")`，不触碰现有 `warnOnce` 的其它键。
- `tool_result` / 使用统计 / 持久化 / 命令 / UI：不改动。

### `src/config.ts` 与 `src/types.ts`

- `Config` 新增 `updateFullSkillCount: number`：单次 `<system-availability-update>` 中完整描述条目的名额上限，非负整数，默认 `3`（`0` 表示不分配完整描述名额；达到阈值且未发送、未列出的命中以 name-only 列出）。
- 解析使用现有 `readNonNegativeInt(record.updateFullSkillCount, DEFAULT_CONFIG.updateFullSkillCount)`：有限负数截断为 `0`（与 `defaultSkillCount` 一致），小数截断，非数字或非有限值回退默认值 `3`。
- `DEFAULT_CONFIG` 增加该默认值；`resolveConfig()` 返回该字段。
- `config.json` 示例、README 配置表与前驱设计 §4.7 同步该字段及默认值。

### 与现有不变量的关系

| 既有不变量 | 本变更的保持方式 |
|---|---|
| 缓存 epoch 与 section 字节稳定 | 不修改 `sections` 状态；更新消息是追加的 custom 消息，位于缓存前缀之后；`context_with_system` 只改自有消息的 role，不改首条 system 消息、section 或索引，消息位置、顺序与字节稳定（在已验证模型上；provider 差异见 Open Question 2） |
| section 归属与 takeover | `apply.ts` 逻辑不变；`render.ts` 导出共享 `renderSkillEntry`、`renderAvailabilityUpdate` 与内部 `skillsSearchHint`，`takeover.ts` 改用共享渲染器，输出保持逐字节一致 |
| 并发持久化 | 去重不写 `data.json`，不引入新锁或增量字段；既有 store 写入路径不变 |
| 使用计数 | 不变；`/skill:` 展开仍计入 usage，只是跳过该轮推送（复用现有显式使用判定） |
| 输出通道 | 推送成功时不写 stdout/stderr；失败诊断通过 `warnOnceByKey("availability-update-failed", message)` 走 stderr（`console.error`）且每会话最多一次；不改 `/skills` 输出 |
| fail-soft / passthrough / 就绪 | passthrough 时 `before_agent_start` 提前返回，不推送；未就绪不写消息；**显式例外**：`context_with_system` 仍对历史自有 `custom_message` 执行请求期 system 角色映射（缓存稳定性优先）；`config.enabled: false` 时不注册 handler；推送评估整段 try/catch，异常只导致本轮不推送，不影响已完成的 `applyCatalog`；畸形 `details`/`details.hits` 在 `collectSentSkills` 中静默忽略 |
| 列表与状态读取 | 不涉及命令与 UI 状态 |

### 关键边界与决策记录

- **截断描述的工具结果**：`skills_search` 返回的描述超过 1024 字符时仍按完整描述计入 `sentFull`（模型已看到名称与描述文本，避免重复推送）。
- **description 长度上界**：与 pi 一致不截断；pi 加载时对超过 1024 字符的 description 只打 warning 仍加载，1024 不是运行时硬上界。Risks 中的 33.9 万字符仅为规范合规技能估算，非硬上界保证。
- **`context_edit`**：使用 pi 的 `buildSessionProjection()`，删除目标（`replacement === null`）在投影中 `messages` 为空，自动不计入；内容替换保留原条目元数据并继续计数；仅依据 `details` 元数据，不重新解析替换后文本（保守近似，见 Risks & Mitigations）。多个编辑指向同一目标时以 pi 的最新编辑语义为准，不手写 `targetId` 集合。
- **压缩保留区**：`buildSessionProjection()` 保留的旧更新消息仍计为已发送；被压缩掉的更新消息不再计数，下一轮可重新发送完整描述或 name-only。
- **`/reload`、resume、fork**：去重仅来自当前会话投影，无需持久化；fork 继承其分支历史，行为与当前上下文一致；reload/resume/fork 的验证放在 `test/e2e.test.ts`。
- **无匹配或全部已发送**：不返回 message，不写会话条目。
- **name-only 去重**：不设总数上限；单条消息仍可能列出多个达到阈值且未发送/未列过的 name-only 技能（上限为当前 deferred 技能总数），但已列过的名字不会在后续轮次重复累积；进入完整名额后升级为完整描述。最坏情况规模与压缩后重注分析见 Risks & Mitigations。
- **显式 `skills_search` 重复检索**：模型重复调用工具可能再次看到相同描述，不做抑制；工具返回契约与现有测试不变，工具结果仍计入后续自动推送去重。
- **仅 user 消息触发**：`messageType === "custom"` 的消息不触发推送（包括本插件自己的 `customType` 与其它扩展的消息）；custom 消息仅在请求期按模型能力映射历史自有更新消息。
- **`/skill:` 整轮跳过**：当 `parseSkillBlock(event.prompt)` 返回块且块名存在于当前技能目录时，整轮不推送；不剥离块后残余文本，也不将展开的技能正文作为查询匹配；陈旧或畸形块名不触发跳过。
- **冷启动索引扫描**：`ensureSearchIndex()` 按 epoch 缓存，每个 epoch 首次推送评估同步读取全部 deferred 技能的 `SKILL.md` 解析 `triggers`；单文件读取/解析异常降级为 `triggers = []`，由 `src/index.ts:227-231` 捕获；整体推送评估另有 try/catch。measurement 用例在 `test/e2e.test.ts` 中以合成 331 技能 + 300 会话条目运行，结果记录设计文档 §10。
- **请求期 system 角色映射**：仅 `ctx.model.compat.supportsMidConvoSystemMessages === true` 且 `model.api` 处于 `AVAILABILITY_SYSTEM_UPGRADE_APIS`（初始 `openai-completions`、`openai-responses`）时映射；`anthropic-messages` 实验前保持 `custom → user`；passthrough 下仍映射历史自有 `custom_message`（显式例外，写入前驱设计 §4.1 与契约 #12）。
- **推送失败隔离**：按 Technical Plan 的 fail-soft 规则执行，不改变 `applyCatalog` 结果；诊断通过 `warnOnceByKey("availability-update-failed", message)` 每会话最多一次。

--------------------------------------------------------------------------------

## Risks & Mitigations

- **Prompt injection / trust boundary**：推送内容来自本地 SKILL.md 的 name、description 与 location，通过 `custom → user` 或映射后的 `system` 消息进入模型上下文。`escapeXml` 只转义 XML 元字符，不中和描述文本中的指令式内容；技能目录本身就是模型可读的本地信任来源。缓解：只注入元数据与固定 notice，不执行或解析技能内容；保持 `skills_search` 与 `read` 的既有边界；行为与渲染测试验证 XML 元字符被转义，指令式文本作为普通不可信内容原样保留（不承诺中和），补偿控制为技能目录本地信任边界与只注入元数据/固定 notice。
- **隐藏消息的透明度**：`display: false` 使更新消息不出现在 TUI 对话显示中。缓解：消息只包含当前技能目录中已有元数据与固定提示；需要时可在会话记录的 `custom_message` 条目中查看。
- **上下文增长与最坏情况**：单条 name-only 消息最多列出全部达到阈值且尚未列出的 deferred 技能（上限为当前 deferred 技能总数）。完整描述按名称去重，单技能至多进入一次；累计上限为全部 deferred 技能各一条。规范合规技能 description ≤ 1024 字符时，331 条 description 文本约 33.9 万字符（尚未计 name/location/标签）；pi 加载时不截断 description（超长仅 warning），因此非合规超长本地 description 不受 1024 硬上界约束，该估算仅作参考。331 是 Containerfile 的全局 ECC 技能数，不是行为测试 fixture（行为测试默认 6 个 fixture）；测量 fixture 在 `test/e2e.test.ts` 合成 331 技能。压缩后保留区外的条目不再计数，随后轮次可重新推送。缓解：`updateFullSkillCount` 默认 3、阈值过滤、L1 资格与 name-only 按名称去重；本设计不设 name-only 总数上限、不引入 token 预算或基于 `contextWindow` 的截断，这是已记录的接受风险；行为测试记录每请求 raw 字节规模。
- **deferred→default 档位切换**：已将完整描述推送过的技能若因 `/skills` pin 或 `/reload` 转为 default，会在新的系统提示词 `<available_skills>` 中再次出现完整描述，无法撤回历史更新消息。缓解：Goals #2 的不变量限定为自动推送通道；该重复由显式档位变更触发，记录为本设计的预期行为。
- **Provider 适配器差异与请求期 system 角色映射**：`convertToLlm()` 在 provider 适配前把 `custom` 转为 `user` 文本，已在 pi 1.9.0 / 1.9.1 / 1.10.0 核验；相邻同角色 `user` 消息（触发消息 + 更新消息）在全部 provider 适配器上的行为尚未全部验证。`context_with_system` 映射只对 `supportsMidConvoSystemMessages === true` 且 API 在白名单内的模型开启；未验证协议（`anthropic-messages` 待 `run-anthropic-payload.mjs` 实验，Open Question 1）保持 `custom → user`。缓解：本地 stub 行为测试覆盖 `openai-completions` 与 `openai-responses`（含 system/developer 角色与跨轮稳定）；保留 OpenRouter Responses opt-in 冒烟；按 Provider Matrix 具名清单记录结果（Open Question 2）；若某适配器合并或重排相邻消息，记录影响并评估将该 API 从白名单排除。
- **`context_edit` 替换语义**：非空 replacement 按原 `sourceEntry` 元数据计为已发送；若 replacement 缩短或替换了描述内容，模型可能不再看到完整描述，但本段未压缩上下文中不会再次推送该技能。缓解：保守取舍以避免重复推送；压缩或删除投影条目后可重新推送；不重新解析替换后文本。
- **每轮投影扫描开销**：每次 `before_agent_start` 调用 `buildSessionProjection()`，开销与当前会话条目数线性相关。缓解：在 `test/e2e.test.ts` 的 measurement 用例中以 300 会话条目测量单轮耗时并存档到设计文档 §10；不设机器相关硬阈值；若开销显著再评估在 epoch 内缓存或增量投影。
- **冷启动索引扫描**：每个 epoch 首次推送评估会同步读取全部 deferred 技能的 `SKILL.md` 解析 `triggers`；在 331 技能合成 fixture 上是新增的冷启动延迟（原设计仅在工具调用时惰性构建）。缓解：索引按 epoch 缓存；单文件读取/解析失败由 `src/index.ts:227-231` 捕获并降级为 `triggers = []`，推送整体 try/catch 不影响会话；在 `test/e2e.test.ts` measurement 用例中测量冷启动与 warm 耗时，结果记录设计文档 §10。
- **推送失败隔离**：推送评估异常被 `try/catch` 捕获，本轮不推送并保留已完成的 `applyCatalog` 与 options 写回；诊断通过 `warnOnceByKey("availability-update-failed", message)` 走 stderr 且每会话最多一次；`session_start` 只删除该固定键（不改现有 `warnOnce` 行为）。此路径会降低技能发现性直到下次成功推送，诊断用于暴露实现错误。
- **passthrough 与请求期 system 角色映射**：`sessionPassthrough` 下跳过新推送与 section/skills 修改，但 `context_with_system` 仍对历史自有 `custom_message` 执行请求期 system 角色映射；同一模型下历史消息 role 与字节稳定，避免前缀缓存断裂。若会话中途切换模型，`supportsSystemUpgrade` 会按新模型重新判断，历史消息 role 可能变化，这是模型切换边界的已知行为；该例外写入前驱设计 §4.1 与契约 #12。
- **可发现性假设与回退**：模型在只看到 name/location 时是否总是不主动调用 `skills_search` 是待验证假设。缓解：行为测试验证推送机制；opt-in `run-real.mjs` observation probe 记录更新字符数、是否调用 `skills_search`、是否无需额外检索即读取命中技能，并记录到设计文档 §10。`updateFullSkillCount: 0` 仍发送 name-only 推送，不提供独立的 availability-update 开关；完全关闭插件使用 `enabled: false`（见 Non-Goals）。
- **兼容性前提**：`context_with_system`、`buildSessionProjection()`、`ProjectedSessionEntry`、`context_edit`、`convertToLlm()`、`parseSkillBlock()` 已在 pi 1.9.0、1.9.1 与 1.10.0 核验；peer 范围保持 `>=1.9.0 <2.0.0`。若未来引入新的宿主 API，需在实现前复核对应版本。

--------------------------------------------------------------------------------

## Alternatives Considered

以下备选方案均已评估，未保留为最终设计。

### Alternative A: 维持现行 C3 的纯拉取模式

*   **Pros**: `skills_search` 的结果落在 tool result 中，天然有界；不向对话历史追加描述文本；模型自主决定何时检索。
*   **Cons**: 模型只有在意识到「可能存在技能」时才会调用工具；deferred 技能在系统提示词中只有名称与位置，无法判断内容是否匹配任务，漏召回直接导致技能不可见。
*   **Reason for Rejection**: 漏召回会导致技能不被发现；上下文增长可通过阈值与去重控制，撤回已推送描述并非必要。

### Alternative B: 纯自动推送并移除 `skills_search` 工具

*   **Pros**: 只保留一个发现通道；工具列表与 prompt snippet 更小；配置与测试矩阵更简单。
*   **Cons**: 阈值误判或 `triggerThreshold` 偏保守时，模型没有任何主动检索的逃生口，只能凭 name-only 列表猜测并直接读取文件。
*   **Reason for Rejection**: 选择让自动推送与 `skills_search` 并存，保留漏召回时的主动检索路径。

### Alternative C: 通过 `systemPromptOptions.sections` 借道 pi 的 system update 文本

*   **Pros**: 不需要自定义消息通道即可让模型看到更新内容；使用 pi 已有的事件与持久化路径。
*   **Cons**: section 是持久状态补丁而非一次性消息，推送后需下一轮写 `null` 清理；对 `supportsMidConvoSystemMessages` 为默认 `false` 的模型，pi 通过 `collapseSystemMessages()` 将其折叠进首条 system prompt，每次推送与清理都改写系统前缀；模型看到的是 `Updated system prompt section "..."` 包装文案，且该文案明确为 request-time 可变；折叠模式下旧内容被覆盖后无法从上下文重建已发送集合。
*   **Reason for Rejection**: 破坏前缀缓存稳定与去重不变量，并引入 provider 折叠差异和跨版本包装文案依赖。

### Alternative D: 只使用 `custom` 角色消息，不升级为 `system` 角色

*   **Pros**: 实现最小、路径单一；设计上可走所有 provider 的 `convertToLlm` 路径；相邻 `user` 消息的适配器行为待 Open Question 2 验证。
*   **Cons**: 模型看到的是 user 角色消息，指令层级低于 system prompt；标签文本的遵从强度有限。
*   **Reason for Rejection**: 在兼容模型上可通过 `context_with_system` 原地映射获得 system 角色，同时保持消息位置、顺序与字节稳定；未通过白名单的模型回退 `custom → user` 即可兼顾两者。

### Alternative E: 按 compat flag 放行所有 API 的请求期 system 角色映射（不设白名单）

*   **Pros**: 只要模型声明 `supportsMidConvoSystemMessages === true` 就获得 system 角色；无需维护协议清单。
*   **Cons**: 自定义 `models.json` 或未测试的适配器可能错误声明该 flag，后端对中段/尾部 system 消息重排、折叠或直接返回 400；误放行代价是打断对话或静默破坏缓存。
*   **Reason for Rejection**: 误放行与保守回退的代价高度不对称；采用 compat flag + 已验证 API 白名单，未验证协议回退 `custom → user`。`anthropic-messages` 的本地 stub 实验已完成（`suggestion: "add-whitelist"`，见前驱设计 §10 第十轮），本次仍不加入生产白名单，后续变更再评估（Open Question 1）。

### Alternative F: 仅内存 Set 跟踪已发送集合，或在 `data.json` 持久化

*   **Pros**: 内存 Set 实现最简单；`data.json` 方案可跨进程重启复用。
*   **Cons**: 内存 Set 在 `/reload`、resume、fork 后重置，而会话历史中的更新消息仍在，会重复发送完整描述；压缩保留区（`firstKeptEntryId` 之后）的旧消息在清空后也会重复。`data.json` 需按 session id 管理、处理分支与 fork 继承、多会话并发合并与过期清理，且仍可能与当前上下文视图不一致。
*   **Reason for Rejection**: 每轮从 `buildSessionProjection()` 重建去重集合，无需持久化即可覆盖压缩、上下文编辑、`/reload`、resume 与 fork。

### Alternative G: 改变 `skills_search` 工具行为以抑制重复描述，或不把工具结果计入推送去重

*   **Pros**: 若在工具内过滤已发送技能，可让全局「完整描述只出现一次」字面成立；若工具结果不计入推送去重，则两个通道职责完全分离。
*   **Cons**: 在工具内过滤需要每次工具调用访问会话投影，改变工具返回契约、模型预期与测试；显式搜索无法看到已有描述，需要额外说明；不计入推送去重则模型主动搜索某技能后，后续自动推送会再次给出完整描述。
*   **Reason for Rejection**: 保持 `skills_search` 工具契约不变；显式重复搜索可能重复返回描述，不纳入自动推送侧不变量；工具结果仍计入后续自动推送去重。

### Alternative H: 完全不发送 name-only、限制 name-only 总数，或使用 token 预算

*   **Pros**: 不发送 name-only 最简单；总数上限给出确定的上下文上界；token 预算可自适应模型窗口。
*   **Cons**: 完全取消 name-only 会让达到阈值但超出完整名额的命中失去排序信号；总数上限会丢弃达到阈值的命中；token 预算实现与测试复杂，且预算本身仍需配置。
*   **Reason for Rejection**: 保留 name-only 降级形态；按名称去重解决跨轮重复增长，不设总条目上限，也不引入 token 预算；升级语义见 Goals #4。最坏情况规模与压缩后重注分析见 Risks & Mitigations。

### Alternative I: 增加 custom 消息或其它额外触发时机

*   **Pros**: 纯 custom 消息驱动的 run 也能触发推送；压缩完成、pin 变更、搜索返回后等额外时机覆盖面更广。
*   **Cons**: `messageType === "custom"` 由扩展通过 `sendMessage(..., { triggerTurn: true })` 发送，不代表用户意图；支持它需要内容块提取、自 `customType` 跳过与专门测试扩展；额外时机增加消息数量、上下文占用与测试分支。
*   **Reason for Rejection**: 仅在 user 消息时触发；custom 消息与压缩、pin 变更、搜索返回后等额外时机推迟，避免推测性耦合与额外测试面。

### Alternative J: 推送使用独立阈值或要求所有命中受 `triggerThreshold` 约束

*   **Pros**: 独立阈值可单独调紧推送而不影响搜索；取消 L1 豁免可让阈值统一控制所有命中。
*   **Cons**: 独立阈值增加配置项、文档与测试维度，且与搜索资格分叉；取消 L1 豁免改变现行搜索契约（触发词与技能名精确命中本来应无条件入选）。
*   **Reason for Rejection**: 推送完全复用 `searchSkills()` 的资格与排序（L1 触发词/技能名无条件入选，L2 ≥ `triggerThreshold`）。

--------------------------------------------------------------------------------

## Detailed Implementation Plan

实现按依赖顺序分为 Phase 1–5；所有文件改动都列在本节这一个清单中。pi 1.9.0 兼容性已在实现前核验（详见 Verification Plan），peer 范围保持 `>=1.9.0 <2.0.0`，`package.json` 不需要为此修改。每个 Phase 末尾给出检查点命令；标记为“必须通过”的本地检查通过后才能进入下一阶段；标记为“条件 opt-in”的真实 provider 运行不构成门控。

### Phase 1 — 纯逻辑模块与打包 allowlist

#### 1. `./src/update.ts`（Create）

*   **Type / Scope**: TypeScript 纯逻辑模块（零 I/O、零会话状态、零运行期 pi 依赖）。
*   **Proposed Changes**:
    *   导出常量 `AVAILABILITY_UPDATE_TYPE = "pi-skills-defer-availability"` 与 `AVAILABILITY_SYSTEM_UPGRADE_APIS: ReadonlySet<string>`（初始 `new Set(["openai-completions", "openai-responses"])`）。
    *   定义 `ProjectedEntryLike` 与推送元数据形状 `{ full: string[]; nameOnly: string[] }`，字段按 Technical Plan 的 `sourceEntry`/`messages` 结构约定；不依赖 pi 运行期类。
    *   `collectSentSkills(projectedEntries: readonly ProjectedEntryLike[]): { full: Set<string>; nameOnly: Set<string> }`：按 Technical Plan 的 6 条规则实现；跳过 `messages.length === 0`；对 `details.full` / `details.nameOnly` 逐字段校验（必须为字符串数组，否则忽略该字段）；对 `skills_search` 的 `message.details.hits` 做防御校验（仅对象 details + 数组 hits，逐条取字符串 `name`，其余忽略）；不并入 default 技能名。
    *   `selectAvailabilityUpdate(hits: readonly SearchHit[], sentFull: ReadonlySet<string>, sentNameOnly: ReadonlySet<string>, fullLimit: number): { full: SearchHit[]; nameOnly: SearchHit[] }`：先过滤 `sentFull`，再按 `hits` 顺序切分前 `fullLimit` 个为完整；其余仅在不在 `sentNameOnly` 中时进入 name-only；`fullLimit <= 0` 按 0；不修改输入。
    *   `upgradeAvailabilityMessages<T extends AvailabilityMessageLike>(messages: readonly T[], eligible: boolean): (T | AvailabilitySystemMessage)[] | undefined`：导出 `AvailabilityMessageLike` 与 `AvailabilitySystemMessage`（按 Technical Plan 的定义）；`eligible` 为假或没有匹配时返回 `undefined`；否则返回新数组，仅把 `role === "custom"`、`customType === AVAILABILITY_UPDATE_TYPE`、`typeof content === "string"` 的消息替换为 `{ role: "system", content: message.content, timestamp: message.timestamp }`，其它对象原样传递。
    *   `supportsSystemUpgrade(model: unknown): boolean`：按 Technical Plan 的完整守卫（先判 `undefined`/`null`/非对象，再取 `candidate`）做结构检查，缺失字段返回 `false`；不导入任何 pi 类型或运行时模块。
    *   不包含渲染逻辑；渲染由 `./src/render.ts` 提供。
*   **Rationale**: 把去重、名额分配与请求期 system 角色映射集中在一个无状态纯模块，便于按单元测试覆盖，并为后续逐个协议加入白名单提供单一修改点。

#### 2. `./test/update.test.ts`（Create）

*   **Type / Scope**: Vitest 单元测试。
*   **Proposed Changes**: 覆盖以下用例组：
    *   `collectSentSkills`：自有 `custom_message.details.full` 与 `details.nameOnly` 分别收集；`details` 缺失、非数组或含非字符串元素时只忽略对应字段；非自有 `customType` 不收集；`messages` 为空的投影条目（`context_edit` 删除目标/state-only）跳过；`context_edit` 替换保留条目计数；`skills_search` 成功（`isError: false`）与缺失 `isError` 收集，`isError: true` 不收集；`details` 缺失/非对象、`hits` 非数组、hit 非对象、`name` 非字符串均忽略且不抛错；多个工具结果合并；不修改输入条目。
    *   `selectAvailabilityUpdate`：先过滤 `sentFull` 再分配名额（已发送靠前技能不占完整名额、后续技能补位）；`sentNameOnly` 中名字不重复进入 name-only、但同一名字进入完整名额时可升级为 full；`fullLimit` 为 0、负数、大于命中数；name-only 顺序保持；全部已发送或已列过返回空。
    *   `upgradeAvailabilityMessages` 与 `supportsSystemUpgrade`：兼容模型 + 白名单 API 映射；非白名单 API、compat 缺失/false、`model` 为 undefined 时不映射；`timestamp` 复制自原消息；其它 `customType`、非字符串内容、system/user/assistant/toolResult 原样保留；首条 system 消息引用不变；无匹配返回 `undefined`；重复调用幂等。
*   **Rationale**: 新模块的去重语义、名额分配与请求期 system 角色映射是消息内容与请求行为的核心逻辑；精确边界全部在无依赖环境中锁定，避免行为测试失败时无法定位。

#### 3. `./test/packaging.test.ts`（Modify）

*   **Type / Scope**: 打包与消费者安装测试。
*   **Proposed Changes**: 在 tarball 精确 allowlist 中加入 `package/src/update.ts`。peer 断言保持 `>=1.9.0 <2.0.0` 不变。
*   **Rationale**: `CLAUDE.md` 要求增删 `src` 文件时同步 allowlist；与新增源文件同阶段更新，确保打包测试不失败。

**Phase 1 检查点**：`bun run typecheck`；`bun run test test/update.test.ts test/packaging.test.ts`。

### Phase 2 — 配置、类型与渲染复用

#### 4. `./src/types.ts`（Modify）

*   **Type / Scope**: 共享类型定义。
*   **Proposed Changes**: 在 `Config` 中增加 `updateFullSkillCount: number`，注释说明“单次 `<system-availability-update>` 的完整描述名额上限；0 表示不分配完整描述名额，达到阈值且未发送、未列出的命中以 name-only 列出”。
*   **Rationale**: `resolveConfig`、`index.ts` 与配置测试都通过 `Config` 共享字段类型。

#### 5. `./src/config.ts`（Modify）

*   **Type / Scope**: 配置默认值与解析。
*   **Proposed Changes**: `DEFAULT_CONFIG` 增加 `updateFullSkillCount: 3`；`resolveConfig()` 使用现有 `readNonNegativeInt(record.updateFullSkillCount, DEFAULT_CONFIG.updateFullSkillCount)` 解析：有限负数截断为 `0`（与 `defaultSkillCount` 一致），小数截断，非数字或非有限值回退默认值 `3`，`0` 合法。
*   **Rationale**: 配置字段需与现有 fail-soft 解析风格一致，避免损坏配置破坏会话。

#### 6. `./src/render.ts`（Modify）

*   **Type / Scope**: TypeScript 纯渲染模块。
*   **Proposed Changes**:
    *   新增导出 `renderSkillEntry(entry: { name: string; description?: string; location: string }, includeDescription: boolean)`：按 pi `<available_skills>` 的精确缩进与标签生成单个 `<skill>` 条目，内部使用 `escapeXml`；完整条目含 `<description>`，name-only 省略 `<description>`。
    *   保持 `LOAD_HINT` 私有；新增内部 helper `skillsSearchHint(reader)` 返回 `Use the skills_search tool to see what a skill does, then ${LOAD_HINT[reader]}.`；`buildNotice()` 与 `renderAvailabilityUpdate()` 共用该 helper。
    *   新增 `renderAvailabilityUpdate(full, nameOnly, reader)`：按 Technical Plan 的格式输出裸文本 notice 首行（无 `<notice>` 标签、notice 后不插空行）与条目；条目顺序为 `full` 在前、`nameOnly` 在后，各自保持 `hits` 顺序；通知变体由 `nameOnly.length > 0` 决定；全 name-only 仍使用 `Some skills matching...`；两套文案不含「deferred」；`updateFullSkillCount: 0` 使用 name-only 文案。
    *   `renderDeferredSection` 改为调用 `renderSkillEntry`（name-only），并保留现有 `buildNotice` / `resolveFileReadTool` 行为与逐字节输出。
*   **Rationale**: 推送 notice 的加载句必须与 pi 自身措辞逐字一致；共享条目渲染器消除 `render.ts` 与 `takeover.ts` 之间的模板重复，并为 `renderAvailabilityUpdate`、`renderDeferredSection` 与 `takeover.ts` 提供单一格式来源；完整 golden 测试在 Phase 2 锁定输出。

#### 7. `./src/takeover.ts`（Modify）

*   **Type / Scope**: TypeScript 纯渲染模块（takeover 合并块）。
*   **Proposed Changes**: 私有 `renderNameOnlyEntry` 改为调用 `./src/render.ts` 的 `renderSkillEntry({ name: skill.name, location: skill.filePath }, false)`（实现为薄包装，不再复制模板）；移除不再使用的 `escapeXml` import；`mergeTakeoverSection` 与 `renderTakeoverSection` 输出保持逐字节一致。
*   **Rationale**: 消除 `<skill>` 模板的第二份复制，保证 takeover、separate 与 availability-update 三处条目格式统一；新增 golden 断言确保无回归。

#### 8. `./test/config.test.ts`（Modify）

*   **Type / Scope**: Vitest 配置测试。
*   **Proposed Changes**: 断言默认配置含 `updateFullSkillCount: 3`；合法非负整数与 0 生效；有限负数截断为 `0`；字符串/NaN/Infinity 回退默认值 3；浮点截断；断言 `resolveConfig` 返回 `updateFullSkillCount` 字段；断言版本不符时整体回退（含该字段回退默认值）。
*   **Rationale**: 新配置字段需要与其余字段同等的 fail-soft 覆盖，并锁定 `readNonNegativeInt` 的负数语义。

#### 9. `./test/render.test.ts`（Modify）

*   **Type / Scope**: Vitest 渲染单元测试。
*   **Proposed Changes**:
    *   保留 `buildNotice` 现有精确断言并通过；
    *   为 `renderDeferredSection` 增加完整块 `toBe` golden（例如 `[skill("pdf-tools")]` + `"NOTICE"` 的完整 `<available_skills>` 文本，含缩进、notice 与 closing tag）；为 takeover 的 name-only 条目与完整块增加 golden 字面量（在重构前从当前实现捕获并固定在测试中）；
    *   新增 `renderSkillEntry` 完整/name-only 精确输出；
    *   新增 `renderAvailabilityUpdate` 的完整条目与 name-only 条目精确文本（read/bash/indirect 三种 notice）、XML 元字符转义、指令式文本原样保留、仅有完整条目与含 name-only 两种 notice 变体、不含「deferred」内部词、无 `<notice>` 标签、notice 后无空行、full 先于 nameOnly 顺序、description 不截断、`updateFullSkillCount: 0` 使用 name-only 文案；空条目由调用方避免调用，不测试空块分支。
*   **Rationale**: 渲染是精确文本契约与模型可读格式的核心集中点；Phase 2 的 golden 断言保证重构前后逐字节一致，并锁定新推送格式。

**Phase 2 检查点**：`bun run typecheck`；`bun run test test/config.test.ts test/render.test.ts`。

### Phase 3 — 事件接线、契约测试与 e2e

#### 10. `./src/index.ts`（Modify）

*   **Type / Scope**: 扩展入口与事件编排器。
*   **Proposed Changes**:
    *   导入 `./update.ts` 的常量与函数及 `./render.ts` 的 `renderAvailabilityUpdate`。
    *   新增 `warnOnceByKey(key: string, message: string): void`：复用现有 `warned: Set<string>`，检查/写入 `key`，输出 `[pi-skills-defer] ${message}`（`message` 不含前缀）；现有 `warnOnce(message)` 及其调用点保持不变；`session_start` 只执行 `warned.delete("availability-update-failed")`。
    *   `before_agent_start` 拆为编号子步骤：触发守卫（仅 `event.messageType === "user"`）→ 跳过谓词（`config.enabled`/passthrough、`forceSystemPrompt`、无 reader、`parseSkillBlock(event.prompt)` 返回块且块名存在于当前技能目录、空白查询；custom 消息不触发）→ 查询取 `event.prompt` 并截断到 `config.queryMaxChars`，调用 `ensureSearchIndex()` 与 `searchSkills(index, query, index.entries.size, config.triggerThreshold)` → `ctx.sessionManager.buildSessionProjection().entries` + `collectSentSkills` 重建 `sentFull`/`sentNameOnly` → `selectAvailabilityUpdate` + `renderAvailabilityUpdate` → 有结果返回 `{ message: { customType: AVAILABILITY_UPDATE_TYPE, content, display: false, details: { full: [names], nameOnly: [names] } } }`；无结果返回 `undefined`。
    *   推送评估与消息构造整段 `try/catch`：异常时本轮不推送、不影响已完成的 `applyCatalog` 与 options 写回，并调用 `warnOnceByKey("availability-update-failed", \`availability update failed; skipping this turn: ${message}\`)`。
    *   注册 `context_with_system`（仅在 `config.enabled` 时）：从 `ctx.model` 计算 `eligible = supportsSystemUpgrade(ctx.model)`，调用 `upgradeAvailabilityMessages(event.messages, eligible)`；仅当返回数组时返回 `{ messages }`，否则返回 `undefined`；该映射忽略 `sessionPassthrough`（显式例外，见 Goals #6 与前驱设计契约 #12）。
    *   保留 `skills_search` 工具注册条件与执行逻辑不变；不新增面板状态、不修改事件续跑逻辑。
*   **Rationale**: 所有会话级事件状态仍集中于 `index.ts`；推送严格与档位/就绪/passthrough 生命周期一致；异常隔离保证插件簿记问题不影响已完成的档位应用；请求期 system 角色映射不接触系统提示词选项，保持既有的 section 与缓存不变量，并通过明确例外维持 passthrough 下的前缀稳定。

#### 11. `./test/contract.test.ts`（Modify）

*   **Type / Scope**: 对照式契约测试（直接导入 pi 真实模块）。
*   **Proposed Changes**: 增加对照断言：
    *   使用 pi 的 `convertToLlm()`：未升级的 `custom` 消息转为 `role: "user"` 文本块；经 `upgradeAvailabilityMessages` 映射的 `system` 消息保持 `role: "system"` 且 content 不变。
    *   对照 `pi-ai` 的 `renderSystemMessageUpdate()`：只有 content 的 system 消息渲染为原始文本，不出现 `Updated system prompt section` 包装；带 `sections` 的消息才出现包装。
    *   先运行一个修改消息的 `context` handler 再运行本插件 `context_with_system` handler（通过 `ExtensionRunner.emitContext()`）：构造临时 agentDir（`mkdtempSync`，写入 ready 的 `config.json`/`data.json`，设置并在 finally 恢复 `PI_CODING_AGENT_DIR`），用 `discoverAndLoadExtensions([projectRoot], projectRoot, agentDir)` 加载插件扩展；再构造一个合成 `Extension`（`path`/`resolvedPath`/`sourceInfo: createSyntheticSourceInfo(...)`，`handlers: new Map([["context", [handler]]])`，`tools`/`commands`/`flags`/`shortcuts`/`messageRenderers` 为空 Map），其 `context` handler 修改一条 user 消息内容；用 `new ExtensionRunner([...loaded.extensions, synthetic], createExtensionRuntime(), projectRoot, SessionManager.inMemory(projectRoot), {} as ModelRegistry)` 与 `bindCore(noopActions, { getModel: () => model, ...noopContextActions })` 注册；调用 `emitContext([leadingSystem, user, customUpdate])` 后断言 `context` handler 的修改被保留、首条 system 消息的内容与位置不变（深比较，不比较对象引用；输入经 `structuredClone`）、自有 `customUpdate` 在相同索引被映射为 `role: "system"` 且 content 不变。
    *   对照 `formatSkillsForPrompt`：`const entry = { name: skill.name, description: skill.description, location: skill.filePath }; expect(formatSkillsForPrompt([skill], "read")).toContain(renderSkillEntry(entry, true));` 并保持 `renderDeferredSection` 的 golden 输出。
    *   原有 default 原生 section 与 pi `buildSystemPromptSections` 的逐字节断言保持通过（推送不影响系统前缀）。
*   **Rationale**: 请求期 system 角色映射、条目格式与系统前缀稳定性依赖 pi 自身的转换语义；必须用 pi 的真实转换函数对照，避免自证式测试掩盖链路错误。

#### 12. `./test/e2e.test.ts`（Modify）

*   **Type / Scope**: 真实 pi 扩展加载器与事件生命周期测试。
*   **Proposed Changes**:
    *   Harness 改造：
        - `Harness` 增加 `sessionManager: SessionManager`；`HarnessOptions` 增加 `updateFullSkillCount?: number`（写入 `config.json`，未提供时不写，使用默认 3）与 `model?: unknown`（透传给 `loadRunner`）。
        - `loadRunner(agentDir, { sessionManager?, model? } = {})`：未传 `sessionManager` 时使用 `SessionManager.inMemory(projectRoot)`；保存实例并返回；在 `new ExtensionRunner(...)` 后调用 `runner.bindCore(noopActions, contextActions)`：`noopActions` 覆盖 `ExtensionActions` 全部字段（`sendMessage`/`sendUserMessage`/`appendEntry`/`appendUsage`/`setSessionName`/`getSessionName`/`setLabel`/`getActiveTools`/`getAllTools`/`getSettings`/`setActiveTools`/`refreshTools`/`getCommands`/`setModel`/`getThinkingLevel`/`setThinkingLevel` 均为 no-op 或返回空值），`contextActions` 覆盖 `ExtensionContextActions` 全部必需字段并设 `getModel: () => model`、`getScopedModels: () => []`、`isIdle: () => true`、`isProjectTrusted: () => true`、`getSignal: () => undefined`、`abort: () => {}`、`hasPendingMessages: () => false`、`shutdown: () => {}`、`getContextUsage: () => undefined`、`compact: () => {}`、`getSystemPrompt: () => ""`（可用 `as never` 补齐类型）。
        - 新增 `runBeforeAgentStartWith(harnessValue, { messageType = "user", prompt = "hello", selectedTools = ["read", "bash", "edit", "write"], hiddenTools = [], sections = {}, forceSystemPrompt, skills = harnessValue.skills } = {})`，调用 `runner.emitBeforeAgentStart({ messageType, prompt, images: undefined }, { cwd: projectRoot, skills, selectedTools, hiddenTools, sections, ...(forceSystemPrompt === undefined ? {} : { forceSystemPrompt }) })`；现有 `runBeforeAgentStart` 改为委托该 helper，保持旧测试签名不变。
        - 新增 `persistBeforeAgentStartMessages(harnessValue, result)`：遍历 `result.messages`（`emitBeforeAgentStart` 返回 `{ messages, systemPromptOptions }`，不是单个 `message`），对每项调用 `sessionManager.appendCustomMessageEntry(message.customType, message.content, message.display, message.details)` 并返回 entry id 数组。
        - 测试可直接调用 `sessionManager.appendMessage`（`role: "user"` / `role: "assistant"` / `role: "toolResult"` 的 `skills_search` 结果）、`appendContextEdit(targetId, replacement)` 与 `appendCompaction(summary, firstKeptEntryId, tokensBefore)`。
        - reload/resume/fork：reload 用同一 `SessionManager`（先 `appendMessage({ role: "user", content: "first", timestamp: Date.now() })`，再 `persistBeforeAgentStartMessages` 写自有 `custom_message`）重新调用 `loadRunner(agentDir, { sessionManager })`；resume 用 `SessionManager.create(projectRoot, sessionDir)` 后先追加上述 user 消息（至少一条 user 或 assistant 消息，使 `_persist` 创建会话文件）再追加自有 `custom_message`，记下 `getSessionFile()`，用 `SessionManager.open(sessionFile)` 得到新实例传入 `loadRunner`；fork 用 `SessionManager.forkFrom(sourceSessionFile, projectRoot, forkSessionDir)` 得到新实例传入 `loadRunner`。三者都验证从投影重建去重（reload）、从持久化 session 重开（resume）与继承分支历史（fork）。
    *   推送与去重：user 消息触发推送并返回正确 `customType`/`display`/`details`；第二轮相同内容不重复完整描述；`skills_search` 成功 toolResult 抑制后续推送、`isError: true` 不抑制；name-only 已列出不重复、进入完整名额后升级；`fullLimit` 溢出与 0；`context_edit` 删除目标后允许重新发送、替换保留计数；压缩后（追加 compaction 条目并触发 `session_compact`）重新允许推送；`/skill:` 块整轮跳过推送（含块后残余文本），陈旧/非法技能名不跳过；`messageType: "custom"` 不触发推送；`enabled:false`、passthrough、`forceSystemPrompt`、无读取工具不推送。
    *   `context_with_system`：通过 `runner.emitContext()` 调用：白名单 API + compat true 映射为 system；compat false 或非白名单 API 不映射；其它扩展的 custom 消息不被改动；首条 system 消息保持在索引 0（内容与位置不变）；passthrough 锁存后历史自有消息仍被映射（显式例外）。
    *   故障注入：spy `sessionManager.buildSessionProjection` 抛出异常，验证 `before_agent_start` 仍完成 `applyCatalog`、不返回 message；用 `vi.spyOn(console, "error")` 捕获 stderr，断言同一会话不同异常文本只输出一次、`session_start` 后再次失败重新输出一次。
    *   measurement 用例：
        - 夹具 helper `writeMeasurementSkills(agentDir, count = 331)`：在 `<agentDir>/skills/<name>/SKILL.md` 写入真实文件（frontmatter `name`、`description`、`triggers`），返回 `SkillInfo[]`，其 `filePath`/`baseDir` 指向这些真实路径；第 9 个技能（索引位置 8，deferred）的 description 不含查询词，frontmatter 写入 `triggers: ["measurement-only-trigger"]` 作为查询命中目标。
        - `harness({ skills, store, newSkillDefaultPin: "auto", defaultSkillCount: 8, updateFullSkillCount: 3 })`：`store.pins` 为全部 331 个技能写入 `{ tier: "auto", updatedAtMs: 1 }`，确保 `isCatalogReady` 为真且至少 323 个 deferred 技能进入索引；`usage` 使用与技能名对应的合成条目。
        - `coldStartMs`：围绕空白会话第一次 `emitBeforeAgentStart({ messageType: "user", prompt: "measurement-only-trigger", images: undefined }, { cwd: projectRoot, skills, selectedTools: ["read", "bash"], hiddenTools: [], sections: {} })` 计时；包含 `ensureSearchIndex()` 读取 331 个 `SKILL.md`、解析 triggers 与首次投影扫描。断言返回的 `messages` 非空且 content 含 `<system-availability-update>` 与目标技能完整条目（证明没有进入 passthrough、索引构建与 trigger 读取成功）。
        - `warmMs`：同一 harness、同一会话立即第二次调用同一查询计时；索引已缓存，测 warm 搜索与投影扫描（不要求第二次产生新消息）。
        - `longSessionMs`：向同一 `sessionManager` 追加 300 条 `appendCustomMessageEntry(AVAILABILITY_UPDATE_TYPE, "<system-availability-update>...</system-availability-update>", false, { full: [`measurement-filler-${n}`], nameOnly: [] })`（n=1..300；带 `details` 数组，名字不与目标技能冲突），再调用同一查询计时；测长会话投影扫描。
        - 输出 `PI_SKILLS_DEFER_MEASUREMENTS <json>`，JSON 至少含 `{ skillCount: 331, deferredCount, sessionEntries: 300, coldStartMs, warmMs, longSessionMs }`；不设机器相关硬阈值，结果记录设计文档 §10。
*   **Rationale**: 验证 jiti 加载后的真实事件接线、SessionManager 投影（含 `context_edit`/压缩/分支）、失败隔离与 pi 事件顺序，覆盖纯单测无法捕获的宿主交互；measurement 夹具必须走真实的索引读取与投影扫描路径，为冷启动与长会话开销提供可重复记录。

**Phase 3 检查点**：`bun run typecheck`；`bun run test`（全量 vitest，含 packaging/contract/e2e）。

### Phase 4 — 真实 CLI 行为与独立实验

#### 13. `./test/behavior/stub-provider.mjs`（Modify）

*   **Type / Scope**: 行为测试本地 provider stub。
*   **Proposed Changes**:
    *   路由同时支持 `/r/<runId>/v1/chat/completions`（`openai-completions`）与 `/r/<runId>/v1/responses`（`openai-responses`）；两者都在响应前将 raw 请求体写入独立 capture 文件并记录。
    *   新增 Responses SSE 支持，帧格式为 `event: <type>\ndata: <json>\n\n`；SSE `event:` 行只用于可读性，pi-ai 按 `data` JSON 的 `type` 分派。所有 `data` JSON 必须含 `"type"`；`response.output_item.added`/`response.output_text.delta`/`response.function_call_arguments.delta`/`response.output_item.done` 必须含 `output_index`；message item 的 `content` 为 `[{"type":"output_text","text":"...","annotations":[]}]`；function_call item 必须有 `id`、`call_id`、`name`；`response.completed` 必须带 `response.status` 与 `response.usage` 的 `input_tokens`/`output_tokens`/`total_tokens`（及 `input_tokens_details`/`output_tokens_details`）。
        - text 计划最小 JSON：
            ```text
            {"type":"response.created","response":{"id":"resp_stub_1","object":"response","created_at":1,"status":"in_progress","model":"stub-model","output":[]}}
            {"type":"response.output_item.added","output_index":0,"item":{"id":"msg_stub_1","type":"message","role":"assistant","status":"in_progress","content":[]}}
            {"type":"response.output_text.delta","output_index":0,"item_id":"msg_stub_1","content_index":0,"delta":"STUB_OK"}
            {"type":"response.output_item.done","output_index":0,"item":{"id":"msg_stub_1","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"STUB_OK","annotations":[]}]}}
            {"type":"response.completed","response":{"id":"resp_stub_1","object":"response","created_at":1,"status":"completed","model":"stub-model","output":[{"id":"msg_stub_1","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"STUB_OK","annotations":[]}]}],"usage":{"input_tokens":10,"input_tokens_details":{"cached_tokens":0},"output_tokens":5,"output_tokens_details":{"reasoning_tokens":0},"total_tokens":15}}}
            ```
        - tool 计划最小 JSON：同一 `response.created`；`response.output_item.added` 的 item 为 `{"id":"fc_stub_1","type":"function_call","call_id":"call_stub_1","name":"read","arguments":"","status":"in_progress"}`（`output_index` 为 0）；`response.function_call_arguments.delta` 为 `{"type":"response.function_call_arguments.delta","output_index":0,"item_id":"fc_stub_1","delta":"{\"path\":\"/tmp/x\"}"}`；`response.output_item.done` 的 item 为 `{"id":"fc_stub_1","type":"function_call","call_id":"call_stub_1","name":"read","arguments":"{\"path\":\"/tmp/x\"}","status":"completed"}`；`response.completed` 的 `response` 的 `status` 为 `"completed"`、`output` 含该 function_call item、`usage` 同 text 计划。
    *   Chat Completions 行为保持现有 chunk SSE 与 `[DONE]` 不变。
*   **Rationale**: `openai-responses` 已在初始白名单中，必须在每次容器回归中离线验证；现有 stub 只支持 chat/completions，无法执行该协议断言。

#### 14. `./test/behavior/run-behavior.mjs`（Modify）

*   **Type / Scope**: 干净容器真实 CLI 行为测试驱动。
*   **Proposed Changes**:
    *   `writeModels` 同时定义 `stub`（`api: "openai-completions"`）与 `stub-responses`（`api: "openai-responses"`）provider；模型 `reasoning: false`；为两个协议分别提供 `compat: { supportsMidConvoSystemMessages: true }` 的模型、无 compat/false 的模型，以及 responses 的 `reasoning: true` 模型（预期 `developer` 角色）。`runPi` 与 `createRpcSession` 接受 `provider`/`model` 参数（默认 `stub`/`stub-model`）。
    *   请求解析 helper 同时支持 completions 与 responses：`requestSystem(request)` 在 completions 从 `messages` 找 `role: "system"`，在 responses 优先使用非空字符串 `body.instructions`，否则拼接 `input` 中 `role === "system" || role === "developer"` 的文本内容（缺失时断言失败，与 `run-real.mjs` 现有实现一致）；`normalizeRequestMessages(request)` 返回 `{ role, kind: "message" | "toolCall" | "toolResult", text, name? }[]`：completions 取 `body.messages`，每项 `{ role: entry.role, kind: entry.role === "tool" ? "toolResult" : "message", text: messageText(entry) }`；responses 遍历 `body.input`，带 `system`/`developer`/`user`/`assistant` role 的项按 `content`（字符串或数组中的 `text` 字段）映射为对应 role/message，`type === "function_call"` 映射为 `{ role: "assistant", kind: "toolCall", name: item.name, text: item.arguments ?? "" }`，`type === "function_call_output" || type === "custom_tool_call_output"` 映射为 `{ role: "tool", kind: "toolResult", text: typeof item.output === "string" ? item.output : messageText({ content: item.output }) }`，其他非消息项跳过；`tailMessages` 基于 `normalizeRequestMessages` 的数组长度切片；`toolByName` 同时匹配 `tools[].function.name` 与 `tools[].name`。
    *   角色期望：`openai-completions` 与 `openai-responses`（`reasoning: false`）的更新消息角色为 `system`；responses `reasoning: true` 模型为 `developer`；无 compat 模型保持 `user`；写入断言覆盖协议差异与跨轮历史位置、顺序、内容字节稳定。
    *   场景分工与夹具（每次 CLI 调用独立捕获文件，断言以原始请求体为真值）：
        - 使用 `runPi`（`--print --no-session`，单轮）：单次请求期 system 角色映射与无 compat 回退、单轮 `fullLimit` 0/溢出、`/skill:` 整轮跳过、无匹配、passthrough/`forceSystemPrompt`/无 reader。
        - 使用 `createRpcSession`（`--mode rpc --no-session`，同进程内存会话，多次 `promptAndWait`）：单会话多轮去重、`skills_search` toolResult 去重、name-only 去重与升级、跨轮字节稳定、压缩后重推、双协议跨轮角色稳定与工具调用续跑。
        - **单会话多轮去重**：`plan: [{type:"text",text:"T1"},{type:"text",text:"T2"}]`；`promptAndWait("database migration","p1")` 后 `promptAndWait("database migration","p2")`；归一化解析 request 1/2：request 2 保留 request 1 的更新条目且该条目索引/角色/字节不变，request 2 的新增消息中不再有列出同一技能的新 `<system-availability-update>`。
        - **`skills_search` toolResult 跨轮去重**：`plan: [{type:"tool",name:"skills_search",args:{query:"database migration"},id:"call_search_gamma"},{type:"text",text:"SEARCH_DONE"},{type:"text",text:"TURN2_DONE"}]`；`promptAndWait("please look around","p1")`（查询不触发自动推送）→ 两次请求（工具调用与工具结果）→ `promptAndWait("database migration","p2")`；断言最新请求的归一化历史含成功 `skills_search` 结果文本（含 gamma），且该请求中不出现列出 gamma 的新 `<system-availability-update>` 条目。
        - **name-only 去重与升级**：`plan` 为两轮 text；`updateFullSkillCount: 1`，第一轮 prompt 同时触发两个 deferred 命中（第二个为 name-only），第二轮 prompt 只命中第二个技能（使其成为排序第一）；断言第一轮完整条目为第一个、第二个为 name-only，第二轮第二个升级为完整描述且不再出现旧 name-only 重复条目（历史中的旧条目保留）。
        - **压缩后重推**：`prepareCase({ plugin: true, config: { ...SEPARATE_CONFIG, updateFullSkillCount: 1 }, data: preseedStore(), settingsExtra: { compaction: { enabled: true, reserveTokens: 1, keepRecentTokens: 1 } } })`；`plan: [{type:"text",text:"TURN1_OK"},{type:"text",text:"TURN2_OK"},{type:"text",text:"COMPACTION_SUMMARY"},{type:"text",text:"COMPACTION_SUMMARY"},{type:"text",text:"POST_COMPACT_OK"}]`。`promptAndWait("database migration","p1")`（在 turn 1 user 之后产生含 gamma 的更新 custom_message）→ `promptAndWait("hello","p2")`（无命中轮，确保旧更新之后还有 user/assistant 条目）→ `compactAndWait("compact-1")`（pi 在 `keepRecentTokens: 1` 下把保留区切在末尾条目；turn 1 的更新位于 turn 2 user 之前，落在 `firstKeptEntryId` 保留区之外，被摘要替换；连续两个 `COMPACTION_SUMMARY` 响应覆盖 split-turn 的历史摘要与 turn-prefix 摘要两条请求）→ `promptAndWait("database migration","p3")`。断言 compact 后请求的投影/历史中没有旧更新条目，最后请求出现新的 gamma `<system-availability-update>` 完整条目；不得依赖旧更新的具体压缩后位置以外的内部 ID。
        - custom 消息负例由 Phase 3 的 e2e 覆盖，不加入行为测试场景；`context_edit` 去重由 Phase 3 的 e2e 覆盖，不加入行为测试；不加入 reload/resume/fork。
    *   在 `report` 对象中增加 `requestBytes`（每场景每请求的 raw 字节数）与 `maxRequestBytes`，记录典型/最坏观测规模。
*   **Rationale**: 真实 CLI 的 provider 请求体是验证真实宿主路径的最终依据；单测与 mock 事件无法覆盖协议转换、消息位置与工具循环；双协议本地 stub 保证离线回归稳定。

#### 15. `./test/behavior/run-anthropic-payload.mjs`（Create）

*   **Type / Scope**: 独立实验脚本（不进入默认行为场景、不修改生产白名单）。
*   **Proposed Changes**:
    *   运行于仓库本地（可解析 `@earendil-works/pi-ai/compat`）；启动本地 Anthropic-compatible HTTP stub（监听 `127.0.0.1`，路由 `POST /v1/messages`），捕获 raw request body；使用 `import { complete } from "@earendil-works/pi-ai/compat"`。本地 stub 模式不读取凭据、不联网、不需要环境变量。
    *   完整 `Model` 对象（本地 stub 的 `baseUrl` 为 `http://127.0.0.1:<port>`，不带 `/v1`；Anthropic SDK 会在 `baseURL` 后追加 `/v1/messages`）：
        ```ts
        {
          id: "stub-anthropic",
          name: "Stub Anthropic",
          provider: "stub-anthropic",
          api: "anthropic-messages",
          baseUrl,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          reasoning: false,
          contextWindow: 200000,
          maxTokens: 4096,
          compat: { supportsMidConvoSystemMessages: true },
        }
        ```
        使用非内建 `provider: "stub-anthropic"` 以避免走内建 provider 的凭据解析，同时保持真实 `api: "anthropic-messages"` 适配器。
    *   认证：调用 `complete(model, context, { apiKey })`；本地 stub 模式传 `{ apiKey: "stub-key" }`（仅用于通过 `assertRequestAuth`，stub 不校验），live 代理模式传 `{ apiKey: "proxy-placeholder" }`。
    *   本地 Anthropic SSE 契约：每帧 `event: <name>\ndata: <json>\n\n`，帧间空行；`data` JSON 必须带 `"type"`，`event:` 行必须是 `ANTHROPIC_MESSAGE_EVENTS` 中的名称。文本响应最小序列：
        ```text
        event: message_start
        data: {"type":"message_start","message":{"id":"msg_stub_1","type":"message","role":"assistant","model":"stub-anthropic","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":10,"output_tokens":0}}}

        event: content_block_start
        data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

        event: content_block_delta
        data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"STUB_ANTHROPIC_OK"}}

        event: content_block_stop
        data: {"type":"content_block_stop","index":0}

        event: message_delta
        data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":5}}

        event: message_stop
        data: {"type":"message_stop"}
        ```
    *   场景 A（跨轮前缀一致性）：第一轮 `Context` 为 `{ systemPrompt: "BASE_SYSTEM_PROMPT", messages: [{ role: "user", content: "first question", timestamp: 1 }, { role: "system", content: "<system-availability-update>\n...\n</system-availability-update>", timestamp: 2 }] }`；调用 `complete` 得到 assistant 后，第二轮消息追加该 assistant 与 `{ role: "user", content: "second question", timestamp: 4 }` 再调用；捕获两轮 raw body。递归移除 `cache_control` 后，断言更新块在两轮 `messages` 数组中的索引、顺序与字节一致，并记录 `cache_control` 挂载位置变化。
    *   场景 B（工具循环）：第一轮 `Context` 带 `tools: [{ name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } }]`；stub 第一响应返回 tool_use 最小序列：
        ```text
        event: message_start
        data: {"type":"message_start","message":{"id":"msg_stub_1","type":"message","role":"assistant","model":"stub-anthropic","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":10,"output_tokens":0}}}

        event: content_block_start
        data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_stub_1","name":"read","input":{}}}

        event: content_block_delta
        data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"path\":\"/tmp/x\"}"}}

        event: content_block_stop
        data: {"type":"content_block_stop","index":0}

        event: message_delta
        data: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":5}}

        event: message_stop
        data: {"type":"message_stop"}
        ```
        追加返回的 assistant 消息与 `{ role: "toolResult", toolCallId: "toolu_stub_1", toolName: "read", content: [{ type: "text", text: "file contents" }], isError: false, timestamp: 3 }` 后再请求，第二响应用文本序列，验证 HTTP 2xx 且无结构错误。
    *   live opt-in 模式：仅当环境变量 `ANTHROPIC_SECRET_PATH` 非空时启用（默认不读环境变量凭据、不联网）。secret 文件由调用方通过 Podman secret 挂载提供（约定 `/run/secrets/ANTHROPIC_API_KEY`，由 `ANTHROPIC_SECRET_PATH` 指向），脚本只把路径传给代理；调用 `startRecordingProxy({ upstreamBaseUrl: process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com", secretPath, captureDir, authMode: "x-api-key" })`，`registerRun(runId)` 后用 `http://127.0.0.1:<proxyPort>/r/<runId>` 作为 `model.baseUrl`；代理转发到真实 `/v1/messages` 并从 secret 文件注入 `x-api-key`；脚本与代理不打印或写盘密钥与请求头，capture 只写 raw request body。
    *   JSON 输出写入 `REPORT_PATH`（默认 `/tmp/pi-anthropic-payload-report.json`）并打印 stdout：`{ ok: boolean, mode: "stub" | "live", protocol: "anthropic-messages", requests: number, update: { request1Index: number, request2Index: number, normalizedEqual: boolean, cacheControlMoved: boolean }, toolLoopOk: boolean, suggestion: "add-whitelist" | "keep-excluded", error: string | null }`。`ok` 定义为两轮 HTTP 2xx、递归移除 `cache_control` 后更新块在请求 1/2 中的 `messages` 索引与字节一致、场景 B 工具循环成功；`cacheControlMoved` 仅作为观察记录，不改变 `ok`。
    *   退出码：`0` = `ok === true` 且 `suggestion === "add-whitelist"`；`1` = 结构/一致性失败（`suggestion: "keep-excluded"`）；`2` = 意外错误或 HTTP 失败。脚本不读取、不修改生产 `AVAILABILITY_SYSTEM_UPGRADE_APIS`。
    *   本地命令：`bun test/behavior/run-anthropic-payload.mjs`。live opt-in 命令与结果记录在 Verification Plan；该模式使用本地 recording proxy 注入真实凭据，不把密钥写入模型配置、镜像、capture、artifacts 或日志，并将结果记录设计文档 §10。
*   **Rationale**: 决定 `anthropic-messages` 是否进入白名单需要真实出站 payload 与跨轮前缀证据；直接调用 pi-ai 避免插件白名单前置条件，并保证实验与生产行为隔离。

#### 16. `./test/behavior/real-proxy.mjs`（Modify）

*   **Type / Scope**: opt-in 真实 provider 的本地 recording reverse proxy。
*   **Proposed Changes**: `startRecordingProxy` 新增 `authMode = "bearer" | "x-api-key"` 选项（默认 `"bearer"`，保持 OpenRouter 现有行为）；转发前同时移除入站的 `authorization` 与 `x-api-key`；`authMode === "bearer"` 时写入 `authorization: Bearer <secret>`，`authMode === "x-api-key"` 时只写入 `x-api-key: <secret>`；保留现有 `/r/<runId>` 路由、raw body capture、`accept`/`content-type` 与不记录密钥的约束。
*   **Rationale**: live Anthropic 实验需要 `x-api-key` 认证，复用同一代理而不在实验脚本内扩散真实凭据；该文件必须计入 Phase 4 文件清单。

#### 17. `./test/behavior/run-real.mjs`（Modify）

*   **Type / Scope**: opt-in 真实 provider 冒烟测试。
*   **Proposed Changes**:
    *   将 `SEPARATE_CONFIG` / `preseedStore` 对齐 ready 基线（`newSkillDefaultPin: "auto"` + 全部技能 auto pin），确保插件实际进入推送路径。
    *   新增 Goal 8 observation probe：用触发词驱动一次用户消息，记录该轮 `<system-availability-update>` 的字符数、是否调用 `skills_search`、是否直接读取命中技能及读取的技能名；将 `observations` 数组写入报告。观察结果不改变默认行为测试的通过/失败门控，记录到设计文档 §10；不理想时记录并可用 `enabled: false` 关闭插件。
*   **Rationale**: Goal 8 的可发现性观察是 opt-in 真实模型冒烟，不应污染默认容器回归；将指标结构化便于记录与比较。

#### 18. `./test/behavior/README.md`（Modify）

*   **Type / Scope**: 行为测试文档。
*   **Proposed Changes**: 记录双协议 stub（completions + responses）路由、Responses SSE 格式、`models.json` compat 模型配置、请求解析方式；说明 custom 消息负例、custom-trigger、`/reload`/resume/fork 与 `context_edit` 的去重验证由 e2e 覆盖，不进入行为测试；说明 `requestBytes` 字段；记录 `run-anthropic-payload.mjs` 的命令、JSON schema、退出码、本地 stub 模式不依赖凭据/外网、live opt-in（`ANTHROPIC_SECRET_PATH` + `real-proxy.mjs` 的 `authMode: "x-api-key"`，密钥不写入配置/镜像/capture/artifacts/日志）与“不改生产白名单”；记录 `run-real.mjs` observation probe 与结果记录位置。
*   **Rationale**: 行为测试文档是维护与复现实验的入口，需与新增测试基础设施一致。

**Phase 4 检查点**（必须通过的本地检查）：
- `podman build -t pi-skills-defer-behavior:local -f test/behavior/Containerfile .`
- 按 `test/behavior/README.md` 挂载 artifacts 运行容器行为测试，检查 `report.json` `ok: true`（含双协议角色断言与 `requestBytes`）；
- `bun test/behavior/run-anthropic-payload.mjs`（本地 stub 模式，不读取凭据、不联网），检查退出码为 0 或 1（2 视为脚本/夹具错误，必须修复）且 `REPORT_PATH` JSON 符合 schema；记录 `suggestion` 结果。

**Phase 4 条件 opt-in（不阻塞阶段推进）**：
- 有授权的真实凭据时，运行更新后的 `run-real.mjs` 与 `ANTHROPIC_SECRET_PATH` 指向的 Anthropic live 模式，记录 observation 结果到设计文档 §10；无凭据或不允许联网时在设计文档 §10 记录“not run (opt-in)”，不得作为 Phase 5 前提。

### Phase 5 — 文档与验证收尾

#### 19. `./test/README.md`（Modify）

*   **Type / Scope**: 测试方法文档。
*   **Proposed Changes**: 更新测试文件职责表：新增 `update.test.ts`，更新 `render.test.ts`、`config.test.ts`、`contract.test.ts`、`e2e.test.ts`、`packaging.test.ts` 与行为/实验测试的覆盖描述（推送、去重、name-only、请求期 system 角色映射、golden、measurement、Anthropic payload、run-real observation）。
*   **Rationale**: 测试清单是维护和评审的入口，需与新实现一致。

#### 20. `./README.md`（Modify）

*   **Type / Scope**: 用户文档。
*   **Proposed Changes**: 更新 deferred 技能说明（自动 `<system-availability-update>` 推送 + `skills_search` 并存）；加入裸文本 notice 的推送消息样例与去重/触发/名额说明；Configuration JSON 与字段表增加 `updateFullSkillCount`（明确有限负数截断为 0、非数字/非有限回退 3、0 的含义）；说明仅 user 触发、name-only 去重、`skills_search` 结果计入自动推送去重但显式重复搜索不受抑制、`custom → user` 与 compat+白名单模型的请求期 system 角色映射。
*   **Rationale**: 用户可见行为与配置发生变化，README 必须准确描述实际发送给模型的内容与限制。

#### 21. `./pi-skills-defer-设计.md`（Modify）

*   **Type / Scope**: 权威设计文档。
*   **Proposed Changes**（按小节逐项更新）：
    *   更新状态行与 §0：记录 C3 回退为“自动 availability-update + 工具并存；阈值 + 完整描述去重 + name-only 去重”。
    *   更新 §2 目标/非目标（删除“不做自动描述推送”；保留 token 预算、总条目上限、撤回等非目标）。
    *   在 §4 新增 availability-update 小节：触发条件仅 user、查询来源、基于 `buildSessionProjection()` 的去重重建、名额与 name-only 去重规则、消息格式与裸文本 notice、`context_with_system` 门控与白名单、passthrough 例外、fail-soft。
    *   更新 §4.1 “就绪判定与 passthrough”段：明确 passthrough 跳过新推送与 section/skills 修改，但 `context_with_system` 仍对历史自有 `custom_message` 执行请求期 system 角色映射。
    *   更新 §4.2 notice 规范（无内部档位名、裸文本首行）；§4.3 说明工具结果计入推送去重且显式重复检索不受抑制；§4.4 说明冷启动扫描转移与单文件 fail-soft；§4.7 配置增加 `updateFullSkillCount` 与负数语义。
    *   更新 §5 事件接线表：增加 `context_with_system`（并写明 passthrough 例外）；更新 `before_agent_start` 返回值与 `session_compact` 说明。
    *   更新 §6 风险：provider 中段 system 兼容、API 白名单、`context_edit`、冷启动扫描、工具截断边界与推送失败隔离。
    *   更新 §8 契约测试与 §8.1 行为测试清单：推送、去重、name-only、请求期 system 角色映射、Anthropic payload 实验、e2e measurement/fail-soft 与 run-real observation。
    *   更新 §9 实现状态；在 §10 记录本次变更决策、1.9.0 兼容性核验、Anthropic 实验结果、measurement 结果与 observation 结果；更新 §11 原始构想对照为“已实现并结合去重与阈值控制”。
    *   更新契约 #12（就绪与 passthrough）写入显式例外：“passthrough 跳过新推送与 section/skills 修改，但 `context_with_system` 仍对历史自有 `custom_message` 执行请求期 system 角色映射，以维持前缀缓存”。
*   **Rationale**: 项目约定实现与测试变更必须同步设计文档；这是后续评审与维护的权威契约。

#### 22. `./CLAUDE.md`（Modify）

*   **Type / Scope**: 项目指令文档。
*   **Proposed Changes**: 更新项目概述与架构模块列表（`update.ts`、`context_with_system`、`updateFullSkillCount`、推送与去重语义、共享 `renderSkillEntry`、`warnOnceByKey`）；在「必须守住的不变量」加入自动推送侧完整描述与 name-only 去重、基于 `buildSessionProjection()` 的重建、请求期 system 角色映射门控与 passthrough 例外、推送 fail-soft 与系统提示词首部不变；更新测试约定与行为测试场景说明；版本范围保持 `>=1.9.0 <2.0.0`（1.9.0 已核验）。
*   **Rationale**: 保持项目指令与实际实现一致，避免后续会话按过时约束工作。

#### 23. `./CHANGELOG.md`（Modify）

*   **Type / Scope**: 用户可见变更记录。
*   **Proposed Changes**: 新增未发布条目，描述自动 `<system-availability-update>` 推送、完整描述与 name-only 去重、`updateFullSkillCount` 配置项、支持模型的请求期 system 角色映射与回退行为。
*   **Rationale**: 该变更是用户可感知功能与配置扩展，应进入变更日志。

**Phase 5 检查点**：`bun run typecheck`；`bun run test`；复核文档与实现一致；汇总并记录必须通过的本地结果（容器行为 `report.json`、Anthropic 本地 stub JSON、`PI_SKILLS_DEFER_MEASUREMENTS`）到设计文档 §10；条件 opt-in 结果（`run-real` observation、Anthropic live）有则记录，未运行则标注 `not run (opt-in)`，均不阻塞完成。

---

## Verification Plan

*   **Compilation/Build**: `bun run typecheck`（`tsc --noEmit`）退出码 0。
*   **Unit Tests**: `bun run test` 全量 vitest 通过，包含 `test/update.test.ts`、`test/config.test.ts`、`test/render.test.ts`、`test/contract.test.ts`、`test/e2e.test.ts` 与 `test/packaging.test.ts`；运行 `bun run test test/e2e.test.ts -t "measurement"` 获取 `PI_SKILLS_DEFER_MEASUREMENTS <json>` 并记录设计文档 §10。
*   **Behavior Tests**: 构建并运行干净容器行为测试：
    - `podman build -t pi-skills-defer-behavior:local -f test/behavior/Containerfile .`
    - 按 `test/behavior/README.md` 运行容器并检查 `report.json` `ok: true`；新增场景全部通过，双协议 `openai-completions` / `openai-responses` 角色断言、跨轮字节稳定与 `requestBytes` 通过，原有场景不回归。custom 消息负例、`context_edit` 去重与 reload/resume/fork 由 `test/e2e.test.ts` 覆盖。
*   **Anthropic 白名单实验**: 本地 stub 运行 `bun test/behavior/run-anthropic-payload.mjs`（不读取凭据、不联网），检查 JSON 字段与退出码（0 或 1 为实验结论，2 为夹具/脚本错误）；只有 `ok: true` 且 `suggestion: "add-whitelist"` 才在后续变更中把 `anthropic-messages` 加入 `AVAILABILITY_SYSTEM_UPGRADE_APIS` 并补充对应本地 stub 行为场景；否则保持 `custom → user` 并记录设计文档 §10。live opt-in 步骤（仅当 `ANTHROPIC_SECRET_PATH` 设置为挂载的 secret 文件路径时）：脚本复用 `real-proxy.mjs` 的 `authMode: "x-api-key"` 注入真实凭据，记录 HTTP 状态（无 400）、归一化前缀一致与响应 `usage` 缓存字段（若返回），结果记录 §10；不得把密钥写入配置模板、镜像、capture、artifacts 或日志。
*   **Host Version Check**: 已核验 pi 1.9.0、1.9.1 与 1.10.0 的 `context_with_system`、`buildSessionProjection()`、`ProjectedSessionEntry`、`context_edit`、`convertToLlm()`、`parseSkillBlock()` 与 `supportsMidConvoSystemMessages`；peer 范围保持 `>=1.9.0 <2.0.0`，无需修改 `package.json`、契约断言或打包断言。若未来引入新的宿主 API，再对相应版本复核。
*   **Provider Matrix**: 具名清单与记录位置（设计文档 §10）：
    - `openai-completions`：本地 stub 行为测试（system 角色、跨轮稳定、工具循环）；`openai-responses`：本地 stub 行为测试（system/developer 角色、跨轮稳定、工具循环）+ opt-in `run-real.mjs` OpenRouter Responses 冒烟；
    - `anthropic-messages`：独立 `run-anthropic-payload.mjs` 本地 stub + 可选 live opt-in；
    - 其他适配器：不在本设计白名单内。若某适配器出现相邻 user 消息合并/重排或结构失败，记录实际行为并评估将该 API 从白名单排除；结果记录 §10。
*   **Optional Real Provider Smoke**: 运行更新后的 `run-real.mjs` 确认无回归；同时读取 Goal 8 observation（更新字符数、是否调用 `skills_search`、是否直接读取命中技能），将结果记录设计文档 §10；条件 opt-in，不阻塞阶段推进；有授权凭据时记录结果，否则在设计文档 §10 标注 `not run (opt-in)`。
*   **Static Analysis & Linting**: 项目无独立 lint 脚本；以 `tsc --noEmit` 与既有测试断言为准。
*   **Test Coverage Requirement**: 新增纯函数分支（收集、选择、请求期 system 角色映射）全部由 `update.test.ts` 覆盖；渲染精确文本与 golden 由 `render.test.ts` 覆盖；`fail-soft`（推送异常隔离、每会话一次 stderr 诊断与 `session_start` 清理）由 `test/e2e.test.ts` 覆盖；消息插入位置、角色转换、前缀稳定、工具循环与相邻 `user` 消息处理由真实 CLI 行为测试（`run-behavior.mjs`）覆盖；`buildSessionProjection`/`context_edit`、压缩、reload/resume/fork、请求期 system 角色映射与 passthrough 例外由 `test/e2e.test.ts` 与行为测试覆盖；Anthropic 出站格式由独立实验脚本 `run-anthropic-payload.mjs` 覆盖；不用插件 helper 自比。待实验项仅限两项：Anthropic live opt-in 缓存观察（Open Question 1）与 Provider Matrix 的真实适配器相邻 user 消息验证（Open Question 2）；其余验证由本地 stub 与 e2e 完成。

---

## Implementation Record (2026-12-20)

**Status:** Implemented. Phase 1–5 changes are in place; the authoritative design summary lives in `pi-skills-defer-设计.md` §4.8 and §10 第十轮.

### 落地内容

- **新增** `src/update.ts`：`AVAILABILITY_UPDATE_TYPE`、`AVAILABILITY_SYSTEM_UPGRADE_APIS`、`collectSentSkills`、`selectAvailabilityUpdate`、`upgradeAvailabilityMessages`、`supportsSystemUpgrade`；新增 `test/update.test.ts`（20 个用例）；`test/packaging.test.ts` 精确文件 allowlist 加入 `package/src/update.ts`。
- **`src/index.ts`**：`before_agent_start` 在 `messageType === "user"` 轮次评估自动推送（`ensureSearchIndex` + `searchSkills` + `buildSessionProjection()` 去重 + `selectAvailabilityUpdate` + `renderAvailabilityUpdate`，整段 `try/catch` 与 `warnOnceByKey("availability-update-failed", ...)`）；`context_with_system` 仅在 `config.enabled` 时注册，按模型能力把自有 `customType` 消息原地映射为 `role: "system"`（passthrough 下仍映射历史消息）。
- **`src/config.ts` / `src/types.ts`**：新增 `updateFullSkillCount`（默认 `3`，经 `readNonNegativeInt` 解析，有限负数截断为 `0`，非数字/非有限值回退 `3`）。
- **`src/render.ts`**：共享 `renderSkillEntry` 与 `renderAvailabilityUpdate`，内部 `skillsSearchHint(reader)` 由 `buildNotice` 与推送渲染共用；`buildNotice` 输出保持不变。**`src/takeover.ts`**：`renderNameOnlyEntry` 改为委托共享 `renderSkillEntry`，移除 `escapeXml` import，输出逐字节不变。
- **测试与实验设施**：`test/config.test.ts`、`test/render.test.ts`、`test/contract.test.ts`（真实 `convertToLlm` / `renderSystemMessageUpdate` / `ExtensionRunner.emitContext` 对照）、`test/e2e.test.ts`（推送、去重、`context_edit`、压缩、reload/resume/fork、`context_with_system` 与 passthrough 例外、fail-soft、331 技能 + 300 会话条目 measurement）、`test/behavior/stub-provider.mjs`（双协议 + Responses SSE）、`test/behavior/run-behavior.mjs`（38 场景 + `requestBytes`）、`test/behavior/run-anthropic-payload.mjs`（新建）、`test/behavior/real-proxy.mjs`（`authMode`）、`test/behavior/run-real.mjs`（ready 基线 + Goal 8 observation）。
- **文档**：`README.md`、`CLAUDE.md`、`CHANGELOG.md`、`test/README.md`、`test/behavior/README.md` 与前驱设计 `pi-skills-defer-设计.md`（§4.8、§9、§10 第十轮等）。

### 与计划的差异

- `src/takeover.ts` 保留私有 `renderNameOnlyEntry`，但已改为仅委托共享 `renderSkillEntry` 的薄包装（`<skill>` 模板复制已消除，`escapeXml` import 已移除，输出逐字节不变）。
- `src/index.ts` 中 `ensureSearchIndex()` 的单文件读取降级 `try/catch` 当前位于 227–231 行（本文早先引用 214–218 行是撰写时的行号）。

### 验证结果

- 本地：`bun run typecheck` 退出码 0；`bun run test` 17 个测试文件 **390/390** 通过。
- 干净容器行为测试（pi 1.10.0，Podman）：**38/38** 核心场景 + **3/3** strict probes 通过，`report.json` `ok: true`、`maxRequestBytes: 8971`，退出码 0；`requestBytes` 记录每请求原始字节数。
- Anthropic 本地 stub 实验：`bun test/behavior/run-anthropic-payload.mjs` 退出码 0，输出 `{"ok":true,"mode":"stub","protocol":"anthropic-messages","requests":4,"update":{"request1Index":1,"request2Index":1,"normalizedEqual":true,"cacheControlMoved":true},"toolLoopOk":true,"suggestion":"add-whitelist","error":null}`。
- Measurement：`PI_SKILLS_DEFER_MEASUREMENTS` 输出 `skillCount: 331`、`deferredCount: 323`、`sessionEntries: 300` 以及 `coldStartMs`/`warmMs`/`longSessionMs`（机器相关单次观测，详细记录见前驱设计 §10 第十轮；本次复跑 `coldStartMs ≈ 20.4`、`warmMs ≈ 1.0`、`longSessionMs ≈ 1.0`）。
- 条件 opt-in 未运行：`run-real.mjs` 的 Goal 8 observation 与 Anthropic live opt-in 均为 `not run (opt-in)`。
- 生产白名单保持 `openai-completions`、`openai-responses`；`anthropic-messages` 是否加入留待后续变更。
