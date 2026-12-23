# Goldfish Review Report

**Target:** `/home/brra1n0/myProject/pi-deferred-skills/design_draft.md` (`lines 1-234`)

## Reviewer Status

| Reviewer | Status |
| --- | --- |
| `egm-zoom-out` | completed |
| `egm-zoom-out` (retry) | completed |
| `egm-inventive-catalyst` | completed |
| `egm-inventive-catalyst` (retry) | completed |

## Prioritized Findings (Blockers -> Major -> Nits)

### Non-Goals contradicts retained production change in Open Question 1 / item 8 - Severity: Major
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** `lines 75-82` (Non-Goals), `line 85` (Open Question 1), `lines 166-170` (Alternative D), `lines 224-227` (Detailed Implementation item 8)
* **Discrepancy Description**: Non-Goals states the proposal does not change production code, yet Open Question 1 and conditional item 8 retain a speculative rewrite of `defaultResolvePackageManifest`. The proposal both promises "production source unchanged" and plans a production resolver change, which makes scope and review obligations ambiguous.
* **Rationale & Recommendation**: Remove item 8 from this proposal and close Open Question 1 as explicitly out of scope. State in Non-Goals that Bun runtime hardening is a separate follow-up, and record the rationale (module-resolution boundary, symlink/workspace/pnpm layouts, test cost) so the deferred work is traceable.

### F2 fix masks production Bun auto-install side effect - Severity: Major
* **Reviewer Lens:** `egm-zoom-out` / `egm-inventive-catalyst`
* **Affected Scope:** `lines 48-62` (F2 evidence), `line 85` (Open Question 1), `lines 110-128` (Technical Plan F2)
* **Discrepancy Description**: The root cause is that `defaultResolvePackageManifest` (`src/semantic.ts:658-665`) calls `createRequire(import.meta.url).resolve(...)`, which under Bun's default `--install=auto` downloads the optional `pi-skills-defer-model` package when `node_modules` is absent. Adding `--no-install` only to the test wrapper removes the symptom in the container while leaving production Bun deployments to trigger the same ~70 MB network fetch. The proposal does not state whether Bun is a supported production runtime.
* **Rationale & Recommendation**: Choose and document one boundary: (a) declare the production runtime Node-only (or Bun only with preinstalled dependencies) and track Bun hardening separately, or (b) harden the plugin with a pure capability probe (e.g. `require.resolve.paths()` plus existence checks) without invoking module loading, keeping `--no-install` as defense-in-depth for tests. Secondary liabilities of (b): symlink handling, pnpm/workspace layouts, and ongoing maintenance of a parallel resolution path. Either way, state the trade-off explicitly in the proposal.

### F1 isolation removes the only behavior-test flow where a written invalid modelDir warns in a later session - Severity: Major
* **Reviewer Lens:** `egm-inventive-catalyst`
* **Affected Scope:** `lines 96-100` (CUJ 2), `lines 130-136` (Technical Plan F1), `lines 172-176` (Alternative E); scenario at `test/behavior/run-behavior.mjs:1606-1685`, dedicated warning scenario near `line 3025`
* **Discrepancy Description**: Setting `semanticEnabled: false` for the whole setting-forms scenario prevents the only behavior-test flow where `/skills setting` writes an invalid `modelDir` and a subsequent CLI session emits the `session_start` warning. The dedicated `availability: invalid modelDir warns once and lexical still pushes` scenario presets `config.json` directly, so it does not cover the "written by setting command, observed by a later session" path.
* **Rationale & Recommendation**: Prefer keeping default `semanticEnabled: true` and asserting stderr order-independently (e.g. exact set of the two expected lines) or use an RPC session with an explicit wait for preload completion; alternatively use a valid spaced `modelDir` path so no warning is produced, or split the scenario. If the config variant is retained, document it explicitly and add a deterministic follow-up case covering the write-then-warn path. Note: the assertion must not depend on the nondeterministic interleaving of async preload output and command output.

### Offline `--network=none` run is optional despite offline determinism being a goal - Severity: Major
* **Reviewer Lens:** `egm-zoom-out` / `egm-inventive-catalyst`
* **Affected Scope:** `lines 90-94` (CUJ 1), `line 141` (Verification item 2), `line 182` (NFR), `line 233` (Acceptance)
* **Discrepancy Description**: The default Podman run command in `test/behavior/README.md` still allows network access; `--network=none` appears only as an optional "可追加" proof. Because the whole F2 fix exists to remove network dependence, the default/documented workflow and acceptance criteria should enforce the offline run rather than leave it optional.
* **Rationale & Recommendation**: Make `--network=none` the default and documented run command (or wrap it in the standard run script) and make it a mandatory acceptance criterion. Keep a separate note that image build still needs network. Secondary liability: if a future scenario legitimately needs network, it must be explicitly opted out rather than silently weakening the default.

### Wrong design-doc citation for the stderr-warning contract - Severity: Nit
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** `line 46`
* **Discrepancy Description**: The text cites "设计 §4.4.1 / §11 不变量 11". In `pi-skills-defer-设计.md`, invariant 11 lives in §6; CLAUDE.md has invariant 11 for the push pipeline, while §11 of the design doc is not the invariant list cited here.
* **Rationale & Recommendation**: Cite the exact verifiable anchors: design §4.4.1 plus §6 #22/#23 (where the explicit `modelDir` warning behavior is recorded), or CLAUDE.md invariant 11. Point readers to a locator that resolves.

### Repeated narrative and inconsistent CLAUDE.md requirement - Severity: Nit
* **Reviewer Lens:** `egm-zoom-out`
* **Affected Scope:** `lines 108-144` (Technical Plan), `lines 180-187` (NFR), `lines 188-227` (Detailed Implementation), `line 144` vs `lines 216-218`
* **Discrepancy Description**: The same two one-line changes and rationale are restated across CUJ, Technical Plan, NFR, and the file-by-file list. In addition, one section says `CLAUDE.md` is updated "必要时", while item 6 lists it as mandatory.
* **Rationale & Recommendation**: Consolidate the fix description into one authoritative file-by-file list, trimming repeated prose from the other sections. Decide one status for the `CLAUDE.md` edit; given the project's rule that pi behavior conclusions must stay in sync, listing it as mandatory is consistent with the stated rationale.

### Ephemeral `/tmp` evidence for the 45/46 experiment - Severity: Nit
* **Reviewer Lens:** `egm-zoom-out` / `egm-inventive-catalyst`
* **Affected Scope:** `line 60`, `lines 229-235` (acceptance checks)
* **Discrepancy Description**: The validation experiment cites `/tmp/artifacts-run2/report.json` and the gitignored baseline report, which cannot be audited after the container or machine is gone. The 46/46 acceptance number is also projected rather than observed in a combined run.
* **Rationale & Recommendation**: Record the reproducible command, `checkedAt`, and a compact result summary (or a committed/CI artifact reference) in the proposal or design §10. Label 46/46 as expected-until-rerun until the combined verification is executed.

### Wrapper `--no-install` also affects the manual interactive pi path - Severity: Nit
* **Reviewer Lens:** `egm-inventive-catalyst`
* **Affected Scope:** `lines 112-116`; `test/behavior/Containerfile:15-23`; `test/behavior/README.md` interactive manual test
* **Discrepancy Description**: Changing the shared `/usr/local/bin/pi` wrapper affects not only `run-behavior.mjs` but also the documented interactive `podman run ... pi` workflow. With `--no-install`, model resolution for manual session behavior changes as well (silent lexical fallback unless the baked model path is configured).
* **Rationale & Recommendation**: Define the image posture explicitly: either scope `--no-install` to the behavior-test entry point only, or keep it on the wrapper and configure/bake `modelDir` (or document that manual sessions run lexical-only unless `modelDir` is set). Document the expected manual-run behavior in `test/behavior/README.md`.

### No automated guard for Bun capability / `--no-install` semantics - Severity: Nit
* **Reviewer Lens:** `egm-inventive-catalyst`
* **Affected Scope:** `lines 52-53`, `lines 112-116`
* **Discrepancy Description**: The fix relies on Bun's `--no-install` flag and its current default auto-install behavior, with the base image `oven/bun:1` floating across Bun versions. Nothing in the plan adds a build/runtime check that the flag is honored or fails the build if auto-install behavior changes.
* **Rationale & Recommendation**: Add a small build-time smoke check (e.g. verifying missing-module resolution does not fetch) or pin the Bun version/digest used by the image, and note the minimum tested Bun version in the docs. Secondary liability: pinning increases image-maintenance work.