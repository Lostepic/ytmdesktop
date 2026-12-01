const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Whether a Host header names this machine's loopback interface, with any port. */
export function isLocalHostHeader(host: string | undefined): boolean {
  if (typeof host !== "string" || host.length === 0 || host.length > 255) return false;
  try {
    return LOCAL_HOSTNAMES.has(new URL(`http://${host}`).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Whether a WebSocket handshake may proceed when the CORS wildcard setting is off.
 *
 * Native clients send no Origin, and local web views (such as a Stream Deck
 * property inspector) send "null", a file: origin or a loopback origin. Only a
 * page served from a real website is turned away.
 */
export function isTrustedSocketOrigin(origin: string | string[] | undefined): boolean {
  if (origin === undefined) return true;
  if (typeof origin !== "string") return false;
  if (origin === "null") return true;
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return true;
    return LOCAL_HOSTNAMES.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}
