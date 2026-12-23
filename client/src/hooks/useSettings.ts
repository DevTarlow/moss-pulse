import { useCallback, useEffect, useState } from "react";
import type { AppSettings, LogSource, TargetMode } from "@shared/types";
import { apiGet, apiSend, errorMessage } from "../lib/api";

export interface SettingsPatchBody {
  baseUrl?: string;
  targetMode?: TargetMode;
  remoteBaseUrl?: string;
  remoteModel?: string;
  logSource?: Partial<LogSource>;
}

export function useSettings() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiGet<AppSettings>("/api/settings")
      .then((value) => {
        if (active) setSettings(value);
      })
      .catch((cause: unknown) => {
        if (active) setError(errorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, []);

  const save = useCallback(async (patch: SettingsPatchBody): Promise<AppSettings> => {
    const next = await apiSend<AppSettings>("/api/settings", "PUT", patch);
    setSettings(next);
    setError(null);
    return next;
  }, []);

  return { settings, error, save };
}
