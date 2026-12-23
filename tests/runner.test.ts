import { afterEach, describe, expect, it } from "vitest";
import type { RunEvent } from "../shared/types.js";
import { RunManager, aggregateMetrics } from "../server/services/runner.js";
import { RunsDatabase } from "../server/services/db.js";
import { ModelPropsService } from "../server/services/modelProps.js";
import { SettingsService } from "../server/services/settings.js";
import { loadSuites } from "../server/services/suites.js";
import type { TelemetryService } from "../server/services/telemetry.js";
import { HttpError } from "../server/services/httpError.js";
import { makeConfig } from "./helpers/config.js";
import { startFakeLlama, waitFor, type FakeLlama } from "./helpers/fakeLlama.js";

const servers: FakeLlama[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

const telemetryStub = {
  subscribe: () => () => undefined,
  setBusy: () => undefined,
} as unknown as TelemetryService;

async function setup(fakeOptions: Parameters<typeof startFakeLlama>[0] = {}) {
  const fake = await startFakeLlama({
    chunks: ["Hello", " from", " the", " lab"],
    reasoningChunks: ["We", " think"],
    ...fakeOptions,
  });
  servers.push(fake);
  const config = makeConfig({ defaultBaseUrl: fake.url });
  const settings = new SettingsService(config.settingsPath, {
    baseUrl: fake.url,
    allowRemote: false,
  });
  const db = new RunsDatabase(":memory:");
  const modelProps = new ModelPropsService({ allowRemote: false });
  const suites = loadSuites(config.suitesDir).suites;
  const runner = new RunManager({ config, settings, modelProps, db, telemetry: telemetryStub, suites });
  return { fake, config, settings, db, runner, suites };
}

describe("RunManager", () => {
  it("runs a single prompt, snaps to server timings, and saves one row", async () => {
    const { runner, db } = await setup();
    const prepared = await runner.prepare({ mode: "single", prompt: "Say hello", temperature: 0, maxTokens: 32 });
    const events: RunEvent[] = [];
    await runner.run(prepared, (event) => events.push(event));

    const types = events.map((event) => event.type);
    expect(types[0]).toBe("run.started");
    expect(types).toContain("step.delta");
    expect(types).toContain("step.metrics");
    expect(types).toContain("step.saved");
    expect(types[types.length - 1]).toBe("run.completed");

    const deltas = events.filter((event) => event.type === "step.delta");
    expect(deltas.some((event) => event.type === "step.delta" && event.channel === "thinking")).toBe(true);
    expect(deltas.some((event) => event.type === "step.delta" && event.channel === "output")).toBe(true);

    const metricsEvent = events.find((event) => event.type === "step.metrics");
    expect(metricsEvent).toMatchObject({
      metrics: { promptTps: 100, decodeTps: 4, thinkingTokens: expect.any(Number) },
      finishReason: "stop",
    });
    if (metricsEvent?.type === "step.metrics") {
      expect(metricsEvent.metrics.decodeTps).toBe(4);
      expect(metricsEvent.metrics.ttftMs).toBeGreaterThanOrEqual(0);
      expect(metricsEvent.metrics.totalTokens).toBe(4);
    }

    expect(db.count()).toBe(1);
    const row = db.listRuns({ sort: "created_at", direction: "desc", limit: 1 })[0];
    expect(row?.suiteName).toBe("single");
    expect(row?.promptLabel).toBe("Single prompt");
    expect(row?.decodeTps).toBe(4);
    expect(row?.sparkline.length).toBeGreaterThan(0);
    expect(row?.modelName).toBe("moss-test");
    db.close();
  });

  it("runs every step of the core lab suite and persists one row per step", async () => {
    const { runner, db } = await setup();
    const prepared = await runner.prepare({ mode: "suite", suiteId: "core-lab-v1" });
    expect(prepared.steps).toHaveLength(3);

    const events: RunEvent[] = [];
    await runner.run(prepared, (event) => events.push(event));
    expect(db.count()).toBe(3);

    const started = events.find((event) => event.type === "run.started");
    expect(started?.type === "run.started" && started.steps).toHaveLength(3);

    const completed = events[events.length - 1];
    expect(completed?.type).toBe("run.completed");
    if (completed?.type === "run.completed") {
      expect(completed.summary.suiteName).toBe("core-lab-v1");
      expect(completed.summary.steps).toHaveLength(3);
      expect(completed.summary.metrics.totalTokens).toBe(12);
      expect(completed.summary.metrics.thinkingTokens).toBe(3);
      expect(completed.summary.metrics.outputTokens).toBe(9);
      expect(completed.summary.peaks).toBeDefined();
    }

    const rows = db.listRuns({ sort: "created_at", direction: "asc", limit: 10 });
    expect(rows.map((row) => row.promptLabel)).toEqual([
      "Python CLI codegen",
      "Reasoning trap",
      "Strict JSON tool call",
    ]);
    db.close();
  });

  it("omits temperature for starter prompts so llama-server defaults apply", async () => {
    const { fake, runner, db } = await setup();
    const prepared = await runner.prepare({ mode: "suite", suiteId: "core-lab-v1" });
    await runner.run(prepared, () => undefined);

    expect(fake.requests).toHaveLength(3);
    for (const req of fake.requests) {
      expect(req).not.toHaveProperty("temperature");
    }
    const rows = db.listRuns({ sort: "created_at", direction: "asc", limit: 10 });
    expect(rows.map((row) => row.temperature)).toEqual([null, null, null]);
    db.close();
  });

  it("rejects preparation when llama-server is offline", async () => {
    const fake = await startFakeLlama();
    servers.push(fake);
    const config = makeConfig({ defaultBaseUrl: "http://127.0.0.1:1" });
    const settings = new SettingsService(config.settingsPath, {
      baseUrl: "http://127.0.0.1:1",
      allowRemote: false,
    });
    const runner = new RunManager({
      config,
      settings,
      modelProps: new ModelPropsService({ allowRemote: false, timeoutMs: 400 }),
      db: new RunsDatabase(":memory:"),
      telemetry: telemetryStub,
      suites: [],
    });
    await expect(runner.prepare({ mode: "single", prompt: "hello" })).rejects.toMatchObject({
      name: "HttpError",
      statusCode: 502,
      code: "llama_offline",
    } satisfies Partial<HttpError>);
  });

  it("stops a streaming run without persisting a partial row", async () => {
    const { runner, db } = await setup({
      chunks: Array.from({ length: 25 }, (_, index) => `word${index} `),
      chunkDelayMs: 40,
    });
    const prepared = await runner.prepare({ mode: "single", prompt: "Take your time" });
    const events: RunEvent[] = [];
    const runPromise = runner.run(prepared, (event) => events.push(event));

    await waitFor(() => events.some((event) => event.type === "step.delta"));
    expect(runner.stop(prepared.runId)).toBe(true);
    await runPromise;

    expect(events.some((event) => event.type === "run.stopped")).toBe(true);
    expect(events.some((event) => event.type === "run.completed")).toBe(false);
    expect(db.count()).toBe(0);
    db.close();
  });

  it("keeps outputTokens at 0 when truncated while still reasoning", async () => {
    const { runner, db } = await setup({
      chunks: ["<think>still reasoning step one", " step two"],
      reasoningChunks: [],
      finishReason: "length",
      completionTokens: 900,
    });
    const prepared = await runner.prepare({ mode: "suite", suiteId: "core-lab-v1", maxTokens: 900 });
    expect(prepared.steps[0]?.maxTokens).toBe(900);

    const events: RunEvent[] = [];
    await runner.run(prepared, (event) => events.push(event));

    const firstMetrics = events.find((event) => event.type === "step.metrics" && event.index === 0);
    expect(firstMetrics?.type === "step.metrics").toBe(true);
    if (firstMetrics?.type === "step.metrics") {
      expect(firstMetrics.finishReason).toBe("length");
      expect(firstMetrics.metrics.thinkingTokens).toBe(900);
      expect(firstMetrics.metrics.outputTokens).toBe(0);
      expect(firstMetrics.validation).toMatchObject({ passed: false, label: "truncated" });
    }
    db.close();
  });

  it("weights aggregate decodeTps by totalTokens including thinkingTokens", () => {
    const base = {
      ttftMs: 100,
      promptTps: 500,
      promptMs: 10,
      predictedMs: 1000,
      promptTokens: 50,
      elapsedMs: 1000,
    };
    const summary = aggregateMetrics(
      [
        { ...base, decodeTps: 100, thinkingTokens: 900, outputTokens: 0, totalTokens: 900 },
        { ...base, decodeTps: 50, thinkingTokens: 0, outputTokens: 100, totalTokens: 100 },
      ],
      2000,
    );
    expect(summary.decodeTps).toBe(95);
    expect(summary.thinkingTokens).toBe(900);
    expect(summary.outputTokens).toBe(100);
    expect(summary.totalTokens).toBe(1000);
  });

  it("runs Remote API mode without /props or telemetry polling, computes decode tok/s from usage, and tags N/A (remote)", async () => {
    const fake = await startFakeLlama({
      includeTimings: false,
      chunks: ["```python\n", "def main():\n", "    pass\n", "```"],
      chunkDelayMs: 20,
      completionTokens: 40,
    });
    servers.push(fake);

    let telemetrySubscribed = false;
    let telemetryBusyCalled = false;
    const strictTelemetry = {
      subscribe: () => {
        telemetrySubscribed = true;
        return () => undefined;
      },
      setBusy: () => {
        telemetryBusyCalled = true;
      },
    } as unknown as TelemetryService;

    const config = makeConfig({ defaultBaseUrl: "http://127.0.0.1:1" });
    const settings = new SettingsService(config.settingsPath, {
      baseUrl: "http://127.0.0.1:1",
      allowRemote: false,
    });
    const db = new RunsDatabase(":memory:");
    const modelProps = new ModelPropsService({ allowRemote: false, timeoutMs: 200 });
    const suites = loadSuites(config.suitesDir).suites;
    const runner = new RunManager({ config, settings, modelProps, db, telemetry: strictTelemetry, suites });

    const prepared = await runner.prepare({
      mode: "single",
      targetMode: "remote",
      baseUrl: `${fake.url}/v1`,
      model: "qwen-plus",
      apiKey: "sk-secret-key-do-not-save",
      prompt: "Write a python script",
      temperature: 0.2,
      topP: 0.9,
      maxTokens: 256,
    });
    expect(prepared.targetMode).toBe("remote");
    expect(prepared.hostLocality).toBe("remote");
    expect(prepared.model.name).toBe("qwen-plus");

    const events: RunEvent[] = [];
    await runner.run(prepared, (event) => events.push(event));

    expect(telemetrySubscribed).toBe(false);
    expect(telemetryBusyCalled).toBe(false);
    expect(fake.requestHeaders[0]?.authorization).toBe("Bearer sk-secret-key-do-not-save");

    const completed = events[events.length - 1];
    expect(completed?.type).toBe("run.completed");
    if (completed?.type === "run.completed") {
      expect(completed.summary.targetMode).toBe("remote");
      expect(completed.summary.peaks).toEqual({
        vramMb: null,
        powerW: null,
        tempC: null,
        gpuName: "N/A (remote)",
      });
      expect(completed.summary.metrics.ttftMs).toBeGreaterThanOrEqual(0);
      expect(completed.summary.metrics.decodeTps).toBeGreaterThan(0);
      expect(completed.summary.metrics.totalTokens).toBe(40);
    }

    const row = db.listRuns({ sort: "created_at", direction: "desc", limit: 1 })[0];
    expect(row?.targetMode).toBe("remote");
    expect(row?.hostLocality).toBe("remote");
    expect(row?.gpuName).toBe("N/A (remote)");
    expect(row?.peakVramMb).toBeNull();
    expect(row?.peakPowerW).toBeNull();
    expect(row?.peakTempC).toBeNull();
    expect(JSON.stringify(row)).not.toContain("sk-secret-key-do-not-save");
    expect(JSON.stringify(events)).not.toContain("sk-secret-key-do-not-save");
    db.close();
  });
});
