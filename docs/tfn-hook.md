# Main CLI hook

The linker binary is `tfn-link`. The main Task Force Null CLI in [ValoLoco/task-force-null](https://github.com/ValoLoco/task-force-null) owns the `tfn` command (`scripts/tfn`). This repo does not install a `tfn` binary.

When `tfn-link` is on `PATH`, `tfn link` should hand off to it. When the main CLI is absent, `tfn-link` runs on its own.

## What the hook does

In `scripts/tfn`, replace the unknown-command branch with a git-style dispatch. `tfn link --key <KEY>` executes `tfn-link --key <KEY>`. The word `link` is the command name. The linker also accepts `tfn-link link --key <KEY>`, which is what `npx github:ValoLoco/task-force-null-runner` passes through.

```bash
*)
  if command -v "tfn-${cmd}" >/dev/null 2>&1; then
    exec "tfn-${cmd}" "$@"
  fi
  err "Unknown command: $cmd"
  usage
  ;;
```

A `link` arm with a clearer install hint:

```bash
link)
  if command -v tfn-link >/dev/null 2>&1; then
    exec tfn-link "$@"
  fi
  err "tfn-link is not on PATH."
  printf 'Run: npx github:ValoLoco/task-force-null-runner link --key <KEY>\n' >&2
  exit 127
  ;;
```

`tfn link status` and `tfn link stop` become `tfn-link status` and `tfn-link stop`.

## Squad startup

The linker checks `http://127.0.0.1:8765` (or `--toc-url`). When `/api/state` and `/api/chat` answer, it leaves the squad alone. That is the Grok Bot box and any TOC that is already up.

When nothing is listening, the linker looks up `tfn` on `PATH`, skips a shim that belongs to this package, and runs `tfn toc --web` with `TFN_NO_BROWSER=1`. When that `tfn` is missing, it stops and prints how to start the squad. It does not open a tunnel.
