import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { RunHistorySort, RunRow } from "../../shared/types.js";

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
    };

    this.db
      .prepare(
        `INSERT INTO runs (
          id, created_at, suite_name, prompt_label, model_name, quant, ctx_size, gpu_name,
          ttft_ms, prompt_tps, decode_tps, thinking_tokens, output_tokens,
          peak_vram_mb, peak_power_w, peak_temp_c, sparkline_json
        ) VALUES (
          @id, @createdAt, @suiteName, @promptLabel, @modelName, @quant, @ctxSize, @gpuName,
          @ttftMs, @promptTps, @decodeTps, @thinkingTokens, @outputTokens,
          @peakVramMb, @peakPowerW, @peakTempC, @sparklineJson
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

  count(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM runs").get() as { count: number };
    return row.count;
  }

  close(): void {
    this.db.close();
  }
}
