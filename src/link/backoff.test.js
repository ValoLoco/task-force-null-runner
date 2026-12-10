import assert from "node:assert/strict";
import test from "node:test";
import { FAST_MS, IDLE_MAX_MS, ERROR_MAX_MS, nextDelay, waitSeconds } from "./backoff.js";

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

test("wait seconds track the delay and stay in range", () => {
  assert.equal(waitSeconds(500), 1);
  assert.equal(waitSeconds(4000), 4);
  assert.equal(waitSeconds(15_000), 15);
  assert.equal(waitSeconds(120_000), 30);
});
