# Stage 8 Intermediate Zoom-Out Report

**Target:** `/home/brra1n0/myProject/pi-deferred-skills/design_draft.md` (`lines 1-234`)
**Reviewer:** `egm-zoom-out`
**Prior reports consulted:** `zoom_out_report.md`, `comprehension_report.md`, `critic_report.md`

## Findings

### [Blocker] Missing Risks & Mitigations section; prior Critic Blocker unresolved
- **Affected Scope:** lines 180-187 (NFR) and missing section after Alternatives
- **Rationale:** The draft still has no failure mode -> impact -> mitigation -> verification table. At least four identified risks lack concrete mitigation: floating `oven/bun:1` drift in `--no-install` semantics; process-wide `--no-install` effect on manual interactive pi flow; F1 `semanticEnabled: false` coverage loss; production `defaultResolvePackageManifest` auto-install under Bun.
- **Recommendation:** Add `## Risks & Mitigations` after Alternatives with one row per failure mode covering at least the four risks above, cross-referencing NFR rather than duplicating it.

### [Major] Production-fix and test-fix boundary unclosed, contradicts Non-Goals
- **Affected Scope:** lines 18, 75-86 (Non-Goals/Open Questions), 166-170 (Alternative D), 224-227 (Detailed item 8)
- **Rationale:** The draft promises production source stays unchanged, yet Open Question 1, conditional item 8, and Alternative D keep `src/semantic.ts`'s `defaultResolvePackageManifest` rewrite inside this proposal. Meanwhile the production root cause (real Bun deployments still download ~70 MB from npm at `src/semantic.ts:658-665`) is only masked in the test wrapper, and no decision states whether Bun-hosted pi is supported.
- **Recommendation:** Keep one explicit boundary. Preferred: close Open Question 1 as out of scope, delete Detailed item 8 (retain Alternative D as rejected alternative with rationale), and state in Non-Goals that production Bun auto-install hardening is a separate follow-up due to module-resolution boundaries, symlink/pnpm layouts, and test cost. If instead including production hardening, remove the "production source unchanged" promise and include probe, tests, and risks together.

### [Major] Offline `--network=none` validation is still optional, not a gate
- **Affected Scope:** lines 90-94 (CUJ 1), 141 (verification step 2), 182 (NFR), 232-234 (acceptance)
- **Rationale:** The purpose of F2 is offline deterministic tests, yet the default `podman run` command in `test/behavior/README.md:11-15` has network; CUJ 1 says "or", verification says "可追加", and acceptance is not bound to the default flow. The claimed offline mitigation is not observable in the default workflow.
- **Recommendation:** Make `--network=none` (or equivalent) a required acceptance condition and the documented default run (can wrap in a script); note image build still requires network. Then: "under `--network=none`, 46/46 pass with exit code 0."

### [Major] F1 `semanticEnabled: false` is local workaround with inaccurate coverage claim
- **Affected Scope:** lines 100 (CUJ 2), 130-136 (Technical Plan F1), 172-176 (Alternative E), 199 (Detailed item 2)
- **Rationale:** Turning off semantics for the whole setting CLI scenario removes the only behavior-test path where default `semanticEnabled: true` + `/skills setting` writes invalid `modelDir` and the next session warns; the dedicated scenario at `test/behavior/run-behavior.mjs:3025-3030` presets config directly. So "不降低覆盖率" is false. Also rejecting Alternative E based on unproven stderr line ordering ignores order-insensitive set assertions.
- **Recommendation:** Prefer structural isolation: split the `modelDir` write/clear steps, or assert an order-insensitive set of expected stderr lines (including the warning) only on the call that emits it. If keeping the config variant, document the exact coverage boundary (default-config setting scenario no longer covered; write-then-warn covered by dedicated preset scenario), remove absolute "不降低覆盖率", and comment the scenario why semantics are off.

### [Major] `--no-install` changes shared wrapper manual interactive behavior without a stated posture
- **Affected Scope:** lines 110-116, 182-186; `test/behavior/Containerfile:15-23`; `test/behavior/README.md:35-57`
- **Rationale:** The wrapper serves both `run-behavior.mjs` and the documented manual TUI flow. Manual sessions default `modelDir: null` and have no package in `/opt/pi-skills-defer/node_modules`; before the fix Bun auto-install fetched the packaged model, after the fix `require.resolve` fails silently to lexical. The image bakes `/opt/pi-skills-defer-model` but it is not a default candidate, so manual semantic testing silently degrades.
- **Recommendation:** State image posture and document it: either scope `--no-install` to the behavior-test entry only, or keep wrapper flag and document that manual sessions must run `/skills setting modelDir /opt/pi-skills-defer-model` (or bake default config), and add this impact to Risks & Mitigations.

### [Major] Floating base image `oven/bun:1` while fix depends on Bun 1.4.5 semantics
- **Affected Scope:** lines 52-60, 112-116, 183; `test/behavior/Containerfile:1`
- **Rationale:** F2 root cause and `--no-install` fix are based on Bun 1.4.5 behavior; floating tag can change flag or auto-install behavior on rebuild, silently reintroducing network fetch or startup failure. Prior Critic flagged this Major and it remains unresolved.
- **Recommendation:** Pin `oven/bun:1.4.5` (or digest), or assert `bun --version` and a build-time smoke check that missing-module resolution does not install/network; record tested Bun version in `test/behavior/README.md`.

### [Major] Comprehension terminology gaps remain unresolved
- **Affected Scope:** lines 24, 41, 43, 52, 54-58, 92-100, 132
- **Rationale:** The draft still uses undefined `pi`, `pi wrapper`, `pi-cli-bundle`, semantic vs lexical degradation, `SEPARATE_CONFIG`, `strict probes`, `prepareCase`, RPC/print. The fix edits `SEPARATE_CONFIG` but readers cannot see its fields (`test/behavior/run-behavior.mjs:77-83`) or judge whether adding `semanticEnabled: false` is safe; the "missing package silently degrades to lexical" mechanism cannot be closed from the document alone.
- **Recommendation:** Add a short terminology/environment note after Overview (pi host CLI, plugin responsibility, semantic vs lexical mode, behavior harness, `SEPARATE_CONFIG`, strict probes) or link the relevant README definitions; keep it brief, no implementation detail.

### [Nit] Evidence chain cites wrong resolver and nonexistent invariant section
- **Affected Scope:** lines 43, 46
- **Rationale:** Explicit `modelDir` does not go through `defaultResolvePackageManifest` (called only when `modelDir` unset via `resolveModelCandidates`, `src/semantic.ts:667-692`); warning is not from that function. Design §11 is "原始构想对照"; numbered invariant 11 is `CLAUDE.md:56`. Explicit modelDir parse/warn is in design §4.4.1 "解析与告警" (`pi-skills-defer-设计.md:374`) and §6 item 22 (`:574`). "附近" references weaken verification.
- **Recommendation:** Cite `resolveModelCandidates`, actual warning path, design §4.4.1 item, §6 item 22, and `CLAUDE.md` invariant 11; give design filename first time; replace "附近" with exact line numbers.

### [Nit] Key validation evidence still depends on temporary paths; 46/46 is predicted, not observed
- **Affected Scope:** lines 24-34, 60, 229-235
- **Rationale:** `report.json` is gitignored; `/tmp/artifacts-run2/report.json` is outside repo and not auditable; the 45/46 experiment fixed only F2, so 46/46 is inferred after adding F1 while acceptance states it as fact.
- **Recommendation:** Label 46/46 as expected until combined rerun; after rerun record reproducible command, `checkedAt`, and brief result in design §10 round 14 (or auditable artifact), not a one-off `/tmp` path.

### [Nit] Document is verbose; micro-decision unresolved; disproportionate to two-line change
- **Affected Scope:** line 86 (Open Question 2), lines 108-144, 144 vs 216-218, lines 180-227
- **Rationale:** Same two-line fix and rationale repeat across CUJ, Technical Plan, NFR, and Detailed Implementation; verification says "必要时 CLAUDE.md" while item 6 makes it mandatory; Open Question 2 can be decided directly in this proposal. 234 lines for a small fix adds maintenance cost.
- **Recommendation:** Keep one authoritative file-level change list, cross-reference elsewhere; make `CLAUDE.md` mandatory or remove item 6; decide "history failures remain in §10, update §8.1/§9 current-result fields" and close Open Question 2.