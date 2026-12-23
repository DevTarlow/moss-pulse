import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Resolve the repository root from either source (`server/`) or build (`dist/server/`) location. */
export function findProjectRoot(startDir: string = MODULE_DIR): string {
  let dir = startDir;
  for (let depth = 0; depth < 8; depth += 1) {
    try {
      const raw = fs.readFileSync(path.join(dir, "package.json"), "utf8");
      const pkg = JSON.parse(raw) as { name?: unknown };
      if (pkg.name === "moss-pulse") return dir;
    } catch {
      // keep walking
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

export interface AppConfig {
  projectRoot: string;
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  settingsPath: string;
  suitesDir: string;
  clientDir: string;
  version: string;
  defaultBaseUrl: string;
  allowRemote: boolean;
  remoteApiKey: string | null;
  simGpu: boolean;
  simLogs: boolean;
  simulated: boolean;
}

function readBoolean(value: string | undefined, fallback = false): boolean {
  if (value == null) return fallback;
  return value === "1" || value.toLowerCase() === "true";
}

function readPort(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return fallback;
  return parsed;
}

function readVersion(projectRoot: string): string {
  try {
    const raw = fs.readFileSync(path.join(projectRoot, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const projectRoot = findProjectRoot();
  const dataDir = path.resolve(projectRoot, env.MOSS_PULSE_DATA_DIR || "data");
  const dbPath = env.MOSS_PULSE_DB
    ? path.resolve(projectRoot, env.MOSS_PULSE_DB)
    : path.join(dataDir, "moss-pulse.db");
  const defaultBaseUrl = (env.MOSS_PULSE_BASE_URL || "http://127.0.0.1:8080").trim();
  const remoteApiKey = (env.MOSS_PULSE_REMOTE_API_KEY || env.OPENAI_API_KEY || "").trim() || null;
  const simGpu = readBoolean(env.MOSS_PULSE_SIM_GPU);
  const simLogs = readBoolean(env.MOSS_PULSE_SIM_LOGS);

  return {
    projectRoot,
    host: env.MOSS_PULSE_HOST || "127.0.0.1",
    port: readPort(env.MOSS_PULSE_PORT, 4174),
    dataDir,
    dbPath,
    settingsPath: path.join(dataDir, "settings.json"),
    suitesDir: path.join(projectRoot, "suites"),
    clientDir: path.join(projectRoot, "dist", "client"),
    version: readVersion(projectRoot),
    defaultBaseUrl,
    allowRemote: readBoolean(env.MOSS_PULSE_ALLOW_REMOTE),
    remoteApiKey,
    simGpu,
    simLogs,
    simulated: simGpu || simLogs,
  };
}
