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
through `bun`. It then runs `model-package/scripts/prepare-assets.mjs
--assets-only` against the checked-in manifest to download the pinned
semantic model and compile `vocab.bin` into `/opt/pi-skills-defer-model`
(validating file sizes and SHA-256 hashes), and removes the temporary script
and manifest. The package itself (including `test/behavior/`, `test/release/`
and `test/fixtures/trigger-eval.json`) is copied to `/opt/pi-skills-defer` and installed into `/root/.pi/agent` with
`pi install`; `models.json` configures the `openrouter-free` Responses provider
(`openrouter/free`, context window 200000, key from `$OPENROUTER_API_KEY`) and
the default model.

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

- `stub-provider.mjs` is a local OpenAI-compatible SSE server supporting both
  `/r/<runId>/v1/chat/completions` (`openai-completions`) and
  `/r/<runId>/v1/responses` (`openai-responses`). Every pi invocation uses its
  own `/r/<runId>/v1` URL and writes each raw request body to a separate
  capture file before replying. Responses stream frames use
  `event: <type>\ndata: <json>\n\n`; pi-ai dispatches on the JSON `type`, and
  the stub includes `output_index`, `response.created`, `output_item.added`,
  `output_item.done`, text/function-call deltas, and a `response.completed`
  frame with `status` and `usage`. `models.json` configures both protocols
  with compat and non-compat models (`openai-completions` and
  `openai-responses`), plus a Responses `reasoning: true` model that expects
  the `developer` role.
- Request assertions parse either protocol: `requestSystem()` reads
  completions `messages` or Responses `instructions`/system-or-developer input
  items; `normalizeRequestMessages()` maps both protocols, including
  Responses `function_call` and `function_call_output` items, and
  `toolByName()` matches both `tools[].function.name` and `tools[].name`.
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
- `report.json` records `requestBytes` (every scenario request's raw byte size)
  and `maxRequestBytes` for typical and worst-case payload observation.

## Results and probes

The core scenarios cover separate and takeover rendering, no-defer, reader
modes, foreign-extension conflicts, search hits/triggers/misses, usage
tracking, command output in print/JSON/RPC modes (all four `/skills setting`
forms, validation errors, `enabled:false` setting escape, corrupt-config
fail-fast, `pin/auto/defer`, `show`, ready counts, disabled notice, not-ready
guidance and the per-session `[pi-skills-defer]` warning), RPC `setting`
passthrough, the RPC settings menu (field list with pending annotations,
boolean/number inputs with empty-string cancel, two-step `modelDir`, outer and
inner cancels), `/skills reset` (print and RPC select/confirm Yes/No/Cancel,
visible-only writes with historical pins preserved, empty-visible notice),
host export compatibility for `SettingsList`/`Input`, the RPC skills menu
(filter/search/clear/pin/write failure), compaction,
pin/auto and session-switch epochs, model switching, structural skill changes
(including a newly discovered skill without a pin entering passthrough), and
cross-run byte stability. They also cover the automatic
`<system-availability-update>` push (11 scenarios): model-gated roles and push
output for both protocols, `fullLimit` overflow and `0` (name-only only),
`/skill:` whole-turn skip versus stale blocks,
no-match/passthrough/`forceSystemPrompt`/no-reader skips, multi-turn full and
name-only dedupe with upgrade, `skills_search` tool-result dedupe, resend after
compaction, the Responses tool loop, semantic `modelDir` supplement with
multi-turn dedupe (`天文学` → `omega` over completions and responses RPC), and
invalid `modelDir` warning once while lexical matching still pushes. Custom-message negatives,
custom-trigger checks, `/reload`/resume/fork and `context_edit` dedupe are
covered by `test/e2e.test.ts` and are intentionally absent here.

Recorded clean-container result (2026-12-23, pi 1.10.0): the 46 core scenarios
recorded 41 passed and 5 failed (`report.json` `ok: false`), with 3/3 strict
probes passing. The five failures are pending triage: four `availability:`
harness timeouts and one exact-stderr assertion mismatch (see `report.json`).
The prior 2026-12-20 baseline was 40/40 core scenarios and `ok: true`, exit
code 0. `requestBytes` lists every captured request's raw byte size.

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
`real-proxy.mjs` adds it only to the upstream Authorization header. The
`SEPARATE_CONFIG`/`preseedStore` baseline is ready (`newSkillDefaultPin:
"auto"` with auto pins for every fixture skill), so the plugin actually enters
the push path, and the report includes an `observations` array from the Goal 8
probe: update character count, whether the model called `skills_search`, and
which matched skills it read directly. Observation results are recorded in
`pi-skills-defer-设计.md` §10 and do not gate default tests. See
[`../README.md`](../README.md) and the design doc §10 for the current
authorization/verification status.

## Semantic evaluation

`run-semantic-eval.mjs` runs the production trigger pipeline inside the image
against the 331 installed ECC skills and `test/fixtures/trigger-eval.json`
(6 replay cases plus 51 CI samples, including semantic-sensitive positives and
near-threshold hard negatives). It reuses `extractTriggers` and
`buildTriggerCandidates`, asserts every skill referenced by the fixture is in
the deferred set, prints `PI_SKILLS_DEFER_SEMANTIC_EVAL <json>`, and writes
`REPORT_PATH`:

```bash
podman run --rm \
  -e MODEL_DIR=/opt/pi-skills-defer-model \
  -e EVAL_SKILLS_DIR=/root/.agents/skills \
  -e REPORT_PATH=/artifacts/semantic-eval.json \
  -v "$PWD/test/behavior/artifacts:/artifacts:Z" \
  pi-skills-defer-behavior:local \
  bun /opt/pi-skills-defer/test/behavior/run-semantic-eval.mjs
```

The report covers `ok`, `state`/`stateReady`, model metadata, `deferredTargets`
(checked/missing fixture targets), `loadMs`/`loadMsBudgetMs` (≤3000 ms,
machine-dependent), `indexMs`, RSS baseline/delta (≤100 MB; baseline before
load, measured after load + warmup + GC), encode latency percentiles for short
clauses and the #14 prompt, replay details, CI sample results, `gates`, and
`warnings`. Recorded result (2026-12-23, container, `checkedAt:
2026-12-23T08:24:13.430Z`): `ok: true`, state ready,
331 skills / 323 deferred, `deferredTargets.missing=[]`, loadMs 53.97
(≤3000), indexMs 29.99, RSS delta 66.7 MB (≤100), short-clause p50 0.0013 /
p95 0.0024 / p99 0.0059 ms (≤1 / ≤2), #14 p50 0.0148 / p95 0.0196 / p99
0.0258 ms (≤5), replay 6/6, CI 51/51, all gates true; #10/#12/#20 produce no
update, #14 recalls `api-design` plus `kotlin-patterns`/`continuous-learning`,
and #22 matches the lexical result.

## Anthropic payload experiment

`run-anthropic-payload.mjs` is an independent experiment that does not modify
the production `AVAILABILITY_SYSTEM_UPGRADE_APIS` whitelist. Run it locally
without credentials or network:

```bash
bun test/behavior/run-anthropic-payload.mjs
```

It starts a local Anthropic-compatible stub on `127.0.0.1`, calls
`complete()` from `@earendil-works/pi-ai/compat` directly with a full `Model`
(`provider: "stub-anthropic"`, `api: "anthropic-messages"`, `baseUrl` without
`/v1`), captures raw request bodies, and checks two-turn prefix stability plus a
tool-use loop. It never reads credential environment variables in stub mode.
The report is written to `REPORT_PATH` (default
`/tmp/pi-anthropic-payload-report.json`) and printed as JSON:

```json
{
  "ok": true,
  "mode": "stub",
  "protocol": "anthropic-messages",
  "requests": 4,
  "update": {
    "request1Index": 1,
    "request2Index": 1,
    "normalizedEqual": true,
    "cacheControlMoved": true
  },
  "toolLoopOk": true,
  "suggestion": "add-whitelist",
  "error": null
}
```

Exit codes: `0` = `ok: true` and `suggestion: "add-whitelist"`; `1` =
structural or consistency failure (`suggestion: "keep-excluded"`); `2` =
unexpected error or HTTP failure. `cacheControlMoved` is an observation only
and does not change `ok`. The experiment's suggestion is recorded in
`pi-skills-defer-设计.md` §10; adding `anthropic-messages` to the production
whitelist is a separate follow-up change.

Live opt-in mode is enabled only when `ANTHROPIC_SECRET_PATH` is set to a
Podman-secret-mounted file (for example
`/run/secrets/ANTHROPIC_API_KEY`). The script starts `real-proxy.mjs` with
`authMode: "x-api-key"` and placeholder credentials for pi; the proxy strips
inbound auth headers, reads the secret at request time, and injects
`x-api-key` upstream. The key is never written to model config, the image,
captures, artifacts, or logs. `ANTHROPIC_BASE_URL` may override the upstream
base URL.
