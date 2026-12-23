# Consolidated Review Report

**Target:** `/home/brra1n0/myProject/pi-deferred-skills/design_draft.md`
**Date:** 2026-12-23
**Mode:** Consolidated report with all review rubrics (Stages 5–9)
**Semantic Split:** `FeatureRange: lines 1-187`, `DetailedRange: lines 188-234`
**GoldfishContext:** `[]`

## Stage Reports and Reviewer Status

| Stage | Report | Reviewers | Status |
| --- | --- | --- | --- |
| 5 Initial Zoom Out | `zoom_out_report.md` | `egm-zoom-out`, `egm-inventive-catalyst` | reviewer handbacks completed and included; synthesizer file labels them `not run` due to mailbox delivery issue |
| 6 Comprehension | `comprehension_report.md` | `egm-comprehension` | completed |
| 7 Critic | `critic_report.md` | `egm-design`, `egm-structural`, `egm-style` | completed |
| 8 Intermediate Zoom Out | `intermediate_zoom_out_report.md` | `egm-zoom-out` | completed |
| 9 Implementation Readiness | `implementation_readiness_report.md` | `egm-implementation-readiness`, `egm-codebase-details`, `egm-style` | completed |

## Severity Summary

- 🔴 Blocker: 1
- 🟡 Major: 12
- 🟢 Nit: 10 consolidated groups

## Consolidated Findings

### 🔴 B1 — Missing mandatory Risks & Mitigations section
- **Sources:** Stage 7 `egm-structural` Blocker; Stage 8 Blocker.
- **Affected Scope:** lines 180-187 and after Alternatives.
- **Discrepancy:** No failure-mode / impact / mitigation / verification section required by `feature-spec-standard.md`. Four identified risks have no concrete mitigation: floating `oven/bun:1`; process-wide `--no-install` effects; F1 config coverage loss; production Bun auto-install.
- **Recommendation:** Add `## Risks & Mitigations` after Alternatives, covering at least those four risks with verification, cross-referenced with NFR.

### 🟡 M1 — Production hardening scope undecided; Non-Goals contradicts Open Question 1 / item 8
- **Sources:** Stage 5 zoom-out/inventive Major; Stage 7 `egm-design` Major, `egm-structural` Blocker/Risk; Stage 8 Major; Stage 9 `egm-implementation-readiness` Major #3 and `egm-codebase-details` Major #2.
- **Affected Scope:** lines 18, 75-86, 166-170, 224-227; `src/semantic.ts:658-665`.
- **Discrepancy:** Non-Goals promises production source unchanged, yet Open Question 1 and optional item 8 keep a `defaultResolvePackageManifest` rewrite in scope without decision or executable precision. Under Bun, production code still triggers ~70 MB npm auto-install for missing optional package; wrapper flag only masks tests.
- **Recommendation:** Decide explicitly (author decision): (A) remove item 8, close Open Question 1 as out of scope, state Bun-hosted pi is outside supported production matrix and record tracked follow-up risk with rationale (module-resolution boundaries, symlink/pnpm layouts, test cost); or (B) include production pure capability probe in this proposal (using `resolve.paths` + existence checks, keep `--no-install` as defense-in-depth) with exact algorithm, fallback semantics, and tests for missing/installed/symlink/search-path cases. Label every file `Modify/Create/Delete`; no optional files in allowlist.

### 🟡 M2 — Root cause/fix relies on Bun 1.4.5 semantics while base image is floating
- **Sources:** Stage 7 `egm-design` Major #2; Stage 8 Major; Stage 9 `egm-implementation-readiness` Major #5, `egm-codebase-details` Nit.
- **Affected Scope:** lines 52-60, 112-116, 183; `test/behavior/Containerfile:1`.
- **Discrepancy:** `oven/bun:1` can change `--install=auto`/`--no-install` behavior on rebuild, reintroducing network fetch or startup failure; no pin/build guard.
- **Recommendation:** Pin `oven/bun:1.4.5` or digest, or add build-time `bun --version` assertion plus missing-package resolution smoke check; record tested Bun version in `test/behavior/README.md`.

### 🟡 M3 — Offline proof is optional/non-gating; `--network=none` not default
- **Sources:** Stage 5 zoom-out Major; Stage 7 `egm-style` Major #4; Stage 8 Major; Stage 9 `egm-codebase-details` Nit.
- **Affected Scope:** lines 90-94, 141, 182, 203-204, 232-234.
- **Discrepancy:** Goals require no npm registry access, but CUJ 1 says "or", verification says "可追加", and default `podman run` command has network. Acceptance is not bound to an observable offline run.
- **Recommendation:** Make `--network=none` (or equivalent) mandatory in CUJ 1, verification, and acceptance; document default offline run command (image build still needs network); make Then observable: under `--network=none`, 46/46 core scenarios, 3/3 strict probes, `ok === true`, exit 0.

### 🟡 M4 — Other bare `bun` entry points in image not covered by `--no-install`
- **Sources:** Stage 9 `egm-implementation-readiness` Major #1.
- **Affected Scope:** lines 192-195, 229-234; `test/behavior/Containerfile:49`, `run-semantic-eval.mjs:13-22`, `run-anthropic-payload.mjs:3`, `test/release/run-release-pipeline.sh:90,102`, `run-ab-experiment.mjs:44`.
- **Discrepancy:** Only pi wrapper gets `--no-install`; semantic eval, Anthropic experiment, and release scripts run bare `bun` in a no-`node_modules` image and may trigger auto-install/resolution. Non-Goals excludes semantic eval, but CUJ 3/acceptance requires its gate; offline guarantee scope is ambiguous.
- **Recommendation:** Choose: (A) add `--no-install` to all container `bun` script invocations and verify existing image installation resolution; or (B) narrow offline guarantee to pi wrapper only and revise Goal/NFR/acceptance accordingly.

### 🟡 M5 — Shared wrapper `--no-install` changes manual TUI and opt-in real-provider semantics
- **Sources:** Stage 7 `egm-design` #3; Stage 8 Major; Stage 9 `egm-implementation-readiness` Major #2, `egm-codebase-details` Major #4.
- **Affected Scope:** lines 192-195, 201-204; `test/behavior/Containerfile:15-23,47`, `test/behavior/README.md:35-57`, `run-real.mjs:11,71,224,398,414`.
- **Discrepancy:** Global `/usr/local/bin/pi` serves manual TUI, `pi install`, `run-real.mjs`, and behavior tests. Manual and real-provider sessions default `semanticEnabled: true`/`modelDir: null`; wrapper flag makes them silently degrade to lexical instead of using baked `/opt/pi-skills-defer-model`.
- **Recommendation:** Define and document posture: either scope flag to test entry points, or keep flag and document manual semantic test requires `/skills setting modelDir /opt/pi-skills-defer-model` (or bake default config), record `run-real.mjs` semantic path change, add to Risks/NFR.

### 🟡 M6 — F1 `semanticEnabled: false` coverage claim inaccurate; alternative assertion untested
- **Sources:** Stage 5 `egm-inventive-catalyst` Major; Stage 7 `egm-design` #3, `egm-style` #6; Stage 8 Major; Stage 9 style relation.
- **Affected Scope:** lines 96-100, 130-136, 172-176, 197-199; `run-behavior.mjs:1606-1685,3025-3045`.
- **Discrepancy:** Disabling semantics for the setting scenario removes the only behavior-test path where default `semanticEnabled: true` + `/skills setting` writes invalid `modelDir` and the next CLI session warns; dedicated invalid-modelDir scenario presets config directly, so "不降低覆盖率" is false. Rejecting Alternative E based on unproven stderr line ordering ignores order-insensitive set assertions. "stderr 第二行来自竞争" lacks evidence; only fire-and-forget scheduling is documented.
- **Recommendation:** Prefer structural isolation: split write/clear steps or assert an order-insensitive exact set of expected stderr lines on the call emitting both; if keeping config variant, state exact coverage boundary (default-config setting combo no longer covered; write-then-warn covered by dedicated preset scenario), remove absolute claim, comment scenario why semantics off. Cover either way with deterministic test.

### 🟡 M7 — Detailed item 2 does not pin fresh per-scenario config; shared `SEPARATE_CONFIG` mutation risk
- **Sources:** Stage 9 `egm-codebase-details` Major #1.
- **Affected Scope:** lines 197-199; `run-behavior.mjs:77-83,1606-1607,2975-2978,3025-3043`.
- **Discrepancy:** `SEPARATE_CONFIG` is shared by semantic and invalid-modelDir scenarios that depend on default `semanticEnabled: true` (3043 asserts one warning). Adding `semanticEnabled: false` to shared constant/mutating it breaks them silently.
- **Recommendation:** Specify exact inline fresh object for this scenario only (`{ ...SEPARATE_CONFIG, semanticEnabled: false }`) and explicitly prohibit modifying shared constant at line 77; add comment with reason.

### 🟡 M8 — Missing phasing/checkpoints and concrete test plan/commands
- **Sources:** Stage 9 `egm-implementation-readiness` Major #4, `egm-codebase-details` Major #3.
- **Affected Scope:** lines 138-144, 188-234.
- **Discrepancy:** Two code fixes and all doc updates are one flat list with one final verification; 45/46 intermediate stage not encoded; acceptance lacks mapped scenarios/assertions and exact commands.
- **Recommendation:** Phase 1 Containerfile + rebuild + rerun expecting 45/46 only F1; Phase 2 setting scenario + rerun expecting 46/46, 3/3 probes, `ok true`, exit 0 and dedicated invalid-modelDir still passing; Phase 3 docs from observed results; final commands include default + `--network=none` core, semantic eval, typecheck, vitest, with named assertions.

### 🟡 M9 — F1 evidence chain cites wrong resolver and nonexistent design section
- **Sources:** Stage 7 `egm-style` Majors #1-#3; Stage 8 Nit; Stage 9 `egm-codebase-details` Nit; Stage 6 comprehension #10.
- **Affected Scope:** lines 43-46, 86.
- **Discrepancy:** Explicit `modelDir` failure path goes through `resolveModelCandidates` (`src/semantic.ts:667-692`) and `warnUnavailable` (`:872-878`), not `defaultResolvePackageManifest` (only when `modelDir` unset). `pi-skills-defer-设计.md` §11 is "原始构想对照"; invariant 11 is at `CLAUDE.md:56`; design requirements are §4.4.1 (line 374) and §6 item 22 (line 574). "附近" references are imprecise; line 1667 should be 1666. Open Question 2 says "§10 第十四轮" exists though §10 ends at round 13.
- **Recommendation:** Cite exact functions/lines and design filename at first mention; cite `CLAUDE.md` invariant 11 + design §4.4.1/§6 #22; distinguish proposed round 14 from existing §4.6/§8.1/§9 records; replace vague line refs (`1666` not `1667`).

### 🟡 M10 — Detailed doc-update instructions have factual/verifiability errors and omissions
- **Sources:** Stage 9 `egm-style` Majors #1-#5 and Nits #7-#15; Stage 9 `egm-codebase-details` Nits; Stage 8 Nit.
- **Affected Scope:** lines 203-218, 231-235; `test/behavior/README.md:120-125`, `test/README.md:58,94,124,147`, `pi-skills-defer-设计.md:428,640,647,660,870`, `CLAUDE.md:9`.
- **Discrepancy:** (a) 2026-12-20 passing 40/40 baseline mislabeled as failure record; (b) target 46/46 written into `Recorded clean-container result` (must be observed result); (c) "保留第十三轮的失败记录" nonexistent — round 13 #77 says "未容器复验", 41/46 records are in §4.6/§8.1/§9; (d) semantic eval acceptance "既有门禁数值保持在阈值内" omits boolean/count gates/threshold source; (e) CLAUDE.md edit says "必要时" vs mandatory item 6; (f) `CLAUDE.md:9` "第一至第十三轮" and `test/README.md:58` "第五至第十三轮" need update to 14; (g) `test/README.md:147` semantic eval checkedAt/value update scope unstated; (h) item 4 references body sentence as section heading and doesn't specify history retention in test/README; (i) acceptance "镜像内与本地一致" lacks executable check; "仍全部通过" undefined; 552 hardcoded conflicts with optional new tests; CHANGELOG says user-visible/Chinese while file is English/maintainer-visible; wording nits.
- **Recommendation:** Correct baseline wording; label 46/46 as expected until rerun and record only actual observed results; reference §4.6/§8.1/§9 and round 13 #77 accurately; make semantic eval acceptance explicit; make CLAUDE.md mandatory and specify insertion at `## 测试约定 → 行为测试红线`; update both round-number refs; state semantic eval rerun/checkedAt policy; standardize README history retention; make image consistency check concrete; define `--network=none` full acceptance; note 552 caveat for optional tests; write CHANGELOG entry in English as maintainer-visible.

### 🟡 M11 — Overgeneralized quantifiers and Alternative E mischaracterization
- **Sources:** Stage 7 `egm-style` Majors #5-#6; Stage 9 `egm-codebase-details` Nit; Stage 9 style.
- **Affected Scope:** lines 57, 151-158, 169, 174-175, 184.
- **Discrepancy:** Only plugin-enabled/default-semantic/no-`modelDir` CLI calls trigger package resolution, not "every scenario"; "只需 wrapper 修复即可解决" ignores F1 (45/46 experiment); Alternative E falsely says scenario asserts the warning and ordering is unstable without evidence; other subjective/ambiguous phrasings.
- **Recommendation:** Narrow quantifiers; rewrite Alternative E as non-asserted background warning with no order contract; replace subjective wording with observable outcomes.

### 🟡 M12 — Comprehension/terminology gaps remain
- **Sources:** Stage 6 Comprehension Majors #1-#5 and Nits #6-#11; Stage 8 Major.
- **Affected Scope:** lines 11-18, 24, 34, 41-43, 52-58, 92-106, 112-116, 163, 182-183.
- **Discrepancy:** Undefined project-specific terms: `pi` host CLI/runtime, plugin responsibility/`deferred` skills, semantic vs lexical mode, `SEPARATE_CONFIG`, `strict probes`, `prepareCase`, `session_start`, `PI_OFFLINE`, RPC/print, `availability:`/`command:` prefixes, `/skills setting` and `modelDir`, replay/CI gate terms; design filename appears only at line 66; `/tmp` evidence non-reproducible.
- **Recommendation:** Add short terminology/environment section after Overview or link README definitions; give filename at first design reference; make evidence reproducible (record command/checkedAt/summary in repo docs).

## 🟢 Consolidated Nit Groups

### N1 — Historical wording and baseline labels
- Sources: Stage 5/7/8/9 (misc). Fix "保留 2026-12-20 通过基线与 2026-12-23 41/46 失败记录"; align README history retention; reference specific §10 records (lines 835/854/870) and avoid duplicate boundary note in Problem vs Non-Goals.

### N2 — CLAUDE.md status/placement inconsistency
- Sources: Stage 5 zoom-out, Stage 7 style #16, Stage 8, Stage 9 style #5/#9. Make mandatory update; specify `## 测试约定 → 行为测试红线`; update round range to 第十四轮.

### N3 — Redundant/verbose narrative and NFR overlap
- Sources: Stage 5 zoom-out, Stage 7 style #18, Stage 8. Keep one authoritative file table; trim repeated rationale; scope statement once in Non-Goals; move test-integrity rule out of security NFR.

### N4 — Evidence reproducibility / predicted vs observed
- Sources: Stage 5 zoom-out, Stage 6 #11, Stage 7 design #4, Stage 8. Label 46/46 predicted until rerun; record reproducible wrapper-edit command, image source, checkedAt summary in proposal/design §10 or auditable artifact; don't rely solely on `/tmp/artifacts-run2/report.json`.

### N5 — Alternative C cost omission
- Sources: Stage 7 design #5. Add ~70 MB duplicate image asset/layer cost to Alternative C.

### N6 — Structural formatting/order nits
- Sources: Stage 7 structural #2-#4, style #10. Keep F1→F2 order or cross-reference; standardize list markers/horizontal rules; move `边界说明` under Non-Goals with precise design line refs.

### N7 — Style/wording nits (Overview/F2/Goals/CUJ/Alternatives/NFR)
- Sources: Stage 7 style #7-#22; Stage 9 style #6/#15. Remove evaluative "如实"; fix repeated "提案…修复提案"; fix `availablity` typo and "新增功能回归" misclassification; clarify "首次启动等待超时" waits on Bun download/extract; make Goal "可复现验证" measurable; define "§9 待办中的外部事项"; fix CUJ Given/When and exact expected stderr string for `modelDir null` invocation; clarify try/catch silent fallback; replace absolute "不降低覆盖率"; fix "当前版本为 a 与 b"; define terminology consistently; fix "破坏离线测试" wording.

### N8 — Codebase verification nits
- Sources: Stage 9 codebase. `run-behavior.mjs:1666` vs 1667; explicit modelDir warning attribution; "每个场景" quantifier; add regression guard asserting wrapper contains `--no-install` in existing host exports scenario (or read-only check) and record Bun version; `pi --version` not proof auto-install disabled.

### N9 — Detailed implementation minor omissions
- Sources: Stage 9 impl #6-#7 and style #12-#14. Update `CLAUDE.md:9`/`test/README.md:58` round ranges; add scenario comment; clarify semantic eval rerun/checkedAt; specify test/README history handling; make "镜像内与本地一致" executable; reference full acceptance criteria for `--network=none`; handle 552 conflict with optional tests; specify exact acceptance commands.

### N10 — Optional item 8 description cleanup
- Sources: Stage 9 style #11, Stage 9 impl #3; Stage 5/7/8 scope findings. If retained (after deciding M1), condense to exact file, resolver boundary caveat, and three test branches; otherwise delete/move to rejected alternatives.

## Traceability Matrix

| Raw finding source | Consolidated ID |
| --- | --- |
| Stage 7 structural Blocker Risks & Mitigations; Stage 8 Blocker | B1 |
| Stage 5 zoom-out/inventive Major production Bun risk; Stage 7 design #1; Stage 8 Major boundary; Stage 9 impl #3/codebase #2 | M1, M9, N10 |
| Stage 7 design #2; Stage 8 Major floating bun; Stage 9 impl #5/codebase Nit | M2 |
| Stage 5 zoom-out Major network; Stage 7 style #4; Stage 8 Major; Stage 9 codebase Nit | M3, N8 |
| Stage 9 impl #1 | M4 |
| Stage 7 design #3; Stage 8 Major wrapper; Stage 9 impl #2/codebase #4 | M5, N2 |
| Stage 5 inventive Major F1; Stage 7 design #3/style #6; Stage 8 Major F1 | M6, M11 |
| Stage 9 codebase #1 | M7 |
| Stage 9 impl #4/codebase #3 | M8, N9 |
| Stage 7 style #1-#3; Stage 8 Nit; Stage 9 codebase Nits; Stage 6 #10 | M9, N8 |
| Stage 9 style #1-#5/#7-#15; Stage 9 codebase Nits; Stage 8 Nit | M10, N1, N2, N3, N4, N9 |
| Stage 7 style #5-#6; Stage 9 codebase Nit | M11, N7 |
| Stage 6 Majors #1-#5/Nits #6-#11; Stage 8 Major terminology | M12, N7 |
| Stage 5/7/8/9 historical wording & structure | N1, N6 |
| Stage 7 design #5 | N5 |
| Stage 9 style #11 / impl #3 | N10 |

## Author Decisions Needed

1. **Production Bun hardening (M1):** decide in-scope pure resolver guard vs out-of-scope explicit runtime boundary/follow-up. This affects `src/semantic.ts`, tests, allowlist, and M2/M4/M5 scope.
2. **`--no-install` scope (M4/M5):** decide whether to apply it to all image `bun` entry points or only pi wrapper/test entry points, and whether to set baked `modelDir` for manual TUI.
3. **F1 assertion strategy (M6):** decide between scenario config variant with documented coverage boundary vs order-insensitive multi-line assertion / split scenario.
4. **Offline gate (M3):** adopt `--network=none` default run and acceptance or keep explicit separate gate; align docs.