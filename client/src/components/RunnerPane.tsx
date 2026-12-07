import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { BenchPreset, RunMode, RunRequest, Suite, SuiteStep } from "@shared/types";
import type { RunStreamState } from "../hooks/useRunStream";
import { clamp } from "../lib/format";
import { ChevronIcon, DownloadIcon, PinIcon, PlayIcon, StopIcon } from "./Icons";
import { OutputView } from "./OutputView";
import { Button, KindChip } from "./ui";

interface RunnerPaneProps {
  suites: Suite[];
  totalSlots: number | null;
  run: RunStreamState;
  isRunning: boolean;
  onStart: (request: RunRequest) => void;
  onStop: () => void;
  compareEnabled: boolean;
  baselineExists: boolean;
  onToggleCompare: () => void;
  onExport: () => void;
  exportEnabled: boolean;
  exporting: boolean;
  onCopy: (text: string) => void;
}

function ModeToggle({
  mode,
  onChange,
}: {
  mode: RunMode;
  onChange: (mode: RunMode) => void;
}) {
  return (
    <div className="inline-flex items-center rounded-[8px] border border-line bg-surface p-0.5">
      {(
        [
          { value: "single", label: "Single prompt" },
          { value: "suite", label: "Lab suite" },
          { value: "bench", label: "Benchmark" },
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
  totalSlots,
  run,
  isRunning,
  onStart,
  onStop,
  compareEnabled,
  baselineExists,
  onToggleCompare,
  onExport,
  exportEnabled,
  exporting,
  onCopy,
}: RunnerPaneProps) {
  const [mode, setMode] = useState<RunMode>("single");
  const [suiteId, setSuiteId] = useState<string>("");
  const [prompt, setPrompt] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [showSystem, setShowSystem] = useState(false);
  const [temperatureDraft, setTemperatureDraft] = useState("0.7");
  const [maxTokensDraft, setMaxTokensDraft] = useState("4096");
  const [suiteMaxTokensDraft, setSuiteMaxTokensDraft] = useState("");
  const [benchPreset, setBenchPreset] = useState<BenchPreset>("calibration");
  const [benchWarmupDraft, setBenchWarmupDraft] = useState("1");
  const [benchIterationsDraft, setBenchIterationsDraft] = useState("3");
  const [benchDecodeTokensDraft, setBenchDecodeTokensDraft] = useState("128");
  const [benchSeedDraft, setBenchSeedDraft] = useState("42");
  const [benchConcurrencyDraft, setBenchConcurrencyDraft] = useState("2");
  const [benchBypassCache, setBenchBypassCache] = useState(true);
  const [benchInclude32k, setBenchInclude32k] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const followRef = useRef(true);
  const lastRunIdRef = useRef<string | null>(null);
  const systemPromptId = useId();
  const promptId = useId();
  const tempId = useId();
  const maxTokensId = useId();
  const suiteSelectId = useId();
  const suiteMaxTokensId = useId();
  const benchWarmupId = useId();
  const benchIterId = useId();
  const benchDecodeId = useId();
  const benchSeedId = useId();
  const benchConcId = useId();
  const benchCacheId = useId();
  const bench32kId = useId();
  const benchPresetName = useId();

  useEffect(() => {
    if (!suiteId && suites.length > 0) setSuiteId(suites[0]?.id ?? "");
  }, [suiteId, suites]);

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

  const activeSuite = suites.find((suite) => suite.id === suiteId) ?? suites[0] ?? null;
  const canRun = !isRunning && (mode === "single" ? prompt.trim().length > 0 : mode === "bench" ? true : Boolean(activeSuite));

  const submit = useCallback((): void => {
    if (!canRun) return;
    if (mode === "single") {
      const temperature = Number(temperatureDraft);
      const maxTokens = Number(maxTokensDraft);
      const request: RunRequest = {
        mode: "single",
        prompt: prompt.trim(),
        ...(systemPrompt.trim() ? { systemPrompt: systemPrompt.trim() } : {}),
        ...(Number.isFinite(temperature) ? { temperature: clamp(temperature, 0, 2) } : {}),
        ...(Number.isFinite(maxTokens) ? { maxTokens: Math.round(clamp(maxTokens, 1, 32768)) } : {}),
      };
      onStart(request);
      return;
    }
    if (mode === "bench") {
      const decodeTokens = Math.round(clamp(Number(benchDecodeTokensDraft) || 128, 16, 4096));
      const seed = Math.round(clamp(Number(benchSeedDraft) || 42, -1, 2_147_483_647));
      const warmup = Math.round(clamp(Number(benchWarmupDraft) || 0, 0, 5));
      const iterations = Math.round(clamp(Number(benchIterationsDraft) || 3, 1, 10));
      const concurrency = Math.round(clamp(Number(benchConcurrencyDraft) || 2, 2, 16));
      onStart({
        mode: "bench",
        benchPreset,
        temperature: 0,
        seed,
        cachePrompt: !benchBypassCache,
        ignoreEos: true,
        decodeTokens,
        ...(benchPreset === "calibration" ? { warmup, iterations } : {}),
        ...(benchPreset === "context-sweep"
          ? { contextSizes: benchInclude32k ? [512, 2048, 8192, 16384, 32768] : [512, 2048, 8192, 16384] }
          : {}),
        ...(benchPreset === "concurrency" ? { concurrency } : {}),
      });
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
      });
    }
  }, [
    activeSuite,
    benchBypassCache,
    benchConcurrencyDraft,
    benchDecodeTokensDraft,
    benchInclude32k,
    benchIterationsDraft,
    benchPreset,
    benchSeedDraft,
    benchWarmupDraft,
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
            {mode === "suite"
              ? `${activeSuite?.steps.length ?? 0} step sweep`
              : mode === "bench"
                ? `${benchPreset} · det. seed`
                : "single inference"}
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
            <div className="flex items-center justify-between border-t border-line-soft px-3.5 py-1.5">
              <div className="flex items-center gap-4">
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
          </div>
        ) : mode === "bench" ? (
          <div className="card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft px-3.5 py-2">
              <div className="min-w-0">
                <h2 className="eyebrow">Standard benchmark</h2>
                <p className="mt-0.5 text-[0.8125rem] text-ink-muted">
                  Deterministic latency &amp; throughput calibration (temp 0, ignore EOS).
                </p>
              </div>
              <fieldset className="flex flex-wrap items-center gap-1.5">
                <legend className="visually-hidden">Benchmark preset</legend>
                {(
                  [
                    { value: "calibration", label: "Calibration" },
                    { value: "context-sweep", label: "Context sweep" },
                    { value: "concurrency", label: "Concurrency" },
                  ] as const
                ).map((item) => {
                  const id = `${benchPresetName}-${item.value}`;
                  const checked = benchPreset === item.value;
                  return (
                    <div key={item.value}>
                      <input
                        id={id}
                        type="radio"
                        name={benchPresetName}
                        value={item.value}
                        checked={checked}
                        onChange={() => setBenchPreset(item.value)}
                        className="visually-hidden"
                      />
                      <label
                        htmlFor={id}
                        className={`inline-flex min-h-7 cursor-pointer items-center rounded-[6px] border px-2.5 py-1 font-mono text-[0.75rem] font-medium transition-colors ${
                          checked
                            ? "border-moss bg-moss-soft text-moss"
                            : "border-border-control bg-surface text-ink-muted hover:text-ink"
                        }`}
                      >
                        {item.label}
                      </label>
                    </div>
                  );
                })}
              </fieldset>
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5 px-3.5 py-3">
              {benchPreset === "calibration" ? (
                <>
                  <div className="flex items-center gap-1.5">
                    <label htmlFor={benchWarmupId} className="eyebrow">Warmup</label>
                    <input
                      id={benchWarmupId}
                      type="number"
                      min={0}
                      max={5}
                      value={benchWarmupDraft}
                      onChange={(e) => setBenchWarmupDraft(e.target.value)}
                      className="min-h-7 w-14 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.8125rem] text-ink outline-none focus:border-moss"
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <label htmlFor={benchIterId} className="eyebrow">Iterations</label>
                    <input
                      id={benchIterId}
                      type="number"
                      min={1}
                      max={10}
                      value={benchIterationsDraft}
                      onChange={(e) => setBenchIterationsDraft(e.target.value)}
                      className="min-h-7 w-14 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.8125rem] text-ink outline-none focus:border-moss"
                    />
                  </div>
                </>
              ) : null}

              {benchPreset === "context-sweep" ? (
                <div className="flex items-center gap-2">
                  <input
                    id={bench32kId}
                    type="checkbox"
                    checked={benchInclude32k}
                    onChange={(e) => setBenchInclude32k(e.target.checked)}
                    className="h-4 w-4 accent-moss"
                  />
                  <label htmlFor={bench32kId} className="font-mono text-[0.8125rem] text-ink">
                    Include 32k step (clamped to n_ctx)
                  </label>
                </div>
              ) : null}

              {benchPreset === "concurrency" ? (
                <div className="flex items-center gap-2">
                  <label htmlFor={benchConcId} className="eyebrow">Parallel</label>
                  <input
                    id={benchConcId}
                    type="number"
                    min={2}
                    max={16}
                    value={benchConcurrencyDraft}
                    onChange={(e) => setBenchConcurrencyDraft(e.target.value)}
                    className="min-h-7 w-14 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.8125rem] text-ink outline-none focus:border-moss"
                  />
                  {totalSlots !== null && Number(benchConcurrencyDraft) > totalSlots ? (
                    <span className="font-mono text-[0.75rem] text-ember">
                      server has {totalSlots} {totalSlots === 1 ? "slot" : "slots"} · measures queueing
                    </span>
                  ) : null}
                </div>
              ) : null}

              <div className="flex items-center gap-1.5">
                <label htmlFor={benchDecodeId} className="eyebrow">Decode tok</label>
                <input
                  id={benchDecodeId}
                  type="number"
                  min={16}
                  max={4096}
                  step={32}
                  value={benchDecodeTokensDraft}
                  onChange={(e) => setBenchDecodeTokensDraft(e.target.value)}
                  className="min-h-7 w-20 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.8125rem] text-ink outline-none focus:border-moss"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <label htmlFor={benchSeedId} className="eyebrow">Seed</label>
                <input
                  id={benchSeedId}
                  type="number"
                  min={-1}
                  max={2147483647}
                  value={benchSeedDraft}
                  onChange={(e) => setBenchSeedDraft(e.target.value)}
                  className="min-h-7 w-20 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.8125rem] text-ink outline-none focus:border-moss"
                />
              </div>

              <div className="flex items-center gap-2">
                <input
                  id={benchCacheId}
                  type="checkbox"
                  checked={benchBypassCache}
                  onChange={(e) => setBenchBypassCache(e.target.checked)}
                  className="h-4 w-4 accent-moss"
                />
                <label htmlFor={benchCacheId} className="font-mono text-[0.8125rem] text-ink">
                  Bypass KV cache
                </label>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-line-soft px-3.5 py-1.5">
              <span className="font-mono text-[0.75rem] text-ink-faint">
                {benchPreset === "calibration"
                  ? `${benchWarmupDraft || 0} warmup (not saved) + ${benchIterationsDraft || 3} measured iterations`
                  : benchPreset === "context-sweep"
                    ? `Sweep: ${benchInclude32k ? "512 → 2k → 8k → 16k → 32k" : "512 → 2k → 8k → 16k"} tokens`
                    : `${benchConcurrencyDraft || 2} concurrent streams`}
              </span>
              <span className="font-mono text-[0.8125rem] text-ink-faint">⌘↵ run</span>
            </div>
          </div>
        ) : (
          <div className="card overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-line-soft px-3.5 py-2">
              <div className="min-w-0">
                <h2 className="eyebrow">Lab suite</h2>
                <div className="mt-0.5 truncate font-mono text-[0.875rem] font-medium text-ink">
                  {activeSuite ? activeSuite.name : "No suite found"}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {suites.length > 1 ? (
                  <>
                    <label htmlFor={suiteSelectId} className="visually-hidden">
                      Select lab suite
                    </label>
                    <select
                      id={suiteSelectId}
                      value={suiteId}
                      onChange={(event) => setSuiteId(event.target.value)}
                      className="min-h-7 rounded-[4px] border border-border-control bg-surface px-2 font-mono text-[0.8125rem] text-ink outline-none focus:border-moss"
                    >
                      {suites.map((suite) => (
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
                No lab suites loaded. Add a JSON file with 3–5 steps to <code className="font-mono text-[0.8125rem]">suites/</code>.
              </div>
            )}
            {activeSuite?.description ? (
              <div className="border-t border-line-soft px-3.5 py-1.5">
                <span className="text-[0.8125rem] leading-5 text-ink-muted">{activeSuite.description}</span>
              </div>
            ) : null}
            <div className="flex items-center justify-between border-t border-line-soft px-3.5 py-1.5">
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
                  placeholder="suite"
                  value={suiteMaxTokensDraft}
                  onChange={(event) => setSuiteMaxTokensDraft(event.target.value)}
                  className="min-h-7 w-20 rounded-[4px] border border-border-control bg-surface px-1.5 font-mono text-[0.8125rem] text-ink outline-none placeholder:text-ink-faint focus:border-moss"
                />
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
          <Button onClick={onExport} disabled={!exportEnabled || isRunning || exporting}>
            <DownloadIcon />
            {exporting ? "Exporting…" : "Export lab card"}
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
