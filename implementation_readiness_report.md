# Implementation Readiness Report — Stage 9

**Target:** `/home/brra1n0/myProject/pi-deferred-skills/pi-skills-defer-availability-update.md`
**Active DetailedRange:** lines 380-562（`## Detailed Implementation Plan` 至文件末尾；FeatureRange lines 1-379 仅作背景）
**Document Standard:** `/home/brra1n0/.claude/plugins/cache/egm/egm/0.1.1/resources/document_standards/implementation-readiness-standard.md`
**Date:** 2026-12-20

---

## Overall Readiness Verdict

**FAIL（不通过）** — DetailedRange 未满足 Implementation Readiness Standard 的核心原则（fresh implementer 不猜测、不询问即可一次做对），实现被阻塞。

判定依据：

1. **文件边界（Target Scope & File Boundary）不成立**：计划声明“所有改动列在下面这一个清单中”，但 item 13 要求的本地 `openai-responses` 验证、真实 CLI 自定义消息负例、`/reload` / resume / fork 场景、`package.json` peer 调整与 `test/contract.test.ts:243` 的断言同步均依赖清单外文件或未列出的 harness 改造；`test/behavior/stub-provider.mjs`、`test/behavior/run-behavior.mjs`、`test/contract.test.ts`、`./package.json`、`run-real.mjs` 均无对应条目。这是 2 项 Blocker 的直接来源。
2. **Zero-Decision Rule 不成立**：`warnOnce` 会话级诊断机制仍为“复用或扩展 / 若每会话重置确有必要”的未决选择；pi 1.9.0 缺失 API 时的“或提供受保护降级路径”没有决策规则；`LOAD_HINT` vs `loadHint` helper、`escapeXml` 条件清理、README clamp 文档、Anthropic 实验输入构造、测量与 opt-in 观察任务均未定。
3. **测试计划不可执行**：现有 e2e harness 未注入 `ctx.model` 且未暴露 `SessionManager`；行为 harness 硬编码 `--no-session` 且 `/reload` 不是 RPC 命令；Anthropic 实验在白名单不含 `anthropic-messages` 时如何产生中段 system 消息未说明。
4. **Phasing & Checkpoints 缺失**：编号清单顺序与开头声明的推进顺序不一致（测试排在配置/渲染/接线之前），且按清单顺序执行会破坏可构建/可测试状态（item 6 先加必填 `Config.updateFullSkillCount`，item 7 才提供默认/解析；item 1 新增 `src/update.ts`，item 16 才更新打包 allowlist）。
5. **IZO-8 遗留缺陷未闭合**：IZO-8 指出的五类 plan 缺陷（openai-responses stub、custom 负例 helper、warnOnce 机制、§4.1 清单、测量任务）在 DetailedRange 中全部原样存在。

生产代码项 1、4-8 相对可执行（存在若干类型/渲染精度与决策问题），但整个计划无法按现状一次性执行。

---

## Reviewer Status

| Reviewer | Status |
| --- | --- |
| `egm-implementation-readiness` | completed |
| `egm-codebase-details` | completed |
| `egm-style` | completed |

**Finding 汇总（去重后）:** Blocker **2** / Major **16** / Nit **7**（另见文末 Background Residuals）。

---

## Prioritized Findings (Blockers -> Major -> Nits)

### B1: 行为测试要求本地验证 `openai-responses`，但现有 stub、provider 配置、请求解析与文件清单均不支持 - Severity: Blocker
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
* **Affected Scope:** Detailed Implementation Plan item 13 lines 492-500（尤其 line 499）、item 14 line 505、文件清单 lines 384-550；Verification Plan line 557；背景 Risks line 303；`test/behavior/stub-provider.mjs:18`；`test/behavior/run-behavior.mjs:216-248, 283-300, 522-540`。
* **Discrepancy:** item 13 要求分别对 `openai-completions` 与 `openai-responses` 协议验证推送消息以 `system`/`developer` 角色出现、无 section 包装且跨轮字节稳定；但 `stub-provider.mjs:18` 只匹配 `/r/<runId>/v1/chat/completions` 并返回 Chat Completions chunk SSE，`writeModels`（`run-behavior.mjs:216-248`）只定义 `api: "openai-completions"` 的单一 `stub` provider 且无 `compat` 字段，`runPi`/`createRpcSession` 硬编码 `--provider stub --model stub-model`，请求断言 helper（`requestSystem` / `toolByName` / `tailMessages`，lines 522-578）假设 `request.json.messages` 与 `tools[].function.name`，而 Responses 请求使用 `input`/扁平 tools 与 Responses SSE 事件。清单中没有修改 `stub-provider.mjs` 或 `run-behavior.mjs` 的条目。背景 Risks line 303 又写“行为测试使用本地 OpenAI-compatible stub，保留 OpenRouter Responses opt-in 冒烟”，与 item 13 自相矛盾。此外“`system`/`developer` 角色”没有按协议分别给出期望角色。
* **Rationale & Recommendation:** 实现者必须编辑清单外文件并自行设计 Responses stub/解析，直接违反文件边界与零决策。二选一并写入清单：(a) 新增 `./test/behavior/stub-provider.mjs`（Modify）与 `./test/behavior/run-behavior.mjs`（Modify，按 provider/model 选择模型与请求解析）条目，规定 Responses 路由路径、最小 Responses SSE 事件格式、原始请求体捕获与 `models.json` 的 `api: "openai-responses"` + compat 配置；(b) 本地行为断言限定 `openai-completions`，`openai-responses` 明确移至 opt-in `run-real.mjs` / OpenRouter 冒烟，并同步 item 13、Risks line 303 与 Verification Plan。无论哪种，都写明各协议期望角色（`system` 或 `developer`）。

### B2: “自定义消息不触发”真实 CLI 场景缺少 helper，item 14 还要求删除不存在的文档 - Severity: Blocker
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
* **Affected Scope:** item 13 line 498、item 14 line 505；`test/behavior/extensions/`（现有仅 `force-prompt.ts`、`foreign-skills.ts`）；e2e item 12 line 487。
* **Discrepancy:** item 13 仍列“自定义消息不触发”场景，但 Q8 B 删除 `custom-trigger.ts` 后，现有 helper 都只修改 `event.systemPromptOptions`，没有任何扩展调用 `pi.sendMessage(..., { triggerTurn: true })` 产生 `messageType === "custom"` 触发；清单的新建文件仅 `update.ts`、`update.test.ts`、`run-anthropic-payload.mjs`。item 14 line 505 又要求“删除 custom-trigger 相关说明”，但 `test/behavior/README.md` 中已不存在该内容。
* **Rationale & Recommendation:** 场景不可执行且“所有改动已列出”不成立。删除 item 13 的该行为场景并注明由 e2e item 12 直接驱动事件覆盖，同时删除 item 14 的过期删除指令；或新增最小 helper 扩展的 Create 条目（写明 `sendMessage(..., { triggerTurn: true })` 行为、文件名与 CLI 调用方式）并纳入 allowlist。

### M1: `warnOnce` 会话级 fail-soft 诊断机制仍未决，且与现有实例级按全文去重实现冲突 - Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
* **Affected Scope:** item 8 line 454、item 12 line 488；背景 Goal 7 line 48、Technical Plan line 246、session events line 258、不变量表 lines 276-277、决策记录 line 293、Risks line 307；`src/index.ts:49, 84-90, 282-293`。
* **Discrepancy:** 计划同时写“复用或扩展现有 `warnOnce` 机制：若每会话重置确有必要，则新增会话级 warning helper（固定诊断键、集合在 `session_start` 清空）”与“通过共享 warning 机制（复用/扩展 `warnOnce`，会话级键在 `session_start` 清空）”。现有 `warnOnce(message)` 以完整消息字符串为键存入实例级 `Set`，不区分会话、`session_start` 不清空，且自动添加 `[pi-skills-defer] ` 前缀；新诊断含变量 `<message>`，异常文本变化时同一会话会重复输出；若清空整个 `warned` 集合又会改变既有 applyCatalog/store 警告语义；把已带前缀的消息传入旧 helper 还会产生双前缀。
* **Rationale & Recommendation:** 这是 Zero-Decision Rule 违规。选定一个具体方案并同步全部引用，例如扩展为 `warnOnce(key, message)`（`key = "availability-update-failed"`，`message` 不含前缀，由 helper 统一加一次 `[pi-skills-defer] `），在现有 `session_start` handler 只删除该 key，删除所有“或/若确有必要/复用或扩展”措辞；补充测试：同一会话两次不同异常文本只输出一次、`session_start` 后再次失败重新输出一次。item 12 同时写明如何让 `buildSessionProjection()` 或渲染抛错（spy/mock 对象）以及 stderr 捕获通道（`console.error` 或 `process.stderr.write`）。

### M2: passthrough 例外要求写入前驱设计 §4.1 与 §5，但 item 18 与引用说明均遗漏 - Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
* **Affected Scope:** item 18 lines 526-538（line 532 清单、line 537 契约 #12）；line 8 引用说明；背景 lines 47, 252, 292, 308, 455；`pi-skills-defer-设计.md:8, 191-193 (§4.1), 404-413 (§5), 464 (契约 #12)`。
* **Discrepancy:** 文档四处要求“显式例外同步写入前驱设计 §4.1 与契约 #12”，但 item 18 只列“§4 新增 availability-update 小节”与“契约 #12 显式写入例外”，没有明确修改 §4.1 既有“就绪判定与 passthrough”段落（仍写事件路径不修改 skills/sections，未提 `context_with_system`）；§5 事件接线表新增的 `context_with_system` 行是否记录该例外也未写明；line 8 的前驱引用说明列了 §4.2/§4.4/§4.7，却漏掉正文引用的 §4.1 与 §4.3。
* **Rationale & Recommendation:** 权威设计文档实施后会自相矛盾。在 item 18 增加显式条目：修订 §4.1“就绪判定与 passthrough”段说明 passthrough 跳过新推送与 section/skills 修改但 `context_with_system` 仍对历史自有 `custom_message` 执行请求期角色映射；确认 §5 `context_with_system` 行写明该例外；将 §4.1、§4.3 补入 line 8。

### M3: Risks / Goal 8 承诺的测量与观察任务未进入实施与验证计划；331 fixture 与 1024 上界前提失实 - Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
* **Affected Scope:** Goal 8 line 49、Technical Plan line 149、Risks lines 301, 305-306, 309、item 13 lines 492-500、Verification Plan lines 552-563；`test/behavior/run-behavior.mjs:20-64`；`test/behavior/Containerfile:12`；`test/README.md:64-70`；`test/behavior/README.md:18-28, 94-103`。
* **Discrepancy:** 背景承诺：(a) 每 epoch 冷启动 `ensureSearchIndex()` 扫描耗时与每轮 `buildSessionProjection()` 扫描耗时，需在长会话与 300+ 技能 fixture 上测量（lines 149, 305-306）；(b) 行为测试记录典型与最坏场景请求体大小（line 301）；(c) Goal 8 / Risks line 309 的 opt-in 真实模型观察：模型是否无需额外 `skills_search` 即读取至少一个命中技能、每轮推送字符规模、不理想时回退/关闭记录。计划与 Verification Plan 均无对应 fixtures、测量方法、记录位置、验收阈值或脚本改动（未列修改 `test/behavior/run-real.mjs`）。另外 line 301 称“行为 fixture 为 331”不实：run-behavior 每次隔离 agent 目录下只有 5-6 个技能，331 是 Containerfile 装到 `/root/.agents/skills` 的全局 ECC 技能，行为测试隔离 HOME/agent 且不读取它们；1024 字符描述上限也非 pi 强制约束（超出时仅 warning 仍加载，`renderAvailabilityUpdate` 不截断，见 IZO-8-1），不能作为最坏上界测量基线。
* **Rationale & Recommendation:** 在实施清单与 Verification Plan 明确列出：(1) 300+ 技能与长会话 fixture 的生成方式/文件；(2) 冷启动与投影扫描的计时埋点、命令、记录位置与判断标准；(3) 典型/最坏请求体大小的记录字段（如 `report.json` 新字段）与非 1024 硬上界口径；(4) 如需保留 Goal 8 观察，新增 `run-real.mjs` 修改条目、观察指标与回退记录位置，否则把 Goal 8/Risks 措辞降级为待评估。

### M4: e2e 测试依赖的 harness 能力缺失：`ctx.model` 注入、SessionManager 暴露、消息落盘与故障注入未说明 - Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
* **Affected Scope:** item 12 lines 482-490（尤其 lines 486, 488, 489）、item 11 lines 477-478；`test/e2e.test.ts:29-33, 56-71, 113-128`；pi `runner.js:174, 630-660`、`types.d.ts:252-253`、`session-manager.d.ts:140-145, 279-337`。
* **Discrepancy:** 现有 `loadRunner` 直接 `new ExtensionRunner(..., SessionManager.inMemory(projectRoot), ...)` 且未调用 `bindCore`，`getModel` 默认返回 `undefined`，`ctx.model` 为空，item 12/11 的白名单 API、compat true/false 与非白名单 API 用例无法通过；`loadRunner` 丢弃了 `SessionManager` 实例，且直接 `emitBeforeAgentStart` 不会把返回的 custom 消息持久化为 `custom_message` 条目，二轮去重必须显式 `appendCustomMessageEntry` / `appendMessage` / `appendContextEdit` 追加；fail-soft 用例只说“模拟抛出异常”，未定拦截机制与 stderr 捕获方式。
* **Rationale & Recommendation:** 在 item 12 增加显式 harness 改造条目：暴露/保留 `SessionManager`（用于追加 `custom_message`、`toolResult`、`context_edit`、compaction 条目）；通过 `bindCore` 提供 `contextActions.getModel` 或等价测试 setter 注入带 `api`/`compat` 的合成模型；写明如何在两轮间持久化返回消息；写明 projection/render 故障注入方式与 stderr 捕获断言。

### M5: pi 1.9.0 前提留下架构二选一；`package.json`、`contract.test.ts` 等版本断言未入清单 - Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
* **Affected Scope:** 前提说明 line 382；Verification Plan line 559；文件清单 lines 384-550；背景 Open Questions line 73；`package.json:35-41`；`test/packaging.test.ts:55-67`（line 62）；`test/contract.test.ts:243`；`CLAUDE.md:7`；item 16 line 517、item 19。
* **Discrepancy:** line 382 写“上调 peer 下界至 `>=1.9.1 <2.0.0`（或提供受保护降级路径）”，Verification 只写“据此维持或上调”，没有确定决策规则，违反 Zero-Decision Rule，且“受保护降级路径”为未证实需要的复杂度。line 382 提到同步 `package.json`，但 `./package.json` 不在 20 项文件清单中；item 16 提到的“`package/package.json` peer 检查断言”实为项目 `package.json` 的断言（`test/packaging.test.ts:62`）；`test/contract.test.ts:243` 也独立断言 `>=1.9.0 <2.0.0`，遗漏会失败；`package.json` 有三个 peer 依赖（`pi-agent-core`、`pi-ai`、`pi-coding-agent`），未说明哪些调整；`CLAUDE.md:7` 的版本声明也在 item 19 中未列出。同时没有可执行的 1.9.0 核验命令/方法。
* **Rationale & Recommendation:** 指定单一规则（建议：若 1.9.0 缺少任一 API，统一上调相关 peer 下界至 `>=1.9.1 <2.0.0`，删除“受保护降级路径”）；把 `./package.json`、`./test/contract.test.ts`、`CLAUDE.md` 版本声明纳入清单并写明确切字段/断言；给出获取并检查 1.9.0 源码的具体命令。

### M6: Anthropic payload 实验脚本无输入构造方式、命令、输出 schema 与真实 provider 观察契约 - Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
* **Affected Scope:** item 3 lines 408-415；Verification Plan line 558；Open Question 2 line 74；背景 line 158。
* **Discrepancy:** 脚本要驱动第 k 轮含 `[user_k, system_update_k]` 的 Anthropic-compatible 两轮对话以裁决白名单，但初始白名单不含 `anthropic-messages`，`supportsSystemUpgrade` 返回 false，插件不会把自有消息映射为 system；计划未说明脚本如何在不改变生产行为的前提下产生中段 system 消息（直接调用 pi-ai Anthropic 转换路径、测试专用 override，或临时白名单）。也没有本地/容器运行的精确命令、JSON 输出 schema 与确定性的建议规则；“输出机器可读结果（包含是否建议加入白名单）”无字段定义；line 415“真实出站 payload 证据”对本地 stub 捕获而言口径失准；真实 Anthropic opt-in 观察（line 558“确认无缓存断裂与 400 风险”）无脚本/命令/记录位置。
* **Rationale & Recommendation:** 写明输入构造路径并声明不启用生产白名单行为（如脚本直接构造带中段 system 消息的 pi-ai 请求）；定义结果 JSON 字段、通过/失败判定与退出码；给出两种环境的运行命令；把“真实出站 payload”改为“本地 stub 捕获的请求体”，真实 provider 缓存观察单列为具名 opt-in 步骤并写明 HTTP 状态、归一化前缀一致性等可观测指标及记录位置（设计文档 §10）。

### M7: 行为测试 `/reload`、resume、fork 去重场景无法由现有 harness 执行 - Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
* **Affected Scope:** item 13 lines 492-500（line 497）；`test/behavior/run-behavior.mjs:283-300, 354-369, 451-509`；pi `rpc-types.d.ts:14-136`、`agent-session.js:1737-1746`。
* **Discrepancy:** `runPi` 与 `createRpcSession` 均硬编码 `--no-session`，每次调用使用 `SessionManager.inMemory` 且不写会话文件，resume / `switch_session` 需持久化 sessionPath 文件；`/reload` 是交互式内建命令，不是扩展命令，RPC `prompt()` 只分派扩展命令且 `RpcCommand` 无 reload，发送 "/reload" 会当作普通消息发给模型；`fork` 可作为 RPC 命令在内存中运行但计划未给调用方式。计划也未说明多轮去重需要同一 RPC 进程或持久化会话。
* **Rationale & Recommendation:** 在 item 13 / `run-behavior.mjs` 条目中写明如何启用持久化会话（session 文件路径、`--continue`/`--resume`/`--fork` 或 RPC `fork`/`switch_session`）、如何以非交互方式触发 `/reload`（例如测试 helper 扩展命令或新 RPC 步骤），并给压缩场景定义确保旧推送落在保留区之外的 fixture 流程；或将 reload/resume/fork 明确限定到 e2e 并记录范围调整。

### M8: 缺少显式阶段与检查点，且编号顺序会破坏可构建/可测试状态 - Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-style`
* **Affected Scope:** 计划导语 lines 380-382 与 items 1-20（lines 384-550）；标准 “Phasing & Checkpoints”。
* **Discrepancy:** 导语声明顺序“纯模块 → 配置类型 → 渲染复用 → 事件接线 → 测试 → 文档同步”，实际编号为测试(2-3) → 渲染(4-5) → 配置类型(6-7) → 事件接线(8) → 其余测试(9-16) → 文档(17-20)，且无阶段边界与每阶段验证门。按编号顺序执行时：item 6 先给 `Config` 加必填字段而 item 7 才加默认/解析，`tsc` 失败；item 1 先新增 `src/update.ts` 而 item 16 才更新打包 allowlist，`packaging.test.ts` 失败。
* **Rationale & Recommendation:** 将清单划分为有依赖顺序的阶段（如 阶段1 纯模块+单测 → `typecheck`+`vitest update`；阶段2 配置/渲染+相关测试 → `typecheck`+相关单测；阶段3 事件接线+e2e → 全量单测/e2e；阶段4 行为测试与容器；阶段5 文档与打包），每阶段给出检查点命令；把 `types.ts` 与 `config.ts` 放同阶段，把打包 allowlist 与新源文件放同阶段，Anthropic 实验列为其后独立阶段。

### M9: Verification Plan 的 Provider Matrix 条目不可执行 - Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-style`
* **Affected Scope:** Verification Plan line 560；Open Question 3 line 75；Risks line 303。
* **Discrepancy:** “在目标 provider 适配器上验证相邻同角色 `user` 消息与 system 角色升级行为；记录合并/重排差异（Open Question 3）”未定义“目标 provider 适配器”，无具体 provider/model 清单、凭据/命令、结果记录文件、通过标准或发现合并/重排后的处置规则；实施清单中也没有对应任务或文件改动。
* **Rationale & Recommendation:** 列出确切适配器/api（至少 `openai-completions`、`openai-responses`，以及待定的 `anthropic-messages`）、每项的调用方式（本地 stub 或 opt-in 真实 provider）、记录位置（如设计文档 §10）、判定标准与后续动作；若仅探索性，降级为 Open Question。

### M10: Detailed Plan 大段复述 Technical Plan 规范，产生双真源与已有漂移 - Severity: Major
* **Reviewer Lens:** `egm-style`, `egm-codebase-details`
* **Affected Scope:** items 1, 4, 6, 7, 8, 18, 19（lines 386-455, 526-544）对比 Technical Plan lines 151-294。
* **Discrepancy:** 文件条目几乎逐段复述导出规则、`collectSentSkills` 6 条规则、`selectAvailabilityUpdate`、`upgradeAvailabilityMessages`、配置解析、`before_agent_start` 序列、`context_with_system` 行为、notice/格式规则与设计文档编辑清单，且已经出现漂移：“只读集合” vs `Set`（line 158）、`update.ts` 渲染职责（lines 423, 428 vs 164/396）、`fullLimit` vs `updateFullSkillCount`（lines 160/183 vs 445）、`model.compat` vs 可选链（line 395 vs 223）。
* **Rationale & Recommendation:** 规范定义只在 Goals/Technical Plan 单点维护；Detailed Plan 每个文件条目只写文件特定 delta、已定签名与具体测试断言，并交叉引用 Technical Plan 小节或规则名；同时统一上述漂移措辞。

### M11: 多处实现/文档选择仍以“或/若/条件删除”留给实现者 - Severity: Major
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** lines 423, 433, 523, 558, 563（line 382 见 M5，line 505 见 B2）。
* **Discrepancy:** “导出 `LOAD_HINT`（或等价 `loadHint(reader: FileReadTool): string` helper）”；“调整 import（如果 `escapeXml` 不再直接使用则移除）”；“含负数/clamp 语义若文档约定需要”；“在干净容器或本地运行”；“或明确标注为待实验项”。这些均把设计或文档决定留给实现者，违反 Zero-Decision Rule。
* **Rationale & Recommendation:** 逐项定稿：明确单一导出（常量或函数签名二选一）；改为指令式“移除不再使用的 `escapeXml` import”；明确 README 是否记录负数语义并给出句子；为 Anthropic 实验选定默认环境并给命令；把“或明确标注为待实验项”替换为枚举的待实验项清单及其门控决策。

### M12: `src/update.ts` 的类型/守卫规格不完整，畸形 `details.hits` 未定义 - Severity: Major
* **Reviewer Lens:** `egm-style`, `egm-codebase-details`, `egm-implementation-readiness`
* **Affected Scope:** item 1 lines 390-395、item 2 line 403；背景 rule 3 line 176、不变量表 line 277；pi `session-manager.js:169-170, 238-257, 316-326`。
* **Discrepancy:** “只读集合”与 Technical Plan line 158 的 `Set([...])` 不一致；“最小化的结构类型（只描述 `sourceEntry`、`messages` 等字段）”未枚举确切字段、可空性与 TS 形状；`supportsSystemUpgrade` 写成 `model.compat.supportsMidConvoSystemMessages === true`，没有 `model !== undefined` 与可选链，但测试要求 `model` 为 undefined 返回 false；替换对象 `{ role: "system", content, timestamp }` 未说明 `timestamp` 来源（应为原消息字段）；rule 3 只写“读取每个 `hit.name`（字符串）”，未规定 `message.details` 缺失/非对象、`hits` 非数组、元素非对象或 `name` 非字符串时的处理，会话文件无 schema 校验，畸形条目会让 `collectSentSkills` 抛错并触发整段 try/catch，静默抑制后续推送，且单测无对应用例。
* **Rationale & Recommendation:** 给出确切结构类型声明与字段可选性，明确集合类型（如 `ReadonlySet<string>` 或 `Set<string>`），写出精确守卫表达式 `model !== undefined && model.compat?.supportsMidConvoSystemMessages === true && AVAILABILITY_SYSTEM_UPGRADE_APIS.has(model.api)`，说明 `timestamp` 复制自原 custom 消息；补充 `details.hits` 防御规则（仅接受对象 `details` 与数组 `hits`，逐条取字符串 `name`，其余忽略）及 `test/update.test.ts` 畸形用例。

### M13: 渲染计划残留过期引用、共享 helper 归属错误、通知选择条件与条目顺序未定义 - Severity: Major
* **Reviewer Lens:** `egm-style`, `egm-codebase-details`, `egm-implementation-readiness`
* **Affected Scope:** item 4 lines 423-428、item 5 lines 433-434；背景 lines 164, 191-216；`src/render.ts:9-13, 52-58, 77-84`。
* **Discrepancy:** line 423 说 `LOAD_HINT` 供“`update.ts` / `renderAvailabilityUpdate`”复用，与 line 164/396“`update.ts` 不含渲染”矛盾；line 191 说 `renderAvailabilityUpdate` 与 `renderDeferredSection` 共享 `"Use the skills_search tool to see what a skill does, then <LOAD_HINT>"` 片段，但该句实际属于 `buildNotice()`（`render.ts:52-58`），`renderDeferredSection` 只接收已生成 notice；item 4 未要求把 `buildNotice()` 重构到共享 helper，可能产生第三份拷贝；line 425 把“`updateFullSkillCount: 0` 全部 name-only 时使用 name-only 文案”写成渲染器逻辑，但应为 `nameOnly.length > 0` 决定通知变体；格式样例 full 在前 name-only 在后，但未写成条目顺序规则（hits 顺序，full 先于 nameOnly），精确文本测试需要；line 428 再次声称共享渲染器“为 `update.ts` 提供单一格式来源”；line 433 的 import 清理为条件式。
* **Rationale & Recommendation:** 删除所有 `update.ts` 的渲染引用；明确共享 notice/load-hint helper 归属 `render.ts` 并写明 `buildNotice()` 改为调用它；把通知选择条件定义为 `nameOnly.length > 0`；在格式规范与 item 10 写明条目顺序；把 `escapeXml` 清理改为直接指令。

### M14: 现有测试覆盖与逐字节一致性的断言被高估，缺少 golden 基线 - Severity: Major
* **Reviewer Lens:** `egm-style`, `egm-implementation-readiness`
* **Affected Scope:** item 5 line 434、item 10 line 468、item 11 lines 477-478；`test/render.test.ts`；`test/behavior/run-behavior.mjs`（separate/takeover 场景）。
* **Discrepancy:** 现有 `test/render.test.ts` 中 `renderDeferredSection` 与 takeover 测试使用 `toContain` 而非整块精确断言，仅 `buildNotice` 有 `toBe`；行为测试对 native default 条目与 notice 做逐字节检查，但 deferred 条目/块只按 name/location/无 description 检查，不校验整块字节或顺序。因此 line 434“现有行为测试与单测确保无回归”、line 468“保留现有 `buildNotice` / `renderDeferredSection` 精确断言”与实际覆盖不符；line 478“`renderDeferredSection` 与现有输出逐字节一致”未指明基线来源；“完整条目与 pi 条目格式一致”也未明确“字节相等”。
* **Rationale & Recommendation:** 按实际覆盖校准措辞；新增显式期望整块字符串或重构前捕获的 golden fixture 覆盖 `renderDeferredSection`、takeover 条目与 availability-update 条目；对 full 条目断言与 `formatSkillsForPrompt` 的 `renderSkillEntry` 输出逐字节相等，并写明基线来源。

### M15: item 8 关键接线步骤过于密集，跳过条件与返回值表述不精确 - Severity: Major
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** item 8 lines 453-455（对照 item 12 line 487、背景 line 238）。
* **Discrepancy:** line 453 一句串接触发检查、跳过条件、查询截断、索引查询、投影重建、选择渲染与返回值；line 455 同样串接注册、模型判定、映射与返回。跳过条件简写为“显式 `/skill:` 加载”，漏掉 Technical Plan line 238 的关键限定“解析出的技能块名称存在于当前技能目录”，照此实现会让陈旧/畸形 `/skill:` 块跳过推送，与 item 12 line 487“陈旧/非法技能名不跳过”矛盾；“否则维持当前返回”含糊（当前返回为 `undefined`）；`customType`/`content`/`details` 未在原地给出确切值。
* **Rationale & Recommendation:** 拆成编号子步骤（触发守卫 → 跳过谓词 → 查询与索引 → collect → select/render → 返回），写出精确 `/skill:` 规则（`parseSkillBlock(event.prompt)` 返回块且块名存在于当前技能目录），明确无结果返回 `undefined`，并写出 `customType: AVAILABILITY_UPDATE_TYPE`、`content: renderAvailabilityUpdate(...)`、`details: { full, nameOnly }` 或精确交叉引用。

### M16: 若干绝对化声明与防御性免责措辞超出证据或无可执行决策 - Severity: Major
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** lines 406, 457, 468, 469, 500, 555, 558, 561, 562, 563。
* **Discrepancy & 建议动作:**
  * lines 406, 469“唯一产生点”：消息文本也来自 `buildNotice`/渲染，信封来自 `index.ts`，`update.ts` 不渲染 → **CALIBRATE** 为“核心逻辑集中点”/“渲染职责集中点”。
  * line 457“保证插件簿记问题不破坏会话”“保持既有的 section 与缓存不变量”：超出局部 try/catch 与未验证 provider 证据 → **CALIBRATE** 为“使推送评估异常不影响已完成的 `applyCatalog` 与 options 写回；在已验证模型上保持消息位置与字节稳定（provider 差异见 Open Question 3）”。
  * line 468“无条目时不渲染（由调用方保证）”：未定义渲染器返回值 → **DROP** 括号并规定渲染器行为或调用方不调用，测试写期望值。
  * line 500“真实 CLI 的 provider 请求体是唯一能验证……的证据”：绝对排他 → **CALIBRATE** 为“是验证真实宿主路径的最终依据；单测与 mock 事件无法覆盖这些宿主路径”。
  * line 555“临时目录继续使用 `mkdtempSync`，不引入集中式清理”：历史约定非验证标准 → 从 Verification Plan 删除或 **RELOCATE** 到测试约定条目；line 562 lint 说明与 line 554 重复可合并。
  * line 558“确认无缓存断裂与 400 风险”不可量测 → **CALIBRATE** 为具体可观测指标（HTTP 状态非 400、跨轮归一化前缀一致、可用缓存字段）。
  * line 561“如有支持……的已验证真实模型”：开放条件 → 指定模型/脚本改动或删除。
  * line 563“或明确标注为待实验项”：笼统逃生口 → **CALIBRATE** 为枚举的待实验项及门控决策，并正确区分 fail-soft 属于 e2e 而非真实 CLI 行为。

### N1: item 6 配置注释“0 表示全部命中降级为 name-only”不准确 - Severity: Nit
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** item 6 line 439。
* **Discrepancy:** 选择规则会排除已发送完整描述与已列出的 name-only 名字，因此不是“全部命中”都列出。
* **Rationale & Recommendation:** 改为“0 表示不分配完整描述名额；达到阈值且未发送、未列出的命中以 name-only 列出”，与 Technical Plan line 186 对齐。

### N2: item 9 配置测试断言表述语法混乱 - Severity: Nit
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** item 9 line 462。
* **Discrepancy:** “`resolveConfig` 返回字段与版本不符时整体回退行为不受影响”把两个不相关断言混在一起且语义含混。
* **Rationale & Recommendation:** 拆为“断言 `resolveConfig` 返回 `updateFullSkillCount` 字段”与“版本不符时整体回退（含该字段回退默认值）”。

### N3: item 10 保留无意义的内部评审编号 `ZO-5R2-6` - Severity: Nit
* **Reviewer Lens:** `egm-style`, `egm-implementation-readiness`
* **Affected Scope:** item 10 line 469。
* **Discrepancy:** `ZO-5R2-6` 对 fresh implementer 无意义；“唯一产生点”亦过强（见 M16）。
* **Rationale & Recommendation:** 删除内部编号，改写为“精确文本格式集中在 `render.ts` 并由 `test/render.test.ts` 覆盖”。

### N4: item 11 契约测试断言措辞含糊 - Severity: Nit
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** item 11 lines 477-478。
* **Discrepancy:** “prompt/tool 状态不被我们的映射污染”不是明确属性；“完整条目与 pi 条目格式一致”不够精确。
* **Rationale & Recommendation:** 改为具体断言：context handler 的修改被保留、首条 system 消息对象/内容/位置不变、自有 custom 被映射、共享 `renderSkillEntry` 输出与 pi `formatSkillsForPrompt` 条目逐字节相等。

### N5: 文档同步条目过于密集，存在缺动词与指代不明 - Severity: Nit
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** item 18 lines 532-537、item 19 line 543。
* **Discrepancy:** line 536“§9 状态、§10 新增本轮决策与实验记录”缺动词且“本轮”对 fresh implementer 无明确指代；line 532/543 用分号串联多项文档改动，难以逐项核验。
* **Rationale & Recommendation:** 按目标小节拆为独立 bullet 并显式写动词（如“更新 §9 实现状态；在 §10 记录本次变更决策与实验记录；更新 §11……”），写明具体变更。

### N6: 术语不统一 - Severity: Nit
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** lines 397, 453, 455, 487, 498, 499, 523, 561, 382, item 18。
* **Discrepancy:** line 397 对 `update.test.ts` 写“契约测试覆盖”，而本仓库“契约测试”专指 `contract.test.ts`；“角色映射 / 角色升级 / system 角色更新”混用；“`custom` 消息 / 自定义消息”混用；“clamp”与“截断”混用；“设计文档”“前驱设计”“`./pi-skills-defer-设计.md`”混用。
* **Rationale & Recommendation:** 统一为“单元测试”、“请求期 system 角色映射”（或统一“角色升级”）、“`custom` 消息”、“截断为 0”，并对设计文档使用全路径或首次定义简称。

### N7: Host Version Check 与前提说明重复，且 `convertToLlm()` 核验范围不清 - Severity: Nit
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** line 382、Verification Plan line 559。
* **Discrepancy:** 两处重复列出 1.9.0 API 核验；line 559 说“核验 `convertToLlm()` 对 `custom` 的转换行为”但未限定 pi 1.9.0，而 Technical Plan lines 100/147 已确认 1.9.1/1.10.0。
* **Rationale & Recommendation:** 保留一处说明已核验版本，另一处只写 1.9.0 的增量核验项；明确 `convertToLlm()` 只需在 1.9.0 复核。

---

## Background Residuals (outside Active DetailedRange, affecting plan consistency)

以下 IZO-8 遗留项位于 FeatureRange（lines 1-379），但会直接影响 DetailedRange 的测试/验证要求，供修订时一并处理：

- **Risks line 301 的 1024 字符上界前提**（IZO-8-1）：pi 对超长 description 仅 warning 仍加载，渲染不截断；测量与最坏情况口径需修正（见 M3）。
- **Risks line 299 的 prompt-injection 测试措辞**（IZO-8-11）：`escapeXml` 不中和指令式文本，item 10/13 的测试目标应写成“验证 XML 元字符被转义；指令式文本作为普通不可信内容保留”。
- **Notice 全 name-only 措辞张力**（IZO-8-13，lines 211-215 对比前驱 decision #41）：明确全 name-only 的 availability-update 块是否沿用 `Some skills matching...` 及其理由，或改用 `The following...` 变体。
- **Alternative D 未校准断言**（IZO-8-14，line 338）：“所有 provider 兼容；前缀缓存稳定”与 Open Question 3 未验证状态不一致，应校准为设计目标。

---

## 对 DetailedRange 的明确结论

- **Detailed Implementation Plan（lines 380-550）与 Verification Plan（lines 552-563）不通过 Implementation Readiness Standard。**
- 当前状态 **阻塞实现**：必须先解决 B1、B2 两项 Blocker（补齐文件边界与可执行测试入口/测试基础设施改动），并收口 M1-M16 中的零决策项、harness 改造、§4.1 文档清单、测量/观察任务、阶段检查点与渲染/类型精度问题；完成后需重新评审。
- 生产源码项 1、4-8 的总体方向与既有符号引用经核验准确（`src/index.ts:214-218`、`src/render.ts:9-13` 等行号与 pi 1.9.1 导出均核实无误），无需改变架构方案；问题集中在计划的可执行性、文件边界、测试基础设施规格、未决选择与文档一致性。