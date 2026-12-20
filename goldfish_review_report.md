# Goldfish Annotated Review Report — Stage 9 Re-audit Resolution

**Target:** `/home/brra1n0/myProject/pi-deferred-skills/pi-skills-defer-availability-update.md`

**Active Scope:** Stage 9 re-audit 报告 `implementation_readiness_report.rerun.md` 的 13 项剩余发现（F1–F7 Major、N1–N6 Nit），涉及 Detailed Implementation Plan（lines 393-614）与 Verification Plan（lines 618-633），并同步修正 Technical Plan 中对应的类型签名与术语。

**Status:** resolved

**Post-resolution:** 已应用全部 13 项 `PROPOSE FIX`（7 Major + 6 Nit），目标文档更新为 746 行；新增 Phase 4 item 16 `real-proxy.mjs` 并将后续条目编号顺延至 23；已按用户指示仅修改设计文档，未修改 `design_draft.md`、`src/` 或 `test/`。

**Prior round:** 上一轮 Stage 9 初次 resolve 已应用 29 项 `PROPOSE FIX`（`Status: resolved`）；原始 stage 报告与 `implementation_readiness_report.rerun.md` 保持只读可追溯。Stage 9 的 1 次 re-audit 上限已使用；本轮应用后不再重跑 Stage 9，按收敛规则记录残余。

## Decision Summary

- **F1（Anthropic 实验可执行性）**：在 item 15 写全 `complete()` 的 `apiKey`、完整 `Model` 对象、本地 Anthropic SSE 文本/`tool_use` 最小事件序列、`baseUrl` 不带 `/v1`、`provider` 使用非内建 id；在 Phase 4 新增 `real-proxy.mjs` 修改条目，加入 `authMode: "x-api-key"` 注入方式与 `ANTHROPIC_SECRET_PATH` live opt-in 边界，并同步 README/Verification。
- **F2（e2e harness）**：item 12 明确 `HarnessOptions.updateFullSkillCount`、`Harness.sessionManager`、`loadRunner` 的 `bindCore`/`getModel`、遍历 `result.messages` 的落盘 helper、支持 custom/prompt/forceSystemPrompt/自定义 sections 的 trigger helper，以及 reload/resume/fork 使用 `SessionManager` 的具体方式。
- **F3（measurement 夹具）**：item 12 明确 331 个真实 `SKILL.md` 文件、全部合法 auto pin、`newSkillDefaultPin: "auto"` 与 `defaultSkillCount` 分布、300 条带 `details` 的 `appendCustomMessageEntry`，以及 `coldStartMs`/`warmMs`/`longSessionMs` 的测量边界；用“仅存在于 frontmatter 的 trigger 查询”验证文件读取成功。
- **F4（behavior RPC/压缩夹具）**：item 14 明确 `runPi`（单轮）与 `createRpcSession`（多轮、工具结果、压缩）的分工、prompt/plan 序列、`settingsExtra.compaction`、旧更新位于 `firstKeptEntryId` 保留区外的构造、摘要响应计划，以及 `skills_search` toolResult 跨后续用户轮的验证方式；不加入 `context_edit`，仍由 Phase 3 e2e 覆盖。
- **F5（opt-in 门控）**：Phase 4/5 检查点与 line 395 拆分为“必须通过的本地检查”与“条件 opt-in（不阻塞阶段推进）”；本地检查不依赖凭据与外网。
- **F6（`update.ts` 类型签名）**：为 `upgradeAvailabilityMessages` 增加 `AvailabilityMessageLike`/`AvailabilitySystemMessage` 泛型签名，为 `supportsSystemUpgrade` 定死 `unknown` 入参与运行时守卫；不允许运行期或类型级 pi import。
- **F7（Responses stub）**：item 13 给出所有 Responses `data` JSON 的最小字段与文本/工具两条事件序列；item 14 定义 completions/responses 的 `requestSystem`、`normalizeRequestMessages`、`tailMessages` 与 `toolByName` 归一化规则及 `instructions` 兼容。
- **N1–N6**：删除两处过期“删除”指令；修正 item 6 Rationale；拆分 Verification 的本地/opt-in 与 fail-soft 归属；修正 contract 测试参数与 `emitContext` 深比较及 ExtensionRunner 装载步骤；补充 resume/fork 需先写 user/assistant 消息；统一“请求期 system 角色映射”术语并修正“契约单元测试”“设计文档 §4.7”。

## Findings & Dispositions

所有发现均处置为 `PROPOSE FIX`（共 13 项：7 Major + 6 Nit）；无 `CONTEST`、`ESCALATE` 或 `DECLINE`。

| ID | Severity | Disposition | Summary of proposed edit |
|---|---|---|---|
| F1 | Major | PROPOSE FIX | item 15 补 `apiKey`、完整 Model、Anthropic SSE 契约、live proxy 文件与 `x-api-key` 注入；同步 README/Verification。 |
| F2 | Major | PROPOSE FIX | item 12 补 harness 配置入口、trigger/options helper、`result.messages` 遍历落盘与 reload/resume/fork 构造。 |
| F3 | Major | PROPOSE FIX | item 12 补 331 真实 `SKILL.md` + 全量 pin + `defaultSkillCount` + 300 条目 details 与冷/暖/长会话边界。 |
| F4 | Major | PROPOSE FIX | item 14 补 `runPi`/`createRpcSession` 分工、多轮/工具/压缩的 prompt、plan、`firstKeptEntryId` 与验证方式。 |
| F5 | Major | PROPOSE FIX | Phase 4/5 与 line 395 拆分本地必过检查与条件 opt-in 记录，明确 opt-in 不阻塞推进。 |
| F6 | Major | PROPOSE FIX | `update.ts` 补 `AvailabilityMessageLike`/`AvailabilitySystemMessage` 与两个函数的完整 TS 签名及守卫表达式。 |
| F7 | Major | PROPOSE FIX | Responses stub 补最小 JSON 字段与文本/工具帧序列；item 14 补请求归一化与 `instructions` 兼容规则。 |
| N1 | Nit | PROPOSE FIX | 删除 item 14/17 对不存在的 custom 场景/custom-trigger 的“删除”指令。 |
| N2 | Nit | PROPOSE FIX | item 6 Rationale 删除“为 `update.ts` 提供单一格式来源”。 |
| N3 | Nit | PROPOSE FIX | Verification 删除 `mkdtempSync` 历史约定；拆清 fail-soft 归属；改“更新后的 `run-real.mjs`”。 |
| N4 | Nit | PROPOSE FIX | contract 测试构造 `{name, description, location}`；`emitContext` 改深比较；补 ExtensionRunner 装载/合成 handler 步骤。 |
| N5 | Nit | PROPOSE FIX | resume/fork 用例注明先追加 user/assistant message 使 `SessionManager._persist` 写会话文件。 |
| N6 | Nit | PROPOSE FIX | 统一“请求期 system 角色映射”术语；`契约单元测试` 改 `单元测试`；`设计文档 §4.7` 改 `前驱设计 §4.7`。 |

---

### F1: Anthropic payload 实验脚本缺少可执行的认证、Model 字段、Anthropic SSE 响应契约与 live proxy 文件 - Severity: Major

*   **Affected Scope:** [lines 540-550](pi-skills-defer-availability-update.md#L540-L550)（item 15），[line 625](pi-skills-defer-availability-update.md#L625)（Verification），文件清单 [lines 397-614](pi-skills-defer-availability-update.md#L397-L614)
*   **Discrepancy Description:** 计划未给出 `complete(model, context, options)` 所需认证参数、`Model` 必需字段、本地 Anthropic-compatible stub 的 SSE 响应格式，也没有在文件清单中安排 live opt-in 的 recording proxy 修改；现有 `test/behavior/real-proxy.mjs` 固定注入 `Authorization: Bearer`，而 Anthropic SDK 使用 `x-api-key`。
*   **Rationale:** pi-ai 1.9.1 的 `anthropic-messages.js:356-359,501-504` 在无凭据时抛 `No API key for provider`；`Model` 必需字段见 `pi-ai/dist/types.d.ts:655-715`；解析器要求 `message_start`/`content_block_start`/`content_block_delta`/`content_block_stop`/`message_delta`/`message_stop`；live 实验缺少代理文件与认证头决策会让脚本按字面不可执行。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** 本地 stub 必须可离线执行；live opt-in 必须显式归属改动文件且不得把真实密钥写入配置、镜像、capture、artifacts 或日志。`baseUrl` 不带 `/v1` 是因为 Anthropic SDK 在 `baseURL` 后追加 `/v1/messages`（`@anthropic-ai/sdk/resources/messages/messages.js:36`）。
*   ***Proposed Edit:***
    *   Location: `#### 15. ./test/behavior/run-anthropic-payload.mjs（Create）`（lines 540-550）
    *   Change:
        1. 在 `Proposed Changes` 第一点后补充认证与完整 `Model`：
           - `complete(model, context, { apiKey })`：本地 stub 模式传 `{ apiKey: "stub-key" }`（只用于通过 `assertRequestAuth`，stub 不校验）；live 模式传 `{ apiKey: "proxy-placeholder" }`。
           - 完整 `Model`（本地 stub 的 `baseUrl` 为 `http://127.0.0.1:<port>`，不带 `/v1`；live 代理模式为 `http://127.0.0.1:<proxyPort>/r/<runId>`）：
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
           - 使用非内建 `provider: "stub-anthropic"`，避免走 `compatModels` 内建 provider 的凭据解析；`api: "anthropic-messages"` 保持真实适配器。
        2. 在场景 A 前写明 Context 形状与 SSE 最小序列：
           - 场景 A 第一轮 `Context`：`{ systemPrompt: "BASE_SYSTEM_PROMPT", messages: [{ role: "user", content: "first question", timestamp: 1 }, { role: "system", content: "<system-availability-update>\n...\n</system-availability-update>", timestamp: 2 }] }`；第一轮 `complete()` 返回的 assistant 消息原样追加，再加 `{ role: "user", content: "second question", timestamp: 4 }` 执行第二轮。
           - 本地 stub 监听 `POST /v1/messages`，每帧以 `event: <name>\ndata: <json>\n\n` 发送；文本响应最小序列：
             ```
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
             每帧之间空行；`data` JSON 必须带 `"type"`，`event:` 行也必须是 `ANTHROPIC_MESSAGE_EVENTS` 中的名称。
           - 场景 B 工具响应最小序列：同一 `message_start`；`content_block_start` 的 `content_block` 为 `{"type":"tool_use","id":"toolu_stub_1","name":"read","input":{}}`；`content_block_delta` 的 `delta` 为 `{"type":"input_json_delta","partial_json":"{\"path\":\"/tmp/x\"}"}`；`content_block_stop`；`message_delta` 的 `delta.stop_reason` 为 `"tool_use"`；`message_stop`。第二次请求返回文本序列。
           - 场景 B 的 `Context` 带 `tools: [{ name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } }]`；第一次 `complete()` 后追加返回的 assistant 消息与 `{ role: "toolResult", toolCallId: "toolu_stub_1", toolName: "read", content: [{ type: "text", text: "file contents" }], isError: false, timestamp: 3 }` 再调用。
        3. 明确 live opt-in 模式：
           - 仅当环境变量 `ANTHROPIC_SECRET_PATH` 非空时启用；默认不读环境变量凭据、不联网。secret 文件由调用方通过 Podman secret 挂载提供（默认约定 `/run/secrets/ANTHROPIC_API_KEY`，由 `ANTHROPIC_SECRET_PATH` 指向），脚本只把路径交给代理。
           - 调用 `startRecordingProxy({ upstreamBaseUrl: process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com", secretPath, captureDir, authMode: "x-api-key" })`，`registerRun(runId)` 后用代理地址作为 `model.baseUrl`；代理转发到真实 `/v1/messages` 并从 secret 文件注入 `x-api-key`；脚本与代理均不打印或写盘密钥与请求头，capture 只写 raw request body。
           - 报告 JSON 增加 `mode: "stub" | "live"` 字段；其余字段与退出码语义保持：`0` = `ok === true` 且 `suggestion === "add-whitelist"`；`1` = 结构/一致性失败（`suggestion: "keep-excluded"`）；`2` = 意外错误或 HTTP 失败。`ok` 定义为两轮 HTTP 2xx、递归移除 `cache_control` 后更新块在请求 1/2 中的 `messages` 索引与字节一致、场景 B 工具循环成功；`cacheControlMoved` 仅作为观察记录，不改变 `ok`。
        4. 在 item 15 后新增文件清单条目（原 item 16–22 编号顺延为 17–23）：
           - `#### 16. ./test/behavior/real-proxy.mjs（Modify）`
           - **Proposed Changes**：`startRecordingProxy` 新增 `authMode = "bearer" | "x-api-key"` 选项（默认 `"bearer"`，保持 OpenRouter 现有行为）；转发前同时移除入站的 `authorization` 与 `x-api-key`；`authMode === "bearer"` 时写入 `authorization: Bearer <secret>`，`authMode === "x-api-key"` 时只写入 `x-api-key: <secret>`；保留现有 `/r/<runId>` 路由、raw body capture、`accept`/`content-type` 与不记录密钥的约束。
           - **Rationale**：live Anthropic 实验需要 `x-api-key` 认证，复用代理而不是在实验脚本内扩散真实凭据。
        5. 同步 item 18（原 17）README 与 Verification line 625：记录 `ANTHROPIC_SECRET_PATH`、`authMode: "x-api-key"`、live opt-in 不进入默认测试、密钥不得写入配置/镜像/capture/artifacts/日志；Verification 写明本地 stub 模式不依赖凭据与外网。

### F2: `test/e2e.test.ts` harness 改造清单不足以执行新增用例 - Severity: Major

*   **Affected Scope:** [lines 506-510](pi-skills-defer-availability-update.md#L506-L510)（item 12）；现有 `test/e2e.test.ts:29-33,35-42,56-71,88-128`
*   **Discrepancy Description:** `HarnessOptions`/config 写入缺 `updateFullSkillCount`；`runBeforeAgentStart` 硬编码 user/prompt/无 `forceSystemPrompt`；`emitBeforeAgentStart` 实际返回 `{ messages: [...] }`，不是单个 `message`；reload/resume/fork 如何传入已有 `SessionManager` 未说明。
*   **Rationale:** line 507 的 `fullLimit` 溢出与 0、custom/forceSystemPrompt/自定义 sections、无读取工具等场景无法用现有 helper 驱动；直接调用会超出文件清单修改既有 helper。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** `BeforeAgentStartCombinedResult = { messages, systemPromptOptions }`（`runner.d.ts:18-21`）；`HarnessOptions` 现有字段见 `test/e2e.test.ts:35-42`；`loadRunner` 当前直接 `new ExtensionRunner(...)` 且未调用 `bindCore`。
*   ***Proposed Edit:***
    *   Location: `#### 12. ./test/e2e.test.ts（Modify）` 的 `Harness 改造` bullet（line 506）
    *   Change: 将该 bullet 替换为以下明确清单：
        - `Harness` 增加 `sessionManager: SessionManager`；`HarnessOptions` 增加 `updateFullSkillCount?: number`，`harness()` 将其写入 `config.json`（未提供时不写，使用默认 3）；`HarnessOptions` 增加 `model?: unknown`（透传给 `loadRunner`）。
        - `loadRunner(agentDir, { sessionManager?, model? } = {})`：未传 `sessionManager` 时使用 `SessionManager.inMemory(projectRoot)`；保存该实例并在 `Harness` 中返回；在 `new ExtensionRunner(...)` 后调用 `runner.bindCore(noopActions, contextActions)`：`noopActions` 覆盖 `ExtensionActions` 全部字段（`sendMessage`/`sendUserMessage`/`appendEntry`/……/`setThinkingLevel` 均 no-op 或返回空值），`contextActions` 覆盖 `ExtensionContextActions` 全部必需字段并设 `getModel: () => model`、`getScopedModels: () => []`、`isIdle: () => true`、`isProjectTrusted: () => true`、`getSignal: () => undefined`、`abort: () => {}`、`hasPendingMessages: () => false`、`shutdown: () => {}`、`getContextUsage: () => undefined`、`compact: () => {}`、`getSystemPrompt: () => ""`（可按现有测试风格用 `as never` 断言补齐类型）。
        - 新增 `runBeforeAgentStartWith(harnessValue, { messageType = "user", prompt = "hello", selectedTools = ["read", "bash", "edit", "write"], hiddenTools = [], sections = {}, forceSystemPrompt, skills = harnessValue.skills } = {})`，调用 `runner.emitBeforeAgentStart({ messageType, prompt, images: undefined }, { cwd: projectRoot, skills, selectedTools, hiddenTools, sections, ...(forceSystemPrompt === undefined ? {} : { forceSystemPrompt }) })`；现有 `runBeforeAgentStart` 改为委托该 helper，保持旧测试签名不变。
        - 新增 `persistBeforeAgentStartMessages(harnessValue, result)`：遍历 `result.messages`，对每项调用 `sessionManager.appendCustomMessageEntry(message.customType, message.content, message.display, message.details)` 并返回 entry id 数组（`result.messages` 是数组，不是单个 `message`）。
        - 测试可直接调用 `sessionManager.appendMessage`（`role: "user"` / `role: "assistant"` / `role: "toolResult"` 的 `skills_search` 结果）、`appendContextEdit(targetId, replacement)` 与 `appendCompaction(summary, firstKeptEntryId, tokensBefore)`。
        - reload/resume/fork 的具体构造：reload 用同一 `SessionManager`（先 `appendMessage` 写 user 消息，再 `persistBeforeAgentStartMessages` 写自有 `custom_message`）重新调用 `loadRunner(agentDir, { sessionManager })`；resume 用 `SessionManager.create(projectRoot, sessionDir)` 后先 `appendMessage({ role: "user", content: "first", timestamp: Date.now() })` 再追加自有 `custom_message`，记下 `getSessionFile()`，用 `SessionManager.open(sessionFile)` 得到新实例传入 `loadRunner`；fork 用 `SessionManager.forkFrom(sourceSessionFile, projectRoot, forkSessionDir)` 得到新实例传入 `loadRunner`（原会话须已含 user/assistant 消息，见 N5）。

### F3: measurement 用例的 331 技能合成夹具未定义 pin、真实 SKILL.md 文件与测量有效性条件 - Severity: Major

*   **Affected Scope:** [line 511](pi-skills-defer-availability-update.md#L511)（item 12），Technical Plan [line 148](pi-skills-defer-availability-update.md#L148)，Risks [lines 314, 318-319](pi-skills-defer-availability-update.md#L314-L319)
*   **Discrepancy Description:** 未说明 331 技能需要合法 pin 与 `newSkillDefaultPin` 才能通过 `isCatalogReady`；未说明必须在临时 agentDir 写 331 个真实 `SKILL.md` 否则 `ensureSearchIndex` 读取失败降级；未说明 `defaultSkillCount`/deferred 分布、300 条 `appendCustomMessageEntry` 的 `details` 构造与 cold/warm 测量边界。
*   **Rationale:** `src/index.ts:308-317` 未就绪即锁存 passthrough；`src/index.ts:206-227` 读 `skill.filePath` 并在单文件异常时降级为 `triggers = []`。按字面实现会测量 passthrough 或 331 次失败读取。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** 测量必须覆盖设计承诺的索引构建、搜索与投影扫描路径；用 frontmatter trigger 查询可同时验证文件确实被读取。
*   ***Proposed Edit:***
    *   Location: `#### 12. ./test/e2e.test.ts（Modify）` 的 measurement 用例 bullet（line 511）
    *   Change: 替换为：
        - 夹具 helper `writeMeasurementSkills(agentDir, count = 331)`：在 `<agentDir>/skills/<name>/SKILL.md` 写入真实文件（frontmatter `name`、`description`、`triggers`），返回 `SkillInfo[]`，其 `filePath`/`baseDir` 指向这些真实路径；第 9 个技能（索引位置 8，deferred）的 description 不含查询词，frontmatter 写入 `triggers: ["measurement-only-trigger"]`，作为查询命中目标。
        - `harness({ skills, store, newSkillDefaultPin: "auto", defaultSkillCount: 8, updateFullSkillCount: 3 })`：`store.pins` 为全部 331 个技能写入 `{ tier: "auto", updatedAtMs: 1 }`，确保 `isCatalogReady` 为真且至少 323 个 deferred 技能进入索引；`usage` 使用与技能名对应的合成条目。
        - 测量顺序与边界：
          1. `coldStartMs`：围绕空白会话的第一次 `emitBeforeAgentStart({ messageType: "user", prompt: "measurement-only-trigger", images: undefined }, { cwd: projectRoot, skills, selectedTools: ["read", "bash"], hiddenTools: [], sections: {} })` 计时；包含 `ensureSearchIndex()` 读取 331 个 `SKILL.md`、解析 triggers 与首次投影扫描。断言返回的 `messages` 非空且其 content 含 `<system-availability-update>` 与目标技能完整条目（证明没有进入 passthrough、索引构建与 trigger 读取成功）。
          2. `warmMs`：同一 harness、同一会话立即第二次调用同一查询计时；索引已缓存，测 warm 搜索与投影扫描（不要求第二次产生新消息）。
          3. `longSessionMs`：向同一 `sessionManager` 追加 300 条 `appendCustomMessageEntry(AVAILABILITY_UPDATE_TYPE, "<system-availability-update>...</system-availability-update>", false, { full: ["measurement-filler-N"], nameOnly: [] })`（N=1..300；带 `details` 数组，名字不与目标技能冲突），再调用同一查询计时；测长会话投影扫描。
        - 输出 `PI_SKILLS_DEFER_MEASUREMENTS <json>`，JSON 至少含 `{ skillCount: 331, deferredCount, sessionEntries: 300, coldStartMs, warmMs, longSessionMs }`；不设机器相关硬阈值，结果记录设计文档 §10。

### F4: behavior CLI 的多轮/压缩场景缺少可执行夹具与 RPC 机制说明 - Severity: Major

*   **Affected Scope:** [line 536](pi-skills-defer-availability-update.md#L536)（item 14 场景清单），Verification [line 624](pi-skills-defer-availability-update.md#L624)；现有 `test/behavior/run-behavior.mjs:270-334,348-510,1672-1745`
*   **Discrepancy Description:** 现有 `runPi` 用 `--no-session` 且单轮；多轮/工具结果/压缩必须用 `createRpcSession` 的多次 `promptAndWait` 与 `compactAndWait`；计划未规定 prompt/plan 序列、`settingsExtra.compaction`、compact 前推送轮次、`firstKeptEntryId` 保留区与旧更新位置、摘要文本计划，以及 `skills_search` toolResult 跨后续用户轮的验证方式。
*   **Rationale:** “压缩后重推”与跨轮去重是 Phase 4 核心断言，缺少机制会不可复现或测不到重推。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** 现有 `compaction` 场景使用 `settingsExtra: { compaction: { enabled: true, reserveTokens: 1, keepRecentTokens: 1 } }`、`createRpcSession` 多轮与 stub 摘要响应；pi 的 `findProjectedCutPoint` 按 `keepRecentTokens` 从末尾保留最近条目。
*   ***Proposed Edit:***
    *   Location: `#### 14. ./test/behavior/run-behavior.mjs（Modify）` 的场景 bullet（line 536）
    *   Change: 在场景清单前增加分工与夹具说明：
        - 使用 `runPi`（`--print --no-session`，单轮）：单次触发角色升级/无 compat 回退、单轮 `fullLimit` 0/溢出、`/skill:` 整轮跳过、无匹配、passthrough/`forceSystemPrompt`/无 reader。
        - 使用 `createRpcSession`（`--mode rpc --no-session`，同进程内存会话，多次 `promptAndWait`）：单会话多轮去重、`skills_search` toolResult 去重、name-only 去重与升级、跨轮字节稳定、压缩后重推、双协议跨轮角色稳定与工具调用续跑。
        - **单会话多轮去重**：`plan: [{type:"text",text:"T1"},{type:"text",text:"T2"}]`；`promptAndWait("database migration","p1")` 后 `promptAndWait("database migration","p2")`；归一化解析 request 1/2：request 2 保留 request 1 的更新条目且该条目索引/角色/字节不变，request 2 的新增消息中不再有列出同一技能的新 `<system-availability-update>`。
        - **`skills_search` toolResult 跨轮去重**：`plan: [{type:"tool",name:"skills_search",args:{query:"database migration"},id:"call_search_gamma"},{type:"text",text:"SEARCH_DONE"},{type:"text",text:"TURN2_DONE"}]`；`promptAndWait("please look around","p1")`（查询不触发自动推送）→ 两次请求（工具调用与工具结果）→ `promptAndWait("database migration","p2")`；断言最新请求的归一化历史含成功 `skills_search` 结果文本（含 gamma），且该请求中不出现列出 gamma 的新 `<system-availability-update>` 条目。
        - **name-only 去重与升级**：`plan` 为两轮 text；`updateFullSkillCount: 1`，第一轮 prompt 同时触发两个 deferred 命中（第二个为 name-only），第二轮 prompt 只命中第二个技能（使其成为排序第一）；断言第一轮完整条目为第一个、第二个为 name-only，第二轮第二个升级为完整描述且不再出现旧 name-only 重复条目（历史中的旧条目保留）。
        - **压缩后重推**：`prepareCase({ plugin: true, config: { ...SEPARATE_CONFIG, updateFullSkillCount: 1 }, data: preseedStore(), settingsExtra: { compaction: { enabled: true, reserveTokens: 1, keepRecentTokens: 1 } } })`；`plan: [{type:"text",text:"TURN1_OK"},{type:"text",text:"TURN2_OK"},{type:"text",text:"COMPACTION_SUMMARY"},{type:"text",text:"COMPACTION_SUMMARY"},{type:"text",text:"POST_COMPACT_OK"}]`。`promptAndWait("database migration","p1")`（在 turn 1 user 之后产生含 gamma 的更新 custom_message）→ `promptAndWait("hello","p2")`（无命中轮，确保旧更新之后还有 user/assistant 条目）→ `compactAndWait("compact-1")`（pi 在 `keepRecentTokens: 1` 下把保留区切在末尾条目；turn 1 的更新位于 turn 2 user 之前，落在 `firstKeptEntryId` 保留区之外，被摘要替换；连续两个 `COMPACTION_SUMMARY` 响应覆盖 split-turn 的历史摘要与 turn-prefix 摘要两条请求）→ `promptAndWait("database migration","p3")`。断言 compact 后请求的投影/历史中没有旧更新条目，最后请求出现新的 gamma `<system-availability-update>` 完整条目；不得依赖旧更新的具体压缩后位置以外的内部 ID。
        - 删除 `context_edit` 加入行为测试的计划（已由 Phase 3 e2e 覆盖）；不加入 reload/resume/fork。

### F5: Phase 4/5 检查点把 opt-in 真实 provider 运行作为必须通过的门控 - Severity: Major

*   **Affected Scope:** [lines 566-570](pi-skills-defer-availability-update.md#L566-L570)（Phase 4 检查点），[line 614](pi-skills-defer-availability-update.md#L614)（Phase 5 检查点），[line 395](pi-skills-defer-availability-update.md#L395)，[line 631](pi-skills-defer-availability-update.md#L631)
*   **Discrepancy Description:** line 395 规定检查点必须全部通过，而 Phase 4 检查点第 4 项与 Phase 5 检查点要求运行需要真实凭据/外网的 `run-real.mjs`（及 Anthropic live opt-in），与默认测试不得依赖真实凭据/外网的红线冲突。
*   **Rationale:** 离线环境的实现者无法通过 Phase 4→5 门控；opt-in 结果只能作为条件性记录。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** 本地 stub 行为测试与 Anthropic 本地 stub 实验已能覆盖默认验证；真实 provider 结果仅用于观察与后续 Open Question 决策。
*   ***Proposed Edit:***
    *   Location: line 395、Phase 4 检查点（lines 566-570）、Phase 5 检查点（line 614）、Verification line 631
    *   Change:
        - line 395 改为：“每个 Phase 末尾给出检查点命令；标记为‘必须通过’的本地检查通过后才能进入下一阶段；标记为‘条件 opt-in’的真实 provider 运行不构成门控。”
        - Phase 4 检查点替换为：
          ```
          **Phase 4 检查点**（必须通过的本地检查）：
          - `podman build -t pi-skills-defer-behavior:local -f test/behavior/Containerfile .`
          - 按 `test/behavior/README.md` 挂载 artifacts 运行容器行为测试，检查 `report.json` `ok: true`（含双协议角色断言与 `requestBytes`）；
          - `bun test/behavior/run-anthropic-payload.mjs`（本地 stub 模式，不读取凭据、不联网），检查退出码为 0 或 1（2 视为脚本/夹具错误，必须修复）且 `REPORT_PATH` JSON 符合 schema；记录 `suggestion` 结果。
          **Phase 4 条件 opt-in（不阻塞阶段推进）**：
          - 有授权的真实凭据时，运行更新后的 `run-real.mjs` 与 `ANTHROPIC_SECRET_PATH` 指向的 Anthropic live 模式，记录 observation 结果到设计文档 §10；无凭据或不允许联网时在设计文档 §10 记录“not run (opt-in)”，不得作为 Phase 5 前提。
          ```
        - Phase 5 检查点改为：“`bun run typecheck`；`bun run test`；复核文档与实现一致；汇总并记录必须通过的本地结果（容器行为 `report.json`、Anthropic 本地 stub JSON、`PI_SKILLS_DEFER_MEASUREMENTS`）到设计文档 §10；条件 opt-in 结果（`run-real` observation、Anthropic live）有则记录，未运行则标注 `not run (opt-in)`，均不阻塞完成。”

### F6: `update.ts` 的 `upgradeAvailabilityMessages` / `supportsSystemUpgrade` 缺少类型签名（zero-decision 残留） - Severity: Major

*   **Affected Scope:** [lines 407-408](pi-skills-defer-availability-update.md#L407-L408)（item 1），Technical Plan [lines 160-161](pi-skills-defer-availability-update.md#L160-L161)、[lines 231-236](pi-skills-defer-availability-update.md#L231-L236)
*   **Discrepancy Description:** 两函数参数与返回元素类型未定义，未说明是否允许 type-only pi import；实现者需自行决定 API 并与 `event.messages` 兼容。
*   **Rationale:** 零运行期 pi 依赖不等于零类型依赖；为保持纯模块与可移植测试，定义自有结构类型并提供泛型保留调用方元素类型。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** `AgentMessage` 未由 `@earendil-works/pi-coding-agent` 根入口公开导出，且各消息类型均有 `role` 与 `timestamp` 字段；用结构化最小类型 + 泛型可避免任何 pi import，同时返回的新 system 对象在结构上兼容 `SystemMessage`。
*   ***Proposed Edit:***
    *   Location: Technical Plan `### 新模块 src/update.ts` 表格 `upgradeAvailabilityMessages`/`supportsSystemUpgrade` 行（lines 160-161）、`### 请求期角色升级`（lines 231-236）与 item 1（lines 407-408）
    *   Change: 在 `src/update.ts` 规格中写明以下导出：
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
        - `eligible === false` 或无匹配时返回 `undefined`；有匹配时返回新数组，仅把 `role === "custom" && customType === AVAILABILITY_UPDATE_TYPE && typeof content === "string"` 的元素替换为 `{ role: "system", content: message.content, timestamp: message.timestamp }`，其余元素原样保留（泛型保留原元素类型）。
        - `supportsSystemUpgrade(model: unknown): boolean` 的完整守卫为：`model !== undefined && model !== null && typeof model === "object"`，再取 `candidate = model as { api?: unknown; compat?: { supportsMidConvoSystemMessages?: unknown } | null }`，返回 `candidate.compat?.supportsMidConvoSystemMessages === true && typeof candidate.api === "string" && AVAILABILITY_SYSTEM_UPGRADE_APIS.has(candidate.api)`。
        - 不导入 `@earendil-works/pi-coding-agent` / `@earendil-works/pi-ai` 的运行时或类型；`test/update.test.ts` 直接用上述结构类型构造测试对象。

### F7: Responses stub 的最小 SSE JSON 字段与请求归一化规则未定 - Severity: Major

*   **Affected Scope:** [lines 522-525](pi-skills-defer-availability-update.md#L522-L525)（item 13），[line 534](pi-skills-defer-availability-update.md#L534)（item 14）
*   **Discrepancy Description:** Responses 计划只列事件名和部分字段，未规定 `data` JSON 必须含 `type`、`output_index`、item `content` 的 `output_text` 形状、function_call 的 `id`/`call_id`/`name`、`response.completed.response.usage` 字段；未定义 `input` 中 system/developer/user/function_call/function_call_output 的归一化及 `instructions` 兼容。
*   **Rationale:** OpenAI SDK 从 `data:` 解析 JSON 后直接产出对象，pi-ai 以 `event.type` 分派并读取上述字段；缺失会使行为测试依赖猜测。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** pi-ai `openai-responses-shared.js:559-713` 明确读取 `event.response.id`、`event.output_index`、`event.item`、`event.delta`、`event.response.status/output/usage`；`usage` 读取 `input_tokens`、`input_tokens_details.cached_tokens`、`output_tokens`、`output_tokens_details.reasoning_tokens`、`total_tokens`。
*   ***Proposed Edit:***
    *   Location: item 13 `新增 Responses SSE 支持`（lines 523-525）与 item 14 `请求解析 helper`（line 534）
    *   Change: 替换为：
        1. **Responses SSE 最小 JSON 帧**（每帧 `event: <type>\ndata: <json>\n\n`；SSE `event:` 只用于可读性，pi-ai 按 `data` JSON 的 `type` 分派）：
           - Text 计划：
             ```text
             {"type":"response.created","response":{"id":"resp_stub_1","object":"response","created_at":1,"status":"in_progress","model":"stub-model","output":[]}}
             {"type":"response.output_item.added","output_index":0,"item":{"id":"msg_stub_1","type":"message","role":"assistant","status":"in_progress","content":[]}}
             {"type":"response.output_text.delta","output_index":0,"item_id":"msg_stub_1","content_index":0,"delta":"STUB_OK"}
             {"type":"response.output_item.done","output_index":0,"item":{"id":"msg_stub_1","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"STUB_OK","annotations":[]}]}}
             {"type":"response.completed","response":{"id":"resp_stub_1","object":"response","created_at":1,"status":"completed","model":"stub-model","output":[{"id":"msg_stub_1","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"STUB_OK","annotations":[]}]}],"usage":{"input_tokens":10,"input_tokens_details":{"cached_tokens":0},"output_tokens":5,"output_tokens_details":{"reasoning_tokens":0},"total_tokens":15}}}
             ```
           - Tool 计划：同一 `response.created`；`response.output_item.added` 的 item 为 `{"id":"fc_stub_1","type":"function_call","call_id":"call_stub_1","name":"read","arguments":"","status":"in_progress"}`（`output_index` 为 0）；`response.function_call_arguments.delta` 为 `{"type":"response.function_call_arguments.delta","output_index":0,"item_id":"fc_stub_1","delta":"{\"path\":\"/tmp/x\"}"}`；`response.output_item.done` 的 item 为 `{"id":"fc_stub_1","type":"function_call","call_id":"call_stub_1","name":"read","arguments":"{\"path\":\"/tmp/x\"}","status":"completed"}`；`response.completed` 的 `response` 的 `status` 为 `"completed"`、`output` 含该 function_call item、`usage` 字段同 text 计划。
           - 所有 `data` JSON 必须含 `type`；`response.output_item.added`/`response.output_text.delta`/`response.function_call_arguments.delta`/`response.output_item.done` 必须含 `output_index`；message item 的 `content` 为 `output_text` 数组；function_call item 必须有 `id`、`call_id`、`name`；`response.completed` 必须带 `response.status` 与 `response.usage` 的 `input_tokens`/`output_tokens`/`total_tokens`（及 `input_tokens_details`/`output_tokens_details`）。
        2. **请求解析与归一化 helper**（completions 与 responses 共用）：
           - `requestSystem(request)`：completions 从 `messages` 找 `role: "system"`；responses 优先使用非空字符串 `body.instructions`，否则拼接 `input` 中 `role === "system" || role === "developer"` 的文本内容，缺失时断言失败（与 `run-real.mjs` 现有实现一致）。
           - `normalizeRequestMessages(request)` 返回 `{ role: string; kind: "message" | "toolCall" | "toolResult"; text: string; name?: string }[]`：completions 取 `body.messages`，每项 `{ role: entry.role, kind: entry.role === "tool" ? "toolResult" : "message", text: messageText(entry) }`；responses 遍历 `body.input`：带 `role` 的 `system`/`developer`/`user`/`assistant` 项取 `content`（字符串或数组的 `text` 字段）映射为对应 role/message；`type === "function_call"` 映射为 `{ role: "assistant", kind: "toolCall", name: item.name, text: item.arguments ?? "" }`；`type === "function_call_output"` 或 `"custom_tool_call_output"` 映射为 `{ role: "tool", kind: "toolResult", text: typeof item.output === "string" ? item.output : messageText({ content: item.output }) }`；其他非消息项跳过。
           - `tailMessages(run, firstRequestIndex, secondRequestIndex)` 使用 `normalizeRequestMessages` 的数组长度切片后 `map(entry => entry.text).join("\n")`；`toolByName(request, name)` 同时匹配 completions 的 `tools[].function.name` 与 responses 的 `tools[].name`；字节稳定断言继续直接比较 raw request body。

### N1: 残留对不存在的 custom-trigger / custom 场景的“删除”指令 - Severity: Nit

*   **Affected Scope:** [line 536](pi-skills-defer-availability-update.md#L536)，[line 563](pi-skills-defer-availability-update.md#L563)
*   **Discrepancy Description:** item 14 写“删除 custom 消息场景（由 e2e 覆盖）”，item 17 写“删除过期的 custom-trigger 删除指令”；当前仓库已无这些内容。
*   **Rationale:** 文件边界中不可验证的“删除”步骤。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** 改为陈述性范围说明即可。
*   ***Proposed Edit:***
    *   Location: line 536 与 line 563
    *   Change: line 536 的“删除 custom 消息场景（由 e2e 覆盖）”改为“custom 消息负例由 Phase 3 的 e2e 覆盖，不加入行为测试场景”；line 563 删除“删除过期的 custom-trigger 删除指令”，改为“README 明确 custom 消息负例与 custom-trigger 由 e2e 覆盖，不进入行为测试”。

### N2: line 451 仍称共享渲染器为 `update.ts` 提供单一格式来源 - Severity: Nit

*   **Affected Scope:** [line 451](pi-skills-defer-availability-update.md#L451)（item 6 Rationale），对照 [line 163](pi-skills-defer-availability-update.md#L163)、[line 409](pi-skills-defer-availability-update.md#L409)
*   **Discrepancy Description:** 文档明确 `update.ts` 不包含渲染逻辑，但 Rationale 仍写共享渲染器为 `update.ts` 提供单一格式来源。
*   **Rationale:** 会让实现者误以为 `update.ts` 需要渲染依赖或调用渲染器。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** 共享渲染器的消费者是 `renderAvailabilityUpdate`、`renderDeferredSection` 与 `takeover.ts`。
*   ***Proposed Edit:***
    *   Location: line 451
    *   Change: 将“并为 `update.ts` 提供单一格式来源”改为“并为 `renderAvailabilityUpdate`、`renderDeferredSection` 与 `takeover.ts` 提供单一格式来源”。

### N3: Verification Plan 仍残留历史测试约定与 fail-soft 归属含糊 - Severity: Nit

*   **Affected Scope:** [lines 621, 631, 633](pi-skills-defer-availability-update.md#L621-L633)
*   **Discrepancy Description:** line 621 保留“临时目录继续使用 `mkdtempSync`”这一测试约定；line 633 把 fail-soft 与真实 CLI 行为测试/独立脚本并列；line 631 称“现有 `run-real.mjs`”。
*   **Rationale:** 验证标准与测试约定混淆；覆盖归属不清。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** fail-soft 由 e2e 故障注入覆盖；真实 CLI 行为测试覆盖消息位置/角色/工具循环等；item 16（更新后 17）已修改 `run-real.mjs`。
*   ***Proposed Edit:***
    *   Location: lines 621, 631, 633
    *   Change:
        - line 621 删除“；临时目录继续使用 `mkdtempSync`”（测试约定不在 Verification Plan 重复）。
        - line 631 将“运行现有 `run-real.mjs`”改为“运行更新后的 `run-real.mjs`”，并明确“条件 opt-in，不阻塞阶段推进；有授权凭据时记录结果，否则在设计文档 §10 标注 `not run (opt-in)`”。
        - line 633 将覆盖归属句改为：“`fail-soft`（推送异常隔离、每会话一次 stderr 诊断与 `session_start` 清理）由 `test/e2e.test.ts` 覆盖；消息插入位置、角色转换、前缀稳定、工具循环与相邻 `user` 消息处理由真实 CLI 行为测试（`run-behavior.mjs`）覆盖；`buildSessionProjection`/`context_edit`、压缩、reload/resume/fork、system 映射与 passthrough 例外由 `test/e2e.test.ts` 与行为测试覆盖；Anthropic 出站格式由独立实验脚本 `run-anthropic-payload.mjs` 覆盖；不用插件 helper 自比。”

### N4: 契约测试的 `renderSkillEntry(skill, true)` 与 `emitContext` 对象语义不精确 - Severity: Nit

*   **Affected Scope:** [lines 497-498](pi-skills-defer-availability-update.md#L497-L498)（item 11）
*   **Discrepancy Description:** `renderSkillEntry` 签名要求 `{ name, description?, location }`，而 contract 测试 `skill()` helper 返回带 `filePath` 的 `SkillInfo`；`emitContext()` 对输入先 `structuredClone`，不能按对象引用断言首条 system 不变；未说明如何装载插件扩展与合成 `context` handler。
*   **Rationale:** 按字面实现会类型不匹配或对克隆后的输入做错误引用断言。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** `runner.js:1023` `let currentMessages = structuredClone(messages)`；`Extension` 结构见 `types.d.ts:1739-1755`；现有 contract 测试只直接 import 内部模块。
*   ***Proposed Edit:***
    *   Location: item 11 `Proposed Changes` 第三、四条（lines 497-498）
    *   Change:
        - 第三条改为：“构造临时 agentDir（`mkdtempSync`，写入 ready 的 `config.json`/`data.json`，设置并在 finally 恢复 `PI_CODING_AGENT_DIR`），用 `discoverAndLoadExtensions([projectRoot], projectRoot, agentDir)` 加载插件扩展；再构造一个合成 `Extension`（`path`/`resolvedPath`/`sourceInfo: createSyntheticSourceInfo(...)`，`handlers: new Map([["context", [handler]]])`，各 `tools`/`commands`/`flags`/`shortcuts`/`messageRenderers` 为空 Map），其中 `context` handler 修改一条 user 消息内容；用 `new ExtensionRunner([...loaded.extensions, synthetic], createExtensionRuntime(), projectRoot, SessionManager.inMemory(projectRoot), {} as ModelRegistry)` 与 `bindCore(noopActions, { getModel: () => model, ...noopContextActions })` 注册；调用 `emitContext([leadingSystem, user, customUpdate])` 后断言 `context` handler 的修改被保留、首条 system 消息的内容与位置不变（深比较 `toEqual`，不比较对象引用；输入经 `structuredClone`）、自有 `customUpdate` 在相同索引被映射为 `role: "system"` 且 content 不变。”
        - 第四条改为：“对照 `formatSkillsForPrompt`：`const entry = { name: skill.name, description: skill.description, location: skill.filePath }; expect(formatSkillsForPrompt([skill], "read")).toContain(renderSkillEntry(entry, true));` 并保持 `renderDeferredSection` 的 golden 断言”。

### N5: resume/fork 用例未提醒 SessionManager 需要 user/assistant 消息才会写会话文件 - Severity: Nit

*   **Affected Scope:** [line 508](pi-skills-defer-availability-update.md#L508)（item 12）
*   **Discrepancy Description:** 若 resume/fork 用例只追加 `custom_message` 就调用 `SessionManager.open`/`forkFrom`，`SessionManager._persist` 因 `_hasConversation()` 为假不会创建会话文件。
*   **Rationale:** 测试会失败或测不到持久化去重路径。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** `session-manager.js:820-843` 仅在存在 `role: "user"` 或 `"assistant"` 的 message 条目时才创建并写入会话文件。
*   ***Proposed Edit:***
    *   Location: item 12 reload/resume/fork bullet（line 508）
    *   Change: 在 “用 `SessionManager.create`/`open`/`forkFrom`（临时 session 文件）构造会话”后补充：“构造持久化会话时先 `appendMessage({ role: "user", content: "first", timestamp: Date.now() })`（至少一条 user 或 assistant 消息，使 `_persist` 创建会话文件）再追加自有 `custom_message`；reload 用 in-memory `SessionManager` 传入新 `loadRunner`，resume 用 `getSessionFile()` 路径调用 `SessionManager.open`，fork 用 `SessionManager.forkFrom(sourceFile, ...)`，三者都以传入已有 `SessionManager` 的新 runner 验证从投影重建去重。”

### N6: 术语与文档指代仍不统一 - Severity: Nit

*   **Affected Scope:** [lines 157, 160, 229, 410, 418, 626, 278](pi-skills-defer-availability-update.md#L157-L278)
*   **Discrepancy Description:** 同一机制混用“system 角色升级”与“请求期角色映射”；line 410 把 `test/update.test.ts` 称为“契约单元测试”；line 278 写“设计文档 §4.7”。
*   **Rationale:** 仓库中“契约测试”专指 `contract.test.ts`；前驱设计小节在本文前文均称“前驱设计”。
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** 统一术语避免读者误判测试层级与文档归属。
*   ***Proposed Edit:***
    *   Location: lines 157、160、229、278、305、410、418、626 及 Verification 相关行
    *   Change:
        - 所有叙述性文字中的“system 角色升级”“角色升级”“角色映射”统一改为“请求期 system 角色映射”；在 Technical Plan 首次出现处加一句：“代码标识符保留 `AVAILABILITY_SYSTEM_UPGRADE_APIS` 与 `supportsSystemUpgrade` 现有命名，文档统称请求期 system 角色映射。”
        - line 410 “按契约单元测试覆盖”改为“按单元测试覆盖”。
        - line 278 “设计文档 §4.7”改为“前驱设计 §4.7”。