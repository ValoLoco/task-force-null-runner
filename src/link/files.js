import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "fs";
import path from "path";

/** Wait this long after a watched brain file changes before posting the full set. */
export const BRAIN_DEBOUNCE_MS = 3_000;

/** Site rejects the whole brain push above these limits. */
export const MAX_BRAIN_FILES = 100;
export const MAX_FILE_CHARS = 200_000;

/** The six operator memory files. Nothing else under memory/ is sent. */
export const OPERATOR_SLUGS = ["command", "lead", "recon", "builder", "medic-qa", "comms"];

// Same allowlists as the site. A looser glob would make the site reject the push.
const DOC = /^brain\/[a-z0-9][a-z0-9._-]*\.md$/;
const PLAYBOOK = /^brain\/playbooks\/[a-z0-9][a-z0-9._-]*\.md$/;
const BOARD = /^missions\/[a-z0-9][a-z0-9._-]*\/board\.md$/;
const OPERATOR = /^memory\/operators\/(command|lead|recon|builder|medic-qa|comms)\.md$/;
const WIKI = /^wiki\/[a-z0-9][a-z0-9._/-]*\.md$/;

export function operatorMemoryPath(slug) {
  return `memory/operators/${slug}.md`;
}

/** Relative path the site will accept. Rejects `..`, absolute paths, and `//`. */
export function isSafeRelative(rel) {
  return (
    typeof rel === "string" &&
    rel.length > 0 &&
    rel.length <= 240 &&
    !path.isAbsolute(rel) &&
    !rel.startsWith("/") &&
    !rel.includes("\\") &&
    !rel.includes("..") &&
    !rel.includes("//") &&
    !rel.includes("\0")
  );
}

/** Doctrine, playbooks, and mission boards. Wiki and memory never match. */
export function isBrainPath(rel) {
  return isSafeRelative(rel) && (DOC.test(rel) || PLAYBOOK.test(rel) || BOARD.test(rel));
}

export function isOperatorMemoryPath(rel) {
  return isSafeRelative(rel) && OPERATOR.test(rel);
}

/** Wiki markdown, using the site regex (lowercase, no dotdot). */
export function isWikiPath(rel) {
  return isSafeRelative(rel) && WIKI.test(rel);
}

export function wikiLabel(rel) {
  const base = path.posix.basename(rel, ".md").replace(/[-_]+/g, " ").trim();
  const label = base ? base.charAt(0).toUpperCase() + base.slice(1) : rel;
  return label.slice(0, 120);
}

/**
 * Absolute path for `rel` under `root`, or null when the path is unsafe or
 * escapes the install root (including through a symlink).
 */
export function resolveInside(root, rel) {
  if (!root || !isSafeRelative(rel)) return null;
  let rootReal;
  try {
    rootReal = realpathSync(root);
  } catch {
    return null;
  }
  const target = path.resolve(rootReal, rel);
  const relTo = path.relative(rootReal, target);
  if (!relTo || relTo.startsWith("..") || path.isAbsolute(relTo)) return null;
  return target;
}

/** File text, or null when it is missing, not a file, or not inside `root`. */
export function readTextInside(root, rel) {
  const target = resolveInside(root, rel);
  if (!target) return null;
  let rootReal;
  try {
    rootReal = realpathSync(root);
    const listed = lstatSync(target);
    if (!listed.isFile() && !listed.isSymbolicLink()) return null;
    const real = realpathSync(target);
    const relReal = path.relative(rootReal, real);
    if (!relReal || relReal.startsWith("..") || path.isAbsolute(relReal)) return null;
    const file = statSync(real);
    if (!file.isFile()) return null;
    return readFileSync(real, "utf8");
  } catch {
    return null;
  }
}

function addBrainFile(root, rel, files) {
  if (!isBrainPath(rel) || files.length >= MAX_BRAIN_FILES) return;
  const content = readTextInside(root, rel);
  if (content == null || content.length > MAX_FILE_CHARS) return;
  files.push({ path: rel, content });
}

/** Every allowlisted brain file under the install root. Never wiki or memory. */
export function collectBrainFiles(root) {
  if (!root) return [];
  const files = [];
  let brainEntries = [];
  try {
    brainEntries = readdirSync(path.join(root, "brain"), { withFileTypes: true });
  } catch {
    brainEntries = [];
  }
  for (const entry of brainEntries) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    addBrainFile(root, `brain/${entry.name}`, files);
  }
  try {
    const playbooks = readdirSync(path.join(root, "brain", "playbooks"), { withFileTypes: true });
    for (const entry of playbooks) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      addBrainFile(root, `brain/playbooks/${entry.name}`, files);
    }
  } catch {
    // No playbooks directory.
  }
  try {
    const missions = readdirSync(path.join(root, "missions"), { withFileTypes: true });
    for (const entry of missions) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      addBrainFile(root, `missions/${entry.name}/board.md`, files);
    }
  } catch {
    // No missions directory.
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

function walkFiles(dir, visit) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.includes("..")) continue;
    const abs = path.join(dir, entry.name);
    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      try {
        const st = statSync(abs);
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch {
        continue;
      }
    }
    if (isDir) walkFiles(abs, visit);
    else if (isFile) visit(abs);
  }
}

export function listWikiEntries(root) {
  if (!root) return [];
  const entries = [];
  walkFiles(path.join(root, "wiki"), (abs) => {
    const rel = path.relative(root, abs).split(path.sep).join("/");
    if (!isWikiPath(rel)) return;
    if (readTextInside(root, rel) == null) return;
    entries.push({ path: rel, label: wikiLabel(rel) });
  });
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return entries.slice(0, 200);
}

export function listOperatorEntries(root) {
  if (!root) return [];
  const entries = [];
  for (const slug of OPERATOR_SLUGS) {
    const rel = operatorMemoryPath(slug);
    if (readTextInside(root, rel) == null) continue;
    entries.push({ path: rel, label: wikiLabel(rel) });
  }
  return entries;
}

/**
 * Body for POST /memory/:id.
 * File reads are `{ content }` or `{ missing: true }`.
 * List reads are `{ entries }`.
 */
export function memoryAnswer(root, read) {
  const kind = read && read.kind;
  const scope = read && read.scope;
  const rel = read && typeof read.path === "string" ? read.path : "";
  if (kind === "list") {
    if (scope === "wiki") return { entries: listWikiEntries(root) };
    if (scope === "operators") return { entries: listOperatorEntries(root) };
    return { missing: true };
  }
  if (kind !== "file") return { missing: true };
  const allowed =
    scope === "operators"
      ? isOperatorMemoryPath(rel)
      : scope === "wiki"
        ? isWikiPath(rel)
        : scope == null && (isOperatorMemoryPath(rel) || isWikiPath(rel));
  if (!allowed) return { missing: true };
  const content = readTextInside(root, rel);
  if (content == null) return { missing: true };
  if (content.length > MAX_FILE_CHARS) return { content: content.slice(0, MAX_FILE_CHARS) };
  return { content };
}
