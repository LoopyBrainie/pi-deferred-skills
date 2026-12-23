#!/usr/bin/env bash
set -euo pipefail

# Explicit-only release verification & intervention audit pipeline.
# NOT part of dev CI (`bun run test` / `tsc --noEmit` / default Containerfile CMD).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
ARTIFACTS_DIR="$REPO_ROOT/test/behavior/artifacts"
RELEASE_DIR="$ARTIFACTS_DIR/release-audit"

IMAGE="pi-skills-defer-behavior:local"
DO_BUILD=1
SKIP_BEHAVIOR=0
SKIP_SEMANTIC=0
AUDIT_ONLY=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --image)
      IMAGE="$2"
      shift 2
      ;;
    --no-build)
      DO_BUILD=0
      shift
      ;;
    --skip-behavior)
      SKIP_BEHAVIOR=1
      shift
      ;;
    --skip-semantic-eval)
      SKIP_SEMANTIC=1
      shift
      ;;
    --audit-only)
      AUDIT_ONLY=1
      DO_BUILD=0
      SKIP_BEHAVIOR=1
      SKIP_SEMANTIC=1
      shift
      ;;
    -h|--help)
      cat <<EOF
Usage: $0 [options]

Explicit-only release verification & intervention audit pipeline.

Options:
  --image <tag>          Podman image tag (default: pi-skills-defer-behavior:local)
  --no-build             Skip podman build step
  --skip-behavior        Skip Stage 1 (core behavior suite)
  --skip-semantic-eval   Skip Stage 2 (semantic eval gate)
  --audit-only           Run only Stage 4 (post-processing audit on existing artifacts)
  -h, --help             Show this help message
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

mkdir -p "$ARTIFACTS_DIR" "$RELEASE_DIR"

if [ "$DO_BUILD" -eq 1 ]; then
  echo "=== [0/4] Building container image: $IMAGE ==="
  podman build -t "$IMAGE" -f "$REPO_ROOT/test/behavior/Containerfile" "$REPO_ROOT"
fi

if [ "$AUDIT_ONLY" -eq 0 ] && [ "$SKIP_BEHAVIOR" -eq 0 ]; then
  echo "=== [1/4] Core behavior suite (run-behavior.mjs) ==="
  podman run --rm --network=none \
    -e CAPTURE_DIR=/artifacts/captures \
    -e REPORT_PATH=/artifacts/report.json \
    -v "$ARTIFACTS_DIR:/artifacts:Z" \
    "$IMAGE"
fi

if [ "$AUDIT_ONLY" -eq 0 ] && [ "$SKIP_SEMANTIC" -eq 0 ]; then
  echo "=== [2/4] Semantic eval gate (run-semantic-eval.mjs) ==="
  podman run --rm --network=none \
    -e MODEL_DIR=/opt/pi-skills-defer-model \
    -e EVAL_SKILLS_DIR=/root/.agents/skills \
    -e REPORT_PATH=/artifacts/semantic-eval.json \
    -v "$ARTIFACTS_DIR:/artifacts:Z" \
    "$IMAGE" \
    bun --no-install /opt/pi-skills-defer/test/behavior/run-semantic-eval.mjs
fi

if [ "$AUDIT_ONLY" -eq 0 ]; then
  echo "=== [3/4] 3-arm A/B + full ECC-skill experiment (run-ab-experiment.mjs) ==="
  podman run --rm --network=none \
    -e AB_CAPTURE_DIR=/artifacts/release-audit/captures \
    -e AB_REPORT_PATH=/artifacts/release-audit/ab-experiment.json \
    -e MODEL_DIR=/opt/pi-skills-defer-model \
    -e EVAL_SKILLS_DIR=/root/.agents/skills \
    -v "$ARTIFACTS_DIR:/artifacts:Z" \
    "$IMAGE" \
    bun --no-install /opt/pi-skills-defer/test/release/run-ab-experiment.mjs
fi

echo "=== [4/4] Post-processing intervention audit (audit-intervention.mjs) ==="
podman run --rm --network=none \
  -e BEHAVIOR_CAPTURE_DIR=/artifacts/captures \
  -e BEHAVIOR_REPORT_PATH=/artifacts/report.json \
  -e SEMANTIC_EVAL_PATH=/artifacts/semantic-eval.json \
  -e AB_CAPTURE_DIR=/artifacts/release-audit/captures \
  -e AB_REPORT_PATH=/artifacts/release-audit/ab-experiment.json \
  -e AUDIT_OUT_DIR=/artifacts/release-audit \
  -v "$ARTIFACTS_DIR:/artifacts:Z" \
  "$IMAGE" \
  bun --no-install /opt/pi-skills-defer/test/release/audit-intervention.mjs

echo ""
echo "Release audit artifacts:"
echo "  - $RELEASE_DIR/ab-experiment.json"
echo "  - $RELEASE_DIR/intervention-audit.json"
echo "  - $RELEASE_DIR/intervention-audit.md"
