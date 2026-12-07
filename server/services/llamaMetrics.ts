import type { EngineTelemetry } from "../../shared/types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse Prometheus text exposition format emitted by llama-server `/metrics`.
 * Aggregates duplicate labeled series into sums by metric name.
 */
export function parsePrometheusMetrics(text: string): Map<string, number> {
  const metrics = new Map<string, number>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([A-Za-z_:][A-Za-z0-9_:]*)(?:\{[^}]*\})?\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|[Nn][Aa][Nn]|[+-]?[Ii][Nn][Ff])(?:\s+\d+)?$/.exec(
      line,
    );
    if (!match?.[1] || !match[2]) continue;
    const value = Number(match[2]);
    if (!Number.isFinite(value)) continue;
    const key = match[1];
    metrics.set(key, (metrics.get(key) ?? 0) + value);
  }
  return metrics;
}

export interface SlotsSummary {
  slotsTotal: number | null;
  slotsBusy: number | null;
}

/** Parse llama-server `/slots` array into total and busy slot counts. */
export function parseSlotsPayload(raw: unknown): SlotsSummary {
  if (!Array.isArray(raw)) return { slotsTotal: null, slotsBusy: null };
  let total = 0;
  let busy = 0;
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    total += 1;
    if (entry.is_processing === true || entry.state === 1) {
      busy += 1;
    }
  }
  return {
    slotsTotal: total,
    slotsBusy: busy,
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function readMetric(map: Map<string, number>, name: string): number | null {
  const direct = map.get(name);
  if (direct !== undefined) return direct;
  const prefixed = map.get(`llamacpp:${name}`);
  return prefixed !== undefined ? prefixed : null;
}

export function buildEngineTelemetry(
  baseUrl: string,
  metricsText: string | null,
  slotsPayload: unknown,
  reason: string | null = null,
): EngineTelemetry {
  const parsedMetrics = metricsText ? parsePrometheusMetrics(metricsText) : null;
  const slots = parseSlotsPayload(slotsPayload);

  if ((!parsedMetrics || parsedMetrics.size === 0) && slots.slotsTotal === null) {
    return {
      available: false,
      baseUrl,
      slotsTotal: null,
      slotsBusy: null,
      requestsProcessing: null,
      requestsDeferred: null,
      promptTokensTotal: null,
      promptTokensCachedTotal: null,
      kvCacheHitRatio: null,
      tokensPredictedTotal: null,
      nTokensMax: null,
      promptTokensPerSec: null,
      predictedTokensPerSec: null,
      speculativeAcceptanceRate: null,
      reason: reason ?? "llama-server /metrics and /slots are unavailable",
    };
  }

  const map = parsedMetrics ?? new Map<string, number>();
  const promptTokensTotal = readMetric(map, "prompt_tokens_total");
  const promptTokensCachedTotal = readMetric(map, "prompt_tokens_cached_total");
  const totalPromptSeen =
    promptTokensTotal !== null && promptTokensCachedTotal !== null
      ? promptTokensTotal + promptTokensCachedTotal
      : null;
  const kvCacheHitRatio =
    totalPromptSeen !== null && totalPromptSeen > 0 && promptTokensCachedTotal !== null
      ? round4(promptTokensCachedTotal / totalPromptSeen)
      : null;

  const draftTokens = readMetric(map, "spec_decode_num_draft_tokens_total");
  const acceptedTokens = readMetric(map, "spec_decode_num_accepted_tokens_total");
  const speculativeAcceptanceRate =
    draftTokens !== null && draftTokens > 0 && acceptedTokens !== null
      ? round4(acceptedTokens / draftTokens)
      : null;

  const requestsProcessing = readMetric(map, "requests_processing");
  const slotsBusy = slots.slotsBusy ?? requestsProcessing;

  const promptTps = readMetric(map, "prompt_tokens_seconds");
  const predictedTps = readMetric(map, "predicted_tokens_seconds");

  return {
    available: true,
    baseUrl,
    slotsTotal: slots.slotsTotal,
    slotsBusy,
    requestsProcessing,
    requestsDeferred: readMetric(map, "requests_deferred"),
    promptTokensTotal,
    promptTokensCachedTotal,
    kvCacheHitRatio,
    tokensPredictedTotal: readMetric(map, "tokens_predicted_total"),
    nTokensMax: readMetric(map, "n_tokens_max"),
    promptTokensPerSec: promptTps === null ? null : round2(promptTps),
    predictedTokensPerSec: predictedTps === null ? null : round2(predictedTps),
    speculativeAcceptanceRate,
    reason: null,
  };
}

export async function fetchEngineTelemetry(
  baseUrl: string,
  timeoutMs = 1500,
): Promise<EngineTelemetry> {
  const [metricsRes, slotsRes] = await Promise.all([
    fetch(`${baseUrl}/metrics`, { signal: AbortSignal.timeout(timeoutMs) })
      .then(async (res) => (res.ok ? res.text() : null))
      .catch(() => null),
    fetch(`${baseUrl}/slots`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    })
      .then(async (res) => (res.ok ? res.json() : null))
      .catch(() => null),
  ]);

  return buildEngineTelemetry(baseUrl, metricsRes, slotsRes);
}
