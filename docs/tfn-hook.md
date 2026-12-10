# Main CLI hook

The linker binary is `tfn-link`. The main Task Force Null CLI in [ValoLoco/task-force-null](https://github.com/ValoLoco/task-force-null) owns the `tfn` command (`scripts/tfn`). This repo does not install a `tfn` binary.

When `tfn-link` is on `PATH`, `tfn link` should hand off to it. When the main CLI is absent, `tfn-link` runs on its own.

## What the hook does

In `scripts/tfn`, `link` hands off to this binary. The pairing key is `TFN_LINK_KEY` or one stdin line. `tfn` refuses `--key`, `-k`, and the `=` / attached forms (exit 2) so the key never reaches argv.

What `tfn` executes:

- `tfn link` and `tfn link [flags...]` run `tfn-link link [flags...]`
- `tfn link status` runs `tfn-link status`
- `tfn link stop` runs `tfn-link stop`
- `tfn link --help`, `-h`, `--version`, and `-V` are forwarded as-is (`tfn-link --help`, and the same for the other three)

`status`, `stop`, `--help`, `-h`, `--version`, and `-V` do not read stdin. A direct `tfn-link link --key <KEY>` still works as a deprecated fallback and prints a warning. The process you start still takes the key from `TFN_LINK_KEY` or stdin. The detached daemon does not inherit `TFN_LINK_KEY`. The parent writes the key as one stdin line, then closes the pipe. The key is not on the child's argv.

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
