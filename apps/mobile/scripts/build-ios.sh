#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MOBILE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$MOBILE_DIR/../.." && pwd)"
ENV_FILE="$MOBILE_DIR/.env.ios"
IOS_DIR="$MOBILE_DIR/ios"
PREBUILD_HASH_FILE="$IOS_DIR/.prebuild-hash"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

usage() {
  echo "Usage: $(basename "$0") [--check|--sim|--device|--device-release|--eas-preview] [--force-prebuild] [--no-install]"
}

MODE=""
FORCE_PREBUILD="${FORCE_PREBUILD:-0}"
NO_INSTALL=0

for arg in "$@"; do
  case "$arg" in
    --check|--sim|--device|--device-release|--eas-preview)
      if [[ -n "$MODE" ]]; then
        echo "Multiple modes specified: $MODE and $arg" >&2
        usage >&2
        exit 2
      fi
      MODE="$arg"
      ;;
    --force-prebuild)
      FORCE_PREBUILD=1
      ;;
    --no-install)
      NO_INSTALL=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      usage >&2
      exit 2
      ;;
  esac
done

MODE="${MODE:---check}"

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

compute_prebuild_hash() {
  {
    printf "EXPO_PUBLIC_API_URL=%s\n" "${EXPO_PUBLIC_API_URL:-}"
    printf "RAKAZO_IOS_BUNDLE_ID=%s\n" "${RAKAZO_IOS_BUNDLE_ID:-}"
    printf "RAKAZO_APPLE_TEAM_ID=%s\n" "${RAKAZO_APPLE_TEAM_ID:-}"
    printf "RAKAZO_PASSKEY_DEVELOPER_MODE=%s\n" "${RAKAZO_PASSKEY_DEVELOPER_MODE:-}"
    printf "RAKAZO_EXPO_PROJECT_ID=%s\n" "${RAKAZO_EXPO_PROJECT_ID:-}"
    printf "RAKAZO_EXPO_OWNER=%s\n" "${RAKAZO_EXPO_OWNER:-}"
    for f in "$ENV_FILE" "$MOBILE_DIR/app.config.ts" "$MOBILE_DIR/app.json" "$MOBILE_DIR/package.json"; do
      if [[ -f "$f" ]]; then
        shasum -a 256 "$f"
      fi
    done
    if [[ -d "$MOBILE_DIR/plugins" ]]; then
      while IFS= read -r plugin_file; do
        shasum -a 256 "$plugin_file"
      done < <(LC_ALL=C find "$MOBILE_DIR/plugins" -type f | sort)
    fi
  } | shasum -a 256 | awk '{print $1}'
}

ensure_xcode_env_local() {
  mkdir -p "$IOS_DIR"
  local node_bin
  node_bin="$(command -v node)"
  local expected="export NODE_BINARY=$node_bin"
  if [[ ! -f "$IOS_DIR/.xcode.env.local" ]] || ! grep -Fqx "$expected" "$IOS_DIR/.xcode.env.local"; then
    printf "%s\n" "$expected" > "$IOS_DIR/.xcode.env.local"
  fi
}

resolve_workspace() {
  local ws
  ws="$(find "$IOS_DIR" -maxdepth 1 -name '*.xcworkspace' -print | sort | head -n 1)"
  if [[ -n "$ws" ]]; then
    printf "%s\n" "$ws"
    return 0
  fi
  return 1
}

ensure_ios_prebuild() {
  local current_hash
  current_hash="$(compute_prebuild_hash)"
  local ws=""
  ws="$(resolve_workspace || true)"

  if [[ "$FORCE_PREBUILD" != "1" ]] \
    && [[ -n "$ws" ]] \
    && [[ -d "$ws" ]] \
    && [[ -f "$IOS_DIR/Pods/Manifest.lock" ]] \
    && [[ -f "$PREBUILD_HASH_FILE" ]] \
    && [[ "$(cat "$PREBUILD_HASH_FILE")" == "$current_hash" ]]; then
    echo "Prebuild cache hit ($current_hash); skipping expo prebuild and pod install."
    ensure_xcode_env_local
    return 0
  fi

  echo "Running expo prebuild + pod install (hash: $current_hash)..."
  (cd "$MOBILE_DIR" && "$EXPO_BIN" prebuild --platform ios --no-install)
  ensure_xcode_env_local
  (cd "$IOS_DIR" && pod install)
  printf "%s\n" "$current_hash" > "$PREBUILD_HASH_FILE"
}

resolve_device_udid() {
  if [[ -n "${RAKAZO_IOS_DEVICE_UDID:-}" ]]; then
    printf "%s\n" "$RAKAZO_IOS_DEVICE_UDID"
    return 0
  fi

  local tmp_json
  tmp_json="$(mktemp)"
  if ! xcrun devicectl list devices --json-output "$tmp_json" >/dev/null 2>&1; then
    rm -f "$tmp_json"
    echo "Failed to list paired iOS devices via xcrun devicectl." >&2
    exit 1
  fi

  local resolved
  set +e
  resolved="$(python3 - "$tmp_json" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as f:
    data = json.load(f)

devices = data.get("result", {}).get("devices", [])
candidates = []
for d in devices:
    hw = d.get("hardwareProperties", {}) or {}
    conn = d.get("connectionProperties", {}) or {}
    props = d.get("deviceProperties", {}) or {}
    if (
        hw.get("platform") == "iOS"
        and hw.get("reality") == "physical"
        and conn.get("pairingState") == "paired"
        and hw.get("udid")
    ):
        candidates.append({
            "udid": hw["udid"],
            "name": props.get("name", "Unknown iPhone"),
            "tunnelState": conn.get("tunnelState", "unknown"),
        })

if len(candidates) == 1:
    print(candidates[0]["udid"])
    sys.exit(0)

if len(candidates) > 1:
    connected = [c for c in candidates if c["tunnelState"] == "connected"]
    if len(connected) == 1:
        print(connected[0]["udid"])
        sys.exit(0)
    print("Multiple paired physical iPhones found. Set RAKAZO_IOS_DEVICE_UDID in apps/mobile/.env.ios:", file=sys.stderr)
    for c in candidates:
        print(f"  - {c['name']} ({c['udid']}, tunnel={c['tunnelState']})", file=sys.stderr)
    sys.exit(1)

print("No paired physical iPhone found. Pair a device in Xcode or set RAKAZO_IOS_DEVICE_UDID in apps/mobile/.env.ios.", file=sys.stderr)
sys.exit(1)
PY
)"
  local rc=$?
  set -e
  rm -f "$tmp_json"
  if [[ $rc -ne 0 ]]; then
    exit 1
  fi
  printf "%s\n" "$resolved"
}

verify_jsbundle_urls() {
  local app_path="$1"
  local bundle_path="$app_path/main.jsbundle"
  if [[ ! -f "$bundle_path" ]]; then
    echo "Release bundle not found: $bundle_path" >&2
    exit 1
  fi

  local missing_urls=()
  local primary="${EXPO_PUBLIC_API_URL#"${EXPO_PUBLIC_API_URL%%[![:space:]]*}"}"
  primary="${primary%"${primary##*[![:space:]]}"}"
  if ! grep -aFq "$primary" "$bundle_path"; then
    missing_urls+=("$primary")
  fi

  if [[ -n "${EXPO_PUBLIC_FALLBACK_API_URLS:-}" ]]; then
    IFS=',' read -r -a fallbacks <<< "$EXPO_PUBLIC_FALLBACK_API_URLS"
    for raw_url in "${fallbacks[@]}"; do
      local url="${raw_url#"${raw_url%%[![:space:]]*}"}"
      url="${url%"${url##*[![:space:]]}"}"
      if [[ -n "$url" ]] && ! grep -aFq "$url" "$bundle_path"; then
        missing_urls+=("$url")
      fi
    done
  fi

  if [[ ${#missing_urls[@]} -gt 0 ]]; then
    echo "Bundle verification failed: missing URL(s) in $bundle_path: ${missing_urls[*]}" >&2
    exit 1
  fi
  echo "Verified API URL(s) in $bundle_path."
}

verify_codesign_seals() {
  local app_path="$1"
  local failed=0
  local targets=()
  if [[ -d "$app_path/Watch/RakazoWatch.app/PlugIns" ]]; then
    while IFS= read -r ext; do targets+=("$ext"); done < <(find "$app_path/Watch/RakazoWatch.app/PlugIns" -maxdepth 1 -name '*.appex' | sort)
  fi
  if [[ -d "$app_path/Watch/RakazoWatch.app" ]]; then
    targets+=("$app_path/Watch/RakazoWatch.app")
  fi
  if [[ -d "$app_path/PlugIns" ]]; then
    while IFS= read -r ext; do targets+=("$ext"); done < <(find "$app_path/PlugIns" -maxdepth 1 -name '*.appex' | sort)
  fi
  targets+=("$app_path")

  for target in "${targets[@]}"; do
    local flags=(--verify --strict)
    [[ "$target" == *.app ]] && flags=(--verify --deep --strict)
    if ! codesign "${flags[@]}" "$target" >/dev/null 2>&1; then
      echo "Codesign verification failed for: $target" >&2
      codesign "${flags[@]}" --verbose=2 "$target" >&2 || true
      failed=1
    fi
  done

  if [[ "$failed" -ne 0 ]]; then
    echo "Hint: After provisioning profile updates, delete stale .appex / Watch/ outputs in DerivedData and rebuild so Xcode re-signs every embedded bundle." >&2
    exit 1
  fi
  echo "Verified strict codesign seals for ${#targets[@]} bundle(s)."
}

record_ios_deploy_receipt() {
  local device_udid="$1"
  local scheme_name="$2"
  local app_path="$3"
  local launch_state="${4:-launched}"
  local gate_bin="${RAKAZO_DEPLOY_GATE_BIN:-$HOME/projects/rockbotconfig/ops/deploy-gate.py}"

  if [[ -x "$gate_bin" ]]; then
    python3 "$gate_bin" record-ios \
      --repo "$REPO_ROOT" \
      --device-udid "$device_udid" \
      --bundle-id "$RAKAZO_IOS_BUNDLE_ID" \
      --scheme "$scheme_name" \
      --app-path "$app_path" \
      --mode "--device-release" \
      --launch-state "$launch_state"
    return 0
  fi

  local receipts_dir="${RAKAZO_DEPLOY_RECEIPTS_DIR:-$HOME/srv/rakazo/deploy-receipts}"
  REPO_ROOT="$REPO_ROOT" DEVICE_UDID="$device_udid" BUNDLE_ID="$RAKAZO_IOS_BUNDLE_ID" \
  SCHEME_NAME="$scheme_name" APP_PATH="$app_path" LAUNCH_STATE="$launch_state" \
  RECEIPTS_DIR="$receipts_dir" \
  python3 - <<'PY'
import datetime as dt, hashlib, json, os, subprocess, tempfile
from pathlib import Path

repo = os.environ["REPO_ROOT"]
udid = os.environ["DEVICE_UDID"]
bundle_id = os.environ["BUNDLE_ID"]
scheme = os.environ["SCHEME_NAME"]
app_path = os.environ["APP_PATH"]
receipts_dir = Path(os.environ["RECEIPTS_DIR"])

head = subprocess.check_output(["git", "-C", repo, "rev-parse", "HEAD"], text=True).strip()
dirty = bool(subprocess.check_output(["git", "-C", repo, "status", "--porcelain", "--", "apps/mobile"], text=True).strip())
raw_paths = subprocess.check_output(
    ["git", "-C", repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "apps/mobile"],
    text=True,
)
rel_paths = sorted({p for p in raw_paths.split("\0") if p and (Path(repo) / p).exists() and not (Path(repo) / p).is_dir()})
oids = subprocess.check_output(
    ["git", "-C", repo, "hash-object", "--stdin-paths"],
    input="\n".join(rel_paths) + ("\n" if rel_paths else ""),
    text=True,
).splitlines()
digest = hashlib.sha256()
for p, oid in sorted(zip(rel_paths, oids)):
    digest.update(p.encode("utf-8") + b"\0" + oid.strip().encode("ascii") + b"\n")
tree_sha = digest.hexdigest()

bundle_sha = None
bundle_file = Path(app_path) / "main.jsbundle"
if bundle_file.is_file():
    h = hashlib.sha256()
    with open(bundle_file, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    bundle_sha = h.hexdigest()

payload = {
    "schema": 1,
    "kind": "ios-device-release",
    "mode": "--device-release",
    "commit": head,
    "mobileDirty": dirty,
    "mobileTreeSha256": tree_sha,
    "deviceUdid": udid,
    "bundleId": bundle_id,
    "scheme": scheme,
    "appPath": app_path,
    "jsbundleSha256": bundle_sha,
    "installed": True,
    "launched": os.environ.get("LAUNCH_STATE", "launched") == "launched",
    "launchState": os.environ.get("LAUNCH_STATE", "launched"),
    "deployedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
}

def write_atomic(dst: Path):
    dst.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{dst.name}.", dir=str(dst.parent))
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2, sort_keys=True)
        f.write("\n")
    os.chmod(tmp, 0o644)
    os.replace(tmp, dst)

write_atomic(receipts_dir / "ios-trees" / tree_sha / f"{udid}.json")
write_atomic(receipts_dir / f"latest-ios-{udid}.json")
if not dirty:
    write_atomic(receipts_dir / "commits" / head / f"ios-{udid}.json")
print(f"Recorded iOS deploy receipt (device={udid}, tree={tree_sha[:12]})")
PY
}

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
  --device-release)
    ensure_ios_prebuild
    WORKSPACE_PATH="$(resolve_workspace || true)"
    if [[ -z "$WORKSPACE_PATH" || ! -d "$WORKSPACE_PATH" ]]; then
      echo "No .xcworkspace found in $IOS_DIR after prebuild." >&2
      exit 1
    fi
    SCHEME_NAME="$(basename "$WORKSPACE_PATH" .xcworkspace)"
    DEVICE_UDID="$(resolve_device_udid)"
    echo "Building Release-iphoneos ($SCHEME_NAME) for device $DEVICE_UDID (team $RAKAZO_APPLE_TEAM_ID)..."
    xcodebuild \
      -workspace "$WORKSPACE_PATH" \
      -scheme "$SCHEME_NAME" \
      -configuration Release \
      -destination "id=$DEVICE_UDID" \
      DEVELOPMENT_TEAM="$RAKAZO_APPLE_TEAM_ID" \
      -allowProvisioningUpdates \
      -allowProvisioningDeviceRegistration \
      build

    BUILD_SETTINGS="$(xcodebuild \
      -workspace "$WORKSPACE_PATH" \
      -scheme "$SCHEME_NAME" \
      -configuration Release \
      -destination "id=$DEVICE_UDID" \
      -showBuildSettings)"
    TARGET_BUILD_DIR="$(printf "%s\n" "$BUILD_SETTINGS" | awk -F' = ' '/^[[:space:]]*TARGET_BUILD_DIR = / {print $2; exit}')"
    WRAPPER_NAME="$(printf "%s\n" "$BUILD_SETTINGS" | awk -F' = ' '/^[[:space:]]*WRAPPER_NAME = / {print $2; exit}')"
    APP_PATH="$TARGET_BUILD_DIR/$WRAPPER_NAME"

    verify_jsbundle_urls "$APP_PATH"
    verify_codesign_seals "$APP_PATH"

    if [[ "$NO_INSTALL" == "1" ]]; then
      echo "Skipping device install/launch (--no-install). Built app: $APP_PATH"
      exit 0
    fi

    echo "Installing $APP_PATH on $DEVICE_UDID..."
    xcrun devicectl device install app --device "$DEVICE_UDID" "$APP_PATH"
    echo "Launching $RAKAZO_IOS_BUNDLE_ID on $DEVICE_UDID..."
    LAUNCH_STATE="launched"
    LAUNCH_LOG="$(mktemp)"
    set +e
    xcrun devicectl device process launch --device "$DEVICE_UDID" "$RAKAZO_IOS_BUNDLE_ID" 2>&1 | tee "$LAUNCH_LOG"
    LAUNCH_RC="${PIPESTATUS[0]}"
    set -e
    if [[ "$LAUNCH_RC" -ne 0 ]]; then
      if grep -qiE 'BSErrorCodeDescription = Locked|because the device was not, or could not be, unlocked' "$LAUNCH_LOG"; then
        echo "Warning: $RAKAZO_IOS_BUNDLE_ID was installed on $DEVICE_UDID, but iOS refused remote launch because the device is locked." >&2
        LAUNCH_STATE="device-locked"
      else
        rm -f "$LAUNCH_LOG"
        exit "$LAUNCH_RC"
      fi
    fi
    rm -f "$LAUNCH_LOG"
    record_ios_deploy_receipt "$DEVICE_UDID" "$SCHEME_NAME" "$APP_PATH" "$LAUNCH_STATE"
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
