import type { FastifyInstance } from "fastify";
import type { RunEvent } from "../../shared/types.js";
import type { AppContext } from "../context.js";
import { HttpError } from "../services/httpError.js";
import { attachSse } from "../services/sse.js";
import { parseRunRequest } from "../services/validation.js";

export function registerRunsRoutes(app: FastifyInstance, context: AppContext): void {
  app.post("/api/run", async (request, reply) => {
    const input = parseRunRequest(request.body, context.config.allowRemote);
    const prepared = await context.runner.prepare(input);
    const client = attachSse(reply);
    client.onClose(() => context.runner.stop(prepared.runId));

    try {
      await context.runner.run(prepared, (event: RunEvent) => client.send(event.type, event));
    } catch (error) {
      client.send("run.error", {
        type: "run.error",
        runId: prepared.runId,
        index: null,
        code: error instanceof HttpError ? error.code : "internal_error",
        message: error instanceof Error ? error.message : "Unexpected run failure.",
      });
    } finally {
      client.close();
    }
  });

  app.post("/api/run/:id/stop", async (request) => {
    const params = request.params as { id?: string };
    const runId = params.id ?? "";
    return { stopped: context.runner.stop(runId) };
  });
}
