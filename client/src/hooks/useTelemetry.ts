import { useMemo, useState } from "react";
import type { TelemetryFrame } from "@shared/types";
import { useEventSource } from "./useEventSource";

export type TelemetryStatus = "connecting" | "live" | "dropped";

export function useTelemetry() {
  const [frame, setFrame] = useState<TelemetryFrame | null>(null);
  const [status, setStatus] = useState<TelemetryStatus>("connecting");

  const listeners = useMemo(
    () => ({
      telemetry: (event: MessageEvent<string>) => {
        try {
          const next = JSON.parse(event.data) as TelemetryFrame;
          setFrame(next);
          setStatus("live");
        } catch {
          // ignore malformed frames
        }
      },
    }),
    [],
  );

  useEventSource({
    url: "/api/telemetry",
    listeners,
    onOpen: () => setStatus("live"),
    onError: () => setStatus("dropped"),
  });

  return { frame, status };
}