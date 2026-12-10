import readline from "readline";

/**
 * Site pairing keys. The dashboard default is tfn_ plus 36 hex digits.
 * The bot provision route is tfn_ plus 24 hex digits. Both are accepted.
 */
const SITE_KEY = /^tfn_[0-9a-f]{24}$|^tfn_[0-9a-f]{36}$/i;

export function isSitePairingKey(key) {
  return SITE_KEY.test(String(key || "").trim());
}

/** One stdin line: drop a trailing CR, then surrounding whitespace. */
export function normalizeKeyLine(line) {
  let text = String(line ?? "");
  if (text.endsWith("\r")) text = text.slice(0, -1);
  return text.trim();
}

export function readKeyLine(stdin) {
  if (!stdin || typeof stdin.on !== "function") return Promise.resolve("");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(normalizeKeyLine(value));
    };
    const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity });
    let sawLine = false;
    rl.once("line", (line) => {
      sawLine = true;
      rl.close();
      finish(line);
    });
    rl.once("close", () => {
      if (!sawLine) finish("");
    });
  });
}

function envPairingKey(env) {
  if (!env || typeof env.TFN_LINK_KEY !== "string") return { set: false, value: "" };
  if (env.TFN_LINK_KEY.length === 0) return { set: false, value: "" };
  return { set: true, value: env.TFN_LINK_KEY.trim() };
}

export function missingKeyError() {
  const error = new Error(
    "No pairing key. Pass --key, set TFN_LINK_KEY, or pass the key on stdin (one line).\n" +
      "  tfn-link link --key <KEY>\n" +
      "  TFN_LINK_KEY=<KEY> tfn-link link\n" +
      "  printf '%s\\n' \"<KEY>\" | tfn-link link"
  );
  error.exitCode = 1;
  return error;
}

/** Printed once when the key is taken from --key. The key itself is not included. */
export const KEY_ARGV_HINT =
  "hint: set TFN_LINK_KEY instead of --key; command-line keys are visible in the process list";

/**
 * Resolve the pairing key for `tfn-link link`.
 * --key wins, then a non-empty TFN_LINK_KEY, then one stdin line when stdin
 * is not a TTY. A blank --key, a blank env, or a blank stdin line is not a key.
 * status, stop, help, and version never call this.
 */
export async function resolvePairingKey({
  optionKey = "",
  env = process.env,
  stdin = process.stdin,
  readStdin = readKeyLine,
  warn = (message) => console.error(message),
} = {}) {
  const argvKey = typeof optionKey === "string" ? optionKey.trim() : "";

  let key = "";
  let source = "";
  if (argvKey) {
    warn(KEY_ARGV_HINT);
    key = argvKey;
    source = "argv";
  } else {
    const fromEnv = envPairingKey(env);
    if (fromEnv.set) {
      key = fromEnv.value;
      source = "env";
    } else if (stdin && stdin.isTTY !== true) {
      key = normalizeKeyLine(await readStdin(stdin));
      source = "stdin";
    }
  }

  if (!key) throw missingKeyError();

  if (!isSitePairingKey(key)) {
    warn("warning: pairing key does not match the site format (tfn_ plus 24 or 36 hex digits).");
  }

  return { key, source };
}
