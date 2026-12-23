import { useEffect, useId, useState } from "react";
import type { ModelProps, TargetMode, TelemetryFrame } from "@shared/types";
import { useTelemetry, type TelemetryStatus } from "../hooks/useTelemetry";
import { formatNumber, percent } from "../lib/format";
import { RefreshIcon, SprigMark } from "./Icons";
import { Button, IconButton, Meter, StatusDot } from "./ui";

interface HeaderProps {
  targetMode: TargetMode;
  onChangeTargetMode: (mode: TargetMode) => Promise<void>;
  baseUrl: string;
  modelProps: ModelProps | null;
  checking: boolean;
  onSaveBaseUrl: (url: string) => Promise<boolean>;
  onRefresh: () => void;
  remoteBaseUrl: string;
  onChangeRemoteBaseUrl: (url: string) => void;
  onSaveRemoteBaseUrl: (url: string) => Promise<boolean>;
  remoteModel: string;
  onChangeRemoteModel: (model: string) => void;
  onSaveRemoteModel: (model: string) => Promise<boolean>;
  remoteApiKey: string;
  onChangeRemoteApiKey: (key: string) => void;
  hasRemoteApiKeyEnv: boolean;
  remoteModels: string[];
  fetchingRemoteModels: boolean;
  onFetchRemoteModels: (baseUrl: string) => Promise<void>;
}

function ConnectionPill({
  status,
  checking,
}: {
  status: ModelProps["status"] | "unknown";
  checking: boolean;
}) {
  const resolved = checking && status === "unknown" ? "checking" : status;
  const config = {
    online: { label: "Online", className: "border-moss/35 bg-moss-soft text-moss", dot: "moss" as const, pulse: false },
    degraded: { label: "Partial", className: "border-ember/30 bg-ember-soft text-ember", dot: "ember" as const, pulse: false },
    offline: { label: "Offline", className: "border-ember/30 bg-ember-soft text-ember", dot: "ember" as const, pulse: false },
    checking: { label: "Checking", className: "border-line bg-surface text-ink-muted", dot: "muted" as const, pulse: true },
    unknown: { label: "Waiting", className: "border-line bg-surface text-ink-muted", dot: "line" as const, pulse: true },
  }[resolved];

  return (
    <span
      className={`inline-flex min-h-8 items-center gap-2 rounded-[7px] border px-2.5 font-sans text-[0.8125rem] font-medium ${config.className}`}
      aria-live="polite"
    >
      <StatusDot tone={config.dot} pulse={config.pulse} />
      {config.label}
    </span>
  );
}

export function Header({
  targetMode,
  onChangeTargetMode,
  baseUrl,
  modelProps,
  checking,
  onSaveBaseUrl,
  onRefresh,
  remoteBaseUrl,
  onChangeRemoteBaseUrl,
  onSaveRemoteBaseUrl,
  remoteModel,
  onChangeRemoteModel,
  onSaveRemoteModel,
  remoteApiKey,
  onChangeRemoteApiKey,
  hasRemoteApiKeyEnv,
  remoteModels,
  fetchingRemoteModels,
  onFetchRemoteModels,
}: HeaderProps) {
  const [draft, setDraft] = useState(baseUrl);
  const [remoteUrlDraft, setRemoteUrlDraft] = useState(remoteBaseUrl);
  const [remoteModelDraft, setRemoteModelDraft] = useState(remoteModel);
  const [saving, setSaving] = useState(false);
  const urlInputId = useId();
  const remoteUrlInputId = useId();
  const remoteKeyInputId = useId();
  const remoteModelInputId = useId();
  const remoteModelsListId = useId();

  useEffect(() => {
    setDraft(baseUrl);
  }, [baseUrl]);

  useEffect(() => {
    setRemoteUrlDraft(remoteBaseUrl);
  }, [remoteBaseUrl]);

  useEffect(() => {
    setRemoteModelDraft(remoteModel);
  }, [remoteModel]);

  const commit = async (): Promise<void> => {
    const next = draft.trim();
    if (!next || next === baseUrl) {
      setDraft(baseUrl);
      return;
    }
    setSaving(true);
    try {
      const saved = await onSaveBaseUrl(next);
      if (!saved) setDraft(baseUrl);
    } finally {
      setSaving(false);
    }
  };

  const commitRemoteUrl = async (): Promise<void> => {
    const next = remoteUrlDraft.trim();
    setSaving(true);
    try {
      const saved = await onSaveRemoteBaseUrl(next);
      if (!saved) setRemoteUrlDraft(remoteBaseUrl);
    } finally {
      setSaving(false);
    }
  };

  const commitRemoteModel = async (): Promise<void> => {
    const next = remoteModelDraft.trim();
    setSaving(true);
    try {
      const saved = await onSaveRemoteModel(next);
      if (!saved) setRemoteModelDraft(remoteModel);
    } finally {
      setSaving(false);
    }
  };

  const isRemote = targetMode === "remote";

  return (
    <header className="flex flex-col gap-2.5 border-b border-line px-5 py-3 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2.5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-moss">
            <SprigMark className="h-[21px] w-[21px]" />
          </span>
          <h1 className="truncate font-display text-[1.625rem] leading-none tracking-[-0.02em] text-ink">Moss Pulse</h1>
        </div>

        <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 md:w-auto md:justify-end">
          <div
            role="group"
            aria-label="Target mode"
            className="inline-flex shrink-0 items-center rounded-[8px] border border-line bg-surface p-0.5"
          >
            {(
              [
                { value: "local", label: "Local" },
                { value: "remote", label: "Remote API" },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => void onChangeTargetMode(option.value)}
                aria-pressed={targetMode === option.value}
                className={`min-h-7 rounded-[6px] px-2.5 py-1 text-[0.75rem] font-medium transition-colors ${
                  targetMode === option.value ? "bg-moss text-[#fdfbf7]" : "text-ink-muted hover:text-ink"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>

          {!isRemote ? (
            <>
              <div className="flex min-w-0 flex-1 items-center gap-2 md:flex-none">
                <label htmlFor={urlInputId} className="eyebrow whitespace-nowrap">
                  llama-server<span className="visually-hidden"> URL</span>
                </label>
                <input
                  id={urlInputId}
                  type="url"
                  spellCheck={false}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onBlur={() => void commit()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      event.preventDefault();
                      void commit();
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      setDraft(baseUrl);
                      event.currentTarget.blur();
                    }
                  }}
                  className="min-h-8 w-full min-w-0 flex-1 rounded-[7px] border border-border-control bg-surface px-2.5 font-mono text-[0.8125rem] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-moss md:w-[230px] md:flex-none"
                  placeholder="http://127.0.0.1:8080"
                />
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <ConnectionPill status={modelProps?.status ?? "unknown"} checking={checking || saving} />
                <IconButton label="Re-check llama-server" onClick={onRefresh} disabled={checking} className="min-h-8 min-w-8">
                  <RefreshIcon className={checking ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
                </IconButton>
              </div>
            </>
          ) : (
            <span className="inline-flex min-h-8 items-center gap-2 rounded-[7px] border border-moss/35 bg-moss-soft px-2.5 font-sans text-[0.8125rem] font-medium text-moss">
              <StatusDot tone="moss" />
              Remote API
            </span>
          )}
        </div>
      </div>

      {isRemote ? (
        <div className="grid grid-cols-1 gap-2 border-t border-line-soft pt-2.5 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)]">
          <div className="flex min-w-0 items-center gap-2">
            <label htmlFor={remoteUrlInputId} className="eyebrow shrink-0 whitespace-nowrap">
              Base URL
            </label>
            <input
              id={remoteUrlInputId}
              type="url"
              spellCheck={false}
              value={remoteUrlDraft}
              onChange={(event) => {
                setRemoteUrlDraft(event.target.value);
                onChangeRemoteBaseUrl(event.target.value);
              }}
              onBlur={() => void commitRemoteUrl()}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  event.preventDefault();
                  void commitRemoteUrl();
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setRemoteUrlDraft(remoteBaseUrl);
                  event.currentTarget.blur();
                }
              }}
              className="min-h-8 w-full min-w-0 flex-1 rounded-[7px] border border-border-control bg-surface px-2.5 font-mono text-[0.8125rem] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-moss"
              placeholder="https://.../v1"
            />
          </div>

          <div className="flex min-w-0 items-center gap-2">
            <label htmlFor={remoteKeyInputId} className="eyebrow shrink-0 whitespace-nowrap">
              API key
            </label>
            <input
              id={remoteKeyInputId}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={remoteApiKey}
              onChange={(event) => onChangeRemoteApiKey(event.target.value)}
              className="min-h-8 w-full min-w-0 flex-1 rounded-[7px] border border-border-control bg-surface px-2.5 font-mono text-[0.8125rem] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-moss"
              placeholder={hasRemoteApiKeyEnv ? "Using env key" : "sk-... (in memory only)"}
            />
          </div>

          <div className="flex min-w-0 items-center gap-2">
            <label htmlFor={remoteModelInputId} className="eyebrow shrink-0 whitespace-nowrap">
              Model
            </label>
            <input
              id={remoteModelInputId}
              type="text"
              list={remoteModels.length > 0 ? remoteModelsListId : undefined}
              spellCheck={false}
              value={remoteModelDraft}
              onChange={(event) => {
                setRemoteModelDraft(event.target.value);
                onChangeRemoteModel(event.target.value);
              }}
              onBlur={() => void commitRemoteModel()}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  event.preventDefault();
                  void commitRemoteModel();
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setRemoteModelDraft(remoteModel);
                  event.currentTarget.blur();
                }
              }}
              className="min-h-8 w-full min-w-0 flex-1 rounded-[7px] border border-border-control bg-surface px-2.5 font-mono text-[0.8125rem] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-moss"
              placeholder="qwen-plus"
            />
            {remoteModels.length > 0 ? (
              <datalist id={remoteModelsListId}>
                {remoteModels.map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
            ) : null}
            <Button
              size="sm"
              onClick={() => void onFetchRemoteModels(remoteUrlDraft.trim())}
              disabled={fetchingRemoteModels || !remoteUrlDraft.trim()}
              title="Optionally fetch model IDs from /models"
            >
              {fetchingRemoteModels ? "Fetching…" : "Fetch"}
            </Button>
          </div>
        </div>
      ) : null}
    </header>
  );
}

function ModelZone({
  modelProps,
  targetMode,
  remoteBaseUrl,
  remoteModel,
}: {
  modelProps: ModelProps | null;
  targetMode: TargetMode;
  remoteBaseUrl: string;
  remoteModel: string;
}) {
  if (targetMode === "remote") {
    let hostLabel = remoteBaseUrl.trim();
    try {
      if (hostLabel) hostLabel = new URL(hostLabel).host;
    } catch {
      // keep raw string
    }
    return (
      <div className="flex min-w-0 flex-col justify-center gap-1.5 px-5 py-3.5 sm:px-6">
        <div className="flex items-center gap-2">
          <h2 className="eyebrow">Model</h2>
          <span className="chip border-moss/30 text-moss" title={remoteBaseUrl || "Remote OpenAI-compatible API"}>
            remote api
          </span>
        </div>
        <div className="truncate font-mono text-[0.875rem] font-medium text-ink" title={remoteModel || undefined}>
          {remoteModel.trim() || "Enter a model name"}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[0.8125rem] text-ink-muted">
          <span className="truncate" title={remoteBaseUrl || undefined}>
            {hostLabel || "Set Base URL above"}
          </span>
          <span aria-hidden="true" className="text-line-strong">·</span>
          <span>OpenAI-compatible</span>
        </div>
      </div>
    );
  }

  const model = modelProps?.model ?? null;
  const isRemote = modelProps?.hostLocality === "remote";
  return (
    <div className="flex min-w-0 flex-col justify-center gap-1.5 px-5 py-3.5 sm:px-6">
      <div className="flex items-center gap-2">
        <h2 className="eyebrow">Model</h2>
        {isRemote ? (
          <span className="chip border-border-control text-ink-muted" title={`Remote server: ${modelProps?.baseUrl ?? ""}`}>
            remote
          </span>
        ) : null}
        {modelProps?.status === "degraded" ? (
          <span className="chip border-ember/30 text-ember">partial props</span>
        ) : null}
      </div>
      {model ? (
        <>
          <div className="truncate font-mono text-[0.875rem] font-medium text-ink" title={model.path ?? model.name}>
            {model.name}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[0.8125rem] text-ink-muted">
            <span title="Quantization detected from the model filename">{model.quant ?? "quant ?"}</span>
            <span aria-hidden="true" className="text-line-strong">·</span>
            <span>{model.nCtx ? `ctx ${model.nCtx.toLocaleString("en-US")}` : "ctx ?"}</span>
            <span aria-hidden="true" className="text-line-strong">·</span>
            <span>{model.chatTemplate.present ? model.chatTemplate.family ?? "template" : "no template"}</span>
            {model.totalSlots ? (
              <>
                <span aria-hidden="true" className="text-line-strong">·</span>
                <span>{model.totalSlots === 1 ? "1 slot" : `${model.totalSlots} slots`}</span>
              </>
            ) : null}
            {model.chatTemplate.supportsTools ? (
              <>
                <span aria-hidden="true" className="text-line-strong">·</span>
                <span className="font-medium text-moss">tools</span>
              </>
            ) : null}
          </div>
        </>
      ) : (
        <div className="flex min-w-0 items-center gap-2">
          <StatusDot tone={modelProps?.status === "offline" ? "ember" : "line"} pulse={!modelProps} />
          <span className="truncate text-[0.8125rem] text-ink-muted">
            {modelProps
              ? modelProps.status === "offline"
                ? "No model reported by llama-server"
                : "Waiting for model metadata"
              : "Scanning llama-server…"}
          </span>
        </div>
      )}
      {modelProps?.error ? (
        <span className="truncate font-mono text-[0.8125rem] text-ink-faint" title={modelProps.error}>
          {modelProps.error}
        </span>
      ) : null}
    </div>
  );
}

function GpuZone({
  frame,
  status,
  targetMode,
}: {
  frame: TelemetryFrame | null;
  status: TelemetryStatus;
  targetMode: TargetMode;
}) {
  if (targetMode === "remote") {
    return (
      <div className="flex min-w-0 flex-col justify-center gap-2 px-5 py-3.5 sm:px-6">
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2 className="eyebrow">GPU</h2>
            <span className="chip border-border-control text-ink-faint">remote api</span>
          </div>
          <span className="truncate font-mono text-[0.8125rem] text-ink-faint">N/A (remote)</span>
        </div>
        <div className="grid grid-cols-2 gap-x-5 gap-y-2.5 sm:grid-cols-4">
          <Meter label="Utilization" value="N/A (remote)" percent={null} />
          <Meter label="VRAM" value="N/A (remote)" percent={null} />
          <Meter label="Power" value="N/A (remote)" percent={null} />
          <Meter label="Temp" value="N/A (remote)" percent={null} />
        </div>
      </div>
    );
  }

  const gpu = frame?.gpu ?? null;
  const vramRatio =
    gpu?.vramUsedMb !== null && gpu?.vramUsedMb !== undefined && gpu.vramTotalMb
      ? gpu.vramUsedMb / gpu.vramTotalMb
      : null;

  return (
    <div className="flex min-w-0 flex-col justify-center gap-2 px-5 py-3.5 sm:px-6">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="eyebrow">GPU</h2>
          {frame?.simulated ? <span className="chip border-ember/30 text-ember">demo</span> : null}
          {!frame?.simulated && frame?.hostLocality === "remote" ? (
            <span
              className="chip border-border-control text-ink-faint"
              title="Local dashboard machine GPU — remote server GPU metrics are not exposed by llama-server"
            >
              local host
            </span>
          ) : null}
        </div>
        <span className="truncate font-mono text-[0.8125rem] text-ink-faint" title={gpu?.name ?? ""}>
          {status === "dropped"
            ? "telemetry stream offline"
            : !gpu
              ? "waiting for telemetry"
              : gpu.available
                ? gpu.name ?? "gpu"
                : "nvidia-smi unavailable"}
        </span>
      </div>

      {!gpu || !gpu.available ? (
        <div className="flex min-h-[46px] items-center gap-2.5">
          <StatusDot tone="ember" />
          <div className="min-w-0">
            <div className="truncate text-[0.8125rem] text-ink-muted">GPU telemetry unavailable · CPU-only mode</div>
            {gpu?.reason ? (
              <div className="truncate font-mono text-[0.8125rem] text-ink-faint" title={gpu.reason}>
                {gpu.reason}
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-x-5 gap-y-2.5 sm:grid-cols-4">
          <Meter
            label="Utilization"
            value={gpu.utilizationPct === null ? "—" : `${Math.round(gpu.utilizationPct)}%`}
            percent={gpu.utilizationPct}
          />
          <Meter
            label="VRAM"
            value={`${formatNumber(gpu.vramUsedMb)} / ${formatNumber(gpu.vramTotalMb)} MB`}
            percent={percent(gpu.vramUsedMb, gpu.vramTotalMb)}
            warning={vramRatio !== null && vramRatio > 0.95}
          />
          <Meter
            label="Power"
            value={
              gpu.powerW === null
                ? "—"
                : gpu.powerLimitW
                  ? `${formatNumber(gpu.powerW)} / ${formatNumber(gpu.powerLimitW)} W`
                  : `${formatNumber(gpu.powerW)} W`
            }
            percent={percent(gpu.powerW, gpu.powerLimitW)}
          />
          <Meter
            label="Temp"
            value={gpu.tempC === null ? "—" : `${formatNumber(gpu.tempC)} °C`}
            percent={percent(gpu.tempC, 100)}
            warning={(gpu.tempC ?? 0) > 80}
          />
        </div>
      )}
    </div>
  );
}

function SystemZone({ frame }: { frame: TelemetryFrame | null }) {
  const system = frame?.system ?? null;
  return (
    <div className="flex min-w-0 flex-col justify-center gap-2 px-5 py-3.5 sm:px-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="eyebrow">System</h2>
          {!frame?.simulated && frame?.hostLocality === "remote" ? (
            <span
              className="chip border-border-control text-ink-faint"
              title="Local dashboard machine CPU/RAM — not the remote llama-server"
            >
              local host
            </span>
          ) : null}
        </div>
        <span className="font-mono text-[0.8125rem] text-ink-faint">
          {system ? `${system.cpuCount} threads` : "waiting"}
        </span>
      </div>
      {system ? (
        <div className="grid grid-cols-3 gap-x-5">
          <Meter label="CPU" value={`${Math.round(system.cpuPct)}%`} percent={system.cpuPct} />
          <Meter
            label="RAM"
            value={`${system.ramUsedGb.toFixed(1)} / ${system.ramTotalGb.toFixed(1)} GB`}
            percent={percent(system.ramUsedGb, system.ramTotalGb)}
          />
          <Meter
            label="Swap"
            value={`${system.swapUsedGb.toFixed(1)} / ${system.swapTotalGb.toFixed(1)} GB`}
            percent={percent(system.swapUsedGb, system.swapTotalGb)}
          />
        </div>
      ) : (
        <div className="flex min-h-[46px] items-center gap-2">
          <StatusDot tone="line" pulse />
          <span className="text-[0.8125rem] text-ink-muted">Sampling /proc…</span>
        </div>
      )}
    </div>
  );
}

export function TopRibbon({
  modelProps,
  targetMode = "local",
  remoteBaseUrl = "",
  remoteModel = "",
}: {
  modelProps: ModelProps | null;
  targetMode?: TargetMode;
  remoteBaseUrl?: string;
  remoteModel?: string;
}) {
  const { frame: telemetry, status: telemetryStatus } = useTelemetry();
  return (
    <section aria-label="Hardware and model status" className="grid border-b border-line bg-canvas/80 lg:grid-cols-[1.05fr_1.6fr_1fr]">
      <div className="min-w-0 lg:border-r lg:border-line">
        <ModelZone
          modelProps={modelProps}
          targetMode={targetMode}
          remoteBaseUrl={remoteBaseUrl}
          remoteModel={remoteModel}
        />
      </div>
      <div className="min-w-0 border-t border-line lg:border-t-0 lg:border-r">
        <GpuZone frame={telemetry} status={telemetryStatus} targetMode={targetMode} />
      </div>
      <div className="min-w-0 border-t border-line lg:border-t-0">
        <SystemZone frame={telemetry} />
      </div>
    </section>
  );
}
