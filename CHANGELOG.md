# Changelog

## 0.1.0

Initial release.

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
- Requires pi `>=1.9.0 <2.0.0`.
