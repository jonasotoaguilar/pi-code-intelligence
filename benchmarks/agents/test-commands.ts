import {
  classifyBashTestCommand,
  tokenizeShellCommand,
} from "../../lib/autotest/bash-command.ts";

/**
 * Benchmark-side, conservative classification of bash test commands.
 *
 * The product's `classifyBashTestCommand` recognizes direct runner invocations and reports whether
 * they are a complete unfiltered run or filtered selection. Agent cells also run package scripts
 * (`npm test`, `npm test -- <selection>`, `npm run test:integration`) and compound shell lines
 * (`cd . && node --test`). Those are counted as test commands too: a plain package-wide test script
 * is `full`, a package script with a selection is `filtered`, and any test-looking command whose
 * selection cannot be proven is `unknown` rather than guessed into either bucket.
 */

export type BenchTestCommandCategory = "full" | "filtered" | "unknown" | "none";

export interface BenchTestCommandAssessment {
  readonly isTestCommand: boolean;
  readonly category: BenchTestCommandCategory;
  readonly complete: boolean;
  readonly filtered: boolean;
  readonly normalizedCommand: string;
  readonly adapterId?: string;
  readonly reason?: string;
}

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const NON_EXECUTED_REASONS = new Set([
  "watch-mode",
  "collect-only",
  "build-only",
  "not-a-test-run",
]);

const DIRECT_RUNNER_PATTERN =
  /(^|[\s;&|(])(?:node\s+--test|npx\s+(?:vitest|jest)|vitest\b|jest\b|pytest\b|python\d*(?:\.\d+)?\s+-m\s+pytest|go\s+test|cargo\s+(?:test|nextest\s+run))\b/;
const PACKAGE_TEST_PATTERN =
  /(^|[\s;&|(])(?:npm|pnpm|yarn|bun)\s+(?:run\s+|run-script\s+)?test(?:[:\s.-]|$)/;

function collapseWhitespace(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function basenameWord(word: string): string {
  const normalized = word.replaceAll("\\", "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

function testScriptName(script: string): boolean {
  return script === "test" || script === "t";
}

function prefixedTestScriptName(script: string): boolean {
  return /^test[:._-]/.test(script);
}

function packageScriptSelection(
  tokens: readonly string[],
): { readonly script: string; readonly rest: readonly string[] } | undefined {
  const first = basenameWord(tokens[0] ?? "");
  if (!PACKAGE_MANAGERS.has(first)) {
    return undefined;
  }
  const second = tokens[1];
  if (second === undefined) {
    return undefined;
  }
  if (second === "test" || second === "t") {
    return { script: second, rest: tokens.slice(2) };
  }
  if (second === "run" || second === "run-script") {
    const script = tokens[2];
    if (script === undefined) {
      return undefined;
    }
    return { script, rest: tokens.slice(3) };
  }
  return undefined;
}

function hasSelectionArguments(rest: readonly string[]): boolean {
  const meaningful = rest.filter((token) => token !== "--");
  return meaningful.length > 0;
}

function normalizedAssessment(
  category: Exclude<BenchTestCommandCategory, "none">,
  normalizedCommand: string,
  extra: { readonly adapterId?: string; readonly reason?: string } = {},
): BenchTestCommandAssessment {
  return {
    isTestCommand: true,
    category,
    complete: category === "full",
    filtered: category !== "full",
    normalizedCommand,
    ...extra,
  };
}

export function classifyBenchTestCommand(command: string): BenchTestCommandAssessment {
  const raw = typeof command === "string" ? command.trim() : "";
  const assessment = classifyBashTestCommand(raw);
  if (assessment.recognized) {
    const category: Exclude<BenchTestCommandCategory, "none"> = assessment.filtered
      ? "filtered"
      : assessment.complete
        ? "full"
        : "unknown";
    const normalized =
      assessment.tokens.length > 0
        ? assessment.tokens.join(" ")
        : collapseWhitespace(assessment.command);
    return normalizedAssessment(category, normalized, {
      ...(assessment.adapterId === undefined ? {} : { adapterId: assessment.adapterId }),
    });
  }
  if (assessment.reason !== undefined && NON_EXECUTED_REASONS.has(assessment.reason)) {
    return {
      isTestCommand: false,
      category: "none",
      complete: false,
      filtered: false,
      normalizedCommand: collapseWhitespace(raw),
      ...(assessment.reason === undefined ? {} : { reason: assessment.reason }),
    };
  }

  const tokenized = tokenizeShellCommand(raw);
  if (tokenized.status === "ok") {
    const { tokens } = tokenized;
    const normalized = tokens.join(" ");
    const packageScript = packageScriptSelection(tokens);
    if (packageScript !== undefined) {
      const selection = hasSelectionArguments(packageScript.rest);
      if (testScriptName(packageScript.script)) {
        return normalizedAssessment(selection ? "filtered" : "full", normalized, {
          reason: "package-script",
        });
      }
      if (prefixedTestScriptName(packageScript.script)) {
        return normalizedAssessment(selection ? "filtered" : "unknown", normalized, {
          reason: "package-test-script",
        });
      }
      return {
        isTestCommand: false,
        category: "none",
        complete: false,
        filtered: false,
        normalizedCommand: normalized,
        ...(assessment.reason === undefined ? {} : { reason: assessment.reason }),
      };
    }

    const first = basenameWord(tokens[0] ?? "");
    if (first === "script" && tokens.slice(1).some((token) => /test/i.test(token))) {
      return normalizedAssessment("unknown", normalized, { reason: "script-command" });
    }
    if (
      (first === "bash" || first === "sh") &&
      tokens.slice(1).some((token) => /(^|\/)test[^/]*\.(sh|bash|mjs|js|ts)$/i.test(token))
    ) {
      return normalizedAssessment("unknown", normalized, { reason: "shell-test-script" });
    }
    if ((first === "make" || first === "just") && tokens.slice(1).some((token) => /^test(?:[:._-]|$)/.test(token))) {
      return normalizedAssessment("unknown", normalized, { reason: "task-runner-test" });
    }
    return {
      isTestCommand: false,
      category: "none",
      complete: false,
      filtered: false,
      normalizedCommand: normalized,
      ...(assessment.reason === undefined ? {} : { reason: assessment.reason }),
    };
  }

  // Shell metacharacters or quotes made tokenization impossible. A line that still clearly names
  // a test runner or a test package script is counted, but never guessed full/filtered.
  if (DIRECT_RUNNER_PATTERN.test(raw) || PACKAGE_TEST_PATTERN.test(raw)) {
    return normalizedAssessment("unknown", collapseWhitespace(raw), {
      reason: assessment.reason ?? "non-hermetic-test-command",
    });
  }
  return {
    isTestCommand: false,
    category: "none",
    complete: false,
    filtered: false,
    normalizedCommand: collapseWhitespace(raw),
    ...(assessment.reason === undefined ? {} : { reason: assessment.reason }),
  };
}
