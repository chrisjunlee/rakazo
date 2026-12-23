#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MOBILE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$MOBILE_DIR/../.." && pwd)"
ENV_FILE="$MOBILE_DIR/.env.ios"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

MODE="${1:---check}"
case "$MODE" in
  --check|--sim|--device|--eas-preview)
    ;;
  -h|--help)
    echo "Usage: $(basename "$0") [--check|--sim|--device|--eas-preview]"
    exit 0
    ;;
  *)
    echo "Unknown mode: $MODE" >&2
    echo "Usage: $(basename "$0") [--check|--sim|--device|--eas-preview]" >&2
    exit 2
    ;;
esac

missing=()
[[ -z "${EXPO_PUBLIC_API_URL:-}" ]] && missing+=("EXPO_PUBLIC_API_URL")
[[ -z "${RAKAZO_IOS_BUNDLE_ID:-}" ]] && missing+=("RAKAZO_IOS_BUNDLE_ID")
[[ -z "${RAKAZO_APPLE_TEAM_ID:-}" ]] && missing+=("RAKAZO_APPLE_TEAM_ID")

if [[ ${#missing[@]} -gt 0 ]]; then
  echo "Missing required environment variable(s): ${missing[*]}" >&2
  echo "Copy apps/mobile/.env.ios.example to apps/mobile/.env.ios and fill in the values (or export them)." >&2
  exit 1
fi

export PATH="$REPO_ROOT/node_modules/.bin:$MOBILE_DIR/node_modules/.bin:$PATH"

EXPO_BIN="$MOBILE_DIR/node_modules/.bin/expo"
if [[ ! -x "$EXPO_BIN" ]]; then
  EXPO_BIN="$REPO_ROOT/node_modules/.bin/expo"
fi

cd "$MOBILE_DIR"

case "$MODE" in
  --check)
    EAS_BUILD_PROFILE=preview "$EXPO_BIN" config --type public --json
    ;;
  --sim)
    exec "$EXPO_BIN" run:ios
    ;;
  --device)
    exec "$EXPO_BIN" run:ios --device
    ;;
  --eas-preview)
    EAS_BIN="$MOBILE_DIR/node_modules/.bin/eas"
    if [[ ! -x "$EAS_BIN" ]]; then
      EAS_BIN="$(command -v eas || true)"
    fi
    if [[ -z "$EAS_BIN" ]]; then
      echo "eas CLI not found. Install dependencies or run with eas-cli on PATH." >&2
      exit 1
    fi
    exec "$EAS_BIN" build --platform ios --profile preview
    ;;
esac
