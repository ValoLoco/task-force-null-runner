import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HEARTBEAT_MS } from "./backoff.js";
import { PairingDaemon } from "./daemon.js";
import { RUNNER_VERSION } from "./version.js";

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function listen(handler) {
  const hits = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    hits.push({ method: req.method, url: req.url, headers: req.headers, body });
    await handler(req, res, body);
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        hits,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function daemonFor(url, extra = {}) {
  return new PairingDaemon({
    pairingKey: "tfn_live_test",
    relayUrl: url,
    tocUrl: url,
    longPoll: false,
    installVersion: null,
    findCli: () => null,
    ...extra,
  });
}

function waitParam(url) {
  return new URL(url, "http://relay.test").searchParams.get("wait");
}

test("order round-trip pushes a heartbeat, runs chat, and reports the result", async () => {
  const results = [];
  const server = await listen((req, res, body) => {
    if (req.url.startsWith("/api/state")) {
      json(res, 200, { mission: "alpha", ok: true });
      return;
    }
    if (req.url.startsWith("/api/chat")) {
      const posted = JSON.parse(body);
      assert.equal(posted.text, "ping the squad");
      assert.equal(posted.message, "ping the squad");
      assert.equal(posted.mission, "alpha");
      json(res, 200, { reply: "pong" });
      return;
    }
    if (req.method === "POST" && req.url.includes("/squad/push")) {
      assert.equal(req.headers.authorization, "Bearer tfn_live_test");
      const posted = JSON.parse(body);
      assert.equal(posted.heartbeat, true);
      assert.equal(posted.state.mission, "alpha");
      assert.equal(posted.version, null);
      assert.equal(posted.runner_version, RUNNER_VERSION);
      assert.equal(typeof posted.timestamp, "number");
      json(res, 200, { ok: true, pending_orders_count: 1 });
      return;
    }
    if (req.method === "GET" && req.url.includes("/squad/orders")) {
      json(res, 200, {
        orders: [{ id: "ord-1", directive: "ping the squad", status: "pending" }],
      });
      return;
    }
    if (req.method === "POST" && req.url.includes("/orders/ord-1/result")) {
      assert.equal(req.headers.authorization, "Bearer tfn_live_test");
      results.push(JSON.parse(body));
      json(res, 200, { ok: true });
      return;
    }
    json(res, 404, { error: "nope" });
  });

  try {
    const daemon = daemonFor(server.url);
    const cycle = await daemon.tick();
    assert.equal(cycle.results.length, 1);
    assert.equal(cycle.results[0].reply, "pong");
    assert.deepEqual(results, [{ status: "executed", reply: "pong" }]);
    assert.equal(cycle.activity, true);
    assert.equal(cycle.orderDelay, 500);

    const paths = server.hits.map((hit) => `${hit.method} ${hit.url.split("?")[0]}`);
    const pushAt = paths.findIndex((item) => item.includes("/squad/push"));
    const ordersAt = paths.findIndex((item) => item.includes("/squad/orders") && item.startsWith("GET"));
    const chatAt = paths.findIndex((item) => item.includes("/api/chat"));
    const resultAt = paths.findIndex((item) => item.includes("/result"));
    assert.ok(pushAt !== -1 && pushAt < ordersAt && ordersAt < chatAt && chatAt < resultAt);

    server.hits.length = 0;
    await daemon.tick();
    assert.equal(server.hits.some((hit) => hit.url.startsWith("/api/chat")), false);
  } finally {
    await server.close();
  }
});

test("invalid key fails with a clear message and does not pull orders", async () => {
  const server = await listen((req, res) => {
    if (req.url.startsWith("/api/state")) {
      json(res, 200, { ok: true });
      return;
    }
    if (req.url.includes("/squad/push")) {
      json(res, 401, { error: "bad key" });
      return;
    }
    json(res, 500, { error: "should not get here" });
  });
  try {
    const daemon = daemonFor(server.url);
    await assert.rejects(() => daemon.tick(), (error) => {
      assert.equal(error.code, "invalid_key");
      assert.match(error.message, /rejected by Mission Control \(HTTP 401\)/);
      return true;
    });
    assert.equal(server.hits.some((hit) => hit.url.includes("/squad/orders")), false);
  } finally {
    await server.close();
  }
});

test("an unreachable relay fails before orders are pulled", async () => {
  const toc = await listen((req, res) => {
    json(res, 200, { ok: true });
  });
  try {
    const daemon = new PairingDaemon({
      pairingKey: "tfn_live_test",
      relayUrl: "http://127.0.0.1:9",
      tocUrl: toc.url,
      longPoll: false,
      installVersion: null,
      findCli: () => null,
    });
    await assert.rejects(() => daemon.tick(), (error) => {
      assert.equal(error.code, "unreachable");
      assert.match(error.message, /unreachable/);
      assert.match(error.message, /outbound HTTPS/);
      return true;
    });
  } finally {
    await toc.close();
  }
});

test("local /api/chat not running is reported and sent back as a failed order", async () => {
  const reported = [];
  const server = await listen((req, res, body) => {
    if (req.url.startsWith("/api/state")) {
      json(res, 200, { ok: true });
      return;
    }
    if (req.url.startsWith("/api/chat")) {
      res.writeHead(404);
      res.end("missing");
      return;
    }
    if (req.url.includes("/squad/push")) {
      json(res, 200, { ok: true, pending_orders_count: 1 });
      return;
    }
    if (req.method === "GET" && req.url.includes("/squad/orders")) {
      json(res, 200, { orders: [{ id: "ord-9", directive: "hello", status: "pending" }] });
      return;
    }
    if (req.method === "POST" && req.url.includes("/result")) {
      reported.push(JSON.parse(body));
      json(res, 200, { ok: true });
      return;
    }
    json(res, 404, {});
  });
  try {
    const daemon = daemonFor(server.url);
    await assert.rejects(() => daemon.tick(), (error) => {
      assert.equal(error.code, "chat_down");
      assert.match(error.message, /\/api\/chat/);
      assert.match(error.message, /tfn toc --web/);
      return true;
    });
    assert.equal(reported.length, 1);
    assert.equal(reported[0].status, "failed");
    assert.match(reported[0].error, /\/api\/chat/);
  } finally {
    await server.close();
  }
});

test("long-poll ?wait= delivers an order that arrives while the request is held", async () => {
  const server = await listen(async (req, res) => {
    if (req.url.startsWith("/api/state")) {
      json(res, 200, { ok: true });
      return;
    }
    if (req.url.startsWith("/api/chat")) {
      json(res, 200, { reply: "held-pong" });
      return;
    }
    if (req.url.includes("/squad/push")) {
      json(res, 200, { ok: true, pending_orders_count: 1 });
      return;
    }
    if (req.method === "GET" && req.url.includes("wait=")) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      json(res, 200, { orders: [{ id: "ord-wait", directive: "while waiting", status: "pending" }] });
      return;
    }
    if (req.method === "POST" && req.url.includes("/result")) {
      json(res, 200, { ok: true });
      return;
    }
    json(res, 404, {});
  });
  try {
    const daemon = daemonFor(server.url, { longPoll: "auto" });
    const started = Date.now();
    const cycle = await daemon.tick();
    assert.ok(Date.now() - started >= 500);
    assert.equal(cycle.longPollSupported, true);
    assert.equal(cycle.held, true);
    assert.equal(cycle.sleepMs, 0);
    assert.equal(cycle.results[0].reply, "held-pong");
    const waited = server.hits.find((hit) => hit.method === "GET" && hit.url.includes("wait="));
    assert.equal(waitParam(waited.url), "15");
  } finally {
    await server.close();
  }
});

test("a server that rejects ?wait= falls back to plain polling", async () => {
  const server = await listen((req, res) => {
    if (req.url.startsWith("/api/state")) {
      json(res, 200, { ok: true });
      return;
    }
    if (req.url.startsWith("/api/chat")) {
      json(res, 200, { reply: "plain" });
      return;
    }
    if (req.url.includes("/squad/push")) {
      json(res, 200, { ok: true, pending_orders_count: 1 });
      return;
    }
    if (req.method === "GET" && req.url.includes("wait=")) {
      json(res, 400, { error: "unknown parameter wait" });
      return;
    }
    if (req.method === "GET" && req.url.includes("/squad/orders")) {
      json(res, 200, { orders: [{ id: "ord-plain", directive: "now", status: "pending" }] });
      return;
    }
    if (req.method === "POST" && req.url.includes("/result")) {
      json(res, 200, { ok: true });
      return;
    }
    json(res, 404, {});
  });
  try {
    const daemon = daemonFor(server.url, { longPoll: "auto" });
    const cycle = await daemon.tick();
    assert.equal(cycle.longPollSupported, false);
    assert.equal(cycle.held, false);
    assert.equal(cycle.results[0].reply, "plain");
    const orderGets = server.hits.filter((hit) => hit.method === "GET" && hit.url.includes("/squad/orders"));
    assert.equal(orderGets.length, 2);
    assert.equal(waitParam(orderGets[0].url), "15");
    assert.equal(orderGets[1].url.includes("wait="), false);
  } finally {
    await server.close();
  }
});

test("an immediate empty wait response disables long-poll and idles with backoff", async () => {
  const server = await listen((req, res) => {
    if (req.url.startsWith("/api/state")) {
      json(res, 200, { ok: true });
      return;
    }
    if (req.url.includes("/squad/push")) {
      json(res, 200, { ok: true, pending_orders_count: 0 });
      return;
    }
    if (req.method === "GET" && req.url.includes("/squad/orders")) {
      json(res, 200, { orders: [] });
      return;
    }
    json(res, 404, {});
  });
  try {
    const daemon = daemonFor(server.url, { longPoll: "auto", probeMs: 10_000 });
    const cycle = await daemon.tick();
    assert.equal(cycle.longPollSupported, false);
    assert.equal(cycle.held, false);
    assert.equal(cycle.activity, false);
    assert.equal(cycle.sleepMs, 1000);
    assert.equal(cycle.orderDelay, 1000);
  } finally {
    await server.close();
  }
});

function mockJson(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body ?? {}),
  };
}

test("orders long-poll asks for a 15s hold even when backoff is larger", async () => {
  const urls = [];
  const daemon = new PairingDaemon({
    pairingKey: "k",
    relayUrl: "http://relay.test",
    tocUrl: "http://toc.test",
    longPoll: true,
    installVersion: null,
    fetchImpl: async (url) => {
      urls.push(String(url));
      return mockJson(200, { orders: [], long_poll: true });
    },
  });
  daemon.orderDelay = 500;
  await daemon.requestOrders({ wait: true });
  daemon.orderDelay = 60_000;
  await daemon.requestOrders({ wait: true });
  assert.deepEqual(urls.map((url) => waitParam(url)), ["15", "15"]);
});

test("heartbeat version is the linked install VERSION file", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tfn-root-"));
  writeFileSync(path.join(root, "VERSION"), "v0.3.3\n");
  let body;
  const daemon = new PairingDaemon({
    pairingKey: "k",
    relayUrl: "http://relay.test",
    tocUrl: "http://toc.test",
    tfnRoot: root,
    fetchImpl: async (url, opts = {}) => {
      const target = String(url);
      if (target.endsWith("/api/state")) return mockJson(200, { mission: "alpha" });
      body = JSON.parse(opts.body);
      return mockJson(200, { ok: true });
    },
  });
  await daemon.heartbeat();
  assert.deepEqual(body, {
    state: { mission: "alpha" },
    timestamp: body.timestamp,
    version: "v0.3.3",
    runner_version: RUNNER_VERSION,
    heartbeat: true,
  });
});

test("heartbeat runs every 4s and still pushes when local state is down", async () => {
  const pushes = [];
  const pairingKey = `tfn_${"a".repeat(36)}`;
  const daemon = new PairingDaemon({
    pairingKey,
    relayUrl: "http://relay.test",
    tocUrl: "http://toc.test",
    installVersion: null,
    findCli: () => null,
    homeDir: mkdtempSync(path.join(tmpdir(), "tfn-link-hb-")),
    fetchImpl: async (url, opts = {}) => {
      const target = String(url);
      if (target.includes("/api/state")) {
        const error = new Error("connect ECONNREFUSED");
        error.code = "ECONNREFUSED";
        throw error;
      }
      if (target.includes("/squad/push")) {
        pushes.push({
          body: JSON.parse(opts.body),
          authorization: opts.headers.Authorization,
        });
        return mockJson(200, { ok: true, pending_orders_count: 0 });
      }
      if (target.includes("/squad/memory")) return mockJson(200, { reads: [] });
      if (target.includes("/squad/brain")) return mockJson(200, { ok: true, upserted: 0, pruned: 0 });
      throw new Error(`unexpected ${target}`);
    },
  });
  daemon.ensureLocal = async () => ({ spawned: false, child: null });
  daemon.installSignals = () => {};
  daemon.pullAndExecute = async () => {
    daemon.running = false;
    return { held: true, activity: false };
  };

  const timers = [];
  const originalSet = globalThis.setInterval;
  const originalClear = globalThis.clearInterval;
  globalThis.setInterval = (fn, ms) => {
    const id = { fn, ms, unref() {} };
    timers.push(id);
    return id;
  };
  globalThis.clearInterval = () => {};
  try {
    await daemon.startForeground();
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 4000);
    assert.equal(HEARTBEAT_MS, 4000);
    assert.equal(pushes.length, 1);
    await timers[0].fn();
    assert.equal(pushes.length, 2);
    for (const push of pushes) {
      assert.equal(push.authorization, `Bearer ${pairingKey}`);
      assert.equal(push.body.heartbeat, true);
      assert.equal(Object.hasOwn(push.body, "state"), false);
      assert.equal(push.body.version, null);
      assert.equal(push.body.runner_version, RUNNER_VERSION);
      assert.equal(typeof push.body.timestamp, "number");
    }
  } finally {
    globalThis.setInterval = originalSet;
    globalThis.clearInterval = originalClear;
    daemon.running = false;
  }
});

function installTree() {
  const root = mkdtempSync(path.join(tmpdir(), "tfn-link-brain-"));
  mkdirSync(path.join(root, "brain", "playbooks"), { recursive: true });
  mkdirSync(path.join(root, "missions", "web"), { recursive: true });
  mkdirSync(path.join(root, "memory", "operators"), { recursive: true });
  mkdirSync(path.join(root, "wiki", "decisions"), { recursive: true });
  writeFileSync(path.join(root, "brain", "doctrine.md"), "doctrine\n");
  writeFileSync(path.join(root, "brain", "playbooks", "intel.md"), "playbook\n");
  writeFileSync(path.join(root, "missions", "web", "board.md"), "board\n");
  writeFileSync(path.join(root, "missions", "web", "intel.md"), "not a board\n");
  writeFileSync(path.join(root, "missions", "web", "mission.md"), "not a board\n");
  writeFileSync(path.join(root, "wiki", "decisions", "keep-local.md"), "keep\n");
  writeFileSync(path.join(root, "memory", "operators", "lead.md"), "lead body");
  writeFileSync(path.join(root, "brain", "notes.json"), "{}\n");
  return root;
}

test("brain push sends the allowlisted set with prune and ignores the heartbeat", async () => {
  const root = installTree();
  const pairingKey = `tfn_${"b".repeat(36)}`;
  const calls = [];
  const daemon = new PairingDaemon({
    pairingKey,
    relayUrl: "http://relay.test",
    tocUrl: "http://toc.test",
    tfnRoot: root,
    installVersion: "vtest",
    fetchImpl: async (url, opts = {}) => {
      calls.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null, authorization: opts.headers?.Authorization });
      if (String(url).includes("/api/state")) return mockJson(200, { mission: "web" });
      return mockJson(200, { ok: true });
    },
  });

  await daemon.pushBrain();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://relay.test/api/v1/cloud/squad/brain");
  assert.equal(calls[0].authorization, `Bearer ${pairingKey}`);
  assert.equal(calls[0].body.prune, true);
  assert.deepEqual(
    calls[0].body.files.map((file) => file.path),
    ["brain/doctrine.md", "brain/playbooks/intel.md", "missions/web/board.md"],
  );
  assert.equal(calls[0].body.files[0].content, "doctrine\n");

  await daemon.heartbeat();
  assert.equal(calls.filter((call) => call.url.includes("/squad/brain")).length, 1);
});

test("brain file changes debounce to one prune push", async () => {
  const root = installTree();
  const posts = [];
  let queued = null;
  const daemon = new PairingDaemon({
    pairingKey: `tfn_${"c".repeat(36)}`,
    relayUrl: "http://relay.test",
    tocUrl: "http://toc.test",
    tfnRoot: root,
    installVersion: "vtest",
    brainDebounceMs: 3000,
    schedule: (fn, ms) => {
      queued = { fn, ms };
      return { unref() {} };
    },
    clearSchedule: () => {
      queued = null;
    },
    fetchImpl: async (url, opts = {}) => {
      posts.push(JSON.parse(opts.body));
      return mockJson(200, { ok: true });
    },
  });

  daemon.scheduleBrainPush();
  const first = queued;
  daemon.scheduleBrainPush();
  assert.equal(queued.ms, 3000);
  assert.equal(first === queued, false);
  assert.equal(posts.length, 0);
  await queued.fn();
  await daemon.brainPushPromise;
  assert.equal(posts.length, 1);
  assert.equal(posts[0].prune, true);
  assert.equal(posts[0].files.some((file) => file.path.startsWith("wiki/")), false);
  assert.equal(posts[0].files.some((file) => file.path.includes("..")), false);
});

test("memory relay returns the file body or missing, and backs off like orders", async () => {
  const root = installTree();
  symlinkSync(path.join(root, "wiki", "decisions", "keep-local.md"), path.join(root, "brain", "leak.md"));
  const pairingKey = `tfn_${"d".repeat(36)}`;
  const answers = [];
  let polls = 0;
  const daemon = new PairingDaemon({
    pairingKey,
    relayUrl: "http://relay.test",
    tocUrl: "http://toc.test",
    tfnRoot: root,
    installVersion: "vtest",
    probeMs: 1_000,
    fetchImpl: async (url, opts = {}) => {
      const target = String(url);
      if (opts.method === "POST" && target.includes("/squad/memory/")) {
        answers.push({ id: decodeURIComponent(target.split("/").pop()), body: JSON.parse(opts.body), authorization: opts.headers.Authorization });
        return mockJson(200, { ok: true });
      }
      polls += 1;
      assert.equal(new URL(target).searchParams.get("wait"), "15");
      assert.equal(opts.headers.Authorization, `Bearer ${pairingKey}`);
      return mockJson(200, {
        reads: [
          { id: "ok", kind: "file", scope: "operators", path: "memory/operators/lead.md" },
          { id: "gone", kind: "file", scope: "operators", path: "memory/operators/command.md" },
          { id: "dot", kind: "file", scope: "wiki", path: "wiki/../secret.md" },
          { id: "abs", kind: "file", scope: "wiki", path: "/etc/passwd" },
          { id: "wiki", kind: "file", scope: "wiki", path: "wiki/decisions/keep-local.md" },
          { id: "list", kind: "list", scope: "wiki", path: null },
        ],
      });
    },
  });

  const cycle = await daemon.pullMemoryOnce();
  assert.equal(polls, 1);
  assert.equal(cycle.activity, true);
  assert.equal(daemon.memoryDelay, 500);
  const byId = Object.fromEntries(answers.map((item) => [item.id, item.body]));
  assert.deepEqual(byId.ok, { content: "lead body" });
  assert.deepEqual(byId.gone, { missing: true });
  assert.deepEqual(byId.dot, { missing: true });
  assert.deepEqual(byId.abs, { missing: true });
  assert.deepEqual(byId.wiki, { content: "keep\n" });
  assert.deepEqual(byId.list, { entries: [{ path: "wiki/decisions/keep-local.md", label: "Keep local" }] });
  assert.equal(answers.every((item) => item.authorization === `Bearer ${pairingKey}`), true);

  daemon.fetchImpl = async () => {
    const error = new Error("connect ECONNREFUSED");
    error.code = "ECONNREFUSED";
    throw error;
  };
  await assert.rejects(() => daemon.pullMemoryOnce(), /unreachable/);
  assert.equal(daemon.memoryDelay, 2000);
  await assert.rejects(() => daemon.pullMemoryOnce(), /unreachable/);
  assert.equal(daemon.memoryDelay, 4000);
});
