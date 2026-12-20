## pi-skills-defer-设计.md

- §1.3 仍将 `anthropic-messages` 描述为「待实验」；实际本地 stub 实验已完成（`test/behavior/run-anthropic-payload.mjs`，`ok: true`、`suggestion: "add-whitelist"`，见 §10 第十轮），生产白名单仍保持 `openai-completions` 与 `openai-responses`。

## pi-skills-defer-availability-update.md

- 头部 `Status` 仍为 `Proposed`，未反映 Phase 1–5 已落地并通过验证的实现状态。
- Open Questions（以及 Non-Goals、Alternative E）仍按「待实验/尚未验证」表述：Question 1 的本地 stub 实验已完成（`ok: true`、`suggestion: "add-whitelist"`；生产白名单本次不修改，live opt-in 为 `not run (opt-in)`）；Question 2 已在本地 stub 的 `openai-completions` 与 `openai-responses` 上验证，其它适配器仍未验证。
- 未记录本次实施结果与实现差异（例如 `src/takeover.ts` 保留私有 `renderNameOnlyEntry` 但已改为委托共享 `renderSkillEntry`，`escapeXml` import 已移除）。
- 3 处源码行号引用 `src/index.ts:214-218` 已过期；当前 `ensureSearchIndex()` 内的单文件读取降级 `try/catch` 位于 `src/index.ts:227-231`。

## README.md

No drift detected.

## CLAUDE.md

No drift detected.

## test/README.md

- §2 末尾「契约测试与自证式测试」小节仍写 `pi-skills-defer-设计.md` §10 为「第五至第九轮」，未包含本轮第十轮。

## test/behavior/README.md

- 「Results and probes」未列出本轮新增的 9 个 availability-update 行为场景（双协议角色、`fullLimit` 溢出/0、`/skill:` 跳过、无匹配/passthrough/`forceSystemPrompt`/无 reader 跳过、多轮去重、`skills_search` 结果去重、name-only 升级、压缩重推、Responses 工具循环），也未说明 custom 消息负例、custom 触发、`/reload`/resume/fork 与 `context_edit` 由 `test/e2e.test.ts` 覆盖、不进入行为测试（设计要求见 Phase 4 #18）。
- 未记录当前干净容器结果（38/38 核心场景、3/3 strict probes、pi 1.10.0、`maxRequestBytes: 8971`）。

## CHANGELOG.md

No drift detected.
