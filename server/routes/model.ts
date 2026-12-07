import type { FastifyInstance } from "fastify";
import type { AppContext } from "../context.js";

export function registerModelRoute(app: FastifyInstance, context: AppContext): void {
  app.get("/api/model-props", async (request) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const settings = await context.settings.get();
    const requested = typeof query.baseUrl === "string" ? query.baseUrl.trim() : "";
    const props = await context.modelProps.probe(requested || settings.baseUrl);
    if (!requested) context.telemetry.setTargetBaseUrl(props.baseUrl);
    return props;
  });
}
