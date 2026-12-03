import type { FastifyInstance } from "fastify";
import type { AppContext } from "../context.js";
import { attachSse } from "../services/sse.js";

export function registerTelemetryRoute(app: FastifyInstance, context: AppContext): void {
  app.get("/api/telemetry", (_request, reply) => {
    const client = attachSse(reply);
    const unsubscribe = context.telemetry.subscribe((frame) => client.send("telemetry", frame));
    client.onClose(unsubscribe);
  });
}
