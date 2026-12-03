import type { FastifyInstance } from "fastify";
import type { SuitesResponse } from "../../shared/types.js";
import type { AppContext } from "../context.js";

export function registerSuitesRoute(app: FastifyInstance, context: AppContext): void {
  app.get("/api/suites", async (): Promise<SuitesResponse> => ({
    suites: context.suites.suites,
    warnings: context.suites.warnings,
  }));
}
