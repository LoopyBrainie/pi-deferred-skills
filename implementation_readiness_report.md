# Stage 9 Implementation Readiness Report

*   **Target:** `/home/brra1n0/myProject/pi-deferred-skills/design_draft.md`
*   **DetailedRange:** 728–782 (`## Detailed Implementation Plan` through end of file)
*   **FeatureRange (background):** 1–727
*   **Standard:** `implementation-readiness-standard`
*   **GoldfishContext:** `src/`, `test/`
*   **Mode:** REVIEW
*   **Review date:** 2026-12-17
*   **Re-test date:** 2026-12-17 (post-review verification; see “Post-Review Test Results”)

## Reviewer Status

| Reviewer | Status | Blocker | Major | Nit |
|---|---|---:|---:|---:|
| egm-implementation-readiness | completed | 0 | 5 | 6 |
| egm-codebase-details | completed | 0 | 4 | 5 |
| egm-style | completed | 0 | 6 | 9 |

All three requested reviewers completed. Their reports were consolidated and deduplicated below. No reviewer is recorded as not run.

**Consolidated result:** 0 Blocker, 9 Major, 9 Nit. The review does not pass the implementation-readiness standard until the Major findings are addressed or explicitly accepted.

**Post-review re-test (2026-12-17):** The implementation and tests were revised after the review. Re-running the full suite on the current working tree gives `tsc --noEmit` exit 0, vitest **16 files / 328 tests passed** (up from the 316 tests reported during review), and the rebuilt container behavior suite **29/29 scenarios + 3/3 strict probes passed** (`report.json.ok === true`, exit 0). Findings M6, M7, M9 and N6 are now closed in code/tests; M8's behavior-coverage gaps are largely closed; the remaining open items are stale or over-stated statements in `design_draft.md` (plus README / `pi-skills-defer-设计.md` / `CHANGELOG.md` for N7/N9). Details and per-finding evidence are in “Post-Review Test Results”.

## Major Findings

### M1. Phase 1 names a non-existent `SkillsCommandState.setPin` API

*   **Affected scope:** `design_draft.md:735`; `src/command.ts:13-26`; `src/skills-ui.ts:25`; `src/index.ts:249-251`
*   **Reviewers:** egm-codebase-details (#1, Major), egm-style (#6, Major), egm-implementation-readiness (#9, Nit)
*   **Discrepancy:** Phase 1 says to change `SkillsCommandState.setPin` to `PinValue` and migrate `setPin` calls/imports in `src/index.ts`. The actual `SkillsCommandState` exposes `setPins(entries)`, not `setPin`; `setPin` exists on `SkillsUiState` and as an uncalled wrapper in `src/index.ts`. The design's own Technical Plan (lines 648–661) also lists `setPins` only. The companion claim about replacing the `Clear pin (automatic)` menu refers to an earlier UI shape; the current action menu lives in `src/skills-ui.ts` and is tested in `test/skills-ui.test.ts`, not `test/command.test.ts`.
*   **Impact:** An implementer cannot execute the step without resolving a stale identifier and an outdated file attribution.

### M2. Phase 2 requires a “command before event” e2e case whose implementation is scheduled for Phase 3

*   **Affected scope:** `design_draft.md:730`, `:741`, `:748`; `src/index.ts:465-468`; `test/e2e.test.ts:600-633`
*   **Reviewers:** egm-style (#1, Major)
*   **Discrepancy:** Phase 2 requires adding the “命令先于事件” e2e case, but the command-handler pre-latch that makes the case pass (`planSetup` pre-check and `latchPassthrough`) and `src/guide.ts` are scheduled for Phase 3. Without Phase 3, `/skills setting auto` updates `effectivePolicy` to ready and the next `before_agent_start` splits the catalog instead of passing through. This also conflicts with the line 730 rule that each phase's listed verification must pass and call-site/fixture migrations cannot be postponed.
*   **Impact:** Phase 2 cannot satisfy its own verification list on an incremental build.

### M3. Phase 2 end condition conflates “not configured” with “registered but passthrough” for `skills_search`

*   **Affected scope:** `design_draft.md:743`; `src/index.ts:399`, `:421`; `test/e2e.test.ts:240-244`, `:562-593`
*   **Reviewers:** egm-style (#2, Major)
*   **Discrepancy:** The end condition says that when the plugin is not configured or has unpinned skills, `skills_search` returns empty hits. When `newSkillDefaultPin` is missing, the tool is not registered at all. Empty hits occur only when a factory-registered instance later latches passthrough, for example when an unpinned visible skill appears.
*   **Impact:** The acceptance condition describes a single search behavior for two distinct runtime states, so the test or implementation could follow the wrong contract.

### M4. The setup overflow predicate depends on interface fields not documented in the target plan

*   **Affected scope:** `design_draft.md:539-555`, `:748`, `:769`; `src/guide.ts:6-24`; `src/command.ts:138-146`
*   **Reviewers:** egm-implementation-readiness (#2, Major)
*   **Discrepancy:** The plan requires an overflow predicate in S1/S2/S3 and tests for equality, overage, zero-visible, and `defaultSkillCount = 0`, but the documented `SetupState` has no `defaultSkillCount` and `SetupPlan` has no `pinnedDefaultCount`. The landed implementation added both fields. The plan never specifies this interface extension, leaving the implementer to invent the data path.
*   **Impact:** The plan does not satisfy the zero-design-choice rule for the setup flow contract.

### M5. `test/config.test.ts` matrix entry inverts `resolveConfig` unknown-field behavior and overstates assertions

*   **Affected scope:** `design_draft.md:766`; `test/config.test.ts:37-41`, `:106-144`, `:146-223`; `src/config.ts:51-84`
*   **Reviewers:** egm-codebase-details (#2, Major), egm-style (#4, Major), egm-implementation-readiness (#6, Nit), egm-style (#10, Nit)
*   **Discrepancy:**
    *   The matrix attributes “未知字段保留” to `resolveConfig`. The implementation deliberately drops unknown keys, and `test/config.test.ts:37` asserts that the key is absent. Unknown-field preservation belongs to `writeNewSkillDefaultPin` only.
    *   “`writeFileAtomic` / `writeStore` 共用行为” is listed under `test/config.test.ts`, which tests only `writeFileAtomic`; `writeStore` behavior is tested in `test/store.test.ts`, and the shared-helper property is a code-structure fact rather than an assertion in the named file.
    *   “全部错误文案逐字断言” is stronger than the tests: fixed messages are asserted exactly, but messages containing OS/library text use prefix regexes (`config.json is not valid JSON: `, `Could not read config.json: `, `Could not write config.json: `).
*   **Impact:** A reader would encode the opposite `resolveConfig` behavior and believe the test file proves exact-message and shared-helper coverage it does not.

### M6. `test/guide.test.ts` matrix entry overstates coverage of setup branches

*   **Affected scope:** `design_draft.md:769`; `test/guide.test.ts:179-500`; `test/e2e.test.ts:675-730`
*   **Reviewers:** egm-codebase-details (#3, Major), egm-style (#12, Nit), egm-implementation-readiness (#3, Major)
*   **Discrepancy:** The matrix says every dialog cancellation is tested, failures are covered, and the overflow predicate includes equality, overage, zero-visible, and `defaultSkillCount = 0` cases across S1/S2/S3. In fact:
    *   There is no S2 cancellation or undefined-selection test (only S2 success is tested).
    *   There are no S2 config-write or pin-write failure tests.
    *   There is no over-budget (`finalPinnedDefaultCount > defaultSkillCount`) test in `test/guide.test.ts`; the only exceed case is an S1 e2e test at `test/e2e.test.ts:675`.
    *   There is no `defaultSkillCount = 0` case with explicit default pins, and no S1 zero-visible no-warning assertion.
*   **Impact:** The test matrix promises edge-case coverage that the implemented suite does not contain.

### M7. No test verifies in-memory `setPins` rollback after a storage flush failure

*   **Affected scope:** `design_draft.md:769`; `src/index.ts:230-247`; `test/guide.test.ts:466-483`; `test/behavior/run-behavior.mjs:1516-1558`
*   **Reviewers:** egm-codebase-details (#3b, Major), egm-style (#5, Major), egm-implementation-readiness (#4, Major)
*   **Discrepancy:** `setPins` snapshots `store` and restores it when `flushStore()` rejects, but `test/guide.test.ts` mocks `setPins` itself and only asserts the error notification. No unit, e2e, or behavior test asserts that the in-memory store returns to its previous state after a real write failure. The behavior failure scenario checks the notification only. The matrix attributes “`setPins` 失败回滚” to `test/guide.test.ts`, which does not test rollback.
*   **Impact:** A required failure-handling behavior (D8) is both misattributed and unverified.

### M8. Behavior test matrix overstates print and JSON coverage and states an incorrect stdout rule for JSON

*   **Affected scope:** `design_draft.md:748`, `:773`; `test/behavior/run-behavior.mjs:1135-1318`, `:1367-1412`, `:1414-1558`
*   **Reviewers:** egm-codebase-details (#4, Major), egm-style (#3, Major), egm-implementation-readiness (#5, Major)
*   **Discrepancy:**
    *   The matrix says the behavior suite “强制覆盖 print 与 JSON 两种非 UI 模式” for the listed features, but JSON mode covers only `/skills list`, `/skills setting`, and no-arg not-ready guidance. JSON mode has no per-session not-ready warning, no `/skills pin|auto|defer`, no `/skills show`, no ready no-arg count, and no disabled-command scenario. Those exist only in print or RPC scenarios. The scenario titled “setting, pin/auto/defer and show work in print and JSON modes” has a JSON variant for `setting` only.
    *   The reload hint is asserted only in the RPC scenario; print-mode ready-passthrough reload guidance is not covered.
    *   “断言 stdout 为空” is correct only for print mode. In JSON mode stdout carries pi's JSONL event stream; tests assert that stdout remains parseable JSONL and contains no plugin text, not that it is empty.
    *   The `[pi-skills-defer]` prefix applies to the per-session warning, not to `/skills` guidance text.
*   **Impact:** A reader would believe JSON-mode command contracts and print reload guidance are locked down when they are not.

### M9. `classify()` treats present-but-invalid pins as deferred instead of automatic candidates

*   **Affected scope:** `design_draft.md:87`, `:516`; `src/catalog.ts:54-58`
*   **Reviewers:** egm-implementation-readiness (#1, Major)
*   **Discrepancy:** D2 says `pin: auto` participates in the automatic pool and a missing or invalid pin is also treated as an automatic candidate so the pure function is deterministic. The implementation uses `pin === undefined || pin.tier === "auto"`. A present-but-invalid entry such as `{ tier: null }` or `{ tier: "bogus" }` is excluded from both explicit-default and automatic pools and then forced to deferred by the final tier loop. Normal reads strip invalid entries, but the pure-function contract is still violated.
*   **Impact:** `classify()` is not deterministic in the documented sense for all inputs accepted by its type signature; a direct caller or future persistence path can misclassify invalid entries.

## Nit Findings

### N1. Verification wording and redundancy

*   **Affected scope:** `design_draft.md:730`, `:736`, `:742`, `:749`, `:756`, `:762`; `test/README.md:12`
*   **Reviewers:** egm-style (#7, Nit; #8, Nit)
*   **Discrepancy:** “可构建” does not match the repository, which has no build step; the check is `tsc --noEmit` plus tests. Each Verify line lists individual test files and then runs `bun run test`, which already includes them. Phase 1 edits `test/behavior/run-behavior.mjs`, but Phase 1 Verify omits the behavior suite; the behavior command appears only in Phase 2.

### N2. Tombstone wording, retained tombstone-input test, and shared-helper attribution

*   **Affected scope:** `design_draft.md:737`, `:767`; `test/store.test.ts:84-107`; `src/store.ts:37-48`
*   **Reviewers:** egm-codebase-details (#7, Nit), egm-style (#9, Nit)
*   **Discrepancy:** “无墓碑测试” can be read as “no tombstone tests”, but `test/store.test.ts` intentionally keeps a test titled “drops pin tombstones and invalid pin values” that asserts invalid entries are dropped. The intended meaning is “no tombstone behavior”. `normalizePinEntry` is module-private and tested indirectly through `readStore`. The shared `writeFileAtomic` usage is a code-structure property, not an assertion made by the named tests.

### N3. `test/catalog.test.ts` hidden-skill and empty-set coverage attribution

*   **Affected scope:** `design_draft.md:768`; `test/catalog.test.ts:40-45`, `:224-251`
*   **Reviewers:** egm-codebase-details (#8, Nit), egm-style (#11, Nit), egm-implementation-readiness (#7, Nit)
*   **Discrepancy:** The matrix implies `unpinnedSkills` and `isCatalogReady` are both tested with hidden skills, empty sets, invalid pins, discovery order, and enabled/policy conditions. The actual block covers different subsets per function; hidden-skill (`disableModelInvocation`) input is tested only under `classify`.

### N4. `test/command.test.ts` matrix attribution and D6 matrix completeness

*   **Affected scope:** `design_draft.md:770`; `test/command.test.ts:170-192`, `:283-312`, `:314-416`; `test/e2e.test.ts:225-233`
*   **Reviewers:** egm-codebase-details (#5, Nit), egm-style (#13, Nit), egm-implementation-readiness (#8, Nit)
*   **Discrepancy:** Command description is asserted in `test/e2e.test.ts`, not `test/command.test.ts`. The D6 matrix is not asserted cell by cell: `setting` is not exercised as not-ready or ready-passthrough routing, `show` is not exercised in ready-active state, and unknown subcommands are asserted only in the ready-active state.

### N5. `test/skills-ui.test.ts` tie-order and input-precedence claims

*   **Affected scope:** `design_draft.md:771`; `test/skills-ui.test.ts:94-133`, `:135-289`
*   **Reviewers:** egm-codebase-details (#6, Nit), egm-style (#14, Nit), egm-implementation-readiness (#7, Nit)
*   **Discrepancy:** No test asserts equal-score tie order for `searchSkills`; the tests cover whitespace, name/description matching, case-insensitivity, ranking, and filter+search AND. The component tests do not exercise conflicting keybindings, so input dispatch precedence is not proven. The file also contains `runTuiSkillsList` coverage not listed in the matrix.

### N6. Phase 2 e2e “缓存” cases not present

*   **Affected scope:** `design_draft.md:741`; `test/e2e.test.ts`
*   **Reviewers:** egm-codebase-details (#9, Nit)
*   **Discrepancy:** The Phase 2 Modify list says new e2e cases include “缓存”, but no test explicitly asserts passthrough cache clearing or cache reset semantics beyond pre-existing epoch/fingerprint tests; passthrough tests assert prompt/sections/no-delta and empty search results.

### N7. Resolved Default 4 documentation claim is incomplete and ambiguous

*   **Affected scope:** `design_draft.md:782`; `README.md:29-42`; `pi-skills-defer-设计.md:193`
*   **Reviewers:** egm-style (#15, Nit)
*   **Discrepancy:** The design document records the empty-hit behavior, but `README.md` does not state that a factory-registered `skills_search` remains exposed and returns empty hits during passthrough. The opening “接受工厂期注册的工具在 passthrough 期间保持暴露” has an unclear subject/verb construction; the intended meaning is a known boundary, not an acceptance action.

### N8. TUI input contract omits the plain-text fallback

*   **Affected scope:** `design_draft.md:291`, `:635`; `src/skills-ui.ts:237-251`; `test/skills-ui.test.ts:233-243`
*   **Reviewers:** egm-implementation-readiness (#10, Nit)
*   **Discrepancy:** The design and Technical Plan say printable input is appended via `decodePrintableKey(data)` and other input is ignored. In pi-tui 1.9.1, `decodePrintableKey` decodes only Kitty/modifyOtherKeys sequences, so the landed component adds a control-free plain-chunk fallback to make normal typing work. The behavior is tested, but the contract text does not describe it.

### N9. Documentation sync omits `CHANGELOG.md`; duplicate section number in `test/README.md`

*   **Affected scope:** `design_draft.md:713`, `:761`; `CHANGELOG.md:11-14`; `test/README.md:123`, `:138`
*   **Reviewers:** egm-implementation-readiness (#11, Nit)
*   **Discrepancy:** Phase 5 lists `README.md`, `CLAUDE.md`, `test/README.md`, `test/behavior/README.md`, and `pi-skills-defer-设计.md`, but omits `CHANGELOG.md`, which is shipped in the tarball and still advertises `unpin` and the old picker behavior. `test/README.md` uses the section number `## 4.` twice.

## Post-Review Test Results

Re-run on 2026-12-17 against the current working tree (design draft unchanged since 22:19; source/tests updated through 22:54):

| Check | Command | Result |
|---|---|---|
| Typecheck | `bun run typecheck` (`tsc --noEmit`) | exit 0 |
| Unit/contract/e2e/packaging | `bun run test` | 16 files, **328/328 passed** |
| Container behavior (pi 1.10.0, rebuilt image) | `podman build` + `podman run ...` per `test/README.md` | **29/29 scenarios, 3/3 strict probes**; `test/behavior/artifacts/report.json` `ok: true`; exit 0 |

Per-finding status after re-test:

### Major findings

| Finding | Status after re-test | Evidence | Remaining action |
|---|---|---|---|
| M1 | **Open (design draft)** | Current code has `SkillsCommandState.setPins` (`src/command.ts:14-25`), no `setPin` on that interface; `setPin` belongs to `SkillsUiState` (`src/skills-ui.ts:25`), adapted at `src/command.ts:114`. Action menu labels live in `src/skills-ui.ts:54-78` and are covered by `test/skills-ui.test.ts:324-447`. `design_draft.md:735` still names the nonexistent `SkillsCommandState.setPin` and attributes the menu to `test/command.test.ts`. | Fix Phase 1 identifiers/attribution in `design_draft.md`. |
| M2 | **Open (plan sequencing)** | `design_draft.md:741` still assigns the “命令先于事件” e2e case to Phase 2 while `design_draft.md:748`/`src/guide.ts` pre-latch logic is Phase 3. Final state works: `test/e2e.test.ts:638-671` passes. | Move the case or the pre-latch to the same phase in the plan. |
| M3 | **Open (wording); behavior verified** | When `newSkillDefaultPin` is null the tool is not registered (`src/index.ts:399`, asserted at `test/e2e.test.ts:240-244`). When a factory-registered instance later latches passthrough, the tool stays exposed and returns `No deferred skill matched ...` with `details: { hits: [] }` (`test/e2e.test.ts:562-598`, cache reset at `600-636`). `design_draft.md:743` still conflates the two states. | Split the two states in the Phase 2 end condition. |
| M4 | **Open (documented interface)** | `src/guide.ts:7-25` has `SetupPlan.pinnedDefaultCount` and `SetupState.defaultSkillCount`; `design_draft.md:539-555` still omits both. Overflow tests exercise them and pass (`test/guide.test.ts:241-291`, `484-499`, `531-564`). | Document the two fields in the Technical Plan interface. |
| M5 | **Open (test-matrix wording)** | `resolveConfig` ignores unknown keys (`test/config.test.ts:37`); unknown-field preservation is tested for `writeNewSkillDefaultPin` (`test/config.test.ts:106-131`). `writeFileAtomic` is tested in `test/config.test.ts:235`; `writeStore` in `test/store.test.ts:143`; sharing the helper is a code-structure fact. Fixed error messages are asserted exactly; OS/library messages use prefix regexes (`test/config.test.ts:146`, `195`, `203`). `design_draft.md:766` still inverts the first point and overstates the last two. | Correct the `test/config.test.ts` matrix row. |
| M6 | **Resolved in tests; attribution residual** | New tests cover S2 cancel (`test/guide.test.ts:416`), S2 config failure (`434`), S2 pin failure (`462`), S2 zero-budget overflow (`484`), S1 zero-visible without warning (`221-240`), S3 equality/zero-budget (`531`, `549`), S3 cancel/undefined (`566`), S3 pin failure (`585`), S1 zero-budget (`279`). All 31 `test/guide.test.ts` tests pass. | No coverage gap left; correct the `design_draft.md:769` attribution of `setPins` rollback (see M7). |
| M7 | **Resolved in tests; attribution residual** | `test/e2e.test.ts:713-728` makes the data path unwritable (directory), runs `/skills pin gamma`, asserts the error notification and that the in-memory store rolled back (`list` still shows `pin auto`). Passes. `design_draft.md:769` still credits rollback to `test/guide.test.ts`, which mocks `setPins`. | Correct the matrix attribution (or add a unit-level test if desired). |
| M8 | **Substantive gaps closed; wording + JSON reload hint residual** | Behavior suite now covers JSON-mode list/bare count (`test/behavior/run-behavior.mjs:1160-1179`), disabled command (`1199-1210`), setting/show/pin/defer/auto (`1293-1355`), not-ready guidance (`1390-1397`), per-session warning (`1402-1419`), plus print-mode reload hint (`1518-1522`) and RPC reload hint (`1497-1504`). JSON stdout is asserted to remain parseable JSONL via `assertJsonStream` (`562`), not empty. No JSON-mode reload-hint scenario exists. `design_draft.md:748,773` still says “stdout 为空” for both modes and attaches the `[pi-skills-defer]` prefix broadly. | Fix draft wording; optionally add a JSON reload-hint scenario. |
| M9 | **Resolved** | `src/catalog.ts:53-58` treats present-but-invalid pins as automatic candidates alongside `auto`; `test/catalog.test.ts:152-160` asserts it; all 26 catalog tests pass. Design text already matched. | None. |

### Nit findings

| Finding | Status after re-test | Evidence | Remaining action |
|---|---|---|---|
| N1 | **Open (doc)** | `design_draft.md:730` still says “可构建”; Verify lines still duplicate individual files and `bun run test`; Phase 1 modifies `test/behavior/run-behavior.mjs` (`:735`) but its Verify (`:736`) omits the behavior suite. | Fix Phase verify wording/list. |
| N2 | **Partially resolved (doc)** | `test/store.test.ts:84` is now titled “drops invalid pin values regardless of shape” (no tombstone wording). `normalizePinEntry` remains private and tested via `readStore`; shared-helper usage is code structure. `design_draft.md:737,767` still uses “无墓碑测试/删除并替换所有墓碑测试”. | Clarify draft wording and helper attribution. |
| N3 | **Open (doc)** | Hidden-skill input (`disableModelInvocation`) is tested only for `classify` (`test/catalog.test.ts:40-45`) and fingerprint (`277`); the `unpinnedSkills`/`isCatalogReady` block (`test/catalog.test.ts:224-262`) has no hidden-skill input. `design_draft.md:768` implies both have it. | Add hidden-skill tests for the two helpers or narrow the matrix claim. |
| N4 | **Mostly resolved; attribution nit open** | Unknown subcommands now tested across ready/not-ready/passthrough (`test/command.test.ts:188-198`); `show` across ready-active/not-ready/passthrough (`302`); `setting` routing in not-ready/ready-passthrough (`407`). Command description is still asserted in `test/e2e.test.ts:231`, not `test/command.test.ts`. `design_draft.md:770` attribution unchanged. | Fix the matrix attribution. |
| N5 | **Mostly resolved; matrix omission open** | Equal-score stability is tested (`test/skills-ui.test.ts:139-147`); conflicting keybinding precedence is tested (`266-283`). Matrix at `design_draft.md:771` still omits the `runTuiSkillsList` coverage that exists at `test/skills-ui.test.ts:324-447`. | Add the omitted coverage to the matrix. |
| N6 | **Resolved** | `test/e2e.test.ts:600-636` explicitly asserts cached classification/search-index clearing and empty search hits after a new unpinned skill latches passthrough. Passes. | None. |
| N7 | **Open (doc)** | `design_draft.md:782` wording unchanged; `README.md:28-43` (“First run”) does not state that a factory-registered `skills_search` stays exposed with empty hits during passthrough; `pi-skills-defer-设计.md:193` says `skills_search` returns empty hits without distinguishing that the tool is not registered when the policy is missing (`src/index.ts:399`). | Document the known boundary in README / `pi-skills-defer-设计.md` and clarify Resolved Default 4. |
| N8 | **Open (doc)** | The plain-text fallback exists in `src/skills-ui.ts:237-251` and is tested (`test/skills-ui.test.ts:247-257`). `design_draft.md:291,635` still describes only `decodePrintableKey(data)`. | Add the fallback to the input contract text. |
| N9 | **Open (doc)** | `CHANGELOG.md:11-14` still advertises `unpin` and the old picker; `test/README.md` still has duplicate `## 4.` headings at `:123` and `:138`; `design_draft.md:713,761` omits `CHANGELOG.md` from the sync list. | Update CHANGELOG, renumber the test README section, and add CHANGELOG to Phase 5. |

**Additional observation from re-test:** `pi-skills-defer-设计.md:491` and `:613` still claim 316 tests while the current suite has 328; refresh these counts when syncing documentation.

## Reviewer Verification Notes

*   Reviewers were read-only and had no shell tool, so they verified source paths, exports, scripts, and test assertions by reading files. They did not execute `bun run typecheck`, `bun run test`, or the Podman behavior suite.
*   Post-review re-test (2026-12-17, this session): `bun run typecheck` exit 0; `bun run test` 16 files / 328 tests passed; the behavior container was rebuilt from the current working tree with pi 1.10.0 and reported 29/29 scenarios + 3/3 strict probes passing (`test/behavior/artifacts/report.json` `ok: true`, exit 0). The earlier implementation-session report of 316 tests is superseded by these 328 tests.
*   All file paths named in lines 728–782 exist. The Create/Modify/Delete classification matches the repository; there is no Delete entry. Packaging allowlist, pi-tui peer/dev declarations, exported symbols, and the UI copy catalog match the plan.

## Suggested Next Step

The target range is an implementation plan that has already been implemented. The Major findings are a mix of:

1.  Stale or misleading plan/test-matrix statements (M1, M3, M5, M6, M8) that should be corrected in `design_draft.md` to describe the actual contract and coverage.
2.  Real coverage gaps (M6, M7, M8) that should be closed with tests if the plan's claimed edge cases remain required.
3.  Interface/contract gaps in the plan (M2, M4) that should either be documented explicitly or corrected in the plan.
4.  One implementation behavior discrepancy against the design (M9: `classify()` handling invalid pin entries).

Resolve the Major findings before treating Stage 9 as passed.

After the 2026-12-17 re-test: M6, M7, M9 and N6 are closed in code/tests; M8's substantive behavior-coverage gaps are closed; M8's draft wording and the JSON reload-hint scenario remain. The remaining Major work is documentation sync in `design_draft.md` (M1–M5, M8 wording), along with the Nit documentation fixes (N1–N5, N7–N9).