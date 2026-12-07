#!/usr/bin/env node
/**
 * A dependency-free llama-server stand-in for `npm run demo` and the e2e suite.
 * It speaks the same /props, /v1/models, and streaming /v1/chat/completions
 * contract, including usage and the final llama.cpp `timings` object.
 */
import http from "node:http";

const PORT = Number(process.env.MOCK_LLAMA_PORT || 8080);
const HOST = process.env.MOCK_LLAMA_HOST || "127.0.0.1";
const BASE_TPS = Math.max(5, Number(process.env.MOCK_LLAMA_TPS || 40));

const MODEL_PATH = "/models/moss-demo-qwen2.5-7b-instruct-q4_k_m.gguf";
const MODEL_ALIAS = "moss-demo-7b";
const N_CTX = 8192;
const CHAT_TEMPLATE =
  "{% for message in messages %}<|im_start|>{{ message.role }}\n{{ message.content }}<|im_end|>\n{% endfor %}" +
  "{% if tools %}<|im_start|>system\n{{ tools }}\nRespond with tool_calls when a function is needed.<|im_end|>{% endif %}" +
  "<|im_start|>assistant\n";

const FENCE = "```";

const PYTHON_RESPONSE = [
  "<think>",
  "Use os.walk so we can prune .git and node_modules from dirnames in-place, then sort relative paths.",
  "</think>",
  `${FENCE}python`,
  "#!/usr/bin/env python3",
  '"""Count non-blank lines under a directory, skipping .git and node_modules."""',
  "",
  "from __future__ import annotations",
  "",
  "import os",
  "import sys",
  "",
  'SKIP_DIRS = {".git", "node_modules"}',
  "",
  "",
  "def main(argv: list[str]) -> int:",
  '    root = argv[1] if len(argv) > 1 else "."',
  "    rows: list[tuple[str, int]] = []",
  "    total = 0",
  "    for dirpath, dirnames, filenames in os.walk(root):",
  "        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)",
  "        for name in sorted(filenames):",
  "            path = os.path.join(dirpath, name)",
  "            try:",
  '                with open(path, "r", encoding="utf-8", errors="replace") as handle:',
  "                    count = sum(1 for line in handle if line.strip())",
  "            except OSError:",
  "                continue",
  "            rows.append((os.path.relpath(path, root), count))",
  "            total += count",
  "    for rel, count in sorted(rows):",
  '        print(f"{rel}: {count}")',
  '    print(f"total: {total}")',
  "    return 0",
  "",
  "",
  'if __name__ == "__main__":',
  "    raise SystemExit(main(sys.argv))",
  FENCE,
].join("\n");

const LOGIC_RESPONSE = [
  "<think>",
  "Clue 1 keeps Mara away from bench A, and clue 5 keeps Mara away from bench B.",
  "Mara must therefore work at bench C.",
  "June cannot be at bench B (clue 4), and bench C is already taken, so June is at bench A.",
  "That leaves Kavi at bench B.",
  "Clue 3 says the bench run by Kavi grows lichen, so bench B grows lichen.",
  "The fern is not at bench C (clue 2) and C cannot grow lichen, so bench C grows moss.",
  "The remaining specimen, fern, belongs to bench A, which matches June not growing moss.",
  "</think>",
  "A=June/fern; B=Kavi/lichen; C=Mara/moss",
].join("\n");

const JSON_RESPONSE = JSON.stringify({
  name: "create_ticket",
  arguments: {
    title: "Scanner upload freezes pulse chart after ~12s",
    priority: "high",
    assignee: "lab-ops",
    tags: ["scanner", "upload"],
  },
});

const GENERIC_RESPONSE = [
  "<think>",
  "The request is short, so the useful answer is a small set of concrete next steps.",
  "I should keep the language plain and avoid inventing details.",
  "</think>",
  "Here is the short version: start with the smallest change you can verify locally, measure it once, and only then widen the scope. If you share the exact command and the output you saw, I can make the next step specific instead of general.",
].join("\n");

function round2(value) {
  return Math.round(value * 100) / 100;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > 2_000_000) {
        reject(new Error("Request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

let activeSlots = 0;
let totalPromptTokens = 0;
let totalCachedTokens = 0;
let totalPredictedTokens = 0;

function selectResponse(promptText, maxTokens) {
  const value = promptText.toLowerCase();
  if (value.includes("linecount") || value.includes("non-blank lines")) return PYTHON_RESPONSE;
  if (value.includes("logic grid") || value.includes("three lab benches")) return LOGIC_RESPONSE;
  if (value.includes("create_ticket")) return JSON_RESPONSE;
  if (value.includes("calibration stream") || value.includes("calibration sequence")) {
    const count = maxTokens ?? 128;
    return Array.from({ length: count }, (_, idx) => `seq_${idx + 1}`).join(" ");
  }
  return GENERIC_RESPONSE;
}

function tokenize(text) {
  const tokens = [];
  const pattern = /\s+|[^\s]{1,5}/g;
  let match;
  while ((match = pattern.exec(text)) !== null) tokens.push(match[0]);
  return tokens;
}

async function handleChat(request, response) {
  let parsed;
  try {
    parsed = JSON.parse(await readBody(request));
  } catch {
    sendJson(response, 400, { error: { message: "Invalid JSON body." } });
    return;
  }

  const messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
  const promptText = messages
    .map((message) => (typeof message?.content === "string" ? message.content : ""))
    .join("\n");
  const useToolCallDelta =
    Array.isArray(parsed?.tools) && parsed.tools.length > 0 && promptText.toLowerCase().includes("create_ticket");
  const rawMax = Number(parsed?.max_tokens);
  const maxTokens = Number.isFinite(rawMax) && rawMax > 0 ? Math.round(rawMax) : null;
  const answer = selectResponse(promptText, maxTokens);
  const allTokens = tokenize(answer);
  const truncated = maxTokens !== null && allTokens.length > maxTokens;
  const tokens = truncated ? allTokens.slice(0, maxTokens) : allTokens;
  const finishReason = truncated ? "length" : useToolCallDelta ? "tool_calls" : "stop";

  const id = `chatcmpl-moss-${Date.now().toString(36)}`;
  const created = Math.floor(Date.now() / 1000);
  const model = typeof parsed?.model === "string" && parsed.model ? parsed.model : MODEL_ALIAS;
  const cachePrompt = parsed?.cache_prompt !== false;
  const totalPromptSeen = Math.max(6, Math.ceil((promptText.length + 64) / 4));
  const cachedTokens = cachePrompt && totalPromptTokens > 0 ? Math.min(16, Math.floor(totalPromptSeen / 4)) : 0;
  const promptTokens = Math.max(1, totalPromptSeen - cachedTokens);
  const promptMs = 140 + Math.floor(Math.random() * 170);
  const targetTps = BASE_TPS * (0.9 + Math.random() * 0.2);
  const perTokenMs = 1000 / targetTps;

  let closed = false;
  activeSlots += 1;
  response.on("close", () => {
    closed = true;
    activeSlots = Math.max(0, activeSlots - 1);
  });

  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });

  const send = (payload) => {
    if (closed) return false;
    try {
      response.write(`data: ${JSON.stringify(payload)}\n\n`);
      return true;
    } catch {
      closed = true;
      return false;
    }
  };

  send({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
  });

  await sleep(promptMs);
  if (closed) return;

  const decodeStart = Date.now();
  let predictedN = 0;
  if (useToolCallDelta && !truncated) {
    const argsJson = JSON.stringify({
      title: "Scanner upload freezes pulse chart after ~12s",
      priority: "high",
      assignee: "lab-ops",
      tags: ["scanner", "upload"],
    });
    const argTokens = tokenize(argsJson);
    predictedN = 1 + argTokens.length;
    if (!send({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{
        index: 0,
        delta: { tool_calls: [{ index: 0, id: "call_mock_1", type: "function", function: { name: "create_ticket", arguments: "" } }] },
        finish_reason: null,
      }],
    })) {
      return;
    }
    await sleep(perTokenMs);
    for (const token of argTokens) {
      if (closed) return;
      if (!send({
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [{
          index: 0,
          delta: { tool_calls: [{ index: 0, function: { arguments: token } }] },
          finish_reason: null,
        }],
      })) {
        return;
      }
      await sleep(perTokenMs * (0.72 + Math.random() * 0.56));
    }
  } else {
    predictedN = tokens.length;
    for (const token of tokens) {
      if (closed) return;
      if (!send({
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [{ index: 0, delta: { content: token }, finish_reason: null }],
      })) {
        return;
      }
      await sleep(perTokenMs * (0.72 + Math.random() * 0.56));
    }
  }

  const predictedMs = Math.max(1, Date.now() - decodeStart);
  totalPromptTokens += promptTokens;
  totalCachedTokens += cachedTokens;
  totalPredictedTokens += predictedN;
  const promptTps = round2((promptTokens / promptMs) * 1000);
  const decodeTps = round2((predictedN / predictedMs) * 1000);

  send({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    system_fingerprint: "mock-b1000",
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
  });
  send({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    system_fingerprint: "mock-b1000",
    choices: [],
    usage: {
      prompt_tokens: totalPromptSeen,
      completion_tokens: predictedN,
      total_tokens: totalPromptSeen + predictedN,
      prompt_tokens_details: { cached_tokens: cachedTokens },
    },
    timings: {
      cache_n: cachedTokens,
      prompt_n: promptTokens,
      prompt_ms: promptMs,
      prompt_per_token_ms: round2(promptMs / promptTokens),
      prompt_per_second: promptTps,
      predicted_n: predictedN,
      predicted_ms: predictedMs,
      predicted_per_token_ms: round2(predictedMs / Math.max(1, predictedN - 1)),
      predicted_per_second: decodeTps,
    },
  });

  if (!closed) {
    response.write("data: [DONE]\n\n");
    response.end();
  }
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);
  const pathname = url.pathname;

  if (request.method === "GET" && pathname === "/props") {
    sendJson(response, 200, {
      model_path: MODEL_PATH,
      model_alias: MODEL_ALIAS,
      n_ctx: N_CTX,
      chat_template: CHAT_TEMPLATE,
      chat_template_caps: { supports_tools: true, supports_tool_calls: true },
      default_generation_settings: { n_ctx: N_CTX, temperature: 0.7 },
      total_slots: 4,
      endpoint_slots: true,
      endpoint_metrics: true,
      build_info: "moss-pulse mock llama-server",
    });
    return;
  }

  if (request.method === "GET" && pathname === "/slots") {
    const slots = Array.from({ length: 4 }, (_, id) => ({
      id,
      n_ctx: N_CTX,
      speculative: false,
      is_processing: id < activeSlots,
    }));
    sendJson(response, 200, slots);
    return;
  }

  if (request.method === "GET" && pathname === "/metrics") {
    const lines = [
      `llamacpp:prompt_tokens_total ${totalPromptTokens}`,
      `llamacpp:prompt_tokens_cached_total ${totalCachedTokens}`,
      `llamacpp:tokens_predicted_total ${totalPredictedTokens}`,
      `llamacpp:requests_processing ${activeSlots}`,
      "llamacpp:requests_deferred 0",
    ].join("\n");
    response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    response.end(`${lines}\n`);
    return;
  }

  if (request.method === "GET" && pathname === "/v1/models") {
    sendJson(response, 200, {
      object: "list",
      data: [{ id: MODEL_ALIAS, object: "model", created: Math.floor(Date.now() / 1000), owned_by: "moss ai studio" }],
    });
    return;
  }

  if (request.method === "GET" && pathname === "/health") {
    sendJson(response, 200, { status: "ok", model: MODEL_ALIAS, mock: true });
    return;
  }

  if (request.method === "POST" && pathname === "/v1/chat/completions") {
    void handleChat(request, response);
    return;
  }

  sendJson(response, 404, { error: { message: `No route for ${request.method} ${pathname}` } });
});

server.on("error", (error) => {
  console.error(`[mock-llama] could not listen on ${HOST}:${PORT}: ${error.message}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`[mock-llama] http://${HOST}:${PORT} · ${MODEL_ALIAS} (${N_CTX} ctx)`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 800).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
