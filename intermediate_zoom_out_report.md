# Intermediate Zoom Out Report — Stage 8

**Target:** `/home/brra1n0/myProject/pi-deferred-skills/pi-skills-defer-availability-update.md` (`full file`, lines 1-562)

**Reviewer Lens:** `egm-zoom-out`（Intermediate Re-audit）

**Reviewer Status:**

| Reviewer | Status |
| --- | --- |
| `egm-zoom-out` | completed |

**Baseline read:** `pi-skills-defer-设计.md`, `design_draft.md`, `zoom_out_report.md`, `comprehension_report.md`, `critic_report.md`, `goldfish_review_report.md`；并对照仓库 `src/` 与已安装 pi 1.9.1 源码核验引用行号与工作流。

## Summary

未发现 Blocker。共 **7 项 Major、8 项 Nit**。

核心架构、root-problem 针对性与复用结论成立：`src/update.ts` 仍是纯收集/选择/角色映射模块，渲染复用 `render.ts` / `takeover.ts`，去重不引入持久化或内存会话状态，也未发现新增的投机缓存或抽象。goldfish 报告的修复大多已落地，Stage 5 的 6 项发现中 4 项完全闭合、1 项按作者决定保留、1 项部分闭合。主要残余问题集中在三处：

1. 本轮新增的 Risks & Mitigations 与 Implementation/Verification Plan 之间仍有未兑现的测量与验证承诺，且最坏情况规模估算依赖一个 pi 并未强制执行的 1024 字符描述上限。
2. `context_with_system` 恢复后引入了大量同义规则重述（passthrough 例外、fail-soft、name-only 去重、冷启动），且把例外写入前驱设计 §4.1 的要求没有进入实施清单。
3. 行为测试计划仍要求两项现有测试基础设施无法直接执行或缺少计划内改动的场景（本地 `openai-responses` 验证、custom 消息负例），另有 `warnOnce` 会话级设计仍处于“或/若确有必要”的未决状态。

## Prioritized Findings

### IZO-8-1: 最坏情况上下文增长上界依赖 pi 并未强制执行的 1024 字符描述上限 - Severity: Major
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** `Risks & Mitigations` 上下文增长条（line 301）；关键边界“截断描述的工具结果”（line 282）；渲染规范“不截断 description”（line 216）。
* **Discrepancy Description:** Risks 把最坏情况界定为“每条 description 最长 1024 字符（331 条 description 文本约 33.9 万字符）”，但 `renderAvailabilityUpdate` 明确不截断 description，且 pi 1.9.1 的 `loadSkill` 对超过 1024 字符的 description 只打 warning、仍加载技能（`node_modules/@earendil-works/pi-coding-agent/dist/core/skills.js:85-88, 239-263`），`formatSkillsForPrompt` 也不截断（同文件 299-304）。同时 line 282 自己承认 `skills_search` 会截断超过 1024 字符的描述，说明作者知道描述可超过该值。也就是说，1024 只是 Agent Skills 规范校验提示，不是运行时硬上界；本地一个超长 `SKILL.md` 即可突破该估算，削弱了 design-7-2 要求的 worst-case 量化。
* **Rationale & Recommendation:** 该风险条是 design-7-2 的核心缓解证据，事实前提必须成立。建议二选一：（a）保留“与 pi 一致不截断”的行为，修改 Risks 为“规范合规技能约 33.9 万字符；非合规超长本地 description 不受 1024 限制，受技能目录本地信任边界约束”，并记录该例外；（b）若需要硬上界，对推送/渲染增加与 pi 不同的显式截断（需重新评估与 pi 格式一致性）。同时更新测量预期，避免把 331×1024 当作保证值。

### IZO-8-2: 行为测试计划要求本地验证 `openai-responses`，但现有 stub 与计划均未支持 - Severity: Major
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** `Detailed Implementation Plan` item 13（lines 492-500，尤其 line 499）；`Risks & Mitigations` provider 条（line 303）。
* **Discrepancy Description:** item 13 要求分别对 `openai-completions` 与 `openai-responses` 协议验证 system/developer 角色升级；但现有 `test/behavior/stub-provider.mjs:18` 只匹配 `/r/<runId>/v1/chat/completions`（completions 协议），`test/behavior/run-behavior.mjs:216-247` 只配置 `api: "openai-completions"` 的单一 provider。Implementation Plan 开头声明“所有改动列在下面这一个清单中”，但清单没有修改 `stub-provider.mjs` 或新增 responses stub/模型配置的条目。Risks line 303 又写“行为测试使用本地 OpenAI-compatible stub，保留 OpenRouter Responses opt-in 冒烟”，与 item 13 的本地双协议断言自相矛盾。
* **Rationale & Recommendation:** 目前 `openai-responses` 的本地行为断言不可执行。建议二选一：（a）在 item 13 明确增加 `test/behavior/stub-provider.mjs` 的 Responses 路由、最小 SSE 响应与原始请求体捕获，以及 `models.json` 的 responses provider 配置；（b）把本地行为断言限定为 `openai-completions`，将 `openai-responses` 明确放到 opt-in OpenRouter 冒烟，并同步 item 13、Risks line 303 与 Verification Plan。

### IZO-8-3: 行为测试保留了“自定义消息不触发”，但生成 custom 消息的 helper 已随 Q8 B 删除 - Severity: Major
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** `Detailed Implementation Plan` item 13 line 498；item 14 line 505；`test/behavior/extensions/`（现有仅 `force-prompt.ts`、`foreign-skills.ts`）。
* **Discrepancy Description:** Q8 B 删除了 `test/behavior/extensions/custom-trigger.ts` 以及相关场景，但 item 13 仍列出“触发与跳过：仅 user 消息触发；自定义消息不触发”。真实 CLI 下只有扩展调用 `pi.sendMessage(..., { triggerTurn: true })` 才会产生 `before_agent_start` 的 `messageType === "custom"`；现有 `force-prompt.ts` 与 `foreign-skills.ts` 只修改 `systemPromptOptions`，不会产生 custom 消息。e2e item 12 line 487 已用直接驱动事件覆盖该负例，behavior 计划中的同一项缺少可执行入口。
* **Rationale & Recommendation:** 删除 item 13 的“自定义消息不触发”真实 CLI 场景并注明由 e2e 覆盖，或明确保留一个最小 helper 扩展并在计划文件清单中列出。item 14 的“删除 custom-trigger 相关说明”若无现存说明也应清理，避免计划描述不存在的改动。

### IZO-8-4: `warnOnce` 会话级诊断仍停留在“或/若确有必要”的未决状态，且现有去重按完整消息文本 - Severity: Major
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** Goal 7（line 48）；`before_agent_start` fail-soft（line 246）；session events（line 258）；不变量表（lines 276-277）；决策记录（line 293）；Risks（line 307）；item 8（line 454）。现有实现：`src/index.ts:49, 84-90, 282-293`。
* **Discrepancy Description:** 文档同时写“复用或扩展现有 `warnOnce` 机制：若每会话重置确有必要，则新增会话级 warning helper（固定诊断键、集合在 `session_start` 清空）”与“每会话最多一次……会话级键在 `session_start` 清空”。既有 `warnOnce` 按完整消息字符串在实例级 `Set` 中去重（`src/index.ts:49,84-90`），且 `warned` 不在 `session_start` 清空；新诊断文本包含 `<message>`，异常文本变化时同一会话会输出多次。另起一个带独立 Set 的 session-scoped helper 又会重新引入 ZO-5R2-5 要求避免的重复 warning 状态。“若确有必要/或”把本应确定的实现决策留给了实现阶段。
* **Rationale & Recommendation:** 选定一个具体机制：让 `warnOnce` 接受稳定 key（或让 availability-update 诊断使用固定消息、把细节并入同一行），在现有 `session_start` handler 只清除该 key；删除各处“或/若确有必要”的替代方案和并行 helper 选项。若决定复用现有 `warnOnce` 语义（实例级一次），则同步修改 Goal 7 / Risks 的“每会话最多一次”表述。

### IZO-8-5: passthrough 例外要求写入前驱设计 §4.1，但实施清单未包含该修改，引用说明也漏列 §4.1 - Severity: Major
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** Goals #6（line 47）；`context_with_system` handler（line 252）；决策记录（line 292）；Risks（line 308）；Implementation item 18（lines 530-537）；前驱设计 `pi-skills-defer-设计.md` §4.1 就绪判定与 passthrough 段（lines 191-193）；引用说明（line 8）。
* **Discrepancy Description:** 文档四处要求“该例外同步写入前驱设计 §4.1 与契约 #12”（§4.1 当前仍写事件路径不修改 skills/sections，未提 `context_with_system` 例外），但 item 18 只列“§4 新增 availability-update 小节”与“契约 #12 显式写入例外”，没有明确修改 §4.1 既有 passthrough 段；line 8 的前驱引用说明也列了 §4.2/§4.4/§4.7 却漏了 §4.1（以及正文计划里引用的 §4.3）。
* **Rationale & Recommendation:** 在 item 18 中增加明确的 §4.1 修改条目（修订 passthrough 段，说明 `context_with_system` 请求期角色映射例外），并把 §4.1（以及 §4.3）补入 line 8 引用列表；同时核对 §5 事件接线表的 `context_with_system` 行是否写明该例外。

### IZO-8-6: 规范性规则仍被重复 6-10 次，style-7-4 仅部分闭合 - Severity: Major
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** 全文：passthrough 例外 lines 47, 85, 252, 277, 292, 308, 455, 489, 537；每会话警告/fail-soft lines 48, 246, 258, 276-277, 293, 307, 454；name-only 去重/无上限 lines 45, 59, 185-187, 287, 301, 360-364；冷启动扫描 lines 149, 291, 306。
* **Discrepancy Description:** goldfish 将 `style-7-4` 标为 PROPOSE FIX，但本轮恢复 `context_with_system` 与新增 Risks 后，同一规范仍以近似全文形式出现在 Goals、Technical Plan、决策记录、Risks、Alternatives、Implementation Plan、Verification Plan 与测试说明中。重复已经产生不一致（如 IZO-8-4、IZO-8-5），后续实现若只改一处，其余文本会漂移。
* **Rationale & Recommendation:** 保留 Goals/Technical Plan 为唯一规范定义；Risks 只写“风险 + 缓解结果/引用”，决策记录与 Alternativas 改为简短交叉引用，测试清单只列断言目标。优先合并 passthrough 例外与 warnOnce/fail-soft 的重复段（当前各 7-9 处）。

### IZO-8-7: Risks/Goal 8 承诺的测量与 opt-in 观察未进入 Implementation/Verification Plan - Severity: Major
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** Technical Plan line 149；Risks lines 301, 305-306, 309；Goal 8（line 49）；Verification Plan lines 552-563（尤其 Optional Real Provider Smoke line 561）；Implementation item 13 lines 495-500。
* **Discrepancy Description:** 文档承诺了多项验证动作，但计划/验证段没有对应任务或验收标准：
  * 每个 epoch 冷启动扫描耗时，在长会话与 300+ 技能 fixture 上测量（line 149/306）；
  * 每轮 `buildSessionProjection()` 扫描耗时，在长会话 fixture 上测量（line 305）；
  * 行为测试记录典型与最坏场景的请求体大小（line 301）；
  * Goal 8 / Risks line 309 的 opt-in 真实模型观察：模型是否在收到推送后无需额外 `skills_search` 即读取至少一个命中技能、每轮推送字符规模，以及结果不理想时的回退/关闭记录。
  Verification Plan line 561 仅要求运行现有 `run-real.mjs` 确认无回归并补 system 角色/工具循环冒烟；Implementation Plan 也未列入修改 `run-real.mjs`，更没有上述耗时/体积测量项。另外 line 301/306 称“行为 fixture 为 331”，但 331 是 Containerfile 安装在 `/root/.agents/skills` 的全局 ECC 技能数，现有行为测试隔离 `HOME`/agent 且不读取该全局目录，并非现成行为 fixture。
* **Rationale & Recommendation:** 在 Implementation Plan 与 Verification Plan 中明确列出：(1) 如何构造 300+ 技能与长会话 fixture（不能假定现有 331 全局技能可用）；(2) 冷启动与投影扫描计时的测量方式与记录位置；(3) 典型/最坏请求体大小记录；(4) Goal 8 opt-in 冒烟的具体观察指标、脚本改动（`run-real.mjs`）与回退决策记录。若这些只是探索性问题而非承诺，则把 Risks/Goal 8 的措辞降级为“待评估”，不要写成既定验证项。

### IZO-8-8: 渲染/测试计划残留过期引用、遗漏共享 helper 提取与条目顺序规范，且残留内部评审编号 - Severity: Nit
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** Technical Plan lines 164, 191-216；Implementation item 4 lines 423-426；item 10 line 469。
* **Discrepancy Description:**
  * line 423 说导出的 `LOAD_HINT` 供“`update.ts` / `renderAvailabilityUpdate` 的 notice 复用”，但 line 164 已明确 `update.ts` 不含渲染；
  * line 191 说 `renderAvailabilityUpdate` 与 `renderDeferredSection` 共享 `"Use the skills_search tool to see what a skill does, then <LOAD_HINT>`”片段，但该句实际归属 `buildNotice()`（`src/render.ts:52-58`），`renderDeferredSection` 只接收已生成的 notice 字符串；item 4 也没有明确要求抽取共享 notice 句 helper；
  * 格式样例显示 full 条目在前、name-only 条目在后，但规范没有把“条目顺序（hits 顺序，full 先于 nameOnly）”写成规则，精确文本测试需要该规则；
  * item 10 line 469 残留内部评审编号 `ZO-5R2-6`，对后续实现者是无关的过程痕迹。
* **Rationale & Recommendation:** 删除 `update.ts` 过期引用，把共享片段归属改为 `buildNotice` 并在 item 4 写出抽取方式；在格式规范/测试清单明确条目顺序；删除 `ZO-5R2-6` 过程编号或改写为技术理由。

### IZO-8-9: e2e 计划未说明如何为 `context_with_system` 测试提供 `ctx.model` - Severity: Nit
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** Implementation item 12 line 489；现有 `test/e2e.test.ts:61-67`；`node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/runner.js:174, 657-660`。
* **Discrepancy Description:** item 12 要求 e2e 测试兼容 `api`/`compat` 为 true、false 及非白名单 API 时的 `context_with_system` 行为，但现有 harness 直接构造 `ExtensionRunner` 且未 `bindCore`，`runner.getModel` 默认返回 `undefined`，`ctx.model` 为空。设计草案曾写“扩展 Harness 的 `ExtensionRunner` 绑定（补齐 contextActions.getModel 等）”，最终计划删掉了这一步。
* **Rationale & Recommendation:** 在 item 12 增加明确条目：在测试 harness 中设置 `runner.getModel`（或调用 `bindCore` 提供 contextActions）返回带 `api`/`compat` 的合成模型，否则这些用例无法覆盖白名单与非白名单分支。

### IZO-8-10: `collectSentSkills` 未定义畸形 `toolResult.details.hits` 的容错语义与测试 - Severity: Nit
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** `collectSentSkills` rule 3（line 176）；item 1（line 392）；item 2（line 403）。
* **Discrepancy Description:** 文档对自有 `custom_message.details.full` / `details.nameOnly` 规定了逐字段校验（缺失、非数组、含非字符串时忽略对应字段），但对 `skills_search` 的 `message.details.hits` 只说“读取每个 `hit.name`（字符串）”，没有规定 `details` 缺失、`hits` 非数组或元素 `name` 非字符串时如何处理。会话文件解析不做校验（`session-manager.js:169-170`），畸形 toolResult 可能让 `collectSentSkills` 抛异常，落入整段推送 try/catch，导致本轮（及后续同投影轮次）静默不推送。
* **Rationale & Recommendation:** 明确 `details.hits` 的防御性校验规则（例如仅接受数组，逐条读取字符串 `name`，其余忽略），并在 `test/update.test.ts` 与 `custom` details 畸形用例并列覆盖。

### IZO-8-11: Prompt-injection 缓解措辞把 XML 转义与指令式文本混为一谈 - Severity: Nit
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** Risks 第一条（line 299）；item 10（line 468）；item 13（line 496）。
* **Discrepancy Description:** Risks 写“行为测试使用含 XML 元字符与指令式文本的 description 验证输出被转义”，但 `escapeXml` 只转义 XML 元字符；指令式文本会原样进入上下文，不会被“转义”或中和，同一条 bullet 前半句也正确说明它“不阻止描述文本自身的提示注入”。测试描述容易被误读为指令式文本受到缓解。
* **Rationale & Recommendation:** 改写为“行为测试验证 XML 元字符被转义；指令式文本保持普通不可信内容（不中和），补偿控制为技能目录的本地信任边界与只注入元数据/固定 notice”，使测试目标与已声明的信任边界一致。

### IZO-8-12: Anthropic 白名单实验未说明在 `anthropic-messages` 不在白名单时如何产生 system 更新请求 - Severity: Nit
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** Implementation item 3（lines 408-415）；Open Question 2（line 74）；Verification Plan line 558。
* **Discrepancy Description:** 实验脚本要求驱动“第 k 轮请求含 `[user_k, system_update_k]`”的 Anthropic-compatible 两轮对话，用于裁决是否把 `anthropic-messages` 加入白名单；但初始白名单不包含该 API，插件在真实配置下不会把自定义消息映射为 system。计划没有说明脚本如何绕过这一前提（直接构造带中段 system 消息的 pi-ai 请求、测试专用环境变量/临时白名单，还是扩展脚本注入）。
* **Rationale & Recommendation:** 在 item 3 写清实验的输入构造方式与它不会改变生产白名单（例如脚本直接调用 pi-ai 的 Anthropic 转换路径或使用仅测试可见的 override），确保实验可复现且不会被误解为提前启用生产能力。

### IZO-8-13: 全 name-only 场景的 notice 句与既有 decision #41“仅混排场景才用 Some”存在措辞张力 - Severity: Nit
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** 渲染格式样例与 notice 规范（lines 195-215，尤其 line 212 与 line 215）；前驱设计 decision #41（`pi-skills-defer-设计.md:594`）与 §4.2（line 226）。
* **Discrepancy Description:** 新 name-only notice 固定为 `Some skills matching the current message are listed by name only...`，并在 `updateFullSkillCount: 0` 时用于全部条目都是 name-only 的块（line 215）。前驱设计 §4.2/decision #41 明确 rationale 是“仅混排场景才用 Some”，全 name-only 的 separate 块用 `The following skills...`。虽然新句子的“matching the current message”不同于“in this list”，不算严格矛盾，但同一产品中两种全 name-only 块使用不同范围句，且 line 211 声称与 decision #44 一致，读者可能怀疑该用哪句。
* **Rationale & Recommendation:** 明确决策：若全 name-only 的 availability-update 块沿用 `Some skills matching...`，在文档说明其不同于 separate 块的原因（例如“匹配当前消息的技能可能未被列出”）；否则在无 full 条目时使用 `The following skills...` 变体并补测试。避免仅靠“两套 notice”隐含覆盖全部场景。

### IZO-8-14: Alternative D 仍保留“所有 provider 兼容；前缀缓存稳定”的未校准断言 - Severity: Nit
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** Alternative D Pros（line 338）；Open Question 3（line 75）；`design-7-4 / style-7-1 / style-7-8` 修复范围。
* **Discrepancy Description:** goldfish 将 `design-7-4 / style-7-1 / style-7-8` 标为 PROPOSE FIX，并要求校准 Alternative D 的 provider-uniformity / prefix-cache claims。当前 Alternative D 的 Pros 仍写“`convertToLlm` 将 `custom` 转为 `user` 文本，所有 provider 兼容；前缀缓存稳定”，而 Open Question 3 明确各 provider 适配器对相邻 user 消息行为尚未验证。虽然它属于被拒备选方案的 Pros，仍与正文校准后的证据口径不一致。
* **Rationale & Recommendation:** 将 Pros 改为意图/设计目标（例如“设计上可走所有 provider 的 convertToLlm 路径；相邻 user 消息的适配器行为待 Open Question 3 验证”），或删除“所有 provider 兼容；前缀缓存稳定”的断言。

### IZO-8-15: Open Question 1 的“受保护降级路径”属于未证明需要的兼容复杂度 - Severity: Nit
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** Open Question 1（line 73）；Implementation 前提说明（line 382）与 Verification Host Version Check（line 559）。
* **Discrepancy Description:** 对 pi 1.9.0 缺失 `context_with_system` / `buildSessionProjection` / `ProjectedSessionEntry` 的可能，文档同时提出“上调 peer 下界”或“提供受保护降级路径”。后者会为尚未证实的旧版本缺失引入运行时能力探测与双路径分支，而项目已有明确的 peer 区间 `>=1.9.0 <2.0.0` 可调整。
* **Rationale & Recommendation:** 保持 YAGNI：若 1.9.0 核验失败，直接上调 peer 下界到 `>=1.9.1 <2.0.0` 并同步文档/打包断言；仅当有真实用户依赖 1.9.0 且能力探测极小时再考虑降级路径。当前建议只写单一决策规则。

## Verification of Goldfish Fixes and New Mitigations

### 1. Risks & Mitigations（design-7-1 等）
- 已新增独立 H2 节（lines 297-310），覆盖 prompt injection/trust boundary、`display:false` 透明度、上下文增长、deferred→default 切换、provider 差异与白名单、`context_edit`、投影扫描开销、冷启动扫描、推送失败隔离、passthrough 角色映射、可发现性假设、兼容性前提，共 12 项，结构满足 Blocker 要求。
- 上下文增长条目给出 331 技能与约 33.9 万字符量化并记录接受风险，但 1024 字符上限并非 pi 强制约束（IZO-8-1）。
- prompt-injection 测试措辞与转义能力不完全一致（IZO-8-11）。
- section 与 Technical Plan/决策记录重叠较多（IZO-8-6）。

### 2. `context_with_system` 恢复与 passthrough 例外（G2、style-7-2）
- 机制在 Overview（line 20）、Goal #5（line 46）、术语（line 85）、数据流（lines 137-145）、请求期角色升级（lines 219-226）、handler（lines 248-253）、不变量表（lines 272, 277）、决策记录（line 292）、Risks（lines 303, 308）、Alternatives D/E、Implementation item 8/12/13/18 与 Verification Plan 中保持一致：compat flag + 初始白名单 `openai-completions` / `openai-responses`，其余 `custom→user`；passthrough 只跳过新推送与 section/skills 修改，不停止历史自有消息的角色映射。
- 对照 pi 1.9.1 源码核验：`context_with_system` 在 `context` handlers 与 `restoreSystemMessages` 之后运行（`runner.js:1021-1079`）；`transformContext` 先于 `convertToLlm`（`agent-loop.js:265-273`）；`convertToLlm` 对 system 原样返回、custom 转 user（`messages.js:83-131`）；`resolveTranscript`/`collapseSystemMessages` 与 `renderSystemMessageUpdate` 行为与文档一致；`buildSessionProjection` 结构/字段归属与 `context_edit` 语义一致（`session-manager.js:259-283`）。
- 残余：前驱设计 §4.1 修改未入清单、line 8 引用漏 §4.1（IZO-8-5）；重复描述（IZO-8-6）；Anthropic 实验启用方式未说明（IZO-8-12）；e2e 模型注入缺失（IZO-8-9）。

### 3. 去重规则（完整描述 + name-only、context_edit、压缩、工具结果）
- `collectSentSkills` 字段归属（lines 166-179）与 pi 1.9.1 `ProjectedSessionEntry` / `CustomMessageEntry` / `ToolResultMessage` 类型一致；`messages.length === 0` 跳过、`isError !== true`、`details.full`/`nameOnly` 独立字段校验、`context_edit` 非空替换保留元数据计数、`replacement === null` 跳过、不并入 defaultNames、无内存/磁盘状态均已写明。
- `selectAvailabilityUpdate` 规则（lines 181-187）与 Goal #2/#4、Risks、Alternative H、测试项一致；name-only 按名称去重与升级语义清晰，`fullLimit` 负值/0 语义明确。
- 残余：`details.hits` 畸形输入未定义（IZO-8-10）；context_exec/branch/compaction 行为在 pi 源码核验通过；`ZO-5R2-2` 删除 custom 分支已在设计/计划中执行，但 behavior 负例缺 helper（IZO-8-3）。

### 4. 冷启动说明（G4）
- Technical Plan line 149、决策记录 line 291、Risks line 306 均说明 `ensureSearchIndex()` 每 epoch 首次推送评估同步读取全部 deferred `SKILL.md`；单文件异常由 `src/index.ts:214-218` 捕获并降级 `triggers = []`（行号核对无误）；整体推送有 try/catch。方向正确，未引入投机持久缓存。
- 残余：测量承诺未进入 Verification Plan（IZO-8-7）；“331 行为 fixture”表述不准确（同 IZO-8-7）。

### 5. 通知格式样例与渲染复用（comp-6-1、G5b、ZO-5R2-6）
- 样例（lines 195-208）完整闭合：notice 为 `<system-availability-update>` 内首行裸文本，无 `<notice>` 包装、notice 后无空行；two notice variants 与 read/bash/indirect 三种 `LOAD_HINT` 均给出，和 `src/render.ts:9-13` 一致；`updateFullSkillCount: 0` 使用 name-only 文案并列入单测；XML 转义、不截断 description、无 reader 不生成消息均已写明。
- `renderAvailabilityUpdate` 已移入 `render.ts`，`renderSkillEntry` 与 `takeover.ts` 共享，`update.ts` 只做收集/选择/角色映射；`takeover.ts` 删除私有条目渲染器并保持逐字节输出，符合复用目标。
- 残余：item 4 的 `update.ts` 过期引用/共享片段归属/条目顺序/内部评审编号（IZO-8-8）；全 name-only 的 “Some” 措辞（IZO-8-13）。

### 6. Implementation Plan 与 Verification Plan
- 20 项文件清单覆盖 `src/update.ts`、`test/update.test.ts`、`run-anthropic-payload.mjs`、`render.ts`/`takeover.ts`/`types.ts`/`config.ts`/`index.ts`、单元/契约/e2e/行为/打包测试、README、设计文档、CLAUDE.md、CHANGELOG；`config.test.ts` 负值→0、`isError !== true`、`fullLimit=0`、`/skill:` 残余文本跳过、context_edit、fail-soft、passthrough 例外均有测试项；已移除 `custom-trigger.ts` 与 author 归因、D/E 字段统一、H4 提升。
- 残余：本地 `openai-responses` stub 修改未列（IZO-8-2）；behavior custom 负例不可执行（IZO-8-3）；`warnOnce` 机制未定（IZO-8-4）；测量与 opt-in 观察未列（IZO-8-7）；harness `getModel` 未列（IZO-8-9）；Anthropic 实验输入构造未说明（IZO-8-12）；Alternative D 仍有未校准断言（IZO-8-14）；1.9.0 降级路径为多余分支（IZO-8-15）。

### 7. Stage 5 六项发现闭合情况
| Stage 5 ID | 状态 | 说明 |
| --- | --- | --- |
| `ZO-5R2-1` | 已闭合 | lines 263-265、445、462 明确有限负数截断为 0、非数字/非有限回退默认值，与 `src/config.ts:38-41` 一致。 |
| `ZO-5R2-2` | 已闭合（设计/计划） | custom 触发分支已从 Goal 1、Non-Goals、数据流、skip 条件、Alternative I 与计划中删除；残余仅是 behavior 负例缺少生成 custom 消息的入口（IZO-8-3）。 |
| `ZO-5R2-3` | 按作者决定保留 | 作者选择 name-only 排名信号；Risks 记录了增长上界，但 1024 上界事实需修正（IZO-8-1）。 |
| `ZO-5R2-4` | 已闭合（moot） | custom 分支删除后不再需要 `contentText` 查询提取；文档无 `contentText` 残留。 |
| `ZO-5R2-5` | 部分闭合 | 已明确不复制独立布尔标记、复用/扩展 warning 机制；但“若确有必要/或”与现有 `warnOnce` 按完整消息文本去重、实例级 Set 的事实仍未收口（IZO-8-4）。 |
| `ZO-5R2-6` | 已闭合（大部分） | `renderAvailabilityUpdate` 移入 `render.ts`，共享 `renderSkillEntry`/`LOAD_HINT`，takeover 复用；残余 item 4 的过期 `update.ts` 引用与共享 helper 归属表述、内部编号（IZO-8-8）。 |

### 8. Comprehension / Critic 新增内容的干扰检查
- 术语与约定（lines 81-91）、pi 宿主接口与源码依据表（lines 93-106）解决了 fresh-reader 理解缺口，未引入新的架构方向或矛盾；引用行号/行为与 pi 1.9.1 源码核对一致。
- 新增内容的主要副作用是规范重复（IZO-8-6）和计划/验证遗漏（IZO-8-2、IZO-8-7、IZO-8-9），而不是新的错误概念；无新的 YAGNI 模块或持久化状态。
- `run-anthropic-payload.mjs` 作为 Open Question 2 的受控实验产物有明确边界且为作者 Q13 决定，不视为过度设计；应只补充实验输入方式说明（IZO-8-12）。

## Overall Simplicity Verdict

设计仍解决同一 root problem（deferred 技能漏召回）且以最小数据流实现：不修改系统提示词首部、不新增 store 字段/锁、去重完全来自 pi 现有会话投影、渲染复用现有模块。`context_with_system` 恢复是当前最大的复杂度来源（白名单、请求期映射、passthrough 例外、模型切换与 Anthropic 实验），但属于作者明确决定且已有清晰的隔离点（`update.ts` 纯函数 + `context_with_system` 独立 handler），无需再增加抽象。建议优先处理 IZO-8-1 至 IZO-8-7 的事实/计划一致性问题，再收敛重复规则文本。