import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { isSitePairingKey, KEY_ARGV_HINT, normalizeKeyLine, resolvePairingKey } from "./key.js";

const key24 = `tfn_${"ab".repeat(12)}`;
const key36 = `tfn_${"a".repeat(36)}`;

test("site pairing keys are tfn_ plus 24 or 36 hex digits", () => {
  assert.equal(isSitePairingKey(key36), true);
  assert.equal(isSitePairingKey(key24), true);
  assert.equal(isSitePairingKey(key36.toUpperCase()), true);
  assert.equal(isSitePairingKey(`  ${key24}  `), true);
  assert.equal(isSitePairingKey("tfn_live_abc"), false);
  assert.equal(isSitePairingKey(`tfn_${"a".repeat(35)}`), false);
  assert.equal(isSitePairingKey(`tfn_${"g".repeat(36)}`), false);
  assert.equal(isSitePairingKey(""), false);
});

test("normalizeKeyLine strips a trailing CR and surrounding whitespace", () => {
  assert.equal(normalizeKeyLine("  tfn_abc\r"), "tfn_abc");
  assert.equal(normalizeKeyLine("\t tfn_abc \r"), "tfn_abc");
  assert.equal(normalizeKeyLine("   \r"), "");
  assert.equal(normalizeKeyLine("tfn_abc"), "tfn_abc");
  assert.equal(normalizeKeyLine(""), "");
});

test("stdin supplies one trimmed line when TFN_LINK_KEY is empty", async () => {
  const stdin = Readable.from([`  ${key24}  \r\n`, "tfn_second\n"]);
  stdin.isTTY = false;
  const resolved = await resolvePairingKey({ env: { TFN_LINK_KEY: "" }, stdin, optionKey: "" });
  assert.equal(resolved.key, key24);
  assert.equal(resolved.source, "stdin");
});

test("a stdin line without a trailing newline is still the key", async () => {
  const stdin = Readable.from([key36]);
  stdin.isTTY = false;
  const resolved = await resolvePairingKey({ env: {}, stdin });
  assert.equal(resolved.key, key36);
  assert.equal(resolved.source, "stdin");
});

test("--key wins over TFN_LINK_KEY and stdin", async () => {
  let reads = 0;
  const warnings = [];
  const resolved = await resolvePairingKey({
    optionKey: `  ${key24}  `,
    env: { TFN_LINK_KEY: key36 },
    stdin: { isTTY: false },
    readStdin: async () => {
      reads += 1;
      return "tfn_stdin";
    },
    warn: (message) => warnings.push(message),
  });
  assert.equal(resolved.key, key24);
  assert.equal(resolved.source, "argv");
  assert.equal(reads, 0);
  assert.deepEqual(warnings, [KEY_ARGV_HINT]);
});

test("an empty or whitespace --key falls through to TFN_LINK_KEY", async () => {
  for (const optionKey of ["", "   ", "\t"]) {
    const warnings = [];
    const resolved = await resolvePairingKey({
      optionKey,
      env: { TFN_LINK_KEY: `  ${key36}  ` },
      stdin: { isTTY: false },
      readStdin: async () => {
        throw new Error("stdin was read");
      },
      warn: (message) => warnings.push(message),
    });
    assert.equal(resolved.key, key36, JSON.stringify(optionKey));
    assert.equal(resolved.source, "env");
    assert.deepEqual(warnings, []);
  }
});

test("a whitespace-only TFN_LINK_KEY falls through to stdin", async () => {
  let reads = 0;
  const resolved = await resolvePairingKey({
    optionKey: "  ",
    env: { TFN_LINK_KEY: " \t " },
    stdin: { isTTY: false },
    readStdin: async () => {
      reads += 1;
      return `  ${key24}  \r`;
    },
  });
  assert.equal(reads, 1);
  assert.equal(resolved.key, key24);
  assert.equal(resolved.source, "stdin");
});

test("the trimmed key is what gets used", async () => {
  const fromEnv = await resolvePairingKey({
    env: { TFN_LINK_KEY: `\t${key36}\t` },
    stdin: { isTTY: true },
  });
  assert.equal(fromEnv.key, key36);
  assert.equal(fromEnv.source, "env");

  const warnings = [];
  const fromArgv = await resolvePairingKey({
    optionKey: `  ${key24}  `,
    env: { TFN_LINK_KEY: "   " },
    stdin: { isTTY: true },
    warn: (message) => warnings.push(message),
  });
  assert.equal(fromArgv.key, key24);
  assert.equal(fromArgv.source, "argv");
  assert.deepEqual(warnings, [KEY_ARGV_HINT]);
});
