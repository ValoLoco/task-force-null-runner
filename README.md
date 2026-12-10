# Task Force Null linker

Pair a local squad, or a squad on a Grok Bot box, with [Mission Control](https://task-force-null.buenatura.org). Outbound HTTPS only.

The binary is `tfn-link`. The main `tfn` command stays with [ValoLoco/task-force-null](https://github.com/ValoLoco/task-force-null). When that CLI is installed, `tfn link` runs this linker. When it is absent, `tfn-link` works alone.

## Connect

Copy the pairing key from Mission Control (Settings, Connect Squad). Site keys are `tfn_` plus 24 or 36 hex digits. `tfn-link link` checks `--key` first, then a non-empty `TFN_LINK_KEY`, then one stdin line when stdin is not a terminal.

### Local squad (Linux or macOS)

```bash
npx github:ValoLoco/task-force-null-runner link --key 'tfn_<hex>'
```

Or the environment:

```bash
TFN_LINK_KEY='tfn_<hex>' npx github:ValoLoco/task-force-null-runner link
```

`--key` prints one hint on stderr: `hint: set TFN_LINK_KEY instead of --key; command-line keys are visible in the process list`. The key is not repeated in that line.

Or stdin:

```bash
printf '%s\n' 'tfn_<hex>' | npx github:ValoLoco/task-force-null-runner link
```

Or the site one-liner. `link.sh` accepts `--key`, prints the same hint, and exports it as `TFN_LINK_KEY` so the node argv does not contain the key:

```bash
curl -fsSL https://task-force-null.buenatura.org/link.sh | bash -s -- --key 'tfn_<hex>'
```

Nothing is published to npm. `npx` installs from GitHub. The command returns when Mission Control can show Connected. The linker keeps running in the background.

### Grok Bot box

Same two steps on the headless box (SSH is enough). The linker uses outbound HTTPS only.

```bash
TFN_LINK_KEY='tfn_<hex>' npx github:ValoLoco/task-force-null-runner link
```

Start the local squad first so `http://127.0.0.1:8765/api/chat` answers. On a machine that has the main CLI, the linker runs `tfn toc --web` for you when that port is quiet.

## Status and stop

```bash
tfn-link status
tfn-link stop
```

With the main CLI hook: `tfn link status` and `tfn link stop`.

`tfn-link status` prints `runner_version` (this package's `package.json` version) and `version` (the linked install `VERSION` file, or `null` when that file is missing).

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

`tfn link` runs `tfn-link link`. `tfn` refuses `--key`. Details: [docs/tfn-hook.md](docs/tfn-hook.md).

These are the same command:

```bash
TFN_LINK_KEY='tfn_<hex>' tfn link
TFN_LINK_KEY='tfn_<hex>' tfn-link link
printf '%s\n' 'tfn_<hex>' | tfn-link link
```

`tfn-link link --key <KEY>` is the first key source and prints the hint above. The main `tfn` command may still refuse `--key`; `npx ... link --key <KEY>` is the site one-liner path and keeps working.

## What it does

1. Checks the local squad at `http://127.0.0.1:8765`. Starts `tfn toc --web` only when the main CLI is on `PATH` and nothing is listening.
2. Pushes a heartbeat immediately, then about every 4 seconds, including when local `/api/state` is down. That `POST /api/v1/cloud/squad/push` with `Authorization: Bearer <key>` is what makes the site update `squad_configs`.
3. Pulls orders with `orders?wait=15` (the server hold). If the server rejects `wait` or answers immediately, it falls back to plain polling.
4. After an order, or a poll the server held, the next plain poll waits about half a second. While idle plain polls continue, that gap doubles up to 15 seconds. A successful poll also clears error backoff.
5. Posts each directive to local `/api/chat`, then reports the result to Mission Control.
6. Posts the allowlisted brain files (`brain/*.md`, `brain/playbooks/*.md`, `missions/*/board.md`) to `/api/v1/cloud/squad/brain` once at startup and again a few seconds after one of those files changes. The body is the full set with `prune: true`. Wiki and operator memory stay off that push.
7. Long-polls `/api/v1/cloud/squad/memory?wait=15` and answers each read from the install root. Operator memory is the six `memory/operators/<slug>.md` files. Wiki pages are `wiki/**/*.md`. A missing or disallowed path is `{ "missing": true }`. Errors back off the same way as orders.

Heartbeat body. `version` is the install `VERSION` file, or `null` when it is missing. `state` is left out when the local squad did not answer. `runner_version` is this package's version.

```json
{
  "state": {},
  "timestamp": 0,
  "version": "v0.3.3",
  "runner_version": "0.2.0",
  "heartbeat": true
}
```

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
tfn-link link [--relay-url URL] [--toc-url URL] [--debug] [--foreground]
tfn-link status
tfn-link stop
```

`--foreground` keeps the process in the terminal. The default detaches.

| Variable | Role |
| --- | --- |
| `TFN_LINK_KEY` | Pairing key for the process you start, after `--key` and before stdin. The detached daemon does not inherit it. The parent writes the resolved key on that child's stdin and closes the pipe. The key is not on the child's argv. |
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
