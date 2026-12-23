import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import readline from "node:readline";
import type { EngineTelemetry, GpuTelemetry, HostLocality, SystemTelemetry, TargetMode, TelemetryFrame } from "../../shared/types.js";
import { fetchEngineTelemetry } from "./llamaMetrics.js";
import { isLoopbackUrl } from "./url.js";

const ONE_GB_IN_KB = 1024 * 1024;
const SAMPLE_MS = 500;
const IDLE_STOP_MS = 15_000;

const NVIDIA_ARGS = [
  "--query-gpu=name,utilization.gpu,memory.used,memory.total,power.draw,power.limit,temperature.gpu",
  "--format=csv,noheader,nounits",
  "-lms",
  "500",
];

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: { stdio: ["ignore", "pipe", "pipe"] },
) => ChildProcess;

export type ReadFileLike = (filePath: string) => Promise<string>;

export function unavailableGpu(reason: string): GpuTelemetry {
  return {
    available: false,
    reason,
    name: null,
    utilizationPct: null,
    vramUsedMb: null,
    vramTotalMb: null,
    powerW: null,
    powerLimitW: null,
    tempC: null,
  };
}

function parseNullableNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\[?(n\/a|not supported|unknown|none)\]?$/i.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function clamp(value: number | null, min: number, max: number): number | null {
  if (value === null) return null;
  return Math.min(max, Math.max(min, value));
}

export function friendlyNvidiaError(raw: string, code: number | null): string {
  const text = raw.trim();
  const lower = text.toLowerCase();
  if (lower.includes("couldn't communicate with the nvidia driver") || lower.includes("nvidia-smi has failed")) {
    return "NVIDIA driver is not available (nvidia-smi failed)";
  }
  if (lower.includes("not found") || lower.includes("no such file")) return "nvidia-smi is not installed";
  if (text) return text.replace(/\s+/g, " ");
  if (code === 127) return "nvidia-smi is not installed";
  if (code === 9) return "nvidia-smi exited with code 9";
  return `nvidia-smi exited with code ${code ?? "unknown"}`;
}

export function parseNvidiaCsvLine(line: string): GpuTelemetry | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(",").map((part) => part.trim());
  if (parts.length < 7) return null;
  const [name, utilization, used, total, power, limit, temp] = parts;
  return {
    available: true,
    reason: null,
    name: name || null,
    utilizationPct: clamp(parseNullableNumber(utilization ?? ""), 0, 100),
    vramUsedMb: parseNullableNumber(used ?? ""),
    vramTotalMb: parseNullableNumber(total ?? ""),
    powerW: parseNullableNumber(power ?? ""),
    powerLimitW: parseNullableNumber(limit ?? ""),
    tempC: parseNullableNumber(temp ?? ""),
  };
}

export interface CpuTimes {
  idle: number;
  total: number;
}

export function parseProcStat(text: string): CpuTimes {
  const lines = text.split("\n");
  const line = lines.find((entry) => entry.startsWith("cpu ")) ?? lines[0] ?? "";
  const fields = line
    .trim()
    .split(/\s+/)
    .slice(1)
    .map((value) => Number(value))
    .map((value) => (Number.isFinite(value) ? value : 0));
  const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = fields;
  return {
    idle: idle + iowait,
    total: user + nice + system + idle + iowait + irq + softirq + steal,
  };
}

export function cpuPercent(previous: CpuTimes | null, next: CpuTimes): number {
  if (!previous) {
    if (next.total <= 0) return 0;
    return round1(Math.min(100, Math.max(0, (1 - next.idle / next.total) * 100)));
  }
  const idleDelta = next.idle - previous.idle;
  const totalDelta = next.total - previous.total;
  if (totalDelta <= 0) return 0;
  return round1(Math.min(100, Math.max(0, (1 - idleDelta / totalDelta) * 100)));
}

export interface MemInfo {
  memTotalKb: number;
  memAvailableKb: number;
  swapTotalKb: number;
  swapFreeKb: number;
}

export function parseMeminfo(text: string): MemInfo {
  const values = new Map<string, number>();
  for (const line of text.split("\n")) {
    const match = /^([A-Za-z_()0-9]+):\s+(\d+)/.exec(line);
    if (match?.[1] && match[2]) values.set(match[1], Number(match[2]));
  }
  return {
    memTotalKb: values.get("MemTotal") ?? 0,
    memAvailableKb: values.get("MemAvailable") ?? values.get("MemFree") ?? 0,
    swapTotalKb: values.get("SwapTotal") ?? 0,
    swapFreeKb: values.get("SwapFree") ?? 0,
  };
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface TelemetryServiceOptions {
  simulated: boolean;
  targetBaseUrl?: string;
  targetMode?: TargetMode;
  sampleMs?: number;
  idleStopMs?: number;
  spawnFn?: SpawnLike;
  readFileFn?: ReadFileLike;
  fetchEngineFn?: (baseUrl: string) => Promise<EngineTelemetry>;
  now?: () => number;
  restartOnExit?: boolean;
}

export class TelemetryService {
  private readonly subscribers = new Set<(frame: TelemetryFrame) => void>();
  private readonly sampleMs: number;
  private readonly idleStopMs: number;
  private readonly spawnFn: SpawnLike;
  private readonly readFileFn: ReadFileLike;
  private readonly fetchEngineFn: (baseUrl: string) => Promise<EngineTelemetry>;
  private readonly now: () => number;
  private readonly restartOnExit: boolean;
  private readonly simulated: boolean;
  private targetBaseUrl: string;
  private targetMode: TargetMode;
  private lastEngine: EngineTelemetry | null = null;
  private lastEngineAt = 0;
  private enginePolling = false;
  private timer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private child: ChildProcess | null = null;
  private gpu: GpuTelemetry = unavailableGpu("nvidia-smi has not been started");
  private lastCpu: CpuTimes | null = null;
  private lastFrame: TelemetryFrame | null = null;
  private busy = false;
  private simulatedTick = 0;
  private restartDelay = 2000;
  private disposed = false;
  private ticking = false;

  constructor(options: TelemetryServiceOptions) {
    this.sampleMs = options.sampleMs ?? SAMPLE_MS;
    this.idleStopMs = options.idleStopMs ?? IDLE_STOP_MS;
    this.spawnFn = options.spawnFn ?? (spawn as SpawnLike);
    this.readFileFn = options.readFileFn ?? ((filePath: string) => fs.readFile(filePath, "utf8"));
    this.fetchEngineFn = options.fetchEngineFn ?? ((url: string) => fetchEngineTelemetry(url));
    this.now = options.now ?? (() => Date.now());
    this.restartOnExit = options.restartOnExit ?? true;
    this.simulated = options.simulated;
    this.targetBaseUrl = options.targetBaseUrl ?? "";
    this.targetMode = options.targetMode ?? "local";
  }

  setTargetMode(mode: TargetMode): void {
    if (mode === this.targetMode) return;
    this.targetMode = mode;
    if (mode === "remote") {
      this.lastEngine = null;
      this.lastEngineAt = 0;
      if (this.restartTimer) {
        clearTimeout(this.restartTimer);
        this.restartTimer = null;
      }
      if (this.child) {
        const child = this.child;
        this.child = null;
        child.kill("SIGTERM");
      }
    } else if (!this.simulated && this.subscribers.size > 0 && !this.child && !this.restartTimer) {
      this.spawnNvidia();
    }
    if (this.subscribers.size > 0) void this.tick();
  }

  setTargetBaseUrl(baseUrl: string): void {
    const trimmed = baseUrl.trim();
    if (trimmed === this.targetBaseUrl) return;
    this.targetBaseUrl = trimmed;
    this.lastEngine = null;
    this.lastEngineAt = 0;
  }

  getHostLocality(): HostLocality {
    if (!this.targetBaseUrl) return "local";
    return isLoopbackUrl(this.targetBaseUrl) ? "local" : "remote";
  }

  getSnapshot(): TelemetryFrame | null {
    return this.lastFrame;
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
  }

  subscribe(listener: (frame: TelemetryFrame) => void): () => void {
    this.subscribers.add(listener);
    if (this.lastFrame) listener(this.lastFrame);
    this.start();
    return () => {
      this.subscribers.delete(listener);
      if (this.subscribers.size === 0) this.scheduleIdleStop();
    };
  }

  private start(): void {
    if (this.disposed) return;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), this.sampleMs);
      this.timer.unref?.();
      void this.tick();
    }
    if (!this.simulated && this.targetMode !== "remote" && !this.child && !this.restartTimer) this.spawnNvidia();
  }

  private scheduleIdleStop(): void {
    if (this.idleTimer) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.subscribers.size > 0) return;
      this.stop();
    }, this.idleStopMs);
    this.idleTimer.unref?.();
  }

  private stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.child) {
      const child = this.child;
      this.child = null;
      child.kill("SIGTERM");
    }
  }

  dispose(): void {
    this.disposed = true;
    this.subscribers.clear();
    this.stop();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private spawnNvidia(): void {
    let child: ChildProcess;
    try {
      child = this.spawnFn("nvidia-smi", NVIDIA_ARGS, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      this.gpu = unavailableGpu(`nvidia-smi could not start: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.child = child;
    let stderrText = "";
    const diagnostics: string[] = [];
    let sawLine = false;

    if (child.stdout) {
      const lines = readline.createInterface({ input: child.stdout });
      lines.on("line", (line) => {
        const parsed = this.ingestGpuLine(line);
        if (parsed) {
          sawLine = true;
          this.restartDelay = 2000;
        } else if (line.trim() && diagnostics.length < 4) {
          diagnostics.push(line.trim());
        }
      });
    }
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrText = `${stderrText}${chunk.toString("utf8")}`.slice(-2000);
    });
    child.on("error", (error) => {
      if (this.child === child) this.child = null;
      this.gpu = unavailableGpu(`nvidia-smi error: ${error.message}`);
    });
    child.on("close", (code) => {
      if (this.child !== child) return;
      this.child = null;
      const diagnostic = `${stderrText.trim()} ${diagnostics.join(" ")}`.trim().replace(/\s+/g, " ");
      const message = friendlyNvidiaError(diagnostic, code);
      this.gpu = unavailableGpu(message);
      if (sawLine) this.restartDelay = 2000;
      if (this.restartOnExit && this.subscribers.size > 0 && !this.disposed) {
        const delay = this.restartDelay;
        this.restartDelay = Math.min(this.restartDelay * 2, 30_000);
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          if (this.subscribers.size > 0 && !this.disposed) this.spawnNvidia();
        }, delay);
        this.restartTimer.unref?.();
      }
    });
  }

  /** Feed one nvidia-smi CSV row (public for deterministic tests). */
  ingestGpuLine(line: string): GpuTelemetry | null {
    const parsed = parseNvidiaCsvLine(line);
    if (parsed) this.gpu = parsed;
    return parsed;
  }

  private refreshEngineAsync(): void {
    if (this.targetMode === "remote" || !this.targetBaseUrl || this.enginePolling) return;
    const now = this.now();
    if (now - this.lastEngineAt < 900) return;
    const url = this.targetBaseUrl;
    this.enginePolling = true;
    void this.fetchEngineFn(url)
      .then((engine) => {
        if (this.targetBaseUrl === url) {
          this.lastEngine = engine;
          this.lastEngineAt = this.now();
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.enginePolling = false;
      });
  }

  private async tick(): Promise<void> {
    if (this.disposed || this.ticking) return;
    this.ticking = true;
    try {
      const isRemoteApi = this.targetMode === "remote";
      if (!isRemoteApi) this.refreshEngineAsync();
      const system = await this.readSystem();
      const gpu = isRemoteApi
        ? unavailableGpu("N/A (remote)")
        : this.simulated
          ? this.simulatedGpu()
          : this.gpu;
      const frame: TelemetryFrame = {
        at: this.now(),
        simulated: isRemoteApi ? false : this.simulated,
        targetMode: this.targetMode,
        hostLocality: isRemoteApi ? "remote" : this.getHostLocality(),
        ...(this.targetBaseUrl ? { baseUrl: this.targetBaseUrl } : {}),
        gpu,
        system,
        ...(!isRemoteApi && this.lastEngine ? { engine: this.lastEngine } : {}),
      };
      this.lastFrame = frame;
      for (const listener of [...this.subscribers]) {
        try {
          listener(frame);
        } catch {
          // A dead subscriber must not break sampling for everyone else.
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  private async readSystem(): Promise<SystemTelemetry> {
    const cpuCount = os.cpus().length;
    try {
      const [statText, memText] = await Promise.all([
        this.readFileFn("/proc/stat"),
        this.readFileFn("/proc/meminfo"),
      ]);
      const cpuTimes = parseProcStat(statText);
      const cpuPct = cpuPercent(this.lastCpu, cpuTimes);
      this.lastCpu = cpuTimes;
      const mem = parseMeminfo(memText);
      return {
        cpuPct,
        cpuCount,
        ramUsedGb: round1(Math.max(0, mem.memTotalKb - mem.memAvailableKb) / ONE_GB_IN_KB),
        ramTotalGb: round1(mem.memTotalKb / ONE_GB_IN_KB),
        swapUsedGb: round1(Math.max(0, mem.swapTotalKb - mem.swapFreeKb) / ONE_GB_IN_KB),
        swapTotalGb: round1(mem.swapTotalKb / ONE_GB_IN_KB),
      };
    } catch {
      return {
        cpuPct: 0,
        cpuCount,
        ramUsedGb: 0,
        ramTotalGb: 0,
        swapUsedGb: 0,
        swapTotalGb: 0,
      };
    }
  }

  private simulatedGpu(): GpuTelemetry {
    this.simulatedTick += 1;
    const tick = this.simulatedTick;
    const noise = Math.sin(tick * 12.9898) * 43758.5453;
    const jitter = noise - Math.floor(noise);
    const busyBoost = this.busy ? 1 : 0;
    const utilization = clamp(
      32 + Math.sin(tick / 9) * 8 + Math.sin(tick / 3.3) * 4 + jitter * 6 + busyBoost * 34,
      2,
      99,
    );
    const vramUsed = Math.round((9.2 + Math.sin(tick / 11) * 1.1 + busyBoost * 1.6) * 1024);
    const temp = Math.round(51 + Math.sin(tick / 13) * 3 + busyBoost * 11);
    const power = Math.round(152 + Math.sin(tick / 7) * 16 + busyBoost * 108);
    return {
      available: true,
      reason: null,
      name: "NVIDIA GeForce RTX 4090 (simulated)",
      utilizationPct: utilization === null ? null : Math.round(utilization),
      vramUsedMb: vramUsed,
      vramTotalMb: 24564,
      powerW: power,
      powerLimitW: 450,
      tempC: temp,
    };
  }
}
