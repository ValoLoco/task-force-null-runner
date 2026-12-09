# Task Force Null Runner

Local squad pairing daemon and `tfn link` CLI for [Task Force Null Mission Control](https://github.com/ValoLoco/task-force-mission-control).

Connect your local TFN squad to Mission Control in **10 seconds** — no tunnels, no port forwarding, no DNS configuration.

## Quick Start

### Option 1: Global Install (Recommended)

```bash
npm install -g task-force-null-runner
tfn link --key tfn_live_xxxxxxxxxxxxxxxxxxxx
```

### Option 2: Zero-Install Fallback

```bash
curl -fsSL https://task-force-null.buenatura.org/link.sh | bash -s -- --key tfn_live_xxxxxxxxxxxxxxxxxxxx
```

### Option 3: Local Development

```bash
git clone https://github.com/ValoLoco/task-force-null-runner.git
cd task-force-null-runner
npm install
node bin/tfn.js link --key tfn_live_xxxxxxxxxxxxxxxxxxxx
```

## How It Works

```
┌─────────────────────┐     HTTPS (outbound)      ┌──────────────────────┐
│   Your Local Squad  │ ────────────────────────► │  Mission Control     │
│                     │                            │  (task-force-null.   │
│  • TOC on :8765     │ ◄──────────────────────── │   buenatura.org)     │
│  • 3s polling       │   Orders + Results         │                      │
└─────────────────────┘                            └──────────────────────┘
```

1. **Auto-starts TOC** — Checks `http://127.0.0.1:8765`; runs `tfn toc --web` if needed
2. **Pushes state** — Every 3s: `GET /api/state` → `POST /api/v1/cloud/squad/push`
3. **Pulls orders** — `GET /api/v1/cloud/squad/orders` → executes via local `POST /api/chat`
4. **Reports results** — `POST /api/v1/cloud/squad/orders/:id/result`

## CLI Reference

```bash
tfn link --key <key> [options]

Options:
  -k, --key <key>           Pairing key from Mission Control (required)
  -u, --relay-url <url>     Mission Control URL (default: https://task-force-null.buenatura.org)
  -t, --toc-url <url>       Local TOC URL (default: http://127.0.0.1:8765)
  -d, --debug               Enable debug logging
  -h, --help                Show help
```

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `TFN_RUNNER_DIR` | Installation directory for zero-install mode | `~/.tfn-runner` |

## Architecture

### PairingDaemon (`src/link/daemon.js`)

Core class handling the 3-second polling loop:

- **TOC Management** — Auto-starts/monitors local TOC process
- **State Push** — Serializes full TOC state to relay with Bearer auth
- **Order Polling** — Long-polls for pending directives with acknowledgment
- **Order Execution** — Forwards to local TOC `/api/chat`, captures response
- **Result Callback** — Reports execution status back to relay
- **Resilience** — Exponential backoff reconnect, graceful SIGINT/SIGTERM

### Security

- **Pairing Key Auth** — All relay endpoints require `Authorization: Bearer tfn_live_...`
- **No Secrets in Browser** — API keys never leave your machine
- **Outbound Only** — No inbound ports, no Cloudflare tunnels, no ngrok

## Deployment

### Mission Control Setup

1. Go to Mission Control → Settings → **Connect Squad** → **1-Click Local Squad**
2. Copy your `tfn link --key tfn_live_...` command
3. Run it on any machine with your TFN squad

### Grok Bot (Cloud)

For headless Grok-powered squads, see [`tfn-grok-bot`](https://github.com/ValoLoco/tfn-grok-bot).

## Development

```bash
# Install deps
npm install

# Run tests
npm test

# Lint
npm run lint

# Manual test
node bin/tfn.js link --help
```

## Related Repos

- [task-force-mission-control](https://github.com/ValoLoco/task-force-mission-control) — Web dashboard & relay API
- [tfn-grok-bot](https://github.com/ValoLoco/tfn-grok-bot) — Standalone Grok bot runner
- [task-force-null](https://github.com/ValoLoco/task-force-null) — Core TFN framework

## License

MIT — See [LICENSE](LICENSE) for details.