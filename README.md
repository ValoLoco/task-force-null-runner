# Task Force Null linker

Pair a local squad, or a squad on a Grok Bot box, with [Mission Control](https://task-force-null.buenatura.org). Outbound HTTPS only.

The binary is `tfn-link`. The main `tfn` command stays with [ValoLoco/task-force-null](https://github.com/ValoLoco/task-force-null). When that CLI is installed, `tfn link` runs this linker. When it is absent, `tfn-link` works alone.

## Connect

Copy the pairing key from Mission Control (Settings, Connect Squad). Paste one command.

### Local squad (Linux or macOS)

```bash
npx github:ValoLoco/task-force-null-runner link --key tfn_live_xxxxxxxxxxxxxxxxxxxx
```

Or the site one-liner:

```bash
curl -fsSL https://task-force-null.buenatura.org/link.sh | bash -s -- --key tfn_live_xxxxxxxxxxxxxxxxxxxx
```

Nothing is published to npm. `npx` installs from GitHub. The command returns when Mission Control can show Connected. The linker keeps running in the background.

### Grok Bot box

Same two steps on the headless box (SSH is enough). The linker uses outbound HTTPS only.

```bash
npx github:ValoLoco/task-force-null-runner link --key tfn_live_xxxxxxxxxxxxxxxxxxxx
```

Start the local squad first so `http://127.0.0.1:8765/api/chat` answers. On a machine that has the main CLI, the linker runs `tfn toc --web` for you when that port is quiet.

## Status and stop

```bash
tfn-link status
tfn-link stop
```

With the main CLI hook: `tfn link status` and `tfn link stop`.

Logs and the pid live in `~/.tfn-link/`. The status file stores the relay URL and the last heartbeat. It does not store the pairing key.

## Main CLI hook

`scripts/tfn` in ValoLoco/task-force-null should dispatch unknown commands to `tfn-<name>` on `PATH`, the same way git runs `git-foo`.

```bash
*)
  if command -v "tfn-${cmd}" >/dev/null 2>&1; then
    exec "tfn-${cmd}" "$@"
  fi
  err "Unknown command: $cmd"
  usage
  ;;
```

`tfn link --key <KEY>` runs `tfn-link --key <KEY>`. Details and a `link` arm with an install hint: [docs/tfn-hook.md](docs/tfn-hook.md).

These are the same command:

```bash
tfn link --key tfn_live_xxx
tfn-link --key tfn_live_xxx
tfn-link link --key tfn_live_xxx
npx github:ValoLoco/task-force-null-runner link --key tfn_live_xxx
```

## What it does

1. Checks the local squad at `http://127.0.0.1:8765`. Starts `tfn toc --web` only when the main CLI is on `PATH` and nothing is listening.
2. Pushes a heartbeat immediately, then about every 4 seconds, so the site can show Connected within seconds.
3. Pulls orders. Sends `?wait=` when the server holds the request. If the server rejects `wait` or answers immediately, it falls back to plain polling.
4. After an order, polls again quickly (about half a second). While idle, the gap doubles up to 15 seconds.
5. Posts each directive to local `/api/chat`, then reports the result to Mission Control.

```
squad on this machine  --HTTPS outbound-->  task-force-null.buenatura.org
   /api/state  /api/chat                     heartbeat, orders, results
```

## Errors

| What you see | What to do |
| --- | --- |
| Pairing key was rejected (HTTP 401 or 403) | Copy a new key from Mission Control and run the command again. |
| Mission Control is unreachable | Check outbound HTTPS and the relay host. |
| Local squad chat is not running at `.../api/chat` | Start TOC (`tfn toc --web`) or the Grok Bot, or pass `--toc-url`. |
| Task Force Null CLI was not found | Install [task-force-null](https://github.com/ValoLoco/task-force-null), or start the squad yourself. |

## Commands

```bash
tfn-link link --key <key> [--relay-url URL] [--toc-url URL] [--debug] [--foreground]
tfn-link status
tfn-link stop
```

`--foreground` keeps the process in the terminal. The default detaches.

| Variable | Role |
| --- | --- |
| `TFN_LINK_HOME` | Pid, status, and log directory. Default `~/.tfn-link`. |
| `TFN_RUNNER_DIR` | Checkout used by `scripts/link.sh` instead of `npx`. |
| `TFN_NO_BROWSER` | Set to `1` when this linker starts `tfn toc --web`. |

## Development

```bash
npm install
npm test
node bin/tfn-link.js --help
```

## Related

- [task-force-null](https://github.com/ValoLoco/task-force-null): main CLI and local squad
- [task-force-mission-control](https://github.com/ValoLoco/task-force-mission-control): dashboard and relay
- [tfn-grok-bot](https://github.com/ValoLoco/tfn-grok-bot): Grok-backed squad

MIT
