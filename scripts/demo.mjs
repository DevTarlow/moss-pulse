#!/usr/bin/env node
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { createSupervisor } from "./supervisor.mjs";

const root = path.resolve(import.meta.dirname, "..");
const bin = (name) => path.join(root, "node_modules", ".bin", name);
const apiPort = String(Number(process.env.MOSS_PULSE_PORT || 4174));
const demoDataDir = path.join(root, "data", "demo");

function isPortFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => probe.close(() => resolve(true)));
    probe.listen(port, "127.0.0.1");
  });
}

async function chooseMockPort() {
  if (process.env.MOCK_LLAMA_PORT) return Number(process.env.MOCK_LLAMA_PORT);
  for (const candidate of [8080, 18080, 18081, 18082, 18083]) {
    if (await isPortFree(candidate)) return candidate;
  }
  throw new Error("No free loopback port for the mock llama-server (tried 8080 and 18080–18083).");
}

const demo = createSupervisor({ name: "demo", cwd: root });

async function waitFor(url, label, timeoutMs = 20_000) {
  const startedAt = Date.now();
  for (;;) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1200) });
      if (response.ok) return;
    } catch {
      // retry
    }
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Timed out waiting for ${label} at ${url}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

try {
  const mockPortNumber = await chooseMockPort();
  const mockPort = String(mockPortNumber);
  fs.mkdirSync(demoDataDir, { recursive: true });
  fs.rmSync(path.join(demoDataDir, "settings.json"), { force: true });

  demo.start("mock-llama", process.execPath, [path.join(root, "scripts", "mock-llama-server.mjs")], {
    MOCK_LLAMA_PORT: mockPort,
  });
  await waitFor(`http://127.0.0.1:${mockPort}/props`, "mock llama-server");

  demo.start("api", bin("tsx"), ["server/index.ts"], {
    MOSS_PULSE_PORT: apiPort,
    MOSS_PULSE_DATA_DIR: "data/demo",
    MOSS_PULSE_BASE_URL: `http://127.0.0.1:${mockPort}`,
    MOSS_PULSE_SIM_GPU: "1",
    MOSS_PULSE_SIM_LOGS: "1",
  });
  await waitFor(`http://127.0.0.1:${apiPort}/api/health`, "Moss Pulse API");

  demo.start("web", bin("vite"), ["--host", "127.0.0.1"], {
    MOSS_PULSE_API_URL: `http://127.0.0.1:${apiPort}`,
  });
  await waitFor("http://127.0.0.1:4173/", "Moss Pulse web UI");

  console.log("");
  console.log("  Moss Pulse demo");
  console.log("  app           http://127.0.0.1:4173");
  console.log(`  llama-server  http://127.0.0.1:${mockPort} (mock, simulated GPU + logs)`);
  console.log("");
} catch (error) {
  console.error(`[demo] ${error instanceof Error ? error.message : String(error)}`);
  demo.shutdown(1);
}
