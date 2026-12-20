# Goldfish Review Report — Stage 5 (Initial Zoom Out, Re-audit)

**Target:** `/home/brra1n0/myProject/pi-deferred-skills/pi-skills-defer-availability-update.md` (`lines 1-442`)

**Reviewers:** `zoom_out`, `inventive_catalyst`

**GoldfishContext:** `design_draft.md`, `pi-skills-defer-设计.md`

**Round:** Re-audit after manual document revisions (Stage 5 re-audit cap: 1 of 1 used).

## Reviewer Status

| Reviewer | Status |
| --- | --- |
| `zoom_out` | completed (retried once after initial API connection failure) |
| `inventive_catalyst` | completed (retried once after initial API connection failure) |

## Summary

No Blocker findings. `zoom_out` reports 2 Major and 4 Nit findings. `inventive_catalyst` reports "No false compromise detected" and no findings. The previous-round Major issues (projection-based reconstruction, push-side dedup invariant, shared entry rendering, fail-soft isolation, notice wording) are reported as resolved.

## Prioritized Findings (Blockers -> Major -> Nits)

### ZO-5R2-1: `readNonNegativeInt` negative-value behavior contradicts the design and test plan - Severity: Major
* **Reviewer Lens:** `zoom_out`
* **Affected Scope:** `src/config.ts` and `src/types.ts` section (line 181); Detailed Implementation Plan items 7 and 9 (lines 335, 352).
* **Discrepancy Description:** The document says it will reuse `readNonNegativeInt` from `src/config.ts:38-41`, but also specifies that negative values "fall back to the default" and that tests should assert that. The existing helper clamps any finite negative number to `0` (`Math.max(0, Math.trunc(value))`); only non-number or non-finite values fall back to the default.
* **Rationale & Recommendation:** Either reuse the helper and document/test negative as `0` (consistent with `defaultSkillCount`), or use a distinct parser; the current reuse claim and test plan contradict each other. Recommendation: choose one behavior and make the Technical Plan, Detailed Plan, and `config.test.ts` expectations agree.

### ZO-5R2-2: `messageType === "custom"` trigger branch remains speculative YAGNI - Severity: Major
* **Reviewer Lens:** `zoom_out`
* **Affected Scope:** Goal 1 (line 40), flow diagram (lines 79-88), skip/query rules (lines 165-166), Alternative I (lines 263-267), Detailed Implementation Plan item 3 (lines 303-307), e2e/behavior tests (lines 370, 380).
* **Discrepancy Description:** In pi 1.9.1, `BeforeAgentStartCustomEvent` occurs only when an extension calls `sendMessage(..., { triggerTurn: true })` while idle; it does not represent user intent, and no concrete extension workflow in this repository requires it. Supporting it adds content-block extraction, a self-`customType` guard, a dedicated test helper extension (`custom-trigger.ts`), and multiple test scenarios.
* **Rationale & Recommendation:** The user-prompt path solves the stated root problem. Recommendation: defer the custom-message trigger branch until a real extension-driven workflow needs it. If kept, scope the justification to a concrete workflow and keep the guard/tests minimal.

### ZO-5R2-3: Name-only fallback duplicates information already present in the deferred catalog - Severity: Nit
* **Reviewer Lens:** `zoom_out`
* **Affected Scope:** Overview (line 16), Goals #2/#4 (lines 41-43), `selectAvailabilityUpdate` / `renderAvailabilityUpdate` (lines 128-158), decision record (line 204), Alternative H (lines 257-261), tests (lines 299, 370, 379).
* **Discrepancy Description:** Name-only fallback entries duplicate information already present in the deferred catalog (`src/render.ts:77-84` lists every deferred skill with name and location). They add only ranking signal, while requiring `details.nameOnly` persistence, `sentNameOnly` reconstruction, a second notice variant, upgrade semantics, and additional tests. Per-name dedup controls growth.
* **Rationale & Recommendation:** If ranking signal is not essential, emitting only full-description hits within `updateFullSkillCount` is simpler; otherwise keep the current design and accept the extra state as a deliberate tradeoff. Recommendation: confirm the ranking-signal tradeoff explicitly or simplify to full-only emission.

### ZO-5R2-4: Custom-message query extraction reinvents pi-ai's `contentText` helper - Severity: Nit
* **Reviewer Lens:** `zoom_out`
* **Affected Scope:** Query extraction (line 166); Detailed Implementation Plan item 8 (line 343).
* **Discrepancy Description:** If the custom-message branch is kept, the planned manual "string directly, otherwise filter `type === "text"` and join with newline" logic reinvents `contentText` from `@earendil-works/pi-ai`, an existing peer dependency (`dist/utils/text.js`, re-exported from its index). `contentText(content, "\n")` has exactly that semantics.
* **Rationale & Recommendation:** Reuse `contentText` instead of hand-writing content-block handling. This finding is moot if `ZO-5R2-2` is accepted.

### ZO-5R2-5: Push-failure diagnostic duplicates existing `warnOnce` mechanism - Severity: Nit
* **Reviewer Lens:** `zoom_out`
* **Affected Scope:** Goal 7 (line 46), index wiring (line 171), invariants (line 193), Detailed Implementation Plan item 8 (line 344).
* **Discrepancy Description:** The existing `warnOnce` helper in `src/index.ts:84-90` already writes `[pi-skills-defer]` diagnostics to stderr once. The design introduces a separate session-level flag plus a `session_start` reset solely for the push-failure message.
* **Rationale & Recommendation:** Reuse `warnOnce` unless per-session reset is genuinely required; if required, extend the shared mechanism rather than duplicating dedupe state.

### ZO-5R2-6: Notice sentence duplication and rendering placement - Severity: Nit
* **Reviewer Lens:** `zoom_out`
* **Affected Scope:** Format specification (lines 153-156); Detailed Implementation Plan items 1 and 4 (lines 291, 315-317).
* **Discrepancy Description:** `src/render.ts:52-58` already owns the `"Use the skills_search tool to see what a skill does, then ..."` notice sentence, but the new name-only notice re-inlines that wording. Also, `renderAvailabilityUpdate` is placed in `update.ts` while `render.ts` is the repository's rendering module and already exports shared primitives (`renderSkillEntry`, `LOAD_HINT`, `escapeXml`).
* **Rationale & Recommendation:** Consider a shared notice-fragment helper and keeping availability-update rendering in `render.ts`, leaving `update.ts` purely collection/selection. This is minor but reduces format-drift surface.