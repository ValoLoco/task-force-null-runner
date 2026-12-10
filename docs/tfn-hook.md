# Main CLI hook

The linker binary is `tfn-link`. The main Task Force Null CLI in [ValoLoco/task-force-null](https://github.com/ValoLoco/task-force-null) owns the `tfn` command (`scripts/tfn`). This repo does not install a `tfn` binary.

When `tfn-link` is on `PATH`, `tfn link` should hand off to it. When the main CLI is absent, `tfn-link` runs on its own.

## What the hook does

In `scripts/tfn`, `link` hands off to this binary. For `tfn-link link`, the key is `--key` first, then a non-empty `TFN_LINK_KEY`, then one stdin line. `tfn` may still refuse `--key`, `-k`, and the `=` / attached forms (exit 2). `npx github:ValoLoco/task-force-null-runner link --key <KEY>` is accepted by this linker.

What `tfn` executes:

- `tfn link` and `tfn link [flags...]` run `tfn-link link [flags...]`
- `tfn link status` runs `tfn-link status`
- `tfn link stop` runs `tfn-link stop`
- `tfn link --help`, `-h`, `--version`, and `-V` are forwarded as-is (`tfn-link --help`, and the same for the other three)

`status`, `stop`, `--help`, `-h`, `--version`, and `-V` do not read stdin. `tfn-link link --key <KEY>` prints `hint: set TFN_LINK_KEY instead of --key; command-line keys are visible in the process list` and does not print a deprecation warning. The detached daemon does not inherit `TFN_LINK_KEY` and does not receive `--key` or the key on argv. The parent writes the resolved key as one stdin line, then closes the pipe.

```bash
*)
  if command -v "tfn-${cmd}" >/dev/null 2>&1; then
    exec "tfn-${cmd}" "$@"
  fi
  err "Unknown command: $cmd"
  usage
  ;;
```

The `link` arm exports the key as `TFN_LINK_KEY` (from the environment, or from one stdin line) and refuses `--key` before exec:

```bash
link)
  # Refuse --key / -k (exit 2). Read stdin only when TFN_LINK_KEY is empty
  # and the subcommand is not status, stop, help, or version.
  case "${1:-}" in
    status|stop|link|--help|-h|--version|-V)
      exec tfn-link "$@"
      ;;
  esac
  exec tfn-link link "$@"
  ;;
```

## Squad startup

The linker checks `http://127.0.0.1:8765` (or `--toc-url`). When `/api/state` and `/api/chat` answer, it leaves the squad alone. That is the Grok Bot box and any TOC that is already up.

When nothing is listening, the linker looks up `tfn` on `PATH`, skips a shim that belongs to this package, and runs `tfn toc --web` with `TFN_NO_BROWSER=1`. When that `tfn` is missing, it stops and prints how to start the squad. It does not open a tunnel.
