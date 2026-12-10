import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { RUNNER_VERSION, readInstallVersion, tfnRootFromCli } from "./version.js";

test("runner version has one source, package.json", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.equal(RUNNER_VERSION, pkg.version);
  const daemon = readFileSync(new URL("./daemon.js", import.meta.url), "utf8");
  assert.equal(daemon.includes('version: "1.0"'), false);
  assert.match(daemon, /runner_version: RUNNER_VERSION/);
});

test("readInstallVersion trims VERSION and is null when it is missing or blank", () => {
  const root = mkdtempSync(path.join(tmpdir(), "tfn-ver-"));
  assert.equal(readInstallVersion(root), null);
  assert.equal(readInstallVersion(null), null);
  writeFileSync(path.join(root, "VERSION"), "  v0.3.3 \n");
  assert.equal(readInstallVersion(root), "v0.3.3");
  writeFileSync(path.join(root, "VERSION"), " \n");
  assert.equal(readInstallVersion(root), null);
});

test("tfnRootFromCli reads VERSION above scripts/tfn", () => {
  const root = mkdtempSync(path.join(tmpdir(), "tfn-root-"));
  writeFileSync(path.join(root, "VERSION"), "v0.3.3\n");
  const scripts = path.join(root, "scripts");
  mkdirSync(scripts);
  const cli = path.join(scripts, "tfn");
  writeFileSync(cli, "#!/bin/sh\n");
  assert.equal(tfnRootFromCli(cli), root);
  assert.equal(readInstallVersion(tfnRootFromCli(cli)), "v0.3.3");
  assert.equal(tfnRootFromCli(null), null);
  assert.equal(tfnRootFromCli(""), null);
});
