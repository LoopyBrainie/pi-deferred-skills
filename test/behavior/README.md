# Clean-container behavior tests

These tests run the real pi CLI inside a Podman container and compare the
provider requests it sends with and without `pi-skills-defer`.

## Build and run

```bash
podman build -t pi-skills-defer-behavior:local -f test/behavior/Containerfile .
mkdir -p test/behavior/artifacts
podman run --rm \
  -e CAPTURE_DIR=/artifacts/captures \
  -e REPORT_PATH=/artifacts/report.json \
  -v "$PWD/test/behavior/artifacts:/artifacts:Z" \
  pi-skills-defer-behavior:local
```

The image is based on `oven/bun:1`. It first installs `git` and 331 global
skills from `affaan-m/ECC` into `/root/.agents/skills` with `bunx skills add`
(kept above the pi layer because skills change less often than pi), then
installs `@earendil-works/pi-coding-agent@1.10.0` with
`bun install -g --ignore-scripts @earendil-works/pi-coding-agent@1.10.0`. The
published CLI entry point has a `#!/usr/bin/env node` shebang, so the image
replaces the generated symlink with a small wrapper that runs the same bundle
through `bun`. The package itself is copied to `/opt/pi-skills-defer` and
installed into `/root/.pi/agent` with `pi install`; `models.json` configures
the `openrouter-free` Responses provider (`openrouter/free`, context window
200000, key from `$OPENROUTER_API_KEY`) and the default model.

## Interactive manual test

The baked image is ready for an interactive TUI session with the plugin and
global ECC skills. Mount a workspace and the plugin data directory (so
`config.json` / `data.json` survive and can be inspected), and inject
`OPENROUTER_API_KEY` through a temporary Podman secret:

```bash
mkdir -p test/behavior/artifacts/manual-workspace test/behavior/artifacts/manual-data
KEY="$(kwallet-query -f "Api Keys" -r "OPENROUTER_API_KEY" kdewallet)"
printf '%s' "$KEY" | podman secret create pi-openrouter-manual -
unset KEY

podman run --rm -it --network host \
  --secret pi-openrouter-manual,target=/run/secrets/OPENROUTER_API_KEY \
  -v "$PWD/test/behavior/artifacts/manual-workspace:/workspace:Z" \
  -v "$PWD/test/behavior/artifacts/manual-data:/root/.pi/agent/pi-skills-defer:Z" \
  -w /workspace \
  pi-skills-defer-behavior:local \
  sh -c 'export OPENROUTER_API_KEY="$(cat /run/secrets/OPENROUTER_API_KEY)"; exec pi "$@"' sh

podman secret rm pi-openrouter-manual
```

## How the comparison works

- `stub-provider.mjs` is a local OpenAI-compatible SSE server. Every pi
  invocation uses its own `/r/<runId>/v1` URL and writes each raw request body
  to a separate capture file before replying.
- `run-behavior.mjs` builds a fresh isolated workspace for each case:
  temporary `HOME`, `XDG_*`, `TMPDIR`, a fresh agent dir, and no inherited
  `PI_*` variables. Fixture skills live in `<agentDir>/skills` so no project
  trust or host skill directory can leak in.
- Baseline runs have an empty `settings.json`. Plugin runs register the local
  package in `settings.json`; optional helper extensions are loaded with
  `--extension` to test interactions with other extensions.
- Assertions treat the captured raw request as ground truth: byte-stability
  cases compare raw request bytes directly, and other cases parse the raw
  request and compare system/tool/message content with unmodified pi output,
  never with values returned by the plugin's own helpers.

## Results and probes

The core scenarios cover separate and takeover rendering, no-defer, reader
modes, foreign-extension conflicts, search hits/triggers/misses, usage
tracking, command output in print/JSON/RPC modes (`/skills setting`,
`pin/auto/defer`, `show`, ready counts, disabled notice, not-ready guidance
and the per-session `[pi-skills-defer]` warning), RPC `setting` passthrough,
the RPC skills menu (filter/search/clear/pin/write failure), compaction,
pin/auto and session-switch epochs, model switching, structural skill changes
(including a newly discovered skill without a pin entering passthrough), and
cross-run byte stability.

For non-interactive commands, print mode keeps stdout empty and JSON mode keeps
stdout as parseable JSONL with no plugin text; command output and the per-session
warning go to stderr, and only the warning carries the `[pi-skills-defer]` prefix.
Reload hints are covered in print and RPC modes.

`probes` record extra contract checks separately from the core scenarios. All
three (L1 short queries, discovery-order rendering, and relative-path usage)
are `strict: true` and pass on pi 1.10.0; the runner exits non-zero if any
strict probe regresses. See `pi-skills-defer-设计.md` §8.1 and §10 for the
current findings.

Real-provider smoke runs are a separate opt-in entry (`run-real.mjs`) against
OpenRouter's Responses API (`https://openrouter.ai/api/v1/responses`, model
`openrouter/free`, context window 200000) and are not part of
`run-behavior.mjs`. They need an explicit runtime-injected credential and model
selection, and must never write the key to the image, fixtures, artifacts, or
logs. `run-with-openrouter.sh` reads `OPENROUTER_API_KEY` from the environment
or kdewallet and injects it through a temporary Podman secret, and
`real-proxy.mjs` adds it only to the upstream Authorization header. See
[`../README.md`](../README.md) and the design doc §10 for the current
authorization/verification status.