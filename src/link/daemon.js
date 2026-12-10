import { watch, statSync } from "fs";
import path from "path";
import { nextDelay, waitSeconds, HEARTBEAT_MS, FAST_MS } from "./backoff.js";
import {
  PairingError,
  invalidKeyMessage,
  unreachableMessage,
  chatDownMessage,
  isNetworkError,
  isTimeoutError,
} from "./errors.js";
import { ensureLocalSquad, findMainCli } from "./toc.js";
import { writeStatus, logPath } from "./proc.js";
import { RUNNER_VERSION, readInstallVersion, tfnRootFromCli } from "./version.js";
import { BRAIN_DEBOUNCE_MS, collectBrainFiles, memoryAnswer } from "./files.js";

function stripSlash(url) {
  return String(url || "").replace(/\/$/, "");
}

function activeMission(state) {
  if (!state || typeof state !== "object") return "";
  if (typeof state.mission === "string" && state.mission) return state.mission;
  if (typeof state.active_mission === "string" && state.active_mission) return state.active_mission;
  if (Array.isArray(state.missions)) {
    const active = state.missions.find((item) => item && (item.active || item.status === "active"));
    if (active?.slug) return String(active.slug);
    if (active?.name) return String(active.name);
  }
  return "";
}

function ordersFromBody(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.orders)) return body.orders;
  return [];
}

function combineSignals(signals) {
  const controller = new AbortController();
  for (const signal of signals) {
    if (!signal) continue;
    if (signal.aborted) {
      controller.abort(signal.reason);
      return controller.signal;
    }
    signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

export class PairingDaemon {
  constructor({
    pairingKey,
    relayUrl,
    tocUrl,
    debug = false,
    longPoll = "auto",
    fetchImpl = globalThis.fetch,
    homeDir = null,
    findCli,
    spawnImpl,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    tocAttempts,
    probeMs = 400,
    installVersion,
    tfnRoot = null,
    brainDebounceMs = BRAIN_DEBOUNCE_MS,
    schedule = setTimeout,
    clearSchedule = clearTimeout,
  } = {}) {
    this.pairingKey = pairingKey;
    this.relayUrl = stripSlash(relayUrl);
    this.tocUrl = stripSlash(tocUrl);
    this.debug = debug;
    this.longPoll = longPoll;
    this.longPollSupported = longPoll === true ? true : longPoll === false ? false : null;
    this.fetchImpl = fetchImpl;
    this.homeDir = homeDir;
    this.findCli = findCli;
    this.spawnImpl = spawnImpl;
    this.sleep = sleep;
    this.tocAttempts = tocAttempts;
    this.probeMs = probeMs;
    this.installVersion = installVersion;
    this.tfnRoot = tfnRoot;
    this._tfnRootResolved = false;
    this._resolvedTfnRoot = null;
    this.running = false;
    this.fatal = false;
    this.orderDelay = FAST_MS;
    this.memoryDelay = FAST_MS;
    this.brainDebounceMs = brainDebounceMs;
    this.schedule = schedule;
    this.clearSchedule = clearSchedule;
    this.seen = new Set();
    this.lastState = null;
    this.lastHeartbeatAt = null;
    this.tocChild = null;
    this.spawnedToc = false;
    this.heartbeatTimer = null;
    this.brainTimer = null;
    this.brainWatchers = [];
    this.memoryAbort = new AbortController();
  }

  log(...args) {
    if (this.debug) console.log("[tfn-link]", new Date().toISOString(), ...args);
  }

  info(...args) {
    console.log("[tfn-link]", ...args);
  }

  publish(patch) {
    const dir = this.homeDir || process.env.TFN_LINK_HOME;
    if (!dir) return null;
    return writeStatus(dir, {
      pid: process.pid,
      relayUrl: this.relayUrl,
      tocUrl: this.tocUrl,
      log: logPath(dir),
      spawnedToc: this.spawnedToc,
      tocPid: this.tocChild?.pid || null,
      version: this.resolveInstallVersion(),
      runnerVersion: RUNNER_VERSION,
      ...patch,
    });
  }

  resolveTfnRoot() {
    if (this._tfnRootResolved) return this._resolvedTfnRoot;
    this._tfnRootResolved = true;
    if (this.tfnRoot) {
      this._resolvedTfnRoot = this.tfnRoot;
      return this._resolvedTfnRoot;
    }
    try {
      const find = this.findCli || findMainCli;
      this._resolvedTfnRoot = tfnRootFromCli(find());
    } catch {
      this._resolvedTfnRoot = null;
    }
    return this._resolvedTfnRoot;
  }

  resolveInstallVersion() {
    if (this.installVersion !== undefined) return this.installVersion;
    return readInstallVersion(this.resolveTfnRoot());
  }

  /**
   * Body for POST /api/v1/cloud/squad/push.
   * The bearer token on that call is what makes the site update squad_configs.
   * `version` is the linked install VERSION file, or null when it is missing.
   * `state` is omitted when the local squad did not answer, so a dead TOC
   * still refreshes last_heartbeat and does not wipe last_state.
   */
  buildHeartbeat(state) {
    const payload = {
      timestamp: Date.now(),
      version: this.resolveInstallVersion(),
      runner_version: RUNNER_VERSION,
      heartbeat: true,
    };
    if (state && typeof state === "object") payload.state = state;
    return payload;
  }

  async readState() {
    let response;
    try {
      response = await this.fetchImpl(`${this.tocUrl}/api/state`, {
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      if (isNetworkError(error)) {
        throw new PairingError(
          "toc_down",
          `Local squad is not running at ${this.tocUrl}. Start it with "tfn toc --web", or point --toc-url at your Grok Bot.`
        );
      }
      throw error;
    }
    if (!response.ok) {
      throw new PairingError(
        "toc_down",
        `Local squad state at ${this.tocUrl}/api/state returned HTTP ${response.status}.`
      );
    }
    const state = await response.json();
    this.lastState = state;
    return state;
  }

  async pushState(state) {
    let response;
    try {
      response = await this.fetchImpl(`${this.relayUrl}/api/v1/cloud/squad/push`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.pairingKey}`,
        },
        body: JSON.stringify(this.buildHeartbeat(state)),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      if (isNetworkError(error)) {
        throw new PairingError("unreachable", unreachableMessage(this.relayUrl));
      }
      throw error;
    }
    if (response.status === 401 || response.status === 403) {
      throw new PairingError("invalid_key", invalidKeyMessage(response.status));
    }
    if (!response.ok) {
      throw new PairingError(
        "unreachable",
        `Mission Control at ${this.relayUrl} returned HTTP ${response.status}. Try again in a moment.`
      );
    }
    this.lastHeartbeatAt = new Date().toISOString();
    const body = await response.json().catch(() => ({}));
    this.log("heartbeat ok", body.pending_orders_count ?? "");
    return body;
  }

  async requestOrders({ wait }) {
    const params = new URLSearchParams({ limit: "10" });
    const seconds = waitSeconds(this.orderDelay);
    if (wait) params.set("wait", String(seconds));
    const timeoutMs = wait ? (seconds + 5) * 1000 : 10_000;
    const started = Date.now();
    let response;
    try {
      response = await this.fetchImpl(`${this.relayUrl}/api/v1/cloud/squad/orders?${params}`, {
        headers: { Authorization: `Bearer ${this.pairingKey}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (wait && isTimeoutError(error)) {
        this.longPollSupported = true;
        return { orders: [], held: true, status: 0 };
      }
      if (isNetworkError(error)) {
        throw new PairingError("unreachable", unreachableMessage(this.relayUrl));
      }
      throw error;
    }

    if (response.status === 401 || response.status === 403) {
      throw new PairingError("invalid_key", invalidKeyMessage(response.status));
    }
    if ((response.status === 400 || response.status === 422) && wait) {
      await response.text().catch(() => "");
      return { orders: [], held: false, status: response.status, rejectedWait: true };
    }
    if (!response.ok) {
      throw new PairingError(
        "unreachable",
        `Mission Control at ${this.relayUrl} returned HTTP ${response.status}. Try again in a moment.`
      );
    }

    const body = await response.json().catch(() => ({}));
    const orders = ordersFromBody(body);
    const elapsed = Date.now() - started;
    let held = false;
    if (wait && this.longPoll !== false) {
      if (body && (body.long_poll === true || body.wait === true)) {
        this.longPollSupported = true;
        held = orders.length === 0 ? elapsed >= this.probeMs : true;
      } else if (body && (body.long_poll === false || body.wait === false)) {
        this.longPollSupported = false;
        held = false;
      } else if (this.longPoll === "auto" && orders.length === 0 && elapsed < this.probeMs && seconds >= 1) {
        this.longPollSupported = false;
        held = false;
      } else if (elapsed >= this.probeMs) {
        this.longPollSupported = true;
        held = true;
      }
    }
    return { orders, held, status: response.status };
  }

  async pullOrders() {
    const preferWait = this.longPoll !== false && this.longPollSupported !== false;
    if (!preferWait) {
      const plain = await this.requestOrders({ wait: false });
      return { ...plain, held: false };
    }
    const first = await this.requestOrders({ wait: true });
    if (first.rejectedWait) {
      this.longPollSupported = false;
      this.log("server rejected ?wait=, using plain polling");
      const plain = await this.requestOrders({ wait: false });
      return { ...plain, held: false };
    }
    return first;
  }

  async reportResult(orderId, result) {
    const status = result.error ? "failed" : "executed";
    const payload = {
      status,
      ...(result.reply ? { reply: result.reply } : {}),
      ...(result.error ? { error: result.error } : {}),
    };
    try {
      const response = await this.fetchImpl(
        `${this.relayUrl}/api/v1/cloud/squad/orders/${encodeURIComponent(orderId)}/result`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.pairingKey}`,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10_000),
        }
      );
      if (response.status === 401 || response.status === 403) {
        throw new PairingError("invalid_key", invalidKeyMessage(response.status));
      }
      if (!response.ok) {
        this.log(`result report HTTP ${response.status}`);
        return false;
      }
      return true;
    } catch (error) {
      if (error instanceof PairingError) throw error;
      this.log("result report failed", error.message);
      return false;
    }
  }

  async executeOrder(order) {
    const directive = order.directive || order.text || order.message || "";
    const mission = order.mission || order.slug || activeMission(this.lastState);
    const body = {
      message: directive,
      text: directive,
      ...(mission ? { mission, sender: "user" } : {}),
    };

    let response;
    try {
      response = await this.fetchImpl(`${this.tocUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      if (isNetworkError(error)) {
        const down = new PairingError("chat_down", chatDownMessage(this.tocUrl));
        await this.reportResult(order.id, { error: down.message });
        throw down;
      }
      throw error;
    }

    if (response.status === 404) {
      const down = new PairingError("chat_down", chatDownMessage(this.tocUrl));
      await this.reportResult(order.id, { error: down.message });
      throw down;
    }

    let result;
    if (response.ok) {
      result = await response.json().catch(() => ({}));
    } else {
      const errText = await response.text().catch(() => "");
      result = { error: `Local squad chat returned HTTP ${response.status} ${errText}`.trim() };
    }

    const reply = result.reply || result.text || result.content || "";
    const reported = {
      ...(reply ? { reply } : {}),
      ...(result.error ? { error: result.error } : {}),
    };
    if (!reported.reply && !reported.error) reported.reply = reply || "ok";
    const ok = await this.reportResult(order.id, reported);
    if (ok && !reported.error) this.remember(order.id);
    return { id: order.id, ...reported, reported: ok };
  }

  remember(id) {
    this.seen.add(id);
    if (this.seen.size > 500) {
      const first = this.seen.values().next().value;
      this.seen.delete(first);
    }
  }

  /**
   * One push, one pull, and every new order.
   * Used by the run loop and by tests with a mocked server.
   */
  async tick() {
    const state = await this.readStateForHeartbeat();
    await this.pushState(state);
    const pulled = await this.pullOrders();
    const results = [];
    let activity = false;
    for (const order of pulled.orders) {
      if (!order || order.id == null) continue;
      if (order.status && order.status !== "pending") continue;
      if (this.seen.has(order.id)) continue;
      this.log("order", order.id);
      const result = await this.executeOrder(order);
      results.push(result);
      activity = true;
    }
    const held = Boolean(pulled.held) && this.longPollSupported === true;
    this.orderDelay = nextDelay({
      previous: this.orderDelay,
      hadActivity: activity,
      errored: false,
      succeeded: true,
      held,
    });
    return {
      results,
      activity,
      held,
      sleepMs: held ? 0 : this.orderDelay,
      orderDelay: this.orderDelay,
      longPollSupported: this.longPollSupported,
    };
  }

  noteError(error) {
    const message = error instanceof Error ? error.message : String(error);
    const fatal = error instanceof PairingError && error.code === "invalid_key";
    if (fatal) this.fatal = true;
    this.publish({
      phase: fatal ? "error" : "connected",
      connected: this.lastHeartbeatAt != null && !fatal,
      lastError: message,
      lastHeartbeatAt: this.lastHeartbeatAt,
    });
    console.error(message);
  }

  installSignals() {
    const shutdown = async (signal) => {
      this.log(`${signal} received`);
      await this.stop();
      process.exit(0);
    };
    process.once("SIGINT", () => {
      shutdown("SIGINT");
    });
    process.once("SIGTERM", () => {
      shutdown("SIGTERM");
    });
  }

  async ensureLocal() {
    const result = await ensureLocalSquad({
      tocUrl: this.tocUrl,
      fetchImpl: this.fetchImpl,
      findCli: this.findCli,
      spawnImpl: this.spawnImpl,
      sleep: this.sleep,
      attempts: this.tocAttempts,
      log: (...args) => this.info(...args),
    });
    this.spawnedToc = result.spawned;
    this.tocChild = result.child;
    return result;
  }

  async startForeground() {
    this.running = true;
    this.installSignals();
    this.publish({ phase: "starting", connected: false, lastError: null, startedAt: new Date().toISOString() });
    try {
      await this.ensureLocal();
      await this.heartbeat();
    } catch (error) {
      this.publish({
        phase: "error",
        connected: false,
        lastError: error.message,
      });
      throw error;
    }

    this.publish({
      phase: "connected",
      connected: true,
      lastError: null,
      lastHeartbeatAt: this.lastHeartbeatAt,
    });
    this.info(`Connected. Heartbeat every ${HEARTBEAT_MS / 1000}s. Orders use ${this.longPoll === false ? "plain polling" : "long-poll when the server supports ?wait="}.`);

    this.heartbeatTimer = setInterval(() => {
      return this.heartbeat().catch((error) => {
        this.noteError(error);
        if (error instanceof PairingError && error.code === "invalid_key") {
          this.running = false;
        }
      });
    }, HEARTBEAT_MS);
    if (typeof this.heartbeatTimer.unref === "function") this.heartbeatTimer.unref();

    const brainReady = this.pushBrain().catch((error) => this.noteBrainError(error));
    this.startBrainWatch();
    const memoryLoop = this.runMemoryLoop();

    while (this.running) {
      let held = false;
      try {
        const cycle = await this.pullAndExecute();
        held = cycle.held;
        this.publish({
          phase: "connected",
          connected: true,
          lastError: null,
          lastHeartbeatAt: this.lastHeartbeatAt,
          orderDelayMs: this.orderDelay,
        });
      } catch (error) {
        this.orderDelay = nextDelay({ previous: this.orderDelay, errored: true });
        this.noteError(error);
        if (error instanceof PairingError && error.code === "invalid_key") {
          this.running = false;
          break;
        }
      }
      if (!this.running) break;
      if (!held) await this.sleep(this.orderDelay);
    }
    await this.stop();
    await memoryLoop;
    await brainReady;
  }

  async readStateForHeartbeat() {
    try {
      return await this.readState();
    } catch (error) {
      this.log("local state unavailable", error instanceof Error ? error.message : error);
      return undefined;
    }
  }

  async heartbeat() {
    const state = await this.readStateForHeartbeat();
    await this.pushState(state);
    this.publish({
      phase: "connected",
      connected: true,
      lastHeartbeatAt: this.lastHeartbeatAt,
      lastError: null,
    });
  }

  async pullAndExecute() {
    const pulled = await this.pullOrders();
    let activity = false;
    for (const order of pulled.orders) {
      if (!order || order.id == null) continue;
      if (order.status && order.status !== "pending") continue;
      if (this.seen.has(order.id)) continue;
      await this.executeOrder(order);
      activity = true;
    }
    const held = Boolean(pulled.held) && this.longPollSupported === true;
    this.orderDelay = nextDelay({
      previous: this.orderDelay,
      hadActivity: activity,
      errored: false,
      succeeded: true,
      held,
    });
    return { held, activity };
  }

  noteBrainError(error) {
    if (error instanceof PairingError && error.code === "invalid_key") {
      this.running = false;
      this.noteError(error);
      return;
    }
    this.log("brain push failed", error instanceof Error ? error.message : error);
  }

  /** Full allowlisted set, once at startup and again after a debounced change. */
  async pushBrain() {
    const root = this.resolveTfnRoot();
    if (!root) return { skipped: true };
    const files = collectBrainFiles(root);
    const response = await this.fetchImpl(`${this.relayUrl}/api/v1/cloud/squad/brain`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.pairingKey}`,
      },
      body: JSON.stringify({ files, prune: true }),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 401 || response.status === 403) {
      throw new PairingError("invalid_key", invalidKeyMessage(response.status));
    }
    if (!response.ok) {
      throw new PairingError("unreachable", unreachableMessage(this.relayUrl));
    }
    return response.json().catch(() => ({}));
  }

  scheduleBrainPush() {
    if (this.brainTimer) this.clearSchedule(this.brainTimer);
    this.brainTimer = this.schedule(() => {
      this.brainTimer = null;
      this.brainPushPromise = this.pushBrain().catch((error) => this.noteBrainError(error));
    }, this.brainDebounceMs);
    if (this.brainTimer && typeof this.brainTimer.unref === "function") this.brainTimer.unref();
  }

  startBrainWatch() {
    const root = this.resolveTfnRoot();
    if (!root) return;
    for (const name of ["brain", "missions"]) {
      const dir = path.join(root, name);
      try {
        if (!statSync(dir).isDirectory()) continue;
        const watcher = watch(dir, { recursive: true }, () => this.scheduleBrainPush());
        if (typeof watcher.unref === "function") watcher.unref();
        this.brainWatchers.push(watcher);
      } catch {
        // The directory may not exist yet. The startup push still runs.
      }
    }
  }

  async runMemoryLoop() {
    while (this.running) {
      let held = false;
      try {
        const cycle = await this.pullMemoryOnce();
        held = cycle.held;
      } catch (error) {
        if (!this.running) break;
        this.noteError(error);
        if (error instanceof PairingError && error.code === "invalid_key") {
          this.running = false;
          break;
        }
      }
      if (!this.running) break;
      if (!held) await this.sleep(this.memoryDelay);
    }
  }

  async pullMemoryOnce() {
    try {
      const cycle = await this.pullMemory();
      this.memoryDelay = nextDelay({
        previous: this.memoryDelay,
        hadActivity: cycle.activity,
        errored: false,
        succeeded: true,
        held: cycle.held,
      });
      return cycle;
    } catch (error) {
      this.memoryDelay = nextDelay({ previous: this.memoryDelay, errored: true });
      throw error;
    }
  }

  async pullMemory() {
    const seconds = waitSeconds();
    const url = `${this.relayUrl}/api/v1/cloud/squad/memory?wait=${seconds}`;
    const started = Date.now();
    let response;
    try {
      response = await this.fetchImpl(url, {
        headers: { Authorization: `Bearer ${this.pairingKey}` },
        signal: combineSignals([
          AbortSignal.timeout((seconds + 5) * 1000),
          this.memoryAbort.signal,
        ]),
      });
    } catch (error) {
      if (!this.running && this.memoryAbort.signal.aborted) {
        return { held: false, activity: false };
      }
      if (isTimeoutError(error)) return { held: true, activity: false };
      if (isNetworkError(error)) throw new PairingError("unreachable", unreachableMessage(this.relayUrl));
      throw error;
    }
    if (response.status === 401 || response.status === 403) {
      throw new PairingError("invalid_key", invalidKeyMessage(response.status));
    }
    if (!response.ok) {
      throw new PairingError("unreachable", unreachableMessage(this.relayUrl));
    }
    const body = await response.json().catch(() => ({}));
    const reads = body && Array.isArray(body.reads) ? body.reads : [];
    let activity = false;
    for (const read of reads) {
      if (!read || typeof read.id !== "string" || !read.id) continue;
      const answer = memoryAnswer(this.resolveTfnRoot(), read);
      await this.postMemoryAnswer(read.id, answer);
      activity = true;
    }
    const elapsed = Date.now() - started;
    const held = reads.length === 0 ? elapsed >= this.probeMs : false;
    return { held, activity };
  }

  async postMemoryAnswer(id, answer) {
    const response = await this.fetchImpl(
      `${this.relayUrl}/api/v1/cloud/squad/memory/${encodeURIComponent(id)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.pairingKey}`,
        },
        body: JSON.stringify(answer),
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (response.status === 401 || response.status === 403) {
      throw new PairingError("invalid_key", invalidKeyMessage(response.status));
    }
    if (response.status === 404) {
      this.log("memory read is not waiting", id);
      return;
    }
    if (!response.ok) {
      throw new PairingError("unreachable", unreachableMessage(this.relayUrl));
    }
  }

  async stop() {
    this.running = false;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    if (this.brainTimer) this.clearSchedule(this.brainTimer);
    this.brainTimer = null;
    for (const watcher of this.brainWatchers) {
      try {
        watcher.close();
      } catch {
        // The watch may already be closed.
      }
    }
    this.brainWatchers = [];
    if (this.memoryAbort && !this.memoryAbort.signal.aborted) this.memoryAbort.abort();
    if (this.spawnedToc && this.tocChild && typeof this.tocChild.kill === "function") {
      try {
        this.tocChild.kill("SIGTERM");
      } catch {
        // The squad process may already have exited.
      }
    }
    this.publish({ phase: this.fatal ? "error" : "stopped", connected: false });
    this.log("stopped");
  }
}
