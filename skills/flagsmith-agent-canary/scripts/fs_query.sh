#!/usr/bin/env sh
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "usage: fs_query.sh api/v1/<path> [jq-filter]" >&2
  exit 64
fi

endpoint=$1
filter=${2-}
case "$endpoint" in
  api/v1/*) ;;
  *)
    echo "error: expected a Flagsmith API path beginning with api/v1/" >&2
    exit 64
    ;;
esac

if ! command -v flagsmith >/dev/null 2>&1; then
  printf '%s\n' '{"mode":"fail_closed_offline","error":"Flagsmith CLI is unavailable"}' >&2
  exit 2
fi

case "$endpoint" in
  api/v1/flags/*|api/v1/flags)
    if [ -n "$filter" ]; then
      exec flagsmith api "$endpoint" --json --jq "$filter" --sdk --no-input
    fi
    exec flagsmith api "$endpoint" --json --sdk --no-input
    ;;
esac

if [ -n "$filter" ]; then
  exec flagsmith api "$endpoint" --json --jq "$filter" --no-input
fi
exec flagsmith api "$endpoint" --json --no-input
