# Implementation Readiness Report — Stage 9 Re-audit

**Target:** `/home/brra1n0/myProject/pi-deferred-skills/pi-skills-defer-availability-update.md`
**Active DetailedRange:** lines 393-633（`## Detailed Implementation Plan` 到文件末尾；FeatureRange lines 1-392 仅作背景）
**Document Standard:** `/home/brra1n0/.claude/plugins/cache/egm/egm/0.1.1/resources/document_standards/implementation-readiness-standard.md`
**Date:** 2026-12-20

---

## Execution Note & Reviewer Status

Three read-only reviewer subagents (`egm-implementation-readiness`, `egm-codebase-details`, `egm-style`) were spawned in parallel for this re-audit. Their reports were not delivered by the asynchronous mailbox in this session, so per the synthesizer protocol they are recorded as **not run** (never as lenses with zero findings). The findings and closure checks below were independently compiled by the synthesizer from direct read-only inspection of the target document, repository code/tests, and installed pi 1.9.1 source; the same closure and finding evidence remains valid for the requested lenses.

| Reviewer | Status |
| --- | --- |
| `egm-implementation-readiness` | not run (spawned; no report delivered) |
| `egm-codebase-details` | not run (spawned; no report delivered) |
| `egm-style` | not run (spawned; no report delivered) |

---

## Overall Readiness Verdict

**FAIL（不通过）** — 原 Stage 9 的两个 Blocker（B1、B2 的核心部分）已基本闭合，文件边界与阶段划分也已建立，但 DetailedRange 仍留有 **7 项 Major**（测试基础设施/实验脚本的可执行性、零决策规则与检查点门控方面的缺口）和 **6 项 Nit**（旧表述与措辞残留）。按 standard 的核心原则（fresh implementer 不猜测、不询问、不做独立设计选择即可一次做对），当前计划仍需在 7 项 Major 收口后方可进入实现。

判定依据：
1. Phase 4 的两项测试基础设施规格仍不完整：`run-anthropic-payload.mjs` 未规定认证参数、`Model` 必需字段与 Anthropic SSE 响应格式，live opt-in 的代理改动也不在文件清单中；Responses stub 未规定 JSON 信封的关键字段（`type`、`output_index` 等）。实现者必须查读 pi-ai/OpenAI SDK 源码并自行决定测试协议细节。
2. `test/e2e.test.ts` 的 harness 改造清单不足以支撑新增用例：缺少 `updateFullSkillCount` 配置入口、`forceSystemPrompt`/custom 触发/自定义 prompt 的 helper 扩展，且返回结构应为 `messages` 数组；measurement 用例的 331 技能夹具缺少 pin 与真实 SKILL.md 文件要求，按字面实现会因 passthrough 或 `extractTriggers` 读文件失败而测量无效路径。
3. Phase 4/5 检查点把 opt-in 真实 provider 运行作为必须通过的门控，与项目“默认测试不依赖真实凭据/外网”的红线冲突。
4. `src/update.ts` 两个导出函数仍没有类型签名，合约测试有 `SkillInfo`/`location` 错配与 `emitContext` 克隆语义措辞问题。
5. 原 findings 中的 B2、M3、M6、M7、M10、M12、M13、M16、N4、N6 为部分闭合（见下表）。

**Finding 汇总（去重后）:** Blocker **0** / Major **7** / Nit **6**。

---

## Closure Checklist — 原 Findings 闭合核对

| ID | 原严重级 | 状态 | 证据（当前文档行号） |
| --- | --- | --- | --- |
| B1 | Blocker | **Closed** | 新增 stub-provider（lines 518-527）与 run-behavior（529-538）条目；双协议角色期望与请求解析写入 533-535；Provider Matrix 627-630；Risks 316。剩余 SSE JSON 字段精度见 F7。 |
| B2 | Blocker | **Partially closed** | behavior 场景已删除 custom 场景并由 e2e 覆盖（lines 536、507、624）；但 lines 536、563 仍保留对不存在的 custom 场景/custom-trigger 说明的“删除”指令（N1）。 |
| M1 | Major | **Closed** | `warnOnceByKey` 定义与固定键见 lines 48、255-258、270、288、306、484、510；`session_start` 只删该键。 |
| M2 | Major | **Closed** | line 8 补入 §4.1/§4.3；item 20 明确更新 §4.1（593）、§5（595）、契约 #12（599）。 |
| M3 | Major | **Partially closed** | measurement/observation 已进入 e2e（line 511）、run-real（556-557）、report（537）与 Verification（621、631）；但 331 技能夹具的 pin/文件构造仍缺失（F3）。 |
| M4 | Major | **Closed** | harness 改造见 line 506（暴露 `sessionManager`、`loadRunner` options、`bindCore`、`getModel`、append helper、故障注入与 stderr 捕获 lines 509-510）。新增 harness 选项缺口另见 F2。 |
| M5 | Major | **Closed** | line 395、626 明确 pi 1.9.0 已核验、peer 保持 `>=1.9.0 <2.0.0`、不改 `package.json`/契约/打包断言；无降级路径；Open Question 已重编号。 |
| M6 | Major | **Partially closed** | item 15 已定本地 stub、`/compat` `complete`、JSON schema、退出码与命令（540-550），Verification live opt-in 指标见 625；认证、SSE 协议、Model 字段与 live 代理文件仍缺（F1）。 |
| M7 | Major | **Partially closed** | reload/resume/fork 移至 e2e（508、624、536 声明不加入 behavior）；但 behavior 的“压缩后重推”等 RPC 场景夹具流程仍未定义（F4）。 |
| M8 | Major | **Closed** | Phase 1–5 依赖顺序与检查点命令见 397-614；`update.ts` 与 packaging allowlist 同阶段（421-427），`types.ts`/`config.ts` 同阶段（431-441）。opt-in 门控是新问题（F5）。 |
| M9 | Major | **Closed** | Provider Matrix 具名清单与记录位置见 627-630。 |
| M10 | Major | **Partially closed** | Detailed Plan 已以文件 delta/签名/断言/参考资料为主；但 line 451 仍写“为 `update.ts` 提供单一格式来源”，与 163/409 矛盾（N2），且部分条目仍复述 Technical Plan 规范。 |
| M11 | Major | **Closed** | “或/若/条件清理”残留已移除（line 6/447/456 等）；Anthropic 默认环境为本地 stub（544、549）；待实验项枚举见 633。 |
| M12 | Major | **Partially closed** | `ProjectedEntryLike`、`ReadonlySet`、完整守卫、timestamp 复制、`details.hits` 防御规则与单测已写入（158-161、168-175、184-185、404-408、416-418）；`upgradeAvailabilityMessages`/`supportsSystemUpgrade` 参数签名仍缺失（F6）。 |
| M13 | Major | **Partially closed** | 共享 helper 归 `render.ts`/`buildNotice`、notice 条件 `nameOnly.length > 0`、条目顺序、直接移除 `escapeXml` import 均已写入（200、219-224、448-456）；line 451 仍残留向 `update.ts` 提供格式来源的旧表述（N2）。 |
| M14 | Major | **Closed** | golden 基线断言见 470-472、498；条目逐字节对照 `formatSkillsForPrompt` 见 498。 |
| M15 | Major | **Closed** | item 10 line 485 写出完整序列、精确 `/skill:` 跳过条件、无结果返回 `undefined` 与 message 字段值（线内箭头串联，非独立编号列表，但语义完整）。 |
| M16 | Major | **Partially closed** | 绝对化措辞多已校准（410、473、500、538）；但 Verification Plan line 621 仍保留 `mkdtempSync` 历史约定，line 633 仍将 fail-soft 与真实 CLI 行为测试并列（N3）。 |
| N1 | Nit | **Closed** | line 434 配置注释改为“0 不分配完整名额；未发送、未列出的命中以 name-only 列出”。 |
| N2 | Nit | **Closed** | line 462 已将 `resolveConfig` 字段断言与版本不符整体回退拆开。 |
| N3 | Nit | **Closed** | 目标文档已无 `ZO-5R2-6`；“唯一产生点”改为“核心集中点”（473）。 |
| N4 | Nit | **Partially closed** | line 497-498 已改为具体断言，但仍存在 `renderSkillEntry(skill, true)` 属性错配与 `emitContext` 克隆语义问题（N4 finding）。 |
| N5 | Nit | **Closed** | item 20 已按小节拆为独立 bullet 并写清动词（590-599）。 |
| N6 | Nit | **Partially closed** | 术语大体统一，但“角色升级/角色映射”、line 410 “契约单元测试”、line 278 “设计文档 §4.7”仍混用（N6 finding）。 |
| N7 | Nit | **Closed** | 版本说明合并在 395 与 626；`convertToLlm()` 列入已核验 API，不再重复列出待核验项。 |
| BG1 | Major | **Closed** | Risks 314、319 已校准 1024 非硬上界、331 为 Containerfile ECC 数、measurement fixture 合成于 e2e。 |
| BG2 | Major | **Closed** | Risks 312 与 line 472 区分 XML 转义与指令式文本原样保留。 |
| BG3 | Nit | **Closed** | line 224 说明全 name-only 仍用 `Some skills matching...` 的语境理由；line 472 覆盖 `updateFullSkillCount: 0`。 |
| BG4 | Nit | **Closed** | Alternative D Pros 已校准为设计目标并指向 Open Question 2（351-353）。 |

---

## Remaining Findings (Blockers -> Major -> Nits)

### F1: Anthropic payload 实验脚本缺少可执行的认证、Model 字段、Anthropic SSE 响应契约与 live proxy 文件 - Severity: Major
* **Affected Scope:** lines 540-550（item 15），line 625；文件清单 397-614。
* **Discrepancy:** 计划仅要求构造含 `api`/`baseUrl`/`compat`/`reasoning` 的 `Model` 并调用 `complete`，未给出：
  1. `complete(model, context, options)` 所需的 `apiKey` 或 `x-api-key`/`authorization` header。pi-ai 1.9.1 的 `anthropic-messages.js:356-359, 501-504` 在无凭据时抛 `No API key for provider: ...`，本地 stub 运行会直接失败。
  2. `Model` 的必需字段（`id`、`provider`、`name`、`input`、`cost`、`contextWindow`、`maxTokens` 等，见 `pi-ai/dist/types.d.ts:692-714`），只列四个字段不足以构造可运行模型。
  3. 本地 Anthropic-compatible stub 的 SSE 响应格式。pi-ai 解析器要求 `message_start`（含 `message.id/model/usage`）、`content_block_start`（text 或 tool_use）、`content_block_delta`（text_delta/input_json_delta）、`content_block_stop`、`message_delta`（含 `stop_reason`）与 `message_stop`（`anthropic-messages.js:402-460, 586-780`）；计划只写“本地 Anthropic-compatible HTTP stub”与“stub 返回 `tool_use`”，实现者必须自行发明协议细节。
  4. live opt-in 声称“使用本地 recording proxy 注入真实凭据”（line 549），但清单没有 `real-proxy.mjs` 修改条目或新代理文件；现有 `test/behavior/real-proxy.mjs:67` 注入的是 `Authorization: Bearer`，而 Anthropic SDK 使用 `x-api-key`（且现有代理会转发占位 `x-api-key`），`run-with-openrouter.sh` 亦为 OpenRouter 专用。
* **Rationale & Recommendation:** Phase 4 检查点要求 `bun test/behavior/run-anthropic-payload.mjs` 通过并检查 JSON（line 569），上述缺失会使脚本按字面无法执行，且实现者必须做协议/文件边界决策。请在 item 15 写明：`complete` 的本地 stub `apiKey` 参数（或 header）与完整 `Model` 对象；最小 Anthropic SSE 事件序列（场景 A 文本、场景 B tool_use）；live opt-in 代理的归属文件与认证头注入方式（或将 `./test/behavior/real-proxy.mjs` / 新代理文件加入 allowlist），并同步 item 17 README。

### F2: `test/e2e.test.ts` harness 改造清单不足以执行新增用例 - Severity: Major
* **Affected Scope:** lines 506-510（item 12），尤其 line 506；现有 `test/e2e.test.ts:29-33, 35-42, 56-71, 81-128`。
* **Discrepancy:** 现有 `HarnessOptions`/`harness()` 写入的 config 仅含 `defaultSkillCount/renderMode/enabled/newSkillDefaultPin`（`test/e2e.test.ts:35-42, 88-95`），`runBeforeAgentStart()` 硬编码 `messageType: "user"`、`prompt: "hello"` 与不含 `forceSystemPrompt` 的 options（113-128）。计划的 harness 改造未列出：
  - 为 `HarnessOptions`/config 写入增加 `updateFullSkillCount`（line 507 要求 `fullLimit` 溢出与 0 用例）；
  - 扩展 `runBeforeAgentStart` 或新增 trigger/options helper 以支持 `messageType: "custom"`、自定义 prompt、`forceSystemPrompt`、自定义 `sections`/selectedTools（line 507 的多个场景需要）；
  - `emitBeforeAgentStart` 实际返回 `{ messages: [...] }`（`runner.d.ts:18-21`），不是单个 `message`；line 506 的落盘 helper 描述需写成遍历 `result.messages` 并对每项调用 `appendCustomMessageEntry(customType, content, display, details)`。
* **Rationale & Recommendation:** 这些是新增测试场景可运行所必需的具体 harness 改动，缺少时实现者必须超出清单修改 `test/e2e.test.ts` 的既有 helper，违反文件边界与 zero-decision。请在 item 12 的 Harness 改造 bullet 中列出上述配置字段、helper 参数与 `messages` 数组处理，并说明 reload/resume/fork 用例如何配合 `SessionManager.create/open/forkFrom` 传入已有实例。

### F3: measurement 用例的 331 技能合成夹具未定义 pin、真实 SKILL.md 文件与测量有效性条件 - Severity: Major
* **Affected Scope:** line 511；Technical Plan line 148；Risks lines 314、318-319。
* **Discrepancy:** line 511 只说“构造 331 个合成技能与约 300 条会话条目”，但按现有代码：
  1. `before_agent_start` 在 `isCatalogReady` 为假时锁存 `sessionPassthrough` 并提前返回（`src/index.ts:308-317`）；331 个技能必须在 `data.json` 中有合法 auto/default pin 且 config 设置 `newSkillDefaultPin`，否则 push/索引不会运行，measurement 只测 passthrough。
  2. `ensureSearchIndex()` 逐个 `readFileSync(skill.filePath)` 并解析 triggers（`src/index.ts:206-227`），单文件异常被 catch 并降级为 `triggers = []`（214-218）。若合成技能只传内存对象而不在临时 agentDir 写 331 个 `SKILL.md`，`coldStartMs` 测到的是 331 次失败读取，不是索引构建/解析耗时。
  3. 未说明 `defaultSkillCount`/pins 的分布（需保证有 deferred 技能进入索引），以及 300 条 `appendCustomMessageEntry` 是否带 `details`（影响投影扫描的规模）。
* **Rationale & Recommendation:** 这些条件决定 measurement 是否测到设计承诺的路径（line 148/314/318-319）。请在 item 12 写明夹具 helper：在临时目录写入 331 个 SKILL.md、为全部技能写入合法 auto pin、设置 `newSkillDefaultPin: "auto"` 与 `defaultSkillCount`，并说明 300 条条目的构造方式；同时说明 `coldStartMs`/`warmMs` 的测量边界（索引构建 vs warm 命中）。

### F4: behavior CLI 的多轮/压缩场景缺少可执行夹具与 RPC 机制说明 - Severity: Major
* **Affected Scope:** line 536（item 14 场景清单），line 14（Scenario）；Verification Plan line 624；现有 `test/behavior/run-behavior.mjs:270-334, 348-510, 1672-1745`。
* **Discrepancy:** 场景清单要求“单会话多轮去重、`skills_search` 工具结果去重、name-only 去重与升级、压缩后重推”，但现有 harness 中 `runPi` 使用 `--no-session` 且每次调用是单轮（270-334），多轮/会话内工具结果去重必须改用 `createRpcSession`（348-510）的多次 `promptAndWait`；压缩必须使用 RPC `compact` 命令并依赖 `settingsExtra.compaction` 与 stub 计划的摘要响应（1672-1745）。计划没有说明哪些场景使用 `runPi` / `createRpcSession`，没有规定触发 push 后再执行 compaction 的轮次安排，也没有说明如何保证已推送的 `custom_message` 落在 `firstKeptEntryId` 保留区之外从而重新推送。按字面实现者需要自行设计夹具与 stub plan。
* **Rationale & Recommendation:** “压缩后重推”和跨轮去重是 Phase 4 的核心行为断言；缺少机制会让测试不可复现或测不到重推。请在 item 14 写明：RPC 多轮场景的 prompt/plan 序列；压缩场景的 `settingsExtra`、compact 前推送轮次、`firstKeptEntryId` 保留区与旧更新消息位置的构造；stub provider 需返回的摘要文本计划；以及 `skills_search` toolResult 跨后续用户轮的验证方式。

### F5: Phase 4/5 检查点把 opt-in 真实 provider 运行作为必须通过的门控 - Severity: Major
* **Affected Scope:** lines 566-570（Phase 4 检查点），line 614（Phase 5 检查点），line 395（每阶段检查点必须通过），line 631（Optional Real Provider Smoke）。
* **Discrepancy:** line 395 规定“每个 Phase 末尾给出检查点命令，必须通过后才能进入下一阶段”，而 Phase 4 检查点第 4 项要求 opt-in 运行 `run-real.mjs` 并记录 observation（570），Phase 5 检查点也要求把该 opt-in observation 写入设计文档 §10（614）。`run-real.mjs` 需要真实凭据与网络（`README.md:140-160`、`CLAUDE.md` 的行为测试红线：默认不得依赖真实凭据与外网）。没有凭据/离线环境的实现者无法通过 Phase 4→5 门控。
* **Rationale & Recommendation:** 默认验证链应完全本地可执行，opt-in 结果只能是条件性记录。请把 Phase 4 检查点拆为“必须通过的本地检查（podman behavior、run-anthropic-payload）”与“条件 opt-in（有授权凭据时运行 run-real 并记录，否则记录未运行）”，并在 Phase 5 检查点/Verification Plan 中明确 opt-in 不阻塞阶段推进。

### F6: `update.ts` 的 `upgradeAvailabilityMessages` / `supportsSystemUpgrade` 缺少类型签名（zero-decision 残留） - Severity: Major
* **Affected Scope:** lines 407-408（item 1），Technical Plan lines 160-161、231-236。
* **Discrepancy:** line 407 仅写 `upgradeAvailabilityMessages(messages, eligible): ... | undefined`，`messages` 与 `eligible` 的类型、返回数组元素类型均未定义；line 408 的 `supportsSystemUpgrade(model)` 也未定义参数类型。Technical Plan 的规则只描述运行时对象形状与守卫表达式，没有给出可声明的结构类型，也没有说明是否允许从 `@earendil-works/pi-coding-agent` 做 type-only import（“零运行期 pi 依赖”不等于零类型依赖）。实现者需要自行决定 API 签名（`unknown[]` / 自定义结构 / `AgentMessage[]`）并保证与 `src/index.ts` 的 `event.messages` 类型兼容，属于原 M12 要求的类型规格未闭合。
* **Rationale & Recommendation:** 请在 `src/update.ts` 规格中写出完整签名与结构类型，例如 `upgradeAvailabilityMessages(messages: readonly AvailabilityMessageLike[], eligible: boolean): AvailabilityMessageLike[] | undefined`（或明确的 `AgentMessage[]` 类型导入方案），以及 `supportsSystemUpgrade(model: unknown): boolean`（或具名 `ModelLike | undefined`），并同步 `test/update.test.ts` 的导入/断言类型。

### F7: Responses stub 的最小 SSE JSON 字段与请求归一化规则未定 - Severity: Major
* **Affected Scope:** lines 522-525（item 13），line 534（item 14 请求解析 helper）。
* **Discrepancy:** `stub-provider.mjs` 的 Responses 计划只列出 SSE 事件名和部分字段（line 523-525），但 OpenAI SDK 从 `data:` 解析 JSON 并直接产出对象（`node_modules/openai/core/streaming.js:103-130`），pi-ai 以 `event.type` 分派并读取 `response.id`、`output_index`、`item`、`delta`、`response.status/output/usage`（`pi-ai/dist/api/openai-responses-shared.js:557-713`）。计划未说明：
  - 每个 `data` JSON 必须含 `"type"`（SSE `event:` 行本身不被 pi-ai 用作分派字段）；
  - `response.output_item.added`/`output_text.delta`/`output_item.done` 需含 `output_index`；message item 的 `content` 需为 `[{type:"output_text", text}]`；tool function_call item 需含 `call_id`/`id`/`name`；
  - `response.completed` 的 `response.usage` 需含 `input_tokens`/`output_tokens` 等字段（否则 `finalizeResponse` 得到 0 usage）。
  另外 line 534 只说 `tailMessages` 基于归一化消息列表，未定义 Responses `input` 中 `system/developer`、`user`、`function_call`、`function_call_output` 等 item 如何归一化/过滤，也未说明 `requestSystem` 如何兼容 `instructions`（现有 run-real 的 `requestSystem` 已处理但 run-behavior 需复制/抽取）。
* **Rationale & Recommendation:** 这是 B1 可执行性的关键测试基础设施细节；缺失会让 `openai-responses` 行为测试依赖实现者猜测 SDK 解析格式。请在 item 13/14 写出最小 JSON 事件示例（或字段表）与请求归一化规则，并把 `response.created`/`completed` 的必需字段列入 stub 断言。

### N1: 残留对不存在的 custom-trigger / custom 场景的“删除”指令 - Severity: Nit
* **Affected Scope:** lines 536、563（item 14、17）。
* **Discrepancy:** line 536 写“删除 custom 消息场景（由 e2e 覆盖）”，line 563 写“删除过期的 custom-trigger 删除指令”。当前 `test/behavior/run-behavior.mjs` 与 `test/behavior/README.md` 已无 custom-trigger 场景或相关删除说明（现有 helper 仅 `force-prompt.ts`、`foreign-skills.ts`）；原 B2 已要求删除该过期指令，但修订后仍保留。实现者执行时会找不到可删除内容，文件边界中的“文档删除”步骤不可验证。
* **Rationale & Recommendation:** 删除这两处“删除”措辞（改为“custom 负例由 e2e 覆盖，不加入 behavior 场景”即可），并保持 item 17 的 README 更新内容与实际 README 一致。

### N2: line 451 仍称共享渲染器为 `update.ts` 提供单一格式来源 - Severity: Nit
* **Affected Scope:** line 451（item 6 Rationale），对照 lines 163、409。
* **Discrepancy:** line 163 与 409 明确“`update.ts` 不包含渲染逻辑”，但 line 451 仍写“共享条目渲染器 … 并为 `update.ts` 提供单一格式来源”。原 M10/M13 的漂移在修订后残留，可能让实现者误以为 `update.ts` 需要渲染依赖或调用渲染器。
* **Rationale & Recommendation:** 删除“并为 `update.ts` 提供单一格式来源”，改为“为 `renderAvailabilityUpdate`、`renderDeferredSection` 与 `takeover.ts` 提供单一格式来源”。

### N3: Verification Plan 仍残留历史测试约定与 fail-soft 归属含糊 - Severity: Nit
* **Affected Scope:** lines 621、633；line 631（“现有 `run-real.mjs`”）。
* **Discrepancy:**
  - line 621 仍写“临时目录继续使用 `mkdtempSync`”，属于测试约定而非验证标准（原 M16 建议删除或移至测试约定）；
  - line 633 把 `fail-soft` 与真实 CLI 行为测试/独立实验脚本并列在“宿主行为假设（… fail-soft …）由 `e2e.test.ts`、真实 CLI 行为测试或独立实验脚本覆盖”中，未明确 fail-soft 只由 `e2e.test.ts` 覆盖（原 M16 要求区分）；
  - line 631 写“运行现有 `run-real.mjs`”，但 item 16 已修改该脚本，措辞略陈旧。
* **Rationale & Recommendation:** 删除 line 621 的历史约定或移至测试约定说明；将 line 633 改为“fail-soft 由 `test/e2e.test.ts` 覆盖；真实 CLI 行为测试覆盖消息位置/角色/工具循环等宿主行为”；将 line 631 改为“运行更新后的 `run-real.mjs`”。

### N4: 契约测试的 `renderSkillEntry(skill, true)` 与 `emitContext` 对象语义不精确 - Severity: Nit
* **Affected Scope:** lines 497-498（item 11）。
* **Discrepancy:** `renderSkillEntry` 的签名是 `{ name, description?, location }`（line 447、Technical Plan line 200），而 `test/contract.test.ts` 的 `skill()` helper 返回带 `filePath` 的 `SkillInfo`；line 498 直接写 `renderSkillEntry(skill, true)` 会发生属性缺失/类型不匹配，需改为 `{ name: skill.name, description: skill.description, location: skill.filePath }`。另外 `ExtensionRunner.emitContext()` 先对传入 messages 做 `structuredClone`（`runner.js:1023`），因此 line 497 的“首条 system 消息对象/内容/位置不变”不能按对象引用相等实现，应写成内容/位置不变或深比较；计划也未说明如何在 contract 测试中注册插件 handler 与合成的修改型 `context` handler（现有 `contract.test.ts` 只直接 import 内部模块，未构造 ExtensionRunner）。
* **Rationale & Recommendation:** 改写 line 498 的参数构造，line 497 改为“首条 system 消息内容与位置不变（深比较）”，并补充 `ExtensionRunner` 装载/注册插件扩展与合成 handler 的最小步骤（例如用 `discoverAndLoadExtensions` 或构造 Extension 对象）。

### N5: resume/fork 用例未提醒 SessionManager 需要 user/assistant 消息才会写会话文件 - Severity: Nit
* **Affected Scope:** line 508（item 12）。
* **Discrepancy:** pi 的 `SessionManager._persist` 仅在 `_hasConversation()` 为真（存在 `role: "user"` 或 `"assistant"` 的 message 条目）时创建/写入 session 文件（`node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js:820-843`）。若 resume/fork 用例只追加 `custom_message` 条目后调用 `SessionManager.open`/`forkFrom`，会话文件可能不存在或无内容，测试会失败/测不到持久化去重。
* **Rationale & Recommendation:** 在 line 508 注明构造会话时至少追加一条 user/assistant message（模拟真实会话）后再追加自有 `custom_message`，或说明使用 in-memory 与持久化两条路径。

### N6: 术语与文档指代仍不统一 - Severity: Nit
* **Affected Scope:** lines 157、160、229、410、418、626、278。
* **Discrepancy:** 同一机制混用“system 角色升级”（157、626）与“请求期角色映射/角色映射”（160、229、410、418）；line 410 写“契约单元测试”，而仓库“契约测试”专指 `contract.test.ts`（本项是 `test/update.test.ts` 单元测试）；line 278 写“设计文档 §4.7”，前文对其他前驱设计小节使用“前驱设计”。原 N6 要求统一术语，仍有残留。
* **Rationale & Recommendation:** 统一为“请求期 system 角色映射”（或全部“角色升级”），将 line 410 改为“单元测试”，line 278 改为“前驱设计 §4.7”。

---

## Finding Counts

- **Blocker:** 0
- **Major:** 7（F1–F7）
- **Nit:** 6（N1–N6）

---

## 对 DetailedRange 的明确结论

- **Detailed Implementation Plan（lines 393-614）与 Verification Plan（lines 618-633）尚不通过 Implementation Readiness Standard。**
- 原 Stage 9 的 B1/B2 功能性问题已基本解决，Phase 1–5 的依赖顺序、文件边界与检查点结构成立；但当前仍有 7 项 Major（F1–F7）使计划无法由 fresh implementer 在不猜测、不擅自扩展文件清单的前提下一次执行，并且 6 项 Nit（N1–N6）是原 findings 的残留。必须先收口 F1–F7（尤其是 Anthropic 实验契约与代理文件、e2e harness 配置/helper、measurement 夹具、behavior RPC/压缩夹具、opt-in 检查点门控、`update.ts` 类型签名、Responses SSE JSON 字段），再进入实现。
- 生产源码接线方向（`src/update.ts` 纯逻辑、`render.ts` 共享渲染、`index.ts` 生命周期接线、`warnOnceByKey`、`context_with_system` 门控与 passthrough 例外）经对照仓库源码与 pi 1.9.1 源码核验均可行，无需改变架构方案；问题集中在计划的可执行性细节、测试基础设施规格、文件边界与检查点门控。