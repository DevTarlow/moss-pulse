import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunsDatabase } from "../server/services/db.js";
import { SettingsService } from "../server/services/settings.js";
import { loadSuites } from "../server/services/suites.js";

let tempDir = "";

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(process.cwd(), ".test-tmp-"));
});

afterEach(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

function insert(db: RunsDatabase, overrides: Partial<Parameters<RunsDatabase["insertRun"]>[0]> = {}) {
  return db.insertRun({
    suiteName: "single",
    promptLabel: "Single prompt",
    modelName: "moss-test",
    quant: "Q4_K_M",
    ctxSize: 4096,
    gpuName: null,
    ttftMs: 120,
    promptTps: 400,
    decodeTps: 40,
    thinkingTokens: 0,
    outputTokens: 100,
    peakVramMb: null,
    peakPowerW: null,
    peakTempC: null,
    sparkline: [10, 20, 30],
    ...overrides,
  });
}

describe("RunsDatabase", () => {
  it("persists runs with sparkline JSON and WAL mode", async () => {
    const filePath = path.join(tempDir, "runs.db");
    const db = new RunsDatabase(filePath);
    const row = insert(db);
    expect(row.sparkline).toEqual([10, 20, 30]);
    expect(db.count()).toBe(1);
    expect(db.getRun(row.id)?.decodeTps).toBe(40);
    expect(db.getRun("missing")).toBeNull();

    const walPath = `${filePath}-wal`;
    const journal = await fs.stat(walPath).catch(() => null);
    expect(journal).not.toBeNull();
    db.close();
  });

  it("sorts by the whitelisted numeric columns with nulls last", () => {
    const db = new RunsDatabase(":memory:");
    insert(db, { decodeTps: 20, suiteName: "a" });
    insert(db, { decodeTps: 60, suiteName: "b" });
    insert(db, { decodeTps: null, suiteName: "c" });
    insert(db, { decodeTps: 40, suiteName: "d" });

    const descending = db.listRuns({ sort: "decode_tps", direction: "desc", limit: 10 });
    expect(descending.map((row) => row.suiteName)).toEqual(["b", "d", "a", "c"]);
    const ascending = db.listRuns({ sort: "decode_tps", direction: "asc", limit: 10 });
    expect(ascending.map((row) => row.suiteName)).toEqual(["a", "d", "b", "c"]);
    expect(db.listRuns({ sort: "created_at", direction: "desc", limit: 2 })).toHaveLength(2);
    db.close();
  });

  it("updates and clears a run note", () => {
    const db = new RunsDatabase(":memory:");
    const row = insert(db);
    expect(row.note).toBeNull();
    expect(db.updateRunNote(row.id, "Quiet fan curve")?.note).toBe("Quiet fan curve");
    expect(db.getRun(row.id)?.note).toBe("Quiet fan curve");
    expect(db.updateRunNote(row.id, null)?.note).toBeNull();
    expect(db.updateRunNote("missing", "nope")).toBeNull();
    db.close();
  });
});

describe("SettingsService", () => {
  const defaults = { baseUrl: "http://127.0.0.1:8080", allowRemote: false };

  it("returns defaults and persists updates atomically", async () => {
    const filePath = path.join(tempDir, "settings.json");
    const service = new SettingsService(filePath, defaults);
    expect(await service.get()).toEqual({
      baseUrl: "http://127.0.0.1:8080",
      logSource: { kind: "journal", unit: "llama-server", filePath: "" },
      baselineRunId: null,
    });

    const next = await service.update({
      baseUrl: "http://127.0.0.1:8081/",
      baselineRunId: "run-1",
      logSource: { kind: "file", filePath: path.join(tempDir, "server.log") },
    });
    expect(next.baseUrl).toBe("http://127.0.0.1:8081");
    expect(next.logSource.kind).toBe("file");
    expect(next.baselineRunId).toBe("run-1");

    const reread = new SettingsService(filePath, defaults);
    expect((await reread.get()).baseUrl).toBe("http://127.0.0.1:8081");
  });

  it("rejects non-loopback URLs unless explicitly allowed", async () => {
    const service = new SettingsService(path.join(tempDir, "settings.json"), defaults);
    await expect(service.update({ baseUrl: "http://10.0.0.5:8080" })).rejects.toThrow(/loopback/);
    const remote = new SettingsService(path.join(tempDir, "remote.json"), {
      baseUrl: "http://127.0.0.1:8080",
      allowRemote: true,
    });
    await expect(remote.update({ baseUrl: "http://10.0.0.5:8080" })).resolves.toMatchObject({
      baseUrl: "http://10.0.0.5:8080",
    });
  });

  it("requires absolute paths for file log sources", async () => {
    const service = new SettingsService(path.join(tempDir, "settings.json"), defaults);
    await expect(
      service.update({ logSource: { kind: "file", filePath: "relative/server.log" } }),
    ).rejects.toThrow(/absolute/);
  });
});

describe("suite loading", () => {
  it("excludes invalid JSON with a warning instead of throwing", async () => {
    const dir = path.join(tempDir, "suites");
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, "good.json"), JSON.stringify({
      id: "good",
      name: "Good",
      steps: [
        { id: "a", label: "A", kind: "coding", prompt: "a" },
        { id: "b", label: "B", kind: "reasoning", prompt: "b" },
        { id: "c", label: "C", kind: "tool-call", prompt: "c" },
      ],
    }));
    await fs.writeFile(path.join(dir, "broken.json"), "{ nope");
    const catalog = loadSuites(dir);
    expect(catalog.suites.map((suite) => suite.id)).toEqual(["good"]);
    expect(catalog.warnings[0]).toContain("broken.json");
  });
});
