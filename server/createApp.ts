import fs from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import type { AppContext } from "./context.js";
import { HttpError } from "./services/httpError.js";
import { registerHealthRoute } from "./routes/health.js";
import { registerHistoryRoutes } from "./routes/history.js";
import { registerLogsRoute } from "./routes/logs.js";
import { registerModelRoute } from "./routes/model.js";
import { registerRunsRoutes } from "./routes/runs.js";
import { registerSettingsRoute } from "./routes/settings.js";
import { registerSuitesRoute } from "./routes/suites.js";
import { registerTelemetryRoute } from "./routes/telemetry.js";

export async function createApp(context: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    bodyLimit: 1_000_000,
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) {
      reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
      return;
    }
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
      const message = error instanceof Error ? error.message : "Bad request.";
      reply.code(statusCode).send({ error: { code: "bad_request", message } });
      return;
    }
    console.error("[moss-pulse] request failed", request.method, request.url, error);
    reply.code(500).send({ error: { code: "internal_error", message: "Unexpected server error." } });
  });

  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    return payload;
  });

  registerHealthRoute(app, context);
  registerModelRoute(app, context);
  registerTelemetryRoute(app, context);
  registerLogsRoute(app, context);
  registerRunsRoutes(app, context);
  registerHistoryRoutes(app, context);
  registerSuitesRoute(app, context);
  registerSettingsRoute(app, context);

  const indexFile = path.join(context.config.clientDir, "index.html");
  if (fs.existsSync(indexFile)) {
    await app.register(fastifyStatic, {
      root: context.config.clientDir,
      prefix: "/",
      wildcard: false,
      index: ["index.html"],
      maxAge: "1h",
    });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith("/api/")) {
        reply.code(404).send({ error: { code: "not_found", message: "Unknown API route." } });
        return;
      }
      reply.sendFile("index.html");
    });
  } else {
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith("/api/")) {
        reply.code(404).send({ error: { code: "not_found", message: "Unknown API route." } });
        return;
      }
      reply
        .code(404)
        .type("text/plain")
        .send("Moss Pulse UI bundle not found. Run `npm run build` first, or use `npm run dev`.");
    });
  }

  return app;
}
