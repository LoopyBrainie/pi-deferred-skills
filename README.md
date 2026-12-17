# pi-skills-defer

Keep most of your pi skills out of the system prompt until they matter.

Pi renders every skill's full description into the system prompt on every
request. With sixty skills installed that is thousands of tokens of routing
text you mostly never use. `pi-skills-defer` splits the catalog in two:

- **default** skills keep their full name, description and location, rendered
  by pi itself, byte for byte as if pi were rendering that same subset on its
  own;
- **deferred** skills are listed by name and location only, and the model looks
  them up on demand with the `skills_search` tool.

The prompt stays cache-friendly: as long as the split does not change, the
rendered section is byte-identical between runs, so pi's section diff produces
no patch and the provider's prefix cache stays warm.

## Install

```bash
pi install npm:pi-skills-defer
```

Then restart pi, or run `/reload`.

Requires pi `>=1.9.0 <2.0.0`.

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

## Which skills stay in the default tier

Three inputs decide the split:

1. **Your pins.** `/skills` pins a skill to `default` or `deferred` explicitly.
   A pin always wins.
2. **Usage.** Every time the model reads a skill's `SKILL.md` (or a file next
   to it), that skill's use counter goes up. The counter decays with a 30 day
   half-life, so the default tier follows what you actually use.
3. **A protection window.** A skill that was never used keeps its place for
   seven days after it was first seen, so newly installed skills are not buried
   before you have had a chance to try them.

The default tier holds `defaultSkillCount` skills (8 by default). Pinned
default skills count toward that limit; if you pin more than the limit, every
pinned skill stays default and automatic slots drop to zero. With
`defaultSkillCount: 0`, unpinned skills are all deferred. Everything else is
deferred.

The split is recomputed at cache epoch boundaries — the start of a session,
after a compaction, when you change a pin, and when the skill set changes
structurally — not on every request. That is what keeps the rendered section
stable.

## Commands

```
/skills                 interactive picker: pin, unpin, inspect
/skills list            print the catalog with tiers and scores
/skills pin <name>      keep this skill's description in the prompt
/skills defer <name>    list this skill by name only
/skills unpin <name>    return this skill to automatic selection
/skills show <name>     print a skill's description and path
```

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
  "queryMaxChars": 2000
}
```

| Field | Meaning |
|---|---|
| `enabled` | Master switch. When false the extension changes nothing. |
| `renderMode` | `separate` (default) or `takeover`. See below. |
| `defaultSkillCount` | How many skills keep their description. `0` defers everything unpinned; pinned default skills remain default. |
| `protectionDays` | How long a never-used skill is protected. |
| `halfLifeDays` | Half-life of the usage decay. |
| `triggerThreshold` | Minimum relevance for a `skills_search` hit. Lower finds more. |
| `maxSearchResults` | Default number of search hits. |
| `maxSearchResultsHardLimit` | Upper bound on search hits. |
| `queryMaxChars` | Characters taken from a search query. |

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
