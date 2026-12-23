import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type {
  HostLocality,
  MetricSummaryStats,
  RunHistorySort,
  RunMode,
  RunRow,
  StepBenchmarkStats,
  TargetMode,
} from "../../shared/types.js";

export interface InsertRunInput {
  suiteName: string;
  promptLabel: string;
  modelName: string | null;
  quant: string | null;
  ctxSize: number | null;
  gpuName: string | null;
  ttftMs: number | null;
  promptTps: number | null;
  decodeTps: number | null;
  thinkingTokens: number;
  outputTokens: number;
  peakVramMb: number | null;
  peakPowerW: number | null;
  peakTempC: number | null;
  sparkline: number[];
  runMode?: RunMode;
  targetMode?: TargetMode;
  baseUrl?: string | null;
  hostLocality?: HostLocality | null;
  systemFingerprint?: string | null;
  temperature?: number | null;
  seed?: number | null;
  cachePrompt?: boolean | null;
  cachedTokens?: number | null;
  promptTokens?: number | null;
  tpotMs?: number | null;
  itlP50Ms?: number | null;
  itlP95Ms?: number | null;
  itlP99Ms?: number | null;
  networkOverheadMs?: number | null;
  totalSlots?: number | null;
  validationPassed?: boolean | null;
  statsJson?: StepBenchmarkStats | null;
  note?: string | null;
}

export interface ListRunsOptions {
  sort: RunHistorySort;
  direction: "asc" | "desc";
  limit: number;
}

interface DbRunRow {
  id: string;
  created_at: string;
  suite_name: string;
  prompt_label: string;
  model_name: string | null;
  quant: string | null;
  ctx_size: number | null;
  gpu_name: string | null;
  ttft_ms: number | null;
  prompt_tps: number | null;
  decode_tps: number | null;
  thinking_tokens: number | null;
  output_tokens: number | null;
  peak_vram_mb: number | null;
  peak_power_w: number | null;
  peak_temp_c: number | null;
  sparkline_json: string;
  run_mode: string | null;
  target_mode: string | null;
  base_url: string | null;
  host_locality: string | null;
  system_fingerprint: string | null;
  temperature: number | null;
  seed: number | null;
  cache_prompt: number | null;
  cached_tokens: number | null;
  prompt_tokens: number | null;
  tpot_ms: number | null;
  itl_p50_ms: number | null;
  itl_p95_ms: number | null;
  itl_p99_ms: number | null;
  network_overhead_ms: number | null;
  total_slots: number | null;
  validation_passed: number | null;
  stats_json: string | null;
  note: string | null;
}

const SORT_COLUMNS: Record<RunHistorySort, string> = {
  decode_tps: "decode_tps",
  prompt_tps: "prompt_tps",
  ttft_ms: "ttft_ms",
  peak_vram_mb: "peak_vram_mb",
  created_at: "created_at",
};

function parseSparkline(raw: string): number[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  } catch {
    return [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const METRIC_SUMMARY_FIELDS = ["count", "mean", "median", "p95", "min", "max", "stddev", "cvPct"] as const;

function isMetricSummary(value: unknown): value is MetricSummaryStats {
  if (!isRecord(value)) return false;
  if (typeof value.count !== "number" || !Number.isFinite(value.count)) return false;
  return METRIC_SUMMARY_FIELDS.every((field) => {
    const entry = value[field];
    return entry === null || (typeof entry === "number" && Number.isFinite(entry));
  });
}

/**
 * Benchmark stats are persisted as JSON, so rows written by older or partial
 * builds may not match the current shape. Reject anything the UI can't render
 * instead of handing it to PulsePane.
 */
function parseStats(raw: string | null | undefined): StepBenchmarkStats | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (typeof parsed.warmupCount !== "number" || typeof parsed.iterations !== "number") return null;
    for (const field of ["decodeTps", "promptTps", "ttftMs", "tpotMs", "itlP95Ms"] as const) {
      if (!isMetricSummary(parsed[field])) return null;
    }
    return parsed as unknown as StepBenchmarkStats;
  } catch {
    return null;
  }
}

function toRunRow(row: DbRunRow): RunRow {
  return {
    id: row.id,
    createdAt: row.created_at,
    suiteName: row.suite_name,
    promptLabel: row.prompt_label,
    modelName: row.model_name,
    quant: row.quant,
    ctxSize: row.ctx_size,
    gpuName: row.gpu_name,
    ttftMs: row.ttft_ms,
    promptTps: row.prompt_tps,
    decodeTps: row.decode_tps,
    thinkingTokens: row.thinking_tokens,
    outputTokens: row.output_tokens,
    peakVramMb: row.peak_vram_mb,
    peakPowerW: row.peak_power_w,
    peakTempC: row.peak_temp_c,
    sparkline: parseSparkline(row.sparkline_json),
    runMode: row.run_mode === "suite" || row.run_mode === "bench" ? row.run_mode : "single",
    targetMode: row.target_mode === "remote" ? "remote" : "local",
    baseUrl: row.base_url ?? null,
    hostLocality: row.host_locality === "remote" ? "remote" : row.host_locality === "local" ? "local" : null,
    systemFingerprint: row.system_fingerprint ?? null,
    temperature: row.temperature ?? null,
    seed: row.seed ?? null,
    cachePrompt: row.cache_prompt === null ? null : row.cache_prompt === 1,
    cachedTokens: row.cached_tokens ?? null,
    promptTokens: row.prompt_tokens ?? null,
    tpotMs: row.tpot_ms ?? null,
    itlP50Ms: row.itl_p50_ms ?? null,
    itlP95Ms: row.itl_p95_ms ?? null,
    itlP99Ms: row.itl_p99_ms ?? null,
    networkOverheadMs: row.network_overhead_ms ?? null,
    totalSlots: row.total_slots ?? null,
    validationPassed: row.validation_passed === null ? null : row.validation_passed === 1,
    statsJson: parseStats(row.stats_json),
    note: row.note ?? null,
  };
}

const SCHEMA_V1 = `
  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    suite_name TEXT NOT NULL,
    prompt_label TEXT NOT NULL,
    model_name TEXT,
    quant TEXT,
    ctx_size INTEGER,
    gpu_name TEXT,
    ttft_ms REAL,
    prompt_tps REAL,
    decode_tps REAL,
    thinking_tokens INTEGER,
    output_tokens INTEGER,
    peak_vram_mb INTEGER,
    peak_power_w REAL,
    peak_temp_c INTEGER,
    sparkline_json TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX IF NOT EXISTS idx_runs_decode ON runs(decode_tps DESC);
  CREATE INDEX IF NOT EXISTS idx_runs_created ON runs(created_at DESC);
`;

const SCHEMA_V2_COLUMNS = [
  "ALTER TABLE runs ADD COLUMN run_mode TEXT NOT NULL DEFAULT 'single'",
  "ALTER TABLE runs ADD COLUMN base_url TEXT",
  "ALTER TABLE runs ADD COLUMN host_locality TEXT",
  "ALTER TABLE runs ADD COLUMN system_fingerprint TEXT",
  "ALTER TABLE runs ADD COLUMN temperature REAL",
  "ALTER TABLE runs ADD COLUMN seed INTEGER",
  "ALTER TABLE runs ADD COLUMN cache_prompt INTEGER",
  "ALTER TABLE runs ADD COLUMN cached_tokens INTEGER",
  "ALTER TABLE runs ADD COLUMN prompt_tokens INTEGER",
  "ALTER TABLE runs ADD COLUMN tpot_ms REAL",
  "ALTER TABLE runs ADD COLUMN itl_p50_ms REAL",
  "ALTER TABLE runs ADD COLUMN itl_p95_ms REAL",
  "ALTER TABLE runs ADD COLUMN itl_p99_ms REAL",
  "ALTER TABLE runs ADD COLUMN network_overhead_ms REAL",
  "ALTER TABLE runs ADD COLUMN total_slots INTEGER",
  "ALTER TABLE runs ADD COLUMN validation_passed INTEGER",
  "ALTER TABLE runs ADD COLUMN stats_json TEXT",
];

const SCHEMA_V3_COLUMNS = [
  "ALTER TABLE runs ADD COLUMN note TEXT",
];

const SCHEMA_V4_COLUMNS = [
  "ALTER TABLE runs ADD COLUMN target_mode TEXT NOT NULL DEFAULT 'local'",
];

export class RunsDatabase {
  private readonly db: Database.Database;
  readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
    if (filePath !== ":memory:") {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
    }
    this.db = new Database(filePath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    this.db.pragma("busy_timeout = 5000");
    this.db.pragma("foreign_keys = ON");
    this.migrate();
  }

  private migrate(): void {
    const version = this.db.pragma("user_version", { simple: true }) as number;
    if (version < 1) {
      this.db.exec(SCHEMA_V1);
      this.db.pragma("user_version = 1");
    }
    // Reconcile columns instead of trusting user_version alone so a database
    // interrupted mid-migration is repaired on the next open.
    const existing = new Set(
      (this.db.prepare("PRAGMA table_info(runs)").all() as Array<{ name: string }>).map((col) => col.name),
    );
    for (const sql of [...SCHEMA_V2_COLUMNS, ...SCHEMA_V3_COLUMNS, ...SCHEMA_V4_COLUMNS]) {
      const match = /ADD COLUMN (\S+)/.exec(sql);
      if (match?.[1] && !existing.has(match[1])) {
        this.db.exec(sql);
      }
    }
    if (version < 4) {
      this.db.pragma("user_version = 4");
    }
  }

  insertRun(input: InsertRunInput): RunRow {
    const row: RunRow = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      suiteName: input.suiteName,
      promptLabel: input.promptLabel,
      modelName: input.modelName,
      quant: input.quant,
      ctxSize: input.ctxSize,
      gpuName: input.gpuName,
      ttftMs: input.ttftMs,
      promptTps: input.promptTps,
      decodeTps: input.decodeTps,
      thinkingTokens: input.thinkingTokens,
      outputTokens: input.outputTokens,
      peakVramMb: input.peakVramMb,
      peakPowerW: input.peakPowerW,
      peakTempC: input.peakTempC,
      sparkline: input.sparkline,
      runMode: input.runMode ?? "single",
      targetMode: input.targetMode ?? "local",
      baseUrl: input.baseUrl ?? null,
      hostLocality: input.hostLocality ?? null,
      systemFingerprint: input.systemFingerprint ?? null,
      temperature: input.temperature ?? null,
      seed: input.seed ?? null,
      cachePrompt: input.cachePrompt ?? null,
      cachedTokens: input.cachedTokens ?? null,
      promptTokens: input.promptTokens ?? null,
      tpotMs: input.tpotMs ?? null,
      itlP50Ms: input.itlP50Ms ?? null,
      itlP95Ms: input.itlP95Ms ?? null,
      itlP99Ms: input.itlP99Ms ?? null,
      networkOverheadMs: input.networkOverheadMs ?? null,
      totalSlots: input.totalSlots ?? null,
      validationPassed: input.validationPassed ?? null,
      statsJson: input.statsJson ?? null,
      note: input.note ?? null,
    };

    this.db
      .prepare(
        `INSERT INTO runs (
          id, created_at, suite_name, prompt_label, model_name, quant, ctx_size, gpu_name,
          ttft_ms, prompt_tps, decode_tps, thinking_tokens, output_tokens,
          peak_vram_mb, peak_power_w, peak_temp_c, sparkline_json,
          run_mode, target_mode, base_url, host_locality, system_fingerprint,
          temperature, seed, cache_prompt, cached_tokens, prompt_tokens,
          tpot_ms, itl_p50_ms, itl_p95_ms, itl_p99_ms, network_overhead_ms,
          total_slots, validation_passed, stats_json, note
        ) VALUES (
          @id, @createdAt, @suiteName, @promptLabel, @modelName, @quant, @ctxSize, @gpuName,
          @ttftMs, @promptTps, @decodeTps, @thinkingTokens, @outputTokens,
          @peakVramMb, @peakPowerW, @peakTempC, @sparklineJson,
          @runMode, @targetMode, @baseUrl, @hostLocality, @systemFingerprint,
          @temperature, @seed, @cachePrompt, @cachedTokens, @promptTokens,
          @tpotMs, @itlP50Ms, @itlP95Ms, @itlP99Ms, @networkOverheadMs,
          @totalSlots, @validationPassed, @statsJson, @note
        )`,
      )
      .run({
        id: row.id,
        createdAt: row.createdAt,
        suiteName: row.suiteName,
        promptLabel: row.promptLabel,
        modelName: row.modelName,
        quant: row.quant,
        ctxSize: row.ctxSize,
        gpuName: row.gpuName,
        ttftMs: row.ttftMs,
        promptTps: row.promptTps,
        decodeTps: row.decodeTps,
        thinkingTokens: row.thinkingTokens,
        outputTokens: row.outputTokens,
        peakVramMb: row.peakVramMb,
        peakPowerW: row.peakPowerW,
        peakTempC: row.peakTempC,
        sparklineJson: JSON.stringify(row.sparkline),
        runMode: row.runMode,
        targetMode: row.targetMode ?? "local",
        baseUrl: row.baseUrl,
        hostLocality: row.hostLocality,
        systemFingerprint: row.systemFingerprint,
        temperature: row.temperature,
        seed: row.seed,
        cachePrompt: row.cachePrompt === null ? null : row.cachePrompt ? 1 : 0,
        cachedTokens: row.cachedTokens,
        promptTokens: row.promptTokens,
        tpotMs: row.tpotMs,
        itlP50Ms: row.itlP50Ms,
        itlP95Ms: row.itlP95Ms,
        itlP99Ms: row.itlP99Ms,
        networkOverheadMs: row.networkOverheadMs,
        totalSlots: row.totalSlots,
        validationPassed: row.validationPassed === null ? null : row.validationPassed ? 1 : 0,
        statsJson: row.statsJson ? JSON.stringify(row.statsJson) : null,
        note: row.note ?? null,
      });

    return row;
  }

  listRuns(options: ListRunsOptions): RunRow[] {
    const column = SORT_COLUMNS[options.sort] ?? "created_at";
    const direction = options.direction === "asc" ? "ASC" : "DESC";
    const limit = Math.min(Math.max(options.limit, 1), 200);
    const rows = this.db
      .prepare(
        `SELECT * FROM runs
         ORDER BY ${column} ${direction} NULLS LAST, created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(limit) as DbRunRow[];
    return rows.map(toRunRow);
  }

  getRun(id: string): RunRow | null {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as DbRunRow | undefined;
    return row ? toRunRow(row) : null;
  }

  updateRunStats(id: string, stats: StepBenchmarkStats): void {
    this.db
      .prepare("UPDATE runs SET stats_json = ? WHERE id = ?")
      .run(JSON.stringify(stats), id);
  }

  updateRunNote(id: string, note: string | null): RunRow | null {
    const result = this.db.prepare("UPDATE runs SET note = ? WHERE id = ?").run(note, id);
    if (result.changes === 0) return null;
    return this.getRun(id);
  }

  count(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM runs").get() as { count: number };
    return row.count;
  }

  close(): void {
    this.db.close();
  }
}
