import type { FastifyInstance } from "fastify";
import type { AppContext } from "../context.js";
import { attachSse } from "../services/sse.js";

export function registerLogsRoute(app: FastifyInstance, context: AppContext): void {
  app.get("/api/logs", (_request, reply) => {
    const client = attachSse(reply);
    const unsubscribe = context.logs.subscribe((event) => {
      client.send(event.type === "status" ? "log.status" : "log.line", event);
    });
    client.onClose(unsubscribe);
  });

  app.post("/api/logs/retry", async () => {
    context.logs.retry();
    return { ok: true };
  });
}
