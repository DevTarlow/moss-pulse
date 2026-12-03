import { afterEach, describe, expect, it } from "vitest";
import { streamChatCompletion } from "../server/services/llamaStream.js";
import { HttpError } from "../server/services/httpError.js";
import { startFakeLlama, waitFor, type FakeLlama } from "./helpers/fakeLlama.js";

const servers: FakeLlama[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

async function fake(options: Parameters<typeof startFakeLlama>[0] = {}): Promise<FakeLlama> {
  const server = await startFakeLlama(options);
  servers.push(server);
  return server;
}

const request = (url: string) => ({
  baseUrl: url,
  model: "moss-test",
  messages: [{ role: "user" as const, content: "hello" }],
});

describe("streamChatCompletion", () => {
  it("streams reasoning and content deltas and returns usage + timings", async () => {
    const server = await fake({ chunks: ["Hello", " world"], reasoningChunks: ["thinking ", "first"] });
    const deltas: Array<{ content?: string; reasoning?: string }> = [];
    const result = await streamChatCompletion(request(server.url), {
      onDelta: (delta) => deltas.push(delta),
    });

    expect(deltas).toEqual([
      { reasoning: "thinking " },
      { reasoning: "first" },
      { content: "Hello" },
      { content: " world" },
    ]);
    expect(result.finishReason).toBe("stop");
    expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 2, totalTokens: 12 });
    expect(result.timings).toMatchObject({ promptPerSecond: 100, predictedPerSecond: 2 });
    expect(result.warnings).toEqual([]);
  });

  it("falls back to a single JSON completion when streaming is ignored", async () => {
    const server = await fake({ chunks: ["single", " shot"], nonStreaming: true });
    const deltas: Array<{ content?: string }> = [];
    const result = await streamChatCompletion(request(server.url), {
      onDelta: (delta) => deltas.push(delta),
    });
    expect(deltas).toEqual([{ content: "single shot" }]);
    expect(result.usage?.completionTokens).toBe(2);
    expect(result.finishReason).toBe("stop");
  });

  it("ignores malformed SSE chunks and reports a warning", async () => {
    const server = await fake({ badChunk: true });
    const result = await streamChatCompletion(request(server.url), { onDelta: () => undefined });
    expect(result.warnings.join(" ")).toContain("malformed");
  });

  it("omits timings when the server does not send them", async () => {
    const server = await fake({ includeTimings: false });
    const result = await streamChatCompletion(request(server.url), { onDelta: () => undefined });
    expect(result.timings).toBeNull();
    expect(result.usage?.completionTokens).toBe(4);
  });

  it("raises a typed error for upstream HTTP failures", async () => {
    const server = await fake({ status: 500 });
    await expect(
      streamChatCompletion(request(server.url), { onDelta: () => undefined }),
    ).rejects.toMatchObject({ name: "HttpError", statusCode: 502, code: "llama_error" } satisfies Partial<HttpError>);
  });

  it("propagates abort while streaming", async () => {
    const server = await fake({ chunks: Array.from({ length: 20 }, (_, index) => `t${index}`), chunkDelayMs: 40 });
    const controller = new AbortController();
    const deltas: Array<{ content?: string }> = [];
    const promise = streamChatCompletion(
      { ...request(server.url), signal: controller.signal },
      {
        onDelta: (delta) => {
          deltas.push(delta);
          if (deltas.length === 2) controller.abort();
        },
      },
    );
    await expect(promise).rejects.toSatisfy(
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
    await waitFor(() => deltas.length >= 2);
  });

  it("streams OpenAI delta.tool_calls into a JSON object payload", async () => {
    const server = await fake({
      toolCalls: [
        {
          name: "create_ticket",
          argumentsChunks: ['{"title":"Freeze"', ',"priority":"high"}'],
        },
      ],
    });
    let text = "";
    const result = await streamChatCompletion(request(server.url), {
      onDelta: (delta) => {
        if (delta.content) text += delta.content;
      },
    });
    expect(result.finishReason).toBe("tool_calls");
    expect(JSON.parse(text)).toEqual({
      name: "create_ticket",
      arguments: { title: "Freeze", priority: "high" },
    });
  });

  it("handles non-streaming message.tool_calls and length finish_reason", async () => {
    const server = await fake({
      nonStreaming: true,
      finishReason: "length",
      toolCalls: [{ name: "create_ticket", argumentsChunks: ['{"title":"Partial"}'] }],
    });
    let text = "";
    const result = await streamChatCompletion(request(server.url), {
      onDelta: (delta) => {
        if (delta.content) text += delta.content;
      },
    });
    expect(result.finishReason).toBe("length");
    expect(JSON.parse(text)).toEqual({
      name: "create_ticket",
      arguments: { title: "Partial" },
    });
  });
});
