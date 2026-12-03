import type { RunRow, StepMetrics } from "@shared/types";
import {
  formatDateTime,
  formatElapsed,
  formatNumber,
  formatTps,
  formatTtft,
  formatTokens,
} from "../lib/format";
import { PinIcon } from "./Icons";
import { PulseSparkline } from "./PulseSparkline";
import { IconButton, StatusDot } from "./ui";

interface PulsePaneProps {
  metrics: StepMetrics | null;
  samples: number[];
  baselineSamples: number[];
  baselineRun: RunRow | null;
  peaks: { vramMb: number | null; powerW: number | null; tempC: number | null } | null;
  compareEnabled: boolean;
  running: boolean;
  stepLabel: string | null;
  onUnpinBaseline: () => void;
}

function Readout({
  label,
  value,
  unit,
  detail,
}: {
  label: string;
  value: string;
  unit?: string;
  detail?: string;
}) {
  return (
    <div className="min-w-0 bg-surface px-3.5 py-3">
      <div className="eyebrow text-[9px]">{label}</div>
      <div className="mt-1 flex items-baseline gap-1.5">
        <span className="truncate font-mono text-[18px] leading-none tabular-nums text-ink">{value}</span>
        {unit ? <span className="font-mono text-[10px] text-ink-muted">{unit}</span> : null}
      </div>
      {detail ? <div className="mt-1.5 truncate font-mono text-[9.5px] text-ink-faint">{detail}</div> : null}
    </div>
  );
}

export function PulsePane({
  metrics,
  samples,
  baselineSamples,
  baselineRun,
  peaks,
  compareEnabled,
  running,
  stepLabel,
  onUnpinBaseline,
}: PulsePaneProps) {
  const thinking = metrics?.thinkingTokens ?? 0;
  const output = metrics?.outputTokens ?? 0;
  const ghostVisible = compareEnabled && baselineSamples.length > 0;
  const hasPeaks =
    peaks !== null && (peaks.vramMb !== null || peaks.powerW !== null || peaks.tempC !== null);
  const sampleWindow =
    samples.length > 1
      ? `${((samples.length - 1) * 0.25).toFixed(1)} s`
      : samples.length === 1
        ? "0.25 s"
        : null;

  return (
    <section className="flex min-h-0 flex-col justify-between gap-4 overflow-y-auto px-5 py-5 sm:px-6">
      <div className="flex shrink-0 items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <StatusDot tone={running ? "moss" : "line"} pulse={running} />
          <span className="eyebrow">Live throughput</span>
        </div>
        <span className="truncate font-mono text-[9px] uppercase tracking-[0.12em] text-ink-faint">
          {stepLabel ?? "no run yet"}
        </span>
      </div>

      <div className="shrink-0">
        <div className="eyebrow">Decode · tg</div>
        <div className="mt-1.5 flex items-baseline gap-2">
          <span className="font-mono text-[46px] leading-none tracking-[-0.03em] tabular-nums text-ink">
            {formatTps(metrics?.decodeTps)}
          </span>
          <span className="font-mono text-[12px] text-ink-muted">tok/s</span>
        </div>
      </div>

      <div className="grid shrink-0 grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-line bg-line">
        <Readout label="Prompt eval · pp" value={formatTps(metrics?.promptTps)} unit="tok/s" />
        <Readout label="TTFT" value={formatTtft(metrics?.ttftMs)} unit="s" />
        <Readout
          label="Total tokens"
          value={formatTokens(metrics?.totalTokens ?? null)}
          detail={`${formatTokens(thinking)} think · ${formatTokens(output)} out`}
        />
        <Readout
          label="Elapsed"
          value={metrics && metrics.elapsedMs > 0 ? formatElapsed(metrics.elapsedMs) : "—"}
        />
      </div>

      <div className="card flex max-h-[280px] min-h-[190px] flex-1 flex-col px-4 pb-3 pt-3.5">
        <div className="flex shrink-0 items-center justify-between gap-2">
          <span className="eyebrow">Pulse</span>
          <div className="flex items-center gap-3 font-mono text-[9px] uppercase tracking-[0.1em] text-ink-faint">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-[2px] w-4 rounded-full bg-moss" /> live
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-[2px] w-4 border-t border-dashed border-ink-muted/60" />
              baseline
            </span>
          </div>
        </div>
        <div className="relative mt-2 min-h-0 flex-1">
          <PulseSparkline
            samples={samples}
            baseline={ghostVisible ? baselineSamples : []}
            running={running}
          />
          {samples.length < 2 && !running ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-ink-faint">
                {samples.length === 1 ? "short run · single sample" : "no pulse samples yet"}
              </span>
            </div>
          ) : null}
        </div>
        <div className="mt-1 flex shrink-0 items-center justify-between font-mono text-[9px] text-ink-faint">
          <span>0 s</span>
          <span>{sampleWindow ? `${sampleWindow} sample window` : "awaiting tokens"}</span>
          <span>auto scale</span>
        </div>
      </div>

      <div className="card shrink-0 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="eyebrow text-[9px]">Peak envelope</span>
          <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-ink-faint">
            {peaks ? "run maxima" : "no samples"}
          </span>
        </div>
        {hasPeaks ? (
          <div className="mt-2 grid grid-cols-3 gap-3">
            {[
              { label: "VRAM", value: peaks?.vramMb !== null && peaks?.vramMb !== undefined ? `${formatNumber(peaks.vramMb)} MB` : "—" },
              { label: "Power", value: peaks?.powerW !== null && peaks?.powerW !== undefined ? `${formatNumber(peaks.powerW)} W` : "—" },
              { label: "Temp", value: peaks?.tempC !== null && peaks?.tempC !== undefined ? `${formatNumber(peaks.tempC)} °C` : "—" },
            ].map((item) => (
              <div key={item.label} className="min-w-0">
                <div className="eyebrow text-[9px] text-ink-faint">{item.label}</div>
                <div className="mt-0.5 truncate font-mono text-[13px] tabular-nums text-ink">{item.value}</div>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-2 font-mono text-[9.5px] leading-4 text-ink-faint">
            No GPU peak data captured — CPU-only or telemetry unavailable.
          </p>
        )}
      </div>

      <div className="shrink-0">
        {baselineRun ? (
          <div className="flex items-center gap-2 rounded-[8px] border border-line bg-surface px-3 py-2.5">
            <PinIcon className="h-3.5 w-3.5 shrink-0 text-moss" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-[10px] text-ink">
                Baseline · {baselineRun.promptLabel} · {formatTps(baselineRun.decodeTps)} tok/s
              </div>
              <div className="truncate font-mono text-[9px] text-ink-faint">
                {baselineRun.suiteName} · {formatDateTime(baselineRun.createdAt)} ·{" "}
                {ghostVisible ? "overlay on" : "overlay hidden"}
              </div>
            </div>
            <IconButton label="Unpin baseline" onClick={onUnpinBaseline}>
              <span className="font-mono text-[9px] uppercase tracking-[0.08em]">clear</span>
            </IconButton>
          </div>
        ) : (
          <p className="rounded-[8px] border border-dashed border-line px-3 py-2.5 font-mono text-[9.5px] leading-4 text-ink-faint">
            Pin a run in the history drawer to overlay a ghost baseline on the pulse.
          </p>
        )}
      </div>
    </section>
  );
}
