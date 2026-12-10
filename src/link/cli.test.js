import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { normalizeArgv, parseArgs } from "./cli.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin/tfn-link.js");

test("parseArgs reads link flags", () => {
  const parsed = parseArgs([
    "link",
    "--key",
    "tfn_live_abc",
    "--relay-url",
    "http://relay.test",
    "--toc-url",
    "http://toc.test",
    "--debug",
    "--foreground",
  ]);
  assert.equal(parsed.command, "link");
  assert.equal(parsed.options.key, "tfn_live_abc");
  assert.equal(parsed.options.relayUrl, "http://relay.test");
  assert.equal(parsed.options.tocUrl, "http://toc.test");
  assert.equal(parsed.options.debug, true);
  assert.equal(parsed.options.foreground, true);
});

test("a bare key is the link command (main CLI hook and tfn-link --key)", () => {
  const parsed = parseArgs(["--key", "tfn_live_from_hook", "-u", "http://relay.test"]);
  assert.equal(parsed.command, "link");
  assert.equal(parsed.options.key, "tfn_live_from_hook");
  assert.equal(parsed.options.relayUrl, "http://relay.test");
  assert.equal(parsed.options.tocUrl, "http://127.0.0.1:8765");
  assert.equal(parsed.options.foreground, undefined);
});

test("normalizeArgv keeps status and stop, and prepends link for flags", () => {
  assert.deepEqual(normalizeArgv(["status"]), ["status"]);
  assert.deepEqual(normalizeArgv(["stop"]), ["stop"]);
  assert.deepEqual(normalizeArgv(["--help"]), ["--help"]);
  assert.deepEqual(normalizeArgv(["--key", "tfn_live_x"]), ["link", "--key", "tfn_live_x"]);
  assert.equal(parseArgs(["status"]).command, "status");
  assert.equal(parseArgs(["stop"]).command, "stop");
});

test("link requires a pairing key", () => {
  assert.throws(() => parseArgs(["link"]), /key/i);
  assert.throws(() => parseArgs(["--relay-url", "http://relay.test"]), /key/i);
});

test("the bin help names tfn-link, status, and stop", () => {
  const help = spawnSync(process.execPath, [bin, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /tfn-link/);
  assert.match(help.stdout, /status/);
  assert.match(help.stdout, /stop/);
  assert.equal(help.stdout.includes("\u2014"), false);
});

test("status reports stopped when nothing is running", () => {
  const home = mkdtempSync(path.join(tmpdir(), "tfn-link-"));
  const result = spawnSync(process.execPath, [bin, "status"], {
    encoding: "utf8",
    env: { ...process.env, TFN_LINK_HOME: home },
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /tfn-link: stopped/);
});

test("stop signals the recorded pid", () => {
  const home = mkdtempSync(path.join(tmpdir(), "tfn-link-stop-"));
  const launched = spawnSync(
    process.execPath,
    [
      "-e",
      'const {spawn}=require("child_process"); const child=spawn("sleep",["30"],{detached:true,stdio:"ignore"}); child.unref(); console.log(child.pid);',
    ],
    { encoding: "utf8" }
  );
  assert.equal(launched.status, 0, launched.stderr);
  const pid = Number(launched.stdout.trim());
  assert.ok(pid > 0);
  writeFileSync(
    path.join(home, "status.json"),
    JSON.stringify({ pid, phase: "connected", connected: true })
  );
  const result = spawnSync(process.execPath, [bin, "stop"], {
    encoding: "utf8",
    env: { ...process.env, TFN_LINK_HOME: home },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`stopped \\(pid ${pid}\\)`));
  assert.throws(() => process.kill(pid, 0));
});
