import { spawn, execSync } from "child_process";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export class PairingDaemon {
  constructor({ pairingKey, relayUrl, tocUrl, debug = false }) {
    this.pairingKey = pairingKey;
    this.relayUrl = relayUrl.replace(/\/$/, "");
    this.tocUrl = tocUrl.replace(/\/$/, "");
    this.debug = debug;
    this.running = false;
    this.tocProcess = null;
    this.pollInterval = null;
    this.reconnectDelay = 3000;
    this.maxReconnectDelay = 60000;
    this.lastOrderIds = new Set();
  }

  log(...args) {
    if (this.debug) console.log("[tfn:link]", new Date().toISOString(), ...args);
  }

  error(...args) {
    console.error("[tfn:link:error]", new Date().toISOString(), ...args);
  }

  async start() {
    this.running = true;
    this.setupSignalHandlers();

    this.log("Starting TFN pairing daemon");
    this.log(`Pairing key: ${this.pairingKey}`);
    this.log(`Relay URL: ${this.relayUrl}`);
    this.log(`TOC URL: ${this.tocUrl}`);

    await this.ensureTocRunning();
    this.startPolling();
  }

  setupSignalHandlers() {
    const shutdown = async (signal) => {
      this.log(`${signal} received, shutting down...`);
      this.running = false;
      await this.stop();
      process.exit(0);
    };

    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
  }

  async ensureTocRunning() {
    try {
      const response = await fetch(`${this.tocUrl}/api/state`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        this.log("TOC already running");
        return;
      }
    } catch {
      // TOC not running, will start it
    }

    this.log("Starting local TOC (tfn toc --web)...");
    this.tocProcess = spawn("tfn", ["toc", "--web"], {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, TFN_NO_BROWSER: "1" },
    });

    this.tocProcess.stdout?.on("data", (data) => this.log("TOC:", data.toString().trim()));
    this.tocProcess.stderr?.on("data", (data) => this.error("TOC:", data.toString().trim()));

    // Wait for TOC to be ready
    for (let i = 0; i < 30; i++) {
      try {
        const response = await fetch(`${this.tocUrl}/api/state`, { signal: AbortSignal.timeout(1000) });
        if (response.ok) {
          this.log("TOC started successfully");
          return;
        }
      } catch {
        // Wait and retry
      }
      await new Promise((r) => setTimeout(r, 1000));
    }

    throw new Error("TOC failed to start within 30 seconds");
  }

  startPolling() {
    this.log("Starting 3s polling loop");
    this.pollLoop();
  }

  async pollLoop() {
    while (this.running) {
      try {
        await this.pollOnce();
        this.reconnectDelay = 3000; // Reset on success
      } catch (err) {
        this.error("Poll error:", err.message);
        this.log(`Reconnecting in ${this.reconnectDelay / 1000}s...`);
        await new Promise((r) => setTimeout(r, this.reconnectDelay));
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.maxReconnectDelay);
      }

      if (this.running) {
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  async pollOnce() {
    // 1. Fetch local state from TOC
    let state;
    try {
      const response = await fetch(`${this.tocUrl}/api/state`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`TOC state fetch failed: ${response.status}`);
      state = await response.json();
    } catch (err) {
      throw new Error(`Failed to fetch TOC state: ${err.message}`);
    }

    // 2. Push state to relay
    try {
      const pushResponse = await fetch(`${this.relayUrl}/api/v1/cloud/squad/push`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.pairingKey}`,
        },
        body: JSON.stringify({
          state,
          timestamp: Date.now(),
          version: "1.0",
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (!pushResponse.ok) {
        const err = await pushResponse.text();
        throw new Error(`Push failed: ${pushResponse.status} ${err}`);
      }

      const pushResult = await pushResponse.json();
      this.log("State pushed:", pushResult.pending_orders_count, "pending orders");
    } catch (err) {
      throw new Error(`Failed to push state: ${err.message}`);
    }

    // 3. Poll for orders
    try {
      const ordersResponse = await fetch(
        `${this.relayUrl}/api/v1/cloud/squad/orders?limit=10`,
        {
          headers: {
            Authorization: `Bearer ${this.pairingKey}`,
          },
          signal: AbortSignal.timeout(10000),
        }
      );

      if (!ordersResponse.ok) {
        const err = await ordersResponse.text();
        throw new Error(`Orders fetch failed: ${ordersResponse.status} ${err}`);
      }

      const { orders } = await ordersResponse.json();

      // 4. Execute each order
      for (const order of orders) {
        if (this.lastOrderIds.has(order.id)) continue;
        this.lastOrderIds.add(order.id);

        this.log("Executing order:", order.id, order.directive);
        await this.executeOrder(order);
      }
    } catch (err) {
      throw new Error(`Failed to poll orders: ${err.message}`);
    }
  }

  async executeOrder(order) {
    try {
      // Forward to local TOC chat endpoint
      const chatResponse = await fetch(`${this.tocUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: order.directive }),
        signal: AbortSignal.timeout(30000),
      });

      let result;
      if (chatResponse.ok) {
        result = await chatResponse.json();
      } else {
        const errText = await chatResponse.text();
        result = { error: `TOC chat failed: ${chatResponse.status} ${errText}` };
      }

      // Report result back to relay
      await this.reportResult(order.id, result);
    } catch (err) {
      await this.reportResult(order.id, { error: err.message });
    }
  }

  async reportResult(orderId, result) {
    const status = result.error ? "failed" : "executed";
    const payload = {
      status,
      ...(result.reply && { reply: result.reply }),
      ...(result.error && { error: result.error }),
    };

    try {
      const response = await fetch(
        `${this.relayUrl}/api/v1/cloud/squad/orders/${orderId}/result`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.pairingKey}`,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10000),
        }
      );

      if (!response.ok) {
        const err = await response.text();
        this.error(`Result report failed: ${response.status} ${err}`);
      } else {
        this.log(`Order ${orderId} reported as ${status}`);
      }
    } catch (err) {
      this.error(`Failed to report result: ${err.message}`);
    }
  }

  async stop() {
    this.running = false;

    if (this.pollInterval) {
      clearInterval(this.pollInterval);
    }

    if (this.tocProcess) {
      this.log("Stopping TOC process...");
      this.tocProcess.kill("SIGTERM");
      try {
        await new Promise((resolve, reject) => {
          this.tocProcess.on("exit", resolve);
          setTimeout(() => reject(new Error("TOC shutdown timeout")), 5000);
        });
      } catch {
        this.tocProcess.kill("SIGKILL");
      }
    }

    this.log("Daemon stopped");
  }
}