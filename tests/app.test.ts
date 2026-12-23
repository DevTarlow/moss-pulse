import fs from "node:fs/promises";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  AppSettings,
  BaselineResponse,
  HealthResponse,
  ModelProps,
  RunHistoryResponse,
  RunRow,
  TelemetryFrame,
} from "../shared/types.js";
import { createApp } from "../server/createApp.js";
import { createContext, disposeContext, type AppContext } from "../server/context.js";
import { makeConfig } from "./helpers/config.js";
import { readSseUntil, startFakeLlama, type FakeLlama } from "./helpers/fakeLlama.js";

const dataDir = path.join(process.cwd(), ".test-tmp-app");

let fake: FakeLlama;
let context: AppContext;
let app: Awaited<ReturnType<typeof createApp>>;
let base = "";

beforeAll(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.mkdir(dataDir, { recursive: true });
  fake = await startFakeLlama({
    chunks: ["alpha", " beta"],
    reasoningChunks: ["plan"],
  });
  const config = makeConfig({
    dataDir,
    dbPath: path.join(dataDir, "test.sqlite"),
    settingsPath: path.join(dataDir, "settings.json"),
    clientDir: path.join(dataDir, "client"),
    defaultBaseUrl: fake.url,
  });
  context = await createContext(config);
  app = await createApp(context);
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;
}, 30_000);

afterAll(async () => {
  if (app) await app.close();
  if (context) disposeContext(context);
  if (fake) await fake.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

async function requestJson<T>(pathname: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const response = await fetch(`${base}${pathname}`, init);
  const body = (await response.json()) as T;
  return { status: response.status, body };
}

function jsonInit(body: unknown, method = "POST"): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

describe("HTTP + SSE surface", () => {
  it("reports health and parses live model props", async () => {
    const health = await requestJson<HealthResponse>("/api/health");
    expect(health.status).toBe(200);
    expect(health.body.status).toBe("ok");
    expect(health.body.simulated).toBe(true);

    const props = await requestJson<ModelProps>("/api/model-props");
    expect(props.status).toBe(200);
    expect(props.body.status).toBe("online");
    expect(props.body.model).toMatchObject({
      name: "moss-test",
      quant: "Q4_K_M",
      nCtx: 4096,
    });
    expect(props.body.model?.chatTemplate.supportsTools).toBe(true);
  });

  it("reads and validates settings", async () => {
    const settings = await requestJson<AppSettings>("/api/settings");
    expect(settings.status).toBe(200);
    expect(settings.body.baseUrl).toBe(fake.url);

    const invalidUrl = await requestJson<{ error: { code: string } }>("/api/settings", jsonInit({ baseUrl: "ftp://nope" }, "PUT"));
    expect(invalidUrl.status).toBe(400);
    expect(invalidUrl.body.error.code).toBe("invalid_base_url");

    const missingFile = await requestJson<{ error: { code: string } }>(
      "/api/settings",
      jsonInit({ logSource: { kind: "file", filePath: path.join(dataDir, "missing.log") } }, "PUT"),
    );
    expect(missingFile.status).toBe(400);
    expect(missingFile.body.error.code).toBe("log_file_unreadable");
  });

  it("streams simulated telemetry frames at the sampling cadence", async () => {
    const controller = new AbortController();
    const response = await fetch(`${base}/api/telemetry`, { signal: controller.signal });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const records = await readSseUntil(response, (record) => record.event === "telemetry", 6000);
    controller.abort();

    const frames = records.filter((record) => record.event === "telemetry");
    expect(frames.length).toBeGreaterThanOrEqual(1);
    const frame = frames[0]?.data as TelemetryFrame;
    expect(frame.simulated).toBe(true);
    expect(frame.gpu.available).toBe(true);
    expect(frame.system.cpuCount).toBeGreaterThan(0);
  });

  it("streams simulated llama-server logs", async () => {
    const controller = new AbortController();
    const response = await fetch(`${base}/api/logs`, { signal: controller.signal });
    const records = await readSseUntil(response, (record) => record.event === "log.line", 8000);
    controller.abort();

    expect(records.some((record) => record.event === "log.status")).toBe(true);
    const line = records.find((record) => record.event === "log.line")?.data as { line: string } | undefined;
    expect(line?.line.length).toBeGreaterThan(0);
  });

  it("runs a prompt over SSE, persists the row, and pins a baseline", async () => {
    const response = await fetch(`${base}/api/run`, jsonInit({ mode: "single", prompt: "hello", maxTokens: 8 }));
    expect(response.status).toBe(200);
    const records = await readSseUntil(response, (record) => record.event === "run.completed", 10_000);

    expect(records.some((record) => record.event === "run.started")).toBe(true);
    expect(records.some((record) => record.event === "step.saved")).toBe(true);
    const saved = records.find((record) => record.event === "step.saved")?.data as { row: RunRow } | undefined;
    expect(saved?.row.decodeTps).toBe(2);
    expect(saved?.row.promptLabel).toBe("Single prompt");

    const history = await requestJson<RunHistoryResponse>("/api/runs");
    expect(history.body.runs).toHaveLength(1);
    expect(history.body.runs[0]?.id).toBe(saved?.row.id);

    const pin = await requestJson<BaselineResponse>("/api/baseline", jsonInit({ runId: saved?.row.id }));
    expect(pin.status).toBe(200);
    expect(pin.body.run?.id).toBe(saved?.row.id);

    const baseline = await requestJson<BaselineResponse>("/api/baseline");
    expect(baseline.body.run?.id).toBe(saved?.row.id);

    const unpin = await requestJson<BaselineResponse>("/api/baseline", { method: "DELETE" });
    expect(unpin.status).toBe(200);
    expect(unpin.body.run).toBeNull();

    const noted = await requestJson<{ run: RunRow }>(`/api/runs/${saved?.row.id}`, jsonInit({ note: "  snappy   feel \n ok  " }, "PATCH"));
    expect(noted.status).toBe(200);
    expect(noted.body.run.note).toBe("snappy feel ok");

    const tooLong = await requestJson<{ error: { code: string } }>(
      `/api/runs/${saved?.row.id}`,
      jsonInit({ note: "x".repeat(281) }, "PATCH"),
    );
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.code).toBe("invalid_request");

    const cleared = await requestJson<{ run: RunRow }>(`/api/runs/${saved?.row.id}`, jsonInit({ note: "   " }, "PATCH"));
    expect(cleared.status).toBe(200);
    expect(cleared.body.run.note).toBeNull();

    const missingRun = await requestJson<{ error: { code: string } }>(
      "/api/runs/does-not-exist",
      jsonInit({ note: "hi" }, "PATCH"),
    );
    expect(missingRun.status).toBe(404);
    expect(missingRun.body.error.code).toBe("run_not_found");
  });

  it("rejects invalid requests and unknown suites", async () => {
    const missingPrompt = await requestJson<{ error: { code: string } }>("/api/run", jsonInit({ mode: "single" }));
    expect(missingPrompt.status).toBe(400);
    const unknownSuite = await requestJson<{ error: { code: string } }>(
      "/api/run",
      jsonInit({ mode: "suite", suiteId: "missing-suite" }),
    );
    expect(unknownSuite.status).toBe(404);
    expect(unknownSuite.body.error.code).toBe("suite_not_found");
  });

  it("returns a typed 502 when llama-server is offline, then recovers", async () => {
    const offline = await requestJson<{ error: { code: string } }>(
      "/api/settings",
      jsonInit({ baseUrl: "http://127.0.0.1:1" }, "PUT"),
    );
    expect(offline.status).toBe(200);

    const run = await requestJson<{ error: { code: string; message: string } }>(
      "/api/run",
      jsonInit({ mode: "single", prompt: "hello" }),
    );
    expect(run.status).toBe(502);
    expect(run.body.error.code).toBe("llama_offline");

    const props = await requestJson<ModelProps>("/api/model-props");
    expect(props.body.status).toBe("offline");

    const restore = await requestJson<AppSettings>("/api/settings", jsonInit({ baseUrl: fake.url }, "PUT"));
    expect(restore.status).toBe(200);
    const online = await requestJson<ModelProps>("/api/model-props");
    expect(online.body.status).toBe("online");
  });

  it("exposes the seeded suite catalog and unknown API routes", async () => {
    const suites = await requestJson<{ suites: Array<{ id: string; steps: unknown[] }>; warnings: string[] }>(
      "/api/suites",
    );
    expect(suites.status).toBe(200);
    expect(suites.body.suites[0]?.id).toBe("core-lab-v1");
    expect(suites.body.suites[0]?.steps).toHaveLength(3);

    const missing = await requestJson<{ error: { code: string } }>("/api/does-not-exist");
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("not_found");
  });

  it("supports Remote API /api/remote-models, runs without persisting apiKey, and rejects IMDS targets", async () => {
    const modelsRes = await requestJson<{ models: string[]; error: string | null }>(
      "/api/remote-models",
      jsonInit({ baseUrl: `${fake.url}/v1`, apiKey: "sk-ephemeral-123" }),
    );
    expect(modelsRes.status).toBe(200);
    expect(modelsRes.body.models).toEqual(["moss-test"]);
    expect(modelsRes.body.error).toBeNull();

    const blocked = await requestJson<{ error: { code: string } }>(
      "/api/remote-models",
      jsonInit({ baseUrl: "http://169.254.169.254/latest/meta-data" }),
    );
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.code).toBe("invalid_base_url");

    const runRes = await fetch(
      `${base}/api/run`,
      jsonInit({
        mode: "single",
        targetMode: "remote",
        baseUrl: `${fake.url}/v1`,
        model: "qwen-plus",
        apiKey: "sk-ephemeral-123",
        prompt: "hello remote",
        maxTokens: 16,
      }),
    );
    expect(runRes.status).toBe(200);
    const records = await readSseUntil(runRes, (record) => record.event === "run.completed", 10_000);
    const saved = records.find((record) => record.event === "step.saved")?.data as { row: RunRow } | undefined;
    expect(saved?.row.targetMode).toBe("remote");
    expect(saved?.row.gpuName).toBe("N/A (remote)");
    expect(saved?.row.modelName).toBe("qwen-plus");

    const settingsRaw = await fs.readFile(path.join(dataDir, "settings.json"), "utf8").catch(() => "");
    expect(settingsRaw).not.toContain("sk-ephemeral-123");
  });
});
