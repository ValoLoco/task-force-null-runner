/** Fast poll after an order, a held long-poll, or a cleared error. */
export const FAST_MS = 500;

/** Cap while plain polls are idle and the server is answering immediately. */
export const IDLE_MAX_MS = 15_000;

/** Push a heartbeat at least this often so the site stays Connected. */
export const HEARTBEAT_MS = 4_000;

/** `orders?wait=` hold. Matches the server hold. */
export const HOLD_SEC = 15;

export const ERROR_MIN_MS = 1_000;
export const ERROR_MAX_MS = 60_000;

/**
 * Next sleep after one orders cycle. The long-poll query uses HOLD_SEC, not this value.
 * Idle plain polls double up to IDLE_MAX_MS.
 * An order, or a poll the server actually held, resets to FAST_MS.
 * A successful poll also clears an error delay that has grown past the idle cap.
 * Errors double from at least ERROR_MIN_MS up to ERROR_MAX_MS.
 */
export function nextDelay({
  previous = FAST_MS,
  hadActivity = false,
  errored = false,
  succeeded = false,
  held = false,
} = {}) {
  if (errored) {
    const base = Math.max(previous, ERROR_MIN_MS);
    return Math.min(base * 2, ERROR_MAX_MS);
  }
  if (hadActivity || held) return FAST_MS;
  if (succeeded && previous > IDLE_MAX_MS) return FAST_MS;
  const base = Math.max(previous, FAST_MS);
  return Math.min(base * 2, IDLE_MAX_MS);
}

/** Seconds to send as `orders?wait=`. Always the 15s server hold. */
export function waitSeconds() {
  return HOLD_SEC;
}
