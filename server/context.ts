import type { AppConfig } from "./config.js";
import { RunsDatabase } from "./services/db.js";
import { LogService } from "./services/logStream.js";
import { ModelPropsService } from "./services/modelProps.js";
import { RunManager } from "./services/runner.js";
import { SettingsService } from "./services/settings.js";
import { loadSuites, type SuiteCatalog } from "./services/suites.js";
import { TelemetryService } from "./services/telemetry.js";

export interface AppContext {
  config: AppConfig;
  db: RunsDatabase;
  settings: SettingsService;
  modelProps: ModelPropsService;
  telemetry: TelemetryService;
  logs: LogService;
  runner: RunManager;
  suites: SuiteCatalog;
  startedAt: number;
}

export async function createContext(config: AppConfig): Promise<AppContext> {
  const db = new RunsDatabase(config.dbPath);
  const settings = new SettingsService(config.settingsPath, {
    baseUrl: config.defaultBaseUrl,
    allowRemote: config.allowRemote,
  });
  const currentSettings = await settings.get();
  const suites = loadSuites(config.suitesDir);
  const modelProps = new ModelPropsService({ allowRemote: config.allowRemote });
  const telemetry = new TelemetryService({
    simulated: config.simGpu,
    targetBaseUrl: currentSettings.baseUrl,
    targetMode: currentSettings.targetMode ?? "local",
  });
  const logs = new LogService({ source: currentSettings.logSource, simulated: config.simLogs });
  const runner = new RunManager({
    config,
    settings,
    modelProps,
    db,
    telemetry,
    suites: suites.suites,
  });

  return {
    config,
    db,
    settings,
    modelProps,
    telemetry,
    logs,
    runner,
    suites,
    startedAt: Date.now(),
  };
}

export function disposeContext(context: AppContext): void {
  context.telemetry.dispose();
  context.logs.dispose();
  context.db.close();
}
