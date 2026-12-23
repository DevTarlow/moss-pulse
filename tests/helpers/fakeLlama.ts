import http from "node:http";
import type { AddressInfo } from "node:net";
import { createSseParser } from "../../shared/sse.js";

const DEFAULT_PROPS = {
  model_path: "/models/moss-test-q4_k_m.gguf",
  model_alias: "moss-test",
  n_ctx: 4096,
  chat_template: "{{ messages }} <|im_start|> <|im_end|> tools tool_call",
  default_generation_settings: { n_ctx: 4096 },
};

const DEFAULT_MODELS = {
  object: "list",
  data: [{ id: "moss-test", object: "model" }],
};

export interface FakeToolCall {
  index?: number;
  id?: string;
  name: string;
  argumentsChunks: string[];
}

export interface FakeLlamaOptions {
  props?: unknown;
  models?: unknown;
  modelsStatus?: number;
  chunks?: string[];
  reasoningChunks?: string[];
  toolCalls?: FakeToolCall[];
  finishReason?: string;
  completionTokens?: number;
  chunkDelayMs?: number;
  status?: number;
  nonStreaming?: boolean;
  includeTimings?: boolean;
  badChunk?: boolean;
}

export interface FakeLlama {
  url: string;
  requests: Array<Record<string, unknown>>;
  requestHeaders: Array<http.IncomingHttpHeaders>;
  close(): Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendJson(response: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  response.end(text);
}

export async function startFakeLlama(options: FakeLlamaOptions = {}): Promise<FakeLlama> {
  const requests: Array<Record<string, unknown>> = [];
  const requestHeaders: Array<http.IncomingHttpHeaders> = [];
  const chunks = options.chunks ?? (options.toolCalls ? [] : ["Hello", " from", " the", " lab"]);
  const reasoningChunks = options.reasoningChunks ?? [];
  const toolCalls = options.toolCalls ?? [];
  const finishReason = options.finishReason ?? (toolCalls.length > 0 ? "tool_calls" : "stop");
  const chunkDelayMs = options.chunkDelayMs ?? 0;
  const includeTimings = options.includeTimings ?? true;
  const completionTokens =
    options.completionTokens ??
    Math.max(1, chunks.length + toolCalls.reduce((sum, call) => sum + call.argumentsChunks.length, 0));
  const timings = {
    prompt_n: 10,
    prompt_ms: 100,
    prompt_per_second: 100,
    predicted_n: completionTokens,
    predicted_ms: 1000,
    predicted_per_second: completionTokens,
  };
  const usage = {
    prompt_tokens: 10,
    completion_tokens: completionTokens,
    total_tokens: 10 + completionTokens,
  };

  const server = http.createServer((request, response) => {
    const url = request.url ?? "/";
    if (request.method === "GET" && url === "/props") {
      sendJson(response, 200, options.props ?? DEFAULT_PROPS);
      return;
    }
    if (request.method === "GET" && url === "/v1/models") {
      requestHeaders.push(request.headers);
      if (options.modelsStatus && options.modelsStatus >= 400) {
        sendJson(response, options.modelsStatus, { error: "models unavailable" });
        return;
      }
      sendJson(response, 200, options.models ?? DEFAULT_MODELS);
      return;
    }
    if (request.method === "POST" && url === "/v1/chat/completions") {
      requestHeaders.push(request.headers);
      let body = "";
      request.on("data", (part: Buffer) => {
        body += part.toString("utf8");
      });
      request.on("end", () => {
        try {
          requests.push(JSON.parse(body) as Record<string, unknown>);
        } catch {
          requests.push({});
        }
        void respond(response);
      });
      return;
    }
    sendJson(response, 404, { error: "not found" });
  });

  async function respond(response: http.ServerResponse): Promise<void> {
    if (options.status && options.status >= 400) {
      response.writeHead(options.status, { "content-type": "text/plain" });
      response.end("upstream failure");
      return;
    }
    if (options.nonStreaming) {
      sendJson(response, 200, {
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: chunks.join(""),
              ...(toolCalls.length > 0
                ? {
                    tool_calls: toolCalls.map((call, idx) => ({
                      id: call.id ?? `call_${idx}`,
                      type: "function",
                      function: { name: call.name, arguments: call.argumentsChunks.join("") },
                    })),
                  }
                : {}),
            },
            finish_reason: finishReason,
          },
        ],
        usage,
        ...(includeTimings ? { timings } : {}),
      });
      return;
    }

    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
    });
    let closed = false;
    response.on("close", () => {
      closed = true;
    });
    const write = (payload: unknown): boolean => {
      if (closed || response.writableEnded) return false;
      response.write(`data: ${JSON.stringify(payload)}\n\n`);
      return true;
    };

    write({
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
    });

    for (const token of reasoningChunks) {
      if (!write({ choices: [{ index: 0, delta: { reasoning_content: token }, finish_reason: null }] })) return;
      if (chunkDelayMs > 0) await sleep(chunkDelayMs);
    }
    for (const token of chunks) {
      if (!write({ choices: [{ index: 0, delta: { content: token }, finish_reason: null }] })) return;
      if (chunkDelayMs > 0) await sleep(chunkDelayMs);
    }
    for (let idx = 0; idx < toolCalls.length; idx += 1) {
      const call = toolCalls[idx];
      if (!call) continue;
      const callIndex = call.index ?? idx;
      if (!write({
        choices: [{
          index: 0,
          delta: {
            tool_calls: [{
              index: callIndex,
              id: call.id ?? `call_${callIndex}`,
              type: "function",
              function: { name: call.name, arguments: "" },
            }],
          },
          finish_reason: null,
        }],
      })) return;
      for (const argChunk of call.argumentsChunks) {
        if (!write({
          choices: [{
            index: 0,
            delta: { tool_calls: [{ index: callIndex, function: { arguments: argChunk } }] },
            finish_reason: null,
          }],
        })) return;
        if (chunkDelayMs > 0) await sleep(chunkDelayMs);
      }
    }
    if (closed) return;

    if (options.badChunk) response.write("data: {not json\n\n");

    write({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }] });
    write({ choices: [], usage, ...(includeTimings ? { timings } : {}) });
    if (!closed) {
      response.write("data: [DONE]\n\n");
      response.end();
    }
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    requestHeaders,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export interface SseRecord {
  event: string;
  data: unknown;
}

/** Read an SSE response until `predicate` returns true (or the timeout elapses). */
export async function readSseUntil(
  response: Response,
  predicate: (record: SseRecord) => boolean,
  timeoutMs = 5000,
): Promise<SseRecord[]> {
  if (!response.body) throw new Error("Response has no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser();
  const records: SseRecord[] = [];
  const deadline = Date.now() + timeoutMs;

  try {
    while (Date.now() < deadline) {
      const { done, value } = await reader.read();
      if (done) break;
      const messages = parser.push(decoder.decode(value, { stream: true }));
      for (const message of messages) {
        if (!message.data || message.data === "[DONE]") continue;
        try {
          records.push({ event: message.event, data: JSON.parse(message.data) });
        } catch {
          records.push({ event: message.event, data: message.data });
        }
        if (predicate(records[records.length - 1] as SseRecord)) return records;
      }
    }
    return records;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2000,
  intervalMs = 20,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(intervalMs);
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

export function sleepMs(ms: number): Promise<void> {
  return sleep(ms);
}
