import { loadConfig } from "./config.js";
import { createContext, disposeContext } from "./context.js";
import { createApp } from "./createApp.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const context = await createContext(config);
  const app = await createApp(context);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[moss-pulse] ${signal} received — shutting down.`);
    try {
      await app.close();
    } catch {
      // ignore
    }
    disposeContext(context);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    console.error(`[moss-pulse] could not listen on ${config.host}:${config.port}`);
    console.error(error instanceof Error ? error.message : error);
    disposeContext(context);
    process.exit(1);
  }

  console.log(`\n  Moss Pulse  ·  http://${config.host}:${config.port}`);
  console.log(`  llama-server  ${config.defaultBaseUrl}`);
  console.log(`  database      ${config.dbPath}`);
  if (config.simulated) console.log("  demo mode     simulated GPU telemetry / logs");
  console.log("");
}

void main();
