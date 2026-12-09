#!/usr/bin/env bash
# TFN Link - Zero-install fallback for `tfn link`
# Usage: curl -fsSL https://task-force-null.buenatura.org/link.sh | bash -s -- --key tfn_live_xxx [--relay-url ...] [--toc-url ...] [--debug]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUNNER_DIR="${TFN_RUNNER_DIR:-$HOME/.tfn-runner}"
REPO_URL="https://github.com/ValoLoco/task-force-null-runner.git"
BRANCH="main"

usage() {
  cat <<EOF
TFN Link - Connect local squad to Mission Control

Usage: $0 --key <pairing-key> [options]

Required:
  -k, --key <key>        Pairing key from Mission Control (tfn_live_...)

Options:
  -u, --relay-url <url>  Mission Control relay URL (default: https://task-force-null.buenatura.org)
  -t, --toc-url <url>    Local TOC base URL (default: http://127.0.0.1:8765)
  -d, --debug            Enable debug logging
  -h, --help             Show this help
  --no-install           Skip runner installation (assume already installed)
  --version              Show version

Examples:
  $0 --key tfn_live_abc123
  $0 --key tfn_live_abc123 --relay-url https://my-mc.example.com
  curl -fsSL https://task-force-null.buenatura.org/link.sh | bash -s -- --key tfn_live_abc123
EOF
}

KEY=""
RELAY_URL="https://task-force-null.buenatura.org"
TOC_URL="http://127.0.0.1:8765"
DEBUG=""
NO_INSTALL=false

while [[ $# -gt 0 ]]; do
  case $1 in
    -k|--key)
      KEY="$2"
      shift 2
      ;;
    -u|--relay-url)
      RELAY_URL="$2"
      shift 2
      ;;
    -t|--toc-url)
      TOC_URL="$2"
      shift 2
      ;;
    -d|--debug)
      DEBUG="--debug"
      shift
      ;;
    --no-install)
      NO_INSTALL=true
      shift
      ;;
    --version)
      echo "tfn-link.sh 0.1.0"
      exit 0
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ -z "$KEY" ]]; then
  echo "Error: --key is required" >&2
  usage
  exit 1
fi

if [[ ! "$KEY" =~ ^tfn_[a-zA-Z0-9]+$ ]]; then
  echo "Warning: pairing key should start with 'tfn_'" >&2
fi

install_runner() {
  if [[ "$NO_INSTALL" == "true" ]]; then
    return 0
  fi

  echo "Installing tfn-runner to $RUNNER_DIR..."
  mkdir -p "$RUNNER_DIR"

  if [[ -d "$RUNNER_DIR/.git" ]]; then
    echo "Updating existing installation..."
    git -C "$RUNNER_DIR" fetch origin
    git -C "$RUNNER_DIR" reset --hard "origin/$BRANCH"
  else
    git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$RUNNER_DIR"
  fi

  echo "Installing dependencies..."
  (cd "$RUNNER_DIR" && npm ci --production --silent)
}

run_link() {
  local cmd=("node" "$RUNNER_DIR/bin/tfn.js" "link" "--key" "$KEY" "--relay-url" "$RELAY_URL" "--toc-url" "$TOC_URL")
  [[ -n "$DEBUG" ]] && cmd+=("--debug")

  echo "Starting TFN link daemon..."
  echo "  Pairing key: $KEY"
  echo "  Relay URL: $RELAY_URL"
  echo "  TOC URL: $TOC_URL"
  [[ -n "$DEBUG" ]] && echo "  Debug: enabled"

  exec "${cmd[@]}"
}

main() {
  # Check for Node.js
  if ! command -v node >/dev/null 2>&1; then
    echo "Error: Node.js is required but not installed" >&2
    echo "Install from https://nodejs.org/ or use 'tfn link' if tfn-runner is already installed globally" >&2
    exit 1
  fi

  # Check for npm
  if ! command -v npm >/dev/null 2>&1; then
    echo "Error: npm is required but not installed" >&2
    exit 1
  fi

  install_runner
  run_link
}

main "$@"