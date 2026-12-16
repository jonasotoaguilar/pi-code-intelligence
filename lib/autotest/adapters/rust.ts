import type { TestKind, TestOutcome } from "../types.ts";
import { existingInputs, findBinary, readWorkspaceText, walkWorkspaceFiles, workspaceFileExists } from "./fs.ts";
import { parseJUnitXml } from "./junit.ts";
import {
  canonicalTestId,
  classifyTestKind,
  computeUnmatchedFilters,
  escapeRegExpLiteral,
  identifierLike,
  isSymbolSelectable,
  normalizeSelectionFiles,
  relativeToWorkspace,
} from "./shared.ts";
import type {
  Adapter,
  AdapterCapabilities,
  AdapterDetection,
  AdapterWorkspace,
  ArgvPlan,
  EnumerationResult,
  EnvRecord,
  FingerprintInput,
  ParsedReport,
  ParsedTestRecord,
  ReportInput,
  TestRef,
  TestSelection,
} from "./types.ts";

/**
 * Rust test adapter (`cargo test` libtest output, or `cargo nextest run` with
 * JUnit/libtest-json). Enumeration statically scans `#[cfg(test)]` modules,
 * `#[test]` functions and `tests/*.rs` integration targets; no cargo process is
 * executed while indexing. `cargo` is present in this repository's toolchain,
 * while report parsing is verified with deterministic libtest/nextest fixtures.
 */

export const RUST_ADAPTER_ID = "rust";
export const RUST_ADAPTER_VERSION = "1.0.0";

const TEST_ATTR = /#\[\s*(?:tokio::)?test\b/;
const CFG_TEST_ATTR = /#\[\s*cfg\s*\(\s*test\s*\)\s*\]/;
const FN_PATTERN = /(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/;

export interface RustAdapterOptions {
  readonly env?: EnvRecord;
  readonly runner?: "cargo-test" | "nextest";
}

function makeCapabilities(): AdapterCapabilities {
  return {
    runner: "rust",
    displayName: "cargo test / nextest",
    languages: ["rust"],
    granularity: "symbol",
    fileSelectable: true,
    nameSelectable: true,
    symbolSelectable: true,
    supportsRelatedSelection: false,
    supportsListing: true,
    reportFormats: ["libtest", "libtest-json", "nextest-junit"],
  };
}

function countChar(line: string, character: string): number {
  let count = 0;
  for (const value of line) if (value === character) count += 1;
  return count;
}

function rustKind(file: string, symbol: string, fallback: "unit" | "integration"): TestKind {
  const classified = classifyTestKind({ file, name: symbol, adapter: RUST_ADAPTER_ID });
  if (classified === "e2e" || classified === "component") return classified;
  if (fallback === "integration") return "integration";
  return classified === "unknown" ? "unit" : classified;
}

function parseIntegrationFile(file: string, source: string): { refs: TestRef[]; unknowns: string[] } {
  const refs: TestRef[] = [];
  const unknowns: string[] = [];
  const occurrences = new Map<string, number>();
  let pendingTest = false;
  const add = (name: string, symbol: string): void => {
    const kind: TestKind = rustKind(file, symbol, "integration");
    const granularity = isSymbolSelectable(kind) ? "symbol" : "file";
    const occurrence = occurrences.get(name) ?? 0;
    occurrences.set(name, occurrence + 1);
    refs.push({
      id: canonicalTestId(RUST_ADAPTER_ID, file, name, occurrence),
      file,
      name,
      symbol,
      kind,
      granularity,
      adapter: RUST_ADAPTER_ID,
    });
  };
  if (/include!\(/.test(source)) unknowns.push(`macro-generated-tests:${file}`);
  for (const line of source.split("\n")) {
    if (TEST_ATTR.test(line)) {
      pendingTest = true;
      continue;
    }
    if (/^\s*#\[/.test(line)) continue;
    if (pendingTest) {
      const fnMatch = FN_PATTERN.exec(line);
      if (fnMatch !== null) add(fnMatch[1] as string, fnMatch[1] as string);
      pendingTest = false;
    }
  }
  return { refs, unknowns };
}

function rustModulePrefix(file: string): string[] {
  const normalized = file.replaceAll("\\", "/");
  const srcMarker = normalized.includes("/src/") ? normalized.slice(normalized.lastIndexOf("/src/") + 5) : normalized.startsWith("src/") ? normalized.slice(4) : normalized;
  if (srcMarker === "lib.rs" || srcMarker === "main.rs") return [];
  let stem = srcMarker.replace(/\.rs$/, "");
  if (stem.endsWith("/mod")) stem = stem.slice(0, -4);
  return stem.split("/").filter((segment) => segment.length > 0);
}

function parseUnitFile(file: string, source: string): { refs: TestRef[]; unknowns: string[] } {
  const refs: TestRef[] = [];
  const unknowns: string[] = [];
  const occurrences = new Map<string, number>();
  const modulePrefix = rustModulePrefix(file);
  let cfgPending = false;
  let inCfg = false;
  let moduleName = "";
  let cfgDepth = 0;
  let pendingTest = false;

  const add = (prefix: string, fn: string): void => {
    const name = [...modulePrefix, prefix, fn].filter((part) => part.length > 0).join("::");
    const kind: TestKind = rustKind(file, fn, "unit");
    const granularity = name === fn && isSymbolSelectable(kind) ? "symbol" : "file";
    const occurrence = occurrences.get(name) ?? 0;
    occurrences.set(name, occurrence + 1);
    refs.push({
      id: canonicalTestId(RUST_ADAPTER_ID, file, name, occurrence),
      file,
      name,
      symbol: fn,
      kind,
      granularity,
      adapter: RUST_ADAPTER_ID,
    });
  };

  for (const line of source.split("\n")) {
    if (inCfg) {
      if (TEST_ATTR.test(line)) {
        pendingTest = true;
      } else if (!/^\s*#\[/.test(line) && pendingTest) {
        const fnMatch = FN_PATTERN.exec(line);
        if (fnMatch !== null) add(moduleName, fnMatch[1] as string);
        pendingTest = false;
      }
      cfgDepth += countChar(line, "{") - countChar(line, "}");
      if (cfgDepth <= 0) {
        inCfg = false;
        moduleName = "";
        pendingTest = false;
      }
      continue;
    }
    if (cfgPending) {
      const modMatch = /^\s*mod\s+(\w+)\s*\{/.exec(line);
      if (modMatch !== null) {
        moduleName = modMatch[1] as string;
        cfgDepth = countChar(line, "{") - countChar(line, "}");
        inCfg = cfgDepth > 0;
        cfgPending = false;
        pendingTest = false;
        continue;
      }
      if (/^\s*(?:#\[|\/\/|$)/.test(line)) continue;
      cfgPending = false;
    }
    if (CFG_TEST_ATTR.test(line)) {
      cfgPending = true;
      continue;
    }
  }
  if (/include!\(/.test(source)) unknowns.push(`macro-generated-tests:${file}`);
  return { refs, unknowns };
}

export function createRustAdapter(options: RustAdapterOptions = {}): Adapter {
  const runner = options.runner ?? "cargo-test";
  const adapter: Adapter = {
    id: RUST_ADAPTER_ID,
    version: RUST_ADAPTER_VERSION,
    capabilities: makeCapabilities(),

    detect(workspace: AdapterWorkspace): AdapterDetection {
      if (!workspaceFileExists(workspace.root, "Cargo.toml")) {
        return { status: "unavailable", reason: "not-detected", detail: "Cargo.toml is missing" };
      }
      const manifest = readWorkspaceText(workspace.root, "Cargo.toml");
      if (manifest === undefined || !/\[(?:package|workspace)\]/.test(manifest)) {
        return { status: "unavailable", reason: "unsupported-syntax", detail: "Cargo.toml has no package or workspace section" };
      }
      const binary = findBinary(workspace.root, ["cargo"], options.env);
      if (binary === undefined) {
        return { status: "unavailable", reason: "runner-not-found", detail: "cargo binary is not available" };
      }
      const nextestConfig = workspaceFileExists(workspace.root, ".config/nextest.toml");
      return {
        status: "available",
        runnerPath: binary,
        manifest: "Cargo.toml",
        ...(nextestConfig ? { config: ".config/nextest.toml" } : {}),
      };
    },

    enumerate(workspace: AdapterWorkspace): EnumerationResult {
      const files = walkWorkspaceFiles(workspace.root).filter(
        (file) => file.endsWith(".rs") && (file.startsWith("src/") || file.startsWith("tests/")),
      );
      const tests: TestRef[] = [];
      const unknowns: string[] = [];
      for (const file of files) {
        const source = readWorkspaceText(workspace.root, file);
        if (source === undefined) {
          unknowns.push(`unreadable:${file}`);
          continue;
        }
        const integration = /^tests\/[^/]+\.rs$/.test(file);
        const parsed = integration ? parseIntegrationFile(file, source) : parseUnitFile(file, source);
        tests.push(...parsed.refs);
        unknowns.push(...parsed.unknowns);
      }
      return { adapter: RUST_ADAPTER_ID, tests, complete: unknowns.length === 0, unknowns };
    },

    argv(selection: TestSelection): ArgvPlan {
      const files = normalizeSelectionFiles(selection.root, selection.files);
      const names = [...(selection.names ?? [])].sort((left, right) => left.localeCompare(right));
      const packages = [...new Set(selection.packages ?? [])].sort((left, right) => left.localeCompare(right));
      if (runner === "nextest") {
        const args = ["nextest", "run"];
        for (const pkg of packages) args.push("-p", pkg);
        if (names.length > 0) {
          const filterset = names.map((name) => `test(=${escapeRegExpLiteral(name)})`).join(" | ");
          args.push("-E", filterset);
        }
        for (const file of files) {
          if (/^tests\/[^/]+\.rs$/.test(file)) {
            const target = (file.slice("tests/".length).split("/").pop() ?? file).replace(/\.rs$/, "");
            args.push("--test", target);
          }
        }
        args.push("--message-format", "libtest-json");
        return {
          command: "cargo",
          args,
          cwd: selection.root,
          report: { format: "libtest-json", stdout: true, stderr: true },
          selection: { files, names, granularity: "symbol" },
        };
      }
      const args = ["test"];
      for (const pkg of packages) args.push("-p", pkg);
      for (const file of files) {
        if (/^tests\/[^/]+\.rs$/.test(file)) {
          const target = (file.slice("tests/".length).split("/").pop() ?? file).replace(/\.rs$/, "");
          args.push("--test", target);
        } else if (file.endsWith("lib.rs")) {
          args.push("--lib");
        } else if (file.endsWith("main.rs")) {
          args.push("--bin", file.split("/").pop()?.replace(/\.rs$/, "") ?? "main");
        }
      }
      if (names.length > 0) args.push("--", ...names);
      return {
        command: "cargo",
        args,
        cwd: selection.root,
        report: { format: "libtest", stdout: true, stderr: true },
        selection: { files, names, granularity: "symbol" },
      };
    },

    parseReport(input: ReportInput): ParsedReport {
      const reportText = input.reportText ?? "";
      if (/<testsuite\b|<testsuites\b/.test(reportText)) {
        return parseNextestJUnit(input, reportText);
      }
      const trimmed = input.stdout.trim();
      if (trimmed.startsWith("{")) return parseLibtestJson(input);
      return parseLibtestText(input);
    },

    fingerprintInputs(workspace: AdapterWorkspace): readonly FingerprintInput[] {
      return existingInputs(workspace.root, [
        { path: "Cargo.toml", role: "manifest" },
        { path: "Cargo.lock", role: "lockfile" },
        { path: "rust-toolchain.toml", role: "config" },
        { path: "rust-toolchain", role: "config" },
        { path: ".cargo/config.toml", role: "config" },
        { path: ".cargo/config", role: "config" },
        { path: ".config/nextest.toml", role: "config" },
      ]);
    },
  };
  return adapter;
}

export const rustAdapter: Adapter = createRustAdapter();
export const rustNextestAdapter: Adapter = createRustAdapter({ runner: "nextest" });

function emptyRustReport(input: ReportInput, format: ParsedReport["format"], errors: readonly string[], recognized = false): ParsedReport {
  return {
    adapter: RUST_ADAPTER_ID,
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

function parseNextestJUnit(input: ReportInput, reportText: string): ParsedReport {
  const parsed = parseJUnitXml(reportText);
  if (!parsed.ok) return emptyRustReport(input, "nextest-junit", [parsed.error]);
  interface Group {
    file: string;
    name: string;
    outcomes: TestOutcome[];
    durationMs: number;
  }
  const groups = new Map<string, Group>();
  const order: string[] = [];
  for (const testcase of parsed.cases) {
    const rawFile = testcase.file ?? testcase.classname ?? "unknown";
    const file = relativeToWorkspace(input.workspaceRoot, rawFile);
    const key = `${rawFile}\u0000${testcase.name}`;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, { file, name: testcase.name, outcomes: [testcase.outcome], durationMs: testcase.durationMs });
      order.push(key);
    } else {
      existing.outcomes.push(testcase.outcome);
      existing.durationMs = Math.max(existing.durationMs, testcase.durationMs);
    }
  }
  const tests: ParsedTestRecord[] = [];
  const occurrences = new Map<string, number>();
  for (const key of order) {
    const group = groups.get(key) as Group;
    const last = group.outcomes[group.outcomes.length - 1] as TestOutcome;
    const earlier = group.outcomes.slice(0, -1);
    const outcome = earlier.length > 0 && last === "pass" && earlier.some((value) => value !== "pass") ? "flaky" : last;
    const retries = group.outcomes.length > 1 ? group.outcomes.length - 1 : undefined;
    const occKey = `${group.file}\u0000${group.name}`;
    const occurrence = occurrences.get(occKey) ?? 0;
    occurrences.set(occKey, occurrence + 1);
    tests.push({
      id: canonicalTestId(RUST_ADAPTER_ID, group.file, group.name, occurrence),
      file: group.file,
      name: group.name,
      ...(identifierLike(group.name) ? { symbol: group.name } : {}),
      kind: classifyTestKind({ file: group.file, name: group.name, adapter: RUST_ADAPTER_ID }),
      outcome,
      durationMs: group.durationMs,
      ...(retries === undefined ? {} : { retries }),
    });
  }
  const seen = {
    files: new Set(tests.map((test) => test.file)),
    names: tests.map((test) => test.name),
    nodeIds: new Set<string>(),
    packages: new Set<string>(),
  };
  const unmatchedFilters = computeUnmatchedFilters(input.selection, seen, input.workspaceRoot);
  return {
    adapter: RUST_ADAPTER_ID,
    format: "nextest-junit",
    recognized: true,
    complete: true,
    completeness: "complete",
    tests,
    unmatchedFilters,
    noTests: tests.length === 0,
    timedOut: input.timedOut === true,
    buildFailures: [],
    errors: [],
  };
}

function libtestOutcome(event: string): TestOutcome | undefined {
  switch (event.toLowerCase()) {
    case "passed":
    case "ok":
    case "pass":
      return "pass";
    case "failed":
    case "fail":
      return "fail";
    case "ignored":
    case "skipped":
    case "skip":
      return "skip";
    case "error":
      return "error";
    case "flaky":
      return "flaky";
    default:
      return undefined;
  }
}

function parseLibtestJson(input: ReportInput): ParsedReport {
  const errors: string[] = [];
  const states = new Map<string, { outcomes: TestOutcome[]; durationMs: number }>();
  const order: string[] = [];
  let parsedCount = 0;
  for (const rawLine of input.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      errors.push(`invalid JSON event: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      errors.push("JSON event is not an object");
      continue;
    }
    parsedCount += 1;
    const record = value as Record<string, unknown>;
    const eventRaw = record["event"] ?? record["status"] ?? record["result"];
    const event = typeof eventRaw === "string" ? eventRaw : "";
    const name = typeof record["name"] === "string" ? record["name"] : undefined;
    if (name === undefined || name.length === 0) continue;
    if (event === "started" || event === "retry") {
      if (event === "retry") {
        const existing = states.get(name) ?? { outcomes: [], durationMs: 0 };
        if (!states.has(name)) order.push(name);
        states.set(name, existing);
      }
      continue;
    }
    const outcome = libtestOutcome(event);
    if (outcome === undefined) continue;
    let state = states.get(name);
    if (state === undefined) {
      state = { outcomes: [], durationMs: 0 };
      states.set(name, state);
      order.push(name);
    }
    state.outcomes.push(outcome);
    const duration = record["duration_ms"] ?? record["durationMs"];
    if (typeof duration === "number" && Number.isFinite(duration)) state.durationMs = Math.max(0, Math.round(duration));
  }
  if (parsedCount === 0) return emptyRustReport(input, "libtest-json", errors.length > 0 ? errors : ["empty JSON output"]);
  const tests: ParsedTestRecord[] = [];
  for (const name of order) {
    const state = states.get(name) ?? { outcomes: [], durationMs: 0 };
    if (state.outcomes.length === 0) continue;
    const last = state.outcomes[state.outcomes.length - 1] as TestOutcome;
    const earlier = state.outcomes.slice(0, -1);
    const outcome = earlier.length > 0 && last === "pass" && earlier.some((value) => value !== "pass") ? "flaky" : last;
    const retries = state.outcomes.length > 1 ? state.outcomes.length - 1 : undefined;
    tests.push({
      id: canonicalTestId(RUST_ADAPTER_ID, "unknown", name),
      file: "unknown",
      name,
      ...(identifierLike(name) || identifierLike(name.split("::").pop() ?? "") ? { symbol: name.split("::").pop() as string } : {}),
      kind: classifyTestKind({ file: "unknown", name, adapter: RUST_ADAPTER_ID }),
      outcome,
      durationMs: state.durationMs,
      ...(retries === undefined ? {} : { retries }),
    });
  }
  const seen = {
    files: new Set(tests.map((test) => test.file)),
    names: tests.map((test) => test.name),
    nodeIds: new Set<string>(),
    packages: new Set<string>(),
  };
  const complete = errors.length === 0;
  return {
    adapter: RUST_ADAPTER_ID,
    format: "libtest-json",
    recognized: true,
    complete,
    completeness: complete ? "complete" : "partial",
    tests,
    unmatchedFilters: computeUnmatchedFilters(input.selection, seen, input.workspaceRoot),
    noTests: tests.length === 0 && complete,
    timedOut: input.timedOut === true,
    buildFailures: [],
    errors,
  };
}

function parseLibtestText(input: ReportInput): ParsedReport {
  const errors: string[] = [];
  const tests: ParsedTestRecord[] = [];
  const occurrences = new Map<string, number>();
  let sawRunning = false;
  let summaryCount = 0;
  const summary = { passed: 0, failed: 0, ignored: 0 };
  const fallbackFile =
    input.selection?.files !== undefined && input.selection.files.length === 1
      ? relativeToWorkspace(input.workspaceRoot ?? input.selection.root, input.selection.files[0] as string)
      : "unknown";
  const rowPattern = /^test\s+(.+?)\s+\.\.\.\s+(ok|FAILED|ignored)(?:\s|$)/;
  const summaryPattern = /^test result:\s+(?:ok|FAILED)\.\s+(\d+)\s+passed;\s+(\d+)\s+failed;\s+(\d+)\s+ignored;/;

  for (const rawLine of input.stdout.replaceAll("\r\n", "\n").split("\n")) {
    const line = rawLine.trim();
    if (/^running\s+\d+\s+tests?$/.test(line)) {
      sawRunning = true;
      continue;
    }
    const row = rowPattern.exec(line);
    if (row !== null) {
      const name = row[1] as string;
      const token = row[2] as string;
      const outcome: TestOutcome = token === "ok" ? "pass" : token === "FAILED" ? "fail" : "skip";
      const key = `${fallbackFile}\u0000${name}`;
      const occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
      const symbolPart = name.split("::").pop() ?? name;
      tests.push({
        id: canonicalTestId(RUST_ADAPTER_ID, fallbackFile, name, occurrence),
        file: fallbackFile,
        name,
        ...(identifierLike(symbolPart) ? { symbol: symbolPart } : {}),
        kind: classifyTestKind({ file: fallbackFile, name, adapter: RUST_ADAPTER_ID }),
        outcome,
        durationMs: 0,
      });
      continue;
    }
    const summaryMatch = summaryPattern.exec(line);
    if (summaryMatch !== null) {
      summaryCount += 1;
      summary.passed += Number(summaryMatch[1]);
      summary.failed += Number(summaryMatch[2]);
      summary.ignored += Number(summaryMatch[3]);
    }
  }
  if (!sawRunning && summaryCount === 0 && tests.length === 0) {
    return emptyRustReport(input, "libtest", ["output does not look like libtest output"]);
  }
  if (summaryCount === 0) {
    errors.push("libtest summary line is missing");
  } else {
    const actualPassed = tests.filter((test) => test.outcome === "pass").length;
    const actualFailed = tests.filter((test) => test.outcome === "fail").length;
    const actualIgnored = tests.filter((test) => test.outcome === "skip").length;
    if (
      summary.passed !== actualPassed ||
      summary.failed !== actualFailed ||
      summary.ignored !== actualIgnored
    ) {
      errors.push(
        `libtest summary reports ${summary.passed}/${summary.failed}/${summary.ignored} but ${actualPassed}/${actualFailed}/${actualIgnored} were listed`,
      );
    }
  }
  const seen = {
    files: new Set(tests.map((test) => test.file)),
    names: tests.map((test) => test.name),
    nodeIds: new Set<string>(),
    packages: new Set<string>(),
  };
  const complete = errors.length === 0;
  return {
    adapter: RUST_ADAPTER_ID,
    format: "libtest",
    recognized: true,
    complete,
    completeness: complete ? "complete" : "partial",
    tests,
    unmatchedFilters: computeUnmatchedFilters(input.selection, seen, input.workspaceRoot),
    noTests: summaryCount > 0 && summary.passed + summary.failed + summary.ignored === 0 && tests.length === 0,
    timedOut: input.timedOut === true,
    buildFailures: [],
    errors,
  };
}
