import type { FastifyInstance } from "fastify";
import type { BaselineResponse, RunHistoryResponse } from "../../shared/types.js";
import type { AppContext } from "../context.js";
import { HttpError } from "../services/httpError.js";
import { parseHistoryQuery, parseRunNote } from "../services/validation.js";

function readRunId(body: unknown): string {
  if (typeof body !== "object" || body === null) {
    throw new HttpError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const runId = (body as { runId?: unknown }).runId;
  if (typeof runId !== "string" || !runId.trim()) {
    throw new HttpError(400, "invalid_request", "runId is required.");
  }
  return runId;
}

export function registerHistoryRoutes(app: FastifyInstance, context: AppContext): void {
  app.get("/api/runs", async (request): Promise<RunHistoryResponse> => {
    const query = parseHistoryQuery(request.query);
    const settings = await context.settings.get();
    return {
      runs: context.db.listRuns(query),
      baselineRunId: settings.baselineRunId,
    };
  });

  app.get("/api/runs/:id", async (request) => {
    const params = request.params as { id?: string };
    const run = context.db.getRun(params.id ?? "");
    if (!run) throw new HttpError(404, "run_not_found", "Run not found.");
    return { run };
  });

  app.patch("/api/runs/:id", async (request) => {
    const params = request.params as { id?: string };
    const { note } = parseRunNote(request.body);
    const run = context.db.updateRunNote(params.id ?? "", note);
    if (!run) throw new HttpError(404, "run_not_found", "Run not found.");
    return { run };
  });

  app.get("/api/baseline", async (): Promise<BaselineResponse> => {
    const settings = await context.settings.get();
    const run = settings.baselineRunId ? context.db.getRun(settings.baselineRunId) : null;
    return { run };
  });

  app.post("/api/baseline", async (request): Promise<BaselineResponse> => {
    const runId = readRunId(request.body);
    const run = context.db.getRun(runId);
    if (!run) throw new HttpError(404, "run_not_found", "Run not found.");
    await context.settings.update({ baselineRunId: runId });
    return { run };
  });

  app.delete("/api/baseline", async (): Promise<BaselineResponse> => {
    await context.settings.update({ baselineRunId: null });
    return { run: null };
  });
}
