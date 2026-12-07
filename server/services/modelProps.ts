import path from "node:path";
import type { ChatTemplateInfo, ModelInfo, ModelProps } from "../../shared/types.js";
import { HttpError } from "./httpError.js";
import { assertAllowedBaseUrl, isLoopbackUrl } from "./url.js";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function readPositiveInt(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.round(parsed);
}

const QUANT_PATTERN = /(?:^|[._\-/])((?:IQ|Q)\d+(?:_[A-Z0-9]+)*|BF16|F16|F32)(?=$|[._\-/])/i;

export function deriveQuant(fileName: string | null | undefined): string | null {
  if (!fileName) return null;
  const match = QUANT_PATTERN.exec(fileName);
  const value = match?.[1];
  return value ? value.toUpperCase() : null;
}

export function detectTemplateFamily(template: string | null | undefined): string | null {
  if (!template) return null;
  const value = template.toLowerCase();
  if (value.includes("<|im_start|>")) return "chatml";
  if (value.includes("<|start_header_id|>") || value.includes("<|eot_id|>") || value.includes("<|begin_of_text|>")) {
    return "llama3";
  }
  if (value.includes("[inst]")) return "mistral";
  if (value.includes("<start_of_turn>")) return "gemma";
  if (value.includes("<|user|>") || value.includes("<|assistant|>")) return "deepseek";
  if (value.includes("### instruction:")) return "alpaca";
  return "custom";
}

function describeTemplate(template: string | null, caps: JsonRecord | null): ChatTemplateInfo {
  if (!template) return { present: false, family: null, supportsTools: false };
  return {
    present: true,
    family: detectTemplateFamily(template),
    supportsTools: caps?.supports_tools === true || (/tools/i.test(template) && /tool_call/i.test(template)),
  };
}

function basenameWithoutGguf(filePath: string | null): string | null {
  if (!filePath) return null;
  const base = path.basename(filePath).replace(/\.gguf$/i, "").trim();
  return base || null;
}

function usefulAlias(alias: string | null): string | null {
  if (!alias) return null;
  const normalized = alias.trim();
  if (!normalized) return null;
  if (/^(unknown|default|none|n\/a)$/i.test(normalized)) return null;
  return normalized;
}

export function parseModelInfo(propsPayload: unknown, modelsPayload: unknown): ModelInfo | null {
  const props = isRecord(propsPayload) ? propsPayload : null;
  const models = isRecord(modelsPayload) ? modelsPayload : null;
  const data = Array.isArray(models?.data) ? models.data : [];
  const firstModel = data.map((entry) => (isRecord(entry) ? entry : null)).find((entry) => entry !== null) ?? null;
  const modelId = readString(firstModel?.id);

  const modelPath = readString(props?.model_path);
  const rawAlias = usefulAlias(readString(props?.model_alias));
  const aliasName = rawAlias
    ? rawAlias.includes("/") || rawAlias.includes("\\") || /\.gguf$/i.test(rawAlias)
      ? basenameWithoutGguf(rawAlias)
      : rawAlias
    : null;
  const generationSettings = isRecord(props?.default_generation_settings) ? props.default_generation_settings : null;
  const templateCaps = isRecord(props?.chat_template_caps) ? props.chat_template_caps : null;
  const modelMeta = isRecord(firstModel?.meta) ? firstModel.meta : null;
  const nCtx =
    readPositiveInt(props?.n_ctx) ??
    readPositiveInt(generationSettings?.n_ctx) ??
    readPositiveInt(modelMeta?.n_ctx) ??
    null;
  const chatTemplate = readString(props?.chat_template);
  const ftType = readString(props?.model_ftype) ?? readString(modelMeta?.ftype);

  const name = aliasName ?? basenameWithoutGguf(modelPath) ?? modelId ?? null;
  if (!name) return null;

  const totalSlots = readPositiveInt(props?.total_slots);
  const nParams = readPositiveInt(modelMeta?.n_params);
  const modelSizeBytes = readPositiveInt(modelMeta?.size);

  return {
    id: modelId ?? rawAlias ?? basenameWithoutGguf(modelPath),
    name,
    path: modelPath,
    quant: deriveQuant(modelPath) ?? deriveQuant(rawAlias) ?? deriveQuant(ftType),
    nCtx,
    chatTemplate: describeTemplate(chatTemplate, templateCaps),
    ...(totalSlots !== null ? { totalSlots } : {}),
    ...(nParams !== null ? { nParams } : {}),
    ...(modelSizeBytes !== null ? { modelSizeBytes } : {}),
    ...(props
      ? {
          endpoints: {
            props: true,
            slots: props.endpoint_slots === true,
            metrics: props.endpoint_metrics === true,
          },
        }
      : {}),
  };
}

interface ProbeResult {
  ok: boolean;
  data: unknown;
  error: string | null;
  latencyMs: number;
}

async function fetchJson(url: string, timeoutMs: number): Promise<ProbeResult> {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - started;
    if (!response.ok) {
      return { ok: false, data: null, error: `${url} returned HTTP ${response.status}`, latencyMs };
    }
    const data: unknown = await response.json();
    return { ok: true, data, error: null, latencyMs };
  } catch (error) {
    const latencyMs = Date.now() - started;
    return { ok: false, data: null, error: describeFetchError(error, url), latencyMs };
  }
}

function describeFetchError(error: unknown, url: string): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError") return `${url} timed out — is llama-server responding?`;
    const cause = (error as Error & { cause?: unknown }).cause;
    if (cause instanceof Error && "code" in cause) {
      const code = String((cause as { code?: unknown }).code);
      if (code === "ECONNREFUSED") return `${url} refused the connection — is llama-server running?`;
      if (code === "ECONNRESET") return `${url} reset the connection.`;
    }
    if ((error as Error & { code?: unknown }).code === "ECONNREFUSED") {
      return `${url} refused the connection — is llama-server running?`;
    }
    return error.message;
  }
  return `Could not reach ${url}.`;
}

export interface ModelPropsOptions {
  allowRemote: boolean;
  timeoutMs?: number;
}

export class ModelPropsService {
  private readonly timeoutMs: number;

  constructor(private readonly options: ModelPropsOptions) {
    this.timeoutMs = options.timeoutMs ?? 3000;
  }

  async probe(rawBaseUrl: string, signal?: AbortSignal): Promise<ModelProps> {
    let baseUrl: string;
    try {
      baseUrl = assertAllowedBaseUrl(rawBaseUrl, this.options.allowRemote);
    } catch (error) {
      throw new HttpError(400, "invalid_base_url", error instanceof Error ? error.message : "Invalid URL.");
    }

    const started = Date.now();
    const [propsResult, modelsResult] = await Promise.all([
      fetchJson(`${baseUrl}/props`, this.timeoutMs),
      fetchJson(`${baseUrl}/v1/models`, this.timeoutMs),
    ]);
    if (signal?.aborted) throw new HttpError(499, "aborted", "Request aborted.");

    const warnings: string[] = [];
    if (!propsResult.ok) warnings.push(`/props unavailable: ${propsResult.error ?? "unknown error"}`);
    if (!modelsResult.ok) warnings.push(`/v1/models unavailable: ${modelsResult.error ?? "unknown error"}`);

    const model = parseModelInfo(propsResult.data, modelsResult.data);
    const availableCount = Number(propsResult.ok) + Number(modelsResult.ok);
    const status = availableCount === 2 ? "online" : availableCount === 1 ? "degraded" : "offline";
    const error =
      status === "online"
        ? null
        : [propsResult.error, modelsResult.error].filter((value): value is string => Boolean(value)).join(" · ");

    return {
      baseUrl,
      hostLocality: isLoopbackUrl(baseUrl) ? "local" : "remote",
      status,
      latencyMs: Date.now() - started,
      checkedAt: new Date().toISOString(),
      model,
      error,
      warnings,
    };
  }

  async resolveModel(rawBaseUrl: string, signal?: AbortSignal): Promise<{ baseUrl: string; props: ModelProps; model: ModelInfo }> {
    const props = await this.probe(rawBaseUrl, signal);
    if (props.status === "offline") {
      throw new HttpError(502, "llama_offline", props.error || "llama-server is offline.");
    }
    if (!props.model) {
      throw new HttpError(502, "llama_model_unavailable", "llama-server responded but did not report a model.");
    }
    return { baseUrl: props.baseUrl, props, model: props.model };
  }
}
