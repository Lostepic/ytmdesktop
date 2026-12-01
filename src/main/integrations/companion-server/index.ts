import IIntegration from "../integration";
import Fastify, { FastifyError, FastifyInstance } from "fastify";
import CompanionServerAPIv1 from "./api/v1";
import { MemoryStoreSchema, StoreSchema } from "~shared/store/schema";
import Conf from "conf";
import { safeStorage, WebContentsView } from "electron";
import { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { AuthToken } from "~shared/integrations/companion-server/types";
import { DefaultEventsMap, RemoteSocket, Server as SocketIOServer } from "socket.io";
import cors from "@fastify/cors";
import MemoryStore from "../../memory-store";
import log from "electron-log";
import { isDefinedAPIError } from "./api-shared/errors";
import { isLocalHostHeader, isTrustedSocketOrigin } from "./api-shared/origin";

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
    // The server only listens on loopback, so every legitimate client addresses it by a loopback name.
    // Any other Host header means a browser was pointed here through DNS rebinding.
    this.fastifyServer.addHook("onRequest", (request, reply, done) => {
      if (!isLocalHostHeader(request.headers.host)) {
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
        callback(null, isLocalHostHeader(request.headers.host) && (corsWildcardEnabled || isTrustedSocketOrigin(request.headers.origin)));
      }
    });
    this.fastifyServer.decorate("io", io);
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
          log.error(error);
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

    if (!this.fastifyServer || (this.fastifyServer && !this.fastifyServer.server.listening)) {
      this.createServer();
      try {
        await this.fastifyServer.listen({
          host: this.listenIp,
          port: this.listenPort
        });
      } catch (error) {
        log.error("Companion server failed to start", error);
        await this.fastifyServer.close().catch((): void => undefined);
        this.fastifyServer = null;
        return;
      }
      this.storeListener = this.store.onDidChange("integrations", async (newState, oldState) => {
        if (newState.companionServerAuthTokens === oldState?.companionServerAuthTokens) return;

        const encryptedTokens = newState.companionServerAuthTokens;
        let validTokenIds: string[] = [];
        try {
          validTokenIds = encryptedTokens
            ? JSON.parse(safeStorage.decryptString(Buffer.from(encryptedTokens, "hex"))).map((authToken: AuthToken) => authToken.id)
            : [];
        } catch (error) {
          log.warn("Could not read companion authorization data while refreshing active connections", error);
        }
        if (this.fastifyServer.server.listening) {
          const namespaces = this.fastifyServer.io._nsps.keys();
          let sockets: RemoteSocket<DefaultEventsMap, { tokenId: string }>[] = [];

          for (const namespace of namespaces) {
            const namespacedSockets = await this.fastifyServer.io.of(namespace).fetchSockets();
            sockets = sockets.concat(namespacedSockets);
          }

          for (const socket of sockets) {
            if (!validTokenIds.includes(socket.data.tokenId)) {
              socket.disconnect(true);
            }
          }
        }
      });
    }
  }

  public async disable() {
    if (this.fastifyServer) {
      await this.fastifyServer.close().catch(error => log.warn("Companion server failed to close cleanly", error));
      if (this.storeListener) {
        this.storeListener();
        this.storeListener = null;
      }
      this.fastifyServer = null;
    }
  }

  public getYTMScripts(): { name: string; script: string }[] {
    return [];
  }
}
