# Changelog

## 0.1.0

Initial release.

- Split the skill catalog into a default tier (full description, rendered by pi
  itself) and a deferred tier (name and location only).
- Added the `skills_search` tool so the model can look up deferred skill
  descriptions on demand.
- Added the `/skills` command for inspecting the catalog and pinning skills.
  It shows an interactive picker in the TUI and RPC mode, and falls back to
  plain-text subcommands (`list`, `pin`, `defer`, `unpin`, `show`) on stderr
  wherever pi provides no UI channel.
- Tiers follow a decaying usage score with a protection window for newly seen
  skills, and are recomputed only at cache epoch boundaries so the rendered
  prompt section stays byte-stable.
- Configuration and usage data live in `~/.pi/agent/pi-skills-defer/`.
- Requires pi `>=1.9.0 <2.0.0`.
