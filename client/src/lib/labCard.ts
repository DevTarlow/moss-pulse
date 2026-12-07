import type { RunMode, RunRow, RunSummary, StepMetrics } from "@shared/types";
import { formatDateLong, formatTps, formatTtft, formatTokens, slugify, timestampForFile } from "./format";

export interface LabCardStep {
  label: string;
  kind: string;
  metrics: StepMetrics;
}

export interface LabCardData {
  mode: RunMode;
  suiteName: string;
  createdAt: string;
  modelName: string | null;
  quant: string | null;
  ctxSize: number | null;
  gpuName: string | null;
  metrics: StepMetrics;
  steps: LabCardStep[];
  samples: number[];
  peaks: {
    vramMb: number | null;
    powerW: number | null;
    tempC: number | null;
  };
}

function emptyMetrics(): StepMetrics {
  return {
    ttftMs: null,
    promptTps: null,
    decodeTps: null,
    promptMs: null,
    predictedMs: null,
    promptTokens: null,
    thinkingTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    elapsedMs: 0,
  };
}

function downsampleSamples(values: number[], max = 300): number[] {
  if (values.length <= max) return values;
  const bucketSize = values.length / max;
  const result: number[] = [];
  for (let index = 0; index < max; index += 1) {
    const start = Math.floor(index * bucketSize);
    const end = Math.max(start + 1, Math.floor((index + 1) * bucketSize));
    let sum = 0;
    let count = 0;
    for (let cursor = start; cursor < end && cursor < values.length; cursor += 1) {
      const value = values[cursor];
      if (value === undefined) continue;
      sum += value;
      count += 1;
    }
    result.push(count > 0 ? Math.round((sum / count) * 100) / 100 : 0);
  }
  return result;
}

export function labCardFromSummary(summary: RunSummary): LabCardData {
  const combinedSamples = summary.steps.flatMap((step) => step.sparkline);
  return {
    mode: summary.mode,
    suiteName: summary.suiteName,
    createdAt: summary.completedAt,
    modelName: summary.model?.name ?? null,
    quant: summary.model?.quant ?? null,
    ctxSize: summary.model?.nCtx ?? null,
    gpuName: summary.peaks.gpuName,
    metrics: summary.metrics,
    steps: summary.steps.map((step) => ({ label: step.label, kind: step.kind, metrics: step.metrics })),
    samples: downsampleSamples(combinedSamples, 300),
    peaks: {
      vramMb: summary.peaks.vramMb,
      powerW: summary.peaks.powerW,
      tempC: summary.peaks.tempC,
    },
  };
}

export function labCardFromRunRow(row: RunRow): LabCardData {
  const metrics: StepMetrics = {
    ...emptyMetrics(),
    ttftMs: row.ttftMs,
    promptTps: row.promptTps,
    decodeTps: row.decodeTps,
    tpotMs: row.tpotMs ?? null,
    itlP95Ms: row.itlP95Ms ?? null,
    cachedPromptTokens: row.cachedTokens ?? null,
    thinkingTokens: row.thinkingTokens ?? 0,
    outputTokens: row.outputTokens ?? 0,
    totalTokens: (row.thinkingTokens ?? 0) + (row.outputTokens ?? 0),
  };
  return {
    mode: row.runMode ?? (row.suiteName === "single" ? "single" : "suite"),
    suiteName: row.suiteName,
    createdAt: row.createdAt,
    modelName: row.modelName,
    quant: row.quant,
    ctxSize: row.ctxSize,
    gpuName: row.gpuName,
    metrics,
    steps: [{ label: row.promptLabel, kind: row.suiteName === "single" ? "custom" : "suite", metrics }],
    samples: row.sparkline,
    peaks: { vramMb: row.peakVramMb, powerW: row.peakPowerW, tempC: row.peakTempC },
  };
}

function suiteLabel(data: LabCardData): string {
  return data.mode === "single" ? "Single prompt" : data.suiteName;
}

function modelLine(data: LabCardData): string {
  const parts = [data.modelName ?? "unknown model"];
  if (data.quant) parts.push(data.quant);
  if (data.ctxSize) parts.push(`ctx ${data.ctxSize.toLocaleString("en-US")}`);
  if (data.gpuName) parts.push(data.gpuName);
  return parts.join(" · ");
}

function peakLine(data: LabCardData): string {
  const parts: string[] = [];
  if (data.peaks.vramMb !== null) parts.push(`Peak VRAM ${data.peaks.vramMb.toLocaleString("en-US")} MB`);
  if (data.peaks.powerW !== null) parts.push(`Peak power ${data.peaks.powerW.toFixed(0)} W`);
  if (data.peaks.tempC !== null) parts.push(`Peak temp ${data.peaks.tempC.toFixed(0)} °C`);
  return parts.join(" · ");
}

export function buildLabCardMarkdown(data: LabCardData): string {
  const rows = data.steps.map((step) => {
    const metrics = step.metrics;
    return `| ${step.label.replace(/\|/g, "\\|")} | ${formatTps(metrics.promptTps)} | ${formatTps(metrics.decodeTps)} | ${formatTtft(metrics.ttftMs)} | ${formatTokens(metrics.thinkingTokens)} | ${formatTokens(metrics.outputTokens)} |`;
  });
  const total = data.metrics;
  const lines = [
    "### Moss Pulse — Lab Card",
    "",
    `**${suiteLabel(data)}** · ${formatDateLong(data.createdAt)}`,
    "",
    `\`${modelLine(data)}\``,
    "",
    "| Step | Prompt eval tok/s | Decode tok/s | TTFT s | Thinking | Output |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...rows,
    `| **Total** | ${formatTps(total.promptTps)} avg | ${formatTps(total.decodeTps)} avg | ${formatTtft(total.ttftMs)} avg | ${formatTokens(total.thinkingTokens)} | ${formatTokens(total.outputTokens)} |`,
    "",
  ];
  const peaks = peakLine(data);
  if (peaks) lines.push(peaks, "");
  const latencyDetails: string[] = [];
  if (total.tpotMs !== null && total.tpotMs !== undefined) {
    latencyDetails.push(`TPOT ${total.tpotMs.toFixed(2)} ms/tok`);
  }
  if (total.itlP95Ms !== null && total.itlP95Ms !== undefined) {
    latencyDetails.push(`ITL p95 ${total.itlP95Ms.toFixed(2)} ms`);
  }
  if (total.cachedPromptTokens !== null && total.cachedPromptTokens !== undefined && total.cachedPromptTokens > 0) {
    latencyDetails.push(`Cached prompt ${total.cachedPromptTokens} tok`);
  }
  if (latencyDetails.length > 0) lines.push(latencyDetails.join(" · "), "");
  lines.push("_Exported from Moss Pulse · mossaistudio.com/lab/_", "");
  return lines.join("\n");
}

const CARD_WIDTH = 1200;
const CARD_SCALE = 2;

function fitText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (context.measureText(text).width <= maxWidth) return text;
  let clipped = text;
  while (clipped.length > 1 && context.measureText(`${clipped}…`).width > maxWidth) {
    clipped = clipped.slice(0, -1);
  }
  return `${clipped}…`;
}

function drawSparkline(
  context: CanvasRenderingContext2D,
  samples: number[],
  left: number,
  top: number,
  width: number,
  height: number,
): void {
  context.strokeStyle = "#e2e0d8";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(left, top + height);
  context.lineTo(left + width, top + height);
  context.stroke();

  if (samples.length < 2) {
    context.fillStyle = "#8b8f88";
    context.font = '400 12px "JetBrains Mono Variable", "JetBrains Mono", monospace';
    context.textAlign = "left";
    context.fillText("No throughput samples captured", left, top + height - 10);
    return;
  }

  const maxValue = Math.max(1, ...samples) * 1.12;
  const xFor = (index: number) => left + (index / (samples.length - 1)) * width;
  const yFor = (value: number) => top + height - (Math.min(value, maxValue) / maxValue) * height;

  const gradient = context.createLinearGradient(0, top, 0, top + height);
  gradient.addColorStop(0, "rgba(59, 110, 82, 0.20)");
  gradient.addColorStop(1, "rgba(59, 110, 82, 0.02)");
  context.beginPath();
  context.moveTo(xFor(0), top + height);
  samples.forEach((sample, index) => context.lineTo(xFor(index), yFor(sample)));
  context.lineTo(xFor(samples.length - 1), top + height);
  context.closePath();
  context.fillStyle = gradient;
  context.fill();

  context.beginPath();
  samples.forEach((sample, index) => {
    const x = xFor(index);
    const y = yFor(sample);
    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  });
  context.strokeStyle = "#3b6e52";
  context.lineWidth = 1.8;
  context.lineJoin = "round";
  context.stroke();
}

export async function renderLabCardPng(data: LabCardData): Promise<Blob> {
  await document.fonts.ready;
  const rowCount = Math.min(data.steps.length, 5);
  const headerY = 440;
  const rowHeight = 24;
  const firstRow = headerY + 36;
  const totalY = firstRow + rowCount * rowHeight + 6;
  const cardHeight = Math.max(624, totalY + 118);

  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH * CARD_SCALE;
  canvas.height = cardHeight * CARD_SCALE;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas rendering is unavailable.");
  context.scale(CARD_SCALE, CARD_SCALE);

  const serif = (size: number, weight = 600) => `${weight} ${size}px "Playfair Display", Georgia, serif`;
  const mono = (size: number, weight = 500) => `${weight} ${size}px "JetBrains Mono Variable", "JetBrains Mono", monospace`;
  const sans = (size: number, weight = 400) => `${weight} ${size}px "Inter Variable", "Inter", sans-serif`;

  context.fillStyle = "#fdfbf7";
  context.fillRect(0, 0, CARD_WIDTH, cardHeight);

  context.strokeStyle = "#e2e0d8";
  context.lineWidth = 1;
  context.strokeRect(24.5, 24.5, CARD_WIDTH - 49, cardHeight - 49);

  const left = 64;
  const right = CARD_WIDTH - 64;

  context.textAlign = "left";
  context.fillStyle = "#181a18";
  context.font = serif(44, 600);
  context.fillText("Moss Pulse", left, 96);

  context.fillStyle = "#5c615b";
  context.font = mono(11, 500);
  try {
    context.letterSpacing = "2px";
  } catch {
    // letterSpacing is not supported everywhere; spacing is cosmetic.
  }
  context.textAlign = "right";
  context.fillText("LAB CARD", right, 92);
  context.letterSpacing = "0px";

  context.strokeStyle = "#e2e0d8";
  context.beginPath();
  context.moveTo(left, 118);
  context.lineTo(right, 118);
  context.stroke();

  context.textAlign = "left";
  context.font = mono(12.5, 400);
  context.fillStyle = "#5c615b";
  context.fillText(`${formatDateLong(data.createdAt)}  ·  ${suiteLabel(data)}`, left, 146);

  context.font = sans(18, 400);
  context.fillStyle = "#181a18";
  context.fillText(fitText(context, modelLine(data), right - left), left, 178);

  const heroColumns = [
    { label: "Decode · tg", value: formatTps(data.metrics.decodeTps), unit: "tok/s" },
    { label: "Prompt eval · pp", value: formatTps(data.metrics.promptTps), unit: "tok/s" },
    { label: "TTFT", value: formatTtft(data.metrics.ttftMs), unit: "s" },
    { label: "Tokens", value: formatTokens(data.metrics.totalTokens), unit: "total" },
  ];
  const heroWidth = (right - left) / heroColumns.length;
  heroColumns.forEach((column, index) => {
    const x = left + index * heroWidth;
    context.fillStyle = "#5c615b";
    context.font = mono(10, 500);
    context.fillText(column.label.toUpperCase(), x, 222);
    context.fillStyle = "#181a18";
    context.font = mono(34, 500);
    const width = context.measureText(column.value).width;
    context.fillText(column.value, x, 258);
    context.fillStyle = "#5c615b";
    context.font = mono(11, 400);
    context.fillText(column.unit, x + width + 8, 258);
  });

  drawSparkline(context, data.samples, left, 300, right - left, 100);

  context.fillStyle = "#5c615b";
  context.font = mono(10, 500);
  const columnRight = [right - 470, right - 370, right - 270, right - 170, right - 70];
  const headers = ["PROMPT EVAL", "DECODE", "TTFT", "THINKING", "OUTPUT"];
  context.fillText("STEP", left, headerY);
  headers.forEach((header, index) => {
    context.textAlign = "right";
    context.fillText(header, columnRight[index] ?? right, headerY);
  });
  context.textAlign = "left";

  context.strokeStyle = "#e2e0d8";
  context.beginPath();
  context.moveTo(left, headerY + 10);
  context.lineTo(right, headerY + 10);
  context.stroke();

  data.steps.slice(0, rowCount).forEach((step, index) => {
    const y = firstRow + index * rowHeight;
    context.fillStyle = "#181a18";
    context.font = sans(12.5, 400);
    context.fillText(fitText(context, step.label, 300), left, y);
    context.font = mono(11.5, 400);
    const values = [
      formatTps(step.metrics.promptTps),
      formatTps(step.metrics.decodeTps),
      formatTtft(step.metrics.ttftMs),
      formatTokens(step.metrics.thinkingTokens),
      formatTokens(step.metrics.outputTokens),
    ];
    values.forEach((value, columnIndex) => {
      context.textAlign = "right";
      context.fillText(value, columnRight[columnIndex] ?? right, y);
    });
    context.textAlign = "left";
  });

  context.strokeStyle = "#e2e0d8";
  context.beginPath();
  context.moveTo(left, totalY - 14);
  context.lineTo(right, totalY - 14);
  context.stroke();
  context.fillStyle = "#3b6e52";
  context.font = sans(12.5, 600);
  context.fillText("Total", left, totalY);
  context.font = mono(11.5, 500);
  const totals = [
    `${formatTps(data.metrics.promptTps)} avg`,
    `${formatTps(data.metrics.decodeTps)} avg`,
    `${formatTtft(data.metrics.ttftMs)} avg`,
    formatTokens(data.metrics.thinkingTokens),
    formatTokens(data.metrics.outputTokens),
  ];
  totals.forEach((value, columnIndex) => {
    context.textAlign = "right";
    context.fillText(value, columnRight[columnIndex] ?? right, totalY);
  });
  context.textAlign = "left";

  const peaks = peakLine(data);
  if (peaks) {
    context.fillStyle = "#5c615b";
    context.font = mono(11, 400);
    context.fillText(fitText(context, peaks, right - left), left, totalY + 30);
  }

  context.strokeStyle = "#e2e0d8";
  context.beginPath();
  context.moveTo(left, cardHeight - 70);
  context.lineTo(right, cardHeight - 70);
  context.stroke();

  context.fillStyle = "#5c615b";
  context.font = mono(10, 400);
  context.fillText("moss.aistudio.com/lab  ·  local llama.cpp bench", left, cardHeight - 44);
  context.textAlign = "right";
  context.fillText("MOSS PULSE", right, cardHeight - 44);
  context.textAlign = "left";

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("The lab card PNG could not be generated.");
  return blob;
}

export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  try {
    const copied = document.execCommand("copy");
    if (!copied) throw new Error("Clipboard copy was blocked.");
  } finally {
    textarea.remove();
  }
}

export async function downloadLabCard(data: LabCardData): Promise<string> {
  const blob = await renderLabCardPng(data);
  const fileName = `moss-pulse-lab-${slugify(data.suiteName)}-${timestampForFile(data.createdAt)}.png`;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  return fileName;
}
