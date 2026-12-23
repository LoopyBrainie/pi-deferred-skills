# Critical Review Report

**Target:** `/home/brra1n0/myProject/pi-deferred-skills/design_draft.md` (`FeatureRange: lines 1-187`)

## Reviewer Status

| Reviewer | Status |
| --- | --- |
| `egm-design` | completed |
| `egm-structural` | completed |
| `egm-style` | completed |

GoldfishContext: `[]`.

## Prioritized Findings (Blockers -> Major -> Nits)

### Missing Risks & Mitigations section — Severity: Blocker
* **Reviewer Lens:** `egm-structural`
* **Affected Scope:** Active range lines 1-187; best insertion after Alternatives Considered (lines 146-177) or before NFR (lines 180-186)
* **Discrepancy Description:** `feature-spec-standard.md` requires an explicit Risks & Limits / Risks & Mitigations section covering failure modes, security implications, scalability limits, and mitigations. The draft only scatters Cons in Alternatives (lines 146-177) and constraints in NFR (lines 180-186). Unaddressed examples: `--no-install` compatibility across Bun versions, loss of diagnostic feedback when auto-install is disabled, `semanticEnabled: false` masking regressions, and assumptions behind the `--network=none` check.
* **Recommendation:** Add an H2 `## Risks & Mitigations` (or `## Risks & Limits`) with failure mode / impact / mitigation / verification per row, cross-referencing NFR.

### Production Bun auto-install risk not formally decided or mitigated — Severity: Major
* **Reviewer Lens:** `egm-design`
* **Affected Scope:** Lines 48-62 (F2 evidence), 85 (Open Question 1), 180-186 (NFR)
* **Discrepancy Description:** The root cause is production code `defaultResolvePackageManifest` (`src/semantic.ts:658-665`) under Bun auto-install, but the fix only adds `--no-install` to the test container wrapper. Open Question 1 calls production hardening "optional follow-up" without stating whether Bun-hosted pi is a supported runtime. If a real user runs pi under Bun without `node_modules`, the plugin silently fetches ~70 MB from npm with network egress and startup delay.
* **Recommendation:** Add a formal risk item and make an explicit decision: either implement a pure capability-probe guard in this change (with tests), or record a tracked follow-up and explicitly state that Bun-hosted pi is outside this release's supported production matrix.

### Root cause and fix depend on a specific Bun behavior but base image is unpinned — Severity: Major
* **Reviewer Lens:** `egm-design`, `egm-structural`
* **Affected Scope:** Lines 52-60, 110-116, 183; `test/behavior/Containerfile:1`
* **Discrepancy Description:** F2 argument and fix rely on observed Bun 1.4.5 `--install=auto`/`--no-install` semantics, but Containerfile uses floating `FROM oven/bun:1`. A future rebuild may silently change or remove the flag behavior and reintroduce network fetches or startup failures.
* **Recommendation:** Pin the base image tag/digest (or assert `bun --version` plus a missing-package resolution check during build/acceptance) and document this risk.

### Fix's own failure modes not analyzed: `--no-install` blast radius and F1 coverage loss — Severity: Major
* **Reviewer Lens:** `egm-design`, `egm-style`
* **Affected Scope:** Lines 110-116, 130-136, 180-186
* **Discrepancy Description:** The proposal does not analyze `--no-install` applying to the entire pi process: any current or future extension/loader relying on Bun auto-install will fail immediately. The only evidence is one temporary-container test. Separately, setting `semanticEnabled: false` removes the default-configuration combination from the setting scenario, while the document claims coverage is preserved and says `availability: invalid modelDir...` covers it; that dedicated scenario presets config directly rather than going through `/skills setting`.
* **Recommendation:** Document `--no-install`'s process-level blast radius and the verification that all extension load paths still succeed. Explicitly state the coverage boundary of the `semanticEnabled: false` variant: the warning contract is still covered by the dedicated scenario, but the default-on setting combination is intentionally no longer covered by this scenario. Document the variant in the scenario comment and use a fresh config object.

### F1 evidence chain cites wrong resolver and a nonexistent design section — Severity: Major
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** Lines 43, 46
* **Discrepancy Description:** Line 43 attributes the explicit-`modelDir` failure path to `defaultResolvePackageManifest`, but that function is only used for the optional package path when `modelDir` is unset; explicit `modelDir` is handled by `resolveModelCandidates` (`src/semantic.ts:667-692`), and the warning comes from `warnUnavailable` (`src/semantic.ts:872-878`) via `start`. Line 46 cites "设计 §4.4.1 / §11 不变量 11", but design §11 is the original-idea comparison; the numbered invariants are in `CLAUDE.md:56`. The document also uses vague "附近" references for exact line numbers.
* **Recommendation:** Cite `pi-skills-defer-设计.md` §4.4.1 "解析与告警", §6 item 22, and `CLAUDE.md` invariant 11; cite `resolveModelCandidates` / `warnUnavailable` with exact line numbers and remove "附近". Give the design document filename at first reference.

### Open Question 2 points to a not-yet-existing §10 round 14 — Severity: Major
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** Line 86
* **Discrepancy Description:** Open Question 2 says historic failure records stay in "§10 第十四轮", but design §10 currently ends at round 13; the 41/46 records are in §8.1, §9, and `test/README.md`. Round 14 is only proposed later in this draft.
* **Recommendation:** Distinguish future addition from current state: propose adding §10 round 14 for this fix while noting the 2026-12-23 41/46 failure records currently live in §8.1, §9, and `test/README.md`.

### Offline proof is written as optional / either-or — Severity: Major
* **Reviewer Lens:** `egm-style`, `egm-structural`
* **Affected Scope:** Lines 92, 94, 141, 182, 203, 232-234
* **Discrepancy Description:** Goals require no npm registry access, but CUJ 1 Given says "没有 npm registry 访问，或使用 `--network=none` 启动" and verification says `--network=none` "可追加". This makes the offline gate optional and the Then clause not directly observable under the default `podman run` command. Structural also flags the `--network=none` validation assumption as an unanalyzed risk.
* **Recommendation:** Make `--network=none` (or equivalent no-external-network run) a mandatory acceptance step in CUJ 1, verification, and acceptance checks; make Then observable: all 46 scenarios pass and exit code 0 with `--network=none`. Also document the assumption as a risk/mitigation.

### Overgeneralized quantifier "每个场景" and "只需 wrapper 修复即可解决" — Severity: Major
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** Lines 57, 151, 169, 184
* **Discrepancy Description:** Baseline scenarios (`plugin: false`) and explicit-`modelDir` semantic scenarios do not go through `defaultResolvePackageManifest`; only plugin-enabled scenarios with default `semanticEnabled` and no `modelDir` trigger package resolution. Line 169's "当前容器问题只需 wrapper 修复即可解决" is also too broad: the experiment reached 45/46 and F1 still needs a separate fix.
* **Recommendation:** Narrow to "每个加载插件且未配置 `modelDir` 的场景（每次此类 CLI 启动）" and "Bun 自动安装导致的超时场景需 wrapper 修复".

### Alternative E misdescribes what the scenario asserts and claims unproven ordering instability — Severity: Major
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** Line 175 (and related lines 130-136, 172-176)
* **Discrepancy Description:** The scenario currently asserts only setting command outputs and written config; the `semantic model unavailable` line is an unintended side effect of default `semanticEnabled: true`, not an asserted warning. The claim that stderr line order "不保证稳定" is not backed by active-range evidence; the document only notes fire-and-forget preload in `session_start`.
* **Recommendation:** Rewrite: the scenario validates setting command output; the second line is a non-asserted background-preload warning. If claiming ordering, cite `session_start` fire-and-forget scheduling and phrase as "no ordering contract with command output".

### Historical result wording mislabels 2026-12-20 passing baseline as failure — Severity: Nit
* **Reviewer Lens:** `egm-zoom-out` (Stage 5 carry-over)
* **Affected Scope:** Line 203
* **Discrepancy Description:** "保留 2026-12-20 与 2026-12-23 失败记录的历史摘要" incorrectly calls the 2026-12-20 passing baseline (40/40, `ok: true`) a failure record.
* **Recommendation:** Change to "保留 2026-12-20 通过基线与 2026-12-23 失败记录的历史摘要".

### "必要时 CLAUDE.md" vs mandatory edit inconsistency — Severity: Nit
* **Reviewer Lens:** `egm-zoom-out` (Stage 5), `egm-style`
* **Affected Scope:** Lines 144, 216-218
* **Discrepancy Description:** Verification says "必要时更新 CLAUDE.md" (also ungrammatical), while detailed item 6 makes it mandatory.
* **Recommendation:** Pick one status; if mandatory, reword as "以及同步更新 CLAUDE.md 的测试约定".

### Redundant restatement across sections; overlapping NFR content — Severity: Nit
* **Reviewer Lens:** `egm-zoom-out` (Stage 5), `egm-style`
* **Affected Scope:** Lines 108-144, 180-187, 188-227; lines 18, 77, 116, 183, 185
* **Discrepancy Description:** The same two-line fix and scope constraint are restated in Technology Plan, NFR, and Detailed Implementation; rollback and security entries repeat or conflate test-integrity constraints.
* **Recommendation:** Keep one authoritative file list, trim repeated rationale, define scope once in Non-Goals, and move "原始请求体捕获与断言规则不变" out of the security entry into test-integrity constraints.

### Validation evidence relies on ephemeral /tmp artifacts — Severity: Nit
* **Reviewer Lens:** `egm-zoom-out` (Stage 5), `egm-design`, `egm-style`
* **Affected Scope:** Lines 24-34, 60, 229-235
* **Discrepancy Description:** 41/46 baseline points to gitignored `test/behavior/artifacts/report.json`; 45/46 experiment points to `/tmp/artifacts-run2/report.json`, which is outside the repo. The 46/46 acceptance is projected from the two fixes rather than observed in a combined run.
* **Recommendation:** Mark 46/46 as expected until rerun; document reproducible wrapper-edit command and checkedAt summary; record final rerun result in repo docs/artifacts or design §10.

### Alternative C cost omits duplicate ~70 MB model assets in image — Severity: Nit
* **Reviewer Lens:** `egm-design`
* **Affected Scope:** Lines 160-164
* **Discrepancy Description:** Containerfile already builds `/opt/pi-skills-defer-model`; installing the npm package into `node_modules` would duplicate ~70 MB in the image.
* **Recommendation:** Add image size/layer duplication to C's Cons.

### Structure nits: section ordering, list/rule consistency, boundary note placement — Severity: Nit
* **Reviewer Lens:** `egm-structural`, `egm-style`
* **Affected Scope:** Lines 36-60 vs 110-136; 3-6, 15-18, 40-46, 91-94, 150-152, 182-186; 64-66, 81
* **Discrepancy Description:** Problem presents F1 then F2 while Technical Plan presents F2 then F1; Markdown bullet markers and horizontal rules are inconsistent; `### 边界说明` under The Problem duplicates Non-Goals without precise §10 record references.
* **Recommendation:** Keep F1→F2 order or cross-reference; standardize Markdown list markers/rules; move boundary note into Non-Goals and cite specific design lines (records 66/68/77 at lines 835/854/870) once.

### Style/wording nits (Overview, F2, Goals, CUJ, Alternatives, terminology, NFR) — Severity: Nit
* **Reviewer Lens:** `egm-style`
* **Affected Scope:** Lines 11, 18, 52, 55, 57-62, 73, 80, 92-100, 114, 136, 151-158, 164, 174, 186; terminology throughout
* **Discrepancy Description:** "如实" is evaluative and "提案…修复提案" repeats; typo `availablity`, mislabeling 4 baseline failures as "新增功能回归", and "离线原则被破坏" are imprecise; "首次启动等待超时" omits what is waited on; Goal "可复现验证" is not measurable; "§9 待办中的外部事项" is undefined; CUJ Given/When contain actions and Then lacks the exact call/expected string; "解析会立即失败并保持静默降级" is confusing without noting try/catch; "不降低覆盖率" absolute; Alternatives use subjective/ambiguous words; "当前版本为 a 与 b" grammar; undefined project terms (`gitignored`, `strict probes`, 回放, CI, `SEPARATE_CONFIG`, `session_start`, `PI_OFFLINE`, `prepareCase`, RPC/print) and inconsistent harness terminology; NFR security entry includes non-security assertion.
* **Recommendation:** Apply the individual wording fixes listed in style findings 7-22: state "已发布版本包括 `0.0.0-stage` 与 `0.1.0-alpha`"; clarify timeout wait target; make Goals measurable; specify CUJ calls and exact expected stderr for the `modelDir null` invocation; explain try/catch silent fallback; replace absolute "不降低覆盖率" with explicit coverage boundary; define or link project terms at first use; standardize "行为测试装置（harness）" and "容器 pi wrapper"; move test-integrity constraint out of NFR security.