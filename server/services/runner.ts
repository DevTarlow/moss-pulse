import { randomUUID } from "node:crypto";
import type {
  BenchPreset,
  ConcurrencySummary,
  HostLocality,
  IsoTimestamp,
  ModelInfo,
  RunEvent,
  RunMode,
  RunRequest,
  RunStepSummary,
  RunSummary,
  StepBenchmarkStats,
  StepMetrics,
  SuiteStepKind,
  TargetMode,
} from "../../shared/types.js";
import type { AppConfig } from "../config.js";
import type { RunsDatabase } from "./db.js";
import type { ModelPropsService } from "./modelProps.js";
import type { SettingsService } from "./settings.js";
import { streamChatCompletion, type ChatMessage, type StreamDelta, type StreamResult } from "./llamaStream.js";
import { evaluateStepExpect } from "./expect.js";
import { HttpError } from "./httpError.js";
import { buildCalibrationPrompt, computeBenchmarkStats, quantile, round1, round2 } from "./stats.js";
import { ThinkSplitter, estimateTokens } from "./thinkSplitter.js";
import type { TelemetryService } from "./telemetry.js";
import { assertAllowedBaseUrl, assertAllowedRemoteApiUrl, isLoopbackUrl } from "./url.js";

const SAMPLE_MS = 250;
const DEFAULT_TEMPERATURE = 0.7;
const DEFAULT_MAX_TOKENS = 4096;

export interface PreparedStep {
  id: string;
  label: string;
  kind: SuiteStepKind;
  prompt: string;
  systemPrompt: string | null;
  temperature?: number;
  topP?: number;
  maxTokens: number;
  includeLlamaExtras?: boolean;
  topK?: number;
  minP?: number;
  repeatPenalty?: number;
  seed?: number;
  cachePrompt?: boolean;
  ignoreEos?: boolean;
  timingsPerToken?: boolean;
  targetPromptTokens?: number;
  isWarmup?: boolean;
  iteration?: number;
  totalIterations?: number;
  concurrency?: number;
  tools?: unknown[];
  expect?: Record<string, unknown>;
}

export interface PreparedRun {
  runId: string;
  mode: RunMode;
  targetMode: TargetMode;
  benchPreset?: BenchPreset;
  suiteName: string;
  baseUrl: string;
  apiKey?: string;
  hostLocality: HostLocality;
  model: ModelInfo;
  steps: PreparedStep[];
  startedAt: IsoTimestamp;
}

export interface RunManagerDeps {
  config: AppConfig;
  settings: SettingsService;
  modelProps: ModelPropsService;
  db: RunsDatabase;
  telemetry: TelemetryService;
  suites: import("../../shared/types.js").Suite[];
  now?: () => number;
}

interface PeakSnapshot {
  vramMb: number | null;
  powerW: number | null;
  tempC: number | null;
  gpuName: string | null;
}

type StepOutcome =
  | { type: "ok"; summary: RunStepSummary; systemFingerprint: string | null }
  | { type: "stopped" }
  | { type: "error"; code: string; message: string };

export { round1, round2 };

/** Rolling 1-second decode throughput from token arrival timestamps. */
export function rollingTps(timestamps: number[], now: number, windowMs = 1000): number {
  let count = 0;
  for (let index = timestamps.length - 1; index >= 0; index -= 1) {
    const timestamp = timestamps[index];
    if (timestamp === undefined || now - timestamp > windowMs) break;
    count += 1;
  }
  return round2(count * (1000 / windowMs));
}

export function downsample(values: number[], max: number): number[] {
  if (max <= 0) return [];
  if (values.length <= max) return values.map((value) => round2(value));
  const bucketSize = values.length / max;
  const result: number[] = [];
  for (let index = 0; index < max; index += 1) {
    const start = Math.floor(index * bucketSize);
    const end = Math.max(start + 1, Math.floor((index + 1) * bucketSize));
    let sum = 0;
    let count = 0;
    for (let cursor = start; cursor < end && cursor < values.length; cursor += 1) {
      const value = values[cursor];
      if (value === undefined) continue;
      sum += value;
      count += 1;
    }
    result.push(round2(count > 0 ? sum / count : 0));
  }
  return result;
}

function cleanSystemPrompt(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  return error instanceof Error && error.name === "AbortError";
}

function weightedAverage(
  entries: Array<{ value: number | null; weight: number }>,
): number | null {
  const valid = entries.filter((entry): entry is { value: number; weight: number } => entry.value !== null);
  if (valid.length === 0) return null;
  const totalWeight = valid.reduce((sum, entry) => sum + entry.weight, 0);
  if (totalWeight > 0) {
    return round2(valid.reduce((sum, entry) => sum + entry.value * entry.weight, 0) / totalWeight);
  }
  return round2(valid.reduce((sum, entry) => sum + entry.value, 0) / valid.length);
}

function sumNullable(values: Array<number | null>): number | null {
  const valid = values.filter((value): value is number => value !== null);
  if (valid.length === 0) return null;
  return valid.reduce((sum, value) => sum + value, 0);
}

export function aggregateMetrics(steps: StepMetrics[], elapsedMs: number): StepMetrics {
  const ttfts = steps
    .map((step) => step.ttftMs)
    .filter((value): value is number => value !== null);
  const tpots = steps
    .map((step) => step.tpotMs)
    .filter((value): value is number => value !== null && value !== undefined);
  const itlP50s = steps
    .map((step) => step.itlP50Ms)
    .filter((value): value is number => value !== null && value !== undefined);
  const itlP95s = steps
    .map((step) => step.itlP95Ms)
    .filter((value): value is number => value !== null && value !== undefined);
  const itlP99s = steps
    .map((step) => step.itlP99Ms)
    .filter((value): value is number => value !== null && value !== undefined);
  const overheads = steps
    .map((step) => step.networkOverheadMs)
    .filter((value): value is number => value !== null && value !== undefined);
  const cachedTokens = sumNullable(steps.map((step) => step.cachedPromptTokens ?? null));

  return {
    ttftMs: ttfts.length > 0 ? round1(ttfts.reduce((sum, value) => sum + value, 0) / ttfts.length) : null,
    promptTps: weightedAverage(
      steps.map((step) => ({ value: step.promptTps, weight: step.promptTokens ?? 0 })),
    ),
    decodeTps: weightedAverage(
      steps.map((step) => ({ value: step.decodeTps, weight: step.totalTokens })),
    ),
    promptMs: sumNullable(steps.map((step) => step.promptMs)),
    predictedMs: sumNullable(steps.map((step) => step.predictedMs)),
    promptTokens: sumNullable(steps.map((step) => step.promptTokens)),
    ...(cachedTokens !== null ? { cachedPromptTokens: cachedTokens } : {}),
    thinkingTokens: steps.reduce((sum, step) => sum + step.thinkingTokens, 0),
    outputTokens: steps.reduce((sum, step) => sum + step.outputTokens, 0),
    totalTokens: steps.reduce((sum, step) => sum + step.totalTokens, 0),
    elapsedMs,
    ...(tpots.length > 0 ? { tpotMs: round2(tpots.reduce((a, b) => a + b, 0) / tpots.length) } : {}),
    ...(itlP50s.length > 0 ? { itlP50Ms: round2(itlP50s.reduce((a, b) => a + b, 0) / itlP50s.length) } : {}),
    ...(itlP95s.length > 0 ? { itlP95Ms: round2(Math.max(...itlP95s)) } : {}),
    ...(itlP99s.length > 0 ? { itlP99Ms: round2(Math.max(...itlP99s)) } : {}),
    ...(overheads.length > 0
      ? { networkOverheadMs: round1(overheads.reduce((a, b) => a + b, 0) / overheads.length) }
      : {}),
  };
}

export class RunManager {
  private readonly active = new Map<string, AbortController>();
  private readonly now: () => number;

  constructor(private readonly deps: RunManagerDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  async prepare(request: RunRequest): Promise<PreparedRun> {
    const settings = await this.deps.settings.get();
    const targetMode: TargetMode = request.targetMode ?? settings.targetMode ?? "local";

    if (targetMode === "remote") {
      const rawBaseUrl = request.baseUrl ?? settings.remoteBaseUrl ?? "";
      let baseUrl: string;
      try {
        baseUrl = assertAllowedRemoteApiUrl(rawBaseUrl);
      } catch (error) {
        throw new HttpError(400, "invalid_base_url", error instanceof Error ? error.message : "Invalid Remote API URL.");
      }
      const modelName = (request.model ?? settings.remoteModel ?? "").trim();
      if (!modelName) {
        throw new HttpError(400, "invalid_request", "A model name is required in Remote API mode.");
      }
      const apiKey = request.apiKey?.trim() || this.deps.config.remoteApiKey || undefined;
      const model: ModelInfo = {
        id: modelName,
        name: modelName,
        path: null,
        quant: null,
        nCtx: null,
        chatTemplate: { present: true, family: "openai", supportsTools: true },
      };
      const { suiteName, steps, benchPreset } = this.buildPlan(request, model);
      return {
        runId: randomUUID(),
        mode: request.mode,
        targetMode,
        ...(benchPreset ? { benchPreset } : {}),
        suiteName,
        baseUrl,
        ...(apiKey ? { apiKey } : {}),
        hostLocality: "remote",
        model,
        steps,
        startedAt: new Date(this.now()).toISOString(),
      };
    }

    let baseUrl: string;
    try {
      baseUrl = assertAllowedBaseUrl(request.baseUrl ?? settings.baseUrl, this.deps.config.allowRemote);
    } catch (error) {
      throw new HttpError(400, "invalid_base_url", error instanceof Error ? error.message : "Invalid URL.");
    }

    const { model } = await this.deps.modelProps.resolveModel(baseUrl);
    const hostLocality: HostLocality = isLoopbackUrl(baseUrl) ? "local" : "remote";
    const { suiteName, steps, benchPreset } = this.buildPlan(request, model);
    return {
      runId: randomUUID(),
      mode: request.mode,
      targetMode: "local",
      ...(benchPreset ? { benchPreset } : {}),
      suiteName,
      baseUrl,
      hostLocality,
      model,
      steps,
      startedAt: new Date(this.now()).toISOString(),
    };
  }

  stop(runId: string): boolean {
    const controller = this.active.get(runId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  async run(prepared: PreparedRun, send: (event: RunEvent) => void): Promise<void> {
    const { runId } = prepared;
    const controller = new AbortController();
    this.active.set(runId, controller);

    const isRemoteApi = prepared.targetMode === "remote";
    const recordHostGpu = !isRemoteApi && (prepared.hostLocality === "local" || this.deps.config.simulated);
    const peaks: PeakSnapshot = {
      vramMb: null,
      powerW: null,
      tempC: null,
      gpuName: isRemoteApi ? "N/A (remote)" : null,
    };
    const unsubscribeTelemetry = isRemoteApi
      ? () => undefined
      : this.deps.telemetry.subscribe((frame) => {
          if (!recordHostGpu || !frame.gpu.available) return;
          if (frame.gpu.name) peaks.gpuName = frame.gpu.name;
          if (frame.gpu.vramUsedMb !== null) {
            peaks.vramMb = peaks.vramMb === null ? frame.gpu.vramUsedMb : Math.max(peaks.vramMb, frame.gpu.vramUsedMb);
          }
          if (frame.gpu.powerW !== null) {
            peaks.powerW = peaks.powerW === null ? frame.gpu.powerW : Math.max(peaks.powerW, frame.gpu.powerW);
          }
          if (frame.gpu.tempC !== null) {
            peaks.tempC = peaks.tempC === null ? frame.gpu.tempC : Math.max(peaks.tempC, frame.gpu.tempC);
          }
        });
    if (!isRemoteApi) this.deps.telemetry.setBusy(true);

    const summaries: RunStepSummary[] = [];
    const runStartedAt = this.now();
    try {
      send({
        type: "run.started",
        runId,
        mode: prepared.mode,
        targetMode: prepared.targetMode,
        suiteName: prepared.suiteName,
        startedAt: prepared.startedAt,
        model: prepared.model,
        steps: prepared.steps.map((step, index) => ({
          index,
          id: step.id,
          label: step.label,
          kind: step.kind,
          maxTokens: step.maxTokens,
          ...(step.isWarmup ? { isWarmup: true } : {}),
          ...(step.iteration !== undefined ? { iteration: step.iteration } : {}),
          ...(step.totalIterations !== undefined ? { totalIterations: step.totalIterations } : {}),
          ...(step.targetPromptTokens !== undefined ? { targetPromptTokens: step.targetPromptTokens } : {}),
          ...(step.concurrency !== undefined ? { concurrency: step.concurrency } : {}),
        })),
      });

      const measuredMetrics: StepMetrics[] = [];
      let warmupCount = 0;
      for (let index = 0; index < prepared.steps.length; index += 1) {
        if (controller.signal.aborted) {
          send({ type: "run.stopped", runId, index });
          return;
        }
        const step = prepared.steps[index];
        if (!step) continue;
        const outcome = step.concurrency && step.concurrency > 1
          ? await this.runConcurrentStep(prepared, index, step, controller.signal, send, peaks)
          : await this.runStep(prepared, index, step, controller.signal, send, peaks);
        if (outcome.type === "stopped") {
          send({ type: "run.stopped", runId, index });
          return;
        }
        if (outcome.type === "error") {
          send({ type: "run.error", runId, index, code: outcome.code, message: outcome.message });
          return;
        }
        summaries.push(outcome.summary);
        if (step.isWarmup) {
          warmupCount += 1;
        } else {
          measuredMetrics.push(outcome.summary.metrics);
        }
      }

      const measuredSummaries = summaries.filter((entry) => !entry.isWarmup);
      const aggregateSource = (measuredSummaries.length > 0 ? measuredSummaries : summaries).map((entry) => entry.metrics);
      const benchStats: StepBenchmarkStats | null =
        prepared.mode === "bench" && prepared.benchPreset === "calibration" && measuredMetrics.length > 0
          ? computeBenchmarkStats(measuredMetrics, warmupCount)
          : null;

      if (benchStats && summaries.length > 0) {
        const lastMeasured = [...summaries].reverse().find((entry) => !entry.isWarmup);
        if (lastMeasured) {
          lastMeasured.stats = benchStats;
          if (lastMeasured.rowId) this.deps.db.updateRunStats(lastMeasured.rowId, benchStats);
        }
      }

      const summary: RunSummary = {
        runId,
        mode: prepared.mode,
        targetMode: prepared.targetMode,
        suiteName: prepared.suiteName,
        startedAt: prepared.startedAt,
        completedAt: new Date(this.now()).toISOString(),
        model: prepared.model,
        hostLocality: prepared.hostLocality,
        baseUrl: prepared.baseUrl,
        metrics: aggregateMetrics(aggregateSource, this.now() - runStartedAt),
        steps: summaries,
        ...(benchStats ? { stats: benchStats } : {}),
        peaks: {
          vramMb: peaks.vramMb === null ? null : Math.round(peaks.vramMb),
          powerW: peaks.powerW === null ? null : round1(peaks.powerW),
          tempC: peaks.tempC === null ? null : Math.round(peaks.tempC),
          gpuName: peaks.gpuName,
        },
      };
      send({ type: "run.completed", runId, summary });
    } finally {
      this.active.delete(runId);
      unsubscribeTelemetry();
      if (!isRemoteApi) this.deps.telemetry.setBusy(false);
    }
  }

  private buildPlan(
    request: RunRequest,
    model: ModelInfo,
  ): { suiteName: string; benchPreset?: BenchPreset; steps: PreparedStep[] } {
    if (request.mode === "single") {
      const prompt = request.prompt?.trim();
      if (!prompt) throw new HttpError(400, "invalid_request", "A prompt is required.");
      return {
        suiteName: "single",
        steps: [
          {
            id: "single",
            label: "Single prompt",
            kind: "custom",
            prompt,
            systemPrompt: cleanSystemPrompt(request.systemPrompt),
            temperature: request.temperature ?? DEFAULT_TEMPERATURE,
            ...(request.topP !== undefined ? { topP: request.topP } : {}),
            maxTokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
            ...(request.includeLlamaExtras !== undefined ? { includeLlamaExtras: request.includeLlamaExtras } : {}),
            ...(request.topK !== undefined ? { topK: request.topK } : {}),
            ...(request.minP !== undefined ? { minP: request.minP } : {}),
            ...(request.repeatPenalty !== undefined ? { repeatPenalty: request.repeatPenalty } : {}),
            ...(request.seed !== undefined ? { seed: request.seed } : {}),
            ...(request.cachePrompt !== undefined ? { cachePrompt: request.cachePrompt } : {}),
            ...(request.ignoreEos !== undefined ? { ignoreEos: request.ignoreEos } : {}),
            ...(request.timingsPerToken !== undefined ? { timingsPerToken: request.timingsPerToken } : {}),
          },
        ],
      };
    }

    if (request.mode === "bench") {
      return this.buildBenchPlan(request, model);
    }

    const suite = this.deps.suites.find((entry) => entry.id === request.suiteId);
    if (!suite) {
      throw new HttpError(404, "suite_not_found", `No lab suite named "${request.suiteId}".`);
    }
    const maxSafeCtx = model.nCtx ?? 32768;
    return {
      suiteName: suite.id,
      steps: suite.steps.map((step) => {
        const maxTokens = request.maxTokens ?? step.maxTokens ?? DEFAULT_MAX_TOKENS;
        const clampedTarget = step.targetPromptTokens
          ? Math.min(step.targetPromptTokens, Math.max(128, maxSafeCtx - maxTokens - 64))
          : undefined;
        const prompt = clampedTarget
          ? buildCalibrationPrompt(clampedTarget, step.prompt)
          : step.prompt;
        return {
          id: step.id,
          label: clampedTarget && clampedTarget !== step.targetPromptTokens
            ? `${step.label} (clamped ${clampedTarget})`
            : step.label,
          kind: step.kind,
          prompt,
          systemPrompt:
            cleanSystemPrompt(step.systemPrompt) ??
            cleanSystemPrompt(request.systemPrompt) ??
            cleanSystemPrompt(suite.systemPrompt),
          ...(step.temperature !== undefined
            ? { temperature: step.temperature }
            : request.temperature !== undefined
              ? { temperature: request.temperature }
              : {}),
          ...(request.topP !== undefined ? { topP: request.topP } : {}),
          maxTokens,
          ...(request.includeLlamaExtras !== undefined ? { includeLlamaExtras: request.includeLlamaExtras } : {}),
          ...(request.topK !== undefined ? { topK: request.topK } : {}),
          ...(request.minP !== undefined ? { minP: request.minP } : {}),
          ...(request.repeatPenalty !== undefined ? { repeatPenalty: request.repeatPenalty } : {}),
          ...(step.seed !== undefined ? { seed: step.seed } : request.seed !== undefined ? { seed: request.seed } : {}),
          ...(step.cachePrompt !== undefined
            ? { cachePrompt: step.cachePrompt }
            : request.cachePrompt !== undefined
              ? { cachePrompt: request.cachePrompt }
              : {}),
          ...(step.ignoreEos !== undefined
            ? { ignoreEos: step.ignoreEos }
            : request.ignoreEos !== undefined
              ? { ignoreEos: request.ignoreEos }
              : {}),
          ...(request.timingsPerToken !== undefined ? { timingsPerToken: request.timingsPerToken } : {}),
          ...(clampedTarget !== undefined ? { targetPromptTokens: clampedTarget } : {}),
          ...(step.tools ? { tools: step.tools } : {}),
          ...(step.expect ? { expect: step.expect } : {}),
        };
      }),
    };
  }

  private buildBenchPlan(
    request: RunRequest,
    model: ModelInfo,
  ): { suiteName: string; benchPreset: BenchPreset; steps: PreparedStep[] } {
    const preset: BenchPreset = request.benchPreset ?? "calibration";
    const decodeTokens = request.decodeTokens ?? request.maxTokens ?? 128;
    const temperature = request.temperature ?? 0;
    const seed = request.seed ?? 42;
    const cachePrompt = request.cachePrompt ?? false;
    const ignoreEos = request.ignoreEos ?? true;
    const systemPrompt =
      cleanSystemPrompt(request.systemPrompt) ??
      "You are a latency calibration target. Continue the numbered stream cleanly without commentary.";
    const maxSafeCtx = model.nCtx ?? 32768;

    if (preset === "context-sweep") {
      const requestedSizes = request.contextSizes ?? [512, 2048, 8192, 16384];
      const maxPromptBudget = Math.max(128, maxSafeCtx - decodeTokens - 64);
      const uniqueClamped = Array.from(
        new Set(requestedSizes.map((size) => Math.min(size, maxPromptBudget))),
      ).sort((a, b) => a - b);

      const steps: PreparedStep[] = uniqueClamped.map((target) => ({
        id: `ctx-${target}`,
        label: `pp${target} + tg${decodeTokens}`,
        kind: "calibration",
        prompt: buildCalibrationPrompt(target, request.prompt),
        systemPrompt,
        temperature,
        maxTokens: decodeTokens,
        seed,
        cachePrompt,
        ignoreEos,
        timingsPerToken: true,
        targetPromptTokens: target,
        expect: { allowLengthFinish: true },
      }));

      return { suiteName: "bench:context-sweep", benchPreset: preset, steps };
    }

    if (preset === "concurrency") {
      const concurrency = request.concurrency ?? 2;
      const prompt = request.prompt?.trim() || buildCalibrationPrompt(512);
      return {
        suiteName: "bench:concurrency",
        benchPreset: preset,
        steps: [
          {
            id: `conc-${concurrency}`,
            label: `${concurrency}x parallel (${decodeTokens} tok)`,
            kind: "calibration",
            prompt,
            systemPrompt,
            temperature,
            maxTokens: decodeTokens,
            seed,
            cachePrompt,
            ignoreEos,
            timingsPerToken: false,
            concurrency,
            expect: { allowLengthFinish: true },
          },
        ],
      };
    }

    const warmup = request.warmup ?? 1;
    const iterations = request.iterations ?? 3;
    const basePrompt = request.prompt?.trim() || buildCalibrationPrompt(512);
    const steps: PreparedStep[] = [];

    for (let w = 0; w < warmup; w += 1) {
      steps.push({
        id: `warmup-${w + 1}`,
        label: warmup > 1 ? `Warmup ${w + 1}/${warmup}` : "Warmup",
        kind: "calibration",
        prompt: basePrompt,
        systemPrompt,
        temperature,
        maxTokens: decodeTokens,
        seed: seed + w,
        cachePrompt,
        ignoreEos,
        timingsPerToken: true,
        isWarmup: true,
        expect: { allowLengthFinish: true },
      });
    }

    for (let i = 0; i < iterations; i += 1) {
      steps.push({
        id: `iter-${i + 1}`,
        label: `Iteration ${i + 1}/${iterations}`,
        kind: "calibration",
        prompt: basePrompt,
        systemPrompt,
        temperature,
        maxTokens: decodeTokens,
        seed: seed + warmup + i,
        cachePrompt,
        ignoreEos,
        timingsPerToken: true,
        iteration: i + 1,
        totalIterations: iterations,
        expect: { allowLengthFinish: true },
      });
    }

    return { suiteName: "bench:calibration", benchPreset: preset, steps };
  }

  private async runStep(
    prepared: PreparedRun,
    index: number,
    step: PreparedStep,
    signal: AbortSignal,
    send: (event: RunEvent) => void,
    peaks: PeakSnapshot,
  ): Promise<StepOutcome> {
    const { runId } = prepared;
    const stepStart = this.now();
    send({
      type: "step.started",
      runId,
      index,
      label: step.label,
      kind: step.kind,
      startedAt: new Date(stepStart).toISOString(),
    });

    let outputText = "";
    const splitter = new ThinkSplitter((channel, text) => {
      if (channel === "output") outputText += text;
      send({ type: "step.delta", runId, index, channel, text });
    });
    const tokenWindow: Array<{ at: number; tokens: number }> = [];
    let windowHead = 0;
    let windowTokens = 0;
    let deltaCount = 0;
    let firstTokenAt: number | null = null;
    let lastTokenAt: number | null = null;
    const samples: number[] = [];
    let finished = false;

    const pruneWindow = (now: number, windowMs = 1000): number => {
      while (windowHead < tokenWindow.length) {
        const entry = tokenWindow[windowHead];
        if (!entry || now - entry.at <= windowMs) break;
        windowTokens -= entry.tokens;
        windowHead += 1;
      }
      if (windowHead > 64 && windowHead * 2 >= tokenWindow.length) {
        tokenWindow.splice(0, windowHead);
        windowHead = 0;
      }
      return round2(windowTokens * (1000 / windowMs));
    };

    const onDelta = (delta: StreamDelta): void => {
      const at = this.now();
      const deltaTokens = Math.max(
        1,
        estimateTokens(`${delta.reasoning ?? ""}${delta.content ?? ""}`),
      );
      tokenWindow.push({ at, tokens: deltaTokens });
      windowTokens += deltaTokens;
      deltaCount += 1;
      if (firstTokenAt === null) firstTokenAt = at;
      lastTokenAt = at;
      if (delta.reasoning) splitter.pushReasoning(delta.reasoning);
      if (delta.content) splitter.pushContent(delta.content);
    };

    const currentMetrics = (): StepMetrics => {
      const at = this.now();
      const thinking = splitter.thinkingTokens;
      const output = splitter.outputTokens;
      return {
        ttftMs: firstTokenAt === null ? null : round1(firstTokenAt - stepStart),
        promptTps: null,
        decodeTps: pruneWindow(at),
        promptMs: null,
        predictedMs: null,
        promptTokens: null,
        thinkingTokens: thinking,
        outputTokens: output,
        totalTokens: thinking + output,
        elapsedMs: at - stepStart,
      };
    };

    const timer = setInterval(() => {
      if (finished) return;
      const metrics = currentMetrics();
      send({ type: "step.progress", runId, index, metrics });
      const tps = round2(metrics.decodeTps ?? 0);
      samples.push(tps);
      send({ type: "step.sample", runId, index, tps });
    }, SAMPLE_MS);
    timer.unref?.();

    let result: StreamResult | null = null;
    let failure: unknown = null;
    try {
      result = await streamChatCompletion(
        {
          baseUrl: prepared.baseUrl,
          targetMode: prepared.targetMode,
          ...(prepared.apiKey ? { apiKey: prepared.apiKey } : {}),
          model: prepared.model.id ?? prepared.model.name,
          messages: this.buildMessages(step),
          ...(step.temperature !== undefined ? { temperature: step.temperature } : {}),
          ...(step.topP !== undefined ? { topP: step.topP } : {}),
          maxTokens: step.maxTokens,
          ...(step.includeLlamaExtras !== undefined ? { includeLlamaExtras: step.includeLlamaExtras } : {}),
          ...(step.topK !== undefined ? { topK: step.topK } : {}),
          ...(step.minP !== undefined ? { minP: step.minP } : {}),
          ...(step.repeatPenalty !== undefined ? { repeatPenalty: step.repeatPenalty } : {}),
          ...(step.seed !== undefined ? { seed: step.seed } : {}),
          ...(step.cachePrompt !== undefined ? { cachePrompt: step.cachePrompt } : {}),
          ...(step.ignoreEos !== undefined ? { ignoreEos: step.ignoreEos } : {}),
          ...(step.timingsPerToken !== undefined ? { timingsPerToken: step.timingsPerToken } : {}),
          ...(step.tools ? { tools: step.tools } : {}),
          signal,
        },
        { onDelta },
      );
    } catch (error) {
      failure = error;
    } finally {
      finished = true;
      clearInterval(timer);
      splitter.flush();
    }

    if (failure !== null) {
      if (isAbortError(failure, signal)) return { type: "stopped" };
      const code = failure instanceof HttpError ? failure.code : "llama_error";
      const message = failure instanceof Error ? failure.message : String(failure);
      return { type: "error", code, message };
    }
    if (!result) return { type: "error", code: "llama_error", message: "No completion was produced." };

    const metrics = this.finalMetrics(result, deltaCount, firstTokenAt, lastTokenAt, stepStart, splitter, peaks);
    const validation = evaluateStepExpect(step.expect, outputText, result.finishReason);
    if (samples.length === 0 && metrics.decodeTps !== null) {
      samples.push(round2(metrics.decodeTps));
    }
    const sparkline = downsample(samples, 300);

    send({
      type: "step.metrics",
      runId,
      index,
      metrics,
      sparkline,
      finishReason: result.finishReason,
      usage: result.usage,
      timings: result.timings,
      ...(validation ? { validation } : {}),
    });

    let rowId: string | null = null;
    if (!step.isWarmup) {
      const row = this.deps.db.insertRun({
        suiteName: prepared.suiteName,
        promptLabel: step.label,
        modelName: prepared.model.name,
        quant: prepared.model.quant,
        ctxSize: prepared.model.nCtx,
        gpuName: peaks.gpuName,
        ttftMs: metrics.ttftMs,
        promptTps: metrics.promptTps,
        decodeTps: metrics.decodeTps,
        thinkingTokens: metrics.thinkingTokens,
        outputTokens: metrics.outputTokens,
        peakVramMb: peaks.vramMb === null ? null : Math.round(peaks.vramMb),
        peakPowerW: peaks.powerW === null ? null : round1(peaks.powerW),
        peakTempC: peaks.tempC === null ? null : Math.round(peaks.tempC),
        sparkline,
        runMode: prepared.mode,
        targetMode: prepared.targetMode,
        baseUrl: prepared.baseUrl,
        hostLocality: prepared.hostLocality,
        systemFingerprint: result.systemFingerprint ?? prepared.model.systemFingerprint ?? null,
        temperature: step.temperature ?? null,
        seed: step.seed ?? null,
        cachePrompt: step.cachePrompt ?? null,
        cachedTokens: metrics.cachedPromptTokens ?? null,
        promptTokens: metrics.promptTokens,
        tpotMs: metrics.tpotMs ?? null,
        itlP50Ms: metrics.itlP50Ms ?? null,
        itlP95Ms: metrics.itlP95Ms ?? null,
        itlP99Ms: metrics.itlP99Ms ?? null,
        networkOverheadMs: metrics.networkOverheadMs ?? null,
        totalSlots: prepared.model.totalSlots ?? null,
        validationPassed: validation ? validation.passed : null,
      });
      rowId = row.id;
      send({ type: "step.saved", runId, index, row });
    }

    return {
      type: "ok",
      systemFingerprint: result.systemFingerprint,
      summary: {
        index,
        id: step.id,
        label: step.label,
        kind: step.kind,
        metrics,
        sparkline,
        rowId,
        finishReason: result.finishReason,
        ...(validation ? { validation } : {}),
        ...(step.isWarmup ? { isWarmup: true } : {}),
        ...(step.iteration !== undefined ? { iteration: step.iteration } : {}),
      },
    };
  }

  private async runConcurrentStep(
    prepared: PreparedRun,
    index: number,
    step: PreparedStep,
    signal: AbortSignal,
    send: (event: RunEvent) => void,
    peaks: PeakSnapshot,
  ): Promise<StepOutcome> {
    const { runId } = prepared;
    const requested = Math.max(2, step.concurrency ?? 2);
    const totalSlots = prepared.model.totalSlots ?? null;
    const queuedWarning = totalSlots !== null && requested > totalSlots;
    const stepStart = this.now();

    send({
      type: "step.started",
      runId,
      index,
      label: step.label,
      kind: step.kind,
      startedAt: new Date(stepStart).toISOString(),
    });

    let activeTokens = 0;
    const samples: number[] = [];
    const timer = setInterval(() => {
      const elapsedSec = Math.max(0.1, (this.now() - stepStart) / 1000);
      const tps = round2(activeTokens / elapsedSec);
      samples.push(tps);
      send({ type: "step.sample", runId, index, tps });
    }, SAMPLE_MS);
    timer.unref?.();

    const messages = this.buildMessages(step);
    const workers = Array.from({ length: requested }, (_, slotIdx) => {
      let localDeltas = 0;
      let firstAt: number | null = null;
      return streamChatCompletion(
        {
          baseUrl: prepared.baseUrl,
          targetMode: prepared.targetMode,
          ...(prepared.apiKey ? { apiKey: prepared.apiKey } : {}),
          model: prepared.model.id ?? prepared.model.name,
          messages,
          ...(step.temperature !== undefined ? { temperature: step.temperature } : {}),
          ...(step.topP !== undefined ? { topP: step.topP } : {}),
          maxTokens: step.maxTokens,
          ...(step.includeLlamaExtras !== undefined ? { includeLlamaExtras: step.includeLlamaExtras } : {}),
          ...(step.topK !== undefined ? { topK: step.topK } : {}),
          ...(step.minP !== undefined ? { minP: step.minP } : {}),
          ...(step.repeatPenalty !== undefined ? { repeatPenalty: step.repeatPenalty } : {}),
          ...(step.seed !== undefined ? { seed: step.seed + slotIdx } : {}),
          ...(step.cachePrompt !== undefined ? { cachePrompt: step.cachePrompt } : {}),
          ...(step.ignoreEos !== undefined ? { ignoreEos: step.ignoreEos } : {}),
          signal,
        },
        {
          onDelta: (delta) => {
            if (firstAt === null) firstAt = this.now();
            const est = Math.max(1, estimateTokens(`${delta.reasoning ?? ""}${delta.content ?? ""}`));
            localDeltas += est;
            activeTokens += est;
          },
        },
      ).then((res) => ({ ok: true as const, res, firstAt, localDeltas }))
        .catch((err: unknown) => ({ ok: false as const, err }));
    });

    let settled: Array<
      | { ok: true; res: StreamResult; firstAt: number | null; localDeltas: number }
      | { ok: false; err: unknown }
    >;
    try {
      settled = await Promise.all(workers);
    } finally {
      clearInterval(timer);
    }

    if (signal.aborted) return { type: "stopped" };

    const wallMs = Math.max(1, this.now() - stepStart);
    const successes = settled.filter((s): s is { ok: true; res: StreamResult; firstAt: number | null; localDeltas: number } => s.ok);
    const failedCount = settled.length - successes.length;
    if (successes.length === 0) {
      const firstErr = settled.find((s): s is { ok: false; err: unknown } => !s.ok)?.err;
      return {
        type: "error",
        code: firstErr instanceof HttpError ? firstErr.code : "llama_error",
        message: firstErr instanceof Error ? firstErr.message : "All concurrent requests failed.",
      };
    }

    const totalCompletionTokens = successes.reduce(
      (sum, item) => sum + (item.res.usage?.completionTokens ?? item.res.timings?.predictedN ?? item.localDeltas),
      0,
    );
    const totalPromptTokens = successes.reduce(
      (sum, item) => sum + (item.res.timings?.promptN ?? item.res.usage?.promptTokens ?? 0),
      0,
    );
    const aggregateDecodeTps = round2((totalCompletionTokens / wallMs) * 1000);
    const perReqTps = successes
      .map((s) => s.res.timings?.predictedPerSecond)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    const avgRequestDecodeTps =
      perReqTps.length > 0
        ? round2(perReqTps.reduce((a, b) => a + b, 0) / perReqTps.length)
        : round2(aggregateDecodeTps / successes.length);
    const ttfts = successes
      .map((s) => (s.firstAt !== null ? s.firstAt - stepStart : null))
      .filter((v): v is number => v !== null);
    const avgTtftMs = ttfts.length > 0 ? round1(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : null;
    const allItls = successes.flatMap((s) => s.res.itlSamplesMs).sort((a, b) => a - b);

    const concurrencySummary: ConcurrencySummary = {
      requested,
      totalSlots,
      queuedWarning,
      completedCount: successes.length,
      failedCount,
      aggregateDecodeTps,
      avgRequestDecodeTps,
      wallMs,
    };

    const metrics: StepMetrics = {
      ttftMs: avgTtftMs,
      promptTps: totalPromptTokens > 0 ? round2((totalPromptTokens / wallMs) * 1000) : null,
      decodeTps: aggregateDecodeTps,
      promptMs: null,
      predictedMs: wallMs,
      promptTokens: totalPromptTokens,
      thinkingTokens: 0,
      outputTokens: totalCompletionTokens,
      totalTokens: totalCompletionTokens,
      elapsedMs: wallMs,
      tpotMs: avgRequestDecodeTps > 0 ? round2(1000 / avgRequestDecodeTps) : null,
      itlP50Ms: quantile(allItls, 0.5),
      itlP95Ms: quantile(allItls, 0.95),
      itlP99Ms: quantile(allItls, 0.99),
    };

    if (samples.length === 0) samples.push(aggregateDecodeTps);
    const sparkline = downsample(samples, 300);

    const summaryText = [
      `Concurrent requests: ${successes.length}/${requested} completed in ${(wallMs / 1000).toFixed(2)}s`,
      `Aggregate throughput: ${aggregateDecodeTps} tok/s (avg ${avgRequestDecodeTps} tok/s per request)`,
      queuedWarning
        ? `Note: llama-server reports total_slots=${totalSlots}, so ${requested} concurrent requests queued on the server.`
        : `Server slots: ${totalSlots ?? "unknown"}`,
    ].join("\n");
    send({ type: "step.delta", runId, index, channel: "output", text: summaryText });

    send({
      type: "step.metrics",
      runId,
      index,
      metrics,
      sparkline,
      finishReason: failedCount > 0 ? "partial" : "stop",
      usage: null,
      timings: null,
      concurrency: concurrencySummary,
    });

    const row = this.deps.db.insertRun({
      suiteName: prepared.suiteName,
      promptLabel: step.label,
      modelName: prepared.model.name,
      quant: prepared.model.quant,
      ctxSize: prepared.model.nCtx,
      gpuName: peaks.gpuName,
      ttftMs: metrics.ttftMs,
      promptTps: metrics.promptTps,
      decodeTps: metrics.decodeTps,
      thinkingTokens: 0,
      outputTokens: totalCompletionTokens,
      peakVramMb: peaks.vramMb === null ? null : Math.round(peaks.vramMb),
      peakPowerW: peaks.powerW === null ? null : round1(peaks.powerW),
      peakTempC: peaks.tempC === null ? null : Math.round(peaks.tempC),
      sparkline,
      runMode: prepared.mode,
      targetMode: prepared.targetMode,
      baseUrl: prepared.baseUrl,
      hostLocality: prepared.hostLocality,
      systemFingerprint: successes[0]?.res.systemFingerprint ?? prepared.model.systemFingerprint ?? null,
      temperature: step.temperature,
      seed: step.seed ?? null,
      cachePrompt: step.cachePrompt ?? null,
      promptTokens: totalPromptTokens,
      tpotMs: metrics.tpotMs ?? null,
      itlP50Ms: metrics.itlP50Ms ?? null,
      itlP95Ms: metrics.itlP95Ms ?? null,
      itlP99Ms: metrics.itlP99Ms ?? null,
      totalSlots,
    });
    send({ type: "step.saved", runId, index, row });

    return {
      type: "ok",
      systemFingerprint: successes[0]?.res.systemFingerprint ?? null,
      summary: {
        index,
        id: step.id,
        label: step.label,
        kind: step.kind,
        metrics,
        sparkline,
        rowId: row.id,
        finishReason: failedCount > 0 ? "partial" : "stop",
        concurrency: concurrencySummary,
      },
    };
  }

  private buildMessages(step: PreparedStep): ChatMessage[] {
    const messages: ChatMessage[] = [];
    if (step.systemPrompt) messages.push({ role: "system", content: step.systemPrompt });
    messages.push({ role: "user", content: step.prompt });
    return messages;
  }

  private finalMetrics(
    result: StreamResult,
    deltaCount: number,
    firstTokenAt: number | null,
    lastTokenAt: number | null,
    stepStart: number,
    splitter: ThinkSplitter,
    peaks: PeakSnapshot,
  ): StepMetrics {
    const finishedAt = this.now();
    const usage = result.usage;
    const timings = result.timings;
    const cachedPromptTokens = timings?.cacheN ?? usage?.cachedTokens ?? null;
    const uncachedPromptTokens = timings?.promptN ?? usage?.promptTokens ?? null;
    const promptMs = timings?.promptMs ?? null;
    const promptTps =
      timings?.promptPerSecond ??
      (promptMs !== null && promptMs > 0 && uncachedPromptTokens !== null && uncachedPromptTokens > 0
        ? round2((uncachedPromptTokens / promptMs) * 1000)
        : null);
    const predictedMs = timings?.predictedMs ?? null;
    const completionTokens = usage?.completionTokens ?? timings?.predictedN ?? null;
    const postTtftMs =
      firstTokenAt !== null
        ? Math.max(1, (lastTokenAt !== null && lastTokenAt > firstTokenAt ? lastTokenAt : finishedAt) - firstTokenAt)
        : null;
    const estimatedTokens = splitter.thinkingTokens + splitter.outputTokens;
    const effectiveCompletionTokens =
      completionTokens !== null && completionTokens > 0
        ? completionTokens
        : estimatedTokens > 0
          ? estimatedTokens
          : deltaCount;
    const decodeTps =
      timings?.predictedPerSecond ??
      (predictedMs !== null && predictedMs > 0 && completionTokens !== null
        ? round2((completionTokens / predictedMs) * 1000)
        : postTtftMs !== null && effectiveCompletionTokens > 0
          ? round2((effectiveCompletionTokens / postTtftMs) * 1000)
          : this.decodeFromSpan(deltaCount, firstTokenAt, lastTokenAt));

    const tpotMs =
      timings?.predictedPerTokenMs !== undefined && timings.predictedPerTokenMs !== null
        ? round2(timings.predictedPerTokenMs)
        : predictedMs !== null && predictedMs > 0 && completionTokens !== null && completionTokens > 1
          ? round2(predictedMs / (completionTokens - 1))
          : decodeTps !== null && decodeTps > 0
            ? round2(1000 / decodeTps)
            : null;

    const sortedItls = [...result.itlSamplesMs].sort((a, b) => a - b);
    const itlP50Ms = quantile(sortedItls, 0.5);
    const itlP95Ms = quantile(sortedItls, 0.95);
    const itlP99Ms = quantile(sortedItls, 0.99);
    const ttftMs = firstTokenAt === null ? null : round1(firstTokenAt - stepStart);
    const networkOverheadMs =
      ttftMs !== null && promptMs !== null ? round1(Math.max(0, ttftMs - promptMs)) : null;
    const tokensPerWatt =
      decodeTps !== null && peaks.powerW !== null && peaks.powerW > 0
        ? round2(decodeTps / peaks.powerW)
        : null;

    let thinking = splitter.thinkingTokens;
    let output = splitter.outputTokens;
    if (completionTokens !== null && completionTokens > 0) {
      const counted = thinking + output;
      if (counted === 0) {
        output = completionTokens;
      } else if (thinking > 0 && output === 0) {
        thinking = completionTokens;
        output = 0;
      } else if (output > 0 && thinking === 0) {
        output = completionTokens;
        thinking = 0;
      } else if (counted !== completionTokens) {
        thinking = Math.round(completionTokens * (thinking / counted));
        output = Math.max(0, completionTokens - thinking);
      }
    }

    return {
      ttftMs,
      promptTps,
      decodeTps,
      promptMs: promptMs === null ? null : round1(promptMs),
      predictedMs: predictedMs === null ? null : round1(predictedMs),
      promptTokens: usage?.promptTokens ?? uncachedPromptTokens,
      ...(cachedPromptTokens !== null ? { cachedPromptTokens } : {}),
      thinkingTokens: thinking,
      outputTokens: output,
      totalTokens: thinking + output,
      elapsedMs: finishedAt - stepStart,
      ...(tpotMs !== null ? { tpotMs } : {}),
      ...(itlP50Ms !== null ? { itlP50Ms } : {}),
      ...(itlP95Ms !== null ? { itlP95Ms } : {}),
      ...(itlP99Ms !== null ? { itlP99Ms } : {}),
      ...(networkOverheadMs !== null ? { networkOverheadMs } : {}),
      ...(tokensPerWatt !== null ? { tokensPerWatt } : {}),
    };
  }

  private decodeFromSpan(
    deltaCount: number,
    firstTokenAt: number | null,
    lastTokenAt: number | null,
  ): number | null {
    if (deltaCount === 0 || firstTokenAt === null || lastTokenAt === null) return null;
    if (deltaCount === 1) return 1;
    const span = lastTokenAt - firstTokenAt;
    if (span <= 0) return null;
    return round2(((deltaCount - 1) / span) * 1000);
  }
}
