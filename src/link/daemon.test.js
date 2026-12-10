import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { PairingDaemon } from "./daemon.js";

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
    ...extra,
  });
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
    assert.ok(server.hits.some((hit) => hit.url.includes("wait=1")));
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
    assert.match(orderGets[0].url, /wait=/);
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
