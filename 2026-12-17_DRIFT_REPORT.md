## README.md

- "First run" says the plugin stays entirely out of the way while not ready, but omits that `skills_search` is registered only when `enabled && newSkillDefaultPin !== null`; an already-registered instance that later enters passthrough (for example after a new unpinned skill is discovered) stays exposed and returns empty hits until `/reload`.
- "First run" does not state that a newly discovered skill without a pin triggers passthrough until `/skills` applies a pin; the current wording suggests `newSkillDefaultPin` itself classifies new skills.

## CLAUDE.md

- The design-doc reference still says `§10 评审修正记录（第一至第八轮）`; `pi-skills-defer-设计.md` now includes 第九轮.
- Invariant 7 says `skills_search` is registered only at factory time when `enabled && newSkillDefaultPin !== null` and then says "passthrough 时返回空命中"; it conflates the two states: a missing policy does not register the tool at all, while a registered instance that enters passthrough keeps the tool exposed with empty hits.
- Invariant 3 says lock cleanup re-reads and compares the token; the implementation compares the raw lock bytes for dead-holder and corrupt-lock cleanup and compares the token only on release.
- The `tracker.ts` bullet attributes `/skill:name` recognition to `tracker.ts`; `parseSkillBlock` is used in `src/index.ts`.
- "其余模块无长生命周期状态" omits `atomic.ts`'s module-level temp-file counter (session-level statement is accurate if phrased that way).

## CHANGELOG.md

- Advertises `/skills` subcommands `(list, pin, defer, unpin, show)`; the implemented set is `list`, `pin`, `auto`, `defer`, `show`, `setting` and `unpin` no longer exists.
- Describes the old interactive picker only; it omits the three-value pin model (`auto`), `newSkillDefaultPin`, `/skills setting`, the first-use setup flow, not-ready passthrough and the TUI filter/search list.

## pi-skills-defer-设计.md

- §1.3 lists the host package peer ranges but omits `@earendil-works/pi-tui: "*"` (and its dev `1.9.1` pin) that `package.json`, §9 and `CLAUDE.md` declare.
- §3's architecture diagram says `session_start` reads the store and resets epoch state; it omits the pending-delta flush that happens before the store is re-read (documented in §4.5/§5 and implemented in `src/index.ts`).
- §4.1 describes automatic candidates as `auto` pins or missing pins; D2 of the design draft and `src/catalog.ts` also treat present-but-invalid pin entries as automatic candidates.
- §4.1's readiness paragraph says `skills_search` returns empty hits when not ready without distinguishing that a missing default policy means the tool is not registered at all.
- §4.4's L1 table describes trigger and skill-name matching as whole-word boundary matching without noting the CJK substring branch already stated below the table.
- §9 reports `本地测试共 316 项全部通过`; the current suite has 16 files and 328 passing tests.
- §10 第九轮 reports `vitest 316/316`; the current suite has 328 tests.
- §10 第八轮 reports `仓库 vitest 202/202 通过`, contradicting the previously recorded 201/202 result with the offline packaging failure (the current full suite passes 328/328).

## test/README.md

- Uses `## 4.` twice (TUI manual checklist and explicit opt-in real-provider tests); the conventions section is `## 5.` but should follow the two 4 sections as `## 6.`.
- The behavior scenario list says `print/JSON/JSON 的 setting/pin/auto/defer/show...` and attaches the `[pi-skills-defer]` prefix and clean stdout to both guidance and warnings; JSON-mode stdout is a JSONL event stream (not empty), only the per-session warning carries the prefix, and the setting/show/pin list covers print and JSON.
- The test-method section says host behavior references `§10 第五至第八轮`; the design document now runs through 第九轮.
- The `e2e.test.ts` row does not mention the added passthrough cache-clearing and `setPins` rollback cases (coverage description is incomplete, not false).

## test/behavior/README.md

- The results summary does not cover the expanded JSON-mode command assertions (valid JSONL stdout, plugin text absent, ready count, disabled notice, setting/show/pin/auto/defer, not-ready guidance and warning) or the print-mode reload hint; it only names "command output in print/JSON/RPC modes".

## design_draft.md

- `Status` is still `Draft` although the feature is implemented and verified per `pi-skills-defer-设计.md` §10 第九轮.
- `Verified pi Host Facts` cites stale `src/index.ts` line ranges (`30-37`, `314-367`; current config read is `32-39` and `skills_search` registration is `399-452`) and says `@earendil-works/pi-tui` is not declared in `package.json`, although `peerDependencies` now declares `"*"` and `devDependencies` pins `1.9.1`.
- D7 and the `skills-ui.ts` technical-plan input contract omit the plain-text fallback after `decodePrintableKey` (the implementation appends any control-free chunk, matching pi's tree selector); the technical plan also says filter/query changes clamp the selection, while they reset it to `0`.
- File Boundary and Phase 5 document-sync lists omit `CHANGELOG.md`.
- The `src/guide.ts` technical-plan interfaces omit `SetupPlan.pinnedDefaultCount` and `SetupState.defaultSkillCount`, both required by the overflow predicate and present in `src/guide.ts`.
- `src/catalog.ts` technical-plan text says `automatic` uses `pin === undefined || pin.tier === "auto"`, omitting present-but-invalid pins that the implementation and D2 treat as automatic.
- Phase 1 (line 730) says each stage must be "可构建" although there is no build step; its Verify line duplicates individual test files plus `bun run test` and omits the behavior suite despite modifying `run-behavior.mjs`; line 735 names the nonexistent `SkillsCommandState.setPin` and attributes the action menu to `command.ts`/`test/command.test.ts` although the final menu lives in `src/skills-ui.ts` and `test/skills-ui.test.ts`.
- Phase 2 assigns the "命令先于事件" e2e case to Phase 2 while the command-handler pre-latch is introduced in Phase 3; Phase 2's end condition conflates a missing default policy (tool not registered) with a registered instance entering passthrough (tool exposed with empty hits).
- Phase 3 requires behavior tests to assert `stdout` is empty for both print and JSON; JSON-mode stdout is an event stream asserted to remain valid JSONL.
- The Test Matrix overstates or misattributes coverage: `resolveConfig` ignores unknown keys (only `writeNewSkillDefaultPin` preserves them) and fixed error prefixes are asserted rather than every OS message verbatim; `test/store.test.ts` tests `normalizePinEntry` indirectly through `readStore` and no longer has tombstone tests; `test/catalog.test.ts` tests hidden skills only for `classify` and fingerprint, not for `unpinnedSkills`/`isCatalogReady`; `test/guide.test.ts` does not test the `setPins` rollback (that is in `test/e2e.test.ts`) and only S1 has a zero-visible case; `test/command.test.ts` does not assert the command description (that is in `test/e2e.test.ts`); the `test/skills-ui.test.ts` row omits `runTuiSkillsList` coverage.
- The behavior-test matrix says print and JSON both assert empty `stdout` and broadly attaches the `[pi-skills-defer]` prefix; it also claims JSON reload-hint coverage that does not exist (reload hint is covered in print and RPC only).
- Resolved Default 4 describes the factory-registered tool as staying exposed during passthrough without first stating that a missing default policy means no registration, leaving the two states ambiguous.