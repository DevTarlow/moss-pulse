import { randomUUID } from "node:crypto";
import type {
  IsoTimestamp,
  ModelInfo,
  RunEvent,
  RunMode,
  RunRequest,
  RunStepSummary,
  RunSummary,
  StepMetrics,
  SuiteStepKind,
} from "../../shared/types.js";
import type { AppConfig } from "../config.js";
import type { RunsDatabase } from "./db.js";
import type { ModelPropsService } from "./modelProps.js";
import type { SettingsService } from "./settings.js";
import { streamChatCompletion, type ChatMessage, type StreamDelta, type StreamResult } from "./llamaStream.js";
import { evaluateStepExpect } from "./expect.js";
import { HttpError } from "./httpError.js";
import { ThinkSplitter, estimateTokens } from "./thinkSplitter.js";
import type { TelemetryService } from "./telemetry.js";
import { assertAllowedBaseUrl } from "./url.js";

const SAMPLE_MS = 250;
const DEFAULT_TEMPERATURE = 0.7;
const DEFAULT_MAX_TOKENS = 4096;

export interface PreparedStep {
  id: string;
  label: string;
  kind: SuiteStepKind;
  prompt: string;
  systemPrompt: string | null;
  temperature: number;
  maxTokens: number;
  tools?: unknown[];
  expect?: Record<string, unknown>;
}

export interface PreparedRun {
  runId: string;
  mode: RunMode;
  suiteName: string;
  baseUrl: string;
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
  | { type: "ok"; summary: RunStepSummary }
  | { type: "stopped" }
  | { type: "error"; code: string; message: string };

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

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
    thinkingTokens: steps.reduce((sum, step) => sum + step.thinkingTokens, 0),
    outputTokens: steps.reduce((sum, step) => sum + step.outputTokens, 0),
    totalTokens: steps.reduce((sum, step) => sum + step.totalTokens, 0),
    elapsedMs,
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
    let baseUrl: string;
    try {
      baseUrl = assertAllowedBaseUrl(request.baseUrl ?? settings.baseUrl, this.deps.config.allowRemote);
    } catch (error) {
      throw new HttpError(400, "invalid_base_url", error instanceof Error ? error.message : "Invalid URL.");
    }

    const { model } = await this.deps.modelProps.resolveModel(baseUrl);
    const { suiteName, steps } = this.buildPlan(request);
    return {
      runId: randomUUID(),
      mode: request.mode,
      suiteName,
      baseUrl,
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

    const peaks: PeakSnapshot = { vramMb: null, powerW: null, tempC: null, gpuName: null };
    const unsubscribeTelemetry = this.deps.telemetry.subscribe((frame) => {
      if (!frame.gpu.available) return;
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
    this.deps.telemetry.setBusy(true);

    const summaries: RunStepSummary[] = [];
    const runStartedAt = this.now();
    try {
      send({
        type: "run.started",
        runId,
        mode: prepared.mode,
        suiteName: prepared.suiteName,
        startedAt: prepared.startedAt,
        model: prepared.model,
        steps: prepared.steps.map((step, index) => ({
          index,
          id: step.id,
          label: step.label,
          kind: step.kind,
          maxTokens: step.maxTokens,
        })),
      });

      for (let index = 0; index < prepared.steps.length; index += 1) {
        if (controller.signal.aborted) {
          send({ type: "run.stopped", runId, index });
          return;
        }
        const step = prepared.steps[index];
        if (!step) continue;
        const outcome = await this.runStep(prepared, index, step, controller.signal, send, peaks);
        if (outcome.type === "stopped") {
          send({ type: "run.stopped", runId, index });
          return;
        }
        if (outcome.type === "error") {
          send({ type: "run.error", runId, index, code: outcome.code, message: outcome.message });
          return;
        }
        summaries.push(outcome.summary);
      }

      const summary: RunSummary = {
        runId,
        mode: prepared.mode,
        suiteName: prepared.suiteName,
        startedAt: prepared.startedAt,
        completedAt: new Date(this.now()).toISOString(),
        model: prepared.model,
        metrics: aggregateMetrics(
          summaries.map((entry) => entry.metrics),
          this.now() - runStartedAt,
        ),
        steps: summaries,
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
      this.deps.telemetry.setBusy(false);
    }
  }

  private buildPlan(request: RunRequest): { suiteName: string; steps: PreparedStep[] } {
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
            maxTokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
          },
        ],
      };
    }

    const suite = this.deps.suites.find((entry) => entry.id === request.suiteId);
    if (!suite) {
      throw new HttpError(404, "suite_not_found", `No lab suite named "${request.suiteId}".`);
    }
    return {
      suiteName: suite.id,
      steps: suite.steps.map((step) => ({
        id: step.id,
        label: step.label,
        kind: step.kind,
        prompt: step.prompt,
        systemPrompt:
          cleanSystemPrompt(step.systemPrompt) ??
          cleanSystemPrompt(request.systemPrompt) ??
          cleanSystemPrompt(suite.systemPrompt),
        temperature: step.temperature ?? request.temperature ?? DEFAULT_TEMPERATURE,
        maxTokens: request.maxTokens ?? step.maxTokens ?? DEFAULT_MAX_TOKENS,
        ...(step.tools ? { tools: step.tools } : {}),
        ...(step.expect ? { expect: step.expect } : {}),
      })),
    };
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
          model: prepared.model.id ?? prepared.model.name,
          messages: this.buildMessages(step),
          temperature: step.temperature,
          maxTokens: step.maxTokens,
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

    const metrics = this.finalMetrics(result, deltaCount, firstTokenAt, lastTokenAt, stepStart, splitter);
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
    });

    send({ type: "step.saved", runId, index, row });
    return {
      type: "ok",
      summary: {
        index,
        id: step.id,
        label: step.label,
        kind: step.kind,
        metrics,
        sparkline,
        rowId: row.id,
        finishReason: result.finishReason,
        ...(validation ? { validation } : {}),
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
  ): StepMetrics {
    const finishedAt = this.now();
    const usage = result.usage;
    const timings = result.timings;
    const promptTokens = usage?.promptTokens ?? timings?.promptN ?? null;
    const promptMs = timings?.promptMs ?? null;
    const promptTps =
      timings?.promptPerSecond ??
      (promptMs !== null && promptMs > 0 && promptTokens !== null
        ? round2((promptTokens / promptMs) * 1000)
        : null);
    const predictedMs = timings?.predictedMs ?? null;
    const completionTokens = usage?.completionTokens ?? timings?.predictedN ?? null;
    const decodeTps =
      timings?.predictedPerSecond ??
      (predictedMs !== null && predictedMs > 0 && completionTokens !== null
        ? round2((completionTokens / predictedMs) * 1000)
        : this.decodeFromSpan(deltaCount, firstTokenAt, lastTokenAt));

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
      ttftMs: firstTokenAt === null ? null : round1(firstTokenAt - stepStart),
      promptTps,
      decodeTps,
      promptMs: promptMs === null ? null : round1(promptMs),
      predictedMs: predictedMs === null ? null : round1(predictedMs),
      promptTokens,
      thinkingTokens: thinking,
      outputTokens: output,
      totalTokens: thinking + output,
      elapsedMs: finishedAt - stepStart,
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
