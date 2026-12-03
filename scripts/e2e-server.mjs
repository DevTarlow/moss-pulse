#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
const port = String(Number(process.env.MOSS_PULSE_E2E_PORT || 4175));
const mockPort = String(Number(process.env.MOSS_PULSE_E2E_MOCK_PORT || 18080));
const dataDir = path.join(root, ".e2e-data");

const serverEntry = path.join(root, "dist", "server", "index.js");
if (!fs.existsSync(serverEntry)) {
  console.error("[e2e] dist/server/index.js is missing — run `npm run build` first.");
  process.exit(1);
}

fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });

const children = [];
let shuttingDown = false;

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill("SIGTERM");
  }
  setTimeout(() => process.exit(code), 300).unref();
}

function start(label, args, env = {}) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  child.stdout.on("data", (chunk) => process.stdout.write(`[e2e:${label}] ${chunk}`));
  child.stderr.on("data", (chunk) => process.stderr.write(`[e2e:${label}] ${chunk}`));
  child.on("exit", (code, signal) => {
    if (shuttingDown) return;
    console.error(`[e2e] ${label} exited (${code ?? signal}).`);
    shutdown(code ?? 1);
  });
}

async function waitFor(url, label, timeoutMs = 25_000) {
  const startedAt = Date.now();
  for (;;) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1200) });
      if (response.ok) return;
    } catch {
      // retry
    }
    if (Date.now() - startedAt > timeoutMs) {
      console.error(`[e2e] timed out waiting for ${label} at ${url}`);
      shutdown(1);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

start("mock-llama", [path.join(root, "scripts", "mock-llama-server.mjs")], {
  MOCK_LLAMA_PORT: mockPort,
  MOCK_LLAMA_HOST: "127.0.0.1",
  MOCK_LLAMA_TPS: "120",
});
await waitFor(`http://127.0.0.1:${mockPort}/props`, "mock llama-server");

start("app", [serverEntry], {
  MOSS_PULSE_PORT: port,
  MOSS_PULSE_HOST: "127.0.0.1",
  MOSS_PULSE_DATA_DIR: ".e2e-data",
  MOSS_PULSE_BASE_URL: `http://127.0.0.1:${mockPort}`,
  MOSS_PULSE_SIM_GPU: "1",
  MOSS_PULSE_SIM_LOGS: "1",
});
await waitFor(`http://127.0.0.1:${port}/api/health`, "Moss Pulse app");

console.log(`[e2e] Moss Pulse ready on http://127.0.0.1:${port}`);
