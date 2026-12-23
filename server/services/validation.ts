import type { BenchPreset, LogSource, RunRequest, TargetMode } from "../../shared/types.js";
import { HttpError } from "./httpError.js";
import { assertAllowedBaseUrl, assertAllowedRemoteApiUrl } from "./url.js";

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

function readOptionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") {
    throw new HttpError(400, "invalid_request", `${field} must be a boolean.`);
  }
  return value;
}

const BENCH_PRESETS: BenchPreset[] = ["calibration", "context-sweep", "concurrency"];

export function parseRunRequest(body: unknown, allowRemote = false): RunRequest {
  if (!isRecord(body)) throw new HttpError(400, "invalid_request", "Request body must be a JSON object.");
  const mode = body.mode;
  if (mode !== "single" && mode !== "suite" && mode !== "bench") {
    throw new HttpError(400, "invalid_request", 'mode must be "single", "suite", or "bench".');
  }

  const targetModeRaw = body.targetMode;
  if (targetModeRaw !== undefined && targetModeRaw !== "local" && targetModeRaw !== "remote") {
    throw new HttpError(400, "invalid_request", 'targetMode must be "local" or "remote".');
  }
  const targetMode: TargetMode = targetModeRaw === "remote" ? "remote" : "local";

  const request: RunRequest = { mode, ...(targetModeRaw !== undefined ? { targetMode } : {}) };
  if (body.systemPrompt !== undefined) {
    request.systemPrompt = readString(body.systemPrompt, "systemPrompt", 0, 8000);
  }
  const temperature = readOptionalNumber(body.temperature, "temperature", 0, 2);
  if (temperature !== undefined) request.temperature = temperature;
  const topP = readOptionalNumber(body.topP, "topP", 0, 1);
  if (topP !== undefined) request.topP = topP;
  const maxTokens = readOptionalNumber(body.maxTokens, "maxTokens", 1, 32768);
  if (maxTokens !== undefined) request.maxTokens = Math.round(maxTokens);
  const includeLlamaExtras = readOptionalBoolean(body.includeLlamaExtras, "includeLlamaExtras");
  if (includeLlamaExtras !== undefined) request.includeLlamaExtras = includeLlamaExtras;
  const topK = readOptionalNumber(body.topK, "topK", 0, 1000);
  if (topK !== undefined) request.topK = Math.round(topK);
  const minP = readOptionalNumber(body.minP, "minP", 0, 1);
  if (minP !== undefined) request.minP = minP;
  const repeatPenalty = readOptionalNumber(body.repeatPenalty, "repeatPenalty", 0, 5);
  if (repeatPenalty !== undefined) request.repeatPenalty = repeatPenalty;
  const seed = readOptionalNumber(body.seed, "seed", -1, 2_147_483_647);
  if (seed !== undefined) request.seed = Math.round(seed);
  const cachePrompt = readOptionalBoolean(body.cachePrompt, "cachePrompt");
  if (cachePrompt !== undefined) request.cachePrompt = cachePrompt;
  const ignoreEos = readOptionalBoolean(body.ignoreEos, "ignoreEos");
  if (ignoreEos !== undefined) request.ignoreEos = ignoreEos;
  const timingsPerToken = readOptionalBoolean(body.timingsPerToken, "timingsPerToken");
  if (timingsPerToken !== undefined) request.timingsPerToken = timingsPerToken;

  if (body.model !== undefined) {
    request.model = readString(body.model, "model", 0, 200).trim();
  }
  if (body.apiKey !== undefined) {
    request.apiKey = readString(body.apiKey, "apiKey", 0, 512).trim();
  }

  if (body.baseUrl !== undefined) {
    if (typeof body.baseUrl !== "string") throw new HttpError(400, "invalid_request", "baseUrl must be a string.");
    try {
      request.baseUrl =
        targetMode === "remote"
          ? assertAllowedRemoteApiUrl(body.baseUrl)
          : assertAllowedBaseUrl(body.baseUrl, allowRemote);
    } catch (error) {
      throw new HttpError(400, "invalid_base_url", error instanceof Error ? error.message : "Invalid URL.");
    }
  }

  if (mode === "single") {
    request.prompt = readString(body.prompt, "prompt", 1, 20000);
  } else if (mode === "suite") {
    request.suiteId = readString(body.suiteId, "suiteId", 1, 120);
  } else {
    const presetRaw = body.benchPreset;
    if (presetRaw !== undefined) {
      if (typeof presetRaw !== "string" || !BENCH_PRESETS.includes(presetRaw as BenchPreset)) {
        throw new HttpError(400, "invalid_request", 'benchPreset must be "calibration", "context-sweep", or "concurrency".');
      }
      request.benchPreset = presetRaw as BenchPreset;
    } else {
      request.benchPreset = "calibration";
    }
    const warmup = readOptionalNumber(body.warmup, "warmup", 0, 5);
    if (warmup !== undefined) request.warmup = Math.round(warmup);
    const iterations = readOptionalNumber(body.iterations, "iterations", 1, 10);
    if (iterations !== undefined) request.iterations = Math.round(iterations);
    const concurrency = readOptionalNumber(body.concurrency, "concurrency", 1, 16);
    if (concurrency !== undefined) request.concurrency = Math.round(concurrency);
    const decodeTokens = readOptionalNumber(body.decodeTokens, "decodeTokens", 16, 4096);
    if (decodeTokens !== undefined) request.decodeTokens = Math.round(decodeTokens);
    if (body.contextSizes !== undefined) {
      if (!Array.isArray(body.contextSizes) || body.contextSizes.length === 0 || body.contextSizes.length > 8) {
        throw new HttpError(400, "invalid_request", "contextSizes must be an array of 1 to 8 token counts.");
      }
      request.contextSizes = body.contextSizes.map((entry, idx) => {
        const num = readOptionalNumber(entry, `contextSizes[${idx}]`, 64, 131072);
        if (num === undefined) throw new HttpError(400, "invalid_request", `contextSizes[${idx}] is required.`);
        return Math.round(num);
      });
    }
    if (body.prompt !== undefined) {
      request.prompt = readString(body.prompt, "prompt", 1, 20000);
    }
  }
  return request;
}

export interface SettingsPatch {
  baseUrl?: string;
  targetMode?: TargetMode;
  remoteBaseUrl?: string;
  remoteModel?: string;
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
  if (body.targetMode !== undefined) {
    if (body.targetMode !== "local" && body.targetMode !== "remote") {
      throw new HttpError(400, "invalid_request", 'targetMode must be "local" or "remote".');
    }
    patch.targetMode = body.targetMode;
  }
  if (body.remoteBaseUrl !== undefined) {
    if (typeof body.remoteBaseUrl !== "string") {
      throw new HttpError(400, "invalid_request", "remoteBaseUrl must be a string.");
    }
    const trimmed = body.remoteBaseUrl.trim();
    if (!trimmed) {
      patch.remoteBaseUrl = "";
    } else {
      try {
        patch.remoteBaseUrl = assertAllowedRemoteApiUrl(trimmed);
      } catch (error) {
        throw new HttpError(400, "invalid_base_url", error instanceof Error ? error.message : "Invalid Remote API URL.");
      }
    }
  }
  if (body.remoteModel !== undefined) {
    if (typeof body.remoteModel !== "string") {
      throw new HttpError(400, "invalid_request", "remoteModel must be a string.");
    }
    patch.remoteModel = body.remoteModel.trim().slice(0, 200);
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

export const MAX_RUN_NOTE_LENGTH = 280;

export function parseRunNote(body: unknown): { note: string | null } {
  if (!isRecord(body)) throw new HttpError(400, "invalid_request", "Request body must be a JSON object.");
  const raw = body.note;
  if (raw === null || raw === undefined) return { note: null };
  if (typeof raw !== "string") throw new HttpError(400, "invalid_request", "note must be a string or null.");
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length > MAX_RUN_NOTE_LENGTH) {
    throw new HttpError(400, "invalid_request", `note must be at most ${MAX_RUN_NOTE_LENGTH} characters.`);
  }
  return { note: normalized.length > 0 ? normalized : null };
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
