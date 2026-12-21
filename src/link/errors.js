export class PairingError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PairingError";
    this.code = code;
  }
}

export function invalidKeyMessage(status) {
  return `Pairing key was rejected by Mission Control (HTTP ${status}). Copy a new key from the site and run the link command again.`;
}

export function unreachableMessage(url) {
  return `Mission Control is unreachable at ${url}. This linker only needs outbound HTTPS. Check the host and try again.`;
}

export function chatDownMessage(tocUrl) {
  return `Local squad chat is not running at ${tocUrl}/api/chat. Start the squad with "tfn toc --web", or start your Grok Bot, then retry.`;
}

export function tocMissingMessage(tocUrl) {
  return `Local squad is not running at ${tocUrl}, and the Task Force Null CLI was not found on PATH. Install it from ValoLoco/task-force-null and run "tfn toc --web", or point --toc-url at a running squad. Outbound HTTPS is enough.`;
}

export function tocStartFailedMessage(detail) {
  return `Found the Task Force Null CLI but could not start "tfn toc --web" (${detail}).`;
}

export function tocTimeoutMessage(tocUrl, seconds) {
  return `The Task Force Null CLI did not open ${tocUrl} within ${seconds} seconds. Run "tfn toc --web" and check its output.`;
}

const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

export function isNetworkError(err) {
  if (!err) return false;
  const code = err.cause?.code || err.code;
  if (code && NETWORK_CODES.has(code)) return true;
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  const message = String(err.message || "");
  return /fetch failed|ECONNREFUSED|ENOTFOUND|timed out|timeout|network/i.test(message);
}

export function isTimeoutError(err) {
  if (!err) return false;
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  const code = err.cause?.code || err.code;
  return code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT" || /timed out|timeout/i.test(String(err.message || ""));
}
