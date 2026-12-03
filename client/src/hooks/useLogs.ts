import { useEffect, useState } from "react";
import type { LogLineEvent, LogSource, LogStatusEvent } from "@shared/types";

const MAX_LINES = 400;

export function useLogs(enabled: boolean, source: LogSource | null | undefined) {
  const [lines, setLines] = useState<LogLineEvent[]>([]);
  const [status, setStatus] = useState<LogStatusEvent | null>(null);
  const sourceKey = source ? `${source.kind}:${source.unit}:${source.filePath}` : "none";

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let retry: number | null = null;
    let eventSource: EventSource | null = null;

    const connect = (): void => {
      if (!active) return;
      eventSource = new EventSource("/api/logs");
      eventSource.addEventListener("log.status", (event) => {
        if (!active) return;
        try {
          setStatus(JSON.parse((event as MessageEvent<string>).data) as LogStatusEvent);
        } catch {
          // ignore
        }
      });
      eventSource.addEventListener("log.line", (event) => {
        if (!active) return;
        try {
          const line = JSON.parse((event as MessageEvent<string>).data) as LogLineEvent;
          setLines((previous) => {
            const next = previous.length >= MAX_LINES ? previous.slice(previous.length - MAX_LINES + 1) : previous.slice();
            next.push(line);
            return next;
          });
        } catch {
          // ignore
        }
      });
      eventSource.addEventListener("error", () => {
        if (!active) return;
        setStatus({ status: "connecting", message: "Log stream interrupted — reconnecting.", source: source ?? { kind: "journal", unit: "llama-server", filePath: "" } });
        eventSource?.close();
        retry = window.setTimeout(connect, 1500);
      });
    };

    setLines([]);
    setStatus(null);
    connect();

    return () => {
      active = false;
      eventSource?.close();
      if (retry !== null) window.clearTimeout(retry);
    };
  }, [enabled, sourceKey]);

  return { lines, status, clear: () => setLines([]) };
}
