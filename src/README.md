# pi-skills-defer extension source

## Overview

Runtime source of the `pi-skills-defer` pi extension. `index.ts` is the
single stateful orchestrator: it wires pi events, owns the in-memory store,
pending `StoreDelta`, serial flush queue, epoch marker, search index cache and
semantic runtime. The remaining modules are pure or hold only local file I/O,
so they can be tested independently.

There is no build step. `package.json` (`main`, `exports`, `pi.extensions`)
points directly at `src/index.ts`; pi loads the TypeScript through jiti, so
relative imports carry explicit `.ts` extensions. Host-provided pi packages
and `typebox` are declared as `"*"` in `peerDependencies` (tested on pi 1.9.1
and 1.10.0) and must not be moved into `dependencies`.

Per-turn data flow (`before_agent_start`):

`options.skills` → tier classification → apply catalog decisions to
`options.skills` / `options.sections` → availability-update evaluation for user
messages → return a `custom` message (or nothing). At request construction,
`context_with_system` maps this extension's own `custom` update messages to
`role: "system"` for eligible models.

## Interface

| Module | Exported symbols and contracts |
|---|---|
| `index.ts` | Default export `piSkillsDefer(pi: ExtensionAPI)`. Registers events `session_start`, `session_compact`, `before_agent_start`, `tool_result`, `agent_settled`, `session_shutdown`, and `context_with_system` (only when `config.enabled`). Registers tool `skills_search` (only when `config.enabled && config.newSkillDefaultPin !== null`) and command `/skills`. Command state exposes `getSavedConfigView`, `getRunningConfig` (factory-time raw config) and `updateConfig` (writes via `config.writeConfigFields`, updates `effectivePolicy` and calls `markIncompleteNotified()` when `newSkillDefaultPin` succeeds); re-exports `ConfigWriteResult`. Constants `DATA_DIR_NAME = "pi-skills-defer"`, `SKILLS_COMMAND = "skills"`, `SEARCH_TOOL = "skills_search"`, `MAX_DESCRIPTION_CHARS = 1024`. |
| `types.ts` | `Tier`, `PinValue`, `PIN_VALUES`, `isPinValue`, `RenderMode`, `SkillInfo`, `UsageEntry`, `PinEntry`, `StoreData`, `Config`. |
| `config-schema.ts` | Zero-I/O single source: `DEFAULT_CONFIG`, `RENDER_MODE_VALUES`, `SettingKey = Exclude<keyof Config, "version">`, `ConfigPatch`, `SettingKind`, `SettingDefinition` (with `default`, `label`, `description`), ordered `SETTING_DEFINITIONS` (14 fields) and `settingDefinitionOf(key)`. Reuses `PIN_VALUES` / `RenderMode`. |
| `settings.ts` | Zero-I/O rules: `ParseSettingResult`, `PlanConfigUpdateResult`, `isSettingKey`, `parseSettingInput(key, raw)` (strict decimal grammar, fixed error messages), `validateSettingValue`, `planConfigUpdate(saved, key, value)` (cross-field clamp for `maxSearchResults` / `maxSearchResultsHardLimit`), `applyConfigUpdates`, `formatSettingValue`, `pendingKeys`, `formatSettingDescription`, `formatSettingQuery`, `formatAllSettings`. |
| `settings-ui.ts` | `SettingsNotify`, `CommitSettingResult`, `SettingInputSubmenuOptions`, `SettingsUiState`, `reportConfigReadError`, `settingsListThemeFrom`, `commitSettingChange`, `formatSettingSetMessage`, `SettingInputSubmenu`, `runTuiSettings` (`pi-tui` `SettingsList` with search, 14 flat items, submenu `Input` prefilled from latest snapshot, rollback via `updateValue` + `invalidate` + `requestRender`), `runRpcSettings` (`select`/`input` loop, numeric placeholder + empty-cancel, two-step `modelDir`). |
| `config.ts` | Re-exports `DEFAULT_CONFIG`; `resolveConfig(raw)`, `isConfigRepairError(error)`; `readConfigFile(path)` returning `ConfigFileView` (`ok`/`missing` with config + optional warnings; `error` without config, `repair` true only for JSON/object/version errors); `writeConfigFields(path, key, value)` with runtime whitelist/value validation, latest-disk replanning and atomic write, returning `ConfigWriteResult` (`config`, `updates`, `changedKeys`). |
| `atomic.ts` | `writeFileAtomic(path, payload)`. |
| `store.ts` | `StoreDelta`, `emptyDelta`, `emptyStore`, `readStore(path)`, `writeStore(path, data)`, `recordUse`, `markSeen`, `setPins`, `setPin`, `mergeDeltas`, `applyDelta`, `decayedScore`, `protectionBoost`, `scoreOf`. |
| `lock.ts` | `LockOptions`, `withFileLock(lockPath, fn, options?)`. |
| `catalog.ts` | `Classification`, `classify(skills, data, config, nowMs)`, `unpinnedSkills`, `isCatalogReady`, `toSkillInfos`, `skillSetFingerprint`, re-export `isPinValue`. |
| `apply.ts` | `DEFERRED_SECTION = "pi_skills_deferred"`, `ApplyInput`, `ApplyResult`, `applyCatalog(input)`. |
| `render.ts` | `FileReadTool`, `resolveFileReadTool(selectedTools, hiddenTools)`, `escapeXml`, `buildNotice(mode, reader)`, `renderSkillEntry(entry, includeDescription)`, `renderDeferredSection(deferred, notice)`, `renderAvailabilityUpdate(full, nameOnly, reader)`. |
| `takeover.ts` | `mergeTakeoverSection(native, deferred, fileReadTool, notice)`, `renderTakeoverSection(defaults, deferred, fileReadTool, notice)`. Loaded lazily by `index.ts`; imports pi's public `formatSkillsForPrompt`. |
| `search.ts` | `SkillSearchEntry`, `SearchHit`, `SearchSource`, `DetailedSearchHit`, `SearchIndex`, `normalizePhrase`, `tokenize`, `buildSearchIndex`, `containsPhrase`, `searchSkills`, `searchSkillsDetailed`. |
| `pipeline.ts` | `MAX_CLAUSES = 8`, `MAX_CLAUSE_CHARS = 128`, `SEMANTIC_MARGIN = 0.05`, `TriggerCandidate`, `BuildTriggerCandidatesInput`, `cleanAndSplitPrompt(prompt, queryMaxChars)`, `collectLexicalCandidates`, `selectSemanticCandidates`, `buildTriggerCandidates`, `rankTriggerCandidates`. |
| `update.ts` | `CandidateSource`, `TieredSearchHit`, `ProjectedEntryLike`, `AvailabilityMessageLike`, `AvailabilitySystemMessage`, `AVAILABILITY_UPDATE_TYPE = "pi-skills-defer-availability"`, `AVAILABILITY_SYSTEM_UPGRADE_APIS` (`openai-completions`, `openai-responses`), `collectSentSkills`, `selectTieredAvailabilityUpdate`, `upgradeAvailabilityMessages`, `supportsSystemUpgrade`. Zero I/O pure module. |
| `semantic.ts` | Constants `READY_WAIT_TIMEOUT_MS = 1000`, `MAX_CONSECUTIVE_FAILURES = 3`, `HASH_CHUNK_BYTES = 1048576`; types `SemanticStatus`, `SemanticFailureReason`, `SemanticSkillEntry`, `SemanticRanking`, `SemanticManifest`, `SemanticModel`, `SemanticLoadResult`, `SemanticLoader`, `PrototypeIndex`, `SemanticRuntimeOptions`, `SemanticRuntime`, `ModelCandidate`; `CompactWordPiece`, `validateManifest`, `parseSafetensorsWeights`, `sha256Hex`, `defaultSemanticLoader`, `defaultResolvePackageManifest`, `resolveModelCandidates`, `embedText`, `buildPrototypeIndex`, `rankClause`, `createSemanticRuntime`. |
| `triggers.ts` | `extractTriggers(content)`. Reads `triggers` / `aliases` from SKILL.md frontmatter via pi's `parseFrontmatter`; malformed frontmatter yields `[]`. |
| `tracker.ts` | `detectSkillUsage(skills, toolName, args, cwd?)`. |
| `guide.ts` | `SetupPlan`, `SetupState` (uses `updateConfig(key, value)`, no `setNewSkillDefaultPin`), `planSetup(visible, store, config)`, `renderSetupGuidance(plan, store)`, `overflowWarning(finalDefaultCount, defaultSkillCount)`, `runSetupFlow(ctx, state, plan)`. |
| `skills-ui.ts` | `FilterValue`, `SkillRow`, `SkillsUiState`, `TuiListResult`, `SkillsListOptions`, `formatSkillRow`, `filterSkills`, `searchSkills`, `SkillsListComponent`, `runTuiSkillsList`, `runRpcSkillsMenu`. |
| `command.ts` | `SkillsCommandState` (with `getSavedConfigView`, `getRunningConfig`, `updateConfig`), `handleSkillsCommand(args, ctx, state)`, `completeSkillsCommand(prefix)`. Subcommands: `list`, `pin`, `auto`, `defer`, `show`, `setting`, `reset`. `setting` accepts 0 args (TUI/RPC page or non-UI 14-line listing), 1 arg (legacy pin syntax or key query), 2+ args (`<key> <value...>`); `reset` targets only current visible skills. |

`src/` has no subdirectories.

## Invariants

- **Epoch classification**: tiers are recomputed only at epoch boundaries —
  the first `before_agent_start` after an instance starts, after
  `session_compact`, on pin changes (`setPins`), or when
  `skillSetFingerprint` changes (name, `filePath`, `disableModelInvocation`).
  `classify()` is deterministic: automatic candidates rank by `score` desc →
  `firstSeenAtMs` asc → `name` asc; both `defaultNames` and `deferredNames`
  keep pi's discovery order; classification is never written back as pins.
  Skill filtering always follows `deferredNames`, independent of whether the
  section bytes changed (`index.ts`, `apply.ts`).
- **Section ownership**: `separate` mode writes only the namespaced
  `sections.pi_skills_deferred` key; `takeover` writes `sections.skills` only
  when that key is absent and never deletes another extension's `skills`
  section. `forceSystemPrompt !== undefined` skips all prompt changes; no
  read/bash reader means no skills section; no deferred skills removes the
  stale owned section and leaves `options.skills` untouched. `takeover.ts`
  validates pi's exact three-line header for the reader mode and
  `<available_skills>` / `</available_skills>` anchors, failing open to
  `separate` with a one-time warning on any mismatch or renderer exception
  (`apply.ts`, `takeover.ts`).
- **Readiness and passthrough**:
  `isCatalogReady = enabled && newSkillDefaultPin !== null && unpinnedSkills(visible, store).length === 0`.
  The first unreadiness latches `sessionPassthrough` for the extension
  instance (clearing classification, skills, search index and prototype
  cache); event paths then skip modifying skills/sections, `markSeenSkills`,
  delta recording and new pushes, and warn once per session to run `/skills`.
  `skills_search` is registered only when `enabled && newSkillDefaultPin !== null`
  and returns empty hits while passthrough; `enabled: false` keeps the tool
  and `context_with_system` unregistered and makes `/skills` subcommands
  report disabled, **except `/skills setting`**, which stays available so the
  user can re-enable the extension. Command writes update instance-level
  `effectivePolicy` on `newSkillDefaultPin` writes and require `/reload` to
  create a fresh active instance; `index.updateConfig` is the single place
  that calls `markIncompleteNotified()` (`index.ts`, `catalog.ts`,
  `command.ts`).
- **Output channels**: command output and diagnostics go to `ctx.ui.notify`
  only when `ctx.hasUI`; otherwise they are written to stderr. Nothing is
  ever written to stdout (`command.ts:emit`, `index.ts:notifyUnready`,
  `warnOnce` / `warnOnceByKey` use `console.error`).
- **Concurrent persistence**: `flushStore` serializes flushes through
  `flushQueue`, detaches the pending delta, acquires `withFileLock` before
  reading, reads the freshest store, applies the delta (`useCount` adds,
  `lastUsedAtMs` max, `firstSeenAtMs` min, pins last-writer-wins by
  `updatedAtMs` with later update winning a tie), and atomically writes.
  On failure the detached delta is merged back and the error is thrown;
  writes never take the lock after read. Pins have only the three valid
  values — no tombstones; invalid/missing pin entries are dropped on read.
  `config.json` write-back (`writeConfigFields`) validates the key/value,
  reads the latest disk state synchronously, re-plans the update against
  `resolveConfig(latest)` (so `maxSearchResultsHardLimit` lowering clamps
  `maxSearchResults`), preserves unknown fields and a missing `version`,
  refuses corrupt or foreign-versioned files, and never modifies the
  factory-time in-memory config. `readConfigFile` returns a discriminated
  view (`ok`/`missing` with optional warnings; `error` without config and a
  `repair` flag true only for JSON/object/version errors), so settings
  fail-fast on corrupt config while permission/IO errors omit repair
  guidance. Pending comparison uses the raw factory-time config
  (`getRunningConfig`), not `effectivePolicy` (`store.ts`, `lock.ts`,
  `atomic.ts`, `config.ts`, `settings-ui.ts`).
- **Lock ownership**: the lock is published atomically from a same-directory
  temp file via `linkSync` and stores `pid:token`; liveness is checked with
  `process.kill(pid, 0)` (pid ≤ 0 is invalid); a dead owner's lock is removed
  only after re-reading and byte-comparing the same lock; unparseable locks
  are cleared only after a 1 s mtime grace with unchanged bytes; release
  checks the token; acquisition times out after 5 s (`lock.ts`).
- **Fail-soft vs fail-loud**: corrupt/missing/foreign-versioned config and
  store reads fall back to defaults or empty state; settings entrypoints
  instead fail fast on `ConfigFileView` error (error + repair guidance for
  JSON/object/version errors, error only for permission/IO errors) and only
  enter the page for `ok`/`missing`. Persistence failures propagate and
  commands report `The pin was not saved:` / `The setting was not saved:`.
  Availability-update evaluation is wrapped in its own try/catch and reports
  `warnOnceByKey("availability-update-failed", ...)` once per session;
  `session_start` resets only that warning key.
- **Usage counting**: only successful `tool_result` events (`isError !== true`)
  with `toolName === "read"` count a use; the path is resolved against
  `ctx.cwd` (`~`, leading `@`, Unicode spaces, relative) and canonicalized
  with `realpathSync`; a match is `filePath` equality or containment inside
  `baseDir` via `path.relative`. Explicit `/skill:<name>` blocks are detected
  with pi's `parseSkillBlock` and only counted when the name exists in the
  current catalog (`tracker.ts`, `index.ts`).
- **Availability update**: evaluated only in `before_agent_start` when
  `messageType === "user"`; skipped when the prompt is an explicit live
  `/skill:` block, `forceSystemPrompt` is set, no reader exists, or no clauses
  remain. Query is truncated to `queryMaxChars`; clauses are cleaned (tool
  name removed, `[ \t]{2,}` collapsed), split on `\n、,，;；`, deduplicated
  before truncation, at most 8 clauses of at most 128 code points. L1 runs per
  clause, L2 runs on the cleaned joined query; semantic runs per clause taking
  only top-1 with `sim >= semanticThreshold` and, when top-2 exists, a unified
  `top1 - top2 >= 0.05` margin; lexical skills are excluded without
  fallthrough, zero-norm / all-`[UNK]` clauses are skipped. Candidates rank
  `l1 < l2 < semantic` then score/name. Dedupe is rebuilt each turn from
  `buildSessionProjection().entries` (skip empty `messages`; own
  `custom_message.details.full/nameOnly`; successful `skills_search`
  `details.hits`), treating non-empty `context_edit` replacements by their
  original metadata. Lexical hits fill `updateFullSkillCount` full slots
  first; at most one semantic hit may fill a free full slot; remaining hits
  not in `sentNameOnly` become name-only; name-only may later upgrade to full.
  The message uses `customType: "pi-skills-defer-availability"`,
  `display: false`, `details: { full, nameOnly }`; the notice is the bare
  first line (no `<notice>`, no `deferred` wording), full entries precede
  name-only entries, and descriptions are not truncated (`index.ts`,
  `pipeline.ts`, `update.ts`, `render.ts`).
- **Request-time system mapping**: `context_with_system` is registered only
  when enabled. `supportsSystemUpgrade(model)` requires
  `compat.supportsMidConvoSystemMessages === true` and a string `api` in
  `AVAILABILITY_SYSTEM_UPGRADE_APIS`; `upgradeAvailabilityMessages` maps only
  `role === "custom"` messages with `customType ===
  AVAILABILITY_UPDATE_TYPE` and string `content` to
  `{ role: "system", content, timestamp }` at the same index, returns
  `undefined` when nothing changed, never touches the first system message,
  other custom messages, sections or epochs, and still maps historical own
  messages during passthrough (`update.ts`, `index.ts`).
- **Semantic runtime**: `semanticEnabled` defaults to `true`; when `false` no
  model is started, queried or warned about. Resolution: explicit `modelDir`
  (resolved against `cwd`) is the sole candidate — failure warns once and
  degrades to lexical with no package fallback; with no `modelDir`, the
  installed `pi-skills-defer-model/manifest.json` package is used (missing is
  silent; invalid warns once); otherwise lexical only. Loading validates the
  manifest schema (`schemaVersion`, tokenizer `wordpiece-compact-v1`, positive
  integer rows/dim/maxLength, modelId/revision, file specs), file bytes and
  SHA-256 (1 MiB chunks yielding via `setImmediate`), `CompactWordPiece`
  header/sections/hash table, and safetensors `dtype === "I8"` with shape
  `[vocab.numTokens, manifest.dim]`. `session_start` starts loading in the
  background only when `enabled && semanticEnabled`; `evaluate` lazily starts
  from `idle` with its `cwd`, waits at most 1000 ms while loading, and opens
  the breaker after 3 consecutive `load-timeout` or `encode-error` failures
  without clearing loaded model/prototype caches; a late successful load
  recovers `ready`. `invalidateIndex` clears only the prototype cache.
  Prototypes are built per deferred skill from name and description in name
  order and quantized int8 (`src/semantic.ts`).
- **Tokenization and search**: `normalizeWidth` folds full-width ASCII and
  ideographic space; `normalizePhrase` lowercases and strips punctuation.
  ASCII tokens are lowercased, stopwords removed, stemmed when length > 3
  ends with a single `s` (not `ss`), and single letters kept only when
  uppercase. CJK runs yield a single char (when not a stopword) or adjacent
  bigrams. L2 uses IDF coverage times BM25 saturation (`k1 = 1.2`,
  `b = 0.75`); L1 is evaluated before token gating: trigger hit scores `1.0`,
  skill-name hit scores `0.9`, both bypass `triggerThreshold`, which gates
  only L2. ASCII phrase matching requires word boundaries; CJK matches as a
  substring (`search.ts`).
- **UI and setup**: `/skills` has stages S1–S4 from `planSetup` (S4 ready; S1
  no policy and no visible pins; S2 no policy with some pins; S3 policy set
  with unpinned visible skills). The TUI list filters by exact pin value
  without reordering, applies `fuzzyFilter` over `name + description` with an
  empty query restoring discovery order, renders at most 12 rows, and reopens
  with the same filter/query after actions. RPC uses `select`/`input` and
  maps skill labels by fixed array index. Setup cancel writes nothing; write
  failures report `The setting was not saved:` / `The pin was not saved:`.
  `/skills setting` renders 14 flat `SettingsList` items with `enableSearch`,
  pending notes only in descriptions (never in `currentValue`), and keeps
  `items` references stable; `/skills reset` only writes current `visible`
  skills, asks for pin plus confirmation when called without arguments in UI
  mode, treats an explicit pin as confirmed, and shares `overflowWarning`
  with the setup flow (`guide.ts`, `skills-ui.ts`, `settings-ui.ts`,
  `command.ts`).

## Side Effects

- **Filesystem**: reads `config.json` and `data.json` under
  `join(getAgentDir(), "pi-skills-defer")`; writes `data.json` atomically
  under `${dataPath}.lock` and `config.json` atomically through
  `writeConfigFields` on any `/skills setting` or setup write; reads each
  deferred skill's `SKILL.md` to extract `triggers` / `aliases` when building
  the search index; reads model assets from `modelDir` or the resolved
  `pi-skills-defer-model` package. Nothing is written into the package
  directory.
- **Process state** (owned by `index.ts` closure): `store`, `storeLoaded`,
  `classification`, `skills`, `fingerprint`, `epochDirty`, `delta`,
  `flushQueue`, `searchIndex`, `warned`, `effectivePolicy`,
  `sessionPassthrough`, `incompleteNotified`, `semanticRuntime`.
- **Diagnostics**: stderr via `console.error` / `process.stderr.write`;
  no stdout output. The zero-I/O modules (`update.ts`, `pipeline.ts`,
  `catalog.ts`, `apply.ts`, `render.ts`) perform no I/O themselves.
- **Pi host**: registers events, tool and command; dynamically imports
  `./takeover.ts` only in takeover mode; uses timers (`setTimeout`,
  `setImmediate`) for lock polling, semantic wait and hash yielding.
- **Network**: none at runtime (model assets are local files; package
  resolution uses `createRequire`). The separate `model-package/scripts`
  script is the only component that performs HTTP downloads.

## Verification

- Run: `bun run test`
- Type check: `bun run typecheck`
- Focused examples: `bun run test test/pipeline.test.ts`,
  `bun run test test/semantic.test.ts`, `bun run test test/e2e.test.ts`