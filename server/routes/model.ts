import type { FastifyInstance } from "fastify";
import type { RemoteModelsResponse } from "../../shared/types.js";
import type { AppContext } from "../context.js";
import { HttpError } from "../services/httpError.js";
import { assertAllowedRemoteApiUrl } from "../services/url.js";

function extractModelIds(payload: unknown): string[] {
  const list = Array.isArray(payload)
    ? payload
    : typeof payload === "object" && payload !== null && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    let id: string | null = null;
    if (typeof entry === "string") {
      id = entry.trim();
    } else if (typeof entry === "object" && entry !== null) {
      const candidate = (entry as { id?: unknown; name?: unknown }).id ?? (entry as { name?: unknown }).name;
      if (typeof candidate === "string") id = candidate.trim();
    }
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

export function registerModelRoute(app: FastifyInstance, context: AppContext): void {
  app.get("/api/model-props", async (request) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const settings = await context.settings.get();
    const requested = typeof query.baseUrl === "string" ? query.baseUrl.trim() : "";
    const props = await context.modelProps.probe(requested || settings.baseUrl);
    if (!requested) context.telemetry.setTargetBaseUrl(props.baseUrl);
    return props;
  });

  app.post("/api/remote-models", async (request): Promise<RemoteModelsResponse> => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const settings = await context.settings.get();
    const rawBaseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : settings.remoteBaseUrl ?? "";
    let baseUrl: string;
    try {
      baseUrl = assertAllowedRemoteApiUrl(rawBaseUrl);
    } catch (error) {
      throw new HttpError(400, "invalid_base_url", error instanceof Error ? error.message : "Invalid Remote API URL.");
    }
    const providedKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    const apiKey = providedKey || context.config.remoteApiKey || "";
    const headers: Record<string, string> = { accept: "application/json" };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;

    const started = Date.now();
    try {
      const response = await fetch(`${baseUrl}/models`, {
        headers,
        signal: AbortSignal.timeout(8000),
      });
      const latencyMs = Date.now() - started;
      if (!response.ok) {
        return {
          models: [],
          latencyMs,
          error: `/models returned HTTP ${response.status} — enter the model name manually.`,
        };
      }
      const payload: unknown = await response.json();
      const models = extractModelIds(payload);
      return {
        models,
        latencyMs,
        error: models.length === 0 ? "/models returned no model IDs — enter the model name manually." : null,
      };
    } catch (error) {
      return {
        models: [],
        latencyMs: Date.now() - started,
        error:
          error instanceof Error && error.name === "TimeoutError"
            ? "/models timed out — enter the model name manually."
            : `/models unavailable: ${error instanceof Error ? error.message : "request failed"}`,
      };
    }
  });
}
