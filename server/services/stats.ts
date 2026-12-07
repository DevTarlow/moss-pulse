import type { MetricSummaryStats, StepBenchmarkStats, StepMetrics } from "../../shared/types.js";

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Linear-interpolation percentile on a pre-sorted ascending array. */
export function quantile(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return round2(sorted[0] ?? 0);
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const lo = sorted[base] ?? 0;
  const hi = sorted[base + 1] ?? lo;
  return round2(lo + rest * (hi - lo));
}

export function summarizeSeries(values: ReadonlyArray<number | null | undefined>): MetricSummaryStats {
  const valid = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (valid.length === 0) {
    return {
      count: 0,
      mean: null,
      median: null,
      p95: null,
      min: null,
      max: null,
      stddev: null,
      cvPct: null,
    };
  }
  const sorted = [...valid].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / sorted.length;
  const variance =
    sorted.length > 1
      ? sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (sorted.length - 1)
      : 0;
  const stddev = Math.sqrt(variance);
  const cvPct = mean > 0 ? round2((stddev / mean) * 100) : null;

  return {
    count: sorted.length,
    mean: round2(mean),
    median: quantile(sorted, 0.5),
    p95: quantile(sorted, 0.95),
    min: round2(sorted[0] ?? 0),
    max: round2(sorted[sorted.length - 1] ?? 0),
    stddev: round2(stddev),
    cvPct,
  };
}

export function computeBenchmarkStats(
  measured: readonly StepMetrics[],
  warmupCount: number,
): StepBenchmarkStats {
  return {
    warmupCount,
    iterations: measured.length,
    decodeTps: summarizeSeries(measured.map((m) => m.decodeTps)),
    promptTps: summarizeSeries(measured.map((m) => m.promptTps)),
    ttftMs: summarizeSeries(measured.map((m) => m.ttftMs)),
    tpotMs: summarizeSeries(measured.map((m) => m.tpotMs)),
    itlP95Ms: summarizeSeries(measured.map((m) => m.itlP95Ms)),
  };
}

/**
 * Build a deterministic, non-repeating calibration prompt sized to approximately
 * `targetTokens` (~4 chars per token in typical BPE vocabularies).
 */
export function buildCalibrationPrompt(targetTokens: number, instruction?: string): string {
  const header =
    instruction?.trim() ||
    "Continue the numbered calibration stream cleanly without commentary:";
  const targetChars = Math.max(64, Math.round(targetTokens * 3.8));
  const lines: string[] = [header];
  let totalChars = header.length + 1;
  let seq = 1;
  // Deterministic 32-bit LCG so every token chunk is varied and defeats prefix compression/repeat collapse.
  let state = (targetTokens * 2654435761) >>> 0;
  const words = [
    "moss", "fern", "lichen", "cedar", "basalt", "stream", "quartz", "canopy",
    "spruce", "mist", "granite", "hollow", "ridge", "amber", "pebble", "frond",
  ];
  while (totalChars < targetChars) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const w1 = words[state & 15] ?? "moss";
    const w2 = words[(state >>> 4) & 15] ?? "fern";
    const line = `${seq}:${w1}-${w2}-${(state >>> 8) & 0xfff}`;
    lines.push(line);
    totalChars += line.length + 1;
    seq += 1;
  }
  return lines.join(" ");
}
