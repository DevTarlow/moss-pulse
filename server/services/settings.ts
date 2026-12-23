import fs from "node:fs/promises";
import path from "node:path";
import type { AppSettings, LogSource, TargetMode } from "../../shared/types.js";
import { assertAllowedBaseUrl, assertAllowedRemoteApiUrl } from "./url.js";

export interface SettingsDefaults {
  baseUrl: string;
  allowRemote: boolean;
}

export interface SettingsUpdate {
  baseUrl?: string;
  targetMode?: TargetMode;
  remoteBaseUrl?: string;
  remoteModel?: string;
  logSource?: Partial<LogSource>;
  baselineRunId?: string | null;
}

const DEFAULT_LOG_SOURCE: LogSource = { kind: "journal", unit: "llama-server", filePath: "" };
const UNIT_PATTERN = /^[A-Za-z0-9_.@:-]{1,120}$/;

function assertLogSource(source: LogSource, allowRemote: boolean): LogSource {
  if (source.kind !== "journal" && source.kind !== "file") {
    throw new Error("The log source must be either journal or file.");
  }
  if (source.kind === "journal") {
    const unit = String(source.unit ?? "").trim();
    if (!UNIT_PATTERN.test(unit)) throw new Error("The systemd unit name is invalid.");
    return { kind: "journal", unit, filePath: "" };
  }
  const filePath = String(source.filePath ?? "").trim();
  if (!filePath) throw new Error("A log file path is required.");
  if (!path.isAbsolute(filePath)) throw new Error("The log file path must be absolute.");
  if (filePath.length > 500) throw new Error("The log file path is too long.");
  return { kind: "file", unit: DEFAULT_LOG_SOURCE.unit, filePath };
}

function sanitize(input: Partial<AppSettings>, defaults: SettingsDefaults): AppSettings {
  const baseUrl = assertAllowedBaseUrl(String(input.baseUrl ?? defaults.baseUrl), defaults.allowRemote);
  const targetMode: TargetMode = input.targetMode === "remote" ? "remote" : "local";
  const rawRemoteBaseUrl = typeof input.remoteBaseUrl === "string" ? input.remoteBaseUrl.trim() : "";
  const remoteBaseUrl = rawRemoteBaseUrl ? assertAllowedRemoteApiUrl(rawRemoteBaseUrl) : "";
  const remoteModel = typeof input.remoteModel === "string" ? input.remoteModel.trim().slice(0, 200) : "";
  const logSource = assertLogSource(
    {
      kind: input.logSource?.kind ?? DEFAULT_LOG_SOURCE.kind,
      unit: input.logSource?.unit ?? DEFAULT_LOG_SOURCE.unit,
      filePath: input.logSource?.filePath ?? DEFAULT_LOG_SOURCE.filePath,
    },
    defaults.allowRemote,
  );
  const baselineRunId =
    typeof input.baselineRunId === "string" && input.baselineRunId.trim()
      ? input.baselineRunId.trim()
      : null;
  return {
    baseUrl,
    ...(targetMode !== "local" ? { targetMode } : {}),
    ...(remoteBaseUrl ? { remoteBaseUrl } : {}),
    ...(remoteModel ? { remoteModel } : {}),
    logSource,
    baselineRunId,
  };
}

export class SettingsService {
  private cache: AppSettings | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly filePath: string,
    private readonly defaults: SettingsDefaults,
  ) {}

  async get(): Promise<AppSettings> {
    if (this.cache) return this.cache;
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      this.cache = sanitize(parsed, this.defaults);
    } catch {
      this.cache = sanitize({}, this.defaults);
    }
    return this.cache;
  }

  update(patch: SettingsUpdate): Promise<AppSettings> {
    return this.enqueue(async () => {
      const current = await this.get();
      const next = sanitize(
        {
          baseUrl: patch.baseUrl ?? current.baseUrl,
          targetMode: patch.targetMode ?? current.targetMode,
          remoteBaseUrl: patch.remoteBaseUrl !== undefined ? patch.remoteBaseUrl : current.remoteBaseUrl,
          remoteModel: patch.remoteModel !== undefined ? patch.remoteModel : current.remoteModel,
          logSource: { ...current.logSource, ...patch.logSource },
          baselineRunId:
            patch.baselineRunId === undefined ? current.baselineRunId : patch.baselineRunId,
        },
        this.defaults,
      );
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tempPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
      await fs.rename(tempPath, this.filePath);
      this.cache = next;
      return next;
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

export { DEFAULT_LOG_SOURCE };
