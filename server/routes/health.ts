import type { FastifyInstance } from "fastify";
import type { HealthResponse } from "../../shared/types.js";
import type { AppContext } from "../context.js";

export function registerHealthRoute(app: FastifyInstance, context: AppContext): void {
  app.get("/api/health", async (): Promise<HealthResponse> => ({
    status: "ok",
    version: context.config.version,
    uptimeSec: Math.round((Date.now() - context.startedAt) / 1000),
    dbPath: context.config.dbPath,
    simulated: context.config.simulated,
    hasRemoteApiKeyEnv: Boolean(context.config.remoteApiKey),
  }));
}
