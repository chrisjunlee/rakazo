#!/usr/bin/env bash
set -euo pipefail

# Run a CI check command, capturing output on failure.
# When ALLOW_SELF_HEAL=true, record the failure under CI_FAILURE_DIR and exit 0 so
# the caller workflow can invoke the inline auto-heal job before concluding failure.
# When ALLOW_SELF_HEAL is not "true" (PRs and default), exit with the command's
# original status so checks fail hard as usual.

if [[ $# -lt 2 ]]; then
  echo "Usage: $(basename "$0") <check-name> <command> [args...]" >&2
  exit 2
fi

check_name="$1"
shift

safe_name="$(printf '%s' "$check_name" | tr -cs 'A-Za-z0-9._-' '-')"
failure_dir="${CI_FAILURE_DIR:-/tmp/ci-failures}"
mkdir -p "$failure_dir"
tmp_log="$(mktemp "${RUNNER_TEMP:-/tmp}/ci-step-${safe_name}-XXXXXX.log")"
trap 'rm -f "$tmp_log"' EXIT

set +e
set -o pipefail
"$@" 2>&1 | tee "$tmp_log"
status=$?
set +o pipefail
set -e

if [[ "$status" -eq 0 ]]; then
  exit 0
fi

if [[ "${ALLOW_SELF_HEAL:-false}" == "true" ]]; then
  {
    echo "=== FAILED CHECK: ${check_name} (exit ${status}) ==="
    echo "=== COMMAND: $* ==="
    cat "$tmp_log"
  } > "${failure_dir}/${safe_name}.log"
  printf '%s\n' "${status}" > "${failure_dir}/${safe_name}.failed"
  echo "::warning::Check '${check_name}' failed (exit ${status}); deferred to inline auto-heal job."
  exit 0
fi

exit "$status"
