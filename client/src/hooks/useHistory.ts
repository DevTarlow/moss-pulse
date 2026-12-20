import { useCallback, useEffect, useState } from "react";
import type {
  BaselineResponse,
  RunHistoryResponse,
  RunHistorySort,
  RunRow,
} from "@shared/types";
import { apiGet, apiSend, errorMessage } from "../lib/api";

export function useHistory() {
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [baselineRunId, setBaselineRunId] = useState<string | null>(null);
  const [baselineRun, setBaselineRun] = useState<RunRow | null>(null);
  const [sort, setSort] = useState<RunHistorySort>("created_at");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const [list, baseline] = await Promise.all([
        apiGet<RunHistoryResponse>(`/api/runs?sort=${sort}&dir=${direction}&limit=50`),
        apiGet<BaselineResponse>("/api/baseline"),
      ]);
      setRuns(list.runs);
      setBaselineRunId(list.baselineRunId);
      setBaselineRun(baseline.run);
      setError(null);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [sort, direction]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const pin = useCallback(async (runId: string): Promise<void> => {
    const response = await apiSend<BaselineResponse>("/api/baseline", "POST", { runId });
    setBaselineRun(response.run);
    setBaselineRunId(response.run?.id ?? null);
  }, []);

  const unpin = useCallback(async (): Promise<void> => {
    await apiSend<BaselineResponse>("/api/baseline", "DELETE");
    setBaselineRun(null);
    setBaselineRunId(null);
  }, []);

  const updateNote = useCallback(async (runId: string, note: string | null): Promise<RunRow> => {
    const response = await apiSend<{ run: RunRow }>(`/api/runs/${encodeURIComponent(runId)}`, "PATCH", { note });
    const updated = response.run;
    setRuns((current) => current.map((row) => (row.id === updated.id ? updated : row)));
    setBaselineRun((current) => (current?.id === updated.id ? updated : current));
    return updated;
  }, []);

  const changeSort = useCallback((next: RunHistorySort): void => {
    setSort((current) => {
      if (current === next) {
        setDirection((dir) => (dir === "desc" ? "asc" : "desc"));
        return current;
      }
      setDirection("desc");
      return next;
    });
  }, []);

  return {
    runs,
    baselineRunId,
    baselineRun,
    sort,
    direction,
    loading,
    error,
    refresh,
    pin,
    unpin,
    updateNote,
    changeSort,
  };
}
