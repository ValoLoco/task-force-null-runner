/** Fast poll after an order or a state change. */
export const FAST_MS = 500;

/** Cap while the squad is idle and the server is answering immediately. */
export const IDLE_MAX_MS = 15_000;

/** Push a heartbeat at least this often so the site stays Connected. */
export const HEARTBEAT_MS = 4_000;

export const ERROR_MIN_MS = 1_000;
export const ERROR_MAX_MS = 60_000;

/**
 * Next sleep (or long-poll wait) after one cycle.
 * Activity snaps back to a short delay. Idle doubles up to IDLE_MAX_MS.
 * Errors double from at least ERROR_MIN_MS up to ERROR_MAX_MS.
 */
export function nextDelay({ previous = FAST_MS, hadActivity = false, errored = false } = {}) {
  if (errored) {
    const base = Math.max(previous, ERROR_MIN_MS);
    return Math.min(base * 2, ERROR_MAX_MS);
  }
  if (hadActivity) return FAST_MS;
  const base = Math.max(previous, FAST_MS);
  return Math.min(base * 2, IDLE_MAX_MS);
}

/** Seconds to send as `?wait=`, matching the idle delay and at least 1. */
export function waitSeconds(delayMs) {
  const ms = Number.isFinite(delayMs) ? delayMs : FAST_MS;
  return Math.max(1, Math.min(30, Math.round(ms / 1000)));
}
