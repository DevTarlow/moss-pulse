import { useCallback, useReducer, useRef } from "react";
import type {
  DeltaChannel,
  ModelInfo,
  RunEvent,
  RunMode,
  RunRequest,
  RunSummary,
  StepMetrics,
  SuiteStepKind,
} from "@shared/types";
import { errorMessage } from "../lib/api";
import { consumeSseStream } from "../lib/runStream";

export type StreamStatus = "idle" | "starting" | "running" | "completed" | "stopped" | "error";
export type StepStatus = "pending" | "running" | "done" | "error";

export interface RunStepView {
  index: number;
  id: string;
  label: string;
  kind: SuiteStepKind;
  status: StepStatus;
  thinking: string;
  output: string;
  metrics: StepMetrics | null;
  samples: number[];
  rowId: string | null;
  finishReason: string | null;
}

export interface RunStreamState {
  status: StreamStatus;
  runId: string | null;
  mode: RunMode | null;
  suiteName: string | null;
  model: ModelInfo | null;
  steps: RunStepView[];
  currentIndex: number;
  startedAt: string | null;
  summary: RunSummary | null;
  error: { code: string; message: string } | null;
}

const initialState: RunStreamState = {
  status: "idle",
  runId: null,
  mode: null,
  suiteName: null,
  model: null,
  steps: [],
  currentIndex: 0,
  startedAt: null,
  summary: null,
  error: null,
};

const MAX_TEXT = 200_000;
const MAX_SAMPLES = 1200;

type Action =
  | { type: "start" }
  | { type: "event"; event: RunEvent }
  | { type: "deltas"; deltas: Array<{ index: number; channel: DeltaChannel; text: string }> }
  | { type: "localStopped" }
  | { type: "localError"; message: string };

function appendText(current: string, text: string): string {
  const next = current + text;
  return next.length > MAX_TEXT ? next.slice(next.length - MAX_TEXT) : next;
}

function updateStep(
  state: RunStreamState,
  index: number,
  update: (step: RunStepView) => RunStepView,
): RunStreamState {
  if (!state.steps.some((step) => step.index === index)) return state;
  return {
    ...state,
    steps: state.steps.map((step) => (step.index === index ? update(step) : step)),
  };
}

function reducer(state: RunStreamState, action: Action): RunStreamState {
  switch (action.type) {
    case "start":
      return { ...initialState, status: "starting" };
    case "deltas": {
      let next = state;
      for (const delta of action.deltas) {
        next = updateStep(next, delta.index, (step) => ({
          ...step,
          ...(delta.channel === "thinking"
            ? { thinking: appendText(step.thinking, delta.text) }
            : { output: appendText(step.output, delta.text) }),
        }));
      }
      return next;
    }
    case "localStopped":
      return { ...state, status: "stopped" };
    case "localError":
      return { ...state, status: "error", error: { code: "client_error", message: action.message } };
    case "event": {
      const event = action.event;
      switch (event.type) {
        case "run.started":
          return {
            ...state,
            status: "running",
            runId: event.runId,
            mode: event.mode,
            suiteName: event.suiteName,
            model: event.model,
            startedAt: event.startedAt,
            currentIndex: 0,
            summary: null,
            error: null,
            steps: event.steps.map((descriptor) => ({
              index: descriptor.index,
              id: descriptor.id,
              label: descriptor.label,
              kind: descriptor.kind,
              status: "pending",
              thinking: "",
              output: "",
              metrics: null,
              samples: [],
              rowId: null,
              finishReason: null,
            })),
          };
        case "step.started":
          return {
            ...updateStep(state, event.index, (step) => ({ ...step, status: "running" })),
            currentIndex: event.index,
          };
        case "step.progress":
          return updateStep(state, event.index, (step) => ({ ...step, metrics: event.metrics }));
        case "step.sample": {
          return updateStep(state, event.index, (step) => {
            const samples = step.samples.length >= MAX_SAMPLES
              ? [...step.samples.slice(step.samples.length - MAX_SAMPLES + 1), event.tps]
              : [...step.samples, event.tps];
            return { ...step, samples };
          });
        }
        case "step.metrics":
          return updateStep(state, event.index, (step) => ({
            ...step,
            metrics: event.metrics,
            samples: event.sparkline.length > 0 ? event.sparkline : step.samples,
            finishReason: event.finishReason,
          }));
        case "step.saved":
          return updateStep(state, event.index, (step) => ({
            ...step,
            rowId: event.row.id,
            status: "done",
          }));
        case "run.completed":
          return {
            ...state,
            status: "completed",
            summary: event.summary,
            steps: state.steps.map((step) => ({ ...step, status: step.status === "error" ? "error" : "done" })),
          };
        case "run.stopped":
          return {
            ...state,
            status: "stopped",
            steps: state.steps.map((step) =>
              step.status === "running" ? { ...step, status: "pending" } : step,
            ),
          };
        case "run.error":
          return {
            ...updateStep(state, event.index ?? state.currentIndex, (step) => ({ ...step, status: "error" })),
            status: "error",
            error: { code: event.code, message: event.message },
          };
        default:
          return state;
      }
    }
    default:
      return state;
  }
}

export interface UseRunStreamOptions {
  onSaved?: () => void;
  onCompleted?: () => void;
}

export function useRunStream(options: UseRunStreamOptions = {}) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const abortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef<string | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const deltaBuffer = useRef<Array<{ index: number; channel: DeltaChannel; text: string }>>([]);
  const flushTimer = useRef<number | null>(null);

  const flush = useCallback((): void => {
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    const pending = deltaBuffer.current;
    deltaBuffer.current = [];
    if (pending.length > 0) dispatch({ type: "deltas", deltas: pending });
  }, []);

  const queueDelta = useCallback(
    (delta: { index: number; channel: DeltaChannel; text: string }): void => {
      deltaBuffer.current.push(delta);
      if (flushTimer.current === null) {
        flushTimer.current = window.setTimeout(() => {
          flushTimer.current = null;
          const pending = deltaBuffer.current;
          deltaBuffer.current = [];
          if (pending.length > 0) dispatch({ type: "deltas", deltas: pending });
        }, 40);
      }
    },
    [],
  );

  const handleMessage = useCallback(
    (eventName: string, data: string): void => {
      let parsed: RunEvent;
      try {
        parsed = JSON.parse(data) as RunEvent;
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== "object" || !("type" in parsed)) return;
      if ("runId" in parsed && typeof parsed.runId === "string") runIdRef.current = parsed.runId;

      if (parsed.type === "step.delta") {
        queueDelta({ index: parsed.index, channel: parsed.channel, text: parsed.text });
        return;
      }

      flush();
      if (parsed.type === "step.saved") optionsRef.current.onSaved?.();
      if (parsed.type === "run.completed") optionsRef.current.onCompleted?.();
      dispatch({ type: "event", event: parsed });
      void eventName;
    },
    [flush, queueDelta],
  );

  const start = useCallback(
    async (request: RunRequest): Promise<void> => {
      if (abortRef.current) return;
      dispatch({ type: "start" });
      const controller = new AbortController();
      abortRef.current = controller;
      runIdRef.current = null;
      try {
        const response = await fetch("/api/run", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream" },
          body: JSON.stringify(request),
          signal: controller.signal,
        });
        if (!response.ok) {
          let message = `Run failed (HTTP ${response.status}).`;
          try {
            const body = (await response.json()) as { error?: { message?: string } };
            if (body?.error?.message) message = body.error.message;
          } catch {
            // keep default
          }
          dispatch({ type: "localError", message });
          return;
        }
        await consumeSseStream(response, handleMessage);
      } catch (cause) {
        if (controller.signal.aborted) dispatch({ type: "localStopped" });
        else dispatch({ type: "localError", message: errorMessage(cause) });
      } finally {
        flush();
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [flush, handleMessage],
  );

  const stop = useCallback((): void => {
    const controller = abortRef.current;
    const runId = runIdRef.current;
    if (runId) {
      void fetch(`/api/run/${encodeURIComponent(runId)}/stop`, { method: "POST" }).catch(() => undefined);
    }
    controller?.abort();
    dispatch({ type: "localStopped" });
  }, []);

  return {
    state,
    start,
    stop,
    isRunning: state.status === "running" || state.status === "starting",
  };
}
