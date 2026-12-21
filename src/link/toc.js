import { spawn, execFileSync } from "child_process";
import { existsSync, readFileSync, realpathSync, accessSync, constants } from "fs";
import path from "path";
import {
  PairingError,
  chatDownMessage,
  tocMissingMessage,
  tocStartFailedMessage,
  tocTimeoutMessage,
} from "./errors.js";

function safeRealpath(file) {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
}

function readHead(file) {
  try {
    return readFileSync(file, "utf8").slice(0, 4000);
  } catch {
    return "";
  }
}

/**
 * Locate the main Task Force Null CLI (`tfn` from ValoLoco/task-force-null).
 * Skips this linker if an old install still exposes a `tfn` shim.
 * Returns an absolute path, or null when the main CLI is absent.
 */
export function findMainCli({
  env = process.env,
  execFile = execFileSync,
  selfPath = process.argv[1],
} = {}) {
  const selfReal = safeRealpath(selfPath);
  const dirs = String(env.PATH || "")
    .split(path.delimiter)
    .filter(Boolean);

  for (const dir of dirs) {
    const candidate = path.join(dir, "tfn");
    if (!existsSync(candidate)) continue;
    try {
      accessSync(candidate, constants.X_OK);
    } catch {
      continue;
    }
    const real = safeRealpath(candidate);
    if (selfReal && real === selfReal) continue;

    const head = readHead(candidate);
    if (/task-force-null-runner|tfn-link|bin\/tfn-link/.test(head)) continue;
    if (/Task Force Null/.test(head) && /toc/.test(head)) return candidate;

    try {
      const out = execFile(candidate, ["version"], {
        encoding: "utf8",
        timeout: 4000,
        env,
      });
      const text = String(out || "");
      if (/task-force-null/.test(text) && !/task-force-null-runner/.test(text)) {
        return candidate;
      }
    } catch {
      // Not the main CLI.
    }
  }
  return null;
}

async function probe(url, fetchImpl, timeoutMs) {
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    return { up: true, status: response.status };
  } catch (error) {
    return { up: false, error };
  }
}

function chatIsUp(probeResult) {
  if (!probeResult.up) return false;
  return probeResult.status !== 404;
}

/**
 * Make sure a local squad is answering.
 * When state and chat are already up, leave them alone (Grok Bot box, or TOC already started).
 * When they are down and the main `tfn` CLI is on PATH, run `tfn toc --web`.
 * When the CLI is missing, fail with a message the operator can act on.
 */
export async function ensureLocalSquad({
  tocUrl,
  fetchImpl = globalThis.fetch,
  findCli = () => findMainCli(),
  spawnImpl = spawn,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = 30,
  log = () => {},
} = {}) {
  const base = String(tocUrl || "").replace(/\/$/, "");
  const stateUrl = `${base}/api/state`;
  const chatUrl = `${base}/api/chat`;

  const state = await probe(stateUrl, fetchImpl, 2000);
  if (state.up && state.status === 200) {
    const chat = await probe(chatUrl, fetchImpl, 2000);
    if (!chatIsUp(chat)) {
      throw new PairingError("chat_down", chatDownMessage(base));
    }
    return { spawned: false, child: null };
  }

  const cli = findCli();
  if (!cli) {
    throw new PairingError("toc_down", tocMissingMessage(base));
  }

  log(`Starting local squad: ${cli} toc --web`);
  let child;
  try {
    child = spawnImpl(cli, ["toc", "--web"], {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, TFN_NO_BROWSER: "1" },
    });
  } catch (error) {
    throw new PairingError("toc_down", tocStartFailedMessage(error.message));
  }
  if (child && typeof child.unref === "function") child.unref();

  for (let i = 0; i < attempts; i += 1) {
    const nextState = await probe(stateUrl, fetchImpl, 1000);
    if (nextState.up && nextState.status === 200) {
      const chat = await probe(chatUrl, fetchImpl, 1000);
      if (chatIsUp(chat)) return { spawned: true, child };
      throw new PairingError("chat_down", chatDownMessage(base));
    }
    await sleep(1000);
  }

  throw new PairingError("toc_down", tocTimeoutMessage(base, attempts));
}
