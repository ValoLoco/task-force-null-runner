import { Command } from "commander";
import { PairingDaemon } from "./daemon.js";
import { resolvePairingKey } from "./key.js";
import { formatStatus, isPidAlive, readStatus, spawnBackground, stateDir, stopDaemon } from "./proc.js";
import { findMainCli } from "./toc.js";
import { RUNNER_VERSION, readInstallVersion, tfnRootFromCli } from "./version.js";

export { RUNNER_VERSION };

const COMMANDS = new Set(["link", "status", "stop"]);
const NO_KEY_FLAGS = new Set(["--help", "-h", "--version", "-V"]);

/**
 * The main `tfn` CLI runs `tfn-link link [flags...]`.
 * `tfn link status` and `tfn link stop` arrive as `status` and `stop`.
 * `--help`, `-h`, `--version`, and `-V` are forwarded as-is.
 * A direct `tfn-link --key ...` still selects link. That flag is deprecated.
 */
export function normalizeArgv(argv) {
  if (!argv.length) return argv;
  const head = argv[0];
  if (COMMANDS.has(head)) return argv;
  if (NO_KEY_FLAGS.has(head)) return argv;
  return ["link", ...argv];
}

/**
 * status, stop, help, and version never read stdin. link --help does not either.
 */
export function invocationSkipsKey(argv) {
  const args = normalizeArgv(argv);
  if (!args.length) return true;
  if (NO_KEY_FLAGS.has(args[0]) || args[0] === "status" || args[0] === "stop") return true;
  if (args[0] === "link" && args.some((arg) => arg === "--help" || arg === "-h")) return true;
  return false;
}

export function buildProgram(handlers = {}, { overrideExit = false } = {}) {
  const program = new Command();
  if (overrideExit) {
    program.exitOverride();
    program.configureOutput({ writeOut() {}, writeErr() {} });
  }
  program
    .name("tfn-link")
    .description("Link a local or Grok Bot squad to Task Force Null Mission Control")
    .version(RUNNER_VERSION);

  program
    .command("link")
    .description("Pair this machine with Mission Control. The key comes from TFN_LINK_KEY or stdin.")
    .option(
      "-k, --key <key>",
      "Deprecated. Pairing key on the command line. Prefer TFN_LINK_KEY or stdin. Site keys are tfn_ plus 24 or 36 hex digits."
    )
    .option("-u, --relay-url <url>", "Mission Control URL", "https://task-force-null.buenatura.org")
    .option("-t, --toc-url <url>", "Local squad URL", "http://127.0.0.1:8765")
    .option("-d, --debug", "Print heartbeat and order logs")
    .option("-f, --foreground", "Stay in the foreground. The default runs in the background.")
    .action(async (options) => {
      if (handlers.onLink) {
        await handlers.onLink(options);
        return;
      }
      await startLink(await withResolvedKey(options));
    });

  program
    .command("status")
    .description("Show whether the linker is running")
    .action(async () => {
      if (handlers.onStatus) {
        await handlers.onStatus();
        return;
      }
      runStatus();
    });

  program
    .command("stop")
    .description("Stop the background linker")
    .action(async () => {
      if (handlers.onStop) {
        await handlers.onStop();
        return;
      }
      runStop();
    });

  return program;
}

export function parseArgs(argv) {
  const result = { command: null, options: null };
  const program = buildProgram(
    {
      onLink(options) {
        result.command = "link";
        result.options = { ...options };
      },
      onStatus() {
        result.command = "status";
        result.options = null;
      },
      onStop() {
        result.command = "stop";
        result.options = null;
      },
    },
    { overrideExit: true }
  );
  program.parse(normalizeArgv(argv), { from: "user" });
  return result;
}

async function withResolvedKey(options, deps = {}) {
  const resolved = await resolvePairingKey({
    optionKey: options.key,
    env: deps.env ?? process.env,
    stdin: deps.stdin ?? process.stdin,
    readStdin: deps.readStdin,
    warn: deps.warn,
  });
  return { ...options, key: resolved.key, keySource: resolved.source };
}

async function startLink(options) {
  if (options.foreground || process.env.TFN_LINK_FOREGROUND === "1") {
    const daemon = new PairingDaemon({
      pairingKey: options.key,
      relayUrl: options.relayUrl,
      tocUrl: options.tocUrl,
      debug: Boolean(options.debug),
      homeDir: process.env.TFN_LINK_HOME || stateDir(),
    });
    await daemon.startForeground();
    return;
  }

  console.log("Linking squad to Mission Control...");
  const started = await spawnBackground({ options });
  if (started.already) {
    console.log(`tfn-link is already running (pid ${started.status.pid}).`);
    console.log("Status: tfn-link status");
    console.log("Stop: tfn-link stop");
    return;
  }
  if (started.pending) {
    console.log("Linker is still starting. Check: tfn-link status");
    return;
  }
  console.log("Linked.");
  console.log("Mission Control should show Connected.");
  console.log("Status: tfn-link status");
  console.log("Stop: tfn-link stop");
}

function runStatus() {
  const dir = stateDir();
  const status = readStatus(dir);
  const alive = Boolean(status && isPidAlive(status.pid) && status.phase !== "stopped");
  let lookedUp = null;
  try {
    lookedUp = readInstallVersion(tfnRootFromCli(findMainCli()));
  } catch {
    lookedUp = null;
  }
  const installVersion = lookedUp != null ? lookedUp : (status?.version ?? null);
  console.log(
    formatStatus(status, alive, {
      runnerVersion: RUNNER_VERSION,
      installVersion,
    })
  );
  if (!alive && status?.phase === "error") process.exitCode = 1;
}

function runStop() {
  const result = stopDaemon();
  if (!result.stopped) {
    console.log("tfn-link: stopped");
    return;
  }
  console.log(`tfn-link: stopped (pid ${result.status.pid})`);
}

export async function run(argv, deps = {}) {
  const program = buildProgram({
    async onLink(options) {
      const linked = await withResolvedKey(options, deps);
      if (deps.onLink) {
        await deps.onLink(linked);
        return;
      }
      await startLink(linked);
    },
    onStatus() {
      if (deps.onStatus) return deps.onStatus();
      return runStatus();
    },
    onStop() {
      if (deps.onStop) return deps.onStop();
      return runStop();
    },
  });
  const normalized = normalizeArgv(argv);
  if (normalized.length === 0) {
    program.outputHelp();
    return;
  }
  await program.parseAsync(normalized, { from: "user" });
}
