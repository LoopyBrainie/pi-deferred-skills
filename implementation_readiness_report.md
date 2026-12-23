# Implementation Readiness Report

**Target:** `/home/brra1n0/myProject/pi-deferred-skills/design_draft.md` (`DetailedRange: lines 188-234`; background `FeatureRange: lines 1-187`)

## Reviewer Status

| Reviewer | Status |
| --- | --- |
| `egm-implementation-readiness` | completed |
| `egm-codebase-details` | completed |
| `egm-style` | completed |

GoldfishContext: `[]`.

## Verified Baseline Facts

- All cited repository paths exist; line citations are accurate except `run-behavior.mjs:1667` should be `1666`.
- `test/behavior/artifacts/report.json` (`checkedAt: 2026-12-23T08:22:07.700Z`) is 46 scenarios, 41 pass, 5 fail, `ok: false`, 3/3 strict probes; failure names/errors match the draft.
- `run-behavior.mjs` has 46 `await scenario(` and 3 `strict: true` entries.
- `test/behavior/README.md`, `test/README.md`, design §4.6 / §8 #32 / §8.1 / §9 / §10 round 13 exist as described.

## Prioritized Findings (Blockers -> Major -> Nits)

### Incomplete coverage of other bare `bun` entry points in the same image — Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`
* **Affected Scope:** Lines 192-195, 229-234; `test/behavior/Containerfile:49`, `test/behavior/run-semantic-eval.mjs:13-22`, `test/behavior/run-anthropic-payload.mjs:3`, `test/release/run-release-pipeline.sh:90,102`
* **Discrepancy Description:** Only the `pi` wrapper gets `--no-install`. The image has no `node_modules`; `run-semantic-eval.mjs` imports `@earendil-works/pi-coding-agent` via `src/triggers.ts`, `run-anthropic-payload.mjs` imports `@earendil-works/pi-ai/compat`, and `run-ab-experiment.mjs` imports `src/triggers.ts`; all are launched with bare `bun <script>`. Acceptance applies `--network=none` only to the core behavior suite, while Non-Goals excludes semantic eval but CUJ 3/acceptance requires its gate.
* **Recommendation:** Choose explicitly: either (A) add `--no-install` to all container `bun` script invocations (including README commands, release pipeline, Anthropic experiment) and verify resolution works from existing image installs; or (B) explicitly narrow the offline guarantee to the `pi` wrapper only and revise Goal/NFR/acceptance so semantic eval/Anthropic/release scripts are outside it.

### Shared wrapper `--no-install` changes manual TUI and opt-in real-provider semantics — Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`
* **Affected Scope:** Lines 192-195, 201-204; `test/behavior/Containerfile:15-23`, `test/behavior/README.md:35-57`, `test/behavior/run-real.mjs:11,71,224,398,414`
* **Discrepancy Description:** `/usr/local/bin/pi` is global and shared by manual TUI tests, `pi install` build step, `run-real.mjs` via `PI_BIN`, and behavior tests. Before the fix, manual/real-provider sessions default `semanticEnabled: true`/`modelDir: null` and Bun auto-install fetched the package model; after the fix they silently degrade to lexical. The image bakes `/opt/pi-skills-defer-model` but does not set it as default `modelDir`.
* **Recommendation:** Decide and document posture: either scope `--no-install` to test entry points (keep manual pi normal), or keep wrapper flag and document in Interactive manual test that semantic testing requires `/skills setting modelDir /opt/pi-skills-defer-model` (or bake that config), plus record `run-real.mjs` semantic-path change and add to Risks/NFR Compatibility.

### Detailed item 8 leaves production scope undecided and contradicts Non-Goals — Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`
* **Affected Scope:** Lines 188-227 (esp. 190, 224-227; contrast 18, 85)
* **Discrepancy Description:** Overview promises production source unchanged, Open Question 1 asks whether to harden `defaultResolvePackageManifest`, yet optional item 8 lists modifying `src/semantic.ts` and adding tests without deciding. The proposed alternative algorithm, search-path semantics, symlink/packaged cases, and exact assertions are unspecified; file boundary lacks per-path `Modify/Create/Delete` labels, so Phase 5 cannot build a deterministic write allowlist.
* **Recommendation:** Remove item 8 from Detailed Implementation, close Open Question 1 as out of scope (retain Alternative D rationale), mark every planned file as `Modify` (no Create/Delete expected). If hardening is in scope instead, resolve Open Question 1 first and specify exact resolver algorithm, fallback/error semantics, and tests (missing package, installed package, explicit `modelDir`, symlink, search path).

### Missing Phasing & Checkpoints and concrete test plan — Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`
* **Affected Scope:** Lines 138-144, 188-234
* **Discrepancy Description:** No phase/checkpoint split; two code fixes and all docs are one flat list with one final full verification. The 45/46 intermediate result from F2 alone is not encoded as a checkpoint. Acceptance lists high-level numbers without mapping to specific assertions/scenarios (e.g., setting scenario strict stderr, four availability timeouts, `--network=none` no-download) or complete commands.
* **Recommendation:** Split into phases: (1) Containerfile wrapper + rebuild with build steps success and behavior rerun expected 45/46 only F1 remaining; (2) setting scenario config + rerun expected 46/46, 3/3 strict probes, `ok true`, exit 0 and dedicated invalid-modelDir scenario still passes; (3) update docs/CHANGELOG from observed results; then run core (default and `--network=none`), semantic eval, typecheck, vitest with explicit commands/assertions.

### Detailed item 2 does not pin a fresh per-scenario config object; shared `SEPARATE_CONFIG` mutation is risky — Severity: Major
* **Reviewer Lens:** `egm-codebase-details`
* **Affected Scope:** Lines 197-199; `test/behavior/run-behavior.mjs:77-83,1606-1607,2975-2978,3025-3043`
* **Discrepancy Description:** `SEPARATE_CONFIG` is a module-level shared constant also used by semantic scenarios at 2978 and invalid-modelDir warning scenario at 3028, which depend on default `semanticEnabled: true` (3043 asserts exactly one warning). If implementer adds `semanticEnabled: false` to the shared constant or mutates it, those scenarios silently fail. The draft says "初始配置中加入" without defining the exact fresh-object construction.
* **Recommendation:** Specify explicitly that the scenario passes `{ ...SEPARATE_CONFIG, semanticEnabled: false }` inline to its own `prepareCase`, and state not to modify shared `SEPARATE_CONFIG` at line 77.

### Floating `oven/bun:1` while fix depends on Bun 1.4.5 behavior — Severity: Major
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`
* **Affected Scope:** Lines 192-195, 229-234; `test/behavior/Containerfile:1`
* **Discrepancy Description:** Containerfile uses floating `FROM oven/bun:1`; draft's root-cause analysis and `--no-install` fix rely on Bun 1.4.5 semantics. Rebuild may silently change flag parsing or auto-install defaults, reintroducing network access or failing startup; no version pin/build check is planned.
* **Recommendation:** Pin `oven/bun:1.4.5` or digest, or add a build-time smoke check asserting `bun --no-install` is accepted and missing-package resolution fails without install/network; record tested Bun version in `test/behavior/README.md`.

### Detailed doc-update instructions contain factual and verifiability errors — Severity: Major
* **Reviewer Lens:** `egm-style`, `egm-codebase-details`
* **Affected Scope:** Lines 203, 207-208, 213, 216-218, 234; `test/behavior/README.md:120-125`, `pi-skills-defer-设计.md:428,640,647,660,870`, `test/README.md:58,147`
* **Discrepancy Description:** (a) "保留 2026-12-20 与 2026-12-23 失败记录" mislabels 2026-12-20 40/40 baseline as failure; (b) "把 Recorded clean-container result 更新为修复后复跑结果（目标 46/46…）" writes a target into an observed-results field; (c) "保留第十三轮的失败记录" points to nonexistent content — round 13 #77 says "未容器复验", while 41/46 records are in §4.6/§8.1/§9; (d) semantic eval acceptance "既有门禁数值保持在阈值内" omits boolean/count gates and threshold source; (e) CLAUDE.md update is optional at line 144 but mandatory at 216-218; (f) §10 round numbers in `CLAUDE.md:9` ("第一至第十三轮") and `test/README.md:58` ("第五至第十三轮") are not in the update list; (g) `test/README.md:147` semantic eval heading/value and checkedAt update scope is unstated.
* **Recommendation:** Fix wording and make update scope explicit: keep 2026-12-20 pass baseline and 2026-12-23 41/46 failure summary; record actual rerun result in Recorded field only after observed (label 46/46 expected until rerun); reference §4.6/§8.1/§9 and round 13 #77 accurately; make semantic eval acceptance check `ok:true`, `gates` all true, `deferredTargets.missing=[]`, replay 6/6, CI 51/51, and numeric metrics within README thresholds; make CLAUDE.md update mandatory; update both round-number references to 14; decide semantic-eval rerun/checkedAt policy consistently across both READMEs.

### Nit: miscellaneous codebase and style issues
* **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
* **Affected Scope:** Lines 44, 57, 190, 197-199, 203-208, 213-227, 231-235
* **Discrepancy Description / Recommendation:**
  - `stderr` assertion line is `run-behavior.mjs:1666`, not 1667 (line 1667 is argument line).
  - Explicit `modelDir` warning path misattributes to `defaultResolvePackageManifest` (src/semantic.ts:658-665); correct is `resolveModelCandidates` 672-691 and `warnUnavailable` 872-878 / 886-912; 658 belongs only to F2 package-resolution chain.
  - "每个场景" quantifier too broad: only plugin-enabled, default `semanticEnabled: true`, no `modelDir` CLI calls trigger package resolution; baseline and explicit-modelDir scenarios do not.
  - Add regression guard: existing `host: pi 1.10.0 exports...` scenario already reads `PI_BIN` wrapper (run-behavior.mjs:1993-2009); assert it contains `--no-install` (or add read-only check); `pi --version` build step only proves flag accepted, not auto-install disabled; record Bun version and `--network=none` + report `ok` in acceptance.
  - Add scenario comment explaining why `semanticEnabled: false` is set and that invalid-modelDir warning is covered by dedicated scenario; prevents future removal/assertion widening.
  - Delete defensive sentence "不包含实际实现代码" (line 190).
  - In item 4, distinguish `### 运行核心对比测试` body line 94 from `### probes 与已知偏差` heading line 124; clarify whether 41/46 historical numbers retained in both READMEs (suggest retain).
  - Specify CLAUDE.md insertion location: `## 测试约定 → 行为测试红线` (not vague "测试约定或其它约束").
  - CHANGELOG entry should be maintainer-visible, written in English matching existing file, e.g. describe disabling Bun auto-install and isolating semantic preload side effects; avoid "用户可见" since no user-facing production change.
  - Optional item 8 description has duplicated caveats, unclear "作者" referent, open test file/branch list; if retained, condense to exact file, resolver boundary caveat, and three branch tests.
  - Acceptance "镜像内 src/、test/behavior/、package.json 与本地一致" needs executable check (hash/diff, or include all copied paths from Containerfile:35-39).
  - Acceptance `--network=none` "仍全部通过" should reference line-232 full criteria (46/46, 3/3 probes, `ok === true`, exit 0).
  - Acceptance hardcoded 22 files / 552 tests conflicts with optional item 8 adding tests; state applies to items 1-7 or update accordingly.
  - Wording: replace "破坏离线测试" with "避免 Bun 自动安装可选依赖访问 npm registry，破坏行为测试的离线约束"; fix "必要时 CLAUDE.md" grammar.
  - "当前版本为 `0.0.0-stage` 与 `0.1.0-alpha`" grammar -> "已发布版本包括 ...，`latest` 为 ...".
  - Define project terms/harness terminology at first use (see Comprehension report).