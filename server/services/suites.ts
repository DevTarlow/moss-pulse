import fs from "node:fs";
import path from "node:path";
import type { Suite, SuiteStep, SuiteStepKind } from "../../shared/types.js";

const KINDS: SuiteStepKind[] = ["coding", "reasoning", "tool-call", "custom", "calibration"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function readNumber(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value < min || value > max) return undefined;
  return value;
}

function validateStep(raw: unknown, suiteId: string, index: number): { step: SuiteStep | null; error: string | null } {
  if (!isRecord(raw)) return { step: null, error: `Suite "${suiteId}" step ${index + 1} must be an object.` };
  const id = readString(raw.id, 80);
  const label = readString(raw.label, 120);
  const prompt = readString(raw.prompt, 20000);
  const kindRaw = readString(raw.kind, 40) ?? "custom";
  if (!id) return { step: null, error: `Suite "${suiteId}" step ${index + 1} is missing an id.` };
  if (!label) return { step: null, error: `Suite "${suiteId}" step "${id}" is missing a label.` };
  if (!prompt) return { step: null, error: `Suite "${suiteId}" step "${id}" is missing a prompt.` };
  if (!KINDS.includes(kindRaw as SuiteStepKind)) {
    return { step: null, error: `Suite "${suiteId}" step "${id}" has an unknown kind "${kindRaw}".` };
  }

  const step: SuiteStep = { id, label, prompt, kind: kindRaw as SuiteStepKind };
  const systemPrompt = readString(raw.systemPrompt, 8000);
  if (systemPrompt) step.systemPrompt = systemPrompt;
  const temperature = readNumber(raw.temperature, 0, 2);
  if (temperature !== undefined) step.temperature = temperature;
  const maxTokens = readNumber(raw.maxTokens, 1, 32768);
  if (maxTokens !== undefined) step.maxTokens = Math.round(maxTokens);
  const seed = readNumber(raw.seed, -1, 2_147_483_647);
  if (seed !== undefined) step.seed = Math.round(seed);
  if (typeof raw.cachePrompt === "boolean") step.cachePrompt = raw.cachePrompt;
  if (typeof raw.ignoreEos === "boolean") step.ignoreEos = raw.ignoreEos;
  const targetPromptTokens = readNumber(raw.targetPromptTokens, 64, 131072);
  if (targetPromptTokens !== undefined) step.targetPromptTokens = Math.round(targetPromptTokens);
  if (Array.isArray(raw.tools)) step.tools = raw.tools;
  if (isRecord(raw.expect)) step.expect = raw.expect;
  return { step, error: null };
}

export function validateSuite(raw: unknown, fileName: string): { suite: Suite | null; error: string | null } {
  if (!isRecord(raw)) return { suite: null, error: `${fileName} must contain a JSON object.` };
  const id = readString(raw.id, 80);
  const name = readString(raw.name, 120);
  const description = readString(raw.description, 500) ?? "";
  const version = readNumber(raw.version, 1, 1000) ?? 1;
  if (!id) return { suite: null, error: `${fileName} is missing an id.` };
  if (!name) return { suite: null, error: `${fileName} is missing a name.` };
  if (!Array.isArray(raw.steps)) return { suite: null, error: `${fileName} is missing a steps array.` };
  if (raw.steps.length < 3 || raw.steps.length > 5) {
    return { suite: null, error: `${fileName} must define 3 to 5 steps (found ${raw.steps.length}).` };
  }

  const steps: SuiteStep[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < raw.steps.length; index += 1) {
    const { step, error } = validateStep(raw.steps[index], id, index);
    if (error || !step) return { suite: null, error: error ?? `${fileName} has an invalid step.` };
    if (seen.has(step.id)) return { suite: null, error: `${fileName} has a duplicate step id "${step.id}".` };
    seen.add(step.id);
    steps.push(step);
  }

  const suite: Suite = { id, name, description, version: Math.round(version), steps };
  const systemPrompt = readString(raw.systemPrompt, 8000);
  if (systemPrompt) suite.systemPrompt = systemPrompt;
  return { suite, error: null };
}

export interface SuiteCatalog {
  suites: Suite[];
  warnings: string[];
}

export function loadSuites(dir: string): SuiteCatalog {
  const warnings: string[] = [];
  const suites: Suite[] = [];
  let entries: string[];
  try {
    entries = fs.readdirSync(dir).filter((entry) => entry.endsWith(".json"));
  } catch {
    return { suites, warnings: [`Suite directory not found: ${dir}`] };
  }

  for (const entry of entries.sort()) {
    const filePath = path.join(dir, entry);
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      const { suite, error } = validateSuite(raw, entry);
      if (suite) suites.push(suite);
      else if (error) warnings.push(error);
    } catch (error) {
      warnings.push(`${entry} could not be parsed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  suites.sort((a, b) => {
    if (a.id === "core-lab-v1") return -1;
    if (b.id === "core-lab-v1") return 1;
    return a.id.localeCompare(b.id);
  });
  return { suites, warnings };
}
