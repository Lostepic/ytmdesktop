import crypto from "crypto";
import { safeStorage } from "electron";
import Conf from "conf";
import { FastifyReply, FastifyRequest, HookHandlerDoneFunction } from "fastify";
import { StoreSchema } from "../../../../shared/store/schema";
import type { AuthToken, CompanionSummary } from "../../../../shared/integrations/companion-server/types";

const codeCount = 10_000;
const codeLifetimeMs = 60_000;
type Pairing = { appId: string; appVersion: string; appName: string };
const temporaryCodeMap = new Map<string, { data: Pairing; expiresAt: number; timer: NodeJS.Timeout }>();

export function clearTemporaryAuthCodes() {
  for (const { timer } of temporaryCodeMap.values()) clearTimeout(timer);
  temporaryCodeMap.clear();
}

function activePairing(code: string) {
  const entry = temporaryCodeMap.get(code);
  if (!entry || Date.now() < entry.expiresAt) return entry;
  // Enforce the deadline even when the main process has not run the timer yet.
  clearTimeout(entry.timer);
  temporaryCodeMap.delete(code);
  return undefined;
}

export async function getTemporaryAuthCode(appId: string, appVersion: string, appName: string) {
  // Reserve synchronously. A collision must not delay the connector or overwrite another pairing.
  const start = crypto.randomInt(codeCount);
  for (let offset = 0; offset < codeCount; offset++) {
    const code = String((start + offset) % codeCount).padStart(4, "0");
    if (activePairing(code)) continue;

    const timer = setTimeout(() => {
      if (temporaryCodeMap.get(code)?.timer === timer) temporaryCodeMap.delete(code);
    }, codeLifetimeMs);
    timer.unref();
    temporaryCodeMap.set(code, { data: { appId, appVersion, appName }, expiresAt: Date.now() + codeLifetimeMs, timer });
    return code;
  }
  return null;
}

export function getIsTemporaryAuthCodeValidAndRemove(appId: string, code: string) {
  const entry = activePairing(code);
  if (!entry || entry.data.appId !== appId) return false;
  clearTimeout(entry.timer);
  temporaryCodeMap.delete(code);
  return entry.data;
}

export function readStoredAuthTokens(encrypted: string | null): AuthToken[] {
  if (encrypted == null || encrypted === "") return [];
  try {
    const decoded: unknown = JSON.parse(safeStorage.decryptString(Buffer.from(encrypted, "hex")));
    if (Array.isArray(decoded) && decoded.every(entry => typeof entry?.token === "string" && typeof entry.id === "string")) return decoded;
  } catch {
    // Storage and JSON errors can include sensitive data. Never forward their details to the log.
  }
  throw new Error("Companion authorizations could not be read");
}

function writeStoredAuthTokens(store: Conf<StoreSchema>, tokens: AuthToken[]) {
  const encrypted = safeStorage.encryptString(JSON.stringify(tokens)).toString("hex");
  store.set("integrations.companionServerAuthTokens", encrypted);
}

export function listCompanions(store: Conf<StoreSchema>): CompanionSummary[] {
  const tokens = readStoredAuthTokens(store.get("integrations").companionServerAuthTokens);
  return tokens.map(({ id, appId, appName, appVersion }) => ({ id, appId, appName, appVersion }));
}

export function revokeCompanion(store: Conf<StoreSchema>, id: string): boolean {
  // A connector may have paired again since Settings opened. Only remove the exact pairing shown.
  const tokens = readStoredAuthTokens(store.get("integrations").companionServerAuthTokens);
  const remaining = tokens.filter(token => token.id !== id);
  if (remaining.length === tokens.length) return false;
  writeStoredAuthTokens(store, remaining);
  return true;
}

export function createAuthToken(store: Conf<StoreSchema>, appId: string, appVersion: string, appName: string) {
  // Never replace existing pairings with a new list if encrypted storage is temporarily unavailable.
  const authTokens = readStoredAuthTokens(store.get("integrations").companionServerAuthTokens).filter(token => token.appId !== appId);

  const token = crypto.randomBytes(256).toString("hex");
  const tokenId = crypto.randomUUID();
  authTokens.push({
    appId,
    appName,
    appVersion,
    id: tokenId,
    token: crypto.createHash("sha256").update(token).digest("hex"),
    metadata: {
      version: 1
    }
  });

  writeStoredAuthTokens(store, authTokens);

  return token;
}

// Decrypting and parsing the token list is comparatively expensive and used to run for every request.
// The decoded list is kept until the encrypted value in the store changes.
let cachedEncryptedTokens: string | null = null;
const cachedTokenIds = new Map<string, string>();

export function clearAuthTokenCache() {
  cachedEncryptedTokens = null;
  cachedTokenIds.clear();
}

function getTokenIds(store: Conf<StoreSchema>): Map<string, string> {
  const encryptedTokens = store.get("integrations")?.companionServerAuthTokens;
  if (typeof encryptedTokens !== "string" || !encryptedTokens) {
    clearAuthTokenCache();
    return cachedTokenIds;
  }
  if (encryptedTokens === cachedEncryptedTokens) return cachedTokenIds;

  clearAuthTokenCache();
  try {
    for (const entry of readStoredAuthTokens(encryptedTokens)) cachedTokenIds.set(entry.token, entry.id);
    cachedEncryptedTokens = encryptedTokens;
  } catch {
    // Fail closed, but let the next request retry the same ciphertext after storage recovers.
  }
  return cachedTokenIds;
}

export function isAuthValid(store: Conf<StoreSchema>, authToken: unknown): [boolean, string] {
  // Socket clients choose the type of their handshake token. Anything but a
  // non-empty string of a sane length is rejected before it reaches the hash.
  if (typeof authToken !== "string" || authToken.length === 0 || authToken.length > 2048) return [false, null];

  const authTokenHash = crypto.createHash("sha256").update(authToken).digest("hex");
  const id = getTokenIds(store).get(authTokenHash);
  return id === undefined ? [false, null] : [true, id];
}

export function isAuthValidMiddleware(store: Conf<StoreSchema>, request: FastifyRequest, response: FastifyReply, next: HookHandlerDoneFunction) {
  const authToken = request.headers.authorization;
  if (!authToken) {
    response.code(401);
    response.send({
      error: "UNAUTHORIZED"
    });
    return;
  }

  const [validSession, tokenId] = isAuthValid(store, authToken);

  if (validSession) {
    request.authId = tokenId;
    next();
  } else {
    response.code(401);
    response.send({
      error: "UNAUTHORIZED"
    });
  }
}
