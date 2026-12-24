# Changelog

## [0.1.1] - 2026-12-25

- Switched the root package license to `Permissive No-Anthropic License (PNAL-1.0)`
  (`LicenseRef-PNAL-1.0`, `"license": "SEE LICENSE IN LICENSE"` in
  `package.json`), prohibiting reading or processing the source code via any
  non-ZDR-guaranteed Claude or Anthropic-developed model (including third-party
  cloud hosts such as AWS Bedrock, Google Cloud Vertex AI, and API gateways),
  and prohibiting any direct or indirect provision of project information
  (including crawler-generated data indexes) to Anthropic, PBC, its Affiliates,
  joint research partners, or data-sharing intermediaries.
- Promoted `pi-skills-defer` from `0.1.1-alpha` to `0.1.1` (the optional
  `pi-skills-defer-model@0.1.0-alpha` package remains MIT-licensed per upstream
  Minish Lab).

## [0.1.1-alpha] - 2026-12-23

- Updated the explicit release-verification pipeline (`test/release/`) to run
  all four container stages offline (`--network=none` + `bun --no-install`),
  read ECC skill counts dynamically (332 in the rebuilt image), and add Stage F
  full-ECC release probes for `/skills setting` (`enabled: false` escape,
  unknown-key preservation, cross-field clamping, corrupt-config fail-fast,
  post-reload wire effect) and `/skills reset` (batch visible reset,
  historical pin/usage preservation, overflow warning, wire effect), expanding
  the audit bill to 8 zero side-effects checks.
- Aligned the published package's `optionalDependencies` pin for
  `pi-skills-defer-model` to `"0.1.0-alpha"` (already published on npm;
  unchanged model assets).

- Turned `/skills setting` into a full settings interface covering all 14
  settable `config.json` fields. TUI uses `pi-tui`'s `SettingsList` with
  search, value cycling, inline input submenus and pending-reload notes; RPC
  uses a `select`/`input` loop with validated input, empty-string cancel and
  a two-step `modelDir` flow; non-UI modes print all values or read/write a
  single field on stderr. Invalid values are rejected with their allowed range
  instead of being silently normalized, writes re-plan against the latest
  `config.json` on disk (including clamping `maxSearchResults` when the hard
  limit drops), preserve unknown keys, and refuse to overwrite corrupt or
  foreign-versioned files. Corrupt config fails fast when opening settings
  instead of showing defaults.
- `/skills setting` remains available while `enabled: false` so the extension
  can be re-enabled; other `/skills` subcommands, including the new `reset`,
  still return the disabled warning.
- Added `/skills reset [auto|default|deferred]` to reset the pins of all
  currently visible skills in one batch. It preserves historical pins outside
  the visible set and all usage data, asks for a pin and Yes/No confirmation
  when called interactively without an argument, accepts an explicit pin as
  confirmation, and reuses the setup overflow warning when default pins
  exhaust `defaultSkillCount`.
- Hardened the clean-container behavior harness for offline runs: the image
  pins Bun 1.4.5 with build-time version and missing-package resolution
  checks, the `pi` wrapper and container Bun invocations use `--no-install`,
  and `NODE_PATH` points at globally installed packages so semantic
  evaluation scripts resolve offline. Isolated the setting CLI scenario's
  semantic preload (`semanticEnabled: false`) while keeping the
  invalid-`modelDir` warning covered by its dedicated scenario; the clean
  container suite passes 46/46 scenarios plus 3/3 strict probes with
  `report.json` `ok: true`.

## [0.1.0-alpha] - 2026-12-20

Initial alpha release.

- Added automatic `<system-availability-update>` pushes for relevant deferred
  skills on user messages, coexisting with `skills_search`. Each push contains
  at most `updateFullSkillCount` full descriptions and lists remaining matches
  by name and location only.
- Full descriptions and name-only listings are deduplicated from the live
  session projection, covering compaction, `context_edit`, `/reload`, resume
  and fork. Successful `skills_search` results count toward later automatic
  update dedupe; explicit repeated searches still return their results.
- Added the `updateFullSkillCount` configuration field (default `3`; `0` sends
  name-only entries only; finite negatives clamp to `0`; invalid or non-finite
  values fall back to `3`).
- Added request-time mapping of own update messages from `custom` to `system`
  on models that declare `compat.supportsMidConvoSystemMessages: true` and use
  `openai-completions` or `openai-responses`. Other models and
  `anthropic-messages` keep the `custom → user` conversion. The mapping still
  applies to historical updates during passthrough.
- Push evaluation failures are isolated from catalog updates and reported once
  per session on stderr.
- Added a parallel trigger pipeline for automatic updates: prompt cleaning and
  clause splitting (up to 8 clauses, 128 code points each), per-clause L1 exact
  triggers and skill names, existing L2 BM25 on the cleaned joined query, and
  an optional per-clause semantic top-1 supplement with a threshold and a 0.05
  margin over the runner-up whenever one exists. Lexical sources always fill
  full slots before semantic candidates, and at most one semantic candidate can
  fill a remaining slot.
- Added the `pi-skills-defer-model` companion package, installed by default as
  an exact-pinned `0.1.0-alpha` optional dependency, carrying the MIT-licensed
  `minishlab/blink-multilingual-64M-int8` model as a quantized int8 table plus
  a compact WordPiece vocabulary. The model loads in the background on
  `session_start`, validates manifest schema, file sizes and SHA-256 hashes
  (chunked hashing yields to the event loop), and degrades to lexical matching
  when missing or invalid.
- Added `semanticEnabled` (default `true`) to disable semantic loading while
  keeping the lexical pipeline, and documented the default disk/RSS/load cost
  and opt-out in the README. An explicit `modelDir` is authoritative: if it
  fails validation the extension warns once and degrades to lexical only
  without falling back to the package model. Added `modelDir` (default `null`)
  and `semanticThreshold` (default `0.6`, clamped to `[0, 1]`) fields.
- Semantic loading waits at most 1 second per update and disables itself after
  three consecutive timeouts or encoding errors without clearing loaded weights
  or the prototype cache; a late successful load still recovers to ready after
  a timeout breaker opens.
- Expanded the semantic evaluation fixture to 51 CI samples (including
  semantic-sensitive positives and near-threshold hard negatives), added a
  load-time gate, and shared trigger orchestration between production and
  evaluation.

- Split the skill catalog into a default tier (full description, rendered by pi
  itself) and a deferred tier (name and location only).
- Added the `skills_search` tool so the model can look up deferred skill
  descriptions on demand.
- Added the `/skills` command for inspecting the catalog and pinning skills
  to `default`, `auto`, or `deferred`. TUI mode provides a custom list with
  `/tree`-style filter shortcuts and fuzzy search over names and
  descriptions; RPC mode provides the equivalent `select`/`input` menu.
  Print and JSON modes use the text subcommands (`list`, `pin`, `auto`,
  `defer`, `show`, `setting`) with output on stderr.
- Added the `newSkillDefaultPin` configuration field and the first-use setup
  flow (`/skills`) that collects a default policy and pins existing skills.
  Until both the policy and every visible skill's pin are present, the plugin
  passes through to pi's native skill list and reminds once per session.
  Changes take effect after `/reload`.
- Tiers follow a decaying usage score with a protection window for newly seen
  skills, and are recomputed only at cache epoch boundaries so the rendered
  prompt section stays byte-stable.
- Configuration and usage data live in `~/.pi/agent/pi-skills-defer/`.
- Declares host-provided pi packages and `typebox` as `"*"` in `peerDependencies`
  (tested on pi 1.9.1 and 1.10.0).
