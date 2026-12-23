import fs from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import type { AppSettings } from "../../shared/types.js";
import type { AppContext } from "../context.js";
import { HttpError } from "../services/httpError.js";
import { parseSettingsPatch } from "../services/validation.js";

async function assertLogFileReadable(filePath: string): Promise<void> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) throw new Error("not a regular file");
    await fs.access(filePath, fs.constants.R_OK);
  } catch (error) {
    throw new HttpError(
      400,
      "log_file_unreadable",
      `Cannot read log file ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function registerSettingsRoute(app: FastifyInstance, context: AppContext): void {
  app.get("/api/settings", async (): Promise<AppSettings> => context.settings.get());

  app.put("/api/settings", async (request): Promise<AppSettings> => {
    const patch = parseSettingsPatch(request.body, context.config.allowRemote);
    const current = await context.settings.get();
    const prospectiveSource = {
      ...current.logSource,
      ...(patch.logSource ?? {}),
    };
    if (prospectiveSource.kind === "file") {
      await assertLogFileReadable(prospectiveSource.filePath);
    }
    const next = await context.settings.update(patch);
    if (patch.logSource) context.logs.setSource(next.logSource);
    if (patch.baseUrl) context.telemetry.setTargetBaseUrl(next.baseUrl);
    if (patch.targetMode) context.telemetry.setTargetMode(next.targetMode ?? "local");
    return next;
  });
}
