#!/usr/bin/env bash
# Site one-liner for Task Force Null linker.
# Host this file at https://task-force-null.buenatura.org/link.sh
#
#   curl -fsSL https://task-force-null.buenatura.org/link.sh | bash -s -- --key tfn_live_xxx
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

Usage: link.sh --key <pairing-key> [options]

Required:
  -k, --key <key>        Pairing key from Mission Control

Options:
  -u, --relay-url <url>  Mission Control URL (default: ${DEFAULT_RELAY})
  -t, --toc-url <url>    Local squad URL (default: ${DEFAULT_TOC})
  -d, --debug            Print heartbeat and order logs
  -f, --foreground       Stay in the foreground
  -h, --help             Show this help

Examples:
  curl -fsSL https://task-force-null.buenatura.org/link.sh | bash -s -- --key tfn_live_xxx
  npx github:ValoLoco/task-force-null-runner link --key tfn_live_xxx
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

if [[ -z "$KEY" ]]; then
  echo "Error: --key is required. Copy it from Mission Control, then paste this command again." >&2
  usage >&2
  exit 1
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

ARGS=(link --key "$KEY" --relay-url "$RELAY_URL" --toc-url "$TOC_URL")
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
