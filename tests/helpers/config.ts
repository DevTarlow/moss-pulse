import path from "node:path";
import type { AppConfig } from "../../server/config.js";

export function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const projectRoot = process.cwd();
  const dataDir = path.join(projectRoot, ".test-tmp-config");
  return {
    projectRoot,
    host: "127.0.0.1",
    port: 0,
    dataDir,
    dbPath: path.join(dataDir, "moss-pulse.db"),
    settingsPath: path.join(dataDir, "settings.json"),
    suitesDir: path.join(projectRoot, "suites"),
    clientDir: path.join(dataDir, "missing-client"),
    version: "test",
    defaultBaseUrl: "http://127.0.0.1:9",
    allowRemote: false,
    remoteApiKey: null,
    simGpu: true,
    simLogs: true,
    simulated: true,
    ...overrides,
  };
}
