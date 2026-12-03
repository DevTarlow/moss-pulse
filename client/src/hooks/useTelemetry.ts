import { useEffect, useState } from "react";
import type { TelemetryFrame } from "@shared/types";

export type TelemetryStatus = "connecting" | "live" | "dropped";

export function useTelemetry() {
  const [frame, setFrame] = useState<TelemetryFrame | null>(null);
  const [status, setStatus] = useState<TelemetryStatus>("connecting");

  useEffect(() => {
    let source: EventSource | null = null;
    let retry: number | null = null;
    let active = true;

    const connect = (): void => {
      if (!active) return;
      source = new EventSource("/api/telemetry");
      source.addEventListener("open", () => {
        if (active) setStatus("live");
      });
      source.addEventListener("telemetry", (event) => {
        if (!active) return;
        try {
          const next = JSON.parse((event as MessageEvent<string>).data) as TelemetryFrame;
          setFrame(next);
          setStatus("live");
        } catch {
          // ignore malformed frames
        }
      });
      source.addEventListener("error", () => {
        if (!active) return;
        setStatus("dropped");
        source?.close();
        retry = window.setTimeout(connect, 1500);
      });
    };

    connect();
    return () => {
      active = false;
      source?.close();
      if (retry !== null) window.clearTimeout(retry);
    };
  }, []);

  return { frame, status };
}
