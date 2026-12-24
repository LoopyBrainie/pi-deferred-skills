# pi-skills-defer

Keep most of your pi skills out of the system prompt until they matter.

Pi renders every skill's full description into the system prompt on every
request. With sixty skills installed that is thousands of tokens of routing
text you mostly never use. `pi-skills-defer` splits the catalog in two:

- **default** skills keep their full name, description and location, rendered
  by pi itself, byte for byte as if pi were rendering that same subset on its
  own;
- **deferred** skills are listed by name and location only. Relevant deferred
  skills are also announced automatically through a
  `<system-availability-update>` message when a user message matches them, and
  the model can look them up on demand with the `skills_search` tool.

The prompt stays cache-friendly: as long as the split does not change, the
rendered section is byte-identical between runs, so pi's section diff produces
no patch and the provider's prefix cache stays warm.

[![Watch the pi-skills-defer overview video](https://raw.githubusercontent.com/LoopyBrainie/pi-deferred-skills/main/promo-video/renders/pi-skills-defer-promo-poster.jpg)](https://raw.githubusercontent.com/LoopyBrainie/pi-deferred-skills/main/promo-video/renders/pi-skills-defer-promo.mp4)

> [Watch the 66s overview video (English · 4K 60fps 10-bit RGB AV1 MP4)](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/promo-video/renders/pi-skills-defer-promo.mp4) · [中文版 (Chinese)](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/promo-video/renders/pi-skills-defer-promo_zh.mp4) — built with HyperFrames in [`promo-video/`](https://github.com/LoopyBrainie/pi-deferred-skills/tree/main/promo-video).

## Install

From npm:

```bash
pi install npm:pi-skills-defer
```

Or from git (pinned tag):

```bash
pi install git:github.com/LoopyBrainie/pi-deferred-skills@v0.1.1
```

Then restart pi, or run `/reload`.

Declares host-provided pi packages and `typebox` as `"*"` in `peerDependencies` (tested on pi `1.9.1` and `1.10.0`).

The automatic update pipeline works with lexical matching alone. A normal
install also fetches the companion `pi-skills-defer-model` package through
`optionalDependencies` (pinned to exact version `0.1.0-alpha`) when the registry
installs optional dependencies. The package ships
`minishlab/blink-multilingual-64M-int8` converted to a quantized int8 embedding
table and a compact WordPiece vocabulary (about 70 MB on disk, MIT). The
semantic channel is enabled by default (`semanticEnabled: true`): it loads the
model in the background on `session_start` when both `enabled` and
`semanticEnabled` are true, adds roughly 67 MB of resident memory in the
container measurement (66.7 MB recorded), and can take from tens of
milliseconds to about a second to load depending on disk/page cache. To avoid that cost, set
`semanticEnabled: false` in `config.json` (lexical matching stays active), or
omit optional dependencies during install. You can also install the companion
package explicitly:

```bash
pi install npm:pi-skills-defer-model
```

Without the package (and without `modelDir`) the extension silently uses
lexical matching only. For an offline or custom location, prepare a directory
with `manifest.json`, `vocab.bin` and `model.safetensors` using
`model-package/scripts/prepare-assets.mjs` (see
[`model-package/README.md`](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/model-package/README.md)) and set `modelDir`. An
explicit `modelDir` is authoritative: if it fails validation, the extension
warns once and falls back to lexical matching instead of trying the package.

## First run

On first use the plugin needs two things before it can split the catalog: a
default pin for newly discovered skills (`newSkillDefaultPin` in
`config.json`), and a pin on every visible skill. Until both are present the
plugin leaves pi's native skill list untouched and mentions once per session
that the catalog is not ready. A newly discovered skill without a pin pauses
the catalog again until `/skills` applies a pin and `/reload` runs.

`skills_search` is registered only when the extension is enabled and
`newSkillDefaultPin` is set. If the policy is already set when a visible skill
is still unpinned, the tool is registered but returns empty hits while the
instance is in passthrough; a missing default policy means the tool is not
registered at all. Both cases resolve after setup and `/reload`.

Run `/skills` in TUI or RPC mode to walk through the setup dialogs. It asks for
the default policy and, when needed, applies a pin to the existing skills. The
settings are saved to disk; run `/reload` to activate a fresh extension
instance. Non-interactive modes print guidance instead of opening dialogs and
accept `/skills setting <auto|default|deferred>` plus `/skills pin|auto|defer
<name>` for explicit edits. `/skills setting` with no arguments opens the full
settings page for all 14 config fields (TUI/RPC) or lists them (non-UI).

## How it works

```
<skills>                              <- pi renders this, unchanged
The following skills provide specialized instructions for specific tasks.
...
<available_skills>
  <skill>
    <name>pdf-tools</name>
    <description>Extract text and tables from PDF files. ...</description>
    <location>/home/you/.pi/skills/pdf-tools/SKILL.md</location>
  </skill>
</available_skills>
</skills>
<pi_skills_deferred>                  <- added by this extension
<available_skills>
The following skills are listed by name only: their descriptions are withheld until the task looks relevant. Use the skills_search tool to see what a skill does, then use the read tool to load a skill's file when the task matches its description.
  <skill>
    <name>csv-tools</name>
    <location>/home/you/.pi/skills/csv-tools/SKILL.md</location>
  </skill>
</available_skills>
</pi_skills_deferred>
```

When the model sees a name it does not recognise, it calls `skills_search`:

```
skills_search { "query": "convert a spreadsheet to csv" }
```

and gets back the matching skills with their descriptions and file paths. It
then loads one with the ordinary `read` tool, exactly like any other pi skill.

### Automatic availability updates

On every user message the extension evaluates the deferred catalog in a
parallel pipeline:

1. The prompt is cleaned (the `skills_search` mention is removed and repeated
   spaces/tabs collapsed) and split on newlines, `、`, `,`, `，`, `;` and `；`
   into at most 8 clauses of at most 128 code points each.
2. Lexical matching runs the same L1 exact triggers/skill names and L2 BM25
   scoring as `skills_search`: L1 is checked per clause, while L2 keeps its
   original anti-dilution behavior on the cleaned joined query.
3. When the optional semantic model is available (`semanticEnabled: true`),
   each clause is compared against every deferred skill's name and description
   prototypes. A clause contributes only its top-1 skill when the cosine
   similarity is at least `semanticThreshold` and, when a runner-up exists,
   the top-1 leads it by at least `0.05`. Skills already found lexically are
   excluded (a lexical top-1 does not fall through to top-2), and zero-norm or
   all-unknown inputs are skipped.
4. Candidates are ordered by source: L1 first, then L2, then semantic. Lexical
   hits fill `updateFullSkillCount` first. Only if lexical hits leave a free
   full slot can at most one semantic hit take it; remaining semantic hits are
   name-only. Existing full/name-only dedupe and name-only upgrade rules apply.

The message is stored in the conversation as a hidden `custom` message (not
shown in the TUI):

```
<system-availability-update>
The following skills match the current message; use the read tool to load a skill's file when the task matches its description.
  <skill>
    <name>gamma</name>
    <description>Run database migrations against a local database.</description>
    <location>/home/you/.pi/skills/gamma/SKILL.md</location>
  </skill>
</system-availability-update>
```

When the message also contains name-only entries, its first line is instead:

```
Some skills matching the current message are listed by name only: their descriptions are withheld. Use the skills_search tool to see what a skill does, then use the read tool to load a skill's file when the task matches its description.
```

Rules:

- Only `messageType: "user"` runs trigger an update. Custom messages do not.
  Prompts expanded from a live `/skill:<name>` block skip the update for that
  turn entirely.
- Full descriptions and name-only names are both deduplicated against the
  current session projection. A skill is sent with its full description at most
  once until compaction or a `context_edit` removes that message. Name-only
  entries are not repeated either, but a skill listed by name only can be
  upgraded to a full entry in a later turn.
- Successful `skills_search` tool results count as already sent for later
  automatic updates. Explicit repeated searches still return their results;
  the tool's contract is unchanged.
- `skills_search` remains available as the active lookup path. Updates are
  stored as `custom` messages and converted to a `user` text block at request
  time. On models where `compat.supportsMidConvoSystemMessages` is `true` and
  the API is a verified one (`openai-completions` or `openai-responses`), the
  message is mapped in place to `role: "system"` before the provider request.
  Other models keep the `custom → user` fallback. This mapping still applies
  to historical update messages while the catalog is in passthrough.
- If evaluating the update fails, the turn continues without an update and the
  extension logs one diagnostic per session on stderr.

### Semantic model and degradation

The semantic model is resolved as follows:

1. an explicit `modelDir` from `config.json` (absolute, or relative to the
   session working directory) is the only candidate; if it fails validation the
   extension warns once and uses lexical matching only (no package fallback);
2. otherwise the installed `pi-skills-defer-model` package, when present;
3. none — lexical matching only.

The manifest, tokenizer vocabulary, weight file size and SHA-256 hashes are
validated at load time. Hashing large assets is chunked and yields to the event
loop so the wait timeout remains responsive. `session_start` starts loading in
the background when both `enabled` and `semanticEnabled` are true; the first
update that needs the model waits up to 1 second. A timeout keeps the loading
state, and a late successful completion recovers to `ready` even after the
three-timeout breaker opened. After three consecutive load timeouts or
encoding errors semantic matching is disabled for that instance without
clearing loaded weights or the prototype cache. `enabled: false` disables the
whole extension; `semanticEnabled: false` disables only the semantic channel
without loading the model or emitting diagnostics.

Semantic diagnostics are written once per extension instance on stderr:

- an explicit `modelDir` that fails, or a package that is present but invalid,
  warns once with `semantic model unavailable (<reason>); falling back to lexical search`
  (appending `: <detail>` when a detail message is available) and continues
  lexically; a package-source failure never substitutes for an explicit `modelDir`;
- a missing package with no `modelDir` is silent;
- `semanticEnabled: false` emits no semantic diagnostics.

`semanticThreshold` (default `0.6`, clamped to `[0, 1]`) controls the minimum
cosine similarity for semantic candidates.

## Which skills stay in the default tier

Three inputs decide the split:

1. **Your pins.** Every skill has one of three pins:
   - `default` — always keeps its full description and occupies one of the
     `defaultSkillCount` slots;
   - `auto` — competes for the remaining automatic slots by usage score;
   - `deferred` — always listed by name only.

   Pins are stored in `data.json` and a pin always wins. The split is computed
   from the current pins every epoch; automatic results are never written back
   as pins.
2. **Usage.** Every time the model reads a skill's `SKILL.md` (or a file next
   to it), that skill's use counter goes up. The counter decays with a 30 day
   half-life, so the default tier follows what you actually use.
3. **A protection window.** A skill that was never used keeps its place for
   seven days after it was first seen, so newly installed skills are not buried
   before you have had a chance to try them.

The `auto` tier has `max(0, defaultSkillCount - pinnedDefaultCount)` slots
(`defaultSkillCount` is 8 by default). Explicit default pins are never dropped:
if they meet or exceed the budget, automatic slots drop to zero. With
`defaultSkillCount: 0`, every `auto` skill is deferred while explicit default
pins stay default. Everything else is deferred.

`newSkillDefaultPin` (`auto` / `default` / `deferred`) records the default
policy for newly discovered skills; the setup flow uses it to pin unpinned
skills (S1 also asks for a separate pin for all existing skills). Existing pins
are never rewritten.

The split is recomputed at cache epoch boundaries — the start of a session,
after a compaction, when you change a pin, and when the skill set changes
structurally — not on every request. That is what keeps the rendered section
stable.

## Commands

```
/skills                                  interactive manager (or guided setup when not ready)
/skills list                             print the catalog with tiers, scores and pins
/skills pin <name>                       pin this skill to default
/skills auto <name>                      let this skill compete for automatic default slots
/skills defer <name>                     pin this skill to deferred
/skills show <name>                      print a skill's description and path
/skills setting                          open the settings page (TUI/RPC) or list all values (non-UI)
/skills setting <key>                    print one config field's saved and active value, range and default
/skills setting <key> <value...>         set any of the 14 config fields
/skills setting <auto|default|deferred>  legacy shortcut for setting newSkillDefaultPin
/skills reset [auto|default|deferred]    reset pins for all currently visible skills
```

`/skills setting` reads and writes the same `config.json` as manual edits and
covers all 14 settable fields (`enabled`, `renderMode`, `defaultSkillCount`,
`protectionDays`, `halfLifeDays`, `newSkillDefaultPin`, `updateFullSkillCount`,
`triggerThreshold`, `maxSearchResults`, `maxSearchResultsHardLimit`,
`queryMaxChars`, `semanticEnabled`, `semanticThreshold`, `modelDir`). Values
are validated before writing: invalid input is rejected with the allowed
range instead of being silently normalized. If `maxSearchResultsHardLimit` is
lowered below `maxSearchResults`, both are written together with the clamped
value. `newSkillDefaultPin` accepts only `auto`, `default`, or `deferred`
(`null` is the pre-setup sentinel). Writes never overwrite a corrupt or
foreign-versioned `config.json`, and they keep unknown keys. `enabled: false`
blocks other `/skills` subcommands, but `/skills setting` remains available so
you can turn the extension back on.

Interaction differs by mode:

- **TUI** — `/skills setting` opens a `SettingsList` with search over config
  key names. Booleans and enums cycle with Enter; numeric and `modelDir` items
  open an inline input submenu prefilled with the saved value. If the saved
  value differs from the value the running instance loaded, the description
  shows `Saved <saved>, active <active>, reload pending.` After every write
  the list refreshes and the command reminds you to run `/reload`.
- **RPC** — `/skills setting` uses a `select`/`input` loop over the 14 fields.
  Numeric input titles show the current value, range and default, and the
  input placeholder carries the current saved value; submitting an empty
  string or cancelling keeps the field unchanged. `modelDir` first asks
  `Set path...` or `Use default (null)`, then requests a path only when needed.
  Cancelling an inner dialog returns to the field list; cancelling the outer
  list exits.
- **Non-UI (print/JSON)** — `/skills setting` prints all 14 saved values (with
  active/pending annotations where they differ) to stderr; `setting <key>`
  prints that field's saved/active value, range and default;
  `setting <key> <value...>` writes the field. stdout stays clean (empty in
  print mode, valid JSONL in JSON mode).

`/skills reset` rewrites pins only for the skills visible in the current
project and global directories. Without arguments in TUI/RPC it asks for a pin
and a Yes/No confirmation; an explicit `<pin>` is treated as confirmation.
Non-UI mode requires the explicit pin. It never deletes historical pins for
skills outside the current visible set and never touches usage data. If the
reset leaves at least `defaultSkillCount` default skills (and at least one),
the same overflow warning as setup is shown.

In TUI mode the interactive manager opens a custom list with filter shortcuts
(reusing the `/tree` filter keybindings) and fuzzy search over skill names and
descriptions. Pin, auto, defer, and show-description actions return you to the
same filtered view. RPC mode provides the equivalent menu through
`ctx.ui.select` / `ctx.ui.input`. Print and JSON modes use the text
subcommands, with output written to stderr.

## Configuration

`~/.pi/agent/pi-skills-defer/config.json`. Every field is optional; the values
below are the defaults.

```json
{
  "version": 1,
  "enabled": true,
  "renderMode": "separate",
  "defaultSkillCount": 8,
  "protectionDays": 7,
  "halfLifeDays": 30,
  "triggerThreshold": 0.6,
  "maxSearchResults": 3,
  "maxSearchResultsHardLimit": 8,
  "queryMaxChars": 2000,
  "newSkillDefaultPin": null,
  "updateFullSkillCount": 3,
  "semanticEnabled": true,
  "modelDir": null,
  "semanticThreshold": 0.6
}
```

| Field | Meaning |
|---|---|
| `enabled` | Master switch. When false the extension is silent in event paths and `/skills` subcommands return the disabled warning, except `/skills setting` which stays available. |
| `renderMode` | `separate` (default) or `takeover`. See below. |
| `defaultSkillCount` | How many skills keep their description. Explicit default pins always stay and occupy slots; `0` defers every `auto` skill. Finite negative values are clamped to `0`; fractional values are truncated; non-numeric or non-finite values fall back to `8`. |
| `protectionDays` | How long a never-used skill is protected. |
| `halfLifeDays` | Half-life of the usage decay. |
| `triggerThreshold` | Minimum relevance for a `skills_search` hit. Lower finds more. Values are clamped to `[0, 1]`; non-numeric or non-finite values fall back to `0.6`. |
| `maxSearchResults` | Default number of search hits; clamped to `maxSearchResultsHardLimit`. Values are truncated to integers; values that truncate to `0` or below, or are non-numeric or non-finite, fall back to `3`. |
| `maxSearchResultsHardLimit` | Upper bound on search hits; defaults to `8`. Values are truncated to integers; values that truncate to `0` or below, or are non-numeric or non-finite, fall back to `8`. |
| `queryMaxChars` | Characters taken from a search query. |
| `newSkillDefaultPin` | Default pin for newly discovered skills: `auto`, `default`, `deferred`, or `null` when not configured yet. |
| `updateFullSkillCount` | Maximum full descriptions in one automatic update; default `3`. `0` sends no full descriptions and lists all matching unsent skills by name only. Finite negative values are clamped to `0`; non-numeric or non-finite values fall back to `3`. |
| `semanticEnabled` | Enable the optional semantic supplement (default `true`). When `false`, the model is never loaded or queried and no semantic diagnostics are emitted; the lexical pipeline remains active. |
| `modelDir` | Directory containing `manifest.json`, `vocab.bin` and `model.safetensors` for the optional semantic model. Relative paths resolve against the session working directory. When set, it is authoritative: validation failure warns once and degrades to lexical only (no package fallback). `null` (default) uses the installed `pi-skills-defer-model` package when present. |
| `semanticThreshold` | Minimum semantic cosine similarity for a clause's top-1 candidate; default `0.6`, clamped to `[0, 1]`. A top-1 must also lead top-2 by `0.05` when top-2 exists. |

Parsing, clamping, and fallback rules for these fields follow the contract in
[`pi-skills-defer-设计.md`](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/pi-skills-defer-设计.md) §4.7; the `skills_search`
`limit` bounds belong to the tool contract in §4.3.

Writes from `/skills setting` and the setup flow validate the key and value,
re-plan against the latest `config.json` on disk, preserve other fields and
unknown keys, keep a missing `version`, and never overwrite a corrupt or
foreign-versioned file. The settings page shows the effective parsed values;
unknown keys are kept on write and invalid hand-edited values still fall back
through the normal parser, with a non-blocking warning when the settings page
is opened. The extension instance reads the config once at startup, so changes
take effect on `/reload` (the one exception is that `newSkillDefaultPin`
updates the current instance's readiness decision immediately; other effects
still wait for `/reload`).

Usage data and pins live in `~/.pi/agent/pi-skills-defer/data.json`. The plugin
reads `config.json` from that directory and writes `data.json` atomically.
Both files sit in your agent directory rather than inside the installed
package, so updating the package never touches them.

Two pi sessions can run at the same time. Each session keeps the changes it
has not written yet, and merges them into the freshest copy of the file
before writing, so usage counts add up instead of overwriting each other. The
whole read-modify-write happens under an exclusive lock file, so two sessions
cannot interleave.

### Render modes

- `separate` (default) — pi renders the default tier natively; the deferred
  tier goes into its own `pi_skills_deferred` section. The default tier is
  guaranteed to be byte-identical to pi rendering that same subset on its own.
- `takeover` — both tiers are merged into a single `<available_skills>` block,
  with the deferred entries carrying no description. This matches the
  "everything in one list" layout of other coding agents, but it depends on
  pi's own renderer output staying the same shape: the extension validates
  pi's exact header and anchor tags. If pi changes them, it falls back to
  `separate` automatically and warns once.

## Skill triggers

A skill can advertise the phrases that should surface it:

```markdown
---
name: pdf-tools
description: Extract text and tables from PDF files.
triggers:
  - pdf
  - extract tables
aliases:
  - acrobat
---
```

A query that contains one of these phrases always matches that skill, whatever
the relevance score and even when it is too short to produce search tokens
(such as a one-character trigger or skill name). The relevance threshold then
only gates fallback matches; ASCII phrases match on whole-word boundaries, so a
trigger `go` does not fire on the word `goal`, while CJK phrases match as
substrings. `triggers` and `aliases` are read from the skill file directly; pi
itself ignores them.

## Architecture & Development

### Subdirectories & System Boundaries

- [src](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/src/README.md) — extension runtime: `index.ts` stateful orchestrator
  plus pure modules for classification, rendering, search, trigger pipeline,
  availability updates, semantic matching, persistence, UI and commands.
- [model-package](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/model-package/README.md) — optional
  `pi-skills-defer-model` package (manifest, license and README; assets are
  built, not committed):
  - [scripts](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/model-package/scripts/README.md) — `prepare-assets.mjs` asset
    builder (`--out`, `--assets-only`, `--manifest`, `--cache`).
- [test](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/test/README.md) — test strategy, per-file responsibilities and
  manual acceptance checklist; [behavior](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/test/behavior/README.md) documents
  the clean-container behavior suite, semantic evaluation and Anthropic payload
  experiment; [release](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/test/release/README.md) documents the explicit
  release-verification and intervention-audit pipeline.
- [pi-skills-defer-设计.md](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/pi-skills-defer-设计.md) — authoritative design
  document (host behavior facts, event wiring, contracts, review history).

### Global Invariants

- Skill tiers change only at cache epochs (`session_start`,
  `session_compact`, pin changes, structural skill-set fingerprint changes).
  `classify()` is deterministic and both tiers render in pi's discovery order,
  keeping the default-tier section byte-identical to pi rendering the same
  subset.
- `separate` mode writes only the owned `pi_skills_deferred` section;
  `takeover` validates pi's exact renderer header/anchors, writes only a free
  `sections.skills` slot, never deletes another extension's section, and fails
  open to `separate` with a one-time warning.
- One extension instance is either ready or permanently in passthrough until
  `/reload` creates a fresh instance; writes from `/skills` update the
  instance-level `effectivePolicy` for `newSkillDefaultPin` but do not activate
  the rest of the config in place.
- Persistence is additive across concurrent sessions under an exclusive
  `pid:token` lock (published by `linkSync`, ownership checked on cleanup,
  5 s timeout); usage counts add, timestamps merge monotonically, pins are
  last-writer-wins by `updatedAtMs`, and config write-back validates the
  field, re-plans against the latest disk state, preserves unknown fields and
  refuses corrupt or foreign-versioned files. Settings entrypoints fail fast on
  corrupt config instead of showing defaults.
- Automatic `<system-availability-update>` pushes run only for user messages,
  rebuild both full and name-only dedupe sets from
  `buildSessionProjection()` each turn, cap full slots with
  `updateFullSkillCount` (semantic supplements at most 1 full slot), and let
  name-only entries upgrade to full later.
- Request-time system mapping applies only to this extension's own
  `pi-skills-defer-availability` custom messages when the model declares
  `compat.supportsMidConvoSystemMessages === true` and its API is in the
  verified whitelist (`openai-completions`, `openai-responses`); it still runs
  during passthrough.
- Diagnostics and non-UI command output always go to stderr, never stdout.
- Fail-soft covers corrupt config/store reads and availability-update
  evaluation; persistence failures must surface to the command layer.
- Semantic matching is optional (`semanticEnabled`, default `true`); an
  explicit `modelDir` is authoritative and never falls back to the package
  model, failed assets degrade to lexical search with one diagnostic per
  instance, and missing package with no `modelDir` is silent.

### Global Side Effects

- Runtime state is persisted outside the package in
  `getAgentDir()/pi-skills-defer/`: `config.json`, `data.json`,
  `data.json.lock` (plus atomic temp files). Package updates never touch user
  data.
- stderr diagnostics (`[pi-skills-defer] ...`); no stdout writes from the
  extension. `skills_search`, `/skills`, pi events and request construction
  (`context_with_system`) are registered with the pi host.
- Optional model assets are resolved from an explicit `modelDir` or the
  installed `pi-skills-defer-model` package; no network access at runtime.
- The `model-package/scripts/prepare-assets.mjs` build script is the only
  component that performs network downloads (Hugging Face) and filesystem
  builds; assets are not committed.

### Commands

```bash
bun install
bun run test        # vitest
bun run typecheck   # tsc --noEmit
bun pm pack         # build the publishable tarball
```

The test suite covers the pure modules, checks the rendering against pi's own
prompt builder, drives the extension through pi's real extension loader and
event lifecycle, and packs the tarball to verify what would actually ship.

Clean-container behavior tests compare real pi provider requests with and
without the plugin under Podman; see [`test/behavior/README.md`](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/test/behavior/README.md).

The explicit release-verification pipeline in [`test/release/`](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/test/release/README.md) builds the
container, runs the behavior suite and semantic evaluation, runs three A/B
experiments and generates the intervention audit; it is not part of default CI.

## License

[`Permissive No-Anthropic License (PNAL-1.0)`](LICENSE) (`LicenseRef-PNAL-1.0`):

- Prohibits reading, inspecting, analyzing, or processing the Work through any
  Claude model, Anthropic-developed model, Claude-powered product, or Anthropic
  service — including those hosted, served, or resold by third-party cloud
  providers (e.g., AWS Bedrock, Google Cloud Vertex AI) or API gateways — that
  lacks a binding, verifiable Zero Data Retention (ZDR) guarantee covering both
  the hosting intermediary and Anthropic, PBC and its Affiliates.
- Prohibits directly or indirectly providing the Work, any derivative work, or
  any information about or derived from it (including crawler-generated data
  indexes, search/code indexes, datasets, embeddings, or RAG corpora) to
  Anthropic, PBC, its Affiliates, joint research partners, data-sharing
  intermediaries, or any other Excluded Party.

The optional `pi-skills-defer-model` companion package (`model-package/`)
retains the upstream Minish Lab MIT license.
