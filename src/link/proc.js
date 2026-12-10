import { spawn } from "child_process";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "fs";
import { homedir } from "os";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function stateDir(env = process.env) {
  return env.TFN_LINK_HOME || path.join(homedir(), ".tfn-link");
}

export function statusPath(dir = stateDir()) {
  return path.join(dir, "status.json");
}

export function logPath(dir = stateDir()) {
  return path.join(dir, "daemon.log");
}

export function binPath() {
  return path.join(__dirname, "../../bin/tfn-link.js");
}

export function readStatus(dir = stateDir()) {
  try {
    const raw = readFileSync(statusPath(dir), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function writeStatus(dir, patch) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const current = readStatus(dir) || {};
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  const file = statusPath(dir);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  return next;
}

export function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function formatStatus(status, alive, versions = {}) {
  const runner = versions.runnerVersion || status?.runnerVersion || "";
  const install =
    versions.installVersion !== undefined ? versions.installVersion : (status?.version ?? null);
  const versionLines = [
    `runner_version: ${runner}`,
    `version: ${install == null || install === "" ? "null" : install}`,
  ];
  if (!status || !alive) {
    const head =
      status?.phase === "error" && status.lastError
        ? `tfn-link: stopped\n${status.lastError}`
        : "tfn-link: stopped";
    return [head, ...versionLines].join("\n");
  }
  const lines = [
    "tfn-link: running",
    `pid: ${status.pid}`,
    `relay: ${status.relayUrl || ""}`,
    `toc: ${status.tocUrl || ""}`,
    `connected: ${status.connected ? "yes" : "no"}`,
    ...versionLines,
  ];
  if (status.lastHeartbeatAt) {
    const age = Math.max(0, Math.round((Date.now() - Date.parse(status.lastHeartbeatAt)) / 1000));
    lines.push(`heartbeat: ${age}s ago`);
  }
  if (status.lastError) lines.push(`last error: ${status.lastError}`);
  lines.push(`log: ${status.log || ""}`);
  return lines.join("\n");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tail(file, lines = 20) {
  try {
    const text = readFileSync(file, "utf8").trim();
    if (!text) return "";
    return text.split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

export function linkChildArgs(options) {
  const args = ["--relay-url", options.relayUrl, "--toc-url", options.tocUrl];
  if (options.debug) args.push("--debug");
  return args;
}

/**
 * Child environment. The pairing key is not copied. The parent writes it on
 * the child's stdin instead, so it does not show up in /proc/<pid>/environ.
 */
export function linkChildEnv(env = process.env, dir = stateDir(env)) {
  const childEnv = { ...env, TFN_LINK_HOME: dir };
  delete childEnv.TFN_LINK_KEY;
  return childEnv;
}

/** One stdin line for the detached child, then close the pipe. */
export function writeChildKey(stdin, key) {
  if (!stdin || typeof stdin.write !== "function") return;
  const line = String(key ?? "").replace(/[\r\n]/g, "");
  stdin.write(`${line}\n`);
  if (typeof stdin.end === "function") stdin.end();
}

/**
 * Start the linker in the background and wait until the first heartbeat
 * succeeds or the child reports an error.
 */
export async function spawnBackground({ options, env = process.env, waitMs = 40_000, spawnImpl = spawn } = {}) {
  const dir = stateDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const existing = readStatus(dir);
  if (
    existing &&
    isPidAlive(existing.pid) &&
    (existing.phase === "connected" || existing.phase === "starting")
  ) {
    return { already: true, status: existing };
  }

  const logFile = logPath(dir);
  const fd = openSync(logFile, "a", 0o600);
  const child = spawnImpl(process.execPath, [binPath(), "link", "--foreground", ...linkChildArgs(options)], {
    detached: true,
    stdio: ["pipe", fd, fd],
    env: linkChildEnv(env, dir),
  });
  writeChildKey(child.stdin, options && options.key);
  child.unref();
  closeSync(fd);

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const status = readStatus(dir);
    if (status && status.pid === child.pid && status.phase === "connected") {
      return { already: false, status };
    }
    if (status && status.pid === child.pid && status.phase === "error") {
      const error = new Error(status.lastError || "Link failed.");
      error.exitCode = 1;
      throw error;
    }
    if (!isPidAlive(child.pid)) {
      const logged = tail(logFile);
      const error = new Error(logged || "The linker exited before it connected.");
      error.exitCode = 1;
      throw error;
    }
    await sleep(150);
  }

  const status = readStatus(dir);
  return { already: false, status, pending: true };
}

export function stopDaemon(env = process.env) {
  const dir = stateDir(env);
  const status = readStatus(dir);
  if (!status || !isPidAlive(status.pid)) {
    return { stopped: false, status };
  }
  try {
    process.kill(status.pid, "SIGTERM");
  } catch (error) {
    const wrapped = new Error(`Could not stop tfn-link (pid ${status.pid}): ${error.message}`);
    wrapped.exitCode = 1;
    throw wrapped;
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && isPidAlive(status.pid)) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  if (isPidAlive(status.pid)) {
    try {
      process.kill(status.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  if (status.tocPid && status.spawnedToc && isPidAlive(status.tocPid)) {
    try {
      process.kill(status.tocPid, "SIGTERM");
    } catch {
      // The squad process may already have exited.
    }
  }
  writeStatus(dir, { phase: "stopped", connected: false });
  return { stopped: true, status };
}
