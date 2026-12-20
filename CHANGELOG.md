# Changelog

## Unreleased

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
