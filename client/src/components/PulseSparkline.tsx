import { useCallback, useEffect, useId, useMemo, useRef } from "react";

const VIEW_WIDTH = 1000;
const VIEW_HEIGHT = 200;
const SAMPLE_SECONDS = 0.25;

export interface PulseSparklineProps {
  samples: number[];
  baseline?: number[];
  running: boolean;
  height?: number;
}

function pointsFor(values: number[], domain: number, maxValue: number): string {
  return values
    .map((value, index) => {
      const x = ((index * SAMPLE_SECONDS) / domain) * VIEW_WIDTH;
      const y = VIEW_HEIGHT - (Math.min(value, maxValue) / maxValue) * (VIEW_HEIGHT - 10) - 5;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}

function maxOf(values: number[]): number {
  let max = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i] ?? 0;
    if (v > max) max = v;
  }
  return max;
}

export function PulseSparkline({ samples, baseline = [], running, height = 136 }: PulseSparklineProps) {
  const liveRef = useRef<SVGPolylineElement | null>(null);
  const areaRef = useRef<SVGPathElement | null>(null);
  const ghostRef = useRef<SVGPolylineElement | null>(null);
  const headRef = useRef<SVGCircleElement | null>(null);

  const summaryId = useId();
  const lastSampleAtRef = useRef(0);
  const reducedMotionRef = useRef(
    typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  const seriesStats = useMemo(() => {
    const plotted = samples.length === 1 ? [samples[0] ?? 0, samples[0] ?? 0] : samples;
    const ghostPlotted = baseline.length === 1 ? [baseline[0] ?? 0, baseline[0] ?? 0] : baseline;
    const ghostDuration =
      baseline.length > 0 ? Math.max(SAMPLE_SECONDS, (baseline.length - 1) * SAMPLE_SECONDS) : 0;
    const peakSample = maxOf(plotted);
    const peakGhost = maxOf(ghostPlotted);
    const maxValue = Math.max(10, peakSample, peakGhost) * 1.15;

    let summaryText = "No decode throughput samples captured yet.";
    if (samples.length > 0) {
      const latest = samples[samples.length - 1] ?? 0;
      const baselineLatest = baseline.length > 0 ? baseline[baseline.length - 1] ?? null : null;
      const basePart =
        baselineLatest !== null
          ? ` Pinned baseline ends at ${baselineLatest.toFixed(1)} tokens per second.`
          : "";
      summaryText = `${samples.length} samples recorded; latest ${latest.toFixed(1)} tokens per second, peak ${peakSample.toFixed(1)} tokens per second.${basePart}`;
    }

    return {
      samples,
      plotted,
      baseline,
      ghostPlotted,
      ghostDuration,
      maxValue,
      running,
      summaryText,
    };
  }, [samples, baseline, running]);

  const statsRef = useRef(seriesStats);

  useEffect(() => {
    statsRef.current = seriesStats;
  }, [seriesStats]);

  useEffect(() => {
    lastSampleAtRef.current = performance.now();
  }, [samples.length]);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionRef.current = media.matches;
    const onChange = (event: MediaQueryListEvent) => {
      reducedMotionRef.current = event.matches;
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const draw = useCallback((): void => {
    const {
      samples: values,
      plotted,
      baseline: ghost,
      ghostPlotted,
      ghostDuration,
      maxValue,
      running: isRunning,
    } = statsRef.current;

    const now = performance.now();
    const extrapolation =
      isRunning && !reducedMotionRef.current && values.length > 0
        ? Math.min(SAMPLE_SECONDS, (now - lastSampleAtRef.current) / 1000)
        : 0;

    const liveDuration =
      values.length > 0
        ? values.length === 1
          ? SAMPLE_SECONDS
          : (values.length - 1) * SAMPLE_SECONDS + extrapolation
        : 0;
    const domain = Math.max(5, liveDuration, ghostDuration);

    const livePoints = pointsFor(plotted, domain, maxValue);
    const headTime = liveDuration;
    const headX = (headTime / domain) * VIEW_WIDTH;
    const lastValue = values.length > 0 ? values[values.length - 1] ?? 0 : 0;
    const headY = VIEW_HEIGHT - (Math.min(lastValue, maxValue) / maxValue) * (VIEW_HEIGHT - 10) - 5;

    const showLiveLine = values.length >= 2 || (values.length === 1 && isRunning);
    const live = showLiveLine ? `${livePoints} ${headX.toFixed(2)},${headY.toFixed(2)}` : "";
    liveRef.current?.setAttribute("points", live);

    areaRef.current?.setAttribute(
      "d",
      showLiveLine
        ? `M 0,${VIEW_HEIGHT} L ${livePoints.replace(/ /g, " L ")} L ${headX.toFixed(2)},${VIEW_HEIGHT} Z`
        : "",
    );

    ghostRef.current?.setAttribute("points", ghost.length > 0 ? pointsFor(ghostPlotted, domain, maxValue) : "");

    if (headRef.current) {
      headRef.current.setAttribute("cx", headX.toFixed(2));
      headRef.current.setAttribute("cy", headY.toFixed(2));
      headRef.current.setAttribute("opacity", showLiveLine ? "1" : "0");
    }
  }, []);

  useEffect(() => {
    statsRef.current = seriesStats;
    draw();
  }, [draw, seriesStats]);

  useEffect(() => {
    if (!running || reducedMotionRef.current) return;

    let frame = 0;
    let active = true;

    const tick = (): void => {
      if (!active || document.hidden) {
        frame = 0;
        return;
      }
      draw();
      frame = window.requestAnimationFrame(tick);
    };

    const onVisibilityChange = (): void => {
      if (!active) return;
      if (document.hidden) {
        if (frame) {
          window.cancelAnimationFrame(frame);
          frame = 0;
        }
      } else if (!frame) {
        draw();
        frame = window.requestAnimationFrame(tick);
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    if (!document.hidden) {
      frame = window.requestAnimationFrame(tick);
    }

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [draw, running]);

  return (
    <div className="relative h-full w-full" style={height === undefined ? undefined : { height }}>
      <svg
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        preserveAspectRatio="none"
        className="h-full w-full"
        role="img"
        aria-label="Live decode tokens per second over time"
        aria-describedby={summaryId}
      >
        <defs>
          <linearGradient id="pulse-gradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--color-moss)" stopOpacity="0.2" />
            <stop offset="100%" stopColor="var(--color-moss)" stopOpacity="0.01" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((fraction) => (
          <line
            key={fraction}
            x1={0}
            x2={VIEW_WIDTH}
            y1={VIEW_HEIGHT * fraction}
            y2={VIEW_HEIGHT * fraction}
            stroke="var(--color-line-soft)"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <path ref={areaRef} fill="url(#pulse-gradient)" d="" />
        <polyline
          ref={ghostRef}
          fill="none"
          stroke="var(--color-ink-muted)"
          strokeOpacity={0.45}
          strokeWidth={1.2}
          strokeDasharray="3 4"
          vectorEffect="non-scaling-stroke"
          points=""
        />
        <polyline
          ref={liveRef}
          fill="none"
          stroke="var(--color-moss)"
          strokeWidth={1.6}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
          points=""
        />
        <circle
          ref={headRef}
          r={2.6}
          fill="var(--color-moss)"
          opacity={0}
          className={running ? "animate-pulse-soft" : undefined}
        />
      </svg>
      <p id={summaryId} className="visually-hidden">
        {seriesStats.summaryText}
      </p>
    </div>
  );
}