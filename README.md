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

## Install

```bash
pi install npm:pi-skills-defer
```

Then restart pi, or run `/reload`.

Requires pi `>=1.9.0 <2.0.0`.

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
<name>` for explicit edits.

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

On every user message the extension searches the deferred catalog with the
same triggers and scoring as `skills_search`. Up to `updateFullSkillCount`
matching skills are sent with their full description; any remaining matches
are listed by name and location only, using the same `<skill>` format as
`<available_skills>`. The message is stored in the conversation as a hidden
`custom` message (not shown in the TUI):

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
/skills                     interactive manager (or guided setup when not ready)
/skills list                print the catalog with tiers, scores and pins
/skills pin <name>          pin this skill to default
/skills auto <name>         let this skill compete for automatic default slots
/skills defer <name>        pin this skill to deferred
/skills show <name>         print a skill's description and path
/skills setting [value]     show or set the default pin for new skills
```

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
  "updateFullSkillCount": 3
}
```

| Field | Meaning |
|---|---|
| `enabled` | Master switch. When false the extension is completely silent. |
| `renderMode` | `separate` (default) or `takeover`. See below. |
| `defaultSkillCount` | How many skills keep their description. Explicit default pins always stay and occupy slots; `0` defers every `auto` skill. |
| `protectionDays` | How long a never-used skill is protected. |
| `halfLifeDays` | Half-life of the usage decay. |
| `triggerThreshold` | Minimum relevance for a `skills_search` hit. Lower finds more. |
| `maxSearchResults` | Default number of search hits. |
| `maxSearchResultsHardLimit` | Upper bound on search hits. |
| `queryMaxChars` | Characters taken from a search query. |
| `newSkillDefaultPin` | Default pin for newly discovered skills: `auto`, `default`, `deferred`, or `null` when not configured yet. |
| `updateFullSkillCount` | Maximum full descriptions in one automatic update; default `3`. `0` sends no full descriptions and lists all matching unsent skills by name only. Finite negative values are clamped to `0`; non-numeric or non-finite values fall back to `3`. |

Writing `newSkillDefaultPin` preserves other fields and unknown keys in
`config.json`; a corrupt or foreign-versioned file is never overwritten. The
extension instance reads the config once at startup, so changes take effect on
`/reload`.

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

## Development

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
without the plugin under Podman; see [`test/behavior/README.md`](test/behavior/README.md).

## License

MIT
