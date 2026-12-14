import crypto from "crypto";
import { safeStorage } from "electron";
import Conf from "conf";
import { FastifyReply, FastifyRequest, HookHandlerDoneFunction } from "fastify";
import { StoreSchema } from "../../../../shared/store/schema";
import { AuthToken } from "../../../../shared/integrations/companion-server/types";

const codeCount = 10_000;
const codeLifetimeMs = 60_000;
type Pairing = { appId: string; appVersion: string; appName: string };
const temporaryCodeMap = new Map<string, { data: Pairing; expiresAt: number; timer: NodeJS.Timeout }>();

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

export function createAuthToken(store: Conf<StoreSchema>, appId: string, appVersion: string, appName: string) {
  let authTokens: AuthToken[] = [];
  try {
    authTokens = JSON.parse(safeStorage.decryptString(Buffer.from(store.get("integrations").companionServerAuthTokens, "hex")));
  } catch {
    /* authTokens will just be an empty array */
  }

  const currentTokenIndex = authTokens.findIndex(token => token.appId === appId);
  if (currentTokenIndex > -1) {
    authTokens.splice(currentTokenIndex, 1);
  }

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

  store.set("integrations.companionServerAuthTokens", safeStorage.encryptString(JSON.stringify(authTokens)).toString("hex"));

  return token;
}

// Decrypting and parsing the token list is comparatively expensive and used to run for every request.
// The decoded list is kept until the encrypted value in the store changes.
let cachedEncryptedTokens: string | null = null;
let cachedTokenIds = new Map<string, string>();

function getTokenIds(store: Conf<StoreSchema>): Map<string, string> {
  const encryptedTokens = store.get("integrations")?.companionServerAuthTokens;
  if (typeof encryptedTokens !== "string" || !encryptedTokens) {
    cachedEncryptedTokens = null;
    cachedTokenIds = new Map();
    return cachedTokenIds;
  }
  if (encryptedTokens === cachedEncryptedTokens) return cachedTokenIds;

  const tokenIds = new Map<string, string>();
  try {
    const authTokens: unknown = JSON.parse(safeStorage.decryptString(Buffer.from(encryptedTokens, "hex")));
    if (Array.isArray(authTokens)) {
      for (const authSession of authTokens as Partial<AuthToken>[]) {
        if (typeof authSession?.token === "string" && typeof authSession.id === "string") tokenIds.set(authSession.token, authSession.id);
      }
    }
  } catch {
    /* tokenIds will just be empty */
  }
  cachedEncryptedTokens = encryptedTokens;
  cachedTokenIds = tokenIds;
  return tokenIds;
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
