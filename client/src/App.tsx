import { useCallback, useEffect, useRef, useState } from "react";
import type {
  HealthResponse,
  LogSource,
  RemoteModelsResponse,
  RunRequest,
  RunRow,
  StepMetrics,
  TargetMode,
} from "@shared/types";
import { BottomDrawer } from "./components/BottomDrawer";
import { PulsePane } from "./components/PulsePane";
import { RunnerPane } from "./components/RunnerPane";
import { TopRibbon, Header } from "./components/TopRibbon";
import { ToastProvider, useToast } from "./components/Toast";
import { useHistory } from "./hooks/useHistory";
import { useLogs } from "./hooks/useLogs";
import { useModelProps } from "./hooks/useModelProps";
import { useRunStream } from "./hooks/useRunStream";
import { useSettings } from "./hooks/useSettings";
import { useSuites } from "./hooks/useSuites";
import { apiGet, apiSend, errorMessage } from "./lib/api";
import { copyText } from "./lib/clipboard";

type DrawerTab = "logs" | "history";

function metricsFromRow(row: RunRow): StepMetrics {
  return {
    ttftMs: row.ttftMs,
    promptTps: row.promptTps,
    decodeTps: row.decodeTps,
    promptMs: null,
    predictedMs: null,
    promptTokens: row.promptTokens ?? null,
    cachedPromptTokens: row.cachedTokens ?? null,
    thinkingTokens: row.thinkingTokens ?? 0,
    outputTokens: row.outputTokens ?? 0,
    totalTokens: (row.thinkingTokens ?? 0) + (row.outputTokens ?? 0),
    elapsedMs: 0,
  };
}

function PulseApp() {
  const toast = useToast();
  const { settings, error: settingsError, save: saveSettings } = useSettings();
  const { suites, warnings } = useSuites();
  const targetMode: TargetMode = settings?.targetMode ?? "local";
  const baseUrl = settings?.baseUrl ?? null;
  const [remoteBaseUrl, setRemoteBaseUrl] = useState("");
  const [remoteModel, setRemoteModel] = useState("");
  const { props: modelProps, checking, refresh: refreshModelProps } = useModelProps(
    baseUrl,
    targetMode === "local",
  );
  const history = useHistory();
  const [simulated, setSimulated] = useState(false);
  const [hasRemoteApiKeyEnv, setHasRemoteApiKeyEnv] = useState(false);
  const [remoteApiKey, setRemoteApiKey] = useState("");
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [fetchingRemoteModels, setFetchingRemoteModels] = useState(false);

  useEffect(() => {
    if (settings?.remoteBaseUrl !== undefined) setRemoteBaseUrl(settings.remoteBaseUrl);
    if (settings?.remoteModel !== undefined) setRemoteModel(settings.remoteModel);
  }, [settings?.remoteBaseUrl, settings?.remoteModel]);

  useEffect(() => {
    let active = true;
    apiGet<HealthResponse>("/api/health")
      .then((health) => {
        if (active) {
          setSimulated(health.simulated);
          setHasRemoteApiKeyEnv(Boolean(health.hasRemoteApiKeyEnv));
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const notifyHistory = useCallback((): void => {
    void history.refresh();
  }, [history.refresh]);

  const run = useRunStream({ onSaved: notifyHistory, onCompleted: notifyHistory });
  const [compareEnabled, setCompareEnabled] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("history");
  const warnedRef = useRef(false);

  const logs = useLogs(drawerOpen && drawerTab === "logs", settings?.logSource);

  useEffect(() => {
    if (warnedRef.current) return;
    const message = settingsError ?? warnings[0] ?? null;
    if (message) {
      warnedRef.current = true;
      toast(message, "error");
    }
  }, [settingsError, warnings, toast]);

  const handleSaveBaseUrl = useCallback(
    async (url: string): Promise<boolean> => {
      try {
        await saveSettings({ baseUrl: url });
        toast("llama-server URL saved.", "success");
        return true;
      } catch (error) {
        toast(errorMessage(error), "error");
        return false;
      }
    },
    [saveSettings, toast],
  );

  const handleChangeTargetMode = useCallback(
    async (mode: TargetMode): Promise<void> => {
      try {
        await saveSettings({ targetMode: mode });
      } catch (error) {
        toast(errorMessage(error), "error");
      }
    },
    [saveSettings, toast],
  );

  const handleSaveRemoteBaseUrl = useCallback(
    async (url: string): Promise<boolean> => {
      if (url === (settings?.remoteBaseUrl ?? "")) return true;
      try {
        await saveSettings({ remoteBaseUrl: url });
        return true;
      } catch (error) {
        toast(errorMessage(error), "error");
        return false;
      }
    },
    [saveSettings, settings?.remoteBaseUrl, toast],
  );

  const handleSaveRemoteModel = useCallback(
    async (model: string): Promise<boolean> => {
      if (model === (settings?.remoteModel ?? "")) return true;
      try {
        await saveSettings({ remoteModel: model });
        return true;
      } catch (error) {
        toast(errorMessage(error), "error");
        return false;
      }
    },
    [saveSettings, settings?.remoteModel, toast],
  );

  const handleFetchRemoteModels = useCallback(
    async (url: string): Promise<void> => {
      if (!url) return;
      setFetchingRemoteModels(true);
      try {
        const res = await apiSend<RemoteModelsResponse>("/api/remote-models", "POST", {
          baseUrl: url,
          ...(remoteApiKey.trim() ? { apiKey: remoteApiKey.trim() } : {}),
        });
        setRemoteModels(res.models);
        if (res.error) {
          toast(res.error, "error");
        } else {
          toast(`Loaded ${res.models.length} model${res.models.length === 1 ? "" : "s"}.`, "success");
          if (!remoteModel.trim() && res.models[0]) {
            await saveSettings({ remoteModel: res.models[0] });
          }
        }
      } catch (error) {
        toast(errorMessage(error), "error");
      } finally {
        setFetchingRemoteModels(false);
      }
    },
    [remoteApiKey, remoteModel, saveSettings, toast],
  );

  const handleApplyLogSource = useCallback(
    async (source: LogSource): Promise<void> => {
      try {
        await saveSettings({ logSource: source });
        toast("Log source updated.", "success");
      } catch (error) {
        toast(errorMessage(error), "error");
      }
    },
    [saveSettings, toast],
  );

  const handleRetryLogs = useCallback((): void => {
    void apiSend<{ ok: boolean }>("/api/logs/retry", "POST").catch((error: unknown) => {
      toast(errorMessage(error), "error");
    });
  }, [toast]);

  const handlePin = useCallback(
    async (runId: string): Promise<void> => {
      try {
        await history.pin(runId);
        setCompareEnabled(true);
        toast("Baseline pinned.", "success");
      } catch (error) {
        toast(errorMessage(error), "error");
      }
    },
    [history.pin, toast],
  );

  const handleUnpin = useCallback(async (): Promise<void> => {
    try {
      await history.unpin();
      toast("Baseline cleared.");
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  }, [history.unpin, toast]);

  const handleToggleCompare = useCallback((): void => {
    if (!history.baselineRun) {
      setDrawerOpen(true);
      setDrawerTab("history");
      toast("Pin a past run in history to use it as the comparison baseline.");
      return;
    }
    setCompareEnabled((value) => !value);
  }, [history.baselineRun, toast]);

  const handleUpdateNote = useCallback(
    async (runId: string, note: string | null): Promise<boolean> => {
      try {
        await history.updateNote(runId, note);
        return true;
      } catch (error) {
        toast(errorMessage(error), "error");
        return false;
      }
    },
    [history.updateNote, toast],
  );

  const handleCopy = useCallback(
    async (text: string): Promise<void> => {
      if (!text) return;
      try {
        await copyText(text);
        toast("Output copied.", "success");
      } catch (error) {
        toast(errorMessage(error), "error");
      }
    },
    [toast],
  );

  const handleStart = useCallback(
    (request: RunRequest): void => {
      if (targetMode === "remote") {
        void run.start({
          ...request,
          targetMode: "remote",
          baseUrl: remoteBaseUrl.trim(),
          model: remoteModel.trim(),
          ...(remoteApiKey.trim() ? { apiKey: remoteApiKey.trim() } : {}),
        });
        return;
      }
      void run.start(request);
    },
    [remoteApiKey, remoteBaseUrl, remoteModel, run.start, targetMode],
  );

  const isRunning = run.isRunning;
  const activeStep =
    run.state.steps[run.state.currentIndex] ?? run.state.steps[run.state.steps.length - 1] ?? null;
  const displayMetrics: StepMetrics | null = isRunning
    ? activeStep?.metrics ?? null
    : run.state.summary?.metrics ?? (history.runs[0] ? metricsFromRow(history.runs[0]) : null);
  const liveSamples = run.state.steps.flatMap((step) => step.samples);
  const summarySamples = run.state.summary?.steps.flatMap((step) => step.sparkline) ?? [];
  const samples = isRunning
    ? liveSamples
    : summarySamples.length > 0
      ? summarySamples
      : history.runs[0]?.sparkline ?? [];
  const peaks = run.state.summary?.peaks ?? (history.runs[0]
    ? {
        vramMb: history.runs[0].peakVramMb,
        powerW: history.runs[0].peakPowerW,
        tempC: history.runs[0].peakTempC,
      }
    : null);
  const stepLabel = isRunning
    ? run.state.steps.length > 1
      ? `${activeStep?.label ?? "step"} · ${run.state.currentIndex + 1}/${run.state.steps.length}`
      : activeStep?.label ?? "single prompt"
    : run.state.summary
      ? `last run · ${run.state.summary.suiteName}`
      : history.runs[0]
        ? `last saved · ${history.runs[0].promptLabel}`
        : null;

  const effectiveTargetMode: TargetMode = isRunning
    ? run.state.targetMode ?? targetMode
    : run.state.summary?.targetMode ??
      (targetMode === "remote" ? "remote" : history.runs[0]?.targetMode ?? "local");

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink lg:h-dvh lg:min-h-0 lg:overflow-hidden">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to main content
      </a>
      <Header
        targetMode={targetMode}
        onChangeTargetMode={handleChangeTargetMode}
        baseUrl={baseUrl ?? ""}
        modelProps={modelProps}
        checking={checking}
        onSaveBaseUrl={handleSaveBaseUrl}
        onRefresh={refreshModelProps}
        remoteBaseUrl={remoteBaseUrl}
        onChangeRemoteBaseUrl={setRemoteBaseUrl}
        onSaveRemoteBaseUrl={handleSaveRemoteBaseUrl}
        remoteModel={remoteModel}
        onChangeRemoteModel={setRemoteModel}
        onSaveRemoteModel={handleSaveRemoteModel}
        remoteApiKey={remoteApiKey}
        onChangeRemoteApiKey={setRemoteApiKey}
        hasRemoteApiKeyEnv={hasRemoteApiKeyEnv}
        remoteModels={remoteModels}
        fetchingRemoteModels={fetchingRemoteModels}
        onFetchRemoteModels={handleFetchRemoteModels}
      />
      <TopRibbon
        modelProps={modelProps}
        targetMode={targetMode}
        remoteBaseUrl={remoteBaseUrl}
        remoteModel={remoteModel}
      />

      <main
        id="main-content"
        tabIndex={-1}
        className="grid min-h-0 flex-1 grid-cols-1 outline-none lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:overflow-hidden"
      >
        <RunnerPane
          suites={suites}
          run={run.state}
          isRunning={isRunning}
          targetMode={targetMode}
          remoteReady={Boolean(remoteBaseUrl.trim() && remoteModel.trim())}
          onStart={handleStart}
          onStop={run.stop}
          compareEnabled={compareEnabled}
          baselineExists={Boolean(history.baselineRun)}
          onToggleCompare={handleToggleCompare}
          onCopy={(text) => void handleCopy(text)}
        />
        <PulsePane
          metrics={displayMetrics}
          samples={samples}
          baselineSamples={history.baselineRun?.sparkline ?? []}
          baselineRun={history.baselineRun}
          currentModel={
            targetMode === "remote"
              ? remoteModel.trim()
                ? {
                    id: remoteModel.trim(),
                    name: remoteModel.trim(),
                    path: null,
                    quant: null,
                    nCtx: null,
                    chatTemplate: { present: true, family: "openai", supportsTools: true },
                  }
                : null
              : modelProps?.model ?? run.state.model
          }
          targetMode={effectiveTargetMode}
          hostLocality={targetMode === "remote" ? "remote" : modelProps?.hostLocality}
          peaks={peaks}
          compareEnabled={compareEnabled}
          running={isRunning}
          stepLabel={stepLabel}
          onUnpinBaseline={() => void handleUnpin()}
        />
      </main>

      <BottomDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        tab={drawerTab}
        onTabChange={setDrawerTab}
        logs={logs}
        logSource={settings?.logSource ?? null}
        onApplyLogSource={handleApplyLogSource}
        onRetryLogs={handleRetryLogs}
        history={history}
        onPin={(runId) => void handlePin(runId)}
        onUnpin={() => void handleUnpin()}
        onUpdateNote={handleUpdateNote}
        simulated={simulated}
      />
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <PulseApp />
    </ToastProvider>
  );
}
