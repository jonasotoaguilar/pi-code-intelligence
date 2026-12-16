import type { TestKind, TestOutcome } from "../types.ts";
import {
  canonicalTestId,
  classifyTestKind,
  computeUnmatchedFilters,
  identifierLike,
  relativeToWorkspace,
} from "./shared.ts";
import type { ParsedReport, ParsedTestRecord, ReportFormat, ReportInput } from "./types.ts";

/**
 * Shared Vitest/Jest JSON reporter parser. Both runners emit the same
 * `testResults[].assertionResults[]` shape; only the format label differs.
 */

function emptyReport(
  adapter: string,
  format: ReportFormat,
  input: ReportInput,
  recognized: boolean,
  errors: readonly string[],
): ParsedReport {
  return {
    adapter,
    format,
    recognized,
    complete: false,
    completeness: "unknown",
    tests: [],
    unmatchedFilters: [],
    noTests: false,
    timedOut: input.timedOut === true,
    buildFailures: [],
    errors,
  };
}

function statusToOutcome(status: unknown): TestOutcome | undefined {
  if (typeof status !== "string") return undefined;
  switch (status.toLowerCase()) {
    case "passed":
    case "pass":
      return "pass";
    case "failed":
    case "fail":
      return "fail";
    case "pending":
    case "skipped":
    case "todo":
    case "disabled":
      return "skip";
    case "error":
      return "error";
    case "flaky":
      return "flaky";
    default:
      return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseJsRunnerJson(
  input: ReportInput,
  adapter: string,
  format: "vitest-json" | "jest-json",
): ParsedReport {
  const timedOut = input.timedOut === true;
  const source =
    input.reportText !== undefined && input.reportText.trim().length > 0
      ? input.reportText
      : input.stdout;
  const stdout = source.trim();
  if (stdout.length === 0) {
    return emptyReport(adapter, format, input, false, ["empty output: no JSON report was captured"]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    return emptyReport(adapter, format, input, false, [
      `invalid JSON report: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed["testResults"])) {
    return emptyReport(adapter, format, input, false, ["JSON report has no testResults array"]);
  }

  const errors: string[] = [];
  const tests: ParsedTestRecord[] = [];
  const occurrences = new Map<string, number>();
  const seenFiles = new Set<string>();
  const reportedFiles: string[] = [];

  for (const rawResult of parsed["testResults"] as unknown[]) {
    if (!isRecord(rawResult)) {
      errors.push("testResults entry is not an object");
      continue;
    }
    const rawFile = rawResult["name"];
    const file = typeof rawFile === "string" ? relativeToWorkspace(input.workspaceRoot, rawFile) : "unknown";
    if (typeof rawFile === "string") {
      seenFiles.add(file);
      reportedFiles.push(file);
    }
    const assertions = rawResult["assertionResults"];
    if (!Array.isArray(assertions)) {
      errors.push(`testResults entry ${file} has no assertionResults array`);
      continue;
    }
    for (const rawAssertion of assertions as unknown[]) {
      if (!isRecord(rawAssertion)) {
        errors.push(`assertionResults entry in ${file} is not an object`);
        continue;
      }
      const title = typeof rawAssertion["title"] === "string" ? rawAssertion["title"] : undefined;
      const fullName = typeof rawAssertion["fullName"] === "string" ? rawAssertion["fullName"] : undefined;
      const ancestorTitles = Array.isArray(rawAssertion["ancestorTitles"])
        ? (rawAssertion["ancestorTitles"] as unknown[]).filter((value): value is string => typeof value === "string")
        : [];
      const name =
        fullName !== undefined && fullName.length > 0
          ? fullName
          : title !== undefined && title.length > 0
            ? ancestorTitles.length > 0
              ? `${ancestorTitles.join(" > ")} > ${title}`
              : title
            : undefined;
      if (name === undefined) {
        errors.push(`assertion in ${file} has no test name`);
        continue;
      }
      const outcome = statusToOutcome(rawAssertion["status"]);
      if (outcome === undefined) {
        errors.push(`assertion ${name} in ${file} has an unknown status`);
      }
      const effectiveOutcome: TestOutcome = outcome ?? "error";
      const rawDuration = rawAssertion["duration"];
      const durationNumber = typeof rawDuration === "number" && Number.isFinite(rawDuration) ? rawDuration : 0;
      const kind: TestKind = classifyTestKind({ file, name, adapter });
      const rawSymbol = rawAssertion["symbol"];
      const symbol =
        typeof rawSymbol === "string" && rawSymbol.length > 0
          ? rawSymbol
          : title !== undefined && identifierLike(title)
            ? title
            : undefined;
      const key = `${file}\u0000${name}`;
      const occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
      const retriesValue = rawAssertion["retries"] ?? rawAssertion["retryCount"];
      const retries =
        typeof retriesValue === "number" && Number.isInteger(retriesValue) && retriesValue >= 0
          ? retriesValue
          : undefined;
      tests.push({
        id: canonicalTestId(adapter, file, name, occurrence),
        file,
        name,
        ...(symbol === undefined ? {} : { symbol }),
        kind,
        outcome: effectiveOutcome,
        durationMs: Math.max(0, Math.round(durationNumber)),
        ...(retries === undefined ? {} : { retries }),
      });
    }
  }

  const totalRaw = parsed["numTotalTests"];
  if (typeof totalRaw === "number" && Number.isFinite(totalRaw) && totalRaw !== tests.length) {
    errors.push(`summary reports ${totalRaw} tests but ${tests.length} assertion results were parsed`);
  }

  const seen = {
    files: seenFiles,
    names: tests.map((test) => test.name),
    nodeIds: new Set<string>(),
    packages: new Set<string>(),
  };
  const unmatchedFilters = computeUnmatchedFilters(input.selection, seen, input.workspaceRoot);
  const complete = errors.length === 0;
  return {
    adapter,
    format,
    recognized: true,
    complete,
    completeness: complete ? "complete" : "partial",
    tests,
    unmatchedFilters,
    noTests: tests.length === 0,
    timedOut,
    buildFailures: [],
    errors,
  };
}

