import IIntegration from "../integration";
import Fastify, { FastifyError, FastifyInstance } from "fastify";
import CompanionServerAPIv1 from "./api/v1";
import { MemoryStoreSchema, StoreSchema } from "~shared/store/schema";
import Conf from "conf";
import { WebContentsView } from "electron";
import { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { Server as SocketIOServer } from "socket.io";
import cors from "@fastify/cors";
import MemoryStore from "../../memory-store";
import log from "electron-log";
import { isDefinedAPIError } from "./api-shared/errors";
import { clearAuthTokenCache, readStoredAuthTokens } from "./api-shared/auth";
import { isLocalHostHeader, isTrustedCompanionOrigin } from "./api-shared/origin";

export default class CompanionServer implements IIntegration {
  private listenIp = "127.0.0.1";
  private listenPort = 9863;
  private fastifyServer: FastifyInstance;
  private store: Conf<StoreSchema>;
  private memoryStore: MemoryStore<MemoryStoreSchema>;
  private ytmView: WebContentsView;
  private storeListener: (() => void) | null = null;

  private createServer() {
    const corsWildcardEnabled = this.store.get("integrations.companionServerCORSWildcardEnabled", false) === true;
    this.fastifyServer = Fastify().withTypeProvider<TypeBoxTypeProvider>();
    // CORS controls whether a page can read a response, not whether the request is processed.
    const allowClient = (host: string | undefined, origin: string | undefined) =>
      isLocalHostHeader(host) && (corsWildcardEnabled || isTrustedCompanionOrigin(origin));
    this.fastifyServer.addHook("onRequest", (request, reply, done) => {
      if (!allowClient(request.headers.host, request.headers.origin)) {
        reply.code(403).send({ error: "FORBIDDEN" });
        return;
      }
      done();
    });
    this.fastifyServer.register(cors, {
      origin: corsWildcardEnabled ? "*" : false
    });
    const io = new SocketIOServer(this.fastifyServer.server, {
      transports: ["websocket"],
      allowUpgrades: false,
      // While this is websocket only we still apply cors just in case
      cors: {
        origin: corsWildcardEnabled ? "*" : false
      },
      // The cors option above does not apply to WebSocket upgrades, which browsers allow cross-origin.
      // Without this any website could open a socket to the companion server.
      allowRequest: (request, callback) => {
        callback(null, allowClient(request.headers.host, request.headers.origin));
      }
    });
    this.fastifyServer.decorate("io", io);
    this.fastifyServer.addHook("preClose", async () => {
      // Close upgraded connections before Fastify waits for HTTP clients to drain.
      io.engine.close();
    });
    this.fastifyServer.addHook("onClose", async () => {
      await io.close();
    });
    this.fastifyServer.register(CompanionServerAPIv1, {
      prefix: "/api/v1",
      getYtmView: () => {
        return this.ytmView;
      },
      getStore: () => {
        return this.store;
      },
      getMemoryStore: () => {
        return this.memoryStore;
      }
    });
    this.fastifyServer.setErrorHandler((error: FastifyError, request, reply) => {
      if (!isDefinedAPIError(error)) {
        if (!error.statusCode || error.statusCode >= 500) {
          log.error("Companion API request failed");
          reply.send(new Error("An internal server error occurred"));
          return;
        }
      }

      reply.send(error);
    });
    this.fastifyServer.get("/metadata", (request, reply) => {
      reply.send({
        apiVersions: ["v1"]
      });
    });

    // Disconnect connections to the default namespace. API clients use the
    // authenticated versioned namespace instead.
    io.on("connection", socket => socket.disconnect());
  }

  public provide(store: Conf<StoreSchema>, memoryStore: MemoryStore<MemoryStoreSchema>, ytmView: WebContentsView): void {
    this.store = store;
    this.memoryStore = memoryStore;
    this.ytmView = ytmView;
  }

  public async enable() {
    if (!this.memoryStore.get("safeStorageAvailable")) {
      log.info("Refusing to enable Companion Server Integration with reason: safeStorage unavailable");
      return;
    }

    if (this.fastifyServer) return;
    this.createServer();
    const server = this.fastifyServer;
    try {
      await server.listen({ host: this.listenIp, port: this.listenPort });
    } catch (error) {
      log.error("Companion server failed to start", error);
      if (this.fastifyServer === server) await this.disable();
      return;
    }
    // A quick off/on while listen() was pending may already have replaced this server.
    if (this.fastifyServer !== server) return;
    this.storeListener = this.store.onDidChange("integrations", (newState, oldState) => {
      if (newState.companionServerAuthTokens === oldState?.companionServerAuthTokens) return;

      clearAuthTokenCache();
      const validTokenIds = new Set<string>();
      try {
        for (const token of readStoredAuthTokens(newState.companionServerAuthTokens)) validTokenIds.add(token.id);
      } catch {
        log.warn("Could not read companion authorization data while refreshing active connections");
      }
      // The desktop server has one local authenticated namespace. Revoking a
      // device should take effect immediately, without waiting on other sockets.
      for (const socket of server.io.of("/api/v1/realtime").sockets.values()) {
        if (!validTokenIds.has(socket.data.tokenId)) socket.disconnect(true);
      }
    });
  }

  public async disable() {
    const server = this.fastifyServer;
    if (!server) return;
    this.fastifyServer = null;
    this.storeListener?.();
    this.storeListener = null;
    try {
      await server.close();
    } catch (error) {
      log.warn("Companion server failed to close cleanly", error);
    } finally {
      clearAuthTokenCache();
    }
  }

  public getYTMScripts(): { name: string; script: string }[] {
    return [];
  }
}
