import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createSseParser, serializeSseEvent } from "../shared/sse.js";
import type { TelemetryFrame } from "../shared/types.js";
import { ThinkSplitter, estimateTokens } from "../server/services/thinkSplitter.js";
import { evaluateStepExpect } from "../server/services/expect.js";
import {
  TelemetryService,
  cpuPercent,
  friendlyNvidiaError,
  parseMeminfo,
  parseNvidiaCsvLine,
  parseProcStat,
} from "../server/services/telemetry.js";
import { deriveQuant, detectTemplateFamily, parseModelInfo } from "../server/services/modelProps.js";
import { loadSuites, validateSuite } from "../server/services/suites.js";
import { assertAllowedBaseUrl, normalizeBaseUrl } from "../server/services/url.js";
import { waitFor } from "./helpers/fakeLlama.js";

describe("shared SSE parser", () => {
  it("parses events split across chunks, CRLF, comments and multi-line data", () => {
    const parser = createSseParser();
    const messages = [
      ...parser.push("event: telemetry\nda"),
      ...parser.push('ta: {"a":1}\n\n: ping\n\nev'),
      ...parser.push("ent: x\r\ndata: one\r\ndata: two\r\n\r\ndata: [DONE]\n\n"),
      ...parser.end(),
    ];
    expect(messages[0]).toMatchObject({ event: "telemetry", data: '{"a":1}' });
    expect(messages[1]).toMatchObject({ event: "x", data: "one\ntwo" });
    expect(messages[2]).toMatchObject({ event: "message", data: "[DONE]" });
  });

  it("holds a trailing carriage return until the next chunk", () => {
    const parser = createSseParser();
    expect(parser.push("data: one\r")).toEqual([]);
    expect(parser.push("\ndata: two\r\n\r\n")).toHaveLength(1);
  });

  it("strips a BOM and serializes safely", () => {
    const parser = createSseParser();
    const messages = parser.push('\uFEFFdata: hello\n\n');
    expect(messages[0]?.data).toBe("hello");
    expect(serializeSseEvent("run.error", { ok: true })).toBe(
      'event: run.error\ndata: {"ok":true}\n\n',
    );
  });
});

describe("ThinkSplitter", () => {
  it("separates thinking tags even when they are split across chunks", () => {
    const events: Array<[string, string]> = [];
    const splitter = new ThinkSplitter((channel, text) => events.push([channel, text]));
    splitter.pushContent("Hello ");
    splitter.pushContent("<thi");
    splitter.pushContent("nk>planning");
    splitter.pushContent("</thi");
    splitter.pushContent("nk>Final");
    splitter.flush();

    expect(events).toEqual([
      ["output", "Hello "],
      ["thinking", "planning"],
      ["output", "Final"],
    ]);
    expect(splitter.thinkingTokens).toBeGreaterThan(0);
    expect(splitter.outputTokens).toBeGreaterThan(0);
  });

  it("routes reasoning_content directly into the thinking channel", () => {
    const events: Array<[string, string]> = [];
    const splitter = new ThinkSplitter((channel, text) => events.push([channel, text]));
    splitter.pushReasoning("We ");
    splitter.pushContent("answer");
    splitter.flush();
    expect(events).toEqual([
      ["thinking", "We "],
      ["output", "answer"],
    ]);
  });

  it("keeps unclosed thinking text in the thinking channel on flush", () => {
    const events: Array<[string, string]> = [];
    const splitter = new ThinkSplitter((channel, text) => events.push([channel, text]));
    splitter.pushContent("<think>still thinking");
    splitter.flush();
    expect(events).toEqual([["thinking", "still thinking"]]);
  });

  it("estimates tokens from short and long chunks", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("  ")).toBe(0);
    expect(estimateTokens("moss")).toBe(1);
    expect(estimateTokens("def count_non_blank():")).toBe(6);
    expect(estimateTokens("a".repeat(40))).toBe(10);
  });

  it("accumulates char totals across small chunks without rounding inflation", () => {
    const splitter = new ThinkSplitter(() => undefined);
    for (const ch of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
      splitter.pushContent(ch);
    }
    splitter.flush();
    expect(splitter.outputTokens).toBe(2);
  });
});

describe("evaluateStepExpect", () => {
  it("validates fenced language blocks, JSON payloads, unique solutions, and truncation", () => {
    expect(evaluateStepExpect({ language: "python" }, "```python\nprint(1)\n```", "stop")).toMatchObject({
      passed: true,
      label: "python block ok",
    });
    expect(evaluateStepExpect({ language: "python" }, "no code here", "stop")).toMatchObject({
      passed: false,
      label: "expected python block",
    });
    expect(evaluateStepExpect({ json: true }, '{"name":"create_ticket","arguments":{}}', "tool_calls")).toMatchObject({
      passed: true,
      label: "valid JSON",
    });
    expect(evaluateStepExpect({ json: true }, "{bad json", "stop")).toMatchObject({
      passed: false,
      label: "invalid JSON",
    });
    expect(
      evaluateStepExpect({ uniqueSolution: true }, "Steps...\nA=June/fern; B=Kavi/lichen; C=Mara/moss", "stop"),
    ).toMatchObject({ passed: true, label: "solution format ok" });
    expect(evaluateStepExpect({ language: "python" }, "", "length")).toMatchObject({
      passed: false,
      label: "truncated",
    });
  });
});

describe("telemetry parsers", () => {
  it("parses nvidia-smi CSV rows and treats N/A as null", () => {
    const gpu = parseNvidiaCsvLine("NVIDIA GeForce RTX 4090, 42, 8192, 24564, 210.5, 450, 64");
    expect(gpu).toMatchObject({
      available: true,
      name: "NVIDIA GeForce RTX 4090",
      utilizationPct: 42,
      vramUsedMb: 8192,
      vramTotalMb: 24564,
      powerW: 210.5,
      powerLimitW: 450,
      tempC: 64,
    });
    const incomplete = parseNvidiaCsvLine("GPU, [N/A], [N/A], 24564, [N/A], [N/A], 60");
    expect(incomplete?.utilizationPct).toBeNull();
    expect(incomplete?.vramUsedMb).toBeNull();
    expect(parseNvidiaCsvLine("")).toBeNull();
    expect(parseNvidiaCsvLine("only,two")).toBeNull();
  });

  it("computes CPU percentages from /proc/stat deltas", () => {
    const first = parseProcStat("cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 1 2 3 4");
    expect(first).toEqual({ idle: 800, total: 1000 });
    expect(cpuPercent(null, first)).toBe(20);
    const second = parseProcStat("cpu  200 0 200 1400 0 0 0 0 0 0");
    expect(cpuPercent(first, second)).toBe(25);
    expect(cpuPercent(second, second)).toBe(0);
  });

  it("parses /proc/meminfo", () => {
    const mem = parseMeminfo(
      "MemTotal: 64000000 kB\nMemAvailable: 32000000 kB\nSwapTotal: 8000000 kB\nSwapFree: 4000000 kB\n",
    );
    expect(mem).toEqual({
      memTotalKb: 64_000_000,
      memAvailableKb: 32_000_000,
      swapTotalKb: 8_000_000,
      swapFreeKb: 4_000_000,
    });
  });

  it("turns the NVIDIA driver failure into a friendly reason", () => {
    expect(
      friendlyNvidiaError("NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver.", 9),
    ).toContain("NVIDIA driver is not available");
    expect(friendlyNvidiaError("", 127)).toContain("not installed");
    expect(friendlyNvidiaError("some other failure", 3)).toBe("some other failure");
  });
});

describe("TelemetryService", () => {
  class FakeChild extends EventEmitter {
    stdout = new PassThrough();
    stderr = new PassThrough();
    kill(): boolean {
      this.emit("close", 0, null);
      return true;
    }
  }

  const services: TelemetryService[] = [];

  afterEach(() => {
    for (const service of services.splice(0)) service.dispose();
  });

  it("spawns nvidia-smi once and publishes frames", async () => {
    const child = new FakeChild();
    let spawnCalls = 0;
    const frames: TelemetryFrame[] = [];
    let statCall = 0;
    const service = new TelemetryService({
      simulated: false,
      sampleMs: 20,
      idleStopMs: 100,
      restartOnExit: false,
      spawnFn: (() => {
        spawnCalls += 1;
        return child;
      }) as never,
      readFileFn: async (filePath: string) => {
        if (filePath.endsWith("/proc/stat")) {
          statCall += 1;
          return `cpu  100 0 100 ${800 + statCall * 10} 0 0 0 0 0 0\n`;
        }
        return "MemTotal: 64000000 kB\nMemAvailable: 32000000 kB\nSwapTotal: 8000000 kB\nSwapFree: 4000000 kB\n";
      },
    });
    services.push(service);
    const unsubscribe = service.subscribe((frame) => frames.push(frame));
    expect(spawnCalls).toBe(1);

    child.stdout.write("NVIDIA RTX Test, 30, 1024, 24576, 150, 450, 55\n");
    await waitFor(() => frames.some((frame) => frame.gpu.available && frame.gpu.name === "NVIDIA RTX Test"));
    await waitFor(() => frames.length >= 2);

    expect(spawnCalls).toBe(1);
    const latest = frames[frames.length - 1];
    expect(latest?.system.ramTotalGb).toBeCloseTo(61, 0);
    expect(latest?.simulated).toBe(false);

    unsubscribe();
    service.dispose();
    services.pop();
  });

  it("simulates GPU telemetry without spawning nvidia-smi", async () => {
    let spawnCalls = 0;
    const frames: TelemetryFrame[] = [];
    const service = new TelemetryService({
      simulated: true,
      sampleMs: 20,
      idleStopMs: 100,
      spawnFn: (() => {
        spawnCalls += 1;
        return new FakeChild();
      }) as never,
      readFileFn: async () =>
        "MemTotal: 64000000 kB\nMemAvailable: 32000000 kB\nSwapTotal: 8000000 kB\nSwapFree: 4000000 kB\n",
    });
    services.push(service);
    service.subscribe((frame) => frames.push(frame));
    await waitFor(() => frames.length >= 2);
    expect(spawnCalls).toBe(0);
    expect(frames[0]?.simulated).toBe(true);
    expect(frames[0]?.gpu.available).toBe(true);
  });
});

describe("model props parsing", () => {
  it("derives quantization from a gguf filename", () => {
    expect(deriveQuant("Qwen2.5-7B-Instruct-Q4_K_M.gguf")).toBe("Q4_K_M");
    expect(deriveQuant("llama-3.2-3b-instruct-f16.gguf")).toBe("F16");
    expect(deriveQuant("meta-llama-3.1-8b.gguf")).toBeNull();
  });

  it("detects chat template families", () => {
    expect(detectTemplateFamily("<|im_start|>user")).toBe("chatml");
    expect(detectTemplateFamily("<|start_header_id|>")).toBe("llama3");
    expect(detectTemplateFamily("[INST] hi [/INST]")).toBe("mistral");
    expect(detectTemplateFamily("<start_of_turn>")).toBe("gemma");
    expect(detectTemplateFamily(null)).toBeNull();
  });

  it("normalizes a real llama-server payload", () => {
    const model = parseModelInfo(
      {
        model_path: "/models/MiniCPM5-15B-A2.5B-Q4_K_M.gguf",
        model_alias: "/models/MiniCPM5-15B-A2.5B-Q4_K_M.gguf",
        default_generation_settings: { n_ctx: 32768 },
        chat_template: "<|im_start|> tools tool_call",
        chat_template_caps: { supports_tools: true },
      },
      { data: [{ id: "/models/MiniCPM5-15B-A2.5B-Q4_K_M.gguf" }] },
    );
    expect(model).toMatchObject({
      id: "/models/MiniCPM5-15B-A2.5B-Q4_K_M.gguf",
      name: "MiniCPM5-15B-A2.5B-Q4_K_M",
      quant: "Q4_K_M",
      nCtx: 32768,
    });
    expect(model?.chatTemplate).toEqual({ present: true, family: "chatml", supportsTools: true });
  });

  it("falls back to /v1/models when /props is unavailable", () => {
    const model = parseModelInfo(null, { data: [{ id: "moss-model" }] });
    expect(model).toMatchObject({ id: "moss-model", name: "moss-model", nCtx: null });
    expect(model?.chatTemplate.present).toBe(false);
  });
});

describe("suite validation and loading", () => {
  const step = (id: string) => ({ id, label: `Step ${id}`, kind: "coding", prompt: "Do work." });

  it("rejects suites outside the 3–5 step contract", () => {
    const twoSteps = validateSuite({ id: "s", name: "S", steps: [step("a"), step("b")] }, "s.json");
    expect(twoSteps.error).toContain("3 to 5 steps");
    const sixSteps = validateSuite(
      { id: "s", name: "S", steps: ["a", "b", "c", "d", "e", "f"].map(step) },
      "s.json",
    );
    expect(sixSteps.error).toContain("3 to 5 steps");
  });

  it("rejects duplicates and unknown kinds", () => {
    const duplicate = validateSuite(
      { id: "s", name: "S", steps: [step("a"), step("a"), step("c")] },
      "s.json",
    );
    expect(duplicate.error).toContain("duplicate");
    const unknownKind = validateSuite(
      { id: "s", name: "S", steps: [step("a"), step("b"), { ...step("c"), kind: "poetry" }] },
      "s.json",
    );
    expect(unknownKind.error).toContain("unknown kind");
  });

  it("loads the seeded core-lab suite", () => {
    const catalog = loadSuites(new URL("../suites", import.meta.url).pathname);
    expect(catalog.warnings).toEqual([]);
    const suite = catalog.suites.find((entry) => entry.id === "core-lab-v1");
    expect(suite?.steps).toHaveLength(3);
    expect(suite?.steps.map((entry) => entry.kind)).toEqual(["coding", "reasoning", "tool-call"]);
    expect(suite?.steps[2]?.tools).toBeDefined();
  });
});

describe("base URL validation", () => {
  it("normalizes and restricts URLs to loopback by default", () => {
    expect(normalizeBaseUrl("http://127.0.0.1:8080/")).toBe("http://127.0.0.1:8080");
    expect(normalizeBaseUrl("http://localhost:8080///")).toBe("http://localhost:8080");
    expect(() => normalizeBaseUrl("ftp://127.0.0.1")).toThrow();
    expect(() => assertAllowedBaseUrl("http://192.168.1.5:8080", false)).toThrow(/loopback/);
    expect(assertAllowedBaseUrl("http://192.168.1.5:8080", true)).toBe("http://192.168.1.5:8080");
  });

  it("refuses link-local and cloud metadata targets even when remote mode is enabled", () => {
    const blocked = [
      "http://169.254.169.254/latest/meta-data/",
      "http://169.254.170.2/v2/credentials",
      "http://2852039166/",
      "http://[fe80::1]:8080",
      "http://[::ffff:169.254.169.254]/",
      "http://[fd00:ec2::254]/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://100.100.100.200/latest/meta-data/",
    ];
    for (const url of blocked) {
      expect(() => assertAllowedBaseUrl(url, true), url).toThrow(/link-local|metadata/i);
    }
    // Ordinary LAN and loopback targets still work in remote mode.
    expect(assertAllowedBaseUrl("http://10.0.0.150:8080", true)).toBe("http://10.0.0.150:8080");
    expect(assertAllowedBaseUrl("http://127.0.0.1:8080", true)).toBe("http://127.0.0.1:8080");
  });
});
