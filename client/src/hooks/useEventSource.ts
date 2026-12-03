import { useEffect, useRef } from "react";

export interface UseEventSourceOptions {
  url: string;
  enabled?: boolean;
  retryMs?: number;
  listeners: Record<string, (event: MessageEvent<string>) => void>;
  onOpen?: () => void;
  onError?: () => void;
}

/**
 * Subscribe to a Server-Sent Events endpoint with automatic reconnect on error.
 */
export function useEventSource({
  url,
  enabled = true,
  retryMs = 1500,
  listeners,
  onOpen,
  onError,
}: UseEventSourceOptions): void {
  const handlersRef = useRef({ listeners, onOpen, onError });
  useEffect(() => {
    handlersRef.current = { listeners, onOpen, onError };
  }, [listeners, onOpen, onError]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let source: EventSource | null = null;
    let retryTimer: number | null = null;

    const connect = (): void => {
      if (!active) return;
      const es = new EventSource(url);
      source = es;

      es.addEventListener("open", () => {
        if (active) handlersRef.current.onOpen?.();
      });

      for (const eventName of Object.keys(handlersRef.current.listeners)) {
        es.addEventListener(eventName, (event) => {
          if (!active) return;
          handlersRef.current.listeners[eventName]?.(event as MessageEvent<string>);
        });
      }

      es.addEventListener("error", () => {
        if (!active) return;
        handlersRef.current.onError?.();
        es.close();
        retryTimer = window.setTimeout(connect, retryMs);
      });
    };

    connect();

    return () => {
      active = false;
      source?.close();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [url, enabled, retryMs]);
}