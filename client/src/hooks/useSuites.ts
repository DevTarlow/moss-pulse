import { useEffect, useState } from "react";
import type { Suite, SuitesResponse } from "@shared/types";
import { apiGet, errorMessage } from "../lib/api";

export function useSuites() {
  const [suites, setSuites] = useState<Suite[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    apiGet<SuitesResponse>("/api/suites")
      .then((response) => {
        if (!active) return;
        setSuites(response.suites);
        setWarnings(response.warnings);
      })
      .catch((cause: unknown) => {
        if (active) setError(errorMessage(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return { suites, warnings, error, loading };
}
