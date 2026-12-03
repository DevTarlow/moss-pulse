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

/**
 * Evaluate lightweight `expect` criteria on a suite step's final output.
 * Never throws; returns null when no expect rules are configured.
 */
export function evaluateStepExpect(
  expectSpec: Record<string, unknown> | undefined,
  output: string,
  finishReason: string | null,
): StepValidationResult | null {
  if (!expectSpec || Object.keys(expectSpec).length === 0) return null;

  const trimmed = output.trim();
  if (finishReason === "length") {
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
      if (typeof parsed !== "object" || parsed === null) {
        return { passed: false, label: "expected JSON object", detail: "Output parsed as primitive JSON." };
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
      return hasAssignments
        ? { passed: true, label: "solution format ok" }
        : { passed: false, label: "format check", detail: "Expected final `A=...; B=...; C=...` line." };
    }
    return lastLine.length > 0
      ? { passed: true, label: "solution ok" }
      : { passed: false, label: "empty solution" };
  }

  return null;
}
