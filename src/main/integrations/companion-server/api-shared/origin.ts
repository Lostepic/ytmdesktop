/** Only accept a loopback authority, not a URL with credentials, a path or a query. */
export function isLocalHostHeader(host: string | undefined): boolean {
  if (typeof host !== "string") return false;
  const match = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i.exec(host);
  return !!match && (match[1] === undefined || Number(match[1]) <= 65535);
}

/**
 * Native clients send no Origin, and local web views (such as a Stream Deck
 * property inspector) send "null", a file: origin or a loopback origin.
 * These checks complement, but never replace, pairing and token verification.
 */
export function isTrustedCompanionOrigin(origin: string | string[] | undefined): boolean {
  if (origin === undefined || origin === "null" || origin === "file://" || origin === "file:///") return true;
  if (typeof origin !== "string") return false;
  const match = /^https?:\/\/([^/]+)\/?$/i.exec(origin);
  return !!match && isLocalHostHeader(match[1]);
}
