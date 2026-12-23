Status: resolved

# Goldfish Annotated Review Report

**Target:** `/home/brra1n0/myProject/pi-deferred-skills/design_draft.md` (`full file: lines 1-234`)
**Findings Source:** `consolidated_review_report.md`

## Prioritized Findings & AI Suggestions

### [R1] Missing mandatory Risks & Mitigations section — Severity: Blocker
*   **Affected Scope:** lines 180-187 and after Alternatives (`## Risks & Mitigations` missing)
*   **Discrepancy Description:** No failure-mode / impact / mitigation / verification section required by `feature-spec-standard.md`; four identified risks lack concrete mitigation (floating `oven/bun:1`, process-wide `--no-install`, F1 config coverage loss, production Bun auto-install).
*   **Rationale:** Risk analysis is a required section per the feature-spec standard and must cover failure modes and mitigations.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and required by the standard. Add a consolidated risk table before NFR.
*   ***Proposed Edit:***
    *   Location: Between `## Alternatives Considered` and `## Non-Functional Requirements`.
    *   Change: Insert `## Risks & Mitigations` with a table of at least: (1) production Bun auto-install risk — out of scope, tracked follow-up, wrapper flag only test mitigation; (2) floating base image — pin `oven/bun:1.4.5` and build-time check; (3) `--no-install` process-wide effect on manual TUI/`run-real.mjs` — document `modelDir` requirement and verify offline; (4) other container bare `bun` entry points — add `NODE_PATH` to global node_modules and `--no-install` / verify offline; (5) F1 config coverage delta — explicit boundary and dedicated scenario coverage; (6) `--network=none` verification assumption — mandatory acceptance gate.

### [R2] Production hardening scope undecided; Non-Goals contradicts Open Question 1 / item 8 — Severity: Major
*   **Affected Scope:** lines 18, 75-86, 166-170, 224-227; `src/semantic.ts:658-665`
*   **Discrepancy Description:** Overview promises production source unchanged, yet Open Question 1 and optional item 8 retain a `defaultResolvePackageManifest` rewrite without decision or executable precision; production Bun runtime still triggers ~70 MB npm auto-install.
*   **Rationale:** Scope ambiguity prevents deterministic implementation/write allowlist; reviewers split between hardening now vs out-of-scope.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Keep this proposal minimal and consistent with Non-Goals: close Open Question 1 as explicit out-of-scope follow-up and remove item 8; document production Bun residual risk and runtime boundary.
*   ***Proposed Edit:***
    *   Location: Overview line 18; Non-Goals; Open Questions line 85; Detailed Implementation item 8 (lines 224-227); Alternative D.
    *   Change: Replace Open Question 1 with "Resolved: production `defaultResolvePackageManifest` hardening is out of scope for this proposal; Bun-hosted pi is outside this release's supported production matrix; track follow-up (module resolution boundaries, symlink/pnpm layouts, test cost)." Delete Detailed item 8 (keep Alternative D as rejected alternative). State in Non-Goals: "不修改生产源码；不实施 Bun 运行时下的 `defaultResolvePackageManifest` 加固，作为独立后续记录风险." Ensure every remaining planned file is labeled `Modify`.

### [R3] Root cause/fix relies on Bun 1.4.5 semantics while base image is floating — Severity: Major
*   **Affected Scope:** lines 52-60, 112-116, 183; `test/behavior/Containerfile:1`
*   **Discrepancy Description:** `oven/bun:1` can change `--install=auto`/`--no-install` behavior on rebuild; no pin/build guard.
*   **Rationale:** Future rebuild may silently reintroduce network access or startup failure.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Valid; pin tested version and record verification.
*   ***Proposed Edit:***
    *   Location: Detailed Implementation item 1; Containerfile bullet; Risks table.
    *   Change: Change `FROM oven/bun:1` to `FROM oven/bun:1.4.5`; add build-time assertion/smoke check that `bun --version` is 1.4.5 and a missing-package resolution under `--no-install` fails without installing; record tested Bun version in `test/behavior/README.md`.

### [R4] Offline proof is optional/non-gating; `--network=none` not default — Severity: Major
*   **Affected Scope:** lines 90-94, 141, 182, 203-204, 232-234
*   **Discrepancy Description:** CUJ 1 says "or", verification says "可追加", default `podman run` has network; acceptance not bound to observable offline run.
*   **Rationale:** Offline determinism is a core goal and must be verifiable.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Make offline execution the documented default acceptance path.
*   ***Proposed Edit:***
    *   Location: CUJ 1, Technical Plan "验证与记录更新", NFR, Acceptance, `test/README.md`, `test/behavior/README.md`.
    *   Change: Rewrite CUJ 1 Given/When/Then so Given is built image, When is default `podman run --network=none ...` command, Then is 46/46 core + 3/3 strict probes + `ok === true` + exit 0. Change "可追加 `--network=none`" to mandatory step. Update documented default commands to include `--network=none`; note image build still needs network.

### [R5] Other bare `bun` entry points in image not covered by `--no-install` — Severity: Major
*   **Affected Scope:** lines 192-195, 229-234; `test/behavior/Containerfile:49`, `run-semantic-eval.mjs:13-22`, `run-anthropic-payload.mjs:3`, `test/release/run-release-pipeline.sh:90,102`, `run-ab-experiment.mjs:44`
*   **Discrepancy Description:** Only pi wrapper gets `--no-install`; semantic eval/Anthropic/release scripts run bare `bun` in no-`node_modules` image. Verified offline run fails without resolution: `bun --no-install run-semantic-eval.mjs` reports `Cannot find module '@earendil-works/pi-coding-agent'`; with `NODE_PATH=/root/.bun/install/global/node_modules` it passes offline (`ok: true`, 331/323, 6/6, 51/51).
*   **Rationale:** Offline guarantee scope ambiguous; image already has global node_modules; setting `NODE_PATH` fixes resolution.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Adopt option A with concrete NODE_PATH mitigation verified offline.
*   ***Proposed Edit:***
    *   Location: Detailed Implementation item 1 / Containerfile; `test/README.md` semantic eval command; `test/behavior/README.md`; release/Anthropic invocation docs.
    *   Change: Add `ENV NODE_PATH=/root/.bun/install/global/node_modules` to `test/behavior/Containerfile`; add `--no-install` to documented container `bun` script invocations (including `test/release/run-release-pipeline.sh` bun calls) and verify under `--network=none`; list modified files explicitly as `Modify`.

### [R6] Shared wrapper `--no-install` changes manual TUI and opt-in real-provider semantics — Severity: Major
*   **Affected Scope:** lines 192-195, 201-204; `test/behavior/Containerfile:15-23,47`, `test/behavior/README.md:35-57`, `run-real.mjs:11,71,224,398,414`
*   **Discrepancy Description:** Global wrapper serves manual TUI, `pi install`, `run-real.mjs`, behavior tests; manual/real-provider sessions default `semanticEnabled: true`/`modelDir: null`, so after flag they silently degrade to lexical instead of using baked `/opt/pi-skills-defer-model`.
*   **Rationale:** Image behavior change must be documented and decided.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Retain wrapper flag for offline guarantee; document manual/real-provider posture and config path to enable baked model.
*   ***Proposed Edit:***
    *   Location: `test/behavior/README.md` Interactive manual test; design `Risks & Mitigations`, NFR Compatibility, Detailed item 1.
    *   Change: Add note: "Because the wrapper uses `--no-install`, semantic testing in the manual TUI requires `/skills setting modelDir /opt/pi-skills-defer-model` (or config before launch); `run-real.mjs` default model resolution is lexical unless `modelDir` is configured." Add risk row for process-wide flag impact.

### [R7] F1 `semanticEnabled: false` coverage claim inaccurate; Alternative E untested — Severity: Major
*   **Affected Scope:** lines 96-100, 130-136, 172-176, 197-199; `run-behavior.mjs:1606-1685,3025-3045`
*   **Discrepancy Description:** Disabling semantics for setting scenario removes only behavior path where default `semanticEnabled: true` + `/skills setting` writes invalid `modelDir` then next CLI warns; dedicated scenario presets config directly, so "不降低覆盖率" false. Rejecting Alternative E on unproven ordering instability ignores order-insensitive exact-set assertions.
*   **Rationale:** Coverage boundary and unproven ordering claim are inaccurate.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Keep minimal config variant but state exact boundary, remove absolute claim, add scenario comment; remove unproven ordering claim from Alternative E.
*   ***Proposed Edit:***
    *   Location: Technical Plan F1; CUJ 2; Alternative E; Detailed item 2.
    *   Change: Replace "不降低覆盖率" with "本场景不再覆盖默认 `semanticEnabled: true` 下 setting 写入后下一会话告警的组合；该告警契约仍由 `availability: invalid modelDir warns once and lexical still pushes` 场景以预置配置覆盖". Add scenario comment explaining `semanticEnabled: false` prevents invalid-modelDir warning on next CLI start. Rewrite Alternative E: state the warning line is a background preload side effect with no ordering contract and rejection is for determinism/coverage split, not proven line-order race.

### [R8] Detailed item 2 does not pin fresh per-scenario config; shared `SEPARATE_CONFIG` mutation risk — Severity: Major
*   **Affected Scope:** lines 197-199; `run-behavior.mjs:77-83,1606-1607,2975-2978,3025-3043`
*   **Discrepancy Description:** `SEPARATE_CONFIG` is shared by semantic/invalid-modelDir scenarios depending on default `semanticEnabled: true` (line 3043 asserts one warning); adding field to shared constant breaks them.
*   **Rationale:** Implementation without exact object construction can mutate shared constant.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Valid; pin exact fresh object.
*   ***Proposed Edit:***
    *   Location: Detailed item 2.
    *   Change: State exact scenario call: `prepareCase({ plugin: true, config: { ...SEPARATE_CONFIG, semanticEnabled: false }, data: preseedStore() })`; add "不得修改 `test/behavior/run-behavior.mjs:77-83` 的共享 `SEPARATE_CONFIG`"; add comment near scenario.

### [R9] Missing phasing/checkpoints and concrete test plan/commands — Severity: Major
*   **Affected Scope:** lines 138-144, 188-234
*   **Discrepancy Description:** Flat file list with one final verification; 45/46 intermediate not encoded; acceptance lacks mapped scenarios/assertions/commands.
*   **Rationale:** Implementation readiness standard requires phasing/checkpoints and concrete test plan.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Add explicit 3-phase plan and final command/assertion list.
*   ***Proposed Edit:***
    *   Location: Detailed Implementation intro and acceptance.
    *   Change: Add phases: Phase 1 modify Containerfile (pin image, wrapper `--no-install`, NODE_PATH) → rebuild image, verify build steps, rerun behavior expected 45/46 only setting stderr failure; Phase 2 modify setting scenario config & comment → rerun expected 46/46, 3/3 strict probes, `ok === true`, exit 0, dedicated invalid modelDir scenario still passes; Phase 3 update docs from observed results. Add exact commands (`podman build`, `podman run --network=none`, semantic eval, `bun run typecheck`, `bun run test`) and named assertions.

### [R10] F1 evidence chain cites wrong resolver and nonexistent design section — Severity: Major
*   **Affected Scope:** lines 43-46, 86
*   **Discrepancy Description:** Explicit `modelDir` failure path uses `resolveModelCandidates` (`src/semantic.ts:667-692`) and `warnUnavailable` (`:872-878`), not `defaultResolvePackageManifest`; design §11 is "原始构想对照", invariant 11 is `CLAUDE.md:56`; required design refs are §4.4.1 line 374, §6 item 22 line 574; line 1667 should 1666; Open Question 2 references nonexistent §10 round 14.
*   **Rationale:** Unverifiable/wrong citations undermine evidence chain.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Valid; replace with exact references and distinguish planned vs existing sections.
*   ***Proposed Edit:***
    *   Location: F1 evidence paragraph lines 43-46; Open Question 2 line 86.
    *   Change: Cite `pi-skills-defer-设计.md` filename at first mention; replace resolver/warning references with `resolveModelCandidates` (`src/semantic.ts:672-691`), `warnUnavailable` (`:872-878`), `loadWithCandidates` (`:886-912`); cite design §4.4.1 (line 374), §6 item 22 (line 574), `CLAUDE.md` invariant 11; use `run-behavior.mjs:1666`; rewrite OQ2: "拟在 §10 新增第十四轮记录本次核查与修复；2026-12-23 41/46 失败记录当前位于 §4.6/§8.1/§9 与 test/README.md".

### [R11] Detailed doc-update instructions have factual/verifiability errors and omissions — Severity: Major
*   **Affected Scope:** lines 203-218, 231-235; `test/behavior/README.md:120-125`, `test/README.md:58,94,124,147`, `pi-skills-defer-设计.md:428,640,647,660,870`, `CLAUDE.md:9`
*   **Discrepancy Description:** 2026-12-20 pass baseline mislabeled as failure; target 46/46 written into Recorded field; nonexistent round-13 failure record; semantic eval acceptance vague; CLAUDE optional vs mandatory; round numbers stale; test/README:147 semantic eval update scope unclear; item 4 heading/body mix; image consistency check vague; `--network=none` "全部" unclear; 552 conflict with optional tests; CHANGELOG audience/language inconsistency.
*   **Rationale:** Doc updates must be accurate and verifiable.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Valid; rewrite items 3-7 and acceptance with correct facts and explicit update scope.
*   ***Proposed Edit:***
    *   Location: Detailed Implementation items 3-7; acceptance checks.
    *   Change: Item 3: "更新 Recorded clean-container result 为复跑实测结果（预期 46/46、3/3 strict probes、ok true、退出码 0）；保留 2026-12-20 通过基线与 2026-12-23 41/46 失败记录摘要". Item 4: "更新 `### 运行核心对比测试` 正文与 `### probes 与已知偏差` 结果记录；语义评测门禁结果若复跑则更新 checkedAt/数值，否则保持原记录". Item 5: update design status/§4.6/§8#32/§8.1/§9 and append §10 round 14; reference actual historical locations §4.6/§8.1/§9 and round 13 #77 (未容器复验). Item 6: make CLAUDE.md mandatory at `## 测试约定 → 行为测试红线`, update `CLAUDE.md:9` and `test/README.md:58` round ranges to 第十四轮. Item 7: CHANGELOG English maintainer-visible entry. Acceptance: explicit semantic eval criteria (`ok true`, `gates` all true, `deferredTargets.missing=[]`, replay 6/6, CI 51/51, numeric metrics within test/behavior/README thresholds); concrete image hash/diff check; `--network=none` full criteria; note 552 applies to items 1-7.

### [R12] Overgeneralized quantifiers and Alternative E mischaracterization — Severity: Major
*   **Affected Scope:** lines 57, 151-158, 169, 174-175, 184
*   **Discrepancy Description:** Only plugin-enabled/default-semantic/no-`modelDir` CLI calls trigger package resolution, not every scenario; "只需 wrapper 修复即可解决" ignores F1 (45/46); Alternative E misdescribes asserted vs background warning and unproven ordering instability; subjective wording.
*   **Rationale:** Overclaims conflict with actual code paths and experiment.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Narrow claims and align with verified behavior.
*   ***Proposed Edit:***
    *   Location: F2 step 6 line 57; Alternatives A/B/D/E lines 151-175; NFR line 184.
    *   Change: Replace "每个场景" with "每个加载插件、默认 semanticEnabled 且未配置 modelDir 的 CLI 启动"; line 169 limit to "Bun 自动安装导致的超时场景"; rewrite Alternative E as non-asserted background warning with no order contract; replace subjective phrases ("把测试变慢当作正常", "抖动", "真实行为") with observable outcomes.

### [R13] Comprehension/terminology gaps remain — Severity: Major
*   **Affected Scope:** lines 11-18, 24, 34, 41-43, 52-58, 92-106, 112-116, 163, 182-183
*   **Discrepancy Description:** Undefined `pi` host CLI/runtime, plugin responsibility/`deferred`, semantic vs lexical mode, `SEPARATE_CONFIG`, strict probes, `prepareCase`, `session_start`, `PI_OFFLINE`, RPC/print, `availability:`/`command:` prefixes, `/skills setting`, `modelDir`, replay/CI gate terms; design filename appears only at line 66; `/tmp` evidence ephemic.
*   **Rationale:** Fresh reader cannot follow mechanisms or verify config changes.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Valid comprehension gaps; add concise terminology section and links.
*   ***Proposed Edit:***
    *   Location: After Overview (new `## Terminology & Environment`); first design reference line 43; line 60 evidence.
    *   Change: Insert bullet definitions/links (pi host CLI, plugin/default-deferred, semantic vs lexical, behavior harness, `SEPARATE_CONFIG` in `run-behavior.mjs:77-83`, strict probes = 3 strict scenario checks, `session_start`, RPC/print, `availability:`/`command:` prefixes, `/skills setting` + `modelDir`). Give design filename first time; replace `/tmp` evidence with reproducible command/checkedAt summary.

### [R14] Historical wording and baseline labels — Severity: Nit
*   **Affected Scope:** lines 203, 213; Stage 5/7/8/9 reports
*   **Discrepancy Description:** 2026-12-20 mislabeled failure; "第十三轮失败记录" nonexistent; boundary note duplicates Non-Goals.
*   **Rationale:** Factual accuracy.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Worth fixing with exact wording.
*   ***Proposed Edit:***
    *   Location: Detailed item 3/5; Problem `### 边界说明`.
    *   Change: "保留 2026-12-20 通过基线（40/40、ok true）与 2026-12-23 失败记录（41/46、ok false）"; "保留 §10 第十三轮 #77 原文（含未容器复验）"; move boundary note under Non-Goals and cite §10 line refs 835/854/870.

### [R15] CLAUDE.md status/placement and round-range inconsistency — Severity: Nit
*   **Affected Scope:** lines 144, 216-218; `CLAUDE.md:9`
*   **Discrepancy Description:** "必要时" vs mandatory; vague insertion location; round range stale.
*   **Rationale:** Plan inconsistency.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Make mandatory and precise.
*   ***Proposed Edit:***
    *   Location: Verification/record update line 144; Detailed item 6.
    *   Change: "以及同步更新 CLAUDE.md 的测试约定（`## 测试约定 → 行为测试红线`）"; update `CLAUDE.md:9` to "第一至第十四轮".

### [R16] Redundant/verbose narrative and NFR overlap — Severity: Nit
*   **Affected Scope:** lines 108-144, 180-227; 18/77/116/183/185
*   **Discrepancy Description:** Same two-line fix repeated; scope repeated; security NFR includes test-integrity rule.
*   **Rationale:** Review surface and duplication.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Worth trimming for maintainability.
*   ***Proposed Edit:***
    *   Location: Technical Plan/NFR/Detailed Implementation.
    *   Change: Keep detailed data-flow + one authoritative file table; replace repeated rationale with cross-references; state "生产源码保持不变" once in Overview/Non-Goals; move test-integrity statement out of NFR security to test-integrity/verification section.

### [R17] Evidence reproducibility / predicted vs observed — Severity: Nit
*   **Affected Scope:** lines 24-34, 60, 229-235
*   **Discrepancy Description:** `/tmp/artifacts-run2/report.json` ephemeral; 41/46 in gitignored report; 46/46 predicted not observed.
*   **Rationale:** Evidence must be auditable.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Record reproducible experiment and label prediction.
*   ***Proposed Edit:***
    *   Location: F2 validation experiment; acceptance checks; Detailed item 3/5.
    *   Change: Add "46/46 为叠加 F1 修复后的预期结果，待组合复跑确认"; document one-off command (modify wrapper line adding `--no-install`, `podman run ...`) and summary `checkedAt`; after rerun record actual report/checkedAt in design §10 round 14 or committed/archived artifact; avoid relying solely on `/tmp` path.

### [R18] Alternative C cost omission — Severity: Nit
*   **Affected Scope:** lines 160-164
*   **Discrepancy Description:** Image already has `/opt/pi-skills-defer-model`; installing npm package adds ~70 MB duplicate assets/layer.
*   **Rationale:** Incomplete alternative comparison.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Easy accurate addition.
*   ***Proposed Edit:***
    *   Location: Alternative C Cons.
    *   Change: Add "镜像已烘焙 /opt/pi-skills-defer-model，再安装 npm 包会重复约 70 MB 模型资产并增大镜像层".

### [R19] Structural formatting/order nits — Severity: Nit
*   **Affected Scope:** lines 36-60 vs 110-136; 3-6/15-18/40-46/91-94/150-152/182-186; 64-66/81
*   **Discrepancy Description:** F1/F2 order reversed between Problem and Technical Plan; mixed list markers/rules; boundary note misplaced/duplicated.
*   **Rationale:** Structural consistency.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Low-risk formatting cleanup.
*   ***Proposed Edit:***
    *   Location: Technical Plan order; document lists/rules; boundary section.
    *   Change: Make Technical Plan follow F1 then F2 (or add cross-reference note); standardize `- ` bullets and rule placement; move boundary note into Non-Goals with specific refs.

### [R20] Style/wording nits (Overview/F2/Goals/CUJ/Alternatives/NFR) — Severity: Nit
*   **Affected Scope:** lines 11, 18, 52, 55, 57-62, 73, 80, 92-100, 114, 136, 151-158, 164, 174, 186
*   **Discrepancy Description:** "如实" evaluative, repeated "提案…修复提案", `availablity` typo, "新增功能回归" misclassification, "离线原则被破坏", "首次启动等待超时" unclear, Goal not measurable, undefined "外部事项", CUJ Given/When inverted/missing exact strings, silent fallback unexplained, absolute "不降低覆盖率", "(当前版本为 a 与 b)" grammar, undefined terms/mixed English, NFR security mixed.
*   **Rationale:** Clarity and verifiability.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Valid wording improvements; apply targeted replacements.
*   ***Proposed Edit:***
    *   Location: Listed lines/sections.
    *   Change: Replace "如实" removed; "本提案针对仍存在的 5 项失败进行事实核查并提出修复方案"; fix `availability:` scenarios; "在未修改仓库代码的一次性容器中"; "违反 test/README.md 与设计 §8.1 的离线约束"; clarify timeout waits on Bun download/extract; make Goal measurable; define specific §9 items or remove; rewrite CUJ Given/When and specify `modelDir null` expected stderr; explain `defaultResolvePackageManifest` try/catch returns undefined; replace absolute claim; fix version sentence; define terms; move test-integrity out of security.

### [R21] Codebase verification nits — Severity: Nit
*   **Affected Scope:** lines 44, 57, 182, 192-195, 229-234; `run-behavior.mjs:1666,1993-2009`
*   **Discrepancy Description:** stderr assertion line 1667 vs 1666; explicit modelDir misattribution; "每个场景" broad; no automated guard wrapper contains `--no-install`; `pi --version` doesn't prove disabled auto-install; bun version unrecorded.
*   **Rationale:** Accuracy and regression protection.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Easy concrete corrections and guard.
*   ***Proposed Edit:***
    *   Location: F1/F2 lines; Detailed item 1/2/verification; existing `host: pi 1.10.0 exports...` scenario.
    *   Change: Use `run-behavior.mjs:1666`; fix resolver attribution; narrow quantifier; add wrapper content assertion (`--no-install`) in existing host-export scenario or a read-only check; record Bun 1.4.5 in README; add `--network=none` + report `ok` acceptance.

### [R22] Detailed implementation minor omissions — Severity: Nit
*   **Affected Scope:** lines 197-199, 203-208, 213-227, 231-235; `CLAUDE.md:9`, `test/README.md:58,94,124,147`
*   **Discrepancy Description:** Missing scenario comment; CLAUDE/test round ranges not updated; semantic eval checkedAt policy unclear; test/README history handling; image consistency check non-executable; `--network=none` "全部" ambiguous; 552 conflict with optional tests; exact acceptance commands missing.
*   **Rationale:** Implementation clarity.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Fold into explicit doc-update and acceptance edits.
*   ***Proposed Edit:***
    *   Location: Detailed items 2-7 and acceptance.
    *   Change: Add comment requirement; add round-range updates; state semantic-eval rerun policy; unify README historical retention; specify image hash/diff check; reference full acceptance criteria; note 552 applies to items 1-7; include full commands.

### [R23] Optional item 8 description cleanup — Severity: Nit
*   **Affected Scope:** lines 224-227
*   **Discrepancy Description:** Item 8 duplicates Open Question 1 caveats, unclear "作者" referent, open test file/branch list.
*   **Rationale:** If retained needs precision; currently removed by R2 decision.
*   ***AI Suggestion:*** PROPOSE FIX
*   **Justification:** Remove item under R2 rather than expanding it.
*   ***Proposed Edit:***
    *   Location: Detailed Implementation item 8.
    *   Change: Delete item 8 entirely; leave production hardening only as Alternative D (rejected) and tracked risk note per R2.