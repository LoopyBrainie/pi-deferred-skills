# pi-skills-defer：自动技能可用性更新设计草案

*   **Author:** Brra1n0
*   **Status:** Draft
*   **Date:** 2026-12-19
*   **前驱设计:** [pi-skills-defer-设计.md](pi-skills-defer-设计.md)

--------------------------------------------------------------------------------

## Overview

本草案修订现有 pi-skills-defer 设计，回退其中「取消自动 availability-update 通知」的决定（C3），恢复 `<system-availability-update>` 自动推送机制，与现有的 `skills_search` 工具并存。

被延迟（deferred）的技能在系统提示词中只出现名称与位置，不出现描述。单靠模型主动调用 `skills_search`，模型可能在自己没有意识到存在可用技能时根本不发起检索。本草案让插件在每次用户消息或自定义消息进入模型前评估一次相关技能，把命中技能的完整信息（名称、描述、位置）或降级后的 name-only 条目写入一条 `<system-availability-update>` 消息，注入当轮上下文；同时用严格的去重规则保证同一段未压缩上下文中，每个技能的完整描述只发送一次。

关键设计取舍是：撤回已推送的描述并不必要，推送内容留在对话历史中、只增长不撤回是可接受的，因为每条更新消息追加在缓存前缀之后，不改变系统提示词；真正需要控制的是每次推送的触发阈值与完整描述的数量上限。超过完整名额的命中沿用 `<available_skills>` 的 `<skill>` 条目结构，只给名称与位置。

推送消息以 `custom` 角色写入会话并持久化元数据，使去重集合可以在每轮从会话上下文重建，自然覆盖上下文压缩、`/reload`、会话恢复与 fork。对声明支持中段 system 消息且属于已验证协议白名单的模型，再通过 `context_with_system` 钩子把消息在请求期原地映射为 `system` 角色，进一步提升指令层级，同时保持消息位置、顺序与字节稳定，不触发 pi 的系统提示词折叠。

--------------------------------------------------------------------------------

## The Problem

现有设计把 deferred 技能的发现完全交给 `skills_search` 工具，模型必须主动发起工具调用才能看到描述。这一决定（C3）的原始理由是自动推送存在四个问题：上下文只增不减、通知无法真正撤回、多扩展同时返回 message 的合并语义未核验、检索误召回会持续污染上下文。其中第二点与第四点属于可以接受的权衡或被阈值与去重控制的问题，第三点已在 pi 1.9.1 源码核验（`before_agent_start` 收集所有 handler 返回的 message，按顺序全部追加），只有「上下文增长」需要明确约束。

拉取模式的实际问题是漏召回：deferred 技能只有在模型主动调用 `skills_search` 时才会获得描述；如果模型没有意识到某类任务存在对应技能，它不会发起检索，技能等于不可见。模型即使看到 name-only 列表，也只能凭名称猜测是否需要读取文件，无法判断技能内容是否匹配当前任务。

同时，若恢复推送而不做去重，已经出现在 `<available_skills>` 中的 default 技能、已经推送过的 deferred 技能或已经通过 `skills_search` 返回过的技能会在上下文中重复出现完整描述，持续浪费上下文并干扰模型注意力。若不控制每次推送的名额，一次宽泛的用户消息可能把大量 deferred 技能的完整描述一次推入上下文。只有在会话压缩后，旧消息不再保留于模型上下文，才应允许重新发送完整描述。

因此问题可归结为三点：

1. 如何恢复自动推送，使模型在每条消息开始时就能看到与当前任务相关的技能描述，同时保留 `skills_search` 作为主动检索通道？
2. 如何定义并实现「每段未压缩上下文中每个技能的完整信息只出现一次」的去重规则，包括压缩、`/reload`、会话恢复与工具检索结果这些边界？
3. 如何控制推送的触发阈值、每次命中的名额与降级形态，并在不改写系统提示词首部的前提下稳定前缀缓存？

--------------------------------------------------------------------------------

## Goals

1. **恢复自动推送并与主动检索并存**：在 `before_agent_start` 的 `messageType === "user"` 与 `"custom"` 时各评估一次技能索引；用户消息以 `event.prompt` 为查询，自定义消息以其消息文本为查询并跳过本扩展自己的 `customType`。命中结果写入 `<system-availability-update>` 消息；`skills_search` 工具保持注册并继续工作。
2. **完整描述去重不变量**：在同一段未压缩上下文中，每个技能的名称加描述最多出现一次，来源包括 `<available_skills>` 中的 default 技能、本插件曾发送的 `<system-availability-update>` 完整条目，以及 `skills_search` 工具结果中返回过完整描述的技能。上下文压缩后，仍在保留区内的条目继续计数，已被压缩移除的条目不再计数。
3. **去重集合每轮从会话上下文重建**：从 `ctx.sessionManager.buildContextEntries()` 扫描仍留在模型上下文中的本扩展 `custom_message` 条目的 `details`，以及本插件 `skills_search` 的 `toolResult` 记录，并入当前分类中位于 `<available_skills>` 的 default 技能名。`/reload`、resume 与 fork 由当前上下文视图自然决定，不依赖内存状态或持久化去重集合。
4. **可控的触发与名额**：复用 `searchSkills()` 的现行资格与排序（L1 精确触发词与技能名无条件入选，L2 受 `triggerThreshold` 约束，分数降序、同分按名称升序）。每次推送只限制完整描述名额；达到阈值但排在完整名额之外的命中以模仿 `<available_skills>` 结构的 name-only `<skill>` 条目列出（含名称与位置，不含描述），不设总条目上限。name-only 条目可重复出现，后续轮次若进入完整名额可升级为完整描述。
5. **缓存与前缀稳定**：推送消息以 `custom` 消息落盘并追加在用户消息之后，不改动系统提示词 section；仅在 `ctx.model.compat.supportsMidConvoSystemMessages === true` 且 `ctx.model.api` 处于已验证白名单（初始 `openai-completions`、`openai-responses`）时，经 `context_with_system` 把本插件自有 `customType` 的消息按原索引原地映射为 `role: "system"`；其余模型保持 `custom` 经 `convertToLlm` 转 `user` 文本。历史更新消息的索引与字节在后续轮次保持不变，不触发 pi 将中段 system 消息折叠进首条系统提示词的路径。
6. **保留现有设计不变量**：档位仍在 epoch 边界重算，section 归属规则、并发持久化与锁归属、usage 统计路径规范化、fail-soft、就绪与 passthrough、输出通道（诊断走 stderr）、`/skills` 命令与交互行为均不因本变更退化。

--------------------------------------------------------------------------------

## Non-Goals

- 不修改 pi 本体，不依赖 pi 提供 `<system-availability-update>` 原生机制（已核验 pi 中不存在同名标签或机制）。
- 不通过修改 `systemPromptOptions.sections` 生成中段 system 更新来投递推送内容；该路径在默认不支持中段 system 消息的模型上会被折叠进首条系统提示词并产生包装文案，明确排除。
- 不实现已推送描述的撤回、过期（TTL）或「新通知取代旧通知」语义；接受推送内容随对话历史累积。
- 不实现负反馈降权（「推送后未被读取」不据此降低技能分数）。
- 不设 name-only 条目总数上限，不实现基于 `ctx.model.contextWindow` 的 token 预算截断。
- 不改变 `searchSkills()` 的打分公式、L1 豁免规则或 `triggerThreshold` 默认值，也不为推送新增独立阈值配置。
- 不把去重集合持久化到 `data.json`，不按 session id 维护跨进程状态。
- 不把 `context_with_system` 的 system 角色升级扩展到未通过出站 payload 与跨轮缓存实验的 API（`anthropic-messages` 待实验决定）。
- 不改变 default/deferred 档位分类规则、pin 语义、`/skills` 命令与 TUI/RPC 交互行为。
- 不构建通用的多扩展消息合并机制；推送消息只使用本扩展自己的 `customType`。

--------------------------------------------------------------------------------

## Open Questions

*   **Question 1**: peer 下界 `>=1.9.0` 是否包含 `context_with_system` 钩子尚未用 1.9.0 源码核验（1.9.1 与 1.10.0 已确认存在）；实现阶段需核验 1.9.0，若缺失则上调 peer 下界。
*   **Question 2**: `anthropic-messages` 是否加入 system 角色升级白名单，取决于出站 payload 与跨轮缓存一致性实验结果；实验前保持走 `custom → user`。

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

### 总体结构与数据流

本变更由一个新增的纯逻辑模块 `src/update.ts` 与 `src/index.ts` 中的事件接线组成；`search.ts` 的打分与资格逻辑、`catalog.ts` 的分类逻辑、`apply.ts` 的 section 决策保持不变。

```text
before_agent_start (每 run 一次；messageType = user | custom)
  │
  ├─ [既有] 就绪检查 / passthrough / epoch 与指纹判定 / 档位分类
  ├─ [既有] /skill: 展开块使用计数
  ├─ [既有] applyCatalog → 过滤 options.skills、写 deferred section
  ├─ [新增] 推送资格与查询文本
  │     ├─ 排除 forceSystemPrompt、无读取工具、无 deferred 技能
  │     ├─ user：parseSkillBlock(event.prompt) 成功则跳过；否则 query = event.prompt
  │     └─ custom：customType 为本插件常量则跳过；否则 query = 消息文本块拼接
  │             query 截断到 config.queryMaxChars，空白则跳过
  ├─ [新增] sentFull = collectSentFullSkills(
  │             ctx.sessionManager.buildContextEntries(),
  │             tiers.defaultNames)
  ├─ [新增] hits = searchSkills(index, query, index.entries.size, config.triggerThreshold)
  ├─ [新增] { full, nameOnly } = selectAvailabilityUpdate(hits, sentFull, config.updateFullSkillCount)
  └─ 若 full 或 nameOnly 非空：
         return { message: {
           customType: "pi-skills-defer-availability",
           content: renderAvailabilityUpdate(full, nameOnly, reader),
           display: false,
           details: { full: [names], nameOnly: [names] },
         } }
        pi 将该 custom 消息追加到用户消息之后并写入会话 custom_message 条目

context_with_system (每次 LLM 请求前；在 context handlers 与系统恢复之后)
  │
  ├─ ctx.model?.compat?.supportsMidConvoSystemMessages === true
  │  且 ctx.model.api ∈ AVAILABILITY_SYSTEM_UPGRADE_APIS
  │  （初始仅 "openai-completions"、"openai-responses"）
  └─ 将 event.messages 中 role === "custom"、customType === "pi-skills-defer-availability"、
     content 为字符串的消息按原索引替换为 { role: "system", content, timestamp }；
     其它消息对象原样保留；无匹配或模型不符合条件时返回 undefined
     → 后续 convertToLlm() 对 system 保持 system，对未升级的 custom 转成 user 文本
```

顺序依据（pi 1.9.1 / 1.10.0 源码）：`before_agent_start` 返回的 message 以 `role: "custom"` 追加在触发消息之后；请求构造时先执行 `transformContext`（其中先跑所有 `context`，再跑所有 `context_with_system`），再执行 `convertToLlm()` 与 provider 适配器。因此 `context_with_system` 映射发生在 provider 转换之前，映射后的 `system` 消息不被 `convertToLlm` 降级，也不会进入 `restoreSystemMessages()` 的折叠路径。

### 新模块 `src/update.ts`

纯函数模块，不持有会话状态，便于独立单测：

| 导出项 | 职责 | 关键规则 |
|---|---|---|
| `AVAILABILITY_UPDATE_TYPE` | 本插件推送消息的 `customType` 常量 | 值固定为 `pi-skills-defer-availability`；落盘与请求期识别共用 |
| `AVAILABILITY_SYSTEM_UPGRADE_APIS` | system 角色升级的 API 白名单 | 初始 `Set(["openai-completions", "openai-responses"])`；`anthropic-messages` 实验通过前不在其中 |
| `collectSentFullSkills(entries, defaultNames)` | 从上下文条目重建「已发送完整描述」技能名集合 | 见下方细则；返回 `Set<string>` |
| `selectAvailabilityUpdate(hits, sentFull, fullLimit)` | 去重后分配完整名额与 name-only | 过滤 `sentFull` 后，按 `hits` 既定顺序前 `fullLimit` 个为 `full`，其余为 `nameOnly`；不限制 nameOnly 数量；`fullLimit` 为 0 时全部 name-only |
| `renderAvailabilityUpdate(full, nameOnly, reader)` | 生成 `<system-availability-update>` 文本 | 结构见下方格式规范；所有文本经 `escapeXml` 转义 |
| `upgradeAvailabilityMessages(messages, eligible)` | 请求期 1:1 角色映射 | 不合条件或没有匹配时返回 `undefined`；匹配时返回新数组，仅替换本插件 custom 消息 |

**`collectSentFullSkills` 细则**

1. 扫描 `ctx.sessionManager.buildContextEntries()` 返回的条目——这是 pi 计算的「当前仍在模型上下文中」的投影，压缩前的历史自动消失，压缩保留区（`firstKeptEntryId` 之后）仍在其中。
2. `type === "custom_message"` 且 `customType === AVAILABILITY_UPDATE_TYPE`：读取 `details.full` 中字符串数组的名字加入集合；`details` 缺失或形状不符时忽略。
3. `type === "message"` 且 `message.role === "toolResult"`、`toolName === "skills_search"`、`isError === false`：读取 `message.details.hits` 中每个 `hit.name`（字符串）加入集合。现有 `skills_search` 工具的 `details` 已是 `{ hits: SearchHit[] }`，无需改动工具返回形状；`noHits` 的空数组无影响。
4. `context_edit` 条目：先收集 `replacement === null` 的 `targetId` 集合，扫描时跳过这些被移除目标的条目；`replacement` 非空时保留目标条目计数（元数据未变）。
5. 并入 `defaultNames`：当前分类中位于 `<available_skills>` 的 default 技能本轮必然发送完整描述，视为已发送；takeover 模式下 default 技能同样以完整条目出现在合并块中。
6. 不读取或修改任何内存 dedupe 状态，也不写盘。

**`selectAvailabilityUpdate` 细则**

- 入参 `hits` 是 `searchSkills()` 按分数降序、同分名称升序的完整命中列表；调用方以 `index.entries.size` 作为 limit 拿到全部达到阈值的 deferred 命中（不受 `maxSearchResults` 截断）。
- 先排除 `sentFull` 中的名字，再分配完整名额。这样已推送过的技能不会占用完整名额，后续排序靠前的未发送技能可以补位。
- `nameOnly` 允许在后续轮次重复出现，也可以在后续进入完整名额后被升级为完整描述（发送完整后其名字进入 `sentFull`，此后不再出现）。
- 两者都为空时不生成消息。

**`renderAvailabilityUpdate` 格式规范**

```text
<system-availability-update>
<notice>
  <skill>
    <name>…</name>
    <description>…</description>
    <location>…</location>
  </skill>
  <skill>
    <name>…</name>
    <location>…</location>
  </skill>
</system-availability-update>
```

- 条目缩进与标签结构逐字模仿 pi 的 `<available_skills>`：完整条目含 `<name>`、`<description>`、`<location>`；name-only 条目为同标签省略 `<description>`，保留 `<name>` 与 `<location>`。
- `<notice>` 按 `reader`（`read` / `bash` / `indirect`）镜像 pi 的加载提示句（复用 `render.ts` 的 `LOAD_HINT`，导出该映射或等价 helper），按是否包含 name-only 条目二选一：
  - 存在 name-only 条目：`Some deferred skills match the current message. Entries without a description are listed by name only; use the skills_search tool to see what a skill does, then <LOAD_HINT>`。
  - 仅有完整条目：`The following deferred skills match the current message; <LOAD_HINT>`。
- 所有 name / description / location 经 `escapeXml` 转义；不截断 description（与 pi `formatSkillsForPrompt` 一致）。
- 无读取工具（`reader === undefined`）时不生成消息，镜像 pi 无读取工具时不渲染技能块的语义。

**`upgradeAvailabilityMessages` 细则**

- 输入判定：`eligible = model !== undefined && model.compat?.supportsMidConvoSystemMessages === true && AVAILABILITY_SYSTEM_UPGRADE_APIS.has(model.api)`；以结构类型检查读取 `compat`，缺失时视为不支持。
- 仅映射 `role === "custom"`、`customType === AVAILABILITY_UPDATE_TYPE` 且 `content` 为字符串的消息；构造 `{ role: "system", content, timestamp }` 替换原对象，其余字段（`display`、`details`、`customType`）不进入 system 消息。
- 其它 `customType` 的 custom 消息、system、user、assistant、toolResult 全部原样传递；首条 system 消息永不改动。
- 没有任何匹配时返回 `undefined`，让 `before_agent_start` 之后的请求路径保持原样；有匹配时返回新的 `messages` 数组。

### `src/index.ts` 接线

**`before_agent_start` 推送**

- 位置：在既有的就绪/passthrough 检查、epoch 分类、`/skill:` 使用识别与 `applyCatalog` 之后、handler 返回之前。
- 跳过条件（任一成立不推送）：`config.enabled` 为假或已 passthrough（既有提前返回已覆盖）；`options.forceSystemPrompt !== undefined`（与既有渲染跳过保持一致）；`reader === undefined`；`event.messageType === "user"` 且 `parseSkillBlock(event.prompt)` 解析成功（显式加载技能，不追加推送）；`event.messageType === "custom"` 且 `event.message.customType === AVAILABILITY_UPDATE_TYPE`（防止本插件消息触发新推送）；查询文本去空白后为空。takeover 与 separate 模式都推送，使用同一 `reader`。
- 查询文本：user 取 `event.prompt`；custom 取 `event.message.content` 中的文本块拼接（字符串内容直接使用，数组内容过滤 `type === "text"` 以换行连接）；截断到 `config.queryMaxChars`。
- 调用 `ensureSearchIndex()` 确保基于当前 epoch 分类的 deferred 索引可用；通过 `searchSkills(index, query, index.entries.size, config.triggerThreshold)` 取得全部达到阈值的命中。
- 从 `ctx.sessionManager.buildContextEntries()` + `tiers.defaultNames` 重建 `sentFull`，调用 `selectAvailabilityUpdate`。
- 有结果时返回 `{ message: { customType, content, display: false, details } }`；无结果返回 `undefined`（不改变现有返回行为）。
- `details` 形状固定为 `{ full: string[], nameOnly: string[] }`，仅保存技能名，供去重重建与测试断言；`display: false` 使更新不占据 TUI 对话显示。

**`context_with_system` handler**

- 在扩展工厂中注册：`pi.on("context_with_system", (event, ctx) => ...)`；`config.enabled` 为假时不注册。
- 从 `ctx.model` 计算 `eligible`（严格布尔真值 + API 白名单），调用 `upgradeAvailabilityMessages(event.messages, eligible)`；返回 `{ messages }` 或 `undefined`。
- 该 handler 不读写会话存储、不修改系统提示词选项、不依赖 passthrough/epoch 状态：历史 `custom_message` 条目仍按当前模型能力决定请求期角色；模型切换时按新模型重新判断。
- 依赖 `ctx.model` 的 `compat` 字段做运行时结构检查，不直接假定任意 API 的 `compat` 类型都暴露该字段。

**现有工具与事件**

- `skills_search` 工具：保持注册条件与执行逻辑不变；`details: { hits }` 现有形状已满足去重读取需求。仅补充测试确认工具结果条目持久化后带 `toolName`、`isError: false` 与 `details.hits`。
- `session_start` / `session_compact` / `session_shutdown`：无需新增内存去重状态；`session_compact` 既有 `epochDirty = true` 与索引清理保留；去重集合每轮重建自动反映压缩。
- `tool_result` / 使用统计 / 持久化 / 命令 / UI：不改动。

### `src/config.ts` 与 `src/types.ts`

- `Config` 新增 `updateFullSkillCount: number`：单次 `<system-availability-update>` 中完整描述条目的名额上限，非负整数，默认 `3`（允许 `0`：所有达到阈值的未发送命中均降级为 name-only）。解析用现有 `readNonNegativeInt`，非法或缺失回退默认值。
- `DEFAULT_CONFIG` 增加该默认值；`resolveConfig()` 返回该字段。
- `config.json` 示例、README 配置表与设计文档 §4.7 同步该字段及默认值。

### 与现有不变量的关系

| 既有不变量 | 本变更的保持方式 |
|---|---|
| 缓存 epoch 与 section 字节稳定 | 不修改 `sections` 状态；更新消息是追加的 custom 消息，位于缓存前缀之后；`context_with_system` 只改自有消息的角色，不改首条 system 消息与索引 |
| section 归属与 takeover | `apply.ts` / `render.ts` / `takeover.ts` 逻辑不变；`render.ts` 仅可能导出 `LOAD_HINT` |
| 并发持久化 | 去重不写 `data.json`，不引入新锁或增量字段；既有 store 写入路径不变 |
| 使用计数 | 不变；`/skill:` 展开仍计入 usage，只是跳过该轮推送 |
| 输出通道 | 推送不写 stdout/stderr；不改 `/skills` 输出 |
| fail-soft / passthrough / 就绪 | passthrough 时 `before_agent_start` 提前返回，不推送；未就绪不写消息；`context_with_system` 仅处理已有自有消息，出错由 pi 捕获但不影响请求（映射函数自身不抛异常，非法数据跳过） |
| 列表与状态读取 | 不涉及命令与 UI 状态 |

### 关键边界与决策记录

- **截断描述的工具结果**：`skills_search` 返回的描述超过 1024 字符时仍按完整描述计入 `sentFull`（模型已看到名称与描述文本，避免重复推送）。
- **`context_edit`**：删除目标的条目不再计为已发送；内容替换保留条目计数。
- **压缩保留区**：`buildContextEntries()` 保留的旧更新消息仍计为已发送；被压缩掉的更新消息不再计数，下一轮可重新发送完整描述。
- **`/reload`、resume、fork**：去重仅来自当前上下文的 session 条目，无需持久化；fork 继承其分支历史，行为与当前上下文一致。
- **无匹配或全部已发送**：不返回 message，不写会话条目。
- **name-only 名额**：不设总数上限；重复发送与后续升级是已确认行为。
- **白名单演进**：每验证通过一个 API 协议才加入 `AVAILABILITY_SYSTEM_UPGRADE_APIS`；`anthropic-messages` 需完成跨轮 payload 与缓存实验（含 `cache_control` 位置差异的单独核对）。

--------------------------------------------------------------------------------

## Alternatives Considered

以下备选方案均在本次范围澄清中提出并逐项比较，未保留为最终设计。

### Alternative A: 维持现行 C3 的纯拉取模式

*   **Pros**: `skills_search` 的结果落在 tool result 中，天然有界；不向对话历史追加描述文本；模型自主决定何时检索。
*   **Cons**: 模型只有在意识到「可能存在技能」时才会调用工具；deferred 技能在系统提示词中只有名称与位置，无法判断内容是否匹配任务，漏召回直接导致技能不可见。
*   **Reason for Rejection**: Rejected by author: 自动推送的漏召回问题比上下文增长更严重；上下文增长可通过阈值与去重控制，撤回已推送描述并非必要。

### Alternative B: 纯自动推送并移除 `skills_search` 工具

*   **Pros**: 只保留一个发现通道；工具列表与 prompt snippet 更小；配置与测试矩阵更简单。
*   **Cons**: 阈值误判或 `triggerThreshold` 偏保守时，模型没有任何主动检索的逃生口，只能凭 name-only 列表猜测并直接读取文件。
*   **Reason for Rejection**: Rejected by author: 选择让自动推送与 `skills_search` 并存，保留漏召回时的主动检索路径。

### Alternative C: 通过 `systemPromptOptions.sections` 借道 pi 的 system update 文本

*   **Pros**: 不需要自定义消息通道即可让模型看到更新内容；使用 pi 已有的事件与持久化路径。
*   **Cons**: section 是持久状态补丁而非一次性消息，推送后需下一轮写 `null` 清理；对 `supportsMidConvoSystemMessages` 为默认 `false` 的模型，pi 通过 `collapseSystemMessages()` 将其折叠进首条 system prompt，每次推送与清理都改写系统前缀；模型看到的是 `Updated system prompt section "..."` 包装文案，且该文案明确为 request-time 可变；折叠模式下旧内容被覆盖后无法从上下文重建已发送集合。
*   **Reason for Rejection**: Rejected by author: 破坏前缀缓存稳定与去重不变量，并引入 provider 折叠差异和跨版本包装文案依赖。

### Alternative D: 只用 `custom` 角色消息，不升级为 `system` 角色

*   **Pros**: 实现最小、路径单一；`convertToLlm` 将 custom 转为 user 文本，所有 provider 兼容；前缀缓存稳定。
*   **Cons**: 模型看到的是 user 角色消息，指令层级低于 system prompt；标签文本的遵从强度有限。
*   **Reason for Rejection**: Rejected by author: 在已验证模型上可通过 `context_with_system` 原地映射获得真正的 `system` 角色，同时不破坏缓存与前缀；保留 user 通道作为回退即可兼顾两者。

### Alternative E: 按 compat flag 放行所有 API 的 system 角色升级（不设白名单）

*   **Pros**: 只要模型声明 `supportsMidConvoSystemMessages === true` 就获得 system 角色；无需维护协议清单。
*   **Cons**: 自定义 `models.json` 或未测试的适配器可能错误声明该 flag，后端对中段/尾部 system 消息重排、折叠或直接返回 400；误放行代价是打断对话或静默破坏缓存。
*   **Reason for Rejection**: Rejected by author: 误放行与保守回退的代价高度不对称；采用 compat flag + 已验证 API 白名单，未验证协议回退 `custom → user` 功能不损且缓存稳定。

### Alternative F: 仅内存 Set 跟踪已发送集合，或在 `data.json` 持久化

*   **Pros**: 内存 Set 实现最简单；`data.json` 方案可跨进程重启复用。
*   **Cons**: 内存 Set 在 `/reload`、resume、fork 后重置，而会话历史中的更新消息仍在，会重复发送完整描述；压缩保留区（`firstKeptEntryId` 之后）的旧消息在清空后也会重复。`data.json` 需按 session id 管理、处理分支与 fork 继承、多会话并发合并与过期清理，复杂度最高且仍可能与当前上下文视图不一致。
*   **Reason for Rejection**: Rejected by author: 每轮从 `buildContextEntries()` 与会话条目重建去重集合，无需持久化即可覆盖压缩、`/reload`、resume 与 fork。

### Alternative G: `skills_search` 工具结果不计入推送去重

*   **Pros**: 两个通道职责分离；搜索完全由模型主动发起，不参与推送元数据协议。
*   **Cons**: 模型主动搜索某技能后，后续 user message 命中同一技能时推送会再次给出完整描述，同一段上下文中重复出现完整信息。
*   **Reason for Rejection**: Rejected by author: 工具结果通过现有 `details.hits` 计入推送去重，搜索本身不过滤已推送技能，避免重复描述。

### Alternative H: 同时去重 name-only，或限制 name-only 总条目数 / 使用 token 预算

*   **Pros**: 去重 name-only 可减少重复列名；总数上限给出确定的上下文上界；token 预算可自适应模型窗口。
*   **Cons**: 去重 name-only 需要第二份状态并可能使技能永久停留在 name-only；总数上限会丢弃达到阈值的命中；token 预算实现与测试复杂，且预算本身仍需配置。
*   **Reason for Rejection**: Rejected by author: 只对完整描述去重，name-only 可重复并可在后续进入完整名额时升级；只限制完整名额，不设总条目上限，也不引入 token 预算。

### Alternative I: 仅 user message 触发，或增加额外触发时机

*   **Pros**: 仅 user 触发行为最可预测、不会受其它扩展消息影响；额外时机（压缩完成、pin 变更、搜索返回后）覆盖面更广。
*   **Cons**: 仅 user 触发会让纯 custom 消息驱动的 run 得不到推送；额外触发时机增加消息数量、上下文占用与测试分支，并可能与压缩后 epoch 变化耦合。
*   **Reason for Rejection**: Rejected by author: user 与 custom 消息都触发（跳过本插件自己的 `customType` 防自激），不增加压缩、pin 变更或搜索返回后的额外触发。

### Alternative J: 推送使用独立阈值或要求所有命中受 `triggerThreshold` 约束

*   **Pros**: 独立阈值可单独调紧推送而不影响搜索；取消 L1 豁免可让阈值统一控制所有命中。
*   **Cons**: 独立阈值增加配置项、文档与测试维度，且与搜索资格分叉；取消 L1 豁免改变现行搜索契约（触发词与技能名精确命中本来应无条件入选）。
*   **Reason for Rejection**: Rejected by author: 推送完全复用 `searchSkills()` 的资格与排序（L1 触发词/技能名无条件入选，L2 ≥ `triggerThreshold`）。

--------------------------------------------------------------------------------

## Detailed Implementation Plan

实现按「纯模块 → 配置类型 → 事件接线 → 测试 → 文档同步」顺序推进；所有改动列在下面这一个清单中。前提检查：核验 pi 1.9.0 是否包含 `context_with_system` 钩子（1.9.1 与 1.10.0 已确认存在）；若 1.9.0 缺失，将 `package.json` 的 peer 下界上调至 `>=1.9.1 <2.0.0` 并同步 `./test/packaging.test.ts`、`./README.md` 与设计文档中的版本声明，否则保持 `>=1.9.0 <2.0.0`。

### 新建文件

#### 1. `./src/update.ts`（Create）

*   **Type / Scope**: TypeScript 纯逻辑模块（零 I/O、零会话状态、零外部依赖）。
*   **Proposed Changes**:
    *   导出常量 `AVAILABILITY_UPDATE_TYPE = "pi-skills-defer-availability"` 与 `AVAILABILITY_SYSTEM_UPGRADE_APIS`（初始为 `openai-completions`、`openai-responses` 的只读集合）。
    *   定义推送元数据形状 `{ full: string[]; nameOnly: string[] }` 与最小化的上下文条目/消息结构类型（不依赖 pi 内部模块的运行期对象，只描述 `type`、`customType`、`details`、`message` 等字段），使单测可直接构造输入。
    *   `collectSentFullSkills(entries, defaultNames)`：按 Technical Plan 的 6 条规则收集已发送完整描述的技能名集合；处理 `custom_message` 自有 `details.full`、非错误 `skills_search` 的 `toolResult.details.hits`、`context_edit` 删除目标排除，并并入 `defaultNames`；对缺失或形状错误的 `details` 静默忽略。
    *   `selectAvailabilityUpdate(hits, sentFull, fullLimit)`：输入 `SearchHit[]` 与去重集合，返回 `{ full: SearchHit[]; nameOnly: SearchHit[] }`；先过滤 `sentFull`，再按原顺序切分前 `fullLimit` 个为完整、其余为 name-only；`fullLimit` 为负按 0 处理。
    *   `renderAvailabilityUpdate(full, nameOnly, reader)`：按 Technical Plan 的格式规范输出根标签 `<system-availability-update>`、二选一 notice 与 `<skill>` 条目；复用 `./src/render.ts` 的 `escapeXml` 与 `LOAD_HINT`（或导出 helper）；name-only 条目省略 `<description>`。
    *   `upgradeAvailabilityMessages(messages, eligible)`：`eligible` 为假或没有匹配时返回 `undefined`；否则返回新数组，仅把 `role === "custom"`、`customType === AVAILABILITY_UPDATE_TYPE`、`content` 为字符串的消息替换为 `{ role: "system", content, timestamp }`，其它对象原样传递。
    *   导出判定 helper `supportsSystemUpgrade(model)`：对 `model` 做结构检查，要求 `model.compat.supportsMidConvoSystemMessages === true` 且 `model.api` 在 `AVAILABILITY_SYSTEM_UPGRADE_APIS` 中，缺失字段返回 `false`。
*   **Rationale**: 把去重、名额分配、渲染与请求期角色升级集中在一个无状态纯模块，便于按契约测试覆盖并避免把分支逻辑散落进事件处理器；同时为后续逐个协议加入白名单提供单一修改点。

#### 2. `./test/update.test.ts`（Create）

*   **Type / Scope**: Vitest 单元测试。
*   **Proposed Changes**: 覆盖以下用例组：
    *   `collectSentFullSkills`：自有 `custom_message.details.full` 收集；`details` 缺失/非数组/含非字符串时忽略；非自有 `customType` 不收集；`skills_search` 成功与失败 `toolResult` 区分（`isError: true` 不收集）；多个工具结果合并；`context_edit` 删除目标不计入、内容替换保留；`defaultNames` 并入；不修改输入条目。
    *   `selectAvailabilityUpdate`：先去重后分配名额（已发送靠前技能不占完整名额、后续技能补位）；`fullLimit` 为 0、大于命中数、负数；name-only 顺序保持；全部已发送返回空。
    *   `renderAvailabilityUpdate`：完整条目与 name-only 条目的精确文本（read/bash/indirect 三种 notice）；XML 元字符转义；仅有完整条目与含 name-only 两种 notice 变体；无条目时不渲染（由调用方保证）。
    *   `upgradeAvailabilityMessages` 与 `supportsSystemUpgrade`：兼容模型 + 白名单 API 映射；非白名单 API、compat 缺失/false、`model` 为 undefined 时不映射；其它 `customType`、非字符串内容、system/user/assistant/toolResult 原样保留；首条 system 消息引用不变；无匹配返回 `undefined`；重复调用幂等。
*   **Rationale**: 新模块是消息文本、去重语义与角色升级的唯一产生点；精确文本与去重边界全部在无依赖环境中锁定，避免行为测试失败时无法定位。

#### 3. `./test/behavior/extensions/custom-trigger.ts`（Create）

*   **Type / Scope**: 行为测试辅助 pi 扩展（通过 `--extension` 加载）。
*   **Proposed Changes**: 提供一个显式的触发入口（例如在 RPC 模式由测试调用命令，或首次空闲时经 `pi.sendMessage(..., { triggerTurn: true })` 发送一条带唯一标记的自定义消息），支持参数化 `customType` 与消息文本：用于验证 `messageType === "custom"` 触发推送，以及发送本插件 `AVAILABILITY_UPDATE_TYPE` 的自定义消息时不会再次触发推送（防自激）。
*   **Rationale**: 真实 CLI 下只有该钩子能产生 `before_agent_start` 的 `custom` 分支；现有 `force-prompt.ts` / `foreign-skills.ts` 不覆盖该路径。

#### 4. `./test/behavior/run-anthropic-payload.mjs`（Create）

*   **Type / Scope**: 独立实验脚本（干净容器或本机可运行，不进入默认行为场景）。
*   **Proposed Changes**: 用本地 Anthropic-compatible HTTP stub（捕获原始请求体并返回最小 SSE 响应）驱动两轮对话：第 k 轮请求含 `[user_k, system_update_k]`（更新消息位于末尾、尚无 assistant），第 k+1 轮请求含 `[user_k, system_update_k, assistant_k, user_{k+1}]`。断言：
    *   归一化去掉 `cache_control` 后，`system_update_k` 在两轮消息中的位置、结构、顺序与字节完全一致；
    *   单独记录 `cache_control` 挂载位置差异（第 k 轮挂在 `system_update_k` 末块，第 k+1 轮移到 `user_{k+1}`）；
    *   工具调用续跑请求不出现结构错误；输出机器可读结果（包含是否建议把 `anthropic-messages` 加入白名单）。若前缀存在内容级差异则报告失败并保持白名单不含该协议；缓存命中需真实 provider 的 opt-in 冒烟另行记录。
*   **Rationale**: 决定 `anthropic-messages` 是否进入 system 角色升级白名单需要真实出站 payload 证据；把假设验证做成可重复脚本，而不是凭源码推断。

### 修改文件

#### 5. `./src/render.ts`（Modify）

*   **Type / Scope**: TypeScript 纯渲染模块。
*   **Proposed Changes**: 把内部 `LOAD_HINT` 映射导出（或导出 `loadHint(reader: FileReadTool): string`），供 `update.ts` 的 notice 复用 pi 第二行加载语的三种变体；不改变现有 `buildNotice`、`renderDeferredSection` 输出。
*   **Rationale**: 推送 notice 的加载句必须与 pi 自身措辞逐字一致；复用单一来源避免两处文案漂移。

#### 6. `./src/types.ts`（Modify）

*   **Type / Scope**: 共享类型定义。
*   **Proposed Changes**: 在 `Config` 中增加 `updateFullSkillCount: number`，注释说明「单次 `<system-availability-update>` 的完整描述名额上限，0 表示全部命中降级为 name-only」。
*   **Rationale**: `resolveConfig`、`index.ts` 与配置测试都通过 `Config` 共享字段类型。

#### 7. `./src/config.ts`（Modify）

*   **Type / Scope**: 配置默认值与解析。
*   **Proposed Changes**: `DEFAULT_CONFIG` 增加 `updateFullSkillCount: 3`；`resolveConfig()` 使用现有 `readNonNegativeInt(record.updateFullSkillCount, DEFAULT_CONFIG.updateFullSkillCount)` 解析，负数、非数或非有限值回退默认值，小数截断，0 合法。
*   **Rationale**: 配置字段需与现有 fail-soft 解析风格一致，避免损坏配置破坏会话。

#### 8. `./src/index.ts`（Modify）

*   **Type / Scope**: 扩展入口与事件编排器。
*   **Proposed Changes**:
    *   导入 `./update.ts` 的常量与函数。
    *   在 `before_agent_start` 末尾（完成 `applyCatalog` 与 options 写回之后）计算推送：复用已解析的 `block` 判断显式 `/skill:` 消息；按 Technical Plan 的条件跳过（`forceSystemPrompt`、无 reader、自定义消息为本插件 `customType`、空查询）；提取 user/custom 查询文本并截断到 `config.queryMaxChars`；调用 `ensureSearchIndex()` 与 `searchSkills(index, query, index.entries.size, config.triggerThreshold)` 取得全部达到阈值的命中；用 `ctx.sessionManager.buildContextEntries()` 与 `tiers.defaultNames` 重建 `sentFull`；调用 `selectAvailabilityUpdate()` 与 `renderAvailabilityUpdate()`；有结果时返回 `{ message: { customType, content, display: false, details } }`，否则维持当前返回。
    *   注册 `context_with_system` 事件处理器（仅在 `config.enabled` 时注册）：读取 `ctx.model`，用 `supportsSystemUpgrade(model)` 判断资格，调用 `upgradeAvailabilityMessages(event.messages, eligible)`，仅在返回数组时返回 `{ messages }`，否则返回 `undefined`。
    *   保留 `skills_search` 工具注册条件与执行逻辑不变；不新增面板状态、不修改事件续跑逻辑。
*   **Rationale**: 所有会话级事件状态仍集中于 `index.ts`；推送严格与档位/就绪/passthrough 生命周期一致；请求期角色升级不接触系统提示词选项，保持既有的 section 与缓存不变量。

#### 9. `./test/config.test.ts`（Modify）

*   **Type / Scope**: Vitest 配置测试。
*   **Proposed Changes**: 断言默认配置含 `updateFullSkillCount: 3`；合法非负整数与 0 生效；负值/字符串/NaN/Infinity 回退默认值；浮点截断；`resolveConfig` 返回字段与版本不符时整体回退行为不受影响。
*   **Rationale**: 新配置字段需要与其余字段同等的 fail-soft 覆盖。

#### 10. `./test/contract.test.ts`（Modify）

*   **Type / Scope**: 对照式契约测试（直接导入 pi 真实模块）。
*   **Proposed Changes**: 增加对照断言：
    *   使用 pi 的 `convertToLlm()`：未升级的 `custom` 消息转为 `role: "user"` 文本块；经 `upgradeAvailabilityMessages` 映射的 `system` 消息保持 `role: "system"` 且 content 不变。
    *   对照 `pi-ai` 的 `renderSystemMessageUpdate()`：只有 content 的 system 消息渲染为原始文本，不出现 `Updated system prompt section` 包装；带 `sections` 的消息才出现包装（确认我们不走 section 路径）。
    *   对照 pi `ExtensionRunner.emitContext()`：先运行一个修改消息的 `context` handler 再运行本插件 handler，验证首条 system 消息的 prompt/tool 状态不被我们的映射污染，我们的自有消息仍被映射为 system。
    *   原有 default 原生 section 与 pi `buildSystemPromptSections` 的逐字节断言保持通过（推送不影响系统前缀）。
*   **Rationale**: 角色映射与系统前缀稳定性依赖 pi 自身的转换语义；必须用 pi 的真实转换函数对照，避免自证式测试掩盖链路错误。

#### 11. `./test/e2e.test.ts`（Modify）

*   **Type / Scope**: 真实 pi 扩展加载器与事件生命周期测试。
*   **Proposed Changes**:
    *   扩展 Harness 的 `ExtensionRunner` 绑定（补齐 `contextActions.getModel` 等上下文动作）以提供带 `api`/`compat` 的合成模型；需要时向 `SessionManager.inMemory()` 追加 `custom_message` 与 `toolResult` 条目。
    *   新增用例：user 消息触发推送并返回带正确 `customType`/`display`/`details` 的消息；第二轮相同内容不重复完整描述（从会话条目重建去重）；`skills_search` 成功的 `toolResult` 抑制后续推送；`name-only` 重复与升级；`fullLimit = 0` 与名额溢出；压缩后（追加 compaction 条目并触发 `session_compact`）重新允许推送；显式 `/skill:` 块跳过推送；custom 消息触发与自有 `customType` 跳过；`enabled:false`、passthrough、`forceSystemPrompt`、无读取工具不推送。
    *   通过 `runner.emitContext()` 调用 `context_with_system`：白名单 API + compat true 映射为 system；compat false 或非白名单 API 不映射；其它扩展的 custom 消息不被改动；首条 system 消息保持在索引 0。
*   **Rationale**: 验证 jiti 加载后的真实事件接线、SessionManager 投影与 pi 事件顺序，覆盖纯单测无法捕获的宿主交互。

#### 12. `./test/behavior/run-behavior.mjs`（Modify）

*   **Type / Scope**: 干净容器真实 CLI 行为测试驱动。
*   **Proposed Changes**: 增加本地 stub 场景（每次 CLI 调用独立捕获请求体，断言以原始请求体为真值）：
    *   推送与顺序：user 消息后紧跟 `<system-availability-update>` 文本，完整条目含 description/location，name-only 条目缺 description，XML 转义正确；无匹配时不出现该消息。
    *   去重与边界：default 技能不出现在推送中；第二轮不重复完整描述；`skills_search` 返回的技能不再被推送完整描述；name-only 跨轮重复、进入完整名额后升级；压缩后旧推送消失并可重新发送；`/reload`、resume、fork 下从会话上下文重建去重；`updateFullSkillCount` 溢出分配。
    *   触发与跳过：`custom` 消息（经 `extensions/custom-trigger.ts`）触发；自有 `customType` 不自激；`/skill:name` 展开轮次不推送；无读取工具 / `forceSystemPrompt` 不推送；`enabled:false` 与 baseline 字节一致。
    *   角色升级：为 `models.json` 增加 compat `supportsMidConvoSystemMessages: true` 的模型配置，分别对 `openai-completions` 与 `openai-responses` 协议验证推送消息以 `system`/`developer` 角色出现且无 section 包装；对 compat false 模型验证保持 `user` 角色；跨轮请求体中历史更新消息的位置、顺序、内容字节不变（缓存前缀稳定）；工具调用续跑不重复触发且历史不变。
*   **Rationale**: 真实 CLI 的 provider 请求体是唯一能验证消息位置、角色转换、前缀稳定与真实工具循环的证据；这些无法由单元测试或 mock 事件保证。

#### 13. `./test/behavior/README.md`（Modify）

*   **Type / Scope**: 行为测试文档。
*   **Proposed Changes**: 记录新增场景的处理方式、compat 模型配置示例、`custom-trigger.ts` 的用法，以及 `run-anthropic-payload.mjs` 的运行方法与白名单判定标准；更新最终场景数量与结果。
*   **Rationale**: 容器行为测试的维护依赖准确的运行说明与期望。

#### 14. `./test/README.md`（Modify）

*   **Type / Scope**: 测试方法文档。
*   **Proposed Changes**: 在测试文件职责表中新增 `update.test.ts` 行；更新 `config.test.ts`、`contract.test.ts`、`e2e.test.ts`、`packaging.test.ts` 与行为测试的覆盖描述（推送、去重、角色升级、Anthropic 实验）。
*   **Rationale**: 测试清单是后续维护和评审的入口，需与新实现保持一致。

#### 15. `./test/packaging.test.ts`（Modify）

*   **Type / Scope**: 打包与消费者安装测试。
*   **Proposed Changes**: 在 tarball 精确 allowlist 中加入 `package/src/update.ts`；若前提检查导致 peer 下界调整，同时更新 `package/package.json` 的 peer 检查断言。
*   **Rationale**: `CLAUDE.md` 要求增删 `src` 文件时同步 allowlist，否则打包测试会失败或漏检。

#### 16. `./README.md`（Modify）

*   **Type / Scope**: 用户文档。
*   **Proposed Changes**: 更新开头对 deferred 技能的说明（自动 `<system-availability-update>` 推送 + `skills_search` 并存）；在 How it works 增加推送消息样例与去重/触发/名额说明；Configuration JSON 与字段表增加 `updateFullSkillCount`；补充模型兼容条件（`supportsMidConvoSystemMessages` + 已验证 API 白名单）与回退到 user 角色的行为；说明 `skills_search` 结果计入去重。
*   **Rationale**: 用户可见行为与配置发生变化，README 必须准确描述实际发送给模型的内容与限制。

#### 17. `./pi-skills-defer-设计.md`（Modify）

*   **Type / Scope**: 权威设计文档。
*   **Proposed Changes**: 按 `CLAUDE.md` 要求同步实现：
    *   状态行与 §0 C3 改为「回退自动 availability-update；与工具并存；阈值 + 完整描述去重」的修订记录；
    *   §2 目标/非目标更新（删除「不做自动描述推送」；保留 token 预算、总条目上限、撤回等非目标）；
    *   §4 新增 availability-update 小节（触发条件、查询来源、去重重建、名额与 name-only 规则、消息格式与 notice、`context_with_system` 门控与白名单）；§4.3 说明工具结果计入推送去重；§4.7 配置增加 `updateFullSkillCount`；
    *   §5 事件接线表增加 `context_with_system`，更新 `before_agent_start` 返回值与 `session_compact` 说明；
    *   §6 风险增加 provider 中段 system 角色兼容、白名单、`context_edit` 与工具截断边界；
    *   §8 契约测试与 §8.1 行为测试清单加入推送、去重、角色升级、Anthropic payload 实验；
    *   §9 状态、§10 新增本轮决策与实验记录、§11 原始构想对照更新为「已实现并结合去重与阈值控制」。
*   **Rationale**: 项目约定实现与测试变更必须同步设计文档；这是后续评审与维护的权威契约。

#### 18. `./CLAUDE.md`（Modify）

*   **Type / Scope**: 项目指令文档。
*   **Proposed Changes**: 更新项目概述与架构模块列表（`update.ts`、`context_with_system`、`updateFullSkillCount`、推送与去重语义）；在「必须守住的不变量」中加入完整描述去重、请求期角色升级门控（compat flag + API 白名单）与系统提示词首部不变；更新测试约定与行为测试场景说明。
*   **Rationale**: 保持项目指令与实际实现一致，避免后续会话按过时约束工作。

#### 19. `./CHANGELOG.md`（Modify）

*   **Type / Scope**: 用户可见变更记录。
*   **Proposed Changes**: 新增未发布条目，描述自动 `<system-availability-update>` 推送、完整描述去重、`updateFullSkillCount` 配置项与支持模型的 system 角色升级。
*   **Rationale**: 该变更是用户可感知功能与配置扩展，应进入变更日志。

### Verification Plan

*   **Compilation/Build**: `bun run typecheck`（`tsc --noEmit`）退出码 0。
*   **Unit Tests**: `bun run test` 全量 vitest 通过，包含新增 `test/update.test.ts` 与更新后的 config/contract/e2e/packaging 用例；临时目录继续使用 `mkdtempSync`，不引入集中式清理。
*   **Behavior Tests**: 构建并运行干净容器行为测试：
    `podman build -t pi-skills-defer-behavior:local -f test/behavior/Containerfile .`，随后按 `test/behavior/README.md` 运行并检查 `report.json` `ok: true`；新增场景全部通过，原有场景与跨调用字节稳定断言不回归。
*   **Anthropic 白名单实验**: 在干净容器或本地运行 `test/behavior/run-anthropic-payload.mjs`；只有归一化后跨轮消息前缀完全一致、且真实 Anthropic opt-in 观察确认无缓存断裂与 400 风险时，才把 `anthropic-messages` 加入 `AVAILABILITY_SYSTEM_UPGRADE_APIS` 并补充行为场景；否则保持走 `custom → user` 并在设计文档 §10 记录结果。
*   **Host Version Check**: 核验 pi 1.9.0 是否含 `context_with_system`；据此维持或上调 peer 下界并同步相关文档与打包断言。
*   **Optional Real Provider Smoke**: 运行现有 opt-in `run-real.mjs` 确认无回归；如有支持 `supportsMidConvoSystemMessages` 的已验证真实模型，补一条 opt-in 冒烟检查捕获到的 system 角色更新与工具循环正常。
*   **Static Analysis & Linting**: 项目无独立 lint 脚本；以 `tsc --noEmit` 与既有测试断言为准。
*   **Test Coverage Requirement**: 新增纯函数分支（收集、选择、渲染、映射）全部有单元测试；宿主行为假设（消息插入位置、角色转换、前缀稳定）全部有真实 CLI 行为测试或明确标注为待实验项，不使用插件 helper 自比。