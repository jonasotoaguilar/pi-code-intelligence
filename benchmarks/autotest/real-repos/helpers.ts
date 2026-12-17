import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { PatchOp } from "../harness.ts";

export const REAL_REPOS_ROOT = dirname(fileURLToPath(import.meta.url));
export const REAL_REPOS_MUTATIONS_DIR = join(REAL_REPOS_ROOT, "mutations");

export interface RealCaseExpected {
  readonly selectionMode: "filtered" | "wholeSuite";
  readonly selectedFiles?: readonly string[];
  readonly reasonCodes?: readonly string[];
  readonly gapCodes?: readonly string[];
}

export interface RealMutationCase {
  readonly id: string;
  readonly category: string;
  readonly description: string;
  readonly changedFiles: readonly string[];
  readonly expected: RealCaseExpected;
  readonly patch: readonly PatchOp[];
}

export interface RealMutationManifest {
  readonly repo: string;
  readonly framework: string;
  readonly language: string;
  readonly runner: string;
  readonly runnerKind: "real";
  readonly scope: string;
  readonly cases: readonly RealMutationCase[];
}

export interface RealProvisioningCommand {
  readonly label: string;
  readonly command: string;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly note?: string;
}

export interface RealManifestHash {
  readonly path: string;
  readonly sha256: string;
}

export interface RealProvisioningRecord {
  readonly repo: string;
  readonly framework: string;
  readonly language: string;
  readonly runner: string;
  readonly runnerKind: "real";
  readonly sourcePath: string;
  readonly commit: string;
  readonly scope: string;
  readonly scopeFilter: string;
  readonly manifestHashes: readonly RealManifestHash[];
  readonly toolVersions: Readonly<Record<string, string>>;
  readonly setupCommands: readonly RealProvisioningCommand[];
  readonly depsCacheDir?: string;
  readonly provisioned: boolean;
  readonly skippedReason?: string;
}

export interface RealBaselineOracle {
  readonly repo: string;
  readonly testCount: number;
  readonly failingCount: number;
  readonly durationMs: number;
  readonly digest: string;
}

export interface RealCaseReport {
  readonly id: string;
  readonly repo: string;
  readonly framework: string;
  readonly language: string;
  readonly category: string;
  readonly description: string;
  readonly changedFiles: readonly string[];
  readonly expectedSelectionMode: "filtered" | "wholeSuite";
  readonly selectionMode: "filtered" | "wholeSuite";
  readonly wholeSuite: boolean;
  readonly filtered: boolean;
  readonly selectedFiles: readonly string[];
  readonly reasonCodes: readonly string[];
  readonly gapCodes: readonly string[];
  readonly oracleTestCount: number;
  readonly oracleFailingTests: readonly string[];
  readonly selectedTests: number;
  readonly executedTests: number;
  readonly testsSaved: number;
  readonly overSelection: number;
  readonly mapEnsureMode?: string;
  readonly mapEnsureMs: number;
  readonly mapTestCount: number;
  readonly mapGapCount: number;
  readonly selectionLatencyMs: number;
  readonly oracleDurationMs: number;
  readonly oracleRetries?: number;
  readonly selectedDurationMs: number;
  readonly timeoutHits: number;
  readonly escapedFailures: number;
  readonly escapedTestNames: readonly string[];
  readonly recycleHits: number;
  readonly recycleMisses: number;
  readonly recycleEligible?: boolean;
  readonly parseErrors: readonly string[];
  readonly parseErrorCount: number;
  readonly status: "pass" | "fail";
  readonly violations: readonly string[];
}

export interface RealReportMetrics {
  readonly totalCases: number;
  readonly passedCases: number;
  readonly failedCases: number;
  readonly totalOracleTests: number;
  readonly totalOracleFailingTests: number;
  readonly totalSelectedTests: number;
  readonly totalExecutedTests: number;
  readonly totalTestsSaved: number;
  readonly totalOverSelection: number;
  readonly totalEscapedFailures: number;
  readonly totalTimeoutHits: number;
  readonly maxSelectionLatencyMs: number;
  readonly avgSelectionLatencyMs: number;
  readonly totalOracleDurationMs: number;
  readonly totalSelectedDurationMs: number;
  readonly recycleHits: number;
  readonly recycleMisses: number;
  readonly repositories: readonly string[];
  readonly languages: readonly string[];
  readonly frameworks: readonly string[];
  readonly widenReasonCounts: Readonly<Record<string, number>>;
}

export interface RealRepoReport {
  readonly schemaVersion: number;
  readonly repositories: readonly RealProvisioningRecord[];
  readonly skippedRepositories: readonly { readonly repo: string; readonly reason: string; readonly commands?: readonly string[] }[];
  readonly baselineOracle: readonly RealBaselineOracle[];
  readonly cases: readonly RealCaseReport[];
  readonly metrics: RealReportMetrics;
  readonly zeroEscapedFailures: boolean;
  readonly productFindings: readonly { readonly repo: string; readonly title: string; readonly evidence: string }[];
  readonly limitations: readonly string[];
  readonly violations: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function assertStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    throw new Error(`${label} must be a string array`);
  }
  return [...value];
}

function validatePatchOps(value: unknown, label: string): PatchOp[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  const ops: PatchOp[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) throw new Error(`${label} entry must be an object`);
    const op = entry["op"];
    const file = assertString(entry["file"], `${label}.file`);
    if (op === "write") {
      ops.push({ op: "write", file, content: assertString(entry["content"], `${label}.content`) });
    } else if (op === "replace") {
      ops.push({
        op: "replace",
        file,
        from: assertString(entry["from"], `${label}.from`),
        to: assertString(entry["to"], `${label}.to`),
      });
    } else {
      throw new Error(`${label}.op must be write or replace`);
    }
  }
  return ops;
}

export function parseRealMutationManifest(raw: unknown, label: string): RealMutationManifest {
  if (!isRecord(raw)) throw new Error(`${label} must be a JSON object`);
  const repo = assertString(raw["repo"], `${label}.repo`);
  const framework = assertString(raw["framework"], `${label}.framework`);
  const language = assertString(raw["language"], `${label}.language`);
  const runner = assertString(raw["runner"], `${label}.runner`);
  const runnerKind = assertString(raw["runnerKind"], `${label}.runnerKind`);
  if (runnerKind !== "real") throw new Error(`${label}.runnerKind must be real`);
  const scope = assertString(raw["scope"], `${label}.scope`);
  const rawCases = raw["cases"];
  if (!Array.isArray(rawCases) || rawCases.length === 0) throw new Error(`${label}.cases must be a non-empty array`);
  const cases: RealMutationCase[] = [];
  for (const rawCase of rawCases) {
    if (!isRecord(rawCase)) throw new Error(`${label}: case must be an object`);
    const id = assertString(rawCase["id"], `${label}.case.id`);
    const category = assertString(rawCase["category"], `${id}.category`);
    const description = assertString(rawCase["description"], `${id}.description`);
    const changedFiles = assertStringArray(rawCase["changedFiles"], `${id}.changedFiles`);
    const rawExpected = rawCase["expected"];
    if (!isRecord(rawExpected)) throw new Error(`${id}.expected must be an object`);
    const selectionMode = assertString(rawExpected["selectionMode"], `${id}.expected.selectionMode`);
    if (selectionMode !== "filtered" && selectionMode !== "wholeSuite") {
      throw new Error(`${id}.expected.selectionMode must be filtered or wholeSuite`);
    }
    const expected: RealCaseExpected = {
      selectionMode,
      ...(rawExpected["selectedFiles"] === undefined
        ? {}
        : { selectedFiles: assertStringArray(rawExpected["selectedFiles"], `${id}.expected.selectedFiles`) }),
      ...(rawExpected["reasonCodes"] === undefined
        ? {}
        : { reasonCodes: assertStringArray(rawExpected["reasonCodes"], `${id}.expected.reasonCodes`) }),
      ...(rawExpected["gapCodes"] === undefined
        ? {}
        : { gapCodes: assertStringArray(rawExpected["gapCodes"], `${id}.expected.gapCodes`) }),
    };
    cases.push({
      id,
      category,
      description,
      changedFiles,
      expected,
      patch: validatePatchOps(rawCase["patch"], `${id}.patch`),
    });
  }
  const ids = new Set(cases.map((entry) => entry.id));
  if (ids.size !== cases.length) throw new Error(`${label}: mutation case ids must be unique`);
  return { repo, framework, language, runner, runnerKind, scope, cases };
}

export function loadRealMutationManifests(directory = REAL_REPOS_MUTATIONS_DIR): RealMutationManifest[] {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .sort((left, right) => left.localeCompare(right));
  const manifests = files.map((file) =>
    parseRealMutationManifest(JSON.parse(readFileSync(join(directory, file), "utf8")) as unknown, file),
  );
  const repos = new Set(manifests.map((manifest) => manifest.repo));
  if (repos.size !== manifests.length) throw new Error("mutation manifests must declare unique repos");
  return manifests;
}

export function computeOverSelection(selectedTests: number, oracleFailing: number): number {
  return Math.max(0, selectedTests - oracleFailing);
}

export function computeTestsSaved(oracleTests: number, executedTests: number): number {
  return Math.max(0, oracleTests - executedTests);
}

export function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

export function summarizeParseErrors(
  errors: readonly string[],
  limit = 20,
): { readonly total: number; readonly errors: string[] } {
  const unique = sortedUnique(errors);
  if (unique.length <= limit) return { total: unique.length, errors: unique };
  const omitted = unique.length - limit;
  return {
    total: unique.length,
    errors: [...unique.slice(0, limit), `+${String(omitted)} more parse error(s) omitted`],
  };
}

export function summarizeRealReport(cases: readonly RealCaseReport[]): RealReportMetrics {
  const passedCases = cases.filter((entry) => entry.status === "pass").length;
  const latencies = cases.map((entry) => entry.selectionLatencyMs);
  const widenReasonCounts: Record<string, number> = {};
  for (const entry of cases) {
    for (const code of entry.reasonCodes) {
      widenReasonCounts[code] = (widenReasonCounts[code] ?? 0) + 1;
    }
  }
  const orderedWiden = Object.fromEntries(
    Object.entries(widenReasonCounts).sort(([left], [right]) => left.localeCompare(right)),
  );
  return {
    totalCases: cases.length,
    passedCases,
    failedCases: cases.length - passedCases,
    totalOracleTests: cases.reduce((total, entry) => total + entry.oracleTestCount, 0),
    totalOracleFailingTests: cases.reduce((total, entry) => total + entry.oracleFailingTests.length, 0),
    totalSelectedTests: cases.reduce((total, entry) => total + entry.selectedTests, 0),
    totalExecutedTests: cases.reduce((total, entry) => total + entry.executedTests, 0),
    totalTestsSaved: cases.reduce((total, entry) => total + entry.testsSaved, 0),
    totalOverSelection: cases.reduce((total, entry) => total + entry.overSelection, 0),
    totalEscapedFailures: cases.reduce((total, entry) => total + entry.escapedFailures, 0),
    totalTimeoutHits: cases.reduce((total, entry) => total + entry.timeoutHits, 0),
    maxSelectionLatencyMs: latencies.length === 0 ? 0 : Math.max(...latencies),
    avgSelectionLatencyMs:
      latencies.length === 0 ? 0 : latencies.reduce((total, value) => total + value, 0) / latencies.length,
    totalOracleDurationMs: cases.reduce((total, entry) => total + entry.oracleDurationMs, 0),
    totalSelectedDurationMs: cases.reduce((total, entry) => total + entry.selectedDurationMs, 0),
    recycleHits: cases.reduce((total, entry) => total + entry.recycleHits, 0),
    recycleMisses: cases.reduce((total, entry) => total + entry.recycleMisses, 0),
    repositories: sortedUnique(cases.map((entry) => entry.repo)),
    languages: sortedUnique(cases.map((entry) => entry.language)),
    frameworks: sortedUnique(cases.map((entry) => entry.framework)),
    widenReasonCounts: orderedWiden,
  };
}

export function validateRealReportShape(input: unknown): string[] {
  const violations: string[] = [];
  if (!isRecord(input)) return ["report must be an object"];
  if (input["schemaVersion"] !== 1) violations.push("schemaVersion must be 1");
  for (const key of ["repositories", "skippedRepositories", "baselineOracle", "cases", "productFindings", "limitations", "violations"]) {
    if (!Array.isArray(input[key])) violations.push(`${key} must be an array`);
  }
  if (typeof input["zeroEscapedFailures"] !== "boolean") violations.push("zeroEscapedFailures must be boolean");
  const metrics = input["metrics"];
  if (!isRecord(metrics)) {
    violations.push("metrics must be an object");
  } else {
    for (const key of [
      "totalCases",
      "passedCases",
      "failedCases",
      "totalOracleTests",
      "totalOracleFailingTests",
      "totalSelectedTests",
      "totalExecutedTests",
      "totalTestsSaved",
      "totalOverSelection",
      "totalEscapedFailures",
      "totalTimeoutHits",
      "recycleHits",
      "recycleMisses",
    ]) {
      if (typeof metrics[key] !== "number") violations.push(`metrics.${key} must be a number`);
    }
    if (!isRecord(metrics["widenReasonCounts"])) violations.push("metrics.widenReasonCounts must be an object");
  }
  const cases = Array.isArray(input["cases"]) ? input["cases"] : [];
  for (const [index, entry] of cases.entries()) {
    if (!isRecord(entry)) {
      violations.push(`cases[${index}] must be an object`);
      continue;
    }
    for (const key of ["id", "repo", "framework", "language", "category", "description"]) {
      if (typeof entry[key] !== "string" || (entry[key] as string).length === 0) {
        violations.push(`cases[${index}].${key} must be a non-empty string`);
      }
    }
    if (entry["selectionMode"] !== "filtered" && entry["selectionMode"] !== "wholeSuite") {
      violations.push(`cases[${index}].selectionMode must be filtered or wholeSuite`);
    }
    if (entry["expectedSelectionMode"] !== "filtered" && entry["expectedSelectionMode"] !== "wholeSuite") {
      violations.push(`cases[${index}].expectedSelectionMode must be filtered or wholeSuite`);
    }
    if (entry["status"] !== "pass" && entry["status"] !== "fail") {
      violations.push(`cases[${index}].status must be pass or fail`);
    }
    for (const key of [
      "oracleTestCount",
      "selectedTests",
      "executedTests",
      "testsSaved",
      "overSelection",
      "selectionLatencyMs",
      "oracleDurationMs",
      "selectedDurationMs",
      "timeoutHits",
      "escapedFailures",
      "recycleHits",
      "recycleMisses",
      "mapEnsureMs",
      "mapTestCount",
      "mapGapCount",
    ]) {
      if (typeof entry[key] !== "number") violations.push(`cases[${index}].${key} must be a number`);
    }
    for (const key of ["changedFiles", "selectedFiles", "reasonCodes", "gapCodes", "oracleFailingTests", "escapedTestNames", "parseErrors", "violations"]) {
      if (!Array.isArray(entry[key])) violations.push(`cases[${index}].${key} must be an array`);
    }
    if (typeof entry["parseErrorCount"] !== "number") violations.push(`cases[${index}].parseErrorCount must be a number`);
    if (entry["selectionMode"] === "wholeSuite" && entry["filtered"] === true) {
      violations.push(`cases[${index}] cannot be both wholeSuite and filtered`);
    }
  }
  const repositories = Array.isArray(input["repositories"]) ? input["repositories"] : [];
  for (const [index, entry] of repositories.entries()) {
    if (!isRecord(entry)) {
      violations.push(`repositories[${index}] must be an object`);
      continue;
    }
    for (const key of ["repo", "framework", "language", "runner", "runnerKind", "sourcePath", "commit", "scope", "scopeFilter"]) {
      if (typeof entry[key] !== "string" || (entry[key] as string).length === 0) {
        violations.push(`repositories[${index}].${key} must be a non-empty string`);
      }
    }
    if (!Array.isArray(entry["manifestHashes"])) violations.push(`repositories[${index}].manifestHashes must be an array`);
    if (!isRecord(entry["toolVersions"])) violations.push(`repositories[${index}].toolVersions must be an object`);
    if (!Array.isArray(entry["setupCommands"])) violations.push(`repositories[${index}].setupCommands must be an array`);
  }
  return violations;
}

export function formatRealReportMarkdown(report: RealRepoReport): string {
  const lines: string[] = [];
  lines.push("# Autotest real-repository validation (T9)");
  lines.push("");
  lines.push(`- Zero escaped failures: ${report.zeroEscapedFailures ? "yes" : "no"}`);
  lines.push(`- Repositories provisioned: ${report.repositories.length}; skipped: ${report.skippedRepositories.length}`);
  lines.push(`- Cases: ${report.metrics.totalCases} (passed ${report.metrics.passedCases}, failed ${report.metrics.failedCases})`);
  lines.push(`- Languages: ${report.metrics.languages.join(", ") || "none"}; frameworks: ${report.metrics.frameworks.join(", ") || "none"}`);
  lines.push(`- Oracle tests: ${report.metrics.totalOracleTests}; executed: ${report.metrics.totalExecutedTests}; saved: ${report.metrics.totalTestsSaved}`);
  lines.push(`- Selected tests: ${report.metrics.totalSelectedTests}; over-selection: ${report.metrics.totalOverSelection}`);
  lines.push(`- Escaped failures: ${report.metrics.totalEscapedFailures}; timeout hits: ${report.metrics.totalTimeoutHits}`);
  lines.push(`- Recycle hits/misses: ${report.metrics.recycleHits}/${report.metrics.recycleMisses}`);
  lines.push(`- Selection latency: max ${report.metrics.maxSelectionLatencyMs.toFixed(2)} ms, avg ${report.metrics.avgSelectionLatencyMs.toFixed(2)} ms`);
  lines.push(
    `- Widen reason counts: ${Object.entries(report.metrics.widenReasonCounts)
      .map(([code, count]) => `${code}=${count}`)
      .join(", ") || "none"}`,
  );
  lines.push(`- Total oracle wall time: ${(report.metrics.totalOracleDurationMs / 1000).toFixed(1)} s; selected: ${(report.metrics.totalSelectedDurationMs / 1000).toFixed(1)} s`);
  lines.push("");
  lines.push("## Provisioning");
  lines.push("");
  lines.push("| Repo | Language | Framework | Commit | Scope | Manifest hashes | Setup commands | Cache |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const entry of report.repositories) {
    const hashes =
      entry.manifestHashes.map((hash) => `${hash.path}:${hash.sha256.slice(0, 12)}`).join(", ") || "none";
    const setup =
      entry.setupCommands
        .map((command) => `${command.label} exit=${String(command.exitCode)} ${(command.durationMs / 1000).toFixed(1)}s`)
        .join("; ") || "none";
    lines.push(
      `| ${entry.repo} | ${entry.language} | ${entry.framework} | \`${entry.commit.slice(0, 12)}\` | ${entry.scope} | ${hashes} | ${setup} | ${entry.depsCacheDir ?? "none"} |`,
    );
  }
  if (report.skippedRepositories.length > 0) {
    lines.push("");
    lines.push("### Skipped repositories");
    lines.push("");
    for (const entry of report.skippedRepositories) {
      lines.push(`- ${entry.repo}: ${entry.reason}${entry.commands === undefined ? "" : ` (${entry.commands.join("; ")})`}`);
    }
  }
  lines.push("");
  lines.push("## Baseline complete-suite oracle");
  lines.push("");
  lines.push("| Repo | Oracle tests | Baseline failures | Wall ms | Digest |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const entry of report.baselineOracle) {
    lines.push(`| ${entry.repo} | ${entry.testCount} | ${entry.failingCount} | ${entry.durationMs.toFixed(1)} | \`${entry.digest.slice(0, 12)}\` |`);
  }
  lines.push("");
  lines.push("## Mutation cases");
  lines.push("");
  lines.push(
    "| Repo | Case | Category | Mode | Oracle failing | Selected | Executed | Saved | Over-select | Escaped | Oracle ms | Selected ms | Select ms | Map ms | Timeouts | Recycle | Widen/gaps | Status |",
  );
  lines.push(
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const entry of report.cases) {
    const codes = sortedUnique([...entry.reasonCodes, ...entry.gapCodes.map((code) => `gap:${code}`)]).join(",");
    lines.push(
      `| ${entry.repo} | ${entry.id} | ${entry.category} | ${entry.selectionMode} | ${entry.oracleFailingTests.length} | ${entry.selectedTests} | ${entry.executedTests} | ${entry.testsSaved} | ${entry.overSelection} | ${entry.escapedFailures} | ${entry.oracleDurationMs.toFixed(0)} | ${entry.selectedDurationMs.toFixed(0)} | ${entry.selectionLatencyMs.toFixed(2)} | ${entry.mapEnsureMs.toFixed(0)} | ${entry.timeoutHits} | ${entry.recycleHits}/${entry.recycleMisses} | ${codes || "none"} | ${entry.status} |`,
    );
  }
  if (report.productFindings.length > 0) {
    lines.push("");
    lines.push("## Product findings");
    lines.push("");
    for (const finding of report.productFindings) {
      lines.push(`- **${finding.repo}: ${finding.title}** — ${finding.evidence}`);
    }
  }
  if (report.limitations.length > 0) {
    lines.push("");
    lines.push("## Limitations");
    lines.push("");
    for (const limitation of report.limitations) lines.push(`- ${limitation}`);
  }
  if (report.violations.length > 0) {
    lines.push("");
    lines.push("## Violations");
    lines.push("");
    for (const violation of report.violations) lines.push(`- ${violation}`);
  }
  lines.push("");
  return lines.join("\n");
}
