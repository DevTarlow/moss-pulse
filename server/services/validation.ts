import type { LogSource, RunRequest } from "../../shared/types.js";
import { HttpError } from "./httpError.js";
import { assertAllowedBaseUrl } from "./url.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== "string") throw new HttpError(400, "invalid_request", `${field} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length < min) throw new HttpError(400, "invalid_request", `${field} is required.`);
  if (trimmed.length > max) throw new HttpError(400, "invalid_request", `${field} is too long.`);
  return value;
}

function readOptionalNumber(value: unknown, field: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new HttpError(400, "invalid_request", `${field} must be a number.`);
  }
  if (value < min || value > max) {
    throw new HttpError(400, "invalid_request", `${field} must be between ${min} and ${max}.`);
  }
  return value;
}

export function parseRunRequest(body: unknown): RunRequest {
  if (!isRecord(body)) throw new HttpError(400, "invalid_request", "Request body must be a JSON object.");
  const mode = body.mode;
  if (mode !== "single" && mode !== "suite") {
    throw new HttpError(400, "invalid_request", 'mode must be "single" or "suite".');
  }

  const request: RunRequest = { mode };
  if (body.systemPrompt !== undefined) {
    request.systemPrompt = readString(body.systemPrompt, "systemPrompt", 0, 8000);
  }
  const temperature = readOptionalNumber(body.temperature, "temperature", 0, 2);
  if (temperature !== undefined) request.temperature = temperature;
  const maxTokens = readOptionalNumber(body.maxTokens, "maxTokens", 1, 32768);
  if (maxTokens !== undefined) request.maxTokens = Math.round(maxTokens);
  if (body.baseUrl !== undefined) {
    if (typeof body.baseUrl !== "string") throw new HttpError(400, "invalid_request", "baseUrl must be a string.");
    try {
      request.baseUrl = assertAllowedBaseUrl(body.baseUrl, true);
    } catch (error) {
      throw new HttpError(400, "invalid_base_url", error instanceof Error ? error.message : "Invalid URL.");
    }
  }

  if (mode === "single") {
    request.prompt = readString(body.prompt, "prompt", 1, 20000);
  } else {
    request.suiteId = readString(body.suiteId, "suiteId", 1, 120);
  }
  return request;
}

export interface SettingsPatch {
  baseUrl?: string;
  logSource?: Partial<LogSource>;
}

export function parseSettingsPatch(body: unknown, allowRemote: boolean): SettingsPatch {
  if (!isRecord(body)) throw new HttpError(400, "invalid_request", "Request body must be a JSON object.");
  const patch: SettingsPatch = {};
  if (body.baseUrl !== undefined) {
    if (typeof body.baseUrl !== "string") throw new HttpError(400, "invalid_request", "baseUrl must be a string.");
    try {
      patch.baseUrl = assertAllowedBaseUrl(body.baseUrl, allowRemote);
    } catch (error) {
      throw new HttpError(400, "invalid_base_url", error instanceof Error ? error.message : "Invalid URL.");
    }
  }
  if (body.logSource !== undefined) {
    if (!isRecord(body.logSource)) {
      throw new HttpError(400, "invalid_request", "logSource must be an object.");
    }
    const source = body.logSource;
    const next: Partial<LogSource> = {};
    if (source.kind !== undefined) {
      if (source.kind !== "journal" && source.kind !== "file") {
        throw new HttpError(400, "invalid_request", 'logSource.kind must be "journal" or "file".');
      }
      next.kind = source.kind;
    }
    if (source.unit !== undefined) {
      if (typeof source.unit !== "string") throw new HttpError(400, "invalid_request", "logSource.unit must be a string.");
      next.unit = source.unit;
    }
    if (source.filePath !== undefined) {
      if (typeof source.filePath !== "string") {
        throw new HttpError(400, "invalid_request", "logSource.filePath must be a string.");
      }
      next.filePath = source.filePath;
    }
    patch.logSource = next;
  }
  if (Object.keys(patch).length === 0) {
    throw new HttpError(400, "invalid_request", "No settings were provided.");
  }
  return patch;
}

export function parseHistoryQuery(query: unknown): { sort: "decode_tps" | "prompt_tps" | "ttft_ms" | "peak_vram_mb" | "created_at"; direction: "asc" | "desc"; limit: number } {
  const record = isRecord(query) ? query : {};
  const rawSort = typeof record.sort === "string" ? record.sort : "created_at";
  const allowed = ["decode_tps", "prompt_tps", "ttft_ms", "peak_vram_mb", "created_at"] as const;
  type Sort = (typeof allowed)[number];
  const sort: Sort = (allowed as readonly string[]).includes(rawSort) ? (rawSort as Sort) : "created_at";
  const direction = record.dir === "asc" ? "asc" : "desc";
  const rawLimit = typeof record.limit === "string" ? Number(record.limit) : 50;
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.round(rawLimit), 1), 200) : 50;
  return { sort, direction, limit };
}
