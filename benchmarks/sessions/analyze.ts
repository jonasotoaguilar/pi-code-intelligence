/**
 * Read-only analysis of real coding-agent session logs.
 *
 * Produces aggregate, privacy-safe metrics describing how agents invoke tests during work,
 * relative to edits, plus tokens/time shares and an edit-time auto-test hook model.
 *
 * Usage:
 *   node benchmarks/sessions/analyze.ts
 *   node benchmarks/sessions/analyze.ts --roots name=/path[,name=/path]
 *   node benchmarks/sessions/analyze.ts --out benchmarks/sessions/reports --sample 100
 *
 * Raw session content is never printed or persisted: only numeric aggregates, normalized
 * runner patterns and sanitized project/session labels leave this module.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

import { classifyBashTestCommand } from "../../lib/autotest/bash-command.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const DEFAULT_OUT_DIR = path.join(HERE, "reports");
const HOOK_RUN_CAP_PER_SESSION = 50;
const PERF_BASELINE_PATH = path.join(REPO_ROOT, "benchmarks", "autotest", "reports", "perf-baseline.json");

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type TestCategory = "full" | "filtered" | "unknown" | "watch" | "collect-only" | "build-only";
export type BehaviorLabel =
  | "no-tests"
  | "tests-without-edits"
  | "final-suite-only"
  | "test-early-and-iterative"
  | "test-early"
  | "iterative"
  | "single-edit-test-cycle"
  | "other";

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  totalTokens: number;
  costUsd: number;
}

export interface SegmentClassification {
  isTest: boolean;
  testRun: boolean;
  category: TestCategory | null;
  runner: string | null;
  pattern: string | null;
  reason?: string;
}

export interface TestCommandClassification {
  isTest: boolean;
  testRun: boolean;
  category: TestCategory | null;
  runner: string | null;
  pattern: string | null;
  segments: number;
  categories: TestCategory[];
  invocations: SegmentClassification[];
}

export interface RootSpec {
  label: string;
  kind: string;
  dir: string;
}

export interface SessionFileSpec {
  path: string;
  relPath: string;
  harness: string;
  rootKind: string;
  fileId: string;
}

export interface TestCommandEvent {
  id: string;
  pattern: string;
  category: TestCategory;
  testRun: boolean;
  segments: number;
  runner: string | null;
  order: number;
  callTimeMs: number | null;
  startMs: number | null;
  endMs: number | null;
  durationMs: number | null;
  timingAvailable: boolean;
  sourceTool: string;
  stepIndex: number | null;
  taskTurn: number | null;
  blockIndex: number;
  isError: boolean;
  rawHash: string;
}

export interface TestModeEvent {
  id: string;
  pattern: string;
  category: TestCategory;
  runner: string | null;
  order: number;
  callTimeMs: number | null;
  durationMs: number | null;
  sourceTool: string;
}

export interface EditEvent {
  id: string;
  order: number;
  callTimeMs: number | null;
  stepIndex: number | null;
  taskTurn: number | null;
  blockIndex: number;
  isWrite: boolean;
  isCode: boolean;
  isTestFile: boolean;
  extension: string | null;
}

export interface BashToolEvent {
  id: string;
  order: number;
  callTimeMs: number | null;
  startMs: number | null;
  endMs: number | null;
  durationMs: number | null;
  sourceTool: string;
  isTest: boolean;
  stepIndex: number | null;
  taskTurn: number | null;
}

export interface ParsedTurn {
  stepIndex: number;
  taskTurn: number;
  usage: TokenUsage | null;
  hasTestCommand: boolean;
  hasBash: boolean;
  hasEdit: boolean;
}

export interface ParsedSession {
  fileId: string;
  harness: string;
  rootKind: string;
  project: string;
  lineCount: number;
  malformedLines: number;
  firstTs: number | null;
  lastTs: number | null;
  wallMs: number | null;
  missingTimestamps: boolean;
  assistantMessages: number;
  userMessages: number;
  toolCalls: number;
  toolMix: Record<string, number>;
  bashCalls: number;
  bashBackgroundCalls: number;
  codemodeCalls: number;
  missedActionBatchRuns: number;
  missedActionBatchCalls: number;
  sameResponseGroupedActionCalls: number;
  editCalls: number;
  writeCalls: number;
  codeEditCalls: number;
  testFileEditCalls: number;
  editEvents: EditEvent[];
  testCommands: TestCommandEvent[];
  nonRunTestCommands: TestModeEvent[];
  bashEvents: BashToolEvent[];
  turns: ParsedTurn[];
  usage: TokenUsage;
  usageMessages: number;
  usageMissingAssistantMessages: number;
  testTurnUsage: TokenUsage;
  bashTurnUsage: TokenUsage;
  editTurnUsage: TokenUsage;
  testTurnCount: number;
  bashTurnCount: number;
  editTurnCount: number;
  testCommandTimeSumMs: number;
  testWallUnionMs: number;
  testOverlapMs: number;
  bashWallUnionMs: number;
  testMissingDurationCount: number;
  backgroundTestCommands: number;
  toolCallsMissingResult: number;
  rawHashCounts: Record<string, number>;
  patternCounts: Record<string, number>;
  behavior: SessionBehavior;
  hook: SessionHookModel;
}

export interface SessionBehavior {
  label: BehaviorLabel;
  testCommands: number;
  edits: number;
  beforeAnyEdit: number;
  afterEditSameAssistantTurn: number;
  afterEditLaterAssistantTurnSameUserTurn: number;
  afterEditLaterAssistantTurnLaterUserTurn: number;
  afterEditLaterAssistantTurn: number;
  testsAfterLastEdit: number;
  consecutiveTestsWithoutInterveningEdit: number;
  maxConsecutiveTestStreak: number;
  editToTestCycles: number;
  testsPerEditDistribution: { zero: number; one: number; twoOrMore: number };
  editsWithFollowingTest: number;
  editsWithZeroFollowingTest: number;
  timeBetweenLastEditAndTestMs: number[];
  testEarly: boolean;
  iterative: boolean;
  trailingOnly: boolean;
}

export interface SessionHookModel {
  codeEdits: number;
  estimatedHookRuns: number;
  capped: boolean;
  replaceableFilteredTests: number;
  replaceableObservedDurationMs: number;
  fullTestsAfterCodeEdit: number;
  editsWithoutFollowingTest: number;
  estimatedHookWallMs: number | null;
}

export interface AggregatedReport {
  schemaVersion: number;
  generatedAt: string;
  sources: {
    roots: Array<{ label: string; kind: string; pathLabel: string; files: number }>;
    discoveredFiles: number;
    analyzedFiles: number;
    malformedLines: number;
    skippedFiles?: number;
    sampling: { enabled: boolean; analyzed: number; discovered: number; method: string };
    timeSpan: { start: string | null; end: string | null; startMs: number | null; endMs: number | null };
  };
  totals: Record<string, unknown>;
  behavior: Record<string, unknown>;
  cost: Record<string, unknown>;
  classification: Record<string, unknown>;
  hookModel: Record<string, unknown>;
  projects: Array<Record<string, unknown>>;
  sessions: Array<Record<string, unknown>>;
  limitations: string[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function zeroUsage(): TokenUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0, costUsd: 0 };
}

function addUsage(target: TokenUsage, source: TokenUsage): void {
  target.input += source.input;
  target.output += source.output;
  target.cacheRead += source.cacheRead;
  target.cacheWrite += source.cacheWrite;
  target.reasoning += source.reasoning;
  target.totalTokens += source.totalTokens;
  target.costUsd += source.costUsd;
}

function subtractUsage(total: TokenUsage, part: TokenUsage): TokenUsage {
  return {
    input: total.input - part.input,
    output: total.output - part.output,
    cacheRead: total.cacheRead - part.cacheRead,
    cacheWrite: total.cacheWrite - part.cacheWrite,
    reasoning: total.reasoning - part.reasoning,
    totalTokens: total.totalTokens - part.totalTokens,
    costUsd: total.costUsd - part.costUsd,
  };
}

function safeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseUsage(raw: unknown): TokenUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  const costRaw = u.cost;
  let costUsd = 0;
  if (typeof costRaw === "number") costUsd = safeNumber(costRaw);
  else if (costRaw && typeof costRaw === "object") costUsd = safeNumber((costRaw as Record<string, unknown>).total);
  else costUsd = safeNumber(u.costUsd ?? u.cost_usd);
  const input = safeNumber(u.input ?? u.prompt_tokens ?? u.promptTokens);
  const output = safeNumber(u.output ?? u.completion_tokens ?? u.completionTokens);
  const cacheRead = safeNumber(u.cacheRead ?? u.cache_read ?? u.cache_read_input_tokens);
  const cacheWrite = safeNumber(u.cacheWrite ?? u.cache_write ?? u.cache_creation_input_tokens);
  const reasoning = safeNumber(u.reasoning ?? u.reasoning_tokens);
  let totalTokens = safeNumber(u.totalTokens ?? u.total_tokens);
  if (totalTokens === 0 && (input !== 0 || output !== 0 || cacheRead !== 0 || cacheWrite !== 0)) {
    totalTokens = input + output + cacheRead + cacheWrite;
  }
  return { input, output, cacheRead, cacheWrite, reasoning, totalTokens, costUsd };
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value > 1e14) return Math.round(value / 1000);
    if (value > 1e11) return Math.round(value);
    if (value > 1e9) return Math.round(value * 1000);
    return null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) return parseTimestamp(Number(trimmed));
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function quantile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0] as number;
  const index = (sorted.length - 1) * q;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const lo = sorted[lower] as number;
  const hi = sorted[upper] as number;
  if (lower === upper) return lo;
  return lo + (hi - lo) * (index - lower);
}

function summaryStats(values: readonly number[]): Record<string, number | null> {
  if (values.length === 0) {
    return { count: 0, min: null, median: null, p90: null, max: null, mean: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    count: sorted.length,
    min: sorted[0] as number,
    median: quantile(sorted, 0.5),
    p90: quantile(sorted, 0.9),
    max: sorted[sorted.length - 1] as number,
    mean: sum / sorted.length,
  };
}

function rate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

function mergeIntervals(intervals: ReadonlyArray<{ start: number; end: number }>): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  let total = 0;
  let currentStart = (sorted[0] as { start: number }).start;
  let currentEnd = (sorted[0] as { start: number }).end;
  for (let index = 1; index < sorted.length; index += 1) {
    const next = sorted[index] as { start: number; end: number };
    if (next.start <= currentEnd) {
      if (next.end > currentEnd) currentEnd = next.end;
    } else {
      total += Math.max(0, currentEnd - currentStart);
      currentStart = next.start;
      currentEnd = next.end;
    }
  }
  total += Math.max(0, currentEnd - currentStart);
  return total;
}

function rollingHash(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function sanitizeLabel(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 60) : "<unknown>";
}

function sanitizePathLabel(value: string): string {
  const home = os.homedir();
  let label = value;
  if (label === home) label = "~";
  else if (label.startsWith(`${home}${path.sep}`)) label = `~/${label.slice(home.length + path.sep.length)}`;
  return label.split(path.sep).join("/");
}

function projectFromCwd(cwd: string | null): string {
  if (!cwd) return "<unknown>";
  const normalized = cwd.replaceAll("\\", "/");
  const home = os.homedir().replaceAll("\\", "/");
  if (normalized === home || normalized === "/" || normalized === "/root") return "<other>";
  if (normalized.startsWith("/tmp/") || normalized.startsWith(os.tmpdir().replaceAll("\\", "/") + "/")) return "<tmp>";
  if (normalized.includes("/.Trash")) return "<other>";
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length === 0) return "<unknown>";
  let last = parts[parts.length - 1] as string;
  if (last.endsWith("-worktrees") && parts.length >= 2) {
    const parent = parts[parts.length - 2] as string;
    const worktreeName = parts[parts.length - 1] as string;
    if (/^[A-Za-z0-9_.-]{1,40}$/.test(worktreeName)) last = parent;
  }
  if (last.startsWith(".") || ["home", "root", "dev", "projects", "workspace", "workspaces", "tmp", "src", "code", "files"].includes(last)) {
    return "<other>";
  }
  return sanitizeLabel(last);
}

const CODE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".pyi", ".go", ".rs", ".java", ".kt", ".kts", ".scala",
  ".rb", ".php", ".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh",
  ".cs", ".swift", ".m", ".mm", ".ex", ".exs", ".lua", ".dart",
  ".vue", ".svelte", ".html", ".css", ".scss", ".less", ".sql",
  ".sh", ".bash", ".zsh", ".fish", ".pl", ".r", ".jl", ".clj",
  ".cljs", ".elm", ".zig", ".nim", ".sol", ".fs", ".fsx", ".groovy",
]);

function extensionOf(filePath: string | null): string | null {
  if (!filePath) return null;
  const base = filePath.replaceAll("\\", "/").split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return null;
  const ext = base.slice(dot).toLowerCase();
  return /^\.[a-z0-9]+$/.test(ext) ? ext : null;
}

function isTestFilePath(filePath: string | null): boolean {
  if (!filePath) return false;
  const normalized = filePath.replaceAll("\\", "/").toLowerCase();
  return (
    /(^|\/)(tests?|__tests__|spec|specs)\//.test(normalized) ||
    /\.(test|spec)\.[a-z0-9]+$/.test(normalized) ||
    /(^|\/)(test_[^/]+|[^/]+_test\.[a-z0-9]+)$/.test(normalized)
  );
}

// ---------------------------------------------------------------------------
// Conservative real-command classifier
// ---------------------------------------------------------------------------

const RUNNER_WORDS = new Set(["vitest", "jest", "pytest", "mocha", "node", "go", "cargo", "bun", "deno"]);
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);

function basenameWord(word: string | undefined): string {
  if (typeof word !== "string") return "";
  const normalized = word.replaceAll("\\", "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

function splitShellSegments(input: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let depth = 0;
  for (let index = 0; index < input.length; index += 1) {
    const ch = input[index] as string;
    if (quote !== null) {
      current += ch;
      if (ch === "\\" && quote === '"' && index + 1 < input.length) {
        current += input[index + 1] as string;
        index += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "\\" && index + 1 < input.length) {
      current += ch + (input[index + 1] as string);
      index += 1;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ")") {
      if (depth > 0) depth -= 1;
      current += ch;
      continue;
    }
    if (depth === 0) {
      if (ch === ";" || ch === "\n" || ch === "\r") {
        if (current.trim()) segments.push(current.trim());
        current = "";
        continue;
      }
      if ((ch === "&" && input[index + 1] === "&") || (ch === "|" && input[index + 1] === "|")) {
        if (current.trim()) segments.push(current.trim());
        current = "";
        index += 1;
        continue;
      }
      if (ch === "|") {
        if (current.trim()) segments.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function looseTokens(input: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let started = false;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < input.length; index += 1) {
    const ch = input[index] as string;
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
        continue;
      }
      if (ch === "\\" && quote === '"' && index + 1 < input.length) {
        current += input[index + 1] as string;
        index += 1;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
      continue;
    }
    if (ch === "\\" && index + 1 < input.length) {
      current += input[index + 1] as string;
      started = true;
      index += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started) {
        tokens.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    current += ch;
    started = true;
  }
  if (quote !== null) return null;
  if (started) tokens.push(current);
  return tokens;
}

function quoteToken(token: string): string {
  if (token.length === 0) return '""';
  if (!/[\s"\\]/.test(token)) return token;
  return `"${token.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function joinTokens(tokens: readonly string[]): string {
  return tokens.map(quoteToken).join(" ");
}

function stripRedirections(tokens: readonly string[]): string[] {
  const out: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as string;
    if (/^(?:\d*>>?|\d*<)$/.test(token)) {
      index += 1;
      continue;
    }
    if (/^(?:\d*>&\d+|\d*<&\d+|\d*>&-|&>>?)$/.test(token)) continue;
    if (/^\d*>>?\S+/.test(token) || /^\d*<\S+/.test(token)) continue;
    if (token === "&") continue;
    out.push(token);
  }
  return out;
}

function stripWrappers(inputTokens: readonly string[]): string[] {
  let tokens = [...inputTokens];
  let guard = 0;
  while (tokens.length > 0 && guard < 8) {
    guard += 1;
    const first = basenameWord(tokens[0] as string);
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] as string)) {
      tokens = tokens.slice(1);
      continue;
    }
    if (first === "env") {
      tokens = tokens.slice(1);
      while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] as string)) {
        tokens = tokens.slice(1);
      }
      continue;
    }
    if (first === "timeout") {
      tokens = tokens.slice(1);
      while (tokens.length > 0 && (tokens[0] as string).startsWith("-")) tokens = tokens.slice(1);
      if (tokens.length > 0 && /^\d+(?:\.\d+)?[smhd]?$/.test(tokens[0] as string)) tokens = tokens.slice(1);
      continue;
    }
    if (first === "time" || first === "command" || first === "exec") {
      tokens = tokens.slice(1);
      continue;
    }
    if (["uv", "poetry", "pdm", "hatch", "pipenv"].includes(first) && tokens[1] === "run") {
      tokens = tokens.slice(2);
      continue;
    }
    break;
  }
  return tokens;
}

function unwrapRunnerTokens(tokens: readonly string[]): string[] {
  const first = basenameWord(tokens[0] as string);
  if (first === "npx" || first === "bunx") {
    let rest = tokens.slice(1);
    while (rest.length > 0 && (rest[0] as string).startsWith("-")) rest = rest.slice(1);
    return rest;
  }
  if ((first === "npm" || first === "pnpm" || first === "yarn") && (tokens[1] === "exec" || tokens[1] === "dlx" || tokens[1] === "x")) {
    let rest = tokens.slice(2);
    while (rest.length > 0 && (rest[0] as string).startsWith("-")) rest = rest.slice(1);
    return rest;
  }
  if ((first === "pnpm" || first === "yarn") && tokens.length > 1 && RUNNER_WORDS.has(basenameWord(tokens[1] as string))) {
    return tokens.slice(1);
  }
  return tokens;
}

function isTestScriptName(script: string): boolean {
  return /(^|[:_-])tests?(?:$|[:_-])/i.test(script);
}

function safeScriptName(script: string): string {
  return /^[A-Za-z0-9_.:-]{1,40}$/.test(script) ? script : "<script>";
}

interface ArgScan {
  watch: boolean;
  selection: boolean;
  collectOnly: boolean;
  buildOnly: boolean;
}

const SELECTION_FLAGS = new Set([
  "-t", "-g", "-k", "-f", "-x", "--grep", "--fgrep", "--invert",
  "--testNamePattern", "--test-name-pattern", "--testPathPattern", "--testPathPatterns",
  "--changed", "--changedSince", "--related", "--onlyChanged", "--findRelatedTests",
  "--since", "--project", "--shard", "--bail", "--maxfail", "--deselect", "--ignore",
  "--ignore-glob", "-run", "--run", "--skip", "-skip", "--filter", "--match", "--paths",
]);
const VALUE_FLAGS = new Set([
  "--reporter", "--reporters", "--outputFile", "--outputFile.json", "--reporter-destination",
  "--color", "--message-format", "--format", "--coverage-report", "--test-reporter",
]);

function scanRunnerArgs(args: readonly string[]): ArgScan {
  const scan: ArgScan = { watch: false, selection: false, collectOnly: false, buildOnly: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (arg === "--") continue;
    const eq = arg.indexOf("=");
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    if (name === "--watch" || name === "--watchAll" || name === "--watchman" || name === "--watch-checks" || name === "-w") {
      scan.watch = true;
      continue;
    }
    if (arg === "watch" || arg === "dev") {
      scan.watch = true;
      continue;
    }
    if (name === "--collect-only" || name === "--co" || name === "--listTests" || name === "--listTestsOnly" || name === "--dry-run") {
      scan.collectOnly = true;
      continue;
    }
    if (name === "--no-run" || name === "--no-fail-fast-list") {
      scan.buildOnly = true;
      continue;
    }
    if (SELECTION_FLAGS.has(name)) {
      scan.selection = true;
      if (eq < 0 && VALUE_FLAGS.has(name) && index + 1 < args.length) index += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      if (eq < 0 && VALUE_FLAGS.has(name) && index + 1 < args.length) index += 1;
      continue;
    }
    if (args[index - 1] === "--") {
      scan.selection = true;
      continue;
    }
    // Positional argument selects paths/tests (except for `go test ./...`, handled separately).
    scan.selection = true;
  }
  return scan;
}

function classifyPackageManager(tokens: readonly string[]): SegmentClassification {
  const first = basenameWord(tokens[0] as string);
  const second = tokens[1] ?? "";
  if (first === "bun" && second === "test") {
    const scan = scanRunnerArgs(tokens.slice(2));
    if (scan.watch) return { isTest: true, testRun: false, category: "watch", runner: "bun", pattern: "bun test --watch" };
    if (scan.collectOnly) return { isTest: true, testRun: false, category: "collect-only", runner: "bun", pattern: "bun test --collect-only" };
    const category: TestCategory = scan.selection ? "filtered" : "full";
    return {
      isTest: true,
      testRun: true,
      category,
      runner: "bun",
      pattern: category === "filtered" ? "bun test <selection>" : "bun test",
    };
  }
  if (first === "npm" || first === "pnpm" || first === "yarn" || first === "bun") {
    let mode = second;
    let offset = 2;
    if (mode === "run" || mode === "run-script") {
      mode = tokens[2] ?? "";
      offset = 3;
    }
    if (mode === "test" || (first === "npm" && mode === "t")) {
      let args = tokens.slice(offset);
      if (args[0] === "--") args = args.slice(1);
      const scan = scanRunnerArgs(args);
      if (scan.watch) return { isTest: true, testRun: false, category: "watch", runner: `${first}-test`, pattern: `${first} test --watch` };
      const category: TestCategory = scan.selection ? "filtered" : "full";
      return {
        isTest: true,
        testRun: true,
        category,
        runner: `${first}-test`,
        pattern: category === "filtered" ? `${first} test -- <selection>` : `${first} test`,
      };
    }
    if (offset === 3 && isTestScriptName(mode)) {
      let args = tokens.slice(offset);
      if (args[0] === "--") args = args.slice(1);
      const scan = scanRunnerArgs(args);
      const pattern = `${first} run ${safeScriptName(mode)}`;
      if (scan.watch) return { isTest: true, testRun: false, category: "watch", runner: `${first}-script`, pattern: `${pattern} --watch` };
      if (scan.selection) {
        return { isTest: true, testRun: true, category: "filtered", runner: `${first}-script`, pattern: `${pattern} <selection>` };
      }
      if (mode === "test" || mode === "test:all" || mode === "test:full" || mode === "test:ci" || mode === "test:complete") {
        return { isTest: true, testRun: true, category: "full", runner: `${first}-script`, pattern };
      }
      return { isTest: true, testRun: true, category: "filtered", runner: `${first}-script`, pattern, reason: "named-test-script" };
    }
  }
  return { isTest: false, testRun: false, category: null, runner: null, pattern: null };
}

function classifyMake(tokens: readonly string[]): SegmentClassification {
  if (basenameWord(tokens[0] as string) !== "make") return { isTest: false, testRun: false, category: null, runner: null, pattern: null };
  let index = 1;
  while (index < tokens.length && (tokens[index] as string).startsWith("-")) index += 1;
  const target = tokens[index];
  if (!target || !/^tests?(?:$|[:_-])/i.test(target)) {
    return { isTest: false, testRun: false, category: null, runner: null, pattern: null };
  }
  if (target === "test") {
    return { isTest: true, testRun: true, category: "full", runner: "make", pattern: "make test" };
  }
  return {
    isTest: true,
    testRun: true,
    category: "filtered",
    runner: "make",
    pattern: `make ${sanitizeLabel(target)}`,
    reason: "named-test-target",
  };
}

function classifyMocha(tokens: readonly string[]): SegmentClassification {
  if (basenameWord(tokens[0] as string) !== "mocha") return { isTest: false, testRun: false, category: null, runner: null, pattern: null };
  const scan = scanRunnerArgs(tokens.slice(1));
  if (scan.watch) return { isTest: true, testRun: false, category: "watch", runner: "mocha", pattern: "mocha --watch" };
  if (scan.collectOnly) return { isTest: true, testRun: false, category: "collect-only", runner: "mocha", pattern: "mocha --dry-run" };
  if (scan.selection) return { isTest: true, testRun: true, category: "filtered", runner: "mocha", pattern: "mocha <selection>" };
  return { isTest: true, testRun: true, category: "full", runner: "mocha", pattern: "mocha" };
}

function classifyDeno(tokens: readonly string[]): SegmentClassification {
  if (basenameWord(tokens[0] as string) !== "deno" || tokens[1] !== "test") {
    return { isTest: false, testRun: false, category: null, runner: null, pattern: null };
  }
  const scan = scanRunnerArgs(tokens.slice(2));
  if (scan.watch) return { isTest: true, testRun: false, category: "watch", runner: "deno-test", pattern: "deno test --watch" };
  if (scan.selection) return { isTest: true, testRun: true, category: "filtered", runner: "deno-test", pattern: "deno test <selection>" };
  return { isTest: true, testRun: true, category: "full", runner: "deno-test", pattern: "deno test" };
}

function classifyUnittest(tokens: readonly string[]): SegmentClassification {
  if (basenameWord(tokens[0] as string) !== "python" && !/^python(?:\d+(?:\.\d+)?)?$/.test(basenameWord(tokens[0] as string))) {
    return { isTest: false, testRun: false, category: null, runner: null, pattern: null };
  }
  if (tokens[1] !== "-m" || tokens[2] !== "unittest") {
    return { isTest: false, testRun: false, category: null, runner: null, pattern: null };
  }
  const args = tokens.slice(3);
  let selection = false;
  let watch = false;
  for (const arg of args) {
    if (arg === "-k" || arg === "--pattern" || arg.startsWith("-k")) selection = true;
    else if (arg === "--watch" || arg === "-w") watch = true;
    else if (!arg.startsWith("-")) selection = true;
  }
  if (watch) return { isTest: true, testRun: false, category: "watch", runner: "unittest", pattern: "python -m unittest --watch" };
  return {
    isTest: true,
    testRun: true,
    category: selection ? "filtered" : "full",
    runner: "unittest",
    pattern: selection ? "python -m unittest <selection>" : "python -m unittest",
  };
}

function runnerFromTokens(tokens: readonly string[]): { key: string; patternBase: string } | null {
  const first = basenameWord(tokens[0] as string);
  if (first === "node" && tokens[1] === "--test") return { key: "node-test", patternBase: "node --test" };
  if (first === "vitest") return { key: "vitest", patternBase: tokens[1] === "run" || tokens[1] === "--run" ? "vitest run" : "vitest" };
  if (first === "jest") return { key: "jest", patternBase: "jest" };
  if (first === "pytest") return { key: "pytest", patternBase: "pytest" };
  if (/^python(?:\d+(?:\.\d+)?)?$/.test(first) && tokens[1] === "-m" && tokens[2] === "pytest") {
    return { key: "pytest", patternBase: "python -m pytest" };
  }
  if (first === "go" && tokens[1] === "test") return { key: "go-test", patternBase: "go test" };
  if (first === "cargo" && tokens[1] === "test") return { key: "cargo-test", patternBase: "cargo test" };
  if (first === "cargo" && tokens[1] === "nextest" && tokens[2] === "run") return { key: "cargo-nextest", patternBase: "cargo nextest run" };
  return null;
}

function classifyDirectRunner(tokens: readonly string[]): SegmentClassification {
  const runner = runnerFromTokens(tokens);
  const notTest: SegmentClassification = { isTest: false, testRun: false, category: null, runner: null, pattern: null };
  if (!runner) return notTest;
  const assessment = classifyBashTestCommand(joinTokens(tokens));
  if (assessment.recognized) {
    const category: TestCategory = assessment.complete ? "full" : "filtered";
    let pattern = runner.patternBase;
    if (runner.key === "go-test" && category === "full") pattern = "go test ./...";
    else if (category === "filtered") pattern = `${runner.patternBase} <selection>`;
    return { isTest: true, testRun: true, category, runner: runner.key, pattern };
  }
  if (assessment.reason === "watch-mode") {
    return { isTest: true, testRun: false, category: "watch", runner: runner.key, pattern: `${runner.patternBase} --watch` };
  }
  if (assessment.reason === "collect-only") {
    return { isTest: true, testRun: false, category: "collect-only", runner: runner.key, pattern: `${runner.patternBase} --collect-only` };
  }
  if (assessment.reason === "build-only") {
    return { isTest: true, testRun: false, category: "build-only", runner: runner.key, pattern: `${runner.patternBase} --no-run` };
  }
  // `go test -bench/-fuzz/-list` is not a unit-test run.
  return notTest;
}

function isScriptTestLike(scriptToken: string): boolean {
  const base = basenameWord(scriptToken).toLowerCase();
  if (!/\.(?:sh|bash|zsh|js|mjs|cjs|ts|mts|cts|py|rb|pl)$/.test(base) && !base.includes("/")) return false;
  if (/(^|[-_.])tests?(?:[-_.]|$)/i.test(base)) return true;
  return /(^|\/)tests?\//i.test(scriptToken);
}

function classifySegment(segment: string): SegmentClassification {
  const rawTokens = looseTokens(segment);
  if (!rawTokens || rawTokens.length === 0) {
    return { isTest: false, testRun: false, category: null, runner: null, pattern: null };
  }
  let tokens = stripWrappers(stripRedirections(rawTokens));
  if (tokens.length === 0) return { isTest: false, testRun: false, category: null, runner: null, pattern: null };

  const first = basenameWord(tokens[0] as string);
  const rawFirst = tokens[0] as string;

  // `cd repo && npm test` is split before classification; a standalone cd is not a test.
  if (first === "cd" || first === "pushd" || first === "popd") {
    return { isTest: false, testRun: false, category: null, runner: null, pattern: null };
  }

  // Unwrap `bash -lc "npm test"` / `sh -c '...'` one level.
  if (["bash", "sh", "zsh"].includes(first)) {
    const cIndex = tokens.findIndex((token, index) => index > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(token));
    if (cIndex >= 1 && tokens[cIndex + 1] !== undefined) {
      return classifyTestCommand(tokens[cIndex + 1] as string).isTest
        ? classifyTestCommand(tokens[cIndex + 1] as string).invocations[0] ?? { isTest: false, testRun: false, category: null, runner: null, pattern: null }
        : { isTest: false, testRun: false, category: null, runner: null, pattern: null };
    }
  }

  const afterUnwrap = unwrapRunnerTokens(tokens);
  if (afterUnwrap.length !== tokens.length) {
    const unwrapped = classifySegment(joinTokens(afterUnwrap));
    if (unwrapped.isTest) return unwrapped;
    tokens = afterUnwrap;
    if (tokens.length === 0) {
      return { isTest: false, testRun: false, category: null, runner: null, pattern: null };
    }
  }
  if (tokens.length === 0) {
    return { isTest: false, testRun: false, category: null, runner: null, pattern: null };
  }
  const effectiveFirst = basenameWord(tokens[0] as string);

  if (PACKAGE_MANAGERS.has(effectiveFirst)) {
    const pm = classifyPackageManager(tokens);
    if (pm.isTest) return pm;
  }
  if (effectiveFirst === "make") {
    const make = classifyMake(tokens);
    if (make.isTest) return make;
  }
  if (effectiveFirst === "mocha") {
    const mocha = classifyMocha(tokens);
    if (mocha.isTest) return mocha;
  }
  if (effectiveFirst === "deno") {
    const deno = classifyDeno(tokens);
    if (deno.isTest) return deno;
  }
  const unittest = classifyUnittest(tokens);
  if (unittest.isTest) return unittest;

  const direct = classifyDirectRunner(tokens);
  if (direct.isTest) return direct;

  // Scripts that invoke tests but whose internal scope cannot be classified.
  if (["bash", "sh", "zsh", "node", "tsx", "ts-node", "bun", "python", "python3"].includes(effectiveFirst)) {
    let scriptIndex = 1;
    while (scriptIndex < tokens.length && (tokens[scriptIndex] as string).startsWith("-")) scriptIndex += 1;
    const script = tokens[scriptIndex];
    if (script && isScriptTestLike(script)) {
      return { isTest: true, testRun: true, category: "unknown", runner: "script", pattern: "script <test-script>", reason: "script-scope-unknown" };
    }
  }
  if ((rawFirst.startsWith("./") || rawFirst.includes("/")) && isScriptTestLike(rawFirst)) {
    return { isTest: true, testRun: true, category: "unknown", runner: "script", pattern: "script <test-script>", reason: "script-scope-unknown" };
  }

  return { isTest: false, testRun: false, category: null, runner: null, pattern: null };
}

export function classifyTestCommand(command: string): TestCommandClassification {
  const raw = typeof command === "string" ? command.trim() : "";
  if (!raw) {
    return { isTest: false, testRun: false, category: null, runner: null, pattern: null, segments: 0, categories: [], invocations: [] };
  }
  const segments = splitShellSegments(raw);
  const invocations: SegmentClassification[] = [];
  for (const segment of segments) {
    const result = classifySegment(segment);
    if (result.isTest) invocations.push(result);
  }
  if (invocations.length === 0) {
    return { isTest: false, testRun: false, category: null, runner: null, pattern: null, segments: 0, categories: [], invocations: [] };
  }
  const primary = invocations.find((item) => item.testRun) ?? (invocations[0] as SegmentClassification);
  return {
    isTest: true,
    testRun: primary.testRun,
    category: primary.category,
    runner: primary.runner,
    pattern: primary.pattern,
    segments: invocations.length,
    categories: invocations.map((item) => item.category as TestCategory),
    invocations,
  };
}

// ---------------------------------------------------------------------------
// Session discovery and parsing
// ---------------------------------------------------------------------------

export function defaultRoots(): RootSpec[] {
  const home = os.homedir();
  return [
    { label: "pi", kind: "primary", dir: path.join(home, ".pi", "agent", "sessions") },
    { label: "pi-gentle-agents", kind: "subagent", dir: path.join(home, ".pi", "agent", "gentle-agents", "sessions") },
    { label: "gentle-shell", kind: "primary", dir: path.join(home, ".gentle-shell", "agent", "sessions") },
    { label: "gentle-shell-gentle-agents", kind: "subagent", dir: path.join(home, ".gentle-shell", "agent", "gentle-agents", "sessions") },
  ];
}

function walkJsonl(rootDir: string, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      walkJsonl(fullPath, out);
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      out.push(fullPath);
    }
  }
}

export async function discoverSessionFiles(roots: readonly RootSpec[]): Promise<SessionFileSpec[]> {
  const files: SessionFileSpec[] = [];
  for (const root of roots) {
    if (!fs.existsSync(root.dir)) continue;
    const found: string[] = [];
    walkJsonl(root.dir, found);
    found.sort();
    for (const fullPath of found) {
      const relPath = path.relative(root.dir, fullPath).split(path.sep).join("/");
      files.push({
        path: fullPath,
        relPath,
        harness: root.label,
        rootKind: root.kind,
        fileId: crypto.createHash("sha256").update(`${root.label}:${relPath}`).digest("hex").slice(0, 10),
      });
    }
  }
  return files;
}

interface RawToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  order: number;
  lineIndex: number;
  blockIndex: number;
  messageIndex: number;
  stepIndex: number | null;
  taskTurn: number | null;
  callTimeMs: number | null;
  rawName: string;
}

interface RawToolResult {
  toolCallId: string;
  toolName: string;
  eventTimeMs: number | null;
  messageTimeMs: number | null;
  durationMs: number | null;
  isError: boolean;
}

interface ExplicitExecution {
  startMs: number | null;
  endMs: number | null;
}

const EDIT_TOOL_NAMES = new Set(["edit", "write", "multi_edit", "edit_file", "write_file", "create_file", "str_replace"]);
const WRITE_TOOL_NAMES = new Set(["write", "write_file", "create_file"]);

function parseArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

function extractStringField(args: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

function numberField(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function roleOf(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower === "toolresult" || lower === "tool_result" || lower === "tool") return "toolResult";
  if (lower === "assistant" || lower === "user" || lower === "system" || lower === "developer") return lower;
  return "other";
}

export async function parseSessionFile(filePath: string, meta: { harness: string; fileId: string; rootKind?: string }): Promise<ParsedSession> {
  const toolCalls: RawToolCall[] = [];
  const results = new Map<string, RawToolResult>();
  const explicitExec = new Map<string, ExplicitExecution>();
  const turns: ParsedTurn[] = [];
  const toolMix: Record<string, number> = {};
  let lineCount = 0;
  let malformedLines = 0;
  let firstTs: number | null = null;
  let lastTs: number | null = null;
  let assistantMessages = 0;
  let userMessages = 0;
  let currentUserTurn = -1;
  let sessionCwd: string | null = null;
  let toolOrder = 0;
  let usageMessages = 0;
  let usageMissingAssistantMessages = 0;
  let currentTaskTurn: number | null = null;

  const updateTime = (time: number | null): void => {
    if (time === null) return;
    if (firstTs === null || time < firstTs) firstTs = time;
    if (lastTs === null || time > lastTs) lastTs = time;
  };

  const stream = fs.createReadStream(filePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line) continue;
      lineCount += 1;
      let record: Record<string, unknown>;
      try {
        const parsed = JSON.parse(line);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          malformedLines += 1;
          continue;
        }
        record = parsed as Record<string, unknown>;
      } catch {
        malformedLines += 1;
        continue;
      }

      const recordType = String(record.type ?? record.kind ?? record.event ?? "");
      const outerTime = parseTimestamp(record.timestamp ?? record.ts);
      updateTime(outerTime);

      if (recordType === "session") {
        const cwd = record.cwd;
        if (typeof cwd === "string" && cwd.length > 0) sessionCwd = cwd;
        continue;
      }

      if (/^(?:tool_execution_(?:start|end)|tool_call_(?:start|end)|tool_use_(?:start|end))$/.test(recordType)) {
        const data = record.data && typeof record.data === "object" ? (record.data as Record<string, unknown>) : {};
        const idValue = record.toolCallId ?? record.tool_call_id ?? record.id ?? data.toolCallId ?? data.tool_call_id ?? data.id;
        if (typeof idValue === "string" || typeof idValue === "number") {
          const id = String(idValue);
          const time = parseTimestamp(record.timestamp ?? record.ts ?? data.timestamp ?? data.ts);
          const entry = explicitExec.get(id) ?? { startMs: null, endMs: null };
          if (recordType.endsWith("start")) entry.startMs = time ?? entry.startMs;
          else entry.endMs = time ?? entry.endMs;
          explicitExec.set(id, entry);
        }
        continue;
      }

      const wrappedMessage = record.message && typeof record.message === "object" ? (record.message as Record<string, unknown>) : null;
      let message: Record<string, unknown> | null = null;
      if (recordType === "message" && wrappedMessage) message = wrappedMessage;
      else if (wrappedMessage) message = wrappedMessage;
      else if (typeof record.role === "string") message = record;
      if (!message) continue;

      const role = roleOf(String(message.role ?? message.type ?? ""));
      const msgTime = parseTimestamp(message.timestamp ?? message.ts);
      const messageTime = outerTime ?? msgTime;
      updateTime(messageTime);
      const durationMs = numberField(message.durationMs ?? message.duration_ms ?? record.durationMs ?? record.duration_ms);

      if (role === "user" && !wrappedMessage?.toolCallId) {
        // Count actual user prompts; tool_result user blocks are handled below.
        const blocks = Array.isArray(message.content) ? (message.content as unknown[]) : [];
        const hasToolResultBlock = blocks.some((block) => block && typeof block === "object" && ((block as Record<string, unknown>).type === "tool_result"));
        if (!hasToolResultBlock) {
          userMessages += 1;
          currentUserTurn += 1;
        }
      }

      let stepIndex: number | null = null;
      let taskTurn: number | null = currentTaskTurn;
      if (role === "assistant") {
        if (currentUserTurn < 0) {
          currentUserTurn = 0;
          taskTurn = 0;
          currentTaskTurn = 0;
        } else {
          taskTurn = currentUserTurn;
          currentTaskTurn = currentUserTurn;
        }
        stepIndex = assistantMessages;
        assistantMessages += 1;
        const usage = parseUsage(message.usage ?? record.usage);
        if (usage) usageMessages += 1;
        else usageMissingAssistantMessages += 1;
        turns.push({
          stepIndex,
          taskTurn,
          usage,
          hasTestCommand: false,
          hasBash: false,
          hasEdit: false,
        });
      } else if (role === "toolResult" || role === "tool") {
        taskTurn = currentTaskTurn ?? 0;
      } else if (role === "user") {
        taskTurn = currentUserTurn;
      }

      const messageIndex = lineCount;
      const blocks = Array.isArray(message.content) ? (message.content as unknown[]) : [];
      const toolCallBlocks: Array<Record<string, unknown>> = [];
      for (const block of blocks) {
        if (!block || typeof block !== "object") continue;
        const typed = block as Record<string, unknown>;
        if (typed.type === "toolCall" || typed.type === "tool_call" || typed.type === "tool_use") {
          toolCallBlocks.push(typed);
        }
      }
      if (Array.isArray(message.tool_calls)) {
        for (const block of message.tool_calls as unknown[]) {
          if (block && typeof block === "object") toolCallBlocks.push(block as Record<string, unknown>);
        }
      }

      if (role === "assistant") {
        let blockIndex = 0;
        for (const block of toolCallBlocks) {
          const fn = block.function && typeof block.function === "object" ? (block.function as Record<string, unknown>) : null;
          const nameRaw = block.name ?? block.toolName ?? fn?.name;
          const name = typeof nameRaw === "string" ? nameRaw : "unknown";
          const idRaw = block.id ?? block.toolCallId ?? block.tool_use_id ?? block.tool_call_id ?? `auto-${lineCount}-${blockIndex}`;
          const id = String(idRaw);
          const argsRaw = block.arguments ?? block.input ?? block.args ?? fn?.arguments;
          const args = parseArguments(argsRaw);
          toolCalls.push({
            id,
            name: name.toLowerCase(),
            rawName: name,
            args,
            order: toolOrder,
            lineIndex: lineCount,
            blockIndex,
            messageIndex,
            stepIndex,
            taskTurn,
            callTimeMs: messageTime,
          });
          toolOrder += 1;
          blockIndex += 1;
        }
      } else if (role === "toolResult" || role === "tool") {
        const toolCallIdRaw = message.toolCallId ?? message.tool_call_id ?? message.tool_use_id ?? message.id;
        if (toolCallIdRaw !== undefined) {
          const toolCallId = String(toolCallIdRaw);
          const toolNameRaw = message.toolName ?? message.name ?? "";
          const result: RawToolResult = {
            toolCallId,
            toolName: typeof toolNameRaw === "string" ? toolNameRaw : "",
            eventTimeMs: messageTime,
            messageTimeMs: msgTime,
            durationMs,
            isError: Boolean(message.isError ?? message.is_error ?? false),
          };
          results.set(toolCallId, result);
        }
      } else {
        // Claude-style tool_result blocks inside any role.
        for (const block of blocks) {
          if (!block || typeof block !== "object") continue;
          const typed = block as Record<string, unknown>;
          if (typed.type !== "tool_result") continue;
          const idRaw = typed.tool_use_id ?? typed.toolCallId ?? typed.tool_call_id ?? typed.id;
          if (idRaw === undefined) continue;
          results.set(String(idRaw), {
            toolCallId: String(idRaw),
            toolName: typeof typed.name === "string" ? typed.name : "",
            eventTimeMs: messageTime,
            messageTimeMs: msgTime,
            durationMs,
            isError: Boolean(typed.is_error ?? typed.isError ?? false),
          });
        }
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }

  const usage = zeroUsage();
  const testTurnUsage = zeroUsage();
  const bashTurnUsage = zeroUsage();
  const editTurnUsage = zeroUsage();
  let testTurnCount = 0;
  let bashTurnCount = 0;
  let editTurnCount = 0;

  const testCommands: TestCommandEvent[] = [];
  const nonRunTestCommands: TestModeEvent[] = [];
  const editEvents: EditEvent[] = [];
  const bashEvents: BashToolEvent[] = [];
  let bashCalls = 0;
  let bashBackgroundCalls = 0;
  let codemodeCalls = 0;
  let editCalls = 0;
  let writeCalls = 0;
  let codeEditCalls = 0;
  let testFileEditCalls = 0;
  let toolCallsMissingResult = 0;
  let backgroundTestCommands = 0;
  let testCommandTimeSumMs = 0;
  let bashWallUnionMs = 0;
  const testIntervals: Array<{ start: number; end: number }> = [];
  const bashIntervals: Array<{ start: number; end: number }> = [];
  const timedTestDurations: number[] = [];
  const rawHashCounts: Record<string, number> = {};
  const patternCounts: Record<string, number> = {};

  for (const call of toolCalls) {
    toolMix[call.rawName] = (toolMix[call.rawName] ?? 0) + 1;
    const result = results.get(call.id);
    if (!result) toolCallsMissingResult += 1;

    const explicit = explicitExec.get(call.id);
    let startMs: number | null = null;
    let endMs: number | null = null;
    let durationMs: number | null = null;
    if (explicit && explicit.startMs !== null && explicit.endMs !== null && explicit.endMs >= explicit.startMs) {
      startMs = explicit.startMs;
      endMs = explicit.endMs;
      durationMs = endMs - startMs;
    } else {
      const resultEnd =
        result?.eventTimeMs ??
        (result?.messageTimeMs !== null && result?.messageTimeMs !== undefined && result.durationMs !== null
          ? result.messageTimeMs + result.durationMs
          : null);
      const resultDuration = result?.durationMs ?? null;
      if (resultDuration !== null && resultDuration >= 0) {
        durationMs = resultDuration;
        endMs = resultEnd ?? (call.callTimeMs !== null ? call.callTimeMs + resultDuration : null);
        if (endMs !== null) startMs = endMs - resultDuration;
        if (startMs !== null && call.callTimeMs !== null && startMs < call.callTimeMs) {
          startMs = call.callTimeMs;
          endMs = call.callTimeMs + resultDuration;
        }
      } else if (call.callTimeMs !== null && resultEnd !== null && resultEnd >= call.callTimeMs) {
        startMs = call.callTimeMs;
        endMs = resultEnd;
        durationMs = endMs - startMs;
      }
    }

    const name = call.name;
    const isBash = name === "bash" || name === "shell" || name === "run_bash";
    const isBashBackground = name === "bash_background";
    const isBashLike = isBash || isBashBackground;
    const isCodemode = name === "codemode";
    const isEdit = EDIT_TOOL_NAMES.has(name);

    if (isCodemode) codemodeCalls += 1;
    if (isBashLike) {
      if (isBashBackground) bashBackgroundCalls += 1;
      else bashCalls += 1;
    }

    if (isBashLike) {
      const command = extractStringField(call.args, ["command", "cmd", "script"]) ?? "";
      const classification = classifyTestCommand(command);
      const timingAvailable = !isBashBackground;
      if (isBash && timingAvailable && durationMs !== null && startMs !== null && endMs !== null && endMs >= startMs) {
        bashEvents.push({
          id: call.id,
          order: call.order,
          callTimeMs: call.callTimeMs,
          startMs,
          endMs,
          durationMs,
          sourceTool: name,
          isTest: classification.isTest && classification.testRun,
          stepIndex: call.stepIndex,
          taskTurn: call.taskTurn,
        });
        bashIntervals.push({ start: startMs, end: endMs });
      }
      if (classification.isTest && classification.category !== null) {
        if (classification.testRun) {
          const effectiveDuration = timingAvailable ? durationMs : null;
          const effectiveStart = timingAvailable ? startMs : null;
          const effectiveEnd = timingAvailable ? endMs : null;
          const event: TestCommandEvent = {
            id: call.id,
            pattern: classification.pattern ?? "<unknown>",
            category: classification.category,
            testRun: true,
            segments: classification.segments,
            runner: classification.runner,
            order: call.order,
            callTimeMs: call.callTimeMs,
            startMs: effectiveStart,
            endMs: effectiveEnd,
            durationMs: effectiveDuration,
            timingAvailable,
            sourceTool: name,
            stepIndex: call.stepIndex,
            taskTurn: call.taskTurn,
            blockIndex: call.blockIndex,
            isError: result?.isError ?? false,
            rawHash: rollingHash(command.trim()),
          };
          testCommands.push(event);
          if (isBashBackground) backgroundTestCommands += 1;
          if (effectiveDuration !== null && effectiveStart !== null && effectiveEnd !== null && effectiveEnd >= effectiveStart) {
            timedTestDurations.push(effectiveDuration);
            testCommandTimeSumMs += effectiveDuration;
            testIntervals.push({ start: effectiveStart, end: effectiveEnd });
          }
          rawHashCounts[event.rawHash] = (rawHashCounts[event.rawHash] ?? 0) + 1;
          patternCounts[event.pattern] = (patternCounts[event.pattern] ?? 0) + 1;
        } else {
          nonRunTestCommands.push({
            id: call.id,
            pattern: classification.pattern ?? "<unknown>",
            category: classification.category,
            runner: classification.runner,
            order: call.order,
            callTimeMs: call.callTimeMs,
            durationMs: timingAvailable ? durationMs : null,
            sourceTool: name,
          });
        }
      }
    }

    if (isEdit) {
      editCalls += 1;
      const isWrite = WRITE_TOOL_NAMES.has(name);
      if (isWrite) writeCalls += 1;
      const filePath = extractStringField(call.args, ["path", "file_path", "filePath", "file", "target_file"]);
      const extension = extensionOf(filePath);
      const isCode = extension !== null && CODE_EXTENSIONS.has(extension);
      const isTestFile = isTestFilePath(filePath);
      if (isCode) codeEditCalls += 1;
      if (isTestFile) testFileEditCalls += 1;
      editEvents.push({
        id: call.id,
        order: call.order,
        callTimeMs: call.callTimeMs,
        stepIndex: call.stepIndex,
        taskTurn: call.taskTurn,
        blockIndex: call.blockIndex,
        isWrite,
        isCode,
        isTestFile,
        extension,
      });
    }

    if (call.stepIndex !== null) {
      const turn = turns[call.stepIndex];
      if (turn) {
        if (isBashLike) turn.hasBash = true;
        if (isEdit) turn.hasEdit = true;
        if (isBashLike) {
          const command = extractStringField(call.args, ["command", "cmd", "script"]) ?? "";
          // Classification is deterministic; only mark test turn for test-run commands.
          const check = classifyTestCommand(command);
          if (check.isTest && check.testRun) turn.hasTestCommand = true;
        }
      }
    }
  }

  for (const turn of turns) {
    if (!turn.usage) continue;
    addUsage(usage, turn.usage);
    if (turn.hasTestCommand) {
      addUsage(testTurnUsage, turn.usage);
      testTurnCount += 1;
    }
    if (turn.hasBash) {
      addUsage(bashTurnUsage, turn.usage);
      bashTurnCount += 1;
    }
    if (turn.hasEdit) {
      addUsage(editTurnUsage, turn.usage);
      editTurnCount += 1;
    }
  }

  testIntervals.sort((a, b) => a.start - b.start || a.end - b.end);
  const testWallUnionMs = mergeIntervals(testIntervals);
  const timedTestSum = timedTestDurations.reduce((acc, value) => acc + value, 0);
  const testOverlapMs = Math.max(0, timedTestSum - testWallUnionMs);
  bashWallUnionMs = mergeIntervals(bashIntervals);

  const wallMs = firstTs !== null && lastTs !== null ? Math.max(0, lastTs - firstTs) : null;

  const batchStats = computeMissedActionBatches(toolCalls, results, assistantMessages);

  const parsed: ParsedSession = {
    fileId: meta.fileId,
    harness: meta.harness,
    rootKind: meta.rootKind ?? "primary",
    project: projectFromCwd(sessionCwd),
    lineCount,
    malformedLines,
    firstTs,
    lastTs,
    wallMs,
    missingTimestamps: firstTs === null || lastTs === null,
    assistantMessages,
    userMessages,
    toolCalls: toolCalls.length,
    toolMix,
    bashCalls,
    bashBackgroundCalls,
    codemodeCalls,
    missedActionBatchRuns: batchStats.missedActionBatchRuns,
    missedActionBatchCalls: batchStats.missedActionBatchCalls,
    sameResponseGroupedActionCalls: batchStats.sameResponseGroupedActionCalls,
    editCalls,
    writeCalls,
    codeEditCalls,
    testFileEditCalls,
    editEvents,
    testCommands,
    nonRunTestCommands,
    bashEvents,
    turns,
    usage,
    usageMessages,
    usageMissingAssistantMessages,
    testTurnUsage,
    bashTurnUsage,
    editTurnUsage,
    testTurnCount,
    bashTurnCount,
    editTurnCount,
    testCommandTimeSumMs,
    testWallUnionMs,
    testOverlapMs,
    bashWallUnionMs,
    testMissingDurationCount: testCommands.length - timedTestDurations.length,
    backgroundTestCommands,
    toolCallsMissingResult,
    rawHashCounts,
    patternCounts,
    behavior: computeSessionBehavior([], []),
    hook: {
      codeEdits: 0,
      estimatedHookRuns: 0,
      capped: false,
      replaceableFilteredTests: 0,
      replaceableObservedDurationMs: 0,
      fullTestsAfterCodeEdit: 0,
      editsWithoutFollowingTest: 0,
      estimatedHookWallMs: null,
    },
  };
  parsed.behavior = computeSessionBehavior(editEvents, testCommands);
  parsed.hook = computeSessionHookModel(editEvents, testCommands, null);
  return parsed;
}

// ---------------------------------------------------------------------------
// Conservative missed-action-batch candidates
// ---------------------------------------------------------------------------

interface MissedActionBatchStats {
  missedActionBatchRuns: number;
  missedActionBatchCalls: number;
  sameResponseGroupedActionCalls: number;
}

interface NormalizedActionPath {
  segments: string[];
  absolute: boolean;
}

function normalizeActionPath(raw: string | null): NormalizedActionPath | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith("/") || trimmed.endsWith("\\")) return null;
  // Glob, variable or escaping targets are ambiguous and never qualify.
  if (/[*?[\]{}!$\0]/.test(trimmed)) return null;
  const normalized = trimmed.replaceAll("\\", "/");
  const segments = normalized.split("/").filter((part) => part !== "" && part !== ".");
  if (segments.length === 0 || segments.some((part) => part === "..")) return null;
  return { segments, absolute: normalized.startsWith("/") };
}

function actionPathsConflict(a: NormalizedActionPath, b: NormalizedActionPath): boolean {
  // Mixed absolute/relative forms cannot be proven disjoint.
  if (a.absolute !== b.absolute) return true;
  const shorter = a.segments.length <= b.segments.length ? a.segments : b.segments;
  const longer = shorter === a.segments ? b.segments : a.segments;
  return shorter.every((segment, index) => segment === longer[index]);
}

function computeMissedActionBatches(
  toolCalls: readonly RawToolCall[],
  results: ReadonlyMap<string, RawToolResult>,
  assistantMessages: number,
): MissedActionBatchStats {
  const byStep = new Map<number, RawToolCall[]>();
  for (const call of toolCalls) {
    if (call.stepIndex === null) continue;
    const list = byStep.get(call.stepIndex) ?? [];
    list.push(call);
    byStep.set(call.stepIndex, list);
  }
  let missedActionBatchRuns = 0;
  let missedActionBatchCalls = 0;
  let sameResponseGroupedActionCalls = 0;
  let current: Array<NormalizedActionPath & { taskTurn: number }> = [];
  const flush = (): void => {
    if (current.length >= 2) {
      missedActionBatchRuns += 1;
      missedActionBatchCalls += current.length;
    }
    current = [];
  };
  for (let step = 0; step < assistantMessages; step += 1) {
    const responseCalls = byStep.get(step) ?? [];
    const actionCalls = responseCalls.filter((call) => EDIT_TOOL_NAMES.has(call.name));
    if (actionCalls.length >= 2) sameResponseGroupedActionCalls += actionCalls.length;
    let qualifying: (NormalizedActionPath & { taskTurn: number }) | null = null;
    if (responseCalls.length === 1) {
      const call = responseCalls[0] as RawToolCall;
      if (EDIT_TOOL_NAMES.has(call.name) && call.taskTurn !== null) {
        const path = normalizeActionPath(extractStringField(call.args, ["path", "file_path", "filePath", "file", "target_file"]));
        const result = results.get(call.id);
        // Without an associated non-error result, success is uncertain: never qualify.
        // Opaque codemode/shell forms are not parsed here and never reach this branch.
        if (path && result && !result.isError) qualifying = { ...path, taskTurn: call.taskTurn };
      }
    }
    if (!qualifying) {
      flush();
      continue;
    }
    if (current.length > 0 && (current[0]?.taskTurn !== qualifying.taskTurn || current.some((prior) => actionPathsConflict(prior, qualifying)))) {
      flush();
    }
    current.push(qualifying);
  }
  flush();
  return { missedActionBatchRuns, missedActionBatchCalls, sameResponseGroupedActionCalls };
}

// ---------------------------------------------------------------------------
// Behavior and hook modeling
// ---------------------------------------------------------------------------

function computeSessionBehavior(editEvents: readonly EditEvent[], testCommands: readonly TestCommandEvent[]): SessionBehavior {
  const edits = [...editEvents].sort((a, b) => a.order - b.order);
  const tests = [...testCommands].sort((a, b) => a.order - b.order);
  let beforeAnyEdit = 0;
  let afterEditSameAssistantTurn = 0;
  let afterEditLaterAssistantTurnSameUserTurn = 0;
  let afterEditLaterAssistantTurnLaterUserTurn = 0;
  let testsAfterLastEdit = 0;
  let consecutiveTestsWithoutInterveningEdit = 0;
  let maxConsecutiveTestStreak = 0;
  let currentStreak = 0;
  const timeBetweenLastEditAndTestMs: number[] = [];
  const lastEdit = edits.length > 0 ? edits[edits.length - 1] : null;

  for (const test of tests) {
    const priorEdits = edits.filter((edit) => edit.order < test.order);
    const lastPriorEdit = priorEdits.length > 0 ? priorEdits[priorEdits.length - 1] : null;
    if (!lastPriorEdit) {
      beforeAnyEdit += 1;
    } else if (lastPriorEdit.stepIndex !== null && lastPriorEdit.stepIndex === test.stepIndex) {
      afterEditSameAssistantTurn += 1;
    } else if (lastPriorEdit.taskTurn !== null && lastPriorEdit.taskTurn === test.taskTurn) {
      afterEditLaterAssistantTurnSameUserTurn += 1;
    } else {
      afterEditLaterAssistantTurnLaterUserTurn += 1;
    }
    if (lastPriorEdit && lastPriorEdit.callTimeMs !== null && test.callTimeMs !== null && test.callTimeMs >= lastPriorEdit.callTimeMs) {
      timeBetweenLastEditAndTestMs.push(test.callTimeMs - lastPriorEdit.callTimeMs);
    }
    if (lastEdit && test.order > lastEdit.order) testsAfterLastEdit += 1;
  }

  // Merge edits/tests in transcript order to count consecutive tests and edit->test cycles.
  const merged = [
    ...edits.map((edit) => ({ type: "edit" as const, order: edit.order, blockIndex: edit.blockIndex })),
    ...tests.map((test) => ({ type: "test" as const, order: test.order, blockIndex: test.blockIndex })),
  ].sort((a, b) => a.order - b.order || a.blockIndex - b.blockIndex);
  let editRunOpen = false;
  let editToTestCycles = 0;
  for (const event of merged) {
    if (event.type === "edit") {
      editRunOpen = true;
      currentStreak = 0;
    } else {
      if (editRunOpen) {
        editToTestCycles += 1;
        editRunOpen = false;
      }
      currentStreak = currentStreak === 0 ? 1 : currentStreak + 1;
      if (currentStreak > 1) consecutiveTestsWithoutInterveningEdit += 1;
      if (currentStreak > maxConsecutiveTestStreak) maxConsecutiveTestStreak = currentStreak;
    }
  }

  const testsPerEditDistribution = { zero: 0, one: 0, twoOrMore: 0 };
  let editsWithFollowingTest = 0;
  let editsWithZeroFollowingTest = 0;
  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index] as EditEvent;
    const nextEdit = edits[index + 1];
    const count = tests.filter((test) => test.order > edit.order && (!nextEdit || test.order < nextEdit.order)).length;
    if (count === 0) {
      testsPerEditDistribution.zero += 1;
      editsWithZeroFollowingTest += 1;
    } else if (count === 1) {
      testsPerEditDistribution.one += 1;
      editsWithFollowingTest += 1;
    } else {
      testsPerEditDistribution.twoOrMore += 1;
      editsWithFollowingTest += 1;
    }
  }

  let label: BehaviorLabel = "other";
  if (tests.length === 0) label = "no-tests";
  else if (edits.length === 0) label = "tests-without-edits";
  else if (testsAfterLastEdit === tests.length) label = "final-suite-only";
  else if (beforeAnyEdit > 0 && editToTestCycles >= 2) label = "test-early-and-iterative";
  else if (beforeAnyEdit > 0) label = "test-early";
  else if (editToTestCycles >= 2) label = "iterative";
  else if (editToTestCycles === 1) label = "single-edit-test-cycle";

  return {
    label,
    testCommands: tests.length,
    edits: edits.length,
    beforeAnyEdit,
    afterEditSameAssistantTurn,
    afterEditLaterAssistantTurnSameUserTurn,
    afterEditLaterAssistantTurnLaterUserTurn,
    afterEditLaterAssistantTurn: afterEditLaterAssistantTurnSameUserTurn + afterEditLaterAssistantTurnLaterUserTurn,
    testsAfterLastEdit,
    consecutiveTestsWithoutInterveningEdit,
    maxConsecutiveTestStreak,
    editToTestCycles,
    testsPerEditDistribution,
    editsWithFollowingTest,
    editsWithZeroFollowingTest,
    timeBetweenLastEditAndTestMs,
    testEarly: beforeAnyEdit > 0,
    iterative: editToTestCycles >= 2,
    trailingOnly: tests.length > 0 && edits.length > 0 && testsAfterLastEdit === tests.length,
  };
}

function computeSessionHookModel(
  editEvents: readonly EditEvent[],
  testCommands: readonly TestCommandEvent[],
  medianFocusedDurationMs: number | null,
): SessionHookModel {
  const codeEdits = editEvents.filter((edit) => edit.isCode).sort((a, b) => a.order - b.order);
  const tests = [...testCommands].sort((a, b) => a.order - b.order);
  const hookRuns = Math.min(codeEdits.length, HOOK_RUN_CAP_PER_SESSION);
  let replaceableFilteredTests = 0;
  let replaceableObservedDurationMs = 0;
  let fullTestsAfterCodeEdit = 0;
  for (const test of tests) {
    const priorCodeEdit = codeEdits.some((edit) => edit.order < test.order);
    if (!priorCodeEdit) continue;
    if (test.category === "filtered") {
      replaceableFilteredTests += 1;
      if (test.durationMs !== null) replaceableObservedDurationMs += test.durationMs;
    } else if (test.category === "full") {
      fullTestsAfterCodeEdit += 1;
    }
  }
  let editsWithoutFollowingTest = 0;
  for (let index = 0; index < codeEdits.length; index += 1) {
    const edit = codeEdits[index] as EditEvent;
    const nextEdit = codeEdits[index + 1];
    const hasFollowing = tests.some((test) => test.order > edit.order && (!nextEdit || test.order < nextEdit.order));
    if (!hasFollowing) editsWithoutFollowingTest += 1;
  }
  return {
    codeEdits: codeEdits.length,
    estimatedHookRuns: hookRuns,
    capped: codeEdits.length > HOOK_RUN_CAP_PER_SESSION,
    replaceableFilteredTests,
    replaceableObservedDurationMs,
    fullTestsAfterCodeEdit,
    editsWithoutFollowingTest,
    estimatedHookWallMs: medianFocusedDurationMs === null ? null : hookRuns * medianFocusedDurationMs,
  };
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

interface AggregateOptions {
  generatedAt?: string;
  sources: AggregatedReport["sources"];
  hookOverheadEvidence?: Record<string, unknown>;
}

function durationStatsFromCommands(commands: readonly TestCommandEvent[]): Record<string, number | null> {
  const durations = commands.map((command) => command.durationMs).filter((value): value is number => value !== null && value >= 0);
  return summaryStats(durations);
}

export function aggregateSessions(sessions: readonly ParsedSession[], options: AggregateOptions): AggregatedReport {
  const totalUsage = zeroUsage();
  const testTurnUsage = zeroUsage();
  const bashTurnUsage = zeroUsage();
  const editTurnUsage = zeroUsage();

  const totals = {
    sessionsDiscovered: options.sources.discoveredFiles,
    sessionsParsed: sessions.length,
    sessionsWithTests: 0,
    sessionsWithEdits: 0,
    sessionsWithUsage: 0,
    sessionsMissingTimestamps: 0,
    sessionsCappedHookRuns: 0,
    userMessages: 0,
    assistantMessages: 0,
    assistantTurns: 0,
    toolCalls: 0,
    bashCalls: 0,
    bashBackgroundCalls: 0,
    codemodeCalls: 0,
    missedActionBatchRuns: 0,
    missedActionBatchCalls: 0,
    sameResponseGroupedActionCalls: 0,
    editCalls: 0,
    writeCalls: 0,
    codeEditCalls: 0,
    testFileEditCalls: 0,
    testCommands: 0,
    testCategories: { full: 0, filtered: 0, unknown: 0 },
    nonRunTestCommands: { watch: 0, "collect-only": 0, "build-only": 0 },
    testCommandInvocations: 0,
    multiTestSegmentCalls: 0,
    testMissingDurationCount: 0,
    backgroundTestCommands: 0,
    toolCallsMissingResult: 0,
    malformedLines: 0,
    totalSessionWallMs: 0,
    sessionsWithWallMs: 0,
    globalTimeSpanMs: null as number | null,
    totalTestCommandTimeSumMs: 0,
    totalTestWallUnionMs: 0,
    totalTestOverlapMs: 0,
    totalBashWallUnionMs: 0,
    totalEditToTestCycles: 0,
    totalEditsWithFollowingTest: 0,
    totalEditsWithZeroFollowingTest: 0,
    totalConsecutiveTests: 0,
    totalTestsAfterLastEdit: 0,
    totalTestsBeforeAnyEdit: 0,
    totalTestsAfterEditSameTurn: 0,
    totalTestsAfterEditLaterTurnSameUserTurn: 0,
    totalTestsAfterEditLaterTurnLaterUserTurn: 0,
    totalTestsAfterEditLaterTurn: 0,
    totalTestsInSessionsWithTests: 0,
    usageMessages: 0,
    usageMissingAssistantMessages: 0,
    testTurnCount: 0,
    bashTurnCount: 0,
    editTurnCount: 0,
  };

  const behaviorLabels: Record<string, number> = {
    "no-tests": 0,
    "tests-without-edits": 0,
    "final-suite-only": 0,
    "test-early-and-iterative": 0,
    "test-early": 0,
    iterative: 0,
    "single-edit-test-cycle": 0,
    other: 0,
  };
  const testsPerEditDistribution = { zero: 0, one: 0, twoOrMore: 0 };
  const timeBetweenLastEditAndTestMs: number[] = [];
  const testsPerSessionWithTests: number[] = [];
  const testsPerSessionAll: number[] = [];
  const testDurationAll: number[] = [];
  const testDurationFocused: number[] = [];
  const testDurationFull: number[] = [];
  const editToTestCyclesPerSession: number[] = [];
  const hookRunsPerSession: number[] = [];
  const testsPerUserTurnWithTests: number[] = [];
  const patternAggregate: Record<string, { count: number; sessions: number; categories: Record<string, number> }> = {};
  const projectAggregates = new Map<string, Record<string, unknown>>();
  const sessionRows: Array<Record<string, unknown>> = [];

  const repeatedIdentical = {
    sessionsWithRepeats: 0,
    repeatedCommandGroups: 0,
    repeatExtraInvocations: 0,
    repeatedInvocations: 0,
  };
  const repeatedNormalized: Record<string, { occurrences: number; sessions: number }> = {};

  let sessionsUsingFull = 0;
  let sessionsUsingFiltered = 0;
  let sessionsOnlyFull = 0;
  let sessionsOnlyFiltered = 0;
  let sessionsBoth = 0;
  let sessionsUnknownOnly = 0;

  for (const session of sessions) {
    addUsage(totalUsage, session.usage);
    addUsage(testTurnUsage, session.testTurnUsage);
    addUsage(bashTurnUsage, session.bashTurnUsage);
    addUsage(editTurnUsage, session.editTurnUsage);

    totals.usageMessages += session.usageMessages;
    totals.usageMissingAssistantMessages += session.usageMissingAssistantMessages;
    totals.testTurnCount += session.testTurnCount;
    totals.bashTurnCount += session.bashTurnCount;
    totals.editTurnCount += session.editTurnCount;
    totals.userMessages += session.userMessages;
    totals.assistantMessages += session.assistantMessages;
    totals.assistantTurns += session.assistantMessages;
    totals.toolCalls += session.toolCalls;
    totals.bashCalls += session.bashCalls;
    totals.bashBackgroundCalls += session.bashBackgroundCalls;
    totals.codemodeCalls += session.codemodeCalls;
    totals.missedActionBatchRuns += session.missedActionBatchRuns;
    totals.missedActionBatchCalls += session.missedActionBatchCalls;
    totals.sameResponseGroupedActionCalls += session.sameResponseGroupedActionCalls;
    totals.editCalls += session.editCalls;
    totals.writeCalls += session.writeCalls;
    totals.codeEditCalls += session.codeEditCalls;
    totals.testFileEditCalls += session.testFileEditCalls;
    totals.testCommands += session.testCommands.length;
    for (const command of session.testCommands) {
      totals.testCommandInvocations += command.segments;
      if (command.segments > 1) totals.multiTestSegmentCalls += 1;
    }
    totals.testMissingDurationCount += session.testMissingDurationCount;
    totals.backgroundTestCommands += session.backgroundTestCommands;
    totals.toolCallsMissingResult += session.toolCallsMissingResult;
    totals.malformedLines += session.malformedLines;
    totals.totalTestCommandTimeSumMs += session.testCommandTimeSumMs;
    totals.totalTestWallUnionMs += session.testWallUnionMs;
    totals.totalTestOverlapMs += session.testOverlapMs;
    totals.totalBashWallUnionMs += session.bashWallUnionMs;
    totals.totalEditToTestCycles += session.behavior.editToTestCycles;
    totals.totalEditsWithFollowingTest += session.behavior.editsWithFollowingTest;
    totals.totalEditsWithZeroFollowingTest += session.behavior.editsWithZeroFollowingTest;
    totals.totalConsecutiveTests += session.behavior.consecutiveTestsWithoutInterveningEdit;
    totals.totalTestsAfterLastEdit += session.behavior.testsAfterLastEdit;
    totals.totalTestsBeforeAnyEdit += session.behavior.beforeAnyEdit;
    totals.totalTestsAfterEditSameTurn += session.behavior.afterEditSameAssistantTurn;
    totals.totalTestsAfterEditLaterTurnSameUserTurn += session.behavior.afterEditLaterAssistantTurnSameUserTurn;
    totals.totalTestsAfterEditLaterTurnLaterUserTurn += session.behavior.afterEditLaterAssistantTurnLaterUserTurn;
    totals.totalTestsAfterEditLaterTurn += session.behavior.afterEditLaterAssistantTurn;
    if (session.wallMs !== null) {
      totals.totalSessionWallMs += session.wallMs;
      totals.sessionsWithWallMs += 1;
    }
    if (session.missingTimestamps) totals.sessionsMissingTimestamps += 1;
    if (session.usageMessages > 0) totals.sessionsWithUsage += 1;
    if (session.testCommands.length > 0) totals.sessionsWithTests += 1;
    if (session.editCalls > 0) totals.sessionsWithEdits += 1;
    if (session.testCommands.length > 0) totals.totalTestsInSessionsWithTests += session.testCommands.length;

    for (const command of session.testCommands) {
      totals.testCategories[command.category] += 1;
      if (command.durationMs !== null && command.durationMs >= 0) {
        testDurationAll.push(command.durationMs);
        if (command.category === "filtered") testDurationFocused.push(command.durationMs);
        if (command.category === "full") testDurationFull.push(command.durationMs);
      }
      const entry = patternAggregate[command.pattern] ?? { count: 0, sessions: 0, categories: {} };
      entry.count += 1;
      entry.categories[command.category] = (entry.categories[command.category] ?? 0) + 1;
      patternAggregate[command.pattern] = entry;
    }
    // Sessions per pattern (deduplicate per session).
    const seenPatterns = new Set<string>();
    for (const command of session.testCommands) {
      if (seenPatterns.has(command.pattern)) continue;
      seenPatterns.add(command.pattern);
      const entry = patternAggregate[command.pattern] ?? { count: 0, sessions: 0, categories: {} };
      entry.sessions += 1;
      patternAggregate[command.pattern] = entry;
    }
    for (const command of session.nonRunTestCommands) {
      const key = command.category;
      if (key === "watch" || key === "collect-only" || key === "build-only") totals.nonRunTestCommands[key] += 1;
    }

    const exactCounts = Object.values(session.rawHashCounts);
    const repeatedExact = exactCounts.filter((count) => count > 1);
    if (repeatedExact.length > 0) {
      repeatedIdentical.sessionsWithRepeats += 1;
      repeatedIdentical.repeatedCommandGroups += repeatedExact.length;
      for (const count of repeatedExact) {
        repeatedIdentical.repeatExtraInvocations += count - 1;
        repeatedIdentical.repeatedInvocations += count;
      }
    }
    for (const [pattern, count] of Object.entries(session.patternCounts)) {
      if (count <= 1) continue;
      const entry = repeatedNormalized[pattern] ?? { occurrences: 0, sessions: 0 };
      entry.occurrences += count;
      entry.sessions += 1;
      repeatedNormalized[pattern] = entry;
    }

    const categories = session.testCommands.map((command) => command.category);
    const hasFull = categories.includes("full");
    const hasFiltered = categories.includes("filtered");
    const hasUnknown = categories.includes("unknown");
    if (hasFull) sessionsUsingFull += 1;
    if (hasFiltered) sessionsUsingFiltered += 1;
    if (hasFull && hasFiltered) sessionsBoth += 1;
    else if (hasFull && !hasFiltered && !hasUnknown) sessionsOnlyFull += 1;
    else if (hasFiltered && !hasFull && !hasUnknown) sessionsOnlyFiltered += 1;
    else if (hasUnknown && !hasFull && !hasFiltered) sessionsUnknownOnly += 1;

    behaviorLabels[session.behavior.label] = (behaviorLabels[session.behavior.label] ?? 0) + 1;
    testsPerEditDistribution.zero += session.behavior.testsPerEditDistribution.zero;
    testsPerEditDistribution.one += session.behavior.testsPerEditDistribution.one;
    testsPerEditDistribution.twoOrMore += session.behavior.testsPerEditDistribution.twoOrMore;
    timeBetweenLastEditAndTestMs.push(...session.behavior.timeBetweenLastEditAndTestMs);
    testsPerSessionAll.push(session.testCommands.length);
    if (session.testCommands.length > 0) testsPerSessionWithTests.push(session.testCommands.length);
    editToTestCyclesPerSession.push(session.behavior.editToTestCycles);
    hookRunsPerSession.push(session.hook.estimatedHookRuns);

    const perTurn = new Map<number, number>();
    for (const command of session.testCommands) {
      const key = command.taskTurn ?? 0;
      perTurn.set(key, (perTurn.get(key) ?? 0) + 1);
    }
    for (const count of perTurn.values()) testsPerUserTurnWithTests.push(count);

    const projectKey = `${session.project}::${session.harness}`;
    const projectEntry =
      projectAggregates.get(projectKey) ??
      ({
        project: session.project,
        harness: session.harness,
        sessions: 0,
        sessionsWithTests: 0,
        sessionsWithEdits: 0,
        sessionWallMs: 0,
        assistantTurns: 0,
        toolCalls: 0,
        bashCalls: 0,
        editCalls: 0,
        codeEditCalls: 0,
        testCommands: 0,
        full: 0,
        filtered: 0,
        unknown: 0,
        testWallUnionMs: 0,
        testCommandTimeSumMs: 0,
        tokens: zeroUsage(),
        testTurnTokens: zeroUsage(),
        behaviorLabels: {} as Record<string, number>,
      } as Record<string, unknown>);
    projectEntry.sessions = (projectEntry.sessions as number) + 1;
    if (session.testCommands.length > 0) projectEntry.sessionsWithTests = (projectEntry.sessionsWithTests as number) + 1;
    if (session.editCalls > 0) projectEntry.sessionsWithEdits = (projectEntry.sessionsWithEdits as number) + 1;
    projectEntry.sessionWallMs = (projectEntry.sessionWallMs as number) + (session.wallMs ?? 0);
    projectEntry.assistantTurns = (projectEntry.assistantTurns as number) + session.assistantMessages;
    projectEntry.toolCalls = (projectEntry.toolCalls as number) + session.toolCalls;
    projectEntry.bashCalls = (projectEntry.bashCalls as number) + session.bashCalls;
    projectEntry.editCalls = (projectEntry.editCalls as number) + session.editCalls;
    projectEntry.codeEditCalls = (projectEntry.codeEditCalls as number) + session.codeEditCalls;
    projectEntry.testCommands = (projectEntry.testCommands as number) + session.testCommands.length;
    projectEntry.full = (projectEntry.full as number) + totalsDelta(session, "full");
    projectEntry.filtered = (projectEntry.filtered as number) + totalsDelta(session, "filtered");
    projectEntry.unknown = (projectEntry.unknown as number) + totalsDelta(session, "unknown");
    projectEntry.testWallUnionMs = (projectEntry.testWallUnionMs as number) + session.testWallUnionMs;
    projectEntry.testCommandTimeSumMs = (projectEntry.testCommandTimeSumMs as number) + session.testCommandTimeSumMs;
    addUsage(projectEntry.tokens as TokenUsage, session.usage);
    addUsage(projectEntry.testTurnTokens as TokenUsage, session.testTurnUsage);
    const projectLabels = projectEntry.behaviorLabels as Record<string, number>;
    projectLabels[session.behavior.label] = (projectLabels[session.behavior.label] ?? 0) + 1;
    projectAggregates.set(projectKey, projectEntry);

    sessionRows.push({
      id: session.fileId,
      harness: session.harness,
      rootKind: session.rootKind,
      project: session.project,
      wallMs: session.wallMs,
      missingTimestamps: session.missingTimestamps,
      assistantTurns: session.assistantMessages,
      userMessages: session.userMessages,
      toolCalls: session.toolCalls,
      bashCalls: session.bashCalls,
      bashBackgroundCalls: session.bashBackgroundCalls,
      codemodeCalls: session.codemodeCalls,
      missedActionBatchRuns: session.missedActionBatchRuns,
      missedActionBatchCalls: session.missedActionBatchCalls,
      sameResponseGroupedActionCalls: session.sameResponseGroupedActionCalls,
      editCalls: session.editCalls,
      codeEditCalls: session.codeEditCalls,
      testCommands: session.testCommands.length,
      full: totalsDelta(session, "full"),
      filtered: totalsDelta(session, "filtered"),
      unknown: totalsDelta(session, "unknown"),
      nonRunTestCommands: session.nonRunTestCommands.length,
      testCommandTimeSumMs: session.testCommandTimeSumMs,
      testWallUnionMs: session.testWallUnionMs,
      testShareOfSessionWall: rate(session.testWallUnionMs, session.wallMs ?? 0),
      testTurnTokenShare: rate(session.testTurnUsage.totalTokens, session.usage.totalTokens),
      usageMessages: session.usageMessages,
      assistantMessages: session.assistantMessages,
      behavior: session.behavior.label,
      testsAfterLastEdit: session.behavior.testsAfterLastEdit,
      editToTestCycles: session.behavior.editToTestCycles,
      consecutiveTests: session.behavior.consecutiveTestsWithoutInterveningEdit,
      codeEdits: session.hook.codeEdits,
      estimatedHookRuns: session.hook.estimatedHookRuns,
      replaceableFilteredTests: session.hook.replaceableFilteredTests,
      estimatedHookWallMs: session.hook.estimatedHookWallMs,
      repeatedIdenticalInvocations: repeatedExact.reduce((acc, count) => acc + count, 0),
      malformedLines: session.malformedLines,
      toolCallsMissingResult: session.toolCallsMissingResult,
    });
  }

  // Hook model.
  const totalCodeEdits = sessions.reduce((acc, session) => acc + session.editEvents.filter((edit) => edit.isCode).length, 0);
  const totalCodeTestFileEdits = sessions.reduce(
    (acc, session) => acc + session.editEvents.filter((edit) => edit.isCode && edit.isTestFile).length,
    0,
  );
  const hookRunsRaw = totalCodeEdits;
  const totalEstimatedHookRuns = sessions.reduce((acc, session) => acc + session.hook.estimatedHookRuns, 0);
  const sessionsCappedHookRuns = sessions.filter((session) => session.hook.capped).length;
  totals.sessionsCappedHookRuns = sessionsCappedHookRuns;
  const focusedStats = summaryStats(testDurationFocused);
  const fullStats = summaryStats(testDurationFull);
  const allTestStats = summaryStats(testDurationAll);
  const medianFocusedDurationMs = focusedStats.median as number | null;
  const fallbackToAll = medianFocusedDurationMs === null;
  const effectiveMedianFocused = fallbackToAll ? (allTestStats.median as number | null) : medianFocusedDurationMs;
  const estimatedAddedWallMs = effectiveMedianFocused === null ? null : totalEstimatedHookRuns * effectiveMedianFocused;
  const replaceableObservedWallMs = sessions.reduce((acc, session) => acc + session.hook.replaceableObservedDurationMs, 0);
  const replaceableFilteredTests = sessions.reduce((acc, session) => acc + session.hook.replaceableFilteredTests, 0);
  const fullTestsAfterCodeEdit = sessions.reduce((acc, session) => acc + session.hook.fullTestsAfterCodeEdit, 0);
  const editsWithoutFollowingTest = sessions.reduce((acc, session) => acc + session.hook.editsWithoutFollowingTest, 0);
  const sessionsWhereHookRunsExceedObservedTests = sessions.filter(
    (session) => session.hook.estimatedHookRuns > session.testCommands.length,
  ).length;
  const sessionsWithTestsAfterCodeEdit = sessions.filter(
    (session) => session.testCommands.some((test) => session.editEvents.some((edit) => edit.isCode && edit.order < test.order)),
  ).length;

  // Refresh per-session hook wall estimate now that the aggregate median is known.
  for (const session of sessions) {
    session.hook.estimatedHookWallMs = effectiveMedianFocused === null ? null : session.hook.estimatedHookRuns * effectiveMedianFocused;
  }

  const hookOverheadEvidence =
    options.hookOverheadEvidence ??
    loadPerfBaselineEvidence();

  const medianSteadyHookP50 =
    hookOverheadEvidence.available === true && typeof hookOverheadEvidence.medianSteadyEditP50Ms === "number"
      ? (hookOverheadEvidence.medianSteadyEditP50Ms as number)
      : null;
  const estimatedAddedWallUsingSteadyHookP50 =
    medianSteadyHookP50 === null ? null : totalEstimatedHookRuns * medianSteadyHookP50;

  const hookModel = {
    assumptions: [
      "one hook run per code edit/write tool call (edit/write whose path has a source-code-like extension, including test files)",
      `hook runs capped at ${HOOK_RUN_CAP_PER_SESSION} per session`,
      "each hook run takes the observed median filtered (focused) test-command duration from this dataset; no selection/cache savings, overlap or map-build overhead is included",
      "only edit/write-style tools are treated as edits; code embedded in codemode scripts or shell commands is not counted",
      "background bash test launches are counted as commands but have no measured execution duration",
      "a filtered test command after a code edit is treated as potentially replaceable by the edit-time hook; full-suite tests after edits are treated as likely still needed",
    ],
    capPerSession: HOOK_RUN_CAP_PER_SESSION,
    sessionsWithCodeEdits: sessions.filter((session) => session.hook.codeEdits > 0).length,
    sessionsWithCodeEditsAndTests: sessionsWithTestsAfterCodeEdit,
    totalCodeEdits,
    totalCodeTestFileEdits,
    totalEstimatedHookRunsRaw: hookRunsRaw,
    totalEstimatedHookRuns,
    sessionsCapped: sessionsCappedHookRuns,
    medianFocusedDurationMs: effectiveMedianFocused,
    medianFocusedDurationMsRaw: medianFocusedDurationMs,
    focusedDurationSampleCount: focusedStats.count,
    usedAllTestMedianFallback: fallbackToAll,
    medianFullDurationMs: fullStats.median,
    fullDurationSampleCount: fullStats.count,
    medianAllTestDurationMs: allTestStats.median,
    allTestDurationSampleCount: allTestStats.count,
    estimatedAddedWallMs,
    estimatedAddedWallShareOfObservedTestWall: rate(estimatedAddedWallMs ?? 0, totals.totalTestWallUnionMs),
    estimatedAddedWallShareOfSessionWall: rate(estimatedAddedWallMs ?? 0, totals.totalSessionWallMs),
    potentiallyReplaceableFilteredTestCommands: replaceableFilteredTests,
    potentiallyReplaceableObservedWallMs: replaceableObservedWallMs,
    fullTestsAfterCodeEdit,
    editsWithoutFollowingTest,
    estimatedNetWallMsIfReplacesFiltered: estimatedAddedWallMs === null ? null : estimatedAddedWallMs - replaceableObservedWallMs,
    sessionsWhereHookRunsExceedObservedTests,
    hookRunsPerSession: summaryStats(hookRunsPerSession),
    hookOverheadEvidence,
    sensitivityUsingPerfSteadyHookP50: {
      medianSteadyEditP50Ms: medianSteadyHookP50,
      estimatedAddedWallMs: estimatedAddedWallUsingSteadyHookP50,
      shareOfObservedTestWall: rate(estimatedAddedWallUsingSteadyHookP50 ?? 0, totals.totalTestWallUnionMs),
      shareOfSessionWall: rate(estimatedAddedWallUsingSteadyHookP50 ?? 0, totals.totalSessionWallMs),
      note: medianSteadyHookP50 === null ? "perf baseline not available" : "applies measured perf-baseline steady edit hook p50 to every modeled hook run; reference only, different repositories/workloads",
    },
  };

  const testTurnShare = {
    input: rate(testTurnUsage.input, totalUsage.input),
    output: rate(testTurnUsage.output, totalUsage.output),
    cacheRead: rate(testTurnUsage.cacheRead, totalUsage.cacheRead),
    cacheWrite: rate(testTurnUsage.cacheWrite, totalUsage.cacheWrite),
    totalTokens: rate(testTurnUsage.totalTokens, totalUsage.totalTokens),
    costUsd: rate(testTurnUsage.costUsd, totalUsage.costUsd),
  };
  const bashTurnShare = {
    input: rate(bashTurnUsage.input, totalUsage.input),
    output: rate(bashTurnUsage.output, totalUsage.output),
    totalTokens: rate(bashTurnUsage.totalTokens, totalUsage.totalTokens),
    costUsd: rate(bashTurnUsage.costUsd, totalUsage.costUsd),
  };
  const editTurnShare = {
    input: rate(editTurnUsage.input, totalUsage.input),
    output: rate(editTurnUsage.output, totalUsage.output),
    totalTokens: rate(editTurnUsage.totalTokens, totalUsage.totalTokens),
    costUsd: rate(editTurnUsage.costUsd, totalUsage.costUsd),
  };
  const testCategoryShares = {
    full: rate(totals.testCategories.full, totals.testCommands),
    filtered: rate(totals.testCategories.filtered, totals.testCommands),
    unknown: rate(totals.testCategories.unknown, totals.testCommands),
  };

  const totalBehaviorTests = totals.testCommands;
  const sessionsWithMissedActionBatchRuns = sessions.filter((session) => session.missedActionBatchRuns > 0).length;
  const missedActionBatching = {
    missedActionBatchRuns: totals.missedActionBatchRuns,
    missedActionBatchCalls: totals.missedActionBatchCalls,
    definition:
      "missedActionBatchRuns counts maximal runs of at least two consecutive qualifying assistant responses in the same user turn; a qualifying response has exactly one native edit/write call and no other tool calls, a known non-glob/non-escaping target path, and an associated non-error result; run targets must be pairwise non-conflicting (distinct paths, neither an ancestor of the other, same absolute/relative form). missedActionBatchCalls counts the qualifying actions in those runs and is NOT alleged savings.",
    caveats: [
      "One assistant response with multiple native action siblings is already grouped, not a miss; those calls are counted separately as sameResponseGroupedActionCalls and break a candidate run.",
      "Any intervening read/search/test/bash/codemode/unknown or text-only response, a missing or error result, an ambiguous/missing/glob/escaping path, mixed absolute/relative forms, conflicting paths, or a user-turn boundary breaks or excludes a run; excluded sequences are not proven misses.",
      "Codemode and shell/batch scripts are opaque: nested calls are not parsed statically as runtime evidence and unknown nested activity is not treated as zero. codemodeCallsNotInspected retains the existing codemode count and non-inspection disclosure.",
      "Without an associated result, success is uncertain and the call never qualifies.",
    ],
    sessionsWithMissedActionBatchRuns,
    shareOfSessionsWithMissedActionBatchRuns: rate(sessionsWithMissedActionBatchRuns, sessions.length),
    shareOfNativeActionCalls: rate(totals.missedActionBatchCalls, totals.editCalls),
    sameResponseGroupedActionCalls: totals.sameResponseGroupedActionCalls,
    codemodeCallsNotInspected: totals.codemodeCalls,
    denominators: {
      nativeActionCalls: totals.editCalls,
      assistantResponses: totals.assistantMessages,
      userMessages: totals.userMessages,
      sessionsParsed: sessions.length,
      codemodeCallsNotInspected: totals.codemodeCalls,
    },
  };
  const behavior = {
    definition: {
      assistantTurn: "one assistant model response message (all tool calls in that message share it)",
      userTurn: "messages between actual user prompts",
      beforeAnyEdit: "test command with no earlier edit/write tool call in the same session",
      sameAssistantTurn: "edit/write precedes a test command in the same assistant message",
      laterAssistantTurn: "edit/write occurred in an earlier assistant message (same or later user turn)",
      afterLastEdit: "test command after the final edit/write tool call in the session (final verification)",
      editToTestCycle: "a run of one or more edits followed by one or more tests before the next edit",
      missedActionBatch: missedActionBatching.definition,
    },
    missedActionBatching,
    relativeToEdits: {
      beforeAnyEdit: totals.totalTestsBeforeAnyEdit,
      afterEditSameAssistantTurn: totals.totalTestsAfterEditSameTurn,
      afterEditLaterAssistantTurnSameUserTurn: totals.totalTestsAfterEditLaterTurnSameUserTurn,
      afterEditLaterAssistantTurnLaterUserTurn: totals.totalTestsAfterEditLaterTurnLaterUserTurn,
      afterEditLaterAssistantTurn: totals.totalTestsAfterEditLaterTurn,
      percentagesOfTestCommands: {
        beforeAnyEdit: rate(totals.totalTestsBeforeAnyEdit, totalBehaviorTests),
        afterEditSameAssistantTurn: rate(totals.totalTestsAfterEditSameTurn, totalBehaviorTests),
        afterEditLaterAssistantTurnSameUserTurn: rate(totals.totalTestsAfterEditLaterTurnSameUserTurn, totalBehaviorTests),
        afterEditLaterAssistantTurnLaterUserTurn: rate(totals.totalTestsAfterEditLaterTurnLaterUserTurn, totalBehaviorTests),
        afterEditLaterAssistantTurn: rate(totals.totalTestsAfterEditLaterTurn, totalBehaviorTests),
        afterLastEdit: rate(totals.totalTestsAfterLastEdit, totalBehaviorTests),
      },
    },
    testsAfterLastEdit: totals.totalTestsAfterLastEdit,
    sessionsWithTrailingTestsAfterLastEdit: sessions.filter((session) => session.behavior.testsAfterLastEdit > 0).length,
    consecutiveTestsWithoutInterveningEdit: totals.totalConsecutiveTests,
    maxConsecutiveTestStreak: Math.max(0, ...sessions.map((session) => session.behavior.maxConsecutiveTestStreak)),
    editToTestCycles: {
      total: totals.totalEditToTestCycles,
      perSession: summaryStats(editToTestCyclesPerSession),
      sessionsWithAtLeastOneCycle: sessions.filter((session) => session.behavior.editToTestCycles > 0).length,
    },
    testsPerEditDistribution,
    editsWithFollowingTest: totals.totalEditsWithFollowingTest,
    editsWithZeroFollowingTest: totals.totalEditsWithZeroFollowingTest,
    shareOfEditsWithFollowingTest: rate(totals.totalEditsWithFollowingTest, totals.editCalls),
    timeBetweenLastEditAndTestMs: summaryStats(timeBetweenLastEditAndTestMs),
    behaviorLabels,
    behaviorLabelShareOfSessions: Object.fromEntries(
      Object.entries(behaviorLabels).map(([label, count]) => [label, rate(count, sessions.length)]),
    ),
    behaviorLabelShareOfSessionsWithTests: Object.fromEntries(
      Object.entries(behaviorLabels).map(([label, count]) => [
        label,
        label === "no-tests" ? null : rate(count, totals.sessionsWithTests),
      ]),
    ),
    testsPerSessionWithTests: summaryStats(testsPerSessionWithTests),
    testsPerSessionAll: summaryStats(testsPerSessionAll),
    testsPerUserTurnWithTests: summaryStats(testsPerUserTurnWithTests),
    testCommandDurationsMs: allTestStats,
    fullCommandDurationsMs: fullStats,
    focusedCommandDurationsMs: focusedStats,
  };

  const cost = {
    totalUsage,
    testTurnUsage,
    otherTurnUsage: subtractUsage(totalUsage, testTurnUsage),
    bashTurnUsage,
    editTurnUsage,
    testTurnTokenShare: testTurnShare,
    bashTurnTokenShare: bashTurnShare,
    editTurnTokenShare: editTurnShare,
    turns: {
      assistantTurns: totals.assistantMessages,
      testCommandTurns: totals.testTurnCount,
      bashTurns: totals.bashTurnCount,
      editTurns: totals.editTurnCount,
      shareOfTurnsWithTestCommands: rate(totals.testTurnCount, totals.assistantMessages),
      shareOfTurnsWithBash: rate(totals.bashTurnCount, totals.assistantMessages),
      shareOfTurnsWithEdits: rate(totals.editTurnCount, totals.assistantMessages),
    },
    perTestCommand: {
      wallTimeMedianMs: allTestStats.median,
      wallTimeMeanMs: allTestStats.mean,
      totalRecordedCostUsd: totals.testCommands > 0 ? totalUsage.costUsd / totals.testCommands : null,
      testTurnCostUsd: totals.testCommands > 0 ? testTurnUsage.costUsd / totals.testCommands : null,
      totalTokens: totals.testCommands > 0 ? totalUsage.totalTokens / totals.testCommands : null,
      testTurnTokens: totals.testCommands > 0 ? testTurnUsage.totalTokens / totals.testCommands : null,
    },
    wallTimeShares: {
      sessionWallMs: totals.totalSessionWallMs,
      bashWallUnionMs: totals.totalBashWallUnionMs,
      testWallUnionMs: totals.totalTestWallUnionMs,
      testCommandTimeSumMs: totals.totalTestCommandTimeSumMs,
      testOverlapMs: totals.totalTestOverlapMs,
      bashShareOfSessionWall: rate(totals.totalBashWallUnionMs, totals.totalSessionWallMs),
      testShareOfSessionWall: rate(totals.totalTestWallUnionMs, totals.totalSessionWallMs),
      testShareOfBashWall: rate(totals.totalTestWallUnionMs, totals.totalBashWallUnionMs),
      backgroundTestCommandsExcludedFromTiming: totals.backgroundTestCommands,
    },
    bashTokenShare: {
      tokens: bashTurnUsage,
      shareOfTotalTokens: bashTurnShare.totalTokens,
      testTokensShareOfBashTokens: rate(testTurnUsage.totalTokens, bashTurnUsage.totalTokens),
    },
    fullVsFocused: {
      sessionsUsingFull: sessionsUsingFull,
      sessionsUsingFiltered: sessionsUsingFiltered,
      sessionsBothFullAndFiltered: sessionsBoth,
      sessionsOnlyFull: sessionsOnlyFull,
      sessionsOnlyFiltered: sessionsOnlyFiltered,
      sessionsUnknownOnly: sessionsUnknownOnly,
      fullCommands: totals.testCategories.full,
      filteredCommands: totals.testCategories.filtered,
      unknownCommands: totals.testCategories.unknown,
      shares: testCategoryShares,
    },
    repeatedIdentical: {
      ...repeatedIdentical,
      shareOfTestInvocationsThatAreRepeatedExactCommands: rate(repeatedIdentical.repeatedInvocations, totals.testCommands),
      topRepeatedNormalizedPatterns: Object.entries(repeatedNormalized)
        .map(([pattern, value]) => ({ pattern, occurrences: value.occurrences, sessions: value.sessions }))
        .sort((a, b) => b.occurrences - a.occurrences || a.pattern.localeCompare(b.pattern))
        .slice(0, 15),
    },
  };

  const classification = {
    categories: totals.testCategories,
    shares: testCategoryShares,
    nonRunTestModes: totals.nonRunTestCommands,
    multiSegmentTestCalls: totals.multiTestSegmentCalls,
    topPatterns: Object.entries(patternAggregate)
      .map(([pattern, value]) => ({
        pattern,
        count: value.count,
        sessions: value.sessions,
        categories: value.categories,
      }))
      .sort((a, b) => b.count - a.count || a.pattern.localeCompare(b.pattern))
      .slice(0, 25),
    toolMix: mergeToolMix(sessions),
  };

  const projects = [...projectAggregates.values()]
    .map((entry) => {
      const tokens = entry.tokens as TokenUsage;
      const testTokens = entry.testTurnTokens as TokenUsage;
      return {
        ...entry,
        tokens: undefined,
        testTurnTokens: undefined,
        tokenUsage: tokens,
        testTurnTokenUsage: testTokens,
        testTurnTokenShare: rate(testTokens.totalTokens, tokens.totalTokens),
        testShareOfSessionWall: rate(entry.testWallUnionMs as number, entry.sessionWallMs as number),
        fullShare: rate(entry.full as number, entry.testCommands as number),
        filteredShare: rate(entry.filtered as number, entry.testCommands as number),
      };
    })
    .sort((a, b) => (b.testCommands as number) - (a.testCommands as number) || String(a.project).localeCompare(String(b.project)));

  const sessionsWithTestsSorted = [...sessionRows].sort(
    (a, b) => (b.testCommands as number) - (a.testCommands as number) || (b.wallMs as number ?? 0) - (a.wallMs as number ?? 0),
  );
  const sessionRowsFresh = sessionRows.map((row, index) => {
    const session = sessions[index];
    if (!session) return row;
    return row;
  });
  void sessionRowsFresh;

  // Recompute session rows hook wall estimates after aggregate median was resolved.
  const finalSessionRows = sessionsWithTestsSorted.map((row) => {
    const session = sessions.find((item) => item.fileId === row.id && item.harness === row.harness);
    if (!session) return row;
    return { ...row, estimatedHookWallMs: session.hook.estimatedHookWallMs };
  });

  const timeSpan =
    options.sources.timeSpan ?? {
      startMs: sessions.reduce<number | null>((min, session) => {
        if (session.firstTs === null) return min;
        return min === null || session.firstTs < min ? session.firstTs : min;
      }, null),
      endMs: sessions.reduce<number | null>((max, session) => {
        if (session.lastTs === null) return max;
        return max === null || session.lastTs > max ? session.lastTs : max;
      }, null),
    };

  const totalsWithShares = {
    ...totals,
    globalTimeSpanMs: timeSpan.startMs !== null && timeSpan.endMs !== null ? Math.max(0, timeSpan.endMs - timeSpan.startMs) : null,
    testCategoryShares,
    testMissingDurationShare: rate(totals.testMissingDurationCount, totals.testCommands),
    usageMessageShareOfAssistantMessages: rate(totals.usageMessages, totals.assistantMessages),
    sessionsWithTestsShare: rate(totals.sessionsWithTests, sessions.length),
    fullVsFocusedSessions: cost.fullVsFocused,
    coverage: {
      sessionsParsed: sessions.length,
      sessionsWithTests: totals.sessionsWithTests,
      sessionsWithEdits: totals.sessionsWithEdits,
      sessionsWithUsage: totals.sessionsWithUsage,
      sessionsMissingTimestamps: totals.sessionsMissingTimestamps,
      testCommandsWithDuration: totals.testCommands - totals.testMissingDurationCount,
      backgroundTestCommands: totals.backgroundTestCommands,
      codemodeCallsNotInspected: totals.codemodeCalls,
    },
  };

  const report: AggregatedReport = {
    schemaVersion: 1,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    sources: {
      ...options.sources,
      timeSpan: {
        startMs: timeSpan.startMs,
        endMs: timeSpan.endMs,
        start: timeSpan.startMs === null ? null : new Date(timeSpan.startMs).toISOString(),
        end: timeSpan.endMs === null ? null : new Date(timeSpan.endMs).toISOString(),
      },
    },
    totals: totalsWithShares,
    behavior,
    cost,
    classification,
    hookModel,
    projects,
    sessions: finalSessionRows,
    limitations: buildLimitations(sessions, options.sources),
  };
  return report;
}

function totalsDelta(session: ParsedSession, category: TestCategory): number {
  return session.testCommands.filter((command) => command.category === category).length;
}

function mergeToolMix(sessions: readonly ParsedSession[]): Array<{ tool: string; calls: number }> {
  const mix: Record<string, number> = {};
  for (const session of sessions) {
    for (const [tool, count] of Object.entries(session.toolMix)) {
      const safeTool = /^[A-Za-z0-9_.:-]{1,40}$/.test(tool) ? tool : "other";
      mix[safeTool] = (mix[safeTool] ?? 0) + count;
    }
  }
  return Object.entries(mix)
    .map(([tool, calls]) => ({ tool, calls }))
    .sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool));
}

function loadPerfBaselineEvidence(): Record<string, unknown> {
  if (!fs.existsSync(PERF_BASELINE_PATH)) {
    return {
      available: false,
      source: "benchmarks/autotest/reports/perf-baseline.json",
      note: "perf baseline report absent at analysis time; hook overhead not included",
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(PERF_BASELINE_PATH, "utf8")) as Record<string, unknown>;
    const repos = Array.isArray(raw.repos) ? (raw.repos as Array<Record<string, unknown>>) : [];
    const measured: Array<Record<string, unknown>> = [];
    for (const repo of repos) {
      const hook = repo.hook && typeof repo.hook === "object" ? (repo.hook as Record<string, unknown>) : null;
      if (!hook || hook.status !== "measured") continue;
      const steady = hook.steadyEdit && typeof hook.steadyEdit === "object" ? (hook.steadyEdit as Record<string, unknown>) : null;
      const testFile = hook.testFileEdit && typeof hook.testFileEdit === "object" ? (hook.testFileEdit as Record<string, unknown>) : null;
      const steadyTotal = steady?.total && typeof steady.total === "object" ? (steady.total as Record<string, unknown>) : null;
      const testFileTotal = testFile?.total && typeof testFile.total === "object" ? (testFile.total as Record<string, unknown>) : null;
      const cold = hook.coldFirstEdit && typeof hook.coldFirstEdit === "object" ? (hook.coldFirstEdit as Record<string, unknown>) : null;
      measured.push({
        repo: typeof repo.id === "string" ? repo.id : "<repo>",
        steadyEditP50Ms: typeof steadyTotal?.p50 === "number" ? steadyTotal.p50 : null,
        testFileEditP50Ms: typeof testFileTotal?.p50 === "number" ? testFileTotal.p50 : null,
        coldFirstEditMs: typeof cold?.totalMs === "number" ? cold.totalMs : null,
      });
    }
    const steadyValues = measured
      .map((entry) => entry.steadyEditP50Ms)
      .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    const testFileValues = measured
      .map((entry) => entry.testFileEditP50Ms)
      .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    return {
      available: true,
      source: "benchmarks/autotest/reports/perf-baseline.json",
      mode: raw.mode ?? null,
      iterations: raw.iterations ?? null,
      measuredRepos: measured,
      medianSteadyEditP50Ms: quantile(steadyValues, 0.5),
      medianTestFileEditP50Ms: quantile(testFileValues, 0.5),
      note: "measured hook timings from a separate benchmark on temp copies of repo fixtures; includes map ensure/runner/parse/store phases for that fixture workload",
    };
  } catch {
    return {
      available: false,
      source: "benchmarks/autotest/reports/perf-baseline.json",
      note: "perf baseline present but unreadable at analysis time; hook overhead not included",
    };
  }
}

function buildLimitations(sessions: readonly ParsedSession[], sources: AggregatedReport["sources"]): string[] {
  const missingTimestamps = sessions.filter((session) => session.missingTimestamps).length;
  const missingUsage = sessions.reduce((acc, session) => acc + session.usageMissingAssistantMessages, 0);
  const missingDurations = sessions.reduce((acc, session) => acc + session.testMissingDurationCount, 0);
  const background = sessions.reduce((acc, session) => acc + session.backgroundTestCommands, 0);
  const codemode = sessions.reduce((acc, session) => acc + session.codemodeCalls, 0);
  const missedActionBatchRuns = sessions.reduce((acc, session) => acc + session.missedActionBatchRuns, 0);
  const malformed = sessions.reduce((acc, session) => acc + session.malformedLines, 0);
  return [
    `Sample coverage: ${sources.analyzedFiles} of ${sources.discoveredFiles} discovered JSONL session files analyzed across ${sources.roots.map((root) => `${root.label}(${root.kind},${root.files})`).join(", ") || "no roots"}; sampling=${sources.sampling.enabled ? `${sources.sampling.analyzed}/${sources.sampling.discovered} (${sources.sampling.method})` : "none (all discovered files)"}.`,
    "Roots scanned are limited to explicit local session directories (Pi sessions, Pi gentle-agents sessions, gentle-shell agent sessions, gentle-shell gentle-agents sessions). Desktop/credential/unrelated locations are not read; SQLite/other-format stores and ~/.gentle-shell/tower/*.json sessions are not included. Logs may be live and change during the snapshot.",
    "Primary and subagent transcripts are analyzed as independent session files. Orchestrator sessions record subagent_run calls rather than the worker's bash commands, so subagent files add the worker activity; aggregate totals combine both layers and per-harness breakdown separates them.",
    "No session prompts, tool output, raw commands or user paths are emitted; only aggregate numbers, normalized runner patterns and sanitized project/session labels. Repeated-command detection uses in-memory hashes.",
    "Test-command detection is heuristic and conservative: direct runner classification reuses lib/autotest/bash-command.ts; shell chains are split on operators and common wrappers (env/timeout/cd/npx/pnpm/yarn/npm exec) are unwrapped; package scripts, Make targets and custom scripts are classified as full/filtered/unknown by naming conventions. Tests invoked inside codemode JavaScript or non-bash tools are not inspected; watch/collect-only/build-only commands are reported separately and excluded from executed test-run counts.",
    "Timing: tool duration uses toolResult durationMs, explicit tool_execution_* events when present, or call-to-result timestamp deltas; session wall time is first-to-last valid event timestamp per session. Parallel/co-running test commands are unioned for wall time and summed separately for command time (overlap reported). Missing timestamps or durations are excluded from those aggregates.",
    `Data gaps in this snapshot: ${missingTimestamps} sessions missing first/last timestamps, ${missingUsage} assistant messages without usage/token fields, ${missingDurations} test commands without measured duration, ${background} background test commands counted without true execution time, ${codemode} codemode calls not inspected, ${malformed} malformed JSONL lines skipped.`,
    "Token/cost shares use recorded assistant-message usage fields only (input/output/cacheRead/cacheWrite/totalTokens and provider cost if present); turns are assistant response messages. Test-command turns are messages that issue at least one executed test command, so their tokens include all tool calls and reasoning in that message; messages missing usage are excluded from sums.",
    "Time between last edit and test is wall-clock delta between the edit tool-call timestamp and the test tool-call timestamp, so it includes model latency, user think time and any intervening non-edit tools, not just active editing time.",
    "Hook model is an estimate, not a measurement: one hook run per edit/write to a source-code-like extension (including test files), capped at 50 runs per session, each costing the observed median filtered test-command duration, with no hook selection/caching/map overhead. It does not model whether a hook result would have changed the agent's next action or replaced an agent command; replaceable counts treat filtered tests after code edits as potentially covered and full-suite trailing tests as still needed. Perf baseline hook timings, when present, come from a separate benchmark on temp fixture repos and are shown only as an external reference.",
    "Project labels are derived from session cwd basenames (worktree directories grouped to their parent repo); generic home/dev/worktree roots become <other>, missing cwd becomes <unknown>, and session ids are short hashes. Sessions with missing cwd still contribute to totals.",
    `Missed action batching (${missedActionBatchRuns} runs) is a conservative candidate count, not alleged savings: only maximal runs of at least two consecutive single-action native edit/write responses in the same user turn, with known pairwise non-conflicting disjoint paths and associated non-error results, are counted. Same-response native siblings are already grouped and excluded; reads/tests/errors/failed or unassociated mutations, ambiguous paths and user boundaries exclude or break runs. Codemode/shell nested activity is opaque and not inspected (${codemode} codemode calls not inspected), so unknown nested activity is not zero.`,
  ];
}

// ---------------------------------------------------------------------------
// Markdown rendering
// ---------------------------------------------------------------------------

function fmtNumber(value: unknown, digits = 0): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "n/a";
  if (digits === 0) return Math.round(value).toLocaleString("en-US");
  return value.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

function fmtMs(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "n/a";
  if (value < 0) return `-${fmtMs(-value)}`;
  if (value >= 60_000) return `${fmtNumber(value / 60_000, 1)} min`;
  if (value >= 1000) return `${fmtNumber(value / 1000, 2)} s`;
  return `${fmtNumber(value, 1)} ms`;
}

function fmtPct(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "n/a";
  return `${fmtNumber(value * 100, 1)}%`;
}

function markdownTable(headers: readonly string[], rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  const escape = (cell: unknown): string => String(cell).replaceAll("|", "\\|").replaceAll("\n", " ");
  const lines = [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(escape).join(" | ")} |`),
  ];
  return lines.join("\n");
}

export function renderMarkdown(report: AggregatedReport): string {
  const totals = report.totals as Record<string, any>;
  const behavior = report.behavior as Record<string, any>;
  const cost = report.cost as Record<string, any>;
  const classification = report.classification as Record<string, any>;
  const hook = report.hookModel as Record<string, any>;
  const lines: string[] = [];

  lines.push("# Session test behavior analysis");
  lines.push("");
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push("");
  lines.push(
    "Read-only aggregate analysis of real coding-agent session logs. No prompts, raw commands, tool output, credentials or personal paths are included; only numeric aggregates, normalized runner patterns and sanitized labels.",
  );
  lines.push("");
  lines.push("## Sources and coverage");
  lines.push("");
  lines.push(
    markdownTable(
      ["Source root", "Kind", "Files analyzed", "Path"],
      report.sources.roots.map((root) => [root.label, root.kind, root.files, root.pathLabel]),
    ),
  );
  lines.push("");
  lines.push(
    `- Discovered JSONL files: ${report.sources.discoveredFiles}; analyzed: ${report.sources.analyzedFiles}; malformed lines skipped: ${report.sources.malformedLines}; sampling: ${report.sources.sampling.enabled ? `${report.sources.sampling.analyzed}/${report.sources.sampling.discovered} (${report.sources.sampling.method})` : "none (all)"}.`,
  );
  lines.push(
    `- Session time span: ${report.sources.timeSpan.start ?? "n/a"} → ${report.sources.timeSpan.end ?? "n/a"} (${fmtMs(totals.globalTimeSpanMs)}); summed per-session wall time: ${fmtMs(totals.totalSessionWallMs)}.`,
  );
  lines.push(
    `- Sessions parsed: ${totals.sessionsParsed}; with tests: ${totals.sessionsWithTests}; with edits: ${totals.sessionsWithEdits}; with usage fields: ${totals.sessionsWithUsage}; missing timestamps: ${totals.sessionsMissingTimestamps}.`,
  );
  lines.push("");

  lines.push("## Key findings");
  lines.push("");
  const testDurations = behavior.testCommandDurationsMs as Record<string, any>;
  const focusedDurations = behavior.focusedCommandDurationsMs as Record<string, any>;
  lines.push(
    markdownTable(
      ["Metric", "Value"],
      [
        ["Sessions with test commands", `${totals.sessionsWithTests} / ${totals.sessionsParsed} (${fmtPct(totals.sessionsWithTestsShare)})`],
        ["Executed test commands", `${fmtNumber(totals.testCommands)} (full ${fmtNumber(totals.testCategories.full)} / filtered ${fmtNumber(totals.testCategories.filtered)} / unknown ${fmtNumber(totals.testCategories.unknown)})`],
        ["Test commands per session (with tests)", `median ${fmtNumber(behavior.testsPerSessionWithTests.median, 1)}, p90 ${fmtNumber(behavior.testsPerSessionWithTests.p90, 1)}, max ${fmtNumber(behavior.testsPerSessionWithTests.max, 1)}`],
        ["Test command duration", `median ${fmtMs(testDurations.median)}, p90 ${fmtMs(testDurations.p90)}, max ${fmtMs(testDurations.max)}; focused median ${fmtMs(focusedDurations.median)}`],
        ["Test commands before any edit / after edit same turn / later turn / after last edit", `${fmtNumber(behavior.relativeToEdits.beforeAnyEdit)} / ${fmtNumber(behavior.relativeToEdits.afterEditSameAssistantTurn)} / ${fmtNumber(behavior.relativeToEdits.afterEditLaterAssistantTurn)} / ${fmtNumber(behavior.testsAfterLastEdit)} (${fmtPct(behavior.relativeToEdits.percentagesOfTestCommands.afterLastEdit)} after last edit)`],
        ["Edit→test cycles", `total ${fmtNumber(behavior.editToTestCycles.total)}; sessions with ≥1 ${fmtNumber(behavior.editToTestCycles.sessionsWithAtLeastOneCycle)}; edits with following test ${fmtNumber(behavior.editsWithFollowingTest)} / ${fmtNumber(totals.editCalls)}`],
        ["Consecutive test commands without intervening edit", `${fmtNumber(behavior.consecutiveTestsWithoutInterveningEdit)}; max streak ${fmtNumber(behavior.maxConsecutiveTestStreak)}`],
        ["Turns containing test commands", `${fmtNumber(cost.turns.testCommandTurns)} / ${fmtNumber(cost.turns.assistantTurns)} (${fmtPct(cost.turns.shareOfTurnsWithTestCommands)})`],
        ["Token share in test-command turns (input / output / total)", `${fmtPct(cost.testTurnTokenShare.input)} / ${fmtPct(cost.testTurnTokenShare.output)} / ${fmtPct(cost.testTurnTokenShare.totalTokens)}`],
        ["Bash share of session wall time; test share of session wall time", `${fmtPct(cost.wallTimeShares.bashShareOfSessionWall)}; ${fmtPct(cost.wallTimeShares.testShareOfSessionWall)}`],
        ["Background test commands (timing excluded)", `${fmtNumber(totals.backgroundTestCommands)}`],
        ["Hook model: modeled runs / median focused duration / added wall time", `${fmtNumber(hook.totalEstimatedHookRuns)} runs / ${fmtMs(hook.medianFocusedDurationMs)} / ${fmtMs(hook.estimatedAddedWallMs)}`],
        ["Hook model: replaceable filtered tests / code edits without following test", `${fmtNumber(hook.potentiallyReplaceableFilteredTestCommands)} tests / ${fmtNumber(hook.editsWithoutFollowingTest)} edits`],
        ["Hook model: net wall if filtered tests replaced", fmtMs(hook.estimatedNetWallMsIfReplacesFiltered)],
        ["Missed action batch candidates (runs / calls, not savings)", `${fmtNumber(behavior.missedActionBatching?.missedActionBatchRuns)} / ${fmtNumber(behavior.missedActionBatching?.missedActionBatchCalls)} (${fmtPct(behavior.missedActionBatching?.shareOfNativeActionCalls)} of native action calls)`],
      ],
    ),
  );
  lines.push("");

  lines.push("## Test command mix and patterns");
  lines.push("");
  lines.push(
    markdownTable(
      ["Category", "Commands", "Share of executed test commands"],
      [
        ["full", fmtNumber(totals.testCategories.full), fmtPct(totals.testCategoryShares.full)],
        ["filtered", fmtNumber(totals.testCategories.filtered), fmtPct(totals.testCategoryShares.filtered)],
        ["unknown", fmtNumber(totals.testCategories.unknown), fmtPct(totals.testCategoryShares.unknown)],
        ["watch (not run count)", fmtNumber(totals.nonRunTestCommands.watch), "n/a"],
        ["collect-only (not run count)", fmtNumber(totals.nonRunTestCommands["collect-only"]), "n/a"],
        ["build-only (not run count)", fmtNumber(totals.nonRunTestCommands["build-only"]), "n/a"],
      ],
    ),
  );
  lines.push("");
  const fullVsFocused = cost.fullVsFocused as Record<string, any>;
  lines.push(
    `Sessions: full used=${fullVsFocused.sessionsUsingFull}, filtered used=${fullVsFocused.sessionsUsingFiltered}, both=${fullVsFocused.sessionsBothFullAndFiltered}, only-full=${fullVsFocused.sessionsOnlyFull}, only-filtered=${fullVsFocused.sessionsOnlyFiltered}, unknown-only=${fullVsFocused.sessionsUnknownOnly}.`,
  );
  lines.push("");
  lines.push(
    markdownTable(
      ["Normalized pattern", "Commands", "Sessions", "Categories"],
      classification.topPatterns.map((item: any) => [
        `\`${item.pattern}\``,
        fmtNumber(item.count),
        fmtNumber(item.sessions),
        Object.entries(item.categories).map(([key, value]) => `${key}:${value}`).join(", "),
      ]),
    ),
  );
  lines.push("");
  const repeated = cost.repeatedIdentical as Record<string, any>;
  lines.push(
    `Repeated identical test commands: ${repeated.sessionsWithRepeats} sessions, ${repeated.repeatedCommandGroups} repeated command groups, ${repeated.repeatExtraInvocations} extra invocations (${fmtPct(repeated.shareOfTestInvocationsThatAreRepeatedExactCommands)} of test commands).`,
  );
  if (Array.isArray(repeated.topRepeatedNormalizedPatterns) && repeated.topRepeatedNormalizedPatterns.length > 0) {
    lines.push("");
    lines.push(
      markdownTable(
        ["Repeated normalized pattern", "Occurrences", "Sessions"],
        repeated.topRepeatedNormalizedPatterns.map((item: any) => [`\`${item.pattern}\``, fmtNumber(item.occurrences), fmtNumber(item.sessions)]),
      ),
    );
  }
  lines.push("");

  lines.push("## When tests run relative to edits");
  lines.push("");
  lines.push(
    markdownTable(
      ["Timing category", "Test commands", "% of test commands"],
      [
        ["before any edit", fmtNumber(behavior.relativeToEdits.beforeAnyEdit), fmtPct(behavior.relativeToEdits.percentagesOfTestCommands.beforeAnyEdit)],
        ["after edit, same assistant turn", fmtNumber(behavior.relativeToEdits.afterEditSameAssistantTurn), fmtPct(behavior.relativeToEdits.percentagesOfTestCommands.afterEditSameAssistantTurn)],
        ["after edit, later assistant turn (same user turn)", fmtNumber(behavior.relativeToEdits.afterEditLaterAssistantTurnSameUserTurn), fmtPct(behavior.relativeToEdits.percentagesOfTestCommands.afterEditLaterAssistantTurnSameUserTurn)],
        ["after edit, later user turn", fmtNumber(behavior.relativeToEdits.afterEditLaterAssistantTurnLaterUserTurn), fmtPct(behavior.relativeToEdits.percentagesOfTestCommands.afterEditLaterAssistantTurnLaterUserTurn)],
        ["after edit, any later assistant turn", fmtNumber(behavior.relativeToEdits.afterEditLaterAssistantTurn), fmtPct(behavior.relativeToEdits.percentagesOfTestCommands.afterEditLaterAssistantTurn)],
        ["after last edit (final verification)", fmtNumber(behavior.testsAfterLastEdit), fmtPct(behavior.relativeToEdits.percentagesOfTestCommands.afterLastEdit)],
      ],
    ),
  );
  lines.push("");
  lines.push(
    markdownTable(
      ["Behavior label", "Sessions", "Share of all sessions"],
      Object.entries(behavior.behaviorLabels).map(([label, count]) => [
        label,
        fmtNumber(count),
        fmtPct((behavior.behaviorLabelShareOfSessions as Record<string, number>)[label]),
      ]),
    ),
  );
  lines.push("");
  const tte = behavior.timeBetweenLastEditAndTestMs as Record<string, any>;
  lines.push(
    `Edit→test cycles per session: median ${fmtNumber(behavior.editToTestCycles.perSession.median, 1)}, p90 ${fmtNumber(behavior.editToTestCycles.perSession.p90, 1)}, max ${fmtNumber(behavior.editToTestCycles.perSession.max, 1)}. Tests per edit distribution: 0=${behavior.testsPerEditDistribution.zero}, 1=${behavior.testsPerEditDistribution.one}, 2+=${behavior.testsPerEditDistribution.twoOrMore}. Time from last edit to test: median ${fmtMs(tte.median)}, p90 ${fmtMs(tte.p90)}, max ${fmtMs(tte.max)} (n=${fmtNumber(tte.count)}).`,
  );
  lines.push(
    `Per-session test commands (sessions with tests): median ${fmtNumber(behavior.testsPerSessionWithTests.median, 1)}, p90 ${fmtNumber(behavior.testsPerSessionWithTests.p90, 1)}, max ${fmtNumber(behavior.testsPerSessionWithTests.max, 1)}; per user turn with tests: median ${fmtNumber(behavior.testsPerUserTurnWithTests.median, 1)}, p90 ${fmtNumber(behavior.testsPerUserTurnWithTests.p90, 1)}, max ${fmtNumber(behavior.testsPerUserTurnWithTests.max, 1)}.`,
  );
  lines.push("");
  lines.push(
    "Definitions: assistant turn = one assistant response message; user turn = messages between actual user prompts. Test commands before any edit include sessions with no edits; after-last-edit requires at least one edit.",
  );
  lines.push("");

  lines.push("## Action batching (conservative candidates, not savings)");
  lines.push("");
  const batchingMd = (behavior.missedActionBatching ?? {}) as Record<string, any>;
  lines.push(
    markdownTable(
      ["Metric", "Value"],
      [
        ["missedActionBatchRuns", fmtNumber(batchingMd.missedActionBatchRuns)],
        ["missedActionBatchCalls (not alleged savings)", fmtNumber(batchingMd.missedActionBatchCalls)],
        ["Sessions with at least one run", `${fmtNumber(batchingMd.sessionsWithMissedActionBatchRuns)} / ${fmtNumber(batchingMd.denominators?.sessionsParsed)} (${fmtPct(batchingMd.shareOfSessionsWithMissedActionBatchRuns)})`],
        ["Share of native action calls", `${fmtPct(batchingMd.shareOfNativeActionCalls)} (denominator ${fmtNumber(batchingMd.denominators?.nativeActionCalls)} native edit/write calls)`],
        ["Same-response grouped native action calls (already batched, excluded)", fmtNumber(batchingMd.sameResponseGroupedActionCalls)],
        ["Codemode calls not inspected (opaque nested activity, not zero)", fmtNumber(batchingMd.codemodeCallsNotInspected)],
      ],
    ),
  );
  lines.push("");
  lines.push(String(batchingMd.definition ?? "No missed-action-batch definition available."));
  lines.push("");
  for (const caveat of (batchingMd.caveats as string[] | undefined) ?? []) lines.push(`- ${caveat}`);
  lines.push("");

  lines.push("## Cost, tokens and time");
  lines.push("");
  lines.push(
    markdownTable(
      ["Metric", "Total", "Test-command turns", "Share"],
      [
        ["Assistant turns", fmtNumber(cost.turns.assistantTurns), fmtNumber(cost.turns.testCommandTurns), fmtPct(cost.turns.shareOfTurnsWithTestCommands)],
        ["Input tokens", fmtNumber(cost.totalUsage.input), fmtNumber(cost.testTurnUsage.input), fmtPct(cost.testTurnTokenShare.input)],
        ["Output tokens", fmtNumber(cost.totalUsage.output), fmtNumber(cost.testTurnUsage.output), fmtPct(cost.testTurnTokenShare.output)],
        ["Cache read tokens", fmtNumber(cost.totalUsage.cacheRead), fmtNumber(cost.testTurnUsage.cacheRead), fmtPct(cost.testTurnTokenShare.cacheRead)],
        ["Total tokens", fmtNumber(cost.totalUsage.totalTokens), fmtNumber(cost.testTurnUsage.totalTokens), fmtPct(cost.testTurnTokenShare.totalTokens)],
        ["Cost (USD, provider-recorded)", fmtNumber(cost.totalUsage.costUsd, 4), fmtNumber(cost.testTurnUsage.costUsd, 4), fmtPct(cost.testTurnTokenShare.costUsd)],
        ["Wall time (union)", fmtMs(cost.wallTimeShares.sessionWallMs), fmtMs(cost.wallTimeShares.testWallUnionMs), fmtPct(cost.wallTimeShares.testShareOfSessionWall)],
      ],
    ),
  );
  lines.push("");
  lines.push(
    `Bash turns: ${fmtNumber(cost.turns.bashTurns)} (${fmtPct(cost.turns.shareOfTurnsWithBash)} of assistant turns), token share ${fmtPct(cost.bashTurnTokenShare.totalTokens)}, bash wall union ${fmtMs(cost.wallTimeShares.bashWallUnionMs)} (${fmtPct(cost.wallTimeShares.bashShareOfSessionWall)} of session wall); test share of bash wall ${fmtPct(cost.wallTimeShares.testShareOfBashWall)}. Test command time sum ${fmtMs(cost.wallTimeShares.testCommandTimeSumMs)}, overlap/co-run ${fmtMs(cost.wallTimeShares.testOverlapMs)}.`,
  );
  lines.push(
    `Per test command: median duration ${fmtMs(cost.perTestCommand.wallTimeMedianMs)}, mean ${fmtMs(cost.perTestCommand.wallTimeMeanMs)}, total tokens ${fmtNumber(cost.perTestCommand.totalTokens, 1)}, test-turn tokens ${fmtNumber(cost.perTestCommand.testTurnTokens, 1)}, recorded cost $${fmtNumber(cost.perTestCommand.totalRecordedCostUsd, 5)}, test-turn cost $${fmtNumber(cost.perTestCommand.testTurnCostUsd, 5)}.`,
  );
  lines.push("");

  lines.push("## Hook comparison modeling");
  lines.push("");
  lines.push(
    markdownTable(
      ["Modeled metric", "Value"],
      [
        ["Sessions with code edits / with tests after code edits", `${fmtNumber(hook.sessionsWithCodeEdits)} / ${fmtNumber(hook.sessionsWithCodeEditsAndTests)}`],
        ["Code edits / test-file code edits", `${fmtNumber(hook.totalCodeEdits)} / ${fmtNumber(hook.totalCodeTestFileEdits)}`],
        ["Estimated hook runs (raw / capped)", `${fmtNumber(hook.totalEstimatedHookRunsRaw)} / ${fmtNumber(hook.totalEstimatedHookRuns)} (cap ${hook.capPerSession}/session, ${fmtNumber(hook.sessionsCapped)} capped sessions)`],
        ["Observed median focused test duration", `${fmtMs(hook.medianFocusedDurationMs)} (n=${fmtNumber(hook.focusedDurationSampleCount)}${hook.usedAllTestMedianFallback ? ", fallback to all-test median" : ""})`],
        ["Observed median full test duration", `${fmtMs(hook.medianFullDurationMs)} (n=${fmtNumber(hook.fullDurationSampleCount)})`],
        ["Estimated added wall time (hook runs × median focused)", `${fmtMs(hook.estimatedAddedWallMs)} (${fmtPct(hook.estimatedAddedWallShareOfObservedTestWall)} of observed test wall, ${fmtPct(hook.estimatedAddedWallShareOfSessionWall)} of session wall)`],
        ["Potentially replaceable filtered test commands", `${fmtNumber(hook.potentiallyReplaceableFilteredTestCommands)} (observed duration ${fmtMs(hook.potentiallyReplaceableObservedWallMs)})`],
        ["Net wall time if filtered tests replaced", `${fmtMs(hook.estimatedNetWallMsIfReplacesFiltered)}`],
        ["Full tests after code edits likely still needed", fmtNumber(hook.fullTestsAfterCodeEdit)],
        ["Code edits with no following test before next edit", fmtNumber(hook.editsWithoutFollowingTest)],
        ["Sessions where modeled hook runs exceed observed tests", fmtNumber(hook.sessionsWhereHookRunsExceedObservedTests)],
      ],
    ),
  );
  lines.push("");
  lines.push("Assumptions:");
  lines.push("");
  for (const assumption of hook.assumptions as string[]) lines.push(`- ${assumption}`);
  lines.push("");
  const evidence = hook.hookOverheadEvidence as Record<string, any>;
  lines.push("### Hook overhead measured elsewhere");
  lines.push("");
  if (evidence.available === true) {
    lines.push(
      `Source: \`${evidence.source}\` (mode ${evidence.mode ?? "n/a"}, iterations ${JSON.stringify(evidence.iterations ?? "n/a")}). Measured hook timings include the benchmark's own map/runner/parse/store phases on temp fixture repos.`,
    );
    lines.push("");
    lines.push(
      markdownTable(
        ["Repo", "Steady edit hook p50", "Test-file edit hook p50", "Cold first edit"],
        (evidence.measuredRepos as Array<Record<string, unknown>>).map((repo) => [
          repo.repo,
          fmtMs(repo.steadyEditP50Ms),
          fmtMs(repo.testFileEditP50Ms),
          fmtMs(repo.coldFirstEditMs),
        ]),
      ),
    );
    lines.push("");
    lines.push(
      `Median measured steady hook p50: ${fmtMs(evidence.medianSteadyEditP50Ms)}; median test-file hook p50: ${fmtMs(evidence.medianTestFileEditP50Ms)}. Sensitivity (applied to every modeled run): ${fmtMs(hook.sensitivityUsingPerfSteadyHookP50.estimatedAddedWallMs)}.`,
    );
  } else {
    lines.push(`Perf baseline not available (${evidence.note ?? "absent"}).`);
  }
  lines.push("");

  lines.push("## Per-project breakdown");
  lines.push("");
  lines.push(
    markdownTable(
      ["Project", "Harness", "Sessions", "With tests", "Edits", "Tests", "Full", "Filtered", "Unknown", "Test wall", "Session wall", "Test wall share", "Tokens", "Test-turn token share"],
      report.projects.map((project: any) => [
        project.project,
        project.harness,
        fmtNumber(project.sessions),
        fmtNumber(project.sessionsWithTests),
        fmtNumber(project.editCalls),
        fmtNumber(project.testCommands),
        fmtNumber(project.full),
        fmtNumber(project.filtered),
        fmtNumber(project.unknown),
        fmtMs(project.testWallUnionMs),
        fmtMs(project.sessionWallMs),
        fmtPct(project.testShareOfSessionWall),
        fmtNumber(project.tokenUsage.totalTokens),
        fmtPct(project.testTurnTokenShare),
      ]),
    ),
  );
  lines.push("");

  lines.push("## Per-session breakdown (sessions with tests)");
  lines.push("");
  const sessionsWithTests = report.sessions.filter((session) => (session.testCommands as number) > 0);
  lines.push(
    "Session ids are anonymized short hashes; full per-session metrics are in the JSON report.",
  );
  lines.push("");
  lines.push(
    markdownTable(
      ["Session", "Harness", "Project", "Wall", "Turns", "Tool calls", "Bash", "Edits", "Tests", "Full", "Filtered", "Unknown", "Test wall", "Behavior", "Hook runs"],
      sessionsWithTests.slice(0, 120).map((session: any) => [
        session.id,
        session.harness,
        session.project,
        fmtMs(session.wallMs),
        fmtNumber(session.assistantTurns),
        fmtNumber(session.toolCalls),
        fmtNumber(session.bashCalls),
        fmtNumber(session.editCalls),
        fmtNumber(session.testCommands),
        fmtNumber(session.full),
        fmtNumber(session.filtered),
        fmtNumber(session.unknown),
        fmtMs(session.testWallUnionMs),
        session.behavior,
        fmtNumber(session.estimatedHookRuns),
      ]),
    ),
  );
  if (sessionsWithTests.length > 120) {
    lines.push("");
    lines.push(`Showing top 120 of ${sessionsWithTests.length} sessions with tests by test-command count; complete list in JSON.`);
  }
  lines.push("");

  lines.push("## Limitations");
  lines.push("");
  for (const limitation of report.limitations) lines.push(`- ${limitation}`);
  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export interface RunAnalysisOptions {
  roots?: RootSpec[];
  outDir?: string;
  generatedAt?: string;
  sample?: number | null;
  writeReport?: boolean;
}

function parseRootsArg(value: string): RootSpec[] {
  const roots: RootSpec[] = [];
  for (const part of value.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) {
      const label = sanitizeLabel(trimmed.slice(0, eq));
      const dir = trimmed.slice(eq + 1);
      roots.push({ label, kind: "custom", dir: path.resolve(dir) });
    } else {
      const dir = path.resolve(trimmed);
      roots.push({ label: sanitizeLabel(path.basename(dir)), kind: "custom", dir });
    }
  }
  return roots;
}

function parseCliArgs(argv: readonly string[]): RunAnalysisOptions {
  const options: RunAnalysisOptions = { roots: undefined, outDir: DEFAULT_OUT_DIR, sample: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--roots" || arg === "--root") {
      const next = argv[index + 1];
      if (next) {
        const parsed = parseRootsArg(next);
        options.roots = [...(options.roots ?? []), ...parsed];
        index += 1;
      }
    } else if (arg.startsWith("--roots=")) {
      options.roots = [...(options.roots ?? []), ...parseRootsArg(arg.slice("--roots=".length))];
    } else if (arg === "--out" || arg === "--out-dir") {
      const next = argv[index + 1];
      if (next) {
        options.outDir = path.resolve(next);
        index += 1;
      }
    } else if (arg.startsWith("--out=")) {
      options.outDir = path.resolve(arg.slice("--out=".length));
    } else if (arg === "--sample") {
      const next = Number(argv[index + 1]);
      if (Number.isFinite(next) && next > 0) options.sample = Math.floor(next);
      index += 1;
    } else if (arg.startsWith("--sample=")) {
      const parsed = Number(arg.slice("--sample=".length));
      if (Number.isFinite(parsed) && parsed > 0) options.sample = Math.floor(parsed);
    }
  }
  return options;
}

export async function runAnalysis(options: RunAnalysisOptions = {}): Promise<AggregatedReport> {
  const roots = options.roots ?? defaultRoots().filter((root) => fs.existsSync(root.dir));
  const discovered = await discoverSessionFiles(roots);
  const rootCounts = new Map<string, number>();
  for (const file of discovered) rootCounts.set(file.harness, (rootCounts.get(file.harness) ?? 0) + 1);

  let selected = discovered;
  let sampling = { enabled: false, analyzed: discovered.length, discovered: discovered.length, method: "all" };
  if (options.sample && options.sample > 0 && options.sample < discovered.length) {
    const count = options.sample;
    const step = discovered.length / count;
    const picked: SessionFileSpec[] = [];
    const seen = new Set<string>();
    for (let index = 0; index < count; index += 1) {
      const source = discovered[Math.floor(index * step)];
      if (!source || seen.has(source.path)) continue;
      seen.add(source.path);
      picked.push(source);
    }
    selected = picked;
    sampling = { enabled: true, analyzed: picked.length, discovered: discovered.length, method: `evenly-spaced step=${step.toFixed(2)}` };
  }

  const parsedSessions: ParsedSession[] = [];
  const skippedFiles: string[] = [];
  for (const file of selected) {
    try {
      parsedSessions.push(
        await parseSessionFile(file.path, { harness: file.harness, fileId: file.fileId, rootKind: file.rootKind }),
      );
    } catch {
      skippedFiles.push(file.fileId);
    }
  }
  const malformedLines = parsedSessions.reduce((acc, session) => acc + session.malformedLines, 0);
  const sources: AggregatedReport["sources"] = {
    roots: roots.map((root) => ({
      label: root.label,
      kind: root.kind,
      pathLabel: sanitizePathLabel(root.dir),
      files: rootCounts.get(root.label) ?? 0,
    })),
    discoveredFiles: discovered.length,
    analyzedFiles: parsedSessions.length,
    malformedLines,
    skippedFiles: skippedFiles.length,
    sampling,
  };
  const report = aggregateSessions(parsedSessions, {
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    sources,
  });

  if (options.writeReport !== false) {
    const outDir = options.outDir ?? DEFAULT_OUT_DIR;
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "session-test-behavior.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    fs.writeFileSync(path.join(outDir, "session-test-behavior.md"), renderMarkdown(report), "utf8");
  }
  return report;
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const cliOptions = parseCliArgs(process.argv.slice(2));
  const report = await runAnalysis(cliOptions);
  const totals = report.totals as Record<string, number>;
  console.log(
    `Analyzed ${report.sources.analyzedFiles}/${report.sources.discoveredFiles} sessions: ${totals.testCommands} test commands, ${totals.sessionsWithTests} sessions with tests, ${report.sources.malformedLines} malformed lines.`,
  );
  console.log(`Wrote ${path.join(cliOptions.outDir ?? DEFAULT_OUT_DIR, "session-test-behavior.{json,md}")}`);
}
