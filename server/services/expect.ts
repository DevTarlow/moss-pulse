import type { StepValidationResult } from "../../shared/types.js";

const FENCE_RE = /```([A-Za-z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)```/g;

function matchesLanguage(tag: string, expected: string): boolean {
  const actual = tag.trim().toLowerCase();
  const target = expected.trim().toLowerCase();
  if (!actual) return false;
  if (actual === target) return true;
  if (target === "python" && actual === "py") return true;
  if (target === "javascript" && actual === "js") return true;
  if (target === "typescript" && actual === "ts") return true;
  return false;
}

function normalizeAssignmentLine(line: string): string {
  return line
    .trim()
    .replace(/[`*]/g, "")
    .replace(/\s*;\s*/g, "; ")
    .replace(/\s*=\s*/g, "=")
    .replace(/\s*\/\s*/g, "/")
    .replace(/\.$/, "")
    .toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateToolCallSpec(
  parsed: Record<string, unknown>,
  spec: Record<string, unknown>,
): StepValidationResult | null {
  if (typeof spec.name === "string" && parsed.name !== spec.name) {
    return {
      passed: false,
      label: "wrong tool name",
      detail: `Expected tool "${spec.name}", got "${String(parsed.name ?? "")}".`,
    };
  }
  const args = isRecord(parsed.arguments) ? parsed.arguments : null;
  if (!args) {
    return {
      passed: false,
      label: "missing arguments",
      detail: "Tool call JSON is missing an `arguments` object.",
    };
  }
  if (Array.isArray(spec.requiredArgs)) {
    for (const key of spec.requiredArgs) {
      if (typeof key !== "string") continue;
      const val = args[key];
      const missing =
        val === undefined ||
        val === null ||
        (typeof val === "string" && !val.trim()) ||
        (Array.isArray(val) && val.length === 0);
      if (missing) {
        return {
          passed: false,
          label: "missing tool field",
          detail: `Tool arguments missing required field "${key}".`,
        };
      }
    }
  }
  if (isRecord(spec.exactArgs)) {
    for (const [key, expected] of Object.entries(spec.exactArgs)) {
      const actual = args[key];
      if (typeof expected === "string" && typeof actual === "string") {
        if (!actual.toLowerCase().includes(expected.toLowerCase())) {
          return {
            passed: false,
            label: "invalid tool args",
            detail: `Expected "${key}" to match "${expected}", got "${actual}".`,
          };
        }
      } else if (actual !== expected) {
        return {
          passed: false,
          label: "invalid tool args",
          detail: `Expected "${key}" to equal ${JSON.stringify(expected)}.`,
        };
      }
    }
  }
  if (Array.isArray(spec.includesTags)) {
    const tags = Array.isArray(args.tags)
      ? args.tags.filter((t): t is string => typeof t === "string").map((t) => t.toLowerCase())
      : [];
    for (const requiredTag of spec.includesTags) {
      if (typeof requiredTag !== "string") continue;
      if (!tags.some((t) => t.includes(requiredTag.toLowerCase()))) {
        return {
          passed: false,
          label: "missing tool tag",
          detail: `Expected tags to include "${requiredTag}".`,
        };
      }
    }
  }
  return null;
}

/**
 * Evaluate `expect` criteria on a suite step's final output.
 * Never throws; returns null when no expect rules are configured.
 */
export function evaluateStepExpect(
  expectSpec: Record<string, unknown> | undefined,
  output: string,
  finishReason: string | null,
): StepValidationResult | null {
  if (!expectSpec || Object.keys(expectSpec).length === 0) return null;

  const trimmed = output.trim();
  if (finishReason === "length" && expectSpec.allowLengthFinish !== true) {
    return {
      passed: false,
      label: "truncated",
      detail: trimmed
        ? "Token limit reached before completion."
        : "Token limit reached while reasoning.",
    };
  }
  if (!trimmed) {
    return {
      passed: false,
      label: "empty output",
      detail: "No final answer tokens were produced.",
    };
  }

  if (typeof expectSpec.language === "string" && expectSpec.language.trim()) {
    const target = expectSpec.language.trim();
    const blocks: Array<{ lang: string; body: string }> = [];
    FENCE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = FENCE_RE.exec(output)) !== null) {
      blocks.push({ lang: match[1] ?? "", body: (match[2] ?? "").trim() });
    }
    const matching = blocks.find((block) => matchesLanguage(block.lang, target) && block.body.length > 0);
    if (!matching) {
      return {
        passed: false,
        label: `expected ${target} block`,
        detail: blocks.length === 0
          ? `No closed \`\`\`${target} code block found.`
          : `Found ${blocks.length} code block(s), none tagged \`${target}\`.`,
      };
    }
    return { passed: true, label: `${target} block ok` };
  }

  if (expectSpec.json === true) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!isRecord(parsed) && !Array.isArray(parsed)) {
        return { passed: false, label: "expected JSON object", detail: "Output parsed as primitive JSON." };
      }
      if (isRecord(expectSpec.toolCall) && isRecord(parsed)) {
        const failure = validateToolCallSpec(parsed, expectSpec.toolCall);
        if (failure) return failure;
      }
      return { passed: true, label: "valid JSON" };
    } catch {
      return { passed: false, label: "invalid JSON", detail: "Output is not valid strict JSON." };
    }
  }

  if (typeof expectSpec.pattern === "string" && expectSpec.pattern) {
    try {
      const re = new RegExp(expectSpec.pattern, "i");
      return re.test(trimmed)
        ? { passed: true, label: "pattern ok" }
        : { passed: false, label: "pattern mismatch", detail: "Final output did not match expected format." };
    } catch {
      // ignore invalid user pattern
    }
  }

  if (expectSpec.uniqueSolution === true) {
    const lines = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const lastLine = lines[lines.length - 1] ?? "";
    const hedged = /\b(multiple solutions|cannot be determined|no unique solution|impossible)\b/i.test(trimmed);
    if (hedged) {
      return { passed: false, label: "ambiguous solution", detail: "Model reported no unique solution." };
    }
    const hasAssignments = /A\s*=[^;\n]+;\s*B\s*=[^;\n]+;\s*C\s*=[^;\n]+/i.test(lastLine);
    if (trimmed.includes("A=") || trimmed.includes("B=") || trimmed.includes("C=")) {
      if (!hasAssignments) {
        return { passed: false, label: "format check", detail: "Expected final `A=...; B=...; C=...` line." };
      }
      if (typeof expectSpec.expectedLastLine === "string" && expectSpec.expectedLastLine.trim()) {
        const actualNorm = normalizeAssignmentLine(lastLine);
        const expectedNorm = normalizeAssignmentLine(expectSpec.expectedLastLine);
        if (actualNorm !== expectedNorm) {
          return {
            passed: false,
            label: "wrong solution",
            detail: `Expected "${expectSpec.expectedLastLine}", got "${lastLine}".`,
          };
        }
      }
      return { passed: true, label: "solution format ok" };
    }
    return lastLine.length > 0
      ? { passed: true, label: "solution ok" }
      : { passed: false, label: "empty solution" };
  }

  return null;
}
