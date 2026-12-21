import { createRequire } from "module";
import { readFileSync, realpathSync } from "fs";
import path from "path";

const require = createRequire(import.meta.url);

/** Runner release. package.json is the only copy of this string. */
export const RUNNER_VERSION = require("../../package.json").version;

/**
 * Read the linked Task Force Null install's VERSION file.
 * Returns null when the root or the file is missing, or the file is blank.
 */
export function readInstallVersion(root) {
  if (!root) return null;
  try {
    const text = readFileSync(path.join(root, "VERSION"), "utf8").replace(/^\uFEFF/, "").trim();
    return text || null;
  } catch {
    return null;
  }
}

function canonical(file) {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

/**
 * Repo root for a `tfn` binary. Walks parents of `scripts/tfn` (or a symlink
 * to it) until a VERSION file with text in it is found.
 */
export function tfnRootFromCli(cliPath) {
  if (!cliPath) return null;
  let dir = path.dirname(canonical(cliPath));
  for (let i = 0; i < 6; i += 1) {
    const version = readInstallVersion(dir);
    if (version) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
