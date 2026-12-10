import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { isSitePairingKey, normalizeKeyLine, resolvePairingKey } from "./key.js";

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

test("TFN_LINK_KEY wins and a set value skips stdin even when it is only whitespace", async () => {
  let reads = 0;
  await assert.rejects(
    () =>
      resolvePairingKey({
        env: { TFN_LINK_KEY: "   " },
        stdin: { isTTY: false },
        readStdin: async () => {
          reads += 1;
          return key36;
        },
      }),
    /TFN_LINK_KEY/
  );
  assert.equal(reads, 0);
});
