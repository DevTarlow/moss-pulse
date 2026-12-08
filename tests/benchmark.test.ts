import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import type { AddressInfo } from "node:net";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import type { RunEvent } from "../shared/types.js";
import { RunsDatabase } from "../server/services/db.js";
import { evaluateStepExpect } from "../server/services/expect.js";
import {
  buildEngineTelemetry,
  fetchEngineTelemetry,
  parsePrometheusMetrics,
  parseSlotsPayload,
} from "../server/services/llamaMetrics.js";
import { streamChatCompletion } from "../server/services/llamaStream.js";
import { ModelPropsService } from "../server/services/modelProps.js";
import { RunManager } from "../server/services/runner.js";
import { SettingsService } from "../server/services/settings.js";
import { buildCalibrationPrompt, computeBenchmarkStats, quantile, summarizeSeries } from "../server/services/stats.js";
import { loadSuites } from "../server/services/suites.js";
import type { TelemetryService } from "../server/services/telemetry.js";
import { makeConfig } from "./helpers/config.js";
import { startFakeLlama, type FakeLlama } from "./helpers/fakeLlama.js";

const servers: FakeLlama[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

const telemetryStub = {
  subscribe: () => () => undefined,
  setBusy: () => undefined,
} as unknown as TelemetryService;

describe("llamaMetrics parser", () => {
  it("parses Prometheus counters, gauges, and /slots payloads", () => {
    const metrics = [
      "# HELP llamacpp:prompt_tokens_total Prompt tokens",
      "llamacpp:prompt_tokens_total 750",
      "llamacpp:prompt_tokens_cached_total 250",
      "llamacpp:tokens_predicted_total 1200",
      "llamacpp:requests_processing 1",
      "llamacpp:requests_deferred 2",
      "llamacpp:spec_decode_num_draft_tokens_total 100",
      "llamacpp:spec_decode_num_accepted_tokens_total 65",
    ].join("\n");

    const parsed = parsePrometheusMetrics(metrics);
    expect(parsed.get("llamacpp:prompt_tokens_total")).toBe(750);
    expect(parseSlotsPayload([{ id: 0, is_processing: true }, { id: 1, is_processing: false }])).toEqual({
      slotsTotal: 2,
      slotsBusy: 1,
    });

    const engine = buildEngineTelemetry("http://10.0.0.150:8080", metrics, [{ id: 0, is_processing: true }]);
    expect(engine.available).toBe(true);
    expect(engine.slotsTotal).toBe(1);
    expect(engine.slotsBusy).toBe(1);
    expect(engine.requestsDeferred).toBe(2);
    expect(engine.kvCacheHitRatio).toBe(0.25);
    expect(engine.speculativeAcceptanceRate).toBe(0.65);
  });

  it("degrades gracefully when /metrics and /slots are missing", () => {
    const engine = buildEngineTelemetry("http://127.0.0.1:8080", null, null);
    expect(engine.available).toBe(false);
    expect(engine.slotsTotal).toBeNull();
  });

  it("bounds /metrics and /slots probes with a short abort timeout", async () => {
    const server = http.createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const started = Date.now();
    try {
      const engine = await fetchEngineTelemetry(`http://127.0.0.1:${port}`, 120);
      expect(engine.available).toBe(false);
      expect(engine.reason).toMatch(/unavailable|timed out/i);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("stats & calibration prompt helpers", () => {
  it("computes quantiles, stddev, and coefficient of variation", () => {
    expect(quantile([10, 20, 30, 40, 50], 0.5)).toBe(30);
    expect(quantile([10, 20, 30, 40, 50], 0.95)).toBe(48);
    const summary = summarizeSeries([100, 102, 98, 100]);
    expect(summary.count).toBe(4);
    expect(summary.mean).toBe(100);
    expect(summary.median).toBe(100);
    expect(summary.min).toBe(98);
    expect(summary.max).toBe(102);
    expect(summary.stddev).toBeGreaterThan(1);
    expect(summary.cvPct).toBeGreaterThan(1);

    const bench = computeBenchmarkStats(
      [
        {
          ttftMs: 40,
          promptTps: 300,
          decodeTps: 100,
          promptMs: 20,
          predictedMs: 1000,
          promptTokens: 50,
          thinkingTokens: 0,
          outputTokens: 100,
          totalTokens: 100,
          elapsedMs: 1040,
          tpotMs: 10,
          itlP95Ms: 12,
        },
        {
          ttftMs: 44,
          promptTps: 310,
          decodeTps: 110,
          promptMs: 20,
          predictedMs: 900,
          promptTokens: 50,
          thinkingTokens: 0,
          outputTokens: 100,
          totalTokens: 100,
          elapsedMs: 944,
          tpotMs: 9,
          itlP95Ms: 11,
        },
      ],
      1,
    );
    expect(bench.warmupCount).toBe(1);
    expect(bench.iterations).toBe(2);
    expect(bench.decodeTps.mean).toBe(105);
    expect(bench.tpotMs.median).toBe(9.5);
  });

  it("synthesizes deterministic non-repeating calibration prompts", () => {
    const a = buildCalibrationPrompt(512);
    const b = buildCalibrationPrompt(512);
    const c = buildCalibrationPrompt(2048);
    expect(a).toBe(b);
    expect(c.length).toBeGreaterThan(a.length * 3);
  });
});

describe("semantic step expectations", () => {
  it("verifies exact logic-trap answer and tool-call arguments", () => {
    expect(
      evaluateStepExpect(
        { uniqueSolution: true, expectedLastLine: "A=June/fern; B=Kavi/lichen; C=Mara/moss" },
        "A=Mara/lichen; B=June/moss; C=Kavi/fern",
        "stop",
      ),
    ).toMatchObject({ passed: false, label: "wrong solution" });

    expect(
      evaluateStepExpect(
        { uniqueSolution: true, expectedLastLine: "A=June/fern; B=Kavi/lichen; C=Mara/moss" },
        "A=June/fern; B=Kavi/lichen; C=Mara/moss",
        "stop",
      ),
    ).toMatchObject({ passed: true, label: "solution format ok" });

    expect(
      evaluateStepExpect(
        {
          json: true,
          toolCall: {
            name: "create_ticket",
            requiredArgs: ["title", "priority", "assignee", "tags"],
            exactArgs: { priority: "high", assignee: "lab-ops" },
            includesTags: ["scanner", "upload"],
          },
        },
        JSON.stringify({
          name: "create_ticket",
          arguments: { title: "Freeze", priority: "low", assignee: "lab-ops", tags: ["scanner", "upload"] },
        }),
        "tool_calls",
      ),
    ).toMatchObject({ passed: false, label: "invalid tool args" });

    expect(
      evaluateStepExpect({ allowLengthFinish: true }, "seq_1 seq_2", "length"),
    ).toBeNull();
  });
});

describe("benchmark runner & stream parameters", () => {
  it("forwards deterministic benchmark flags and records ITL samples", async () => {
    const fake = await startFakeLlama({ chunks: ["a", "b", "c", "d"], chunkDelayMs: 5 });
    servers.push(fake);

    await streamChatCompletion(
      {
        baseUrl: fake.url,
        model: "moss-test",
        messages: [{ role: "user", content: "hi" }],
        seed: 42,
        cachePrompt: false,
        ignoreEos: true,
        timingsPerToken: true,
      },
      { onDelta: () => undefined },
    ).then((res) => {
      expect(res.itlSamplesMs.length).toBeGreaterThanOrEqual(2);
    });

    expect(fake.requests[0]).toMatchObject({
      seed: 42,
      cache_prompt: false,
      ignore_eos: true,
      timings_per_token: true,
    });
  });

  it("runs calibration warmup + measured iterations, context sweep, and concurrency", async () => {
    const fake = await startFakeLlama({
      props: {
        model_path: "/models/moss-test-q4_k_m.gguf",
        model_alias: "moss-test",
        n_ctx: 4096,
        total_slots: 1,
        chat_template: "<|im_start|>",
      },
      chunks: ["one", " two", " three"],
    });
    servers.push(fake);

    const config = makeConfig({ defaultBaseUrl: fake.url });
    const settings = new SettingsService(config.settingsPath, { baseUrl: fake.url, allowRemote: false });
    const db = new RunsDatabase(":memory:");
    const modelProps = new ModelPropsService({ allowRemote: false });
    const suites = loadSuites(config.suitesDir).suites;
    const runner = new RunManager({ config, settings, modelProps, db, telemetry: telemetryStub, suites });

    const calPrep = await runner.prepare({
      mode: "bench",
      benchPreset: "calibration",
      warmup: 1,
      iterations: 2,
      decodeTokens: 64,
      seed: 42,
      cachePrompt: false,
    });
    expect(calPrep.steps).toHaveLength(3);
    const calEvents: RunEvent[] = [];
    await runner.run(calPrep, (event) => calEvents.push(event));
    // Warmup is excluded from SQLite persistence
    expect(db.count()).toBe(2);
    const completed = calEvents.find((e) => e.type === "run.completed");
    expect(completed?.type === "run.completed" && completed.summary.stats?.warmupCount).toBe(1);
    expect(completed?.type === "run.completed" && completed.summary.stats?.iterations).toBe(2);

    // Context sweep clamps sizes above model.nCtx (4096)
    const sweepPrep = await runner.prepare({
      mode: "bench",
      benchPreset: "context-sweep",
      contextSizes: [512, 8192],
      decodeTokens: 128,
    });
    expect(sweepPrep.steps.map((s) => s.targetPromptTokens)).toEqual([512, 3904]);

    // Concurrency warns when requested > total_slots (1)
    const concPrep = await runner.prepare({
      mode: "bench",
      benchPreset: "concurrency",
      concurrency: 3,
      decodeTokens: 32,
    });
    const concEvents: RunEvent[] = [];
    await runner.run(concPrep, (e) => concEvents.push(e));
    const concMetrics = concEvents.find((e) => e.type === "step.metrics");
    expect(concMetrics?.type === "step.metrics" && concMetrics.concurrency?.queuedWarning).toBe(true);
    expect(concMetrics?.type === "step.metrics" && concMetrics.concurrency?.completedCount).toBe(3);

    db.close();
  });
});

const LEGACY_V1_SCHEMA = `
  CREATE TABLE runs (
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
`;

describe("SQLite v1 -> v2 migration", () => {
  it("migrates an existing v1 database cleanly without losing rows", async () => {
    const tmpDir = await fs.mkdtemp(path.join(process.cwd(), ".test-tmp-mig-"));
    try {
      const dbPath = path.join(tmpDir, "legacy.db");
      const rawDb = new Database(dbPath);
      rawDb.exec(`
        ${LEGACY_V1_SCHEMA}
        PRAGMA user_version = 1;
        INSERT INTO runs (id, created_at, suite_name, prompt_label, model_name, decode_tps, sparkline_json)
        VALUES ('legacy-1', '2026-01-01T00:00:00.000Z', 'single', 'Legacy prompt', 'old-model', 45.2, '[44,45,46]');
      `);
      rawDb.close();

      const migrated = new RunsDatabase(dbPath);
      const legacyRow = migrated.getRun("legacy-1");
      expect(legacyRow?.modelName).toBe("old-model");
      expect(legacyRow?.decodeTps).toBe(45.2);
      expect(legacyRow?.sparkline).toEqual([44, 45, 46]);
      // Old rows surface as nulls/legacy defaults in the history payload PulsePane renders.
      expect(legacyRow).toMatchObject({
        runMode: "single",
        baseUrl: null,
        hostLocality: null,
        systemFingerprint: null,
        temperature: null,
        seed: null,
        cachePrompt: null,
        cachedTokens: null,
        promptTokens: null,
        tpotMs: null,
        itlP50Ms: null,
        itlP95Ms: null,
        itlP99Ms: null,
        networkOverheadMs: null,
        totalSlots: null,
        validationPassed: null,
        statsJson: null,
      });
      expect(migrated.listRuns({ sort: "created_at", direction: "desc", limit: 10 })).toHaveLength(1);

      const inserted = migrated.insertRun({
        suiteName: "bench:calibration",
        promptLabel: "Iteration 1/3",
        modelName: "MiniCPM5",
        quant: "Q4_K_M",
        ctxSize: 32768,
        gpuName: null,
        ttftMs: 55,
        promptTps: 300,
        decodeTps: 109.8,
        thinkingTokens: 0,
        outputTokens: 128,
        peakVramMb: null,
        peakPowerW: null,
        peakTempC: null,
        sparkline: [108, 110],
        runMode: "bench",
        baseUrl: "http://10.0.0.150:8080",
        hostLocality: "remote",
        systemFingerprint: "b12973-59b716523",
        temperature: 0,
        seed: 42,
        cachePrompt: false,
        cachedTokens: 0,
        promptTokens: 512,
        tpotMs: 9.1,
        itlP50Ms: 9.0,
        itlP95Ms: 11.2,
        itlP99Ms: 13.5,
        networkOverheadMs: 5.2,
        totalSlots: 1,
        validationPassed: true,
      });
      const fetched = migrated.getRun(inserted.id);
      expect(fetched?.hostLocality).toBe("remote");
      expect(fetched?.tpotMs).toBe(9.1);
      expect(fetched?.cachePrompt).toBe(false);
      expect(fetched?.seed).toBe(42);
      expect(fetched?.validationPassed).toBe(true);
      migrated.close();

      // Reopening must be a no-op, not a second migration attempt.
      const reopened = new RunsDatabase(dbPath);
      expect(reopened.getRun("legacy-1")?.decodeTps).toBe(45.2);
      expect(reopened.getRun(inserted.id)?.itlP95Ms).toBe(11.2);
      reopened.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("repairs a prematurely-versioned database and ignores unreadable stats JSON", async () => {
    const tmpDir = await fs.mkdtemp(path.join(process.cwd(), ".test-tmp-mig-"));
    try {
      const dbPath = path.join(tmpDir, "partial.db");
      const rawDb = new Database(dbPath);
      rawDb.exec(`
        ${LEGACY_V1_SCHEMA}
        ALTER TABLE runs ADD COLUMN stats_json TEXT;
        PRAGMA user_version = 2;
        INSERT INTO runs (id, created_at, suite_name, prompt_label, decode_tps, sparkline_json, stats_json)
        VALUES ('partial-1', '2026-02-01T00:00:00.000Z', 'bench', 'Iteration 1/2', 88.4, '[88]', '{"warmupCount":1}');
      `);
      rawDb.close();

      const migrated = new RunsDatabase(dbPath);
      const row = migrated.getRun("partial-1");
      expect(row?.decodeTps).toBe(88.4);
      expect(row?.tpotMs).toBeNull();
      expect(row?.itlP95Ms).toBeNull();
      expect(row?.statsJson).toBeNull();
      expect(migrated.listRuns({ sort: "created_at", direction: "desc", limit: 10 })[0]?.id).toBe("partial-1");
      migrated.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
