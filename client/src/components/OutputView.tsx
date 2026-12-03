import { useEffect, useMemo, useRef, useState } from "react";
import type { RunStepView, StreamStatus } from "../hooks/useRunStream";
import { CopyIcon, ChevronIcon } from "./Icons";
import { RichText } from "./RichText";
import { IconButton, StatusDot } from "./ui";

interface OutputViewProps {
  runId: string | null;
  steps: RunStepView[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  status: StreamStatus;
  errorMessage: string | null;
  running: boolean;
  onCopy: (text: string) => void;
}

function asPrettyJson(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return null;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return null;
  }
}

function stepTone(step: RunStepView): "moss" | "ember" | "muted" | "line" {
  if (step.status === "error") return "ember";
  if (step.status === "done" && (step.finishReason === "length" || step.validation?.passed === false)) {
    return "ember";
  }
  if (step.status === "done" || step.status === "running") return "moss";
  return "line";
}

function ThinkingCard({ step, live }: { step: RunStepView; live: boolean }) {
  const [open, setOpen] = useState(true);
  const touchedRef = useRef(false);
  const preRef = useRef<HTMLPreElement | null>(null);
  const pinnedRef = useRef(true);
  const finished = step.status === "done" || step.status === "error";
  const keepOpenOnTruncation = step.finishReason === "length" && !step.output.trim();

  useEffect(() => {
    if (finished && !touchedRef.current && !keepOpenOnTruncation) setOpen(false);
  }, [finished, keepOpenOnTruncation]);

  useEffect(() => {
    const element = preRef.current;
    if (!element || !open) return;
    if (pinnedRef.current) element.scrollTop = element.scrollHeight;
  }, [step.thinking.length, open]);

  if (!step.thinking) return null;
  const tokens = step.metrics?.thinkingTokens ?? Math.max(1, Math.round(step.thinking.length / 4));

  return (
    <div className="mb-3 overflow-hidden rounded-[8px] border border-line-soft bg-surface-2">
      <button
        type="button"
        onClick={() => {
          touchedRef.current = true;
          setOpen((value) => !value);
        }}
        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left"
        aria-expanded={open}
      >
        <span className="flex min-w-0 items-center gap-2">
          <ChevronIcon className={`h-3 w-3 text-ink-faint transition-transform ${open ? "rotate-180" : ""}`} />
          <span className="eyebrow">Thinking</span>
          {live && step.status === "running" ? <StatusDot tone="moss" pulse /> : null}
        </span>
        <span className="shrink-0 font-mono text-[9.5px] text-ink-faint">
          {tokens.toLocaleString("en-US")} tokens
        </span>
      </button>
      {open ? (
        <pre
          ref={preRef}
          tabIndex={0}
          role="region"
          aria-label="Model thinking trace"
          onScroll={() => {
            const element = preRef.current;
            if (!element) return;
            pinnedRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 32;
          }}
          className="max-h-[220px] overflow-y-auto whitespace-pre-wrap border-t border-line-soft px-3 py-2.5 font-mono text-[11px] leading-[1.65] text-ink-muted"
        >
          <code>{step.thinking}</code>
        </pre>
      ) : null}
    </div>
  );
}

export function OutputView({
  runId,
  steps,
  selectedIndex,
  onSelect,
  status,
  errorMessage,
  running,
  onCopy,
}: OutputViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const selected = steps.find((step) => step.index === selectedIndex) ?? steps[0] ?? null;
  const contentLength = selected ? selected.output.length + selected.thinking.length : 0;
  const prettyJson = useMemo(() => (selected?.output ? asPrettyJson(selected.output) : null), [selected?.output]);

  useEffect(() => {
    pinnedRef.current = true;
  }, [runId, selectedIndex]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (pinnedRef.current) element.scrollTop = element.scrollHeight;
  }, [contentLength, selectedIndex, status]);

  const copyText = selected ? selected.output || selected.thinking : "";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[10px] border border-line bg-surface">
      <div className="flex items-center justify-between gap-3 border-b border-line-soft px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="eyebrow shrink-0">Output</h2>
          {steps.length > 1 ? (
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
              {steps.map((step) => (
                <button
                  key={step.index}
                  type="button"
                  onClick={() => onSelect(step.index)}
                  title={step.label}
                  className={`inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-[5px] px-2 font-mono text-[9px] uppercase tracking-[0.06em] transition-colors ${
                    step.index === selectedIndex ? "bg-moss-soft text-moss" : "text-ink-faint hover:text-ink"
                  }`}
                >
                  <StatusDot tone={stepTone(step)} pulse={step.status === "running"} />
                  <span className="max-w-[110px] truncate">{step.label}</span>
                </button>
              ))}
            </div>
          ) : selected ? (
            <span className="truncate font-mono text-[9.5px] uppercase tracking-[0.08em] text-ink-faint">
              {selected.label}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {selected?.validation ? (
            <span
              title={selected.validation.detail ?? selected.validation.label}
              className={`chip ${
                selected.validation.passed
                  ? "border-moss/30 bg-moss-soft text-moss"
                  : "border-ember/30 bg-ember-soft text-ember"
              }`}
            >
              {selected.validation.label}
            </span>
          ) : selected && selected.finishReason === "length" && !running ? (
            <span className="chip border-ember/30 bg-ember-soft text-ember">truncated</span>
          ) : null}
          {selected ? (
            <span className="hidden font-mono text-[9px] text-ink-faint sm:inline">
              {selected.metrics?.thinkingTokens ?? 0} think · {selected.metrics?.outputTokens ?? 0} out
            </span>
          ) : null}
          <IconButton
            label="Copy output"
            onClick={() => onCopy(copyText)}
            disabled={!copyText}
            className="min-h-7 min-w-7"
          >
            <CopyIcon className="h-3 w-3" />
          </IconButton>
        </div>
      </div>

      <div
        ref={scrollRef}
        onScroll={() => {
          const element = scrollRef.current;
          if (!element) return;
          pinnedRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5"
      >
        {errorMessage ? (
          <div className="mb-3 rounded-[7px] border border-ember/30 bg-ember-soft px-3 py-2 font-mono text-[10.5px] leading-5 text-ember">
            {errorMessage}
          </div>
        ) : null}

        {selected ? (
          <>
            {!running && selected.finishReason === "length" ? (
              <div
                role="status"
                className="mb-3 rounded-[7px] border border-ember/30 bg-ember-soft px-3 py-2 font-mono text-[10.5px] leading-5 text-ember"
              >
                {selected.output.trim()
                  ? `Output truncated at the ${selected.maxTokens ? `${selected.maxTokens.toLocaleString("en-US")}-token` : "token"} limit (finish_reason: length). Increase Max tokens and re-run.`
                  : `The ${selected.maxTokens ? `${selected.maxTokens.toLocaleString("en-US")}-token` : "token"} limit was reached while the model was still reasoning. Increase Max tokens and re-run.`}
              </div>
            ) : null}
            <ThinkingCard key={`${runId ?? "idle"}-${selected.index}`} step={selected} live={running} />
            {selected.output.trim() ? (
              prettyJson ? (
                <pre
                  tabIndex={0}
                  role="region"
                  aria-label="Formatted JSON output"
                  className="overflow-x-auto rounded-[6px] border border-line bg-surface-2 px-3 py-2.5 font-mono text-[11px] leading-[1.7] text-ink"
                >
                  <code>{prettyJson}</code>
                </pre>
              ) : (
                <RichText text={selected.output} />
              )
            ) : selected.thinking && !running && selected.finishReason !== "length" ? (
              <p className="font-mono text-[10px] leading-5 text-ink-faint">
                No final answer tokens were produced for this step.
              </p>
            ) : status === "starting" ? (
              <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.1em] text-ink-faint">
                <StatusDot tone="muted" pulse /> contacting llama-server…
              </div>
            ) : null}
            {running ? (
              <div className="mt-3 flex items-center gap-2 font-mono text-[9px] uppercase tracking-[0.12em] text-ink-faint">
                <StatusDot tone="moss" pulse /> streaming
              </div>
            ) : null}
            {!running && status === "stopped" ? (
              <div className="mt-3 font-mono text-[9px] uppercase tracking-[0.12em] text-ink-faint">run stopped</div>
            ) : null}
          </>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <span className="font-display text-[19px] text-ink">The bench is quiet.</span>
            <p className="max-w-[330px] text-[12px] leading-5 text-ink-muted">
              Write a prompt or pick the lab suite, then run it. Reasoning blocks open above the final answer.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
