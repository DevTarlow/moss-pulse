import { spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";
import type { LogEvent, LogLineEvent, LogSource, LogStatus } from "../../shared/types.js";

const ANSI_PATTERN = /\x1b\[[0-9;]*[A-Za-z]/g;
const MAX_LINE = 8192;

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: { stdio: ["ignore", "pipe", "pipe"] },
) => ChildProcess;

export interface LogServiceOptions {
  source: LogSource;
  simulated?: boolean;
  spawnFn?: SpawnLike;
  backlogLimit?: number;
  idleStopMs?: number;
  now?: () => number;
}

export function sanitizeLogLine(raw: string): string {
  return raw.replace(ANSI_PATTERN, "").replace(/\r/g, "").slice(0, MAX_LINE);
}

const SIMULATED_LINES = [
  "srv  log_server_r: request: POST /v1/chat/completions 127.0.0.1",
  "slot launch_slot_with_data: slot 0 prompt 0",
  "slot process_token: n_past = 128, n_prompt = 1",
  "srv  update_slots: all slots are idle",
  "llama_perf_slot_context_print: prompt eval time =  412.35 ms /  512 tokens (  0.81 ms per token, 1242.10 tokens per second)",
  "llama_perf_slot_context_print:        eval time = 11382.91 ms /  480 runs   ( 23.71 ms per token,  42.17 tokens per second)",
  "llama_perf_slot_context_print:       total time = 11795.26 ms /  992 tokens",
  "slot      release: id  0 | task 0 | stop processing: n_past = 991, truncated = 0",
  "srv  update_slots: all slots are idle",
];

export class LogService {
  private source: LogSource;
  private readonly subscribers = new Set<(event: LogEvent) => void>();
  private readonly spawnFn: SpawnLike;
  private readonly backlogLimit: number;
  private readonly idleStopMs: number;
  private readonly now: () => number;
  private readonly simulated: boolean;
  private child: ChildProcess | null = null;
  private stdoutReader: readline.Interface | null = null;
  private simTimer: NodeJS.Timeout | null = null;
  private simIndex = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  private backlog: LogLineEvent[] = [];
  private status: LogStatus = "off";
  private statusMessage: string | null = null;
  private disposed = false;

  constructor(options: LogServiceOptions) {
    this.source = options.source;
    this.simulated = options.simulated ?? false;
    this.spawnFn = options.spawnFn ?? (spawn as SpawnLike);
    this.backlogLimit = options.backlogLimit ?? 300;
    this.idleStopMs = options.idleStopMs ?? 15_000;
    this.now = options.now ?? (() => Date.now());
  }

  getSource(): LogSource {
    return this.source;
  }

  getStatus(): { status: LogStatus; message: string | null } {
    return { status: this.status, message: this.statusMessage };
  }

  subscribe(listener: (event: LogEvent) => void): () => void {
    this.subscribers.add(listener);
    listener({ type: "status", status: this.status, message: this.statusMessage, source: this.source });
    for (const line of this.backlog) listener({ type: "line", ...line });
    if (this.subscribers.size === 1) {
      this.clearIdleTimer();
      this.start();
    }
    return () => {
      this.subscribers.delete(listener);
      if (this.subscribers.size === 0) this.scheduleIdleStop();
    };
  }

  setSource(source: LogSource): void {
    if (this.source.kind === source.kind && this.source.unit === source.unit && this.source.filePath === source.filePath) {
      return;
    }
    this.source = source;
    this.backlog = [];
    this.stop();
    if (this.subscribers.size > 0) this.start();
  }

  retry(): void {
    this.stop();
    if (this.subscribers.size > 0) this.start();
  }

  dispose(): void {
    this.disposed = true;
    this.subscribers.clear();
    this.stop();
    this.clearIdleTimer();
  }

  private start(): void {
    if (this.disposed) return;
    if (this.simulated) {
      if (!this.simTimer) this.startSimulated();
      return;
    }
    if (this.child) return;
    this.emitStatus("connecting", null);

    const journal = this.source.kind === "journal";
    const command = journal ? "journalctl" : "tail";
    const args = journal
      ? ["-u", this.source.unit, "-f", "-n", "40", "--output=cat"]
      : ["-F", "-n", "40", "--", this.source.filePath];

    let child: ChildProcess;
    try {
      child = this.spawnFn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      this.emitStatus("error", error instanceof Error ? error.message : String(error));
      return;
    }
    this.child = child;
    let stderrText = "";
    let streaming = false;

    if (child.stdout) {
      this.stdoutReader = readline.createInterface({ input: child.stdout });
      this.stdoutReader.on("line", (line) => {
        if (!streaming) {
          streaming = true;
          this.emitStatus("streaming", null);
        }
        this.pushLine(line);
      });
    }
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrText = `${stderrText}${chunk.toString("utf8")}`.slice(-2000);
    });
    child.on("error", (error) => {
      if (this.child === child) this.child = null;
      this.emitStatus("unavailable", `Could not start ${command}: ${error.message}`);
    });
    child.on("close", (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.stdoutReader?.close();
      this.stdoutReader = null;
      const message = stderrText.trim() || `${command} exited with code ${code ?? "unknown"}`;
      this.emitStatus("unavailable", message);
    });
  }

  private startSimulated(): void {
    this.emitStatus("streaming", null);
    const schedule = (): void => {
      this.simTimer = setTimeout(() => {
        if (this.disposed) return;
        const line = SIMULATED_LINES[this.simIndex % SIMULATED_LINES.length] ?? "";
        this.simIndex += 1;
        this.pushLine(line);
        schedule();
      }, 520 + Math.random() * 900);
      this.simTimer.unref?.();
    };
    schedule();
  }

  private stop(): void {
    if (this.simTimer) {
      clearTimeout(this.simTimer);
      this.simTimer = null;
    }
    this.stdoutReader?.close();
    this.stdoutReader = null;
    if (this.child) {
      const child = this.child;
      this.child = null;
      child.kill("SIGTERM");
    }
    this.status = "off";
    this.statusMessage = null;
  }

  private pushLine(raw: string): void {
    const line = sanitizeLogLine(raw);
    if (!line.trim()) return;
    const event: LogLineEvent = { ts: this.now(), line };
    this.backlog.push(event);
    if (this.backlog.length > this.backlogLimit) this.backlog.shift();
    for (const subscriber of [...this.subscribers]) {
      try {
        subscriber({ type: "line", ...event });
      } catch {
        // ignore broken subscribers
      }
    }
  }

  private emitStatus(status: LogStatus, message: string | null): void {
    this.status = status;
    this.statusMessage = message;
    for (const subscriber of [...this.subscribers]) {
      try {
        subscriber({ type: "status", status, message, source: this.source });
      } catch {
        // ignore
      }
    }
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

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
}
