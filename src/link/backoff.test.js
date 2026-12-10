import assert from "node:assert/strict";
import test from "node:test";
import { FAST_MS, HOLD_SEC, IDLE_MAX_MS, ERROR_MAX_MS, nextDelay, waitSeconds } from "./backoff.js";

test("idle backoff doubles and then holds at the cap", () => {
  let delay = FAST_MS;
  const seen = [delay];
  for (let i = 0; i < 8; i += 1) {
    delay = nextDelay({ previous: delay, hadActivity: false });
    seen.push(delay);
  }
  assert.deepEqual(seen.slice(0, 6), [500, 1000, 2000, 4000, 8000, 15000]);
  assert.equal(seen.at(-1), IDLE_MAX_MS);
  assert.ok(seen.every((value, index) => index === 0 || value >= seen[index - 1]));
});

test("activity snaps the delay back to the fast poll", () => {
  const idle = nextDelay({ previous: 8000, hadActivity: false });
  assert.equal(idle, IDLE_MAX_MS);
  assert.equal(nextDelay({ previous: idle, hadActivity: true }), FAST_MS);
});

test("errors back off from one second up to a minute", () => {
  let delay = FAST_MS;
  const seen = [];
  for (let i = 0; i < 8; i += 1) {
    delay = nextDelay({ previous: delay, errored: true });
    seen.push(delay);
  }
  assert.equal(seen[0], 2000);
  assert.equal(seen.at(-1), ERROR_MAX_MS);
  assert.ok(seen.every((value) => value >= 1000 && value <= ERROR_MAX_MS));
});

test("long-poll wait matches the 15s server hold", () => {
  assert.equal(HOLD_SEC, 15);
  assert.equal(waitSeconds(500), 15);
  assert.equal(waitSeconds(4000), 15);
  assert.equal(waitSeconds(15_000), 15);
  assert.equal(waitSeconds(120_000), 15);
});

test("backoff grows, caps, and resets on an order or a successful poll", () => {
  let delay = FAST_MS;
  const seen = [delay];
  for (let i = 0; i < 8; i += 1) {
    delay = nextDelay({ previous: delay, hadActivity: false, succeeded: true });
    seen.push(delay);
  }
  assert.deepEqual(seen.slice(0, 6), [500, 1000, 2000, 4000, 8000, 15000]);
  assert.equal(seen.at(-1), IDLE_MAX_MS);

  assert.equal(nextDelay({ previous: IDLE_MAX_MS, hadActivity: true, succeeded: true }), FAST_MS);
  assert.equal(nextDelay({ previous: 8000, held: true, succeeded: true }), FAST_MS);

  const errored = nextDelay({ previous: 8000, errored: true });
  assert.equal(errored, 16_000);
  assert.equal(nextDelay({ previous: errored, succeeded: true }), FAST_MS);
});
