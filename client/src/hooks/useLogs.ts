import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LogLineEvent, LogSource, LogStatusEvent } from "@shared/types";
import { useEventSource } from "./useEventSource";

const MAX_LINES = 400;

export function useLogs(enabled: boolean, source: LogSource | null | undefined) {
  const [lines, setLines] = useState<LogLineEvent[]>([]);
  const [status, setStatus] = useState<LogStatusEvent | null>(null);
  const sourceKey = source ? `${source.kind}:${source.unit}:${source.filePath}` : "none";
  const lastSourceKeyRef = useRef(sourceKey);
  const pendingResetRef = useRef(false);

  useEffect(() => {
    if (lastSourceKeyRef.current !== sourceKey) {
      lastSourceKeyRef.current = sourceKey;
      setLines([]);
      setStatus(null);
      pendingResetRef.current = false;
    }
  }, [sourceKey]);

  const listeners = useMemo(
    () => ({
      "log.status": (event: MessageEvent<string>) => {
        try {
          setStatus(JSON.parse(event.data) as LogStatusEvent);
        } catch {
          // ignore
        }
      },
      "log.line": (event: MessageEvent<string>) => {
        try {
          const line = JSON.parse(event.data) as LogLineEvent;
          setLines((previous) => {
            const base = pendingResetRef.current ? [] : previous;
            pendingResetRef.current = false;
            const next = base.length >= MAX_LINES ? base.slice(base.length - MAX_LINES + 1) : base.slice();
            next.push(line);
            return next;
          });
        } catch {
          // ignore
        }
      },
    }),
    [],
  );

  const handleOpen = useCallback(() => {
    pendingResetRef.current = true;
  }, []);

  const handleError = useCallback(() => {
    setStatus({
      status: "connecting",
      message: "Log stream interrupted — reconnecting.",
      source: source ?? { kind: "journal", unit: "llama-server", filePath: "" },
    });
  }, [source]);

  useEventSource({
    url: "/api/logs",
    enabled,
    listeners,
    onOpen: handleOpen,
    onError: handleError,
  });

  const clear = useCallback(() => setLines([]), []);

  return { lines, status, clear };
}