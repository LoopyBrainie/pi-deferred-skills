#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <image> [command...]" >&2
  exit 2
fi

IMAGE="$1"
shift

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ARTIFACTS_DIR="$SCRIPT_DIR/artifacts"
mkdir -p "$ARTIFACTS_DIR"

KEY_VAL="${OPENROUTER_API_KEY:-}"
if [ -z "$KEY_VAL" ]; then
  KEY_VAL="$(kwallet-query -f "Api Keys" -r "OPENROUTER_API_KEY" kdewallet 2>/dev/null || true)"
fi
if [ -z "$KEY_VAL" ]; then
  echo "Error: empty or missing OPENROUTER_API_KEY (environment or kdewallet)" >&2
  exit 1
fi

SECRET_NAME="pi-openrouter-$$"
cleanup() {
  podman secret rm "$SECRET_NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

printf '%s' "$KEY_VAL" | podman secret create "$SECRET_NAME" - >/dev/null
unset KEY_VAL OPENROUTER_API_KEY

podman run --rm \
  --secret "$SECRET_NAME,target=/run/secrets/OPENROUTER_API_KEY" \
  -v "$ARTIFACTS_DIR:/artifacts:Z" \
  -e CAPTURE_DIR=/artifacts/real-captures \
  -e REPORT_PATH=/artifacts/report-real.json \
  "$IMAGE" "$@"