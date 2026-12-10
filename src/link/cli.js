import { Command } from "commander";
import { PairingDaemon } from "./daemon.js";
import { formatStatus, isPidAlive, readStatus, spawnBackground, stateDir, stopDaemon } from "./proc.js";

export const VERSION = "0.2.0";

const COMMANDS = new Set(["link", "status", "stop"]);

/**
 * The main `tfn` CLI hook runs `tfn-link` with the arguments that followed `link`.
 * `tfn link --key ...` arrives as `--key ...`. `npx` arrives as `link --key ...`.
 * Both shapes run the link command. `status` and `stop` stay themselves.
 */
export function normalizeArgv(argv) {
  if (!argv.length) return argv;
  const head = argv[0];
  if (COMMANDS.has(head)) return argv;
  if (head === "--help" || head === "-h" || head === "--version" || head === "-V") return argv;
  return ["link", ...argv];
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
    .version(VERSION);

  program
    .command("link")
    .description("Pair this machine with Mission Control and run the linker")
    .requiredOption("-k, --key <key>", "Pairing key from Mission Control (tfn_live_...)")
    .option("-u, --relay-url <url>", "Mission Control URL", "https://task-force-null.buenatura.org")
    .option("-t, --toc-url <url>", "Local squad URL", "http://127.0.0.1:8765")
    .option("-d, --debug", "Print heartbeat and order logs")
    .option("-f, --foreground", "Stay in the foreground. The default runs in the background.")
    .action(async (options) => {
      if (handlers.onLink) {
        await handlers.onLink(options);
        return;
      }
      await runLink(options);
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

async function runLink(options) {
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
  console.log(formatStatus(status, alive));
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

export async function run(argv) {
  const program = buildProgram();
  const normalized = normalizeArgv(argv);
  if (normalized.length === 0) {
    program.outputHelp();
    return;
  }
  await program.parseAsync(normalized, { from: "user" });
}
