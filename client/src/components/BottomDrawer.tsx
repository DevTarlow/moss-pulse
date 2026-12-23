import { useEffect, useId, useRef, useState } from "react";
import type { LogSource, RunHistorySort, RunRow } from "@shared/types";
import type { useHistory } from "../hooks/useHistory";
import type { useLogs } from "../hooks/useLogs";
import { formatDateTime, formatTps, formatTtft } from "../lib/format";
import { ArrowDownIcon, ArrowUpIcon, ChevronIcon, PinIcon, RefreshIcon } from "./Icons";
import { Button, IconButton, StatusDot } from "./ui";

type DrawerTab = "logs" | "history";
type History = ReturnType<typeof useHistory>;
type Logs = ReturnType<typeof useLogs>;

const STATUS_LABEL: Record<string, string> = {
  off: "idle",
  connecting: "connecting",
  streaming: "streaming",
  error: "error",
  unavailable: "unavailable",
};

function LogsTab({
  logs,
  logSource,
  onApplySource,
  onRetry,
  simulated,
}: {
  logs: Logs;
  logSource: LogSource | null;
  onApplySource: (source: LogSource) => Promise<void>;
  onRetry: () => void;
  simulated: boolean;
}) {
  const [kind, setKind] = useState<LogSource["kind"]>(logSource?.kind ?? "journal");
  const [unit, setUnit] = useState(logSource?.unit ?? "llama-server");
  const [filePath, setFilePath] = useState(logSource?.filePath ?? "");
  const [follow, setFollow] = useState(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const kindId = useId();
  const unitId = useId();
  const filePathId = useId();

  useEffect(() => {
    setKind(logSource?.kind ?? "journal");
    setUnit(logSource?.unit ?? "llama-server");
    setFilePath(logSource?.filePath ?? "");
  }, [logSource?.kind, logSource?.unit, logSource?.filePath]);

  useEffect(() => {
    if (!follow) return;
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [logs.lines, follow]);

  const status = logs.status?.status ?? "off";
  const tone = status === "streaming" ? "moss" : status === "error" || status === "unavailable" ? "ember" : "muted";
  const failing = status === "error" || status === "unavailable";

  return (
    <div className="flex h-full flex-col">
      <h2 className="visually-hidden">Server logs</h2>
      <div className="flex flex-wrap items-center gap-2 border-b border-line-soft px-4 py-1.5">
        <div className="flex items-center gap-2">
          <StatusDot tone={tone} pulse={status === "connecting"} />
          <span className="font-mono text-[0.8125rem] text-ink-muted">
            {STATUS_LABEL[status] ?? status}
          </span>
          {simulated ? <span className="chip border-ember/30 text-ember">demo</span> : null}
        </div>
        {logs.status?.message ? (
          <span className="max-w-[420px] truncate font-mono text-[0.8125rem] text-ink-faint" title={logs.status.message}>
            {logs.status.message}
          </span>
        ) : null}

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <label htmlFor={kindId} className="visually-hidden">
            Log source kind
          </label>
          <select
            id={kindId}
            value={kind}
            onChange={(event) => setKind(event.target.value as LogSource["kind"])}
            className="min-h-7 rounded-[5px] border border-border-control bg-surface px-1.5 font-mono text-[0.8125rem] text-ink outline-none focus:border-moss"
          >
            <option value="journal">journal</option>
            <option value="file">file</option>
          </select>
          {kind === "journal" ? (
            <>
              <label htmlFor={unitId} className="visually-hidden">
                systemd unit
              </label>
              <input
                id={unitId}
                value={unit}
                onChange={(event) => setUnit(event.target.value)}
                spellCheck={false}
                className="min-h-7 w-[150px] rounded-[5px] border border-border-control bg-surface px-2 font-mono text-[0.8125rem] text-ink outline-none focus:border-moss"
                placeholder="llama-server"
              />
            </>
          ) : (
            <>
              <label htmlFor={filePathId} className="visually-hidden">
                log file path
              </label>
              <input
                id={filePathId}
                value={filePath}
                onChange={(event) => setFilePath(event.target.value)}
                spellCheck={false}
                className="min-h-7 w-[230px] rounded-[5px] border border-border-control bg-surface px-2 font-mono text-[0.8125rem] text-ink outline-none focus:border-moss"
                placeholder="/var/log/llama-server.log"
              />
            </>
          )}
          <Button
            size="sm"
            onClick={() => void onApplySource({ kind, unit, filePath })}
            disabled={kind === "file" && !filePath.trim()}
          >
            Apply
          </Button>
          {failing ? (
            <Button size="sm" variant="ghost" onClick={onRetry}>
              Retry
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => setFollow((value) => !value)}>
            {follow ? "Following" : "Paused"}
          </Button>
          <Button size="sm" variant="ghost" onClick={logs.clear}>
            Clear
          </Button>
        </div>
      </div>

      <div
        ref={scrollRef}
        onScroll={() => {
          const element = scrollRef.current;
          if (!element) return;
          const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
          if (!atBottom) setFollow(false);
        }}
        className="min-h-0 flex-1 overflow-auto bg-surface-2 px-4 py-2 font-mono text-[0.8125rem] leading-[1.7] text-ink-muted"
      >
        {logs.lines.length === 0 ? (
          <div className="flex h-full items-center justify-center font-mono text-[0.8125rem] text-ink-faint">
            {status === "streaming" ? "Waiting for llama-server output…" : "No log lines yet — check the source above."}
          </div>
        ) : (
          logs.lines.map((line, index) => (
            <div key={`${line.ts}-${index}`} className="deferred-log-line whitespace-pre-wrap break-words">
              {line.line}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

const SORT_LABELS: Record<RunHistorySort, string> = {
  created_at: "time",
  decode_tps: "TG tok/s",
  prompt_tps: "PP tok/s",
  ttft_ms: "TTFT",
  peak_vram_mb: "VRAM",
};

function SortHeader({
  label,
  sortKey,
  activeSort,
  direction,
  onSort,
  align = "left",
}: {
  label: string;
  sortKey: RunHistorySort;
  activeSort: RunHistorySort;
  direction: "asc" | "desc";
  onSort: (key: RunHistorySort) => void;
  align?: "left" | "right";
}) {
  const active = sortKey === activeSort;
  return (
    <th
      className={`px-2 py-0 ${align === "right" ? "text-right" : "text-left"}`}
      scope="col"
      aria-sort={active ? (direction === "desc" ? "descending" : "ascending") : "none"}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex min-h-7 items-center gap-1 px-1 py-1 font-sans text-[0.8125rem] font-medium transition-colors hover:text-ink ${
          active ? "text-ink" : "text-ink-faint"
        }`}
      >
        {label}
        {active ? (
          direction === "desc" ? (
            <ArrowDownIcon className="h-3 w-3" />
          ) : (
            <ArrowUpIcon className="h-3 w-3" />
          )
        ) : null}
      </button>
    </th>
  );
}

function NoteCell({
  run,
  onUpdateNote,
}: {
  run: RunRow;
  onUpdateNote: (runId: string, note: string | null) => Promise<boolean>;
}) {
  const saved = run.note ?? "";
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const inputId = useId();

  useEffect(() => {
    setDraft(saved);
  }, [saved]);

  const commit = async (): Promise<void> => {
    const normalized = draft.replace(/\s+/g, " ").trim();
    if (normalized === saved) {
      setDraft(saved);
      return;
    }
    setSaving(true);
    try {
      const ok = await onUpdateNote(run.id, normalized.length > 0 ? normalized : null);
      if (!ok) setDraft(saved);
    } finally {
      setSaving(false);
    }
  };

  return (
    <td className="min-w-[160px] max-w-[220px] px-2 py-1">
      <label htmlFor={inputId} className="visually-hidden">
        Note for {run.promptLabel}
      </label>
      <input
        id={inputId}
        type="text"
        maxLength={280}
        value={draft}
        disabled={saving}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            event.currentTarget.blur();
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setDraft(saved);
            event.currentTarget.blur();
          }
        }}
        placeholder="Add note…"
        title={saved || "Click to add a one-line note"}
        className="min-h-7 w-full rounded-[4px] border border-transparent bg-transparent px-1.5 font-sans text-[0.8125rem] text-ink outline-none transition-colors placeholder:text-ink-faint/80 hover:border-line focus:border-moss focus:bg-surface disabled:opacity-60"
      />
    </td>
  );
}

function HistoryTab({
  history,
  onPin,
  onUnpin,
  onUpdateNote,
}: {
  history: History;
  onPin: (runId: string) => void;
  onUnpin: () => void;
  onUpdateNote: (runId: string, note: string | null) => Promise<boolean>;
}) {
  const didMountSortRef = useRef(false);
  const [sortStatus, setSortStatus] = useState("");

  useEffect(() => {
    if (!didMountSortRef.current) {
      didMountSortRef.current = true;
      return;
    }
    const dirLabel = history.direction === "desc" ? "descending" : "ascending";
    setSortStatus(`Sorted by ${SORT_LABELS[history.sort]}, ${dirLabel}, ${history.runs.length} runs.`);
  }, [history.sort, history.direction, history.runs.length]);

  return (
    <div className="flex h-full flex-col">
      <p role="status" className="visually-hidden">
        {sortStatus}
      </p>
      <div className="flex items-center justify-between gap-3 border-b border-line-soft px-4 py-1.5">
        <div className="flex items-center gap-2">
          <h2 className="eyebrow">Run notes</h2>
          <span className="font-mono text-[0.8125rem] tabular-nums text-ink-faint">
            {history.runs.length} {history.runs.length === 1 ? "run" : "runs"}
          </span>
          {history.baselineRun ? (
            <span className="chip border-moss/30 text-moss">
              <PinIcon className="h-2.5 w-2.5" /> baseline
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          {history.baselineRun ? (
            <Button size="sm" variant="ghost" onClick={onUnpin}>
              Unpin
            </Button>
          ) : null}
          <IconButton label="Refresh run history" onClick={() => void history.refresh()} disabled={history.loading}>
            <RefreshIcon className={`h-3.5 w-3.5 ${history.loading ? "animate-spin" : ""}`} />
          </IconButton>
        </div>
      </div>

      <div tabIndex={0} role="region" aria-label="Saved runs" className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left">
          <caption className="visually-hidden">Saved runs</caption>
          <thead className="sticky top-0 z-10 bg-surface">
            <tr className="border-b border-line [&>th]:py-1.5">
              <SortHeader label="When" sortKey="created_at" activeSort={history.sort} direction={history.direction} onSort={history.changeSort} />
              <th scope="col" className="px-2 font-sans text-[0.8125rem] font-medium text-ink-faint">Model</th>
              <th scope="col" className="px-2 font-sans text-[0.8125rem] font-medium text-ink-faint">Run</th>
              <SortHeader label="TG tok/s" sortKey="decode_tps" activeSort={history.sort} direction={history.direction} onSort={history.changeSort} align="right" />
              <SortHeader label="PP tok/s" sortKey="prompt_tps" activeSort={history.sort} direction={history.direction} onSort={history.changeSort} align="right" />
              <SortHeader label="TTFT s" sortKey="ttft_ms" activeSort={history.sort} direction={history.direction} onSort={history.changeSort} align="right" />
              <SortHeader label="VRAM MB" sortKey="peak_vram_mb" activeSort={history.sort} direction={history.direction} onSort={history.changeSort} align="right" />
              <th scope="col" className="px-2 font-sans text-[0.8125rem] font-medium text-ink-faint">Note</th>
              <th className="w-8 px-1" scope="col">
                <span className="sr-only">Baseline</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {history.runs.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center text-[0.875rem] text-ink-muted">
                  {history.error ? `Could not load history: ${history.error}` : "No runs yet. Run a prompt to start your local notes."}
                </td>
              </tr>
            ) : (
              history.runs.map((run) => {
                const pinned = run.id === history.baselineRunId;
                const isRemoteApiRun = run.targetMode === "remote" || run.gpuName === "N/A (remote)";
                return (
                  <tr
                    key={run.id}
                    className={`deferred-row border-b border-line-soft transition-colors hover:bg-surface-2/70 ${
                      pinned ? "bg-moss-soft/50 shadow-[inset_2px_0_0_var(--color-moss)]" : ""
                    }`}
                  >
                    <td className="whitespace-nowrap px-2 py-1.5 font-mono text-[0.8125rem] text-ink-muted">
                      {formatDateTime(run.createdAt)}
                    </td>
                    <td className="max-w-[180px] px-2 py-1.5 font-mono text-[0.8125rem] text-ink" title={run.modelName ?? ""}>
                      <div className="flex items-center gap-1.5">
                        <span className="truncate">{run.modelName ?? "—"}</span>
                        {isRemoteApiRun ? (
                          <span className="chip shrink-0 border-border-control text-ink-faint">remote</span>
                        ) : null}
                      </div>
                    </td>
                    <td className="max-w-[240px] px-2 py-1.5">
                      <div
                        className="truncate font-mono text-[0.8125rem] text-ink"
                        title={run.suiteName === "single" ? run.promptLabel : `${run.suiteName} · ${run.promptLabel}`}
                      >
                        {run.suiteName === "single" ? (
                          run.promptLabel
                        ) : (
                          <>
                            {run.suiteName} <span className="text-ink-faint">·</span> {run.promptLabel}
                          </>
                        )}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-[0.8125rem] tabular-nums text-ink">
                      {formatTps(run.decodeTps)}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-[0.8125rem] tabular-nums text-ink-muted">
                      {formatTps(run.promptTps)}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-[0.8125rem] tabular-nums text-ink-muted">
                      {formatTtft(run.ttftMs)}
                    </td>
                    <td
                      className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-[0.8125rem] tabular-nums text-ink-muted"
                      title={isRemoteApiRun ? "VRAM / Power / Temp: N/A (remote)" : undefined}
                    >
                      {isRemoteApiRun
                        ? "N/A (remote)"
                        : run.peakVramMb === null
                          ? "—"
                          : run.peakVramMb.toLocaleString("en-US")}
                    </td>
                    <NoteCell run={run} onUpdateNote={onUpdateNote} />
                    <td className="px-1 py-1.5 text-right">
                      <IconButton
                        label={pinned ? "Unpin baseline" : "Pin run as baseline"}
                        onClick={() => (pinned ? onUnpin() : onPin(run.id))}
                        className={`min-h-7 min-w-7 ${pinned ? "text-moss" : ""}`}
                      >
                        <PinIcon className={`h-3.5 w-3.5 ${pinned ? "fill-moss/20" : ""}`} />
                      </IconButton>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export interface BottomDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  logs: Logs;
  logSource: LogSource | null;
  onApplyLogSource: (source: LogSource) => Promise<void>;
  onRetryLogs: () => void;
  history: History;
  onPin: (runId: string) => void;
  onUnpin: () => void;
  onUpdateNote: (runId: string, note: string | null) => Promise<boolean>;
  simulated?: boolean;
}

export function BottomDrawer({
  open,
  onOpenChange,
  tab,
  onTabChange,
  logs,
  logSource,
  onApplyLogSource,
  onRetryLogs,
  history,
  onPin,
  onUnpin,
  onUpdateNote,
  simulated = false,
}: BottomDrawerProps) {
  const baseTabId = useId();
  const logsTabRef = useRef<HTMLButtonElement | null>(null);
  const historyTabRef = useRef<HTMLButtonElement | null>(null);
  const logStatus = logs.status?.status;
  const logTone = logStatus === "streaming" ? "moss" : logStatus === "error" || logStatus === "unavailable" ? "ember" : "line";

  const logsTabId = `${baseTabId}-logs`;
  const historyTabId = `${baseTabId}-history`;

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: DrawerTab): void => {
    let next: DrawerTab | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      next = current === "logs" ? "history" : "logs";
    } else if (event.key === "Home") {
      next = "logs";
    } else if (event.key === "End") {
      next = "history";
    }
    if (!next) return;
    event.preventDefault();
    onTabChange(next);
    if (next === "logs") logsTabRef.current?.focus();
    else historyTabRef.current?.focus();
  };

  return (
    <section aria-label="Logs and run history" className="shrink-0 border-t border-line bg-surface">
      <div className="flex min-h-11 items-stretch justify-between px-3 sm:px-4">
        <div role="tablist" aria-label="Logs and history" className="flex items-stretch gap-1">
          <button
            ref={logsTabRef}
            id={logsTabId}
            type="button"
            role="tab"
            aria-selected={open && tab === "logs"}
            tabIndex={tab === "logs" ? 0 : -1}
            onClick={() => {
              onTabChange("logs");
              if (!open) onOpenChange(true);
            }}
            onKeyDown={(event) => handleTabKeyDown(event, "logs")}
            className={`relative flex min-h-11 items-center gap-2 border-b-2 px-3 text-[0.8125rem] font-medium transition-colors ${
              tab === "logs" ? "border-moss text-ink" : "border-transparent text-ink-muted hover:text-ink"
            }`}
          >
            Server logs
            <StatusDot tone={logTone} />
            <span className="visually-hidden"> ({logStatus ?? "idle"})</span>
          </button>
          <button
            ref={historyTabRef}
            id={historyTabId}
            type="button"
            role="tab"
            aria-selected={open && tab === "history"}
            tabIndex={tab === "history" ? 0 : -1}
            onClick={() => {
              onTabChange("history");
              if (!open) onOpenChange(true);
            }}
            onKeyDown={(event) => handleTabKeyDown(event, "history")}
            className={`relative flex min-h-11 items-center gap-2 border-b-2 px-3 text-[0.8125rem] font-medium transition-colors ${
              tab === "history" ? "border-moss text-ink" : "border-transparent text-ink-muted hover:text-ink"
            }`}
          >
            Run history
            <span className="font-mono text-[0.8125rem] tabular-nums text-ink-faint">{history.runs.length}</span>
          </button>
        </div>

        <div className="flex items-center gap-3">
          {history.baselineRun ? (
            <span className="hidden items-center gap-1.5 font-mono text-[0.8125rem] text-moss sm:flex">
              <PinIcon className="h-3.5 w-3.5" /> baseline pinned
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => onOpenChange(!open)}
            aria-expanded={open}
            className="flex min-h-8 items-center gap-1.5 px-2 font-mono text-[0.8125rem] text-ink-muted transition-colors hover:text-ink"
          >
            {open ? "Collapse" : "Expand"}
            <ChevronIcon className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
        </div>
      </div>

      {open ? (
        <div
          role="tabpanel"
          aria-labelledby={tab === "logs" ? logsTabId : historyTabId}
          tabIndex={0}
          className="h-[min(45dvh,320px)] animate-fade-rise border-t border-line lg:h-[286px]"
        >
          {tab === "logs" ? (
            <LogsTab
              logs={logs}
              logSource={logSource}
              onApplySource={onApplyLogSource}
              onRetry={onRetryLogs}
              simulated={simulated}
            />
          ) : (
            <HistoryTab history={history} onPin={onPin} onUnpin={onUnpin} onUpdateNote={onUpdateNote} />
          )}
        </div>
      ) : null}
    </section>
  );
}
