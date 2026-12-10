#!/usr/bin/env bash
# Site one-liner for Task Force Null linker.
# Host this file at https://task-force-null.buenatura.org/link.sh
#
#   curl -fsSL https://task-force-null.buenatura.org/link.sh | bash -s -- --key tfn_<hex>
#   TFN_LINK_KEY=tfn_<hex> ./scripts/link.sh
#
# Linux, macOS, and a headless Grok Bot box. Outbound HTTPS only.
# No npm publish. Uses npx github:ValoLoco/task-force-null-runner when this
# file is piped from the site. A local checkout runs bin/tfn-link.js directly.

set -euo pipefail

DEFAULT_RELAY="https://task-force-null.buenatura.org"
DEFAULT_TOC="http://127.0.0.1:8765"

usage() {
  cat <<EOF
tfn-link: connect a squad to Mission Control

Usage: TFN_LINK_KEY=<key> link.sh [options]
       printf '%s\n' <key> | link.sh [options]
       link.sh --key <key> [options]

The pairing key is --key, then TFN_LINK_KEY, then one stdin line when
stdin is not a terminal. Site keys are tfn_ plus 24 or 36 hex digits.
--key is not forwarded on the node argv. The shell prints a hint and
exports it as TFN_LINK_KEY instead.

Options:
  -k, --key <key>        Pairing key. Wins over TFN_LINK_KEY and stdin.
  -u, --relay-url <url>  Mission Control URL (default: ${DEFAULT_RELAY})
  -t, --toc-url <url>    Local squad URL (default: ${DEFAULT_TOC})
  -d, --debug            Print heartbeat and order logs
  -f, --foreground       Stay in the foreground
  -h, --help             Show this help

Examples:
  TFN_LINK_KEY='tfn_<hex>' npx github:ValoLoco/task-force-null-runner link
  curl -fsSL https://task-force-null.buenatura.org/link.sh | bash -s -- --key 'tfn_<hex>'
EOF
}

KEY=""
RELAY_URL="$DEFAULT_RELAY"
TOC_URL="$DEFAULT_TOC"
DEBUG=false
FOREGROUND=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    -k|--key)
      KEY="${2:-}"
      shift 2
      ;;
    --key=*)
      KEY="${1#*=}"
      shift
      ;;
    -u|--relay-url)
      RELAY_URL="${2:-}"
      shift 2
      ;;
    --relay-url=*)
      RELAY_URL="${1#*=}"
      shift
      ;;
    -t|--toc-url)
      TOC_URL="${2:-}"
      shift 2
      ;;
    --toc-url=*)
      TOC_URL="${1#*=}"
      shift
      ;;
    -d|--debug)
      DEBUG=true
      shift
      ;;
    -f|--foreground)
      FOREGROUND=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

# --key stays off the node argv. It wins over an existing TFN_LINK_KEY.
if [[ -n "$KEY" ]]; then
  KEY="${KEY%"${KEY##*[![:space:]]}"}"
  KEY="${KEY#"${KEY%%[![:space:]]*}"}"
  KEY="${KEY%$'\r'}"
fi
if [[ -n "$KEY" ]]; then
  echo "hint: set TFN_LINK_KEY instead of --key; command-line keys are visible in the process list" >&2
  export TFN_LINK_KEY="$KEY"
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 18 or newer is required." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [[ "$NODE_MAJOR" -lt 18 ]]; then
  echo "Error: Node.js 18 or newer is required (found $(node -v))." >&2
  exit 1
fi

ARGS=(link --relay-url "$RELAY_URL" --toc-url "$TOC_URL")
if [[ "$DEBUG" == true ]]; then
  ARGS+=(--debug)
fi
if [[ "$FOREGROUND" == true ]]; then
  ARGS+=(--foreground)
fi

run_local() {
  local root="$1"
  exec node "$root/bin/tfn-link.js" "${ARGS[@]}"
}

# Piped from the site: BASH_SOURCE is bash or empty, so fall through to npx.
SRC="${BASH_SOURCE[0]:-}"
if [[ -n "$SRC" && "$SRC" != "bash" && -f "$SRC" ]]; then
  ROOT="$(cd "$(dirname "$SRC")/.." && pwd)"
  if [[ -f "$ROOT/bin/tfn-link.js" && -f "$ROOT/package.json" ]]; then
    run_local "$ROOT"
  fi
fi

if [[ -n "${TFN_RUNNER_DIR:-}" && -f "${TFN_RUNNER_DIR}/bin/tfn-link.js" ]]; then
  run_local "$TFN_RUNNER_DIR"
fi

if ! command -v npx >/dev/null 2>&1; then
  echo "Error: npx is required. It ships with Node.js 18+." >&2
  exit 1
fi

exec npx --yes github:ValoLoco/task-force-null-runner "${ARGS[@]}"
