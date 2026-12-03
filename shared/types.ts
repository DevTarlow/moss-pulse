/** Shared DTOs and SSE event unions used by both the Fastify server and the React client. */

export type IsoTimestamp = string;
export type RunMode = "single" | "suite";
export type DeltaChannel = "thinking" | "output";
export type SuiteStepKind = "coding" | "reasoning" | "tool-call" | "custom";
export type ConnectionStatus = "online" | "degraded" | "offline";

export interface ApiErrorBody {
  error: { code: string; message: string };
}

export interface ChatTemplateInfo {
  present: boolean;
  family: string | null;
  supportsTools: boolean;
}

export interface ModelInfo {
  /** Identifier accepted by /v1/chat/completions. */
  id: string | null;
  /** Friendly name shown in the ribbon. */
  name: string;
  /** Absolute model path reported by /props, when available. */
  path: string | null;
  quant: string | null;
  nCtx: number | null;
  chatTemplate: ChatTemplateInfo;
}

export interface ModelProps {
  baseUrl: string;
  status: ConnectionStatus;
  latencyMs: number;
  checkedAt: IsoTimestamp;
  model: ModelInfo | null;
  error: string | null;
  warnings: string[];
}

export interface Usage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export interface Timings {
  promptMs: number | null;
  promptPerSecond: number | null;
  predictedMs: number | null;
  predictedPerSecond: number | null;
  promptN: number | null;
  predictedN: number | null;
}

export interface GpuTelemetry {
  available: boolean;
  reason: string | null;
  name: string | null;
  utilizationPct: number | null;
  vramUsedMb: number | null;
  vramTotalMb: number | null;
  powerW: number | null;
  powerLimitW: number | null;
  tempC: number | null;
}

export interface SystemTelemetry {
  cpuPct: number;
  cpuCount: number;
  ramUsedGb: number;
  ramTotalGb: number;
  swapUsedGb: number;
  swapTotalGb: number;
}

export interface TelemetryFrame {
  /** Epoch milliseconds. */
  at: number;
  simulated: boolean;
  gpu: GpuTelemetry;
  system: SystemTelemetry;
}

export type LogSourceKind = "journal" | "file";

export interface LogSource {
  kind: LogSourceKind;
  unit: string;
  filePath: string;
}

export type LogStatus = "off" | "connecting" | "streaming" | "error" | "unavailable";

export interface LogStatusEvent {
  status: LogStatus;
  message: string | null;
  source: LogSource;
}

export interface LogLineEvent {
  ts: number;
  line: string;
}

export type LogEvent =
  | ({ type: "status" } & LogStatusEvent)
  | ({ type: "line" } & LogLineEvent);

export interface SuiteStep {
  id: string;
  label: string;
  kind: SuiteStepKind;
  prompt: string;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  tools?: unknown[];
  expect?: Record<string, unknown>;
}

export interface Suite {
  id: string;
  name: string;
  description: string;
  version: number;
  systemPrompt?: string;
  steps: SuiteStep[];
}

export interface AppSettings {
  baseUrl: string;
  logSource: LogSource;
  baselineRunId: string | null;
}

export interface RunRequest {
  mode: RunMode;
  prompt?: string;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  suiteId?: string;
  baseUrl?: string;
}

export interface StepMetrics {
  ttftMs: number | null;
  promptTps: number | null;
  decodeTps: number | null;
  promptMs: number | null;
  predictedMs: number | null;
  promptTokens: number | null;
  thinkingTokens: number;
  outputTokens: number;
  totalTokens: number;
  elapsedMs: number;
}

export interface StepValidationResult {
  passed: boolean;
  label: string;
  detail?: string;
}

export interface RunStepDescriptor {
  index: number;
  id: string;
  label: string;
  kind: SuiteStepKind;
  maxTokens: number;
}

export interface RunRow {
  id: string;
  createdAt: IsoTimestamp;
  suiteName: string;
  promptLabel: string;
  modelName: string | null;
  quant: string | null;
  ctxSize: number | null;
  gpuName: string | null;
  ttftMs: number | null;
  promptTps: number | null;
  decodeTps: number | null;
  thinkingTokens: number | null;
  outputTokens: number | null;
  peakVramMb: number | null;
  peakPowerW: number | null;
  peakTempC: number | null;
  sparkline: number[];
}

export interface RunStepSummary {
  index: number;
  id: string;
  label: string;
  kind: SuiteStepKind;
  metrics: StepMetrics;
  sparkline: number[];
  rowId: string | null;
  finishReason: string | null;
  validation?: StepValidationResult | null;
}

export interface RunSummary {
  runId: string;
  mode: RunMode;
  suiteName: string;
  startedAt: IsoTimestamp;
  completedAt: IsoTimestamp;
  model: ModelInfo | null;
  metrics: StepMetrics;
  steps: RunStepSummary[];
  peaks: {
    vramMb: number | null;
    powerW: number | null;
    tempC: number | null;
    gpuName: string | null;
  };
}

export type RunEvent =
  | {
      type: "run.started";
      runId: string;
      mode: RunMode;
      suiteName: string;
      startedAt: IsoTimestamp;
      model: ModelInfo | null;
      steps: RunStepDescriptor[];
    }
  | {
      type: "step.started";
      runId: string;
      index: number;
      label: string;
      kind: SuiteStepKind;
      startedAt: IsoTimestamp;
    }
  | {
      type: "step.delta";
      runId: string;
      index: number;
      channel: DeltaChannel;
      text: string;
    }
  | {
      type: "step.progress";
      runId: string;
      index: number;
      metrics: StepMetrics;
    }
  | {
      type: "step.sample";
      runId: string;
      index: number;
      tps: number;
    }
  | {
      type: "step.metrics";
      runId: string;
      index: number;
      metrics: StepMetrics;
      sparkline: number[];
      finishReason: string | null;
      usage: Usage | null;
      timings: Timings | null;
      validation?: StepValidationResult | null;
    }
  | {
      type: "step.saved";
      runId: string;
      index: number;
      row: RunRow;
    }
  | { type: "run.completed"; runId: string; summary: RunSummary }
  | { type: "run.stopped"; runId: string; index: number | null }
  | {
      type: "run.error";
      runId: string;
      index: number | null;
      code: string;
      message: string;
    };

export type RunHistorySort =
  | "decode_tps"
  | "prompt_tps"
  | "ttft_ms"
  | "peak_vram_mb"
  | "created_at";

export interface HealthResponse {
  status: "ok";
  version: string;
  uptimeSec: number;
  dbPath: string;
  simulated: boolean;
}

export interface RunHistoryResponse {
  runs: RunRow[];
  baselineRunId: string | null;
}

export interface BaselineResponse {
  run: RunRow | null;
}

export interface SuitesResponse {
  suites: Suite[];
  warnings: string[];
}
