import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { RunRequest, Suite, SuiteStep, TargetMode } from "@shared/types";
import type { RunStreamState } from "../hooks/useRunStream";
import { clamp } from "../lib/format";
import { ChevronIcon, PinIcon, PlayIcon, StopIcon } from "./Icons";
import { OutputView } from "./OutputView";
import { Button, KindChip } from "./ui";

type RunnerTab = "single" | "suite";

interface RunnerPaneProps {
  suites: Suite[];
  run: RunStreamState;
  isRunning: boolean;
  targetMode?: TargetMode;
  remoteReady?: boolean;
  onStart: (request: RunRequest) => void;
  onStop: () => void;
  compareEnabled: boolean;
  baselineExists: boolean;
  onToggleCompare: () => void;
  onCopy: (text: string) => void;
}

function ModeToggle({
  mode,
  onChange,
}: {
  mode: RunnerTab;
  onChange: (mode: RunnerTab) => void;
}) {
  return (
    <div className="inline-flex items-center rounded-[8px] border border-line bg-surface p-0.5">
      {(
        [
          { value: "single", label: "Single prompt" },
          { value: "suite", label: "Starter prompts" },
        ] as const
      ).map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={`min-h-7 rounded-[6px] px-3 py-1 text-[0.8125rem] font-medium transition-colors ${
            mode === option.value ? "bg-moss text-[#fdfbf7]" : "text-ink-muted hover:text-ink"
          }`}
          aria-pressed={mode === option.value}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function SuiteStepRow({ step, index }: { step: SuiteStep; index: number }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="suite-step px-3.5 py-2"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex min-h-7 cursor-pointer items-center gap-2.5 text-left">
        <span className="font-mono text-[0.75rem] tabular-nums text-ink-faint">
          {String(index + 1).padStart(2, "0")}
        </span>
        <span className="min-w-0 flex-1 truncate text-[0.875rem] text-ink">{step.label}</span>
        <KindChip kind={step.kind} />
        {step.temperature !== undefined ? (
          <span className="font-mono text-[0.75rem] text-ink-faint">t {step.temperature}</span>
        ) : null}
        {step.maxTokens !== undefined ? (
          <span className="font-mono text-[0.75rem] text-ink-faint">max {step.maxTokens}</span>
        ) : null}
        <ChevronIcon className="suite-step-chevron h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform" />
      </summary>
      {open ? (
        <pre
          tabIndex={0}
          role="region"
          aria-label={`Prompt for ${step.label}`}
          className="mt-2 max-h-[150px] overflow-y-auto whitespace-pre-wrap rounded-[6px] border border-line-soft bg-surface-2 px-2.5 py-2 font-mono text-[0.8125rem] leading-[1.6] text-ink-muted"
        >
          <code>{step.prompt}</code>
        </pre>
      ) : null}
    </details>
  );
}

export function RunnerPane({
  suites,
  run,
  isRunning,
  targetMode = "local",
  remoteReady = true,
  onStart,
  onStop,
  compareEnabled,
  baselineExists,
  onToggleCompare,
  onCopy,
}: RunnerPaneProps) {
  const [mode, setMode] = useState<RunnerTab>("single");
  const [suiteId, setSuiteId] = useState<string>("");
  const [prompt, setPrompt] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [showSystem, setShowSystem] = useState(false);
  const [temperatureDraft, setTemperatureDraft] = useState("0.7");
  const [topPDraft, setTopPDraft] = useState("");
  const [maxTokensDraft, setMaxTokensDraft] = useState("4096");
  const [suiteMaxTokensDraft, setSuiteMaxTokensDraft] = useState("");
  const [includeLlamaExtras, setIncludeLlamaExtras] = useState(false);
  const [topKDraft, setTopKDraft] = useState("");
  const [minPDraft, setMinPDraft] = useState("");
  const [repeatPenaltyDraft, setRepeatPenaltyDraft] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const followRef = useRef(true);
  const lastRunIdRef = useRef<string | null>(null);
  const systemPromptId = useId();
  const promptId = useId();
  const tempId = useId();
  const topPId = useId();
  const maxTokensId = useId();
  const suiteSelectId = useId();
  const suiteMaxTokensId = useId();
  const llamaExtrasId = useId();
  const topKId = useId();
  const minPId = useId();
  const repeatPenaltyId = useId();

  const visibleSuites = useMemo(
    () => suites.filter((suite) => !suite.steps.every((step) => step.kind === "calibration")),
    [suites],
  );

  useEffect(() => {
    if (!visibleSuites.some((suite) => suite.id === suiteId)) {
      setSuiteId(visibleSuites[0]?.id ?? "");
    }
  }, [suiteId, visibleSuites]);

  useEffect(() => {
    if (run.runId !== lastRunIdRef.current) {
      lastRunIdRef.current = run.runId;
      followRef.current = true;
      setSelectedIndex(0);
    }
  }, [run.runId]);

  useEffect(() => {
    if (followRef.current && run.steps.length > 0) setSelectedIndex(run.currentIndex);
  }, [run.currentIndex, run.runId, run.steps.length]);

  const isRemote = targetMode === "remote";
  const activeSuite = visibleSuites.find((suite) => suite.id === suiteId) ?? visibleSuites[0] ?? null;
  const canRun =
    !isRunning &&
    (!isRemote || remoteReady) &&
    (mode === "single" ? prompt.trim().length > 0 : Boolean(activeSuite));

  const buildRemoteSampling = useCallback((): Partial<RunRequest> => {
    if (!isRemote) return {};
    const topP = topPDraft.trim() ? Number(topPDraft) : Number.NaN;
    const extras: Partial<RunRequest> = {
      ...(Number.isFinite(topP) ? { topP: clamp(topP, 0, 1) } : {}),
      includeLlamaExtras,
    };
    if (includeLlamaExtras) {
      const topK = topKDraft.trim() ? Number(topKDraft) : Number.NaN;
      const minP = minPDraft.trim() ? Number(minPDraft) : Number.NaN;
      const repeatPenalty = repeatPenaltyDraft.trim() ? Number(repeatPenaltyDraft) : Number.NaN;
      if (Number.isFinite(topK)) extras.topK = Math.round(clamp(topK, 0, 1000));
      if (Number.isFinite(minP)) extras.minP = clamp(minP, 0, 1);
      if (Number.isFinite(repeatPenalty)) extras.repeatPenalty = clamp(repeatPenalty, 0, 5);
    }
    return extras;
  }, [includeLlamaExtras, isRemote, minPDraft, repeatPenaltyDraft, topKDraft, topPDraft]);

  const submit = useCallback((): void => {
    if (!canRun) return;
    const remoteSampling = buildRemoteSampling();
    if (mode === "single") {
      const temperature = Number(temperatureDraft);
      const maxTokens = Number(maxTokensDraft);
      const request: RunRequest = {
        mode: "single",
        prompt: prompt.trim(),
        ...(systemPrompt.trim() ? { systemPrompt: systemPrompt.trim() } : {}),
        ...(Number.isFinite(temperature) ? { temperature: clamp(temperature, 0, 2) } : {}),
        ...(Number.isFinite(maxTokens) ? { maxTokens: Math.round(clamp(maxTokens, 1, 32768)) } : {}),
        ...remoteSampling,
      };
      onStart(request);
      return;
    }
    if (activeSuite) {
      const suiteMax = suiteMaxTokensDraft.trim() ? Number(suiteMaxTokensDraft) : Number.NaN;
      onStart({
        mode: "suite",
        suiteId: activeSuite.id,
        ...(Number.isFinite(suiteMax) && suiteMax > 0
          ? { maxTokens: Math.round(clamp(suiteMax, 1, 32768)) }
          : {}),
        ...remoteSampling,
      });
    }
  }, [
    activeSuite,
    buildRemoteSampling,
    canRun,
    maxTokensDraft,
    mode,
    onStart,
    prompt,
    suiteMaxTokensDraft,
    systemPrompt,
    temperatureDraft,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        submit();
      } else if (event.key === "Escape" && isRunning && !event.defaultPrevented) {
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (target?.closest('input, select, dialog[open], [popover]:popover-open')) return;
        event.preventDefault();
        onStop();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isRunning, onStop, submit]);

  const statusText = isRunning
    ? run.steps.length > 1
      ? `step ${Math.min(run.currentIndex + 1, run.steps.length)} / ${run.steps.length}`
      : "streaming"
    : run.status === "completed"
      ? "complete"
      : run.status === "stopped"
        ? "stopped"
        : run.status === "error"
          ? "error"
          : "ready";

  return (
    <section className="flex min-h-0 flex-col lg:border-r lg:border-line">
      <div className="flex flex-col gap-3 px-5 pt-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <ModeToggle mode={mode} onChange={setMode} />
          <span className="font-mono text-[0.8125rem] text-ink-faint">
            {mode === "suite" ? `${activeSuite?.steps.length ?? 0} starter prompts` : "single prompt"}
          </span>
        </div>

        {mode === "single" ? (
          <div className="card overflow-hidden">
            <div className="flex items-center justify-between border-b border-line-soft px-3.5 py-1.5">
              <h2 className="eyebrow">
                <label htmlFor={promptId}>Prompt</label>
              </h2>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setShowSystem((value) => !value)}
                  aria-expanded={showSystem}
                  className="inline-flex min-h-7 items-center font-mono text-[0.8125rem] text-ink-faint transition-colors hover:text-ink"
                >
                  system {showSystem ? "−" : "+"}
                </button>
                <span className="font-mono text-[0.8125rem] tabular-nums text-ink-faint">
                  {prompt.length.toLocaleString("en-US")} chars
                </span>
              </div>
            </div>
            {showSystem ? (
              <>
                <label htmlFor={systemPromptId} className="visually-hidden">
                  System prompt
                </label>
                <textarea
                  id={systemPromptId}
                  value={systemPrompt}
                  onChange={(event) => setSystemPrompt(event.target.value)}
                  placeholder="Optional system prompt"
                  spellCheck={false}
                  rows={2}
                  className="block w-full resize-none border-b border-line-soft bg-surface-2/60 px-3.5 py-2 font-mono text-[0.8125rem] leading-5 text-ink outline-none placeholder:text-ink-faint"
                />
              </>
            ) : null}
            <textarea
              id={promptId}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="Ask the local model something precise…"
              spellCheck={false}
              rows={5}
              className="block max-h-[180px] min-h-[104px] w-full resize-none bg-transparent px-3.5 py-3 font-mono text-[0.875rem] leading-6 text-ink outline-none placeholder:text-ink-faint"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-3.5 py-1.5">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <label htmlFor={tempId} className="eyebrow">
                    Temp
                  </label>
                  <input
                    id={tempId}
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    value={temperatureDraft}
                    onChange={(event) => setTemperatureDraft(event.target.value)}
                    className="min-h-7 w-16 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.8125rem] text-ink outline-none focus:border-moss"
                  />
                </div>
                {isRemote ? (
                  <div className="flex items-center gap-1.5">
                    <label htmlFor={topPId} className="eyebrow">
                      Top P
                    </label>
                    <input
                      id={topPId}
                      type="number"
                      min={0}
                      max={1}
                      step={0.05}
                      placeholder="default"
                      value={topPDraft}
                      onChange={(event) => setTopPDraft(event.target.value)}
                      className="min-h-7 w-20 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.8125rem] text-ink outline-none placeholder:text-ink-faint focus:border-moss"
                    />
                  </div>
                ) : null}
                <div className="flex items-center gap-1.5">
                  <label htmlFor={maxTokensId} className="eyebrow">
                    Max tokens
                  </label>
                  <input
                    id={maxTokensId}
                    type="number"
                    min={1}
                    max={32768}
                    step={64}
                    value={maxTokensDraft}
                    onChange={(event) => setMaxTokensDraft(event.target.value)}
                    className="min-h-7 w-20 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.8125rem] text-ink outline-none focus:border-moss"
                  />
                </div>
              </div>
              <span className="font-mono text-[0.8125rem] text-ink-faint">⌘↵ run</span>
            </div>
            {isRemote ? (
              <div className="flex flex-wrap items-center gap-3 border-t border-line-soft bg-surface-2/40 px-3.5 py-1.5">
                <label htmlFor={llamaExtrasId} className="inline-flex cursor-pointer items-center gap-1.5 font-mono text-[0.75rem] text-ink-muted">
                  <input
                    id={llamaExtrasId}
                    type="checkbox"
                    checked={includeLlamaExtras}
                    onChange={(event) => setIncludeLlamaExtras(event.target.checked)}
                    className="accent-moss"
                  />
                  llama.cpp extras
                </label>
                {includeLlamaExtras ? (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="flex items-center gap-1">
                      <label htmlFor={topKId} className="eyebrow">top_k</label>
                      <input
                        id={topKId}
                        type="number"
                        min={0}
                        max={1000}
                        step={1}
                        placeholder="—"
                        value={topKDraft}
                        onChange={(event) => setTopKDraft(event.target.value)}
                        className="min-h-6 w-16 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.75rem] text-ink outline-none focus:border-moss"
                      />
                    </div>
                    <div className="flex items-center gap-1">
                      <label htmlFor={minPId} className="eyebrow">min_p</label>
                      <input
                        id={minPId}
                        type="number"
                        min={0}
                        max={1}
                        step={0.01}
                        placeholder="—"
                        value={minPDraft}
                        onChange={(event) => setMinPDraft(event.target.value)}
                        className="min-h-6 w-16 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.75rem] text-ink outline-none focus:border-moss"
                      />
                    </div>
                    <div className="flex items-center gap-1">
                      <label htmlFor={repeatPenaltyId} className="eyebrow">repeat_penalty</label>
                      <input
                        id={repeatPenaltyId}
                        type="number"
                        min={0}
                        max={5}
                        step={0.05}
                        placeholder="—"
                        value={repeatPenaltyDraft}
                        onChange={(event) => setRepeatPenaltyDraft(event.target.value)}
                        className="min-h-6 w-16 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.75rem] text-ink outline-none focus:border-moss"
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="card overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-line-soft px-3.5 py-2">
              <div className="min-w-0">
                <h2 className="eyebrow">Starter prompts</h2>
                <div className="mt-0.5 truncate font-mono text-[0.875rem] font-medium text-ink">
                  {activeSuite ? activeSuite.name : "No starter prompts found"}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {visibleSuites.length > 1 ? (
                  <>
                    <label htmlFor={suiteSelectId} className="visually-hidden">
                      Select starter prompt pack
                    </label>
                    <select
                      id={suiteSelectId}
                      value={suiteId}
                      onChange={(event) => setSuiteId(event.target.value)}
                      className="min-h-7 rounded-[4px] border border-border-control bg-surface px-2 font-mono text-[0.8125rem] text-ink outline-none focus:border-moss"
                    >
                      {visibleSuites.map((suite) => (
                        <option key={suite.id} value={suite.id}>
                          {suite.name} ({suite.steps.length} steps)
                        </option>
                      ))}
                    </select>
                  </>
                ) : null}
                <span className="font-mono text-[0.8125rem] text-ink-muted">{activeSuite?.steps.length ?? 0} steps</span>
              </div>
            </div>
            {activeSuite ? (
              <div className="max-h-[196px] divide-y divide-line-soft overflow-y-auto">
                {activeSuite.steps.map((step, index) => (
                  <SuiteStepRow key={step.id} step={step} index={index} />
                ))}
              </div>
            ) : (
              <div className="px-3.5 py-4 text-[0.875rem] leading-5 text-ink-muted">
                No starter prompts loaded. Add a JSON file with 3–5 steps to <code className="font-mono text-[0.8125rem]">suites/</code>.
              </div>
            )}
            {activeSuite?.description ? (
              <div className="border-t border-line-soft px-3.5 py-1.5">
                <span className="text-[0.8125rem] leading-5 text-ink-muted">{activeSuite.description}</span>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-3.5 py-1.5">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <label htmlFor={suiteMaxTokensId} className="eyebrow">
                    <span aria-hidden="true">Max tokens</span>
                    <span className="visually-hidden">Suite max tokens override</span>
                  </label>
                  <input
                    id={suiteMaxTokensId}
                    type="number"
                    min={1}
                    max={32768}
                    step={64}
                    placeholder="default"
                    value={suiteMaxTokensDraft}
                    onChange={(event) => setSuiteMaxTokensDraft(event.target.value)}
                    className="min-h-7 w-24 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.8125rem] text-ink outline-none placeholder:text-ink-faint focus:border-moss"
                  />
                </div>
                {isRemote ? (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 font-mono text-[0.75rem] text-ink-muted">
                    <input
                      type="checkbox"
                      checked={includeLlamaExtras}
                      onChange={(event) => setIncludeLlamaExtras(event.target.checked)}
                      className="accent-moss"
                    />
                    llama.cpp extras
                  </label>
                ) : null}
              </div>
              <span className="font-mono text-[0.8125rem] text-ink-faint">⌘↵ run</span>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={submit} disabled={!canRun}>
            <PlayIcon />
            Run
          </Button>
          <Button onClick={onStop} disabled={!isRunning}>
            <StopIcon />
            Stop
          </Button>
          <div className="mx-0.5 h-5 w-px bg-line" />
          <Button
            variant={compareEnabled && baselineExists ? "active" : "secondary"}
            onClick={onToggleCompare}
          >
            <PinIcon />
            Compare baseline
          </Button>
          <span className="ml-auto hidden font-mono text-[0.8125rem] text-ink-faint sm:inline" aria-live="polite">
            {statusText}
          </span>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col px-5 pb-4 pt-3 sm:px-6">
        <OutputView
          runId={run.runId}
          steps={run.steps}
          selectedIndex={selectedIndex}
          onSelect={(index) => {
            followRef.current = false;
            setSelectedIndex(index);
          }}
          status={run.status}
          errorMessage={run.error?.message ?? null}
          running={isRunning}
          onCopy={onCopy}
        />
      </div>
    </section>
  );
}
