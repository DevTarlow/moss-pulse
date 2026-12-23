import { createSseParser } from "../../shared/sse.js";
import type { TargetMode, Timings, Usage } from "../../shared/types.js";
import { HttpError } from "./httpError.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface StreamRequest {
  baseUrl: string;
  targetMode?: TargetMode;
  apiKey?: string;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  includeLlamaExtras?: boolean;
  topK?: number;
  minP?: number;
  repeatPenalty?: number;
  seed?: number;
  cachePrompt?: boolean;
  ignoreEos?: boolean;
  timingsPerToken?: boolean;
  tools?: unknown[];
  signal?: AbortSignal;
}

export interface StreamDelta {
  content?: string;
  reasoning?: string;
}

export interface StreamResult {
  usage: Usage | null;
  timings: Timings | null;
  finishReason: string | null;
  systemFingerprint: string | null;
  itlSamplesMs: number[];
  warnings: string[];
}

export interface StreamHandlers {
  onDelta(delta: StreamDelta): void;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readText(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function normalizeUsage(raw: unknown): Usage | null {
  if (!isRecord(raw)) return null;
  const details = isRecord(raw.prompt_tokens_details) ? raw.prompt_tokens_details : null;
  const cachedTokens = details ? toNumber(details.cached_tokens) : null;
  const usage: Usage = {
    promptTokens: toNumber(raw.prompt_tokens ?? raw.promptTokens),
    completionTokens: toNumber(raw.completion_tokens ?? raw.completionTokens),
    totalTokens: toNumber(raw.total_tokens ?? raw.totalTokens),
  };
  if (cachedTokens !== null) usage.cachedTokens = cachedTokens;
  return usage;
}

export function normalizeTimings(raw: unknown): Timings | null {
  if (!isRecord(raw)) return null;
  const timings: Timings = {
    promptMs: toNumber(raw.prompt_ms ?? raw.promptMs),
    promptPerSecond: toNumber(raw.prompt_per_second ?? raw.promptPerSecond),
    predictedMs: toNumber(raw.predicted_ms ?? raw.predictedMs),
    predictedPerSecond: toNumber(raw.predicted_per_second ?? raw.predictedPerSecond),
    promptN: toNumber(raw.prompt_n ?? raw.promptN),
    predictedN: toNumber(raw.predicted_n ?? raw.predictedN),
  };
  const cacheN = toNumber(raw.cache_n ?? raw.cacheN);
  if (cacheN !== null) timings.cacheN = cacheN;
  const promptPerTokenMs = toNumber(raw.prompt_per_token_ms ?? raw.promptPerTokenMs);
  if (promptPerTokenMs !== null) timings.promptPerTokenMs = promptPerTokenMs;
  const predictedPerTokenMs = toNumber(raw.predicted_per_token_ms ?? raw.predictedPerTokenMs);
  if (predictedPerTokenMs !== null) timings.predictedPerTokenMs = predictedPerTokenMs;
  return timings;
}

interface ToolCallAcc {
  name: string;
  argumentsText: string;
  streamedHeader: boolean;
  streamedArgsLen: number;
  bufferedBeforeName: string;
}

interface StreamState {
  usage: Usage | null;
  timings: Timings | null;
  finishReason: string | null;
  systemFingerprint: string | null;
  lastTokenChunkAt: number | null;
  itlSamplesMs: number[];
  warnings: string[];
  sawContent: boolean;
  sawContentText: boolean;
  malformedChunks: number;
  toolCalls: Map<number, ToolCallAcc>;
  streamedToolIndex: number | null;
  closedStreamedTool: boolean;
}

function parseJsonOrString(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    return raw;
  }
}

function formatToolCallsPayload(calls: Array<{ name: string; argumentsText: string }>): string {
  const normalized = calls.map((call) => ({
    name: call.name,
    arguments: parseJsonOrString(call.argumentsText),
  }));
  return JSON.stringify(normalized.length === 1 ? normalized[0] : normalized);
}

function handleToolCallDeltas(
  rawToolCalls: unknown[],
  state: StreamState,
  handlers: StreamHandlers,
): void {
  for (let i = 0; i < rawToolCalls.length; i += 1) {
    const entry = rawToolCalls[i];
    if (!isRecord(entry)) continue;
    const index = typeof entry.index === "number" && Number.isInteger(entry.index) ? entry.index : i;
    let acc = state.toolCalls.get(index);
    if (!acc) {
      acc = { name: "", argumentsText: "", streamedHeader: false, streamedArgsLen: 0, bufferedBeforeName: "" };
      state.toolCalls.set(index, acc);
    }

    const fn = isRecord(entry.function) ? entry.function : null;
    const nameDelta = typeof fn?.name === "string" ? fn.name : "";
    const argsDelta = typeof fn?.arguments === "string" ? fn.arguments : "";
    if (nameDelta) acc.name += nameDelta;
    if (argsDelta) acc.argumentsText += argsDelta;

    // Stream the primary tool call live as {"name": "...", "arguments": ...} when no prose content is present.
    if (!state.sawContentText && state.streamedToolIndex === null && index === 0) {
      state.streamedToolIndex = 0;
    }
    if (state.streamedToolIndex === index && !state.closedStreamedTool) {
      if (!acc.streamedHeader) {
        if (acc.name && (argsDelta || acc.argumentsText || nameDelta)) {
          acc.streamedHeader = true;
          const prefix = `{"name":${JSON.stringify(acc.name)},"arguments":`;
          const pendingArgs = acc.bufferedBeforeName + argsDelta;
          acc.bufferedBeforeName = "";
          acc.streamedArgsLen = acc.argumentsText.length;
          state.sawContent = true;
          handlers.onDelta({ content: prefix + pendingArgs });
        } else if (argsDelta) {
          acc.bufferedBeforeName += argsDelta;
        }
      } else if (argsDelta) {
        acc.streamedArgsLen = acc.argumentsText.length;
        state.sawContent = true;
        handlers.onDelta({ content: argsDelta });
      }
    }
  }
}

function finalizeToolCalls(state: StreamState, handlers: StreamHandlers): void {
  if (state.toolCalls.size === 0) return;
  const ordered = [...state.toolCalls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, value]) => value);

  if (state.streamedToolIndex !== null && !state.closedStreamedTool) {
    state.closedStreamedTool = true;
    const primary = state.toolCalls.get(state.streamedToolIndex);
    if (primary) {
      if (!primary.streamedHeader) {
        const text = formatToolCallsPayload([primary]);
        state.sawContent = true;
        handlers.onDelta({ content: text });
      } else {
        const remaining = primary.argumentsText.slice(primary.streamedArgsLen);
        const needsEmptyObj = primary.argumentsText.trim().length === 0 ? "{}" : "";
        state.sawContent = true;
        handlers.onDelta({ content: `${remaining}${needsEmptyObj}}` });
      }
    }
    const extra = ordered.slice(1);
    if (extra.length > 0) {
      state.sawContent = true;
      handlers.onDelta({ content: `\n${formatToolCallsPayload(extra)}` });
    }
    return;
  }

  const prefix = state.sawContentText ? "\n\n" : "";
  state.sawContent = true;
  handlers.onDelta({ content: `${prefix}${formatToolCallsPayload(ordered)}` });
}

function recordTokenArrival(state: StreamState): void {
  const now = performance.now();
  if (state.lastTokenChunkAt !== null) {
    state.itlSamplesMs.push(Math.max(0, Math.round((now - state.lastTokenChunkAt) * 100) / 100));
  }
  state.lastTokenChunkAt = now;
}

function handlePayload(payload: unknown, state: StreamState, handlers: StreamHandlers): void {
  if (!isRecord(payload)) return;

  if (typeof payload.system_fingerprint === "string" && payload.system_fingerprint.trim()) {
    state.systemFingerprint = payload.system_fingerprint.trim();
  }
  const usage = normalizeUsage(payload.usage);
  if (usage) state.usage = usage;
  const timings = normalizeTimings(payload.timings);
  if (timings) state.timings = timings;

  const choices = Array.isArray(payload.choices) ? payload.choices : [];
  const choice = choices.map((entry) => (isRecord(entry) ? entry : null)).find((entry) => entry !== null);
  if (!choice) return;

  const delta = isRecord(choice.delta) ? choice.delta : null;
  const message = isRecord(choice.message) ? choice.message : null;
  const reasoning = readText(delta?.reasoning_content ?? delta?.reasoning ?? message?.reasoning_content);
  const content = readText(delta?.content ?? message?.content);
  if (reasoning) {
    recordTokenArrival(state);
    state.sawContent = true;
    handlers.onDelta({ reasoning });
  }
  if (content) {
    if (!reasoning) recordTokenArrival(state);
    state.sawContent = true;
    state.sawContentText = true;
    handlers.onDelta({ content });
  }
  if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0) {
    if (!reasoning && !content) recordTokenArrival(state);
    handleToolCallDeltas(delta.tool_calls, state, handlers);
  } else if (Array.isArray(message?.tool_calls) && message.tool_calls.length > 0) {
    const calls = message.tool_calls
      .filter(isRecord)
      .map((entry) => {
        const fn = isRecord(entry.function) ? entry.function : null;
        return {
          name: typeof fn?.name === "string" ? fn.name : "",
          argumentsText: typeof fn?.arguments === "string" ? fn.arguments : JSON.stringify(fn?.arguments ?? {}),
        };
      })
      .filter((entry) => entry.name || entry.argumentsText);
    if (calls.length > 0) {
      const prefix = state.sawContentText ? "\n\n" : "";
      state.sawContent = true;
      handlers.onDelta({ content: `${prefix}${formatToolCallsPayload(calls)}` });
    }
  }
  if (typeof choice.finish_reason === "string" && choice.finish_reason) {
    state.finishReason = choice.finish_reason;
  }
}

function buildBody(request: StreamRequest): string {
  const isRemote = request.targetMode === "remote";
  const includeExtras = isRemote ? request.includeLlamaExtras === true : true;
  const body: Record<string, unknown> = {
    model: request.model,
    messages: request.messages,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (request.temperature !== undefined) body.temperature = request.temperature;
  if (request.topP !== undefined) body.top_p = request.topP;
  if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;
  if (request.seed !== undefined) body.seed = request.seed;
  if (includeExtras) {
    if (request.topK !== undefined) body.top_k = request.topK;
    if (request.minP !== undefined) body.min_p = request.minP;
    if (request.repeatPenalty !== undefined) body.repeat_penalty = request.repeatPenalty;
    if (request.cachePrompt !== undefined) body.cache_prompt = request.cachePrompt;
    if (request.ignoreEos !== undefined) body.ignore_eos = request.ignoreEos;
    if (request.timingsPerToken !== undefined) body.timings_per_token = request.timingsPerToken;
  }
  if (request.tools && request.tools.length > 0) body.tools = request.tools;
  return JSON.stringify(body);
}

function statusError(status: number, detail: string, isRemote: boolean): HttpError {
  const snippet = detail.replace(/\s+/g, " ").trim().slice(0, 400);
  const label = isRemote ? "Remote API" : "llama-server";
  return new HttpError(
    502,
    isRemote ? "remote_api_error" : "llama_error",
    `${label} responded with HTTP ${status}${snippet ? `: ${snippet}` : ""}`,
  );
}

export async function streamChatCompletion(
  request: StreamRequest,
  handlers: StreamHandlers,
): Promise<StreamResult> {
  const isRemote = request.targetMode === "remote";
  const url = isRemote ? `${request.baseUrl}/chat/completions` : `${request.baseUrl}/v1/chat/completions`;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  if (request.apiKey) {
    headers.authorization = `Bearer ${request.apiKey}`;
  }
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers,
      body: buildBody(request),
      signal: request.signal,
    });
  } catch (error) {
    throw toNetworkError(error, isRemote);
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw statusError(response.status, detail, isRemote);
  }

  const contentType = response.headers.get("content-type") ?? "";
  const state: StreamState = {
    usage: null,
    timings: null,
    finishReason: null,
    systemFingerprint: null,
    lastTokenChunkAt: null,
    itlSamplesMs: [],
    warnings: [],
    sawContent: false,
    sawContentText: false,
    malformedChunks: 0,
    toolCalls: new Map(),
    streamedToolIndex: null,
    closedStreamedTool: false,
  };

  if (!contentType.includes("text/event-stream") || !response.body) {
    // The server ignored stream:true and returned a single JSON completion.
    const payload: unknown = await response.json().catch(() => null);
    handlePayload(payload, state, handlers);
    if (!state.sawContent && !state.finishReason) {
      throw new HttpError(
        502,
        isRemote ? "remote_stream_empty" : "llama_stream_empty",
        `${isRemote ? "Remote API" : "llama-server"} returned an empty completion.`,
      );
    }
    return {
      usage: state.usage,
      timings: state.timings,
      finishReason: state.finishReason,
      systemFingerprint: state.systemFingerprint,
      itlSamplesMs: state.itlSamplesMs,
      warnings: state.warnings,
    };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser();
  let sawDone = false;

  const consume = (messages: ReturnType<typeof parser.push>): void => {
    for (const message of messages) {
      const data = message.data.trim();
      if (!data) continue;
      if (data === "[DONE]") {
        sawDone = true;
        continue;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(data);
      } catch {
        state.malformedChunks += 1;
        continue;
      }
      handlePayload(payload, state, handlers);
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      consume(parser.push(decoder.decode(value, { stream: true })));
    }
    consume(parser.push(decoder.decode()));
    consume(parser.end());
    finalizeToolCalls(state, handlers);
  } catch (error) {
    throw toNetworkError(error, isRemote);
  } finally {
    reader.releaseLock();
  }

  if (state.malformedChunks > 0) {
    state.warnings.push(`Ignored ${state.malformedChunks} malformed stream chunk(s).`);
  }
  if (!state.sawContent && !state.finishReason && !state.usage) {
    throw new HttpError(
      502,
      isRemote ? "remote_stream_empty" : "llama_stream_empty",
      `${isRemote ? "Remote API" : "llama-server"} streamed no tokens.`,
    );
  }
  if (!sawDone && !state.finishReason && !state.usage) {
    state.warnings.push("Stream ended without [DONE] or finish_reason.");
  }
  return {
    usage: state.usage,
    timings: state.timings,
    finishReason: state.finishReason,
    systemFingerprint: state.systemFingerprint,
    itlSamplesMs: state.itlSamplesMs,
    warnings: state.warnings,
  };
}

function toNetworkError(error: unknown, isRemote: boolean): Error {
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) return error;
  if (error instanceof HttpError) return error;
  return new HttpError(
    502,
    isRemote ? "remote_api_unreachable" : "llama_unreachable",
    `Could not reach ${isRemote ? "Remote API" : "llama-server"}: ${error instanceof Error ? error.message : String(error)}`,
  );
}
