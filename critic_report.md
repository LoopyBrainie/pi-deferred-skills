# Goldfish Review Report — Stage 7 (Critic Review)

**Target:** `/home/brra1n0/myProject/pi-deferred-skills/pi-skills-defer-availability-update.md` (`lines 1-276`)

**Reviewers:** `egm-design`, `egm-structural`, `egm-style`

**GoldfishContext:** `design_draft.md`, `pi-skills-defer-设计.md`

## Reviewer Status

| Reviewer | Status |
| --- | --- |
| `egm-design` | completed |
| `egm-structural` | completed |
| `egm-style` | completed |

## Summary

One Blocker, eight Major findings, and eleven Nit findings after deduplication. Findings shared by multiple reviewers are merged and list all contributing lenses.

## Prioritized Findings (Blockers -> Major -> Nits)

### design-7-1 / structural-7-1: Missing Risks & Mitigations section - Severity: Blocker
* **Reviewer Lens:** `egm-design`, `egm-structural`
* **Affected Scope:** Document-wide; related content at lines 46, 50-62, 187-207 (Technical Plan), and the absence between lines 208-275. Feature Spec Standard sections "Risks & Limits" and "Requirements: Risks & Mitigations".
* **Discrepancy Description:** The standard requires the specification to explicitly identify potential failure modes, security implications, scalability limits, and how they will be mitigated. The document has a "关键边界与决策记录" section and failure-isolation rules, but no dedicated Risks & Mitigations section; security implications are essentially absent, and scalability claims are qualitative. The baseline design doc (`pi-skills-defer-设计.md` §6 "边界与风险") has such a section, so this is a template/required-section gap. The feature injects skill metadata into model context as a user-role message (`display: false` hides it from TUI), so trust-boundary/prompt-injection and transparency risks should be addressed even if `escapeXml` prevents XML tag breakout.
* **Rationale & Recommendation:** Add an H2 `Risks & Mitigations` section covering at minimum: failure modes (push fail-soft), prompt injection and trust level of skill descriptions injected via `custom → user`, invisibility of `display: false` messages to the user, unbounded context growth (see `design-7-2`), per-turn projection scanning cost, provider compatibility assumptions (`design-7-4`), compaction re-injection behavior, and concrete mitigations for each.

### design-7-2: Unbounded name-only per-message growth and accumulated full descriptions lack quantification or mitigation - Severity: Major
* **Reviewer Lens:** `egm-design`
* **Affected Scope:** Lines 16, 43-44, 56, 204, and Alternative H lines 257-261.
* **Discrepancy Description:** The design caps only full-description entries per message (`updateFullSkillCount`, default 3). It imposes no cap on the number of name-only entries in a single message and no total bound on full descriptions accumulated across an uncompressed context. With hundreds of deferred skills (the project's own behavior fixture uses 331), one broad query can emit all matching threshold-passing skills as name-only entries in a single large message; across turns, up to every deferred skill's full description (each up to the Agent Skills description limit) can accumulate until compaction, and the same can happen again after each compaction. The spec acknowledges "上限为当前 deferred 技能总数" but gives no token/cost estimate, no worst-case size, and no mitigation beyond name dedupe.
* **Rationale & Recommendation:** Quantify the worst-case per-message and per-context token/byte footprint for a realistic skill count, and either add a per-message name-only cap or token-aware truncation, or explicitly record the accepted risk with a concrete bound and compaction re-injection analysis. Reflect the chosen mitigation in the Risks & Mitigations section.

### design-7-3: Complete-description dedup invariant is false across a deferred→default tier transition - Severity: Major
* **Reviewer Lens:** `egm-design`
* **Affected Scope:** Goals #2 line 41, `collectSentSkills` rule 5 line 125, and baseline epoch behavior in `pi-skills-defer-设计.md` §4.1 (E3).
* **Discrepancy Description:** The invariant that the automatic channels (`<available_skills>` and `<system-availability-update>`) never send the same skill's full description twice in one uncompressed context is false across a deferred→default tier transition. Scenario: a deferred skill is pushed with its full description, then a `/skills` pin change (E3) or reload changes it to default; the next system prompt renders it in `<available_skills>` with its description while the earlier update message remains in the session projection. Rule 5 excludes default names from `collectSentSkills` because default skills are not in the deferred search index, which prevents default→push duplicates but not push→default duplicates.
* **Rationale & Recommendation:** Either narrow the stated invariant to the deferred/search channels and explicitly document that promotion to default can re-render the description, or define and test the intended behavior for deferred→default transitions.

### design-7-4 / style-7-1 / style-7-8: Provider-uniformity, prefix-cache, and tested-outcome claims exceed the evidence - Severity: Major
* **Reviewer Lens:** `egm-design`, `egm-style`
* **Affected Scope:** Lines 18, 44, 103-106, Alternative D line 237, and contract/behavior test plan references.
* **Discrepancy Description:** The specification asserts that `convertToLlm()` converting `custom` messages to `user` text blocks is provider-uniform and preserves prefix caching for all providers, and Alternative D says "`custom → user` 已解决技能可发现性并保持前缀缓存稳定，且在全部 provider 一致". The cited source basis covers pi's message ordering and `convertToLlm()` conversion, not provider adapter behavior across OpenAI, Anthropic, Google, etc. In particular, the feature produces adjacent same-role messages (the triggering user message followed by a user-role update message); whether every adapter accepts, merges, or reorders that consistently is not demonstrated. The existing behavior tests use a local OpenAI-compatible stub and optional OpenRouter Responses smoke, which does not establish the universal claim. The document status is Proposed and the implementation/verification plan is not yet executed, so "已解决" asserts a tested outcome that does not yet exist.
* **Rationale & Recommendation:** Cite the pi adapter contract or narrow the claim to verified versions/providers; state the intended effect and current evidence separately (for example, "设计目标是缓解漏召回；`convertToLlm()` 路径已在 pi 1.9.1/1.10.0 核验；真实模型行为待行为测试验证"). Add contract/provider-matrix coverage for the custom→user path and adjacent user-role messages, or record the unverified provider behavior as an Open Question. Apply `CALIBRATE` to the corresponding statements.

### design-7-5: Under-recall justification, success criteria, and opt-out story are incomplete - Severity: Major
* **Reviewer Lens:** `egm-design`
* **Affected Scope:** Problem lines 22-34, Goals line 40, Alternative A lines 215-219, config section lines 179-183.
* **Discrepancy Description:** The feature's central justification—that pull-only discovery causes under-recall because the model does not know a relevant skill exists—is an unbacked model-behavior assertion, and the spec provides no success metric or validation method for whether auto-push improves discovery or increases context overhead. Also, there is no opt-out for users who intentionally prefer the previous pull-only behavior: `updateFullSkillCount: 0` still emits name-only update messages, and the only global switch is `enabled: false`, which disables the entire plugin.
* **Rationale & Recommendation:** State the under-recall hypothesis explicitly and define measurable success/regression criteria (even if runtime counters remain a non-goal, tests or opt-in measurements can validate them); and either add a dedicated availability-update enable/disable config or explicitly document the lack of a full opt-out and the intended compatibility story for existing users.

### style-7-2: Deferral trigger lacks an observable criterion and is repeated in four sections - Severity: Major
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** Non-Goals line 59, 关键边界与决策记录 line 206, Alternative D line 237, Alternative E line 243.
* **Discrepancy Description:** "有真实模型证据表明 user 角色更新不足/被忽略时再评估" is not an observable, measurable condition. A fresh maintainer cannot tell when the deferred work should be reopened, and the same caveat is repeated in four sections.
* **Rationale & Recommendation:** Apply `CALIBRATE`: define one concrete trigger (for example, a behavior smoke test where the model fails to load a named skill after receiving a user-role update) and keep the deferral statement in one authoritative location.

### style-7-3: Host-version absence claim is unscoped - Severity: Major
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** Non-Goals line 52 ("（已核验 pi 中不存在同名标签或机制）"), in contrast with Open Questions line 68.
* **Discrepancy Description:** The claim about existing host behavior ("pi 中不存在") has no version scope, while Open Questions says pi 1.9.0 has not been verified and the peer lower bound is `>=1.9.0`. The reader cannot tell whether the claim covers the full declared compatibility range.
* **Rationale & Recommendation:** Apply `CALIBRATE`: scope the claim to the versions actually checked (for example, "已在 pi 1.9.1/1.10.0 核验；1.9.0 待核验") and align it with Open Questions.

### style-7-4: Normative rules are restated across four to six sections - Severity: Major
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** Overview lines 14-16, Goals #2/#4 lines 41-43, Non-Goals line 56, `selectAvailabilityUpdate` line 132, 关键边界与决策记录 lines 204-205, Alternatives G/H lines 255, 261.
* **Discrepancy Description:** The same normative rules are repeated four to six times: name-only dedupe and no total cap (lines 14, 16, 41, 43, 56, 116, 132, 204, 261), the `skills_search` dedupe exception (lines 14, 41, 60, 175, 205, 255), and the per-session single stderr diagnostic (lines 46, 171, 176, 193-194, 207). This creates multiple authoritative copies that can drift when the implementation changes and makes the reader work to determine which statement is normative.
* **Rationale & Recommendation:** Keep one normative definition in Technical Plan (or Goals) and replace Overview/Non-Goals/Alternative restatements with short cross-references. Remove duplicated operational details from the invariant and decision-record tables where the rule is already defined once.

### structural-7-2 / design-7-10 / style-7-10: "Rejected by author" attribution and process jargon in Alternatives - Severity: Major
* **Reviewer Lens:** `egm-structural`, `egm-design`, `egm-style`
* **Affected Scope:** `## Alternatives Considered` lines 213-273 (reasons at lines 219, 225, 231, 237, 243, 249, 255, 261, 267, 273).
* **Discrepancy Description:** The Feature Spec Standard's Alternatives Rule says rejection rationales must state concrete technical or scope trade-offs and "must not attribute a rejection to a maintainer without linking their issue, discussion, or PR." Eight entries use "Rejected by author:" and Alternative D uses "Deferred by author after zoom-out review:" with no linked issue, discussion, or PR. Although each rationale also includes substantive technical trade-offs, the repeated attribution pattern literally violates the stated prohibition. The introduction line 213 ("在本次范围澄清与评审中比较") and "after zoom-out review" also reference internal review processes unexplained to a fresh reader, and the prefix repeats the section field "Reason for Rejection".
* **Rationale & Recommendation:** Remove the "by author" / process-provenance attribution framing, or link the referenced review record/discussion. State the technical trade-off directly without the repeated prefix; keep a short factual decision note only where provenance is actually needed.

### structural-7-3: Alternatives D and E use inconsistent reason fields; E lacks its own rationale - Severity: Nit
* **Reviewer Lens:** `egm-structural`
* **Affected Scope:** Alternatives D and E, lines 233-243.
* **Discrepancy Description:** The two deferred options use `**Reason for Deferral**` rather than the `**Reason for Rejection**` field used by the other alternatives, and Alternative E's stated reason ("随 Alternative D 一并推迟") delegates to D instead of documenting an independent rejection/deferral rationale; its only additional content is a conditional future constraint.
* **Rationale & Recommendation:** Align the field name and give E its own concrete rationale.

### structural-7-4: Logical sub-subsections use bold paragraphs instead of H4 headings - Severity: Nit
* **Reviewer Lens:** `egm-structural`
* **Affected Scope:** Bold pseudo-headings at lines 119, 128, 136 under `### 新模块 src/update.ts`, and lines 162, 173 under `### src/index.ts 接线`.
* **Discrepancy Description:** Deeper subdivisions (`**collectSentSkills 细则**`, `**selectAvailabilityUpdate 细则**`, `**renderAvailabilityUpdate 格式规范**`, `**before_agent_start 推送**`, `**现有工具与事件**`) are formatted as bold paragraphs rather than H4 headings. The heading hierarchy stops at H3, so these logical sub-subsections are not represented in the document outline or navigable as headings, creating inconsistent structural depth.
* **Rationale & Recommendation:** Promote them to H4 if deeper hierarchy is intended. This matches the baseline draft's informal style, hence Nit.

### design-7-6: Strict `isError === false` check may miss successful tool results if pi omits the field - Severity: Nit
* **Reviewer Lens:** `egm-design`
* **Affected Scope:** `collectSentSkills` rule 3 line 123 and tool section line 175.
* **Discrepancy Description:** Deduplication from `skills_search` tool results requires `isError === false` strictly. If pi's persisted tool-result entries omit `isError` or leave it `undefined` for successful calls, the check would skip counting those hits and later auto-pushes could repeat descriptions already returned by the tool. The plan says a test will confirm the persisted shape.
* **Rationale & Recommendation:** Either verify the strict contract explicitly or use `isError !== true` defensively and document the required pi field shape.

### design-7-7: `context_edit` replacement counting trade-off is undocumented - Severity: Nit
* **Reviewer Lens:** `egm-design`
* **Affected Scope:** `collectSentSkills` rule 4 line 124 and key decisions line 200.
* **Discrepancy Description:** A non-null `context_edit` replacement is counted as still sent because the original `sourceEntry` metadata is preserved. If the replacement shortens or replaces the description content, the model may no longer see the full description, yet the skill is permanently suppressed from auto-push for the rest of the uncompressed context.
* **Rationale & Recommendation:** State this trade-off explicitly (or inspect replacement content when pi exposes it) so the behavior is intentional rather than incidental.

### design-7-8: Per-turn projection scan overhead is unanalyzed - Severity: Nit
* **Reviewer Lens:** `egm-design`
* **Affected Scope:** Line 42 and lines 121/168.
* **Discrepancy Description:** Deduplication rebuilds by scanning `ctx.sessionManager.buildSessionProjection().entries` on every `before_agent_start`. No analysis is provided for long sessions with many entries or for whether pi already computes/caches this projection for the request.
* **Rationale & Recommendation:** Note the expected complexity/assumption (or measure it in behavior tests on a large-session fixture) and confirm the projection call does not add significant per-turn overhead.

### design-7-9: Goal #5 says "appended after the user message" although custom triggers also push - Severity: Nit
* **Reviewer Lens:** `egm-design`
* **Affected Scope:** Goal #5 line 44.
* **Discrepancy Description:** The text says the push message is appended after the user message, but Goal #1 also supports `messageType === "custom"` triggers, in which case the update is appended after the custom message.
* **Rationale & Recommendation:** Change the wording to "触发消息之后" to keep Goals internally consistent.

### style-7-5: Subjective acceptance judgment in Overview - Severity: Nit
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** Overview line 16 ("推送内容留在对话历史中、只增长不撤回是可接受的").
* **Discrepancy Description:** "可接受的" is a subjective acceptance claim without a reader decision criterion, and the underlying decision ("不实现已推送描述的撤回") is already stated in Non-Goals line 54. The sentence adds opinionating rather than a new constraint.
* **Rationale & Recommendation:** Apply `DROP` from Overview; keep the factual constraint in Non-Goals, or restate factually as "本设计不提供撤回，增长由触发阈值与去重约束" if the rationale is needed.

### style-7-6: Unmeasured model-attention claim - Severity: Nit
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** The Problem line 28 ("持续浪费上下文并干扰模型注意力").
* **Discrepancy Description:** "浪费上下文" can be tied to repeated token/context content; "干扰模型注意力" is an unmeasured claim about model behavior. The design rationale does not need the speculative effect to justify deduplication.
* **Rationale & Recommendation:** Apply `CALIBRATE`: narrow to the observable cost (for example, "重复占用上下文 token 并重复呈现相同完整描述") or drop the attention claim.

### style-7-7: Intensifiers and overstrong guarantee - Severity: Nit
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** Overview line 14 ("严格的去重规则保证"), line 16 ("真正需要控制的是"), lines 18 and 42 ("自然覆盖"/"自然决定"), lines 53 and 175 ("明确排除"/"明确界定").
* **Discrepancy Description:** "严格", "真正", "自然", and "明确" add emphasis but no precision. "保证" is also stronger than the document can support for a design that has not been implemented or tested.
* **Rationale & Recommendation:** Apply `DROP` to the intensifiers and replace "保证" with a design-requirement formulation such as "定义去重规则，使……".

### style-7-9: Subjective comparisons and rhetorical phrasing - Severity: Nit
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** The Problem line 26 ("技能等于不可见"), Alternative A line 219 ("比上下文增长更严重"), Alternative F line 248 ("复杂度最高").
* **Discrepancy Description:** These are subjective or rhetorical evaluations without a comparability basis. They are not necessary to state the design tradeoff and read less like an engineering document.
* **Rationale & Recommendation:** Replace with concrete consequences (for example, "模型不会发起检索，因而不会看到描述"; "漏召回会导致技能不被发现"; "需要维护会话 ID、分支继承与并发合并，且仍可能与当前投影不一致").

### style-7-11: Overly dense sentences - Severity: Nit
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** Overview lines 14 and 18, `before_agent_start` skip conditions line 165, and fail-soft paragraph line 171.
* **Discrepancy Description:** These sentences pack multiple mechanisms, exceptions, and parentheticals into single long clauses. In particular, lines 14 and 18 combine problem, mechanism, conversion path, cache effect, and dedupe exceptions; the reader must parse several independent claims at once.
* **Rationale & Recommendation:** Split into shorter sentences and move implementation-level detail to Technical Plan. Keep Overview to the problem, mechanism, and high-level tradeoff.