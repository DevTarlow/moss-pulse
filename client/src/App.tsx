import { useCallback, useEffect, useRef, useState } from "react";
import type { HealthResponse, LogSource, RunRequest, RunRow, StepMetrics } from "@shared/types";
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
    tpotMs: row.tpotMs ?? null,
    itlP50Ms: row.itlP50Ms ?? null,
    itlP95Ms: row.itlP95Ms ?? null,
    itlP99Ms: row.itlP99Ms ?? null,
    networkOverheadMs: row.networkOverheadMs ?? null,
  };
}

function PulseApp() {
  const toast = useToast();
  const { settings, error: settingsError, save: saveSettings } = useSettings();
  const { suites, warnings } = useSuites();
  const baseUrl = settings?.baseUrl ?? null;
  const { props: modelProps, checking, refresh: refreshModelProps } = useModelProps(baseUrl);
  const history = useHistory();
  const [simulated, setSimulated] = useState(false);

  useEffect(() => {
    let active = true;
    apiGet<HealthResponse>("/api/health")
      .then((health) => {
        if (active) setSimulated(health.simulated);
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
  const [exporting, setExporting] = useState(false);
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

  const summary = run.state.summary;
  const latestRow = history.runs[0] ?? null;
  const hasExportData = Boolean(summary || latestRow);

  const handleExport = useCallback(async (): Promise<void> => {
    if (!summary && !latestRow) {
      toast("Run the bench before exporting a lab card.", "error");
      return;
    }
    setExporting(true);
    try {
      const {
        buildLabCardMarkdown,
        copyText,
        downloadLabCard,
        labCardFromRunRow,
        labCardFromSummary,
      } = await import("./lib/labCard");
      const exportData = summary ? labCardFromSummary(summary) : labCardFromRunRow(latestRow!);
      const markdown = buildLabCardMarkdown(exportData);
      await copyText(markdown);
      const fileName = await downloadLabCard(exportData);
      toast(`Lab card copied to clipboard · ${fileName}`, "success");
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setExporting(false);
    }
  }, [summary, latestRow, toast]);

  const handleCopy = useCallback(
    async (text: string): Promise<void> => {
      if (!text) return;
      try {
        const { copyText } = await import("./lib/labCard");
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
      void run.start(request);
    },
    [run.start],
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

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink lg:h-dvh lg:min-h-0 lg:overflow-hidden">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to main content
      </a>
      <Header
        baseUrl={baseUrl ?? ""}
        modelProps={modelProps}
        checking={checking}
        onSaveBaseUrl={handleSaveBaseUrl}
        onRefresh={refreshModelProps}
      />
      <TopRibbon modelProps={modelProps} />

      <main
        id="main-content"
        tabIndex={-1}
        className="grid min-h-0 flex-1 grid-cols-1 outline-none lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:overflow-hidden"
      >
        <RunnerPane
          suites={suites}
          totalSlots={modelProps?.model?.totalSlots ?? null}
          run={run.state}
          isRunning={isRunning}
          onStart={handleStart}
          onStop={run.stop}
          compareEnabled={compareEnabled}
          baselineExists={Boolean(history.baselineRun)}
          onToggleCompare={handleToggleCompare}
          onExport={() => void handleExport()}
          exportEnabled={hasExportData}
          exporting={exporting}
          onCopy={(text) => void handleCopy(text)}
        />
        <PulsePane
          metrics={displayMetrics}
          stats={isRunning ? null : run.state.summary?.stats ?? history.runs[0]?.statsJson ?? null}
          samples={samples}
          baselineSamples={history.baselineRun?.sparkline ?? []}
          baselineRun={history.baselineRun}
          currentModel={modelProps?.model ?? run.state.model}
          hostLocality={modelProps?.hostLocality}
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
