import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ensureLocalSquad, findMainCli } from "./toc.js";

function writeExe(dir, name, body) {
  const file = path.join(dir, name);
  writeFileSync(file, body, { mode: 0o755 });
  chmodSync(file, 0o755);
  return file;
}

test("findMainCli selects the Task Force Null CLI and skips this linker", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tfn-path-"));
  writeExe(
    dir,
    "tfn",
    "#!/usr/bin/env bash\n# Task Force Null unified CLI\n# toc --web\n"
  );
  const found = findMainCli({ env: { ...process.env, PATH: dir }, execFile() { throw new Error("no"); } });
  assert.equal(found, path.join(dir, "tfn"));

  writeExe(
    dir,
    "tfn",
    "#!/usr/bin/env node\n// task-force-null-runner bin/tfn-link.js\n"
  );
  const skipped = findMainCli({ env: { ...process.env, PATH: dir }, execFile() { throw new Error("no"); } });
  assert.equal(skipped, null);
});

test("findMainCli accepts tfn version output from the main repo", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tfn-ver-"));
  writeExe(dir, "tfn", "#!/usr/bin/env bash\necho version\n");
  const found = findMainCli({
    env: { ...process.env, PATH: dir },
    execFile() {
      return "tfn version: 1\nrepo: ValoLoco/task-force-null\n";
    },
  });
  assert.equal(found, path.join(dir, "tfn"));
});

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

test("ensureLocalSquad leaves a healthy squad alone", async () => {
  const server = await listen((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
  });
  try {
    const result = await ensureLocalSquad({
      tocUrl: server.url,
      findCli() {
        throw new Error("should not look up tfn");
      },
    });
    assert.equal(result.spawned, false);
  } finally {
    await server.close();
  }
});

test("ensureLocalSquad reports a missing CLI when the squad is down", async () => {
  await assert.rejects(
    () =>
      ensureLocalSquad({
        tocUrl: "http://127.0.0.1:9",
        findCli: () => null,
        attempts: 1,
      }),
    (error) => {
      assert.equal(error.code, "toc_down");
      assert.match(error.message, /Task Force Null CLI was not found/);
      assert.match(error.message, /tfn toc --web/);
      return true;
    }
  );
});

test("ensureLocalSquad reports chat down when state is up and /api/chat is missing", async () => {
  const server = await listen((req, res) => {
    if (req.url.startsWith("/api/state")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  try {
    await assert.rejects(
      () => ensureLocalSquad({ tocUrl: server.url, findCli: () => "/usr/bin/tfn" }),
      (error) => {
        assert.equal(error.code, "chat_down");
        assert.match(error.message, /\/api\/chat/);
        return true;
      }
    );
  } finally {
    await server.close();
  }
});

test("ensureLocalSquad starts tfn toc --web when the main CLI exists", async () => {
  let stateUp = false;
  const calls = [];
  const server = await listen((req, res) => {
    if (!stateUp) {
      res.writeHead(503);
      res.end("down");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
  });
  try {
    const result = await ensureLocalSquad({
      tocUrl: server.url,
      findCli: () => "/opt/task-force-null/scripts/tfn",
      attempts: 3,
      sleep: async () => {
        stateUp = true;
      },
      spawnImpl(cmd, args, options) {
        calls.push([cmd, args, options.env.TFN_NO_BROWSER]);
        return { unref() {}, pid: 4242, kill() {} };
      },
    });
    assert.equal(result.spawned, true);
    assert.deepEqual(calls, [["/opt/task-force-null/scripts/tfn", ["toc", "--web"], "1"]]);
  } finally {
    await server.close();
  }
});

test("bash link.sh passes a syntax check", () => {
  const script = path.join(repoRoot(), "scripts/link.sh");
  const result = spawnSync("bash", ["-n", script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

function repoRoot() {
  return path.join(path.dirname(new URL(import.meta.url).pathname), "../..");
}
