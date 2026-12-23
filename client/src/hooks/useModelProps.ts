import { useCallback, useEffect, useRef, useState } from "react";
import type { ModelProps } from "@shared/types";
import { apiGet, errorMessage } from "../lib/api";

export function useModelProps(baseUrl: string | null, enabled = true) {
  const [props, setProps] = useState<ModelProps | null>(null);
  const [checking, setChecking] = useState(false);
  const statusRef = useRef<ModelProps["status"] | null>(null);
  const cancelledRef = useRef(false);

  const check = useCallback(async (url: string): Promise<void> => {
    setChecking(true);
    try {
      const result = await apiGet<ModelProps>(`/api/model-props?baseUrl=${encodeURIComponent(url)}`);
      if (cancelledRef.current) return;
      setProps(result);
      statusRef.current = result.status;
    } catch (cause) {
      if (cancelledRef.current) return;
      setProps({
        baseUrl: url,
        status: "offline",
        latencyMs: 0,
        checkedAt: new Date().toISOString(),
        model: null,
        error: errorMessage(cause),
        warnings: [],
      });
      statusRef.current = "offline";
    } finally {
      if (!cancelledRef.current) setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled || !baseUrl) return;
    cancelledRef.current = false;
    let timer: number | null = null;

    const poll = async (): Promise<void> => {
      await check(baseUrl);
      if (cancelledRef.current) return;
      const delay = statusRef.current === "online" ? 30_000 : 5_000;
      timer = window.setTimeout(() => {
        void poll();
      }, delay);
    };
    void poll();

    return () => {
      cancelledRef.current = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [baseUrl, check, enabled]);

  const refresh = useCallback((): void => {
    if (enabled && baseUrl) void check(baseUrl);
  }, [baseUrl, check, enabled]);

  return { props, checking, refresh };
}
