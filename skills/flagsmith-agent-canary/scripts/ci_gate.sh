#!/usr/bin/env sh
set -eu

if [ "$#" -ne 1 ]; then
  echo "usage: ci_gate.sh <required-enabled-feature>" >&2
  exit 64
fi

if ! command -v flagsmith >/dev/null 2>&1; then
  echo "FAIL CLOSED: Flagsmith CLI is unavailable; CI gate did not run." >&2
  exit 2
fi

if [ -z "${FLAGSMITH_ENVIRONMENT_KEY:-}" ] && [ -z "${FLAGSMITH_ENVIRONMENT:-}" ]; then
  echo "FAIL CLOSED: configure a Flagsmith environment; CI gate did not run." >&2
  exit 2
fi

exec flagsmith eval "$1" --test --json --no-input
