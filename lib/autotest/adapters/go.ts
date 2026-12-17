import type { TestKind, TestOutcome } from "../types.ts";
import { existingInputs, findBinary, readWorkspaceText, walkWorkspaceFiles, workspaceFileExists } from "./fs.ts";
import {
  canonicalTestId,
  classifyTestKind,
  computeUnmatchedFilters,
  escapeRegExpLiteral,
  isSymbolSelectable,
  normalizeSelectionFiles,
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
 * Go test adapter (`go test -json`). Enumeration is purely static (go.mod,
 * `_test.go` files, `Test*` functions and literal `t.Run("...")` subtests);
 * no `go list`/`go test` process is started while indexing. `go` is present in
 * this repository's toolchain, so real execution can be added by the caller,
 * while parsing is verified with a deterministic JSON-event fixture.
 */

export const GO_ADAPTER_ID = "go";
export const GO_ADAPTER_VERSION = "1.0.0";

export interface GoAdapterOptions {
  readonly env?: EnvRecord;
}

function makeCapabilities(): AdapterCapabilities {
  return {
    runner: "go",
    displayName: "go test",
    languages: ["go"],
    granularity: "symbol",
    fileSelectable: true,
    nameSelectable: true,
    symbolSelectable: true,
    supportsRelatedSelection: false,
    supportsListing: false,
    reportFormats: ["go-json"],
  };
}

function goPackageDir(file: string): string {
  const index = file.lastIndexOf("/");
  const dir = index === -1 ? "" : file.slice(0, index);
  return dir.length === 0 ? "." : `./${dir}`;
}

function goRunPattern(names: readonly string[]): string {
  const tops: string[] = [];
  const subpaths: string[] = [];
  for (const name of names) {
    const parts = name.split("/");
    const top = parts[0] as string;
    if (!tops.includes(top)) tops.push(top);
    const rest = parts.slice(1).join("/");
    if (rest.length > 0 && !subpaths.includes(rest)) subpaths.push(rest);
  }
  const escapedTops = tops.map(escapeRegExpLiteral);
  const base = escapedTops.length === 1 ? `^${escapedTops[0] as string}$` : `^(${escapedTops.join("|")})$`;
  if (subpaths.length === 0) return base;
  return `${base}/${subpaths.map((sub) => `^${escapeRegExpLiteral(sub)}$`).join("/")}`;
}

function parseGoTestFile(file: string, source: string): { refs: TestRef[]; unknowns: string[] } {
  const refs: TestRef[] = [];
  const unknowns: string[] = [];
  const occurrences = new Map<string, number>();
  let currentTest: string | undefined;
  let dynamicMarked = false;
  const markDynamic = (): void => {
    if (!dynamicMarked) {
      unknowns.push(`dynamic-subtest:${file}`);
      dynamicMarked = true;
    }
  };

  const add = (name: string, symbol: string, isSubtest: boolean): void => {
    const kind: TestKind = classifyTestKind({ file, name, adapter: GO_ADAPTER_ID });
    const granularity = !isSubtest && name === symbol && isSymbolSelectable(kind) ? "symbol" : "file";
    const occurrence = occurrences.get(name) ?? 0;
    occurrences.set(name, occurrence + 1);
    refs.push({
      id: canonicalTestId(GO_ADAPTER_ID, file, name, occurrence),
      file,
      name,
      symbol,
      kind,
      granularity,
      adapter: GO_ADAPTER_ID,
    });
  };

  for (const line of source.split("\n")) {
    const funcMatch = /^func\s+(\w+)\s*\(/.exec(line);
    if (funcMatch !== null) {
      const fn = funcMatch[1] as string;
      if (fn.startsWith("Test")) {
        currentTest = fn;
        add(fn, fn, false);
      } else {
        currentTest = undefined;
      }
      continue;
    }
    if (currentTest === undefined) continue;
    let searchIndex = 0;
    for (;;) {
      const runIndex = line.indexOf(".Run(", searchIndex);
      if (runIndex === -1) break;
      let cursor = runIndex + ".Run(".length;
      while (cursor < line.length && /\s/.test(line[cursor] as string)) cursor += 1;
      const quote = line[cursor];
      if (quote === '"' || quote === "`") {
        let end = cursor + 1;
        let value = "";
        let closed = false;
        while (end < line.length) {
          const character = line[end] as string;
          if (character === "\\" && quote === '"' && end + 1 < line.length) {
            value += line[end + 1] as string;
            end += 2;
            continue;
          }
          if (character === quote) {
            closed = true;
            break;
          }
          value += character;
          end += 1;
        }
        if (closed) {
          const after = line.slice(end + 1).trimStart();
          if (after.startsWith(",") || after.startsWith(")")) {
            add(`${currentTest}/${value}`, currentTest, true);
          } else {
            markDynamic();
          }
          searchIndex = end + 1;
          continue;
        }
      }
      markDynamic();
      searchIndex = runIndex + ".Run(".length;
    }
  }
  return { refs, unknowns };
}

export function createGoAdapter(options: GoAdapterOptions = {}): Adapter {
  const adapter: Adapter = {
    id: GO_ADAPTER_ID,
    version: GO_ADAPTER_VERSION,
    capabilities: makeCapabilities(),

    detect(workspace: AdapterWorkspace): AdapterDetection {
      if (!workspaceFileExists(workspace.root, "go.mod")) {
        return { status: "unavailable", reason: "not-detected", detail: "go.mod is missing" };
      }
      const goMod = readWorkspaceText(workspace.root, "go.mod");
      if (goMod === undefined || !/^\s*module\s+\S+/m.test(goMod)) {
        return { status: "unavailable", reason: "unsupported-syntax", detail: "go.mod has no module directive" };
      }
      const binary = findBinary(workspace.root, ["go"], options.env);
      if (binary === undefined) {
        return { status: "unavailable", reason: "runner-not-found", detail: "go binary is not available" };
      }
      return { status: "available", runnerPath: binary, manifest: "go.mod" };
    },

    enumerate(workspace: AdapterWorkspace): EnumerationResult {
      const files = walkWorkspaceFiles(workspace.root).filter((file) => file.endsWith("_test.go"));
      const tests: TestRef[] = [];
      const unknowns: string[] = [];
      for (const file of files) {
        const source = readWorkspaceText(workspace.root, file);
        if (source === undefined) {
          unknowns.push(`unreadable:${file}`);
          continue;
        }
        const parsed = parseGoTestFile(file, source);
        tests.push(...parsed.refs);
        unknowns.push(...parsed.unknowns);
      }
      return { adapter: GO_ADAPTER_ID, tests, complete: unknowns.length === 0, unknowns };
    },

    argv(selection: TestSelection): ArgvPlan {
      const files = normalizeSelectionFiles(selection.root, selection.files);
      const names = [...(selection.names ?? [])];
      const packageSet = new Set<string>();
      for (const pkg of selection.packages ?? []) {
        packageSet.add(pkg.startsWith(".") || pkg.startsWith("./") ? pkg : `./${pkg.replace(/^\/+/, "")}`);
      }
      for (const file of files) packageSet.add(goPackageDir(file));
      const packages = [...packageSet].sort((left, right) => left.localeCompare(right));
      if (packages.length === 0) packages.push(".");
      const args = ["test", "-json", "-count=1", ...packages];
      if (names.length > 0) args.push("-run", goRunPattern(names));
      return {
        command: "go",
        args,
        cwd: selection.root,
        report: { format: "go-json", stdout: true, stderr: true },
        selection: { files, names, granularity: "symbol" },
      };
    },

    parseReport(input: ReportInput): ParsedReport {
      return parseGoJson(input);
    },

    fingerprintInputs(workspace: AdapterWorkspace): readonly FingerprintInput[] {
      return existingInputs(workspace.root, [
        { path: "go.mod", role: "manifest" },
        { path: "go.sum", role: "lockfile" },
        { path: "go.work", role: "manifest" },
        { path: "go.work.sum", role: "lockfile" },
      ]);
    },
  };
  return adapter;
}

export const goAdapter: Adapter = createGoAdapter();

interface GoTestState {
  readonly packageName: string;
  readonly name: string;
  readonly outcomes: TestOutcome[];
  durationMs: number;
}

function goOutcome(action: string): TestOutcome | undefined {
  if (action === "pass") return "pass";
  if (action === "fail") return "fail";
  if (action === "skip") return "skip";
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseGoJson(input: ReportInput): ParsedReport {
  const timedOut = input.timedOut === true;
  const errors: string[] = [];
  const buildFailures: string[] = [];
  const states = new Map<string, GoTestState>();
  const order: string[] = [];
  const packageStarted = new Set<string>();
  const packageDone = new Set<string>();
  const buildOutputs = new Map<string, string[]>();
  const lines = input.stdout.replaceAll("\r\n", "\n").split("\n");
  let parsedCount = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      errors.push(`invalid JSON event: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (!isRecord(parsed)) {
      errors.push("JSON event is not an object");
      continue;
    }
    parsedCount += 1;
    const action = typeof parsed["Action"] === "string" ? parsed["Action"] : "";
    const packageName = typeof parsed["Package"] === "string" ? parsed["Package"] : "";
    const testName = typeof parsed["Test"] === "string" ? parsed["Test"] : undefined;
    const output = typeof parsed["Output"] === "string" ? parsed["Output"] : "";
    if (packageName.length > 0) packageStarted.add(packageName);

    if (action === "build-output") {
      if (packageName.length > 0) {
        const list = buildOutputs.get(packageName) ?? [];
        if (output.length > 0) list.push(output);
        buildOutputs.set(packageName, list);
      }
      continue;
    }
    if (action === "build-fail") {
      if (packageName.length > 0) packageDone.add(packageName);
      const collected = [...(buildOutputs.get(packageName) ?? []), output].join("").trim();
      buildFailures.push(collected.length > 0 ? collected : `${packageName || "package"}: build failed`);
      continue;
    }
    if (output.includes("[no test files]")) continue;

    if (testName !== undefined && testName.length > 0) {
      const key = `${packageName}\u0000${testName}`;
      let state = states.get(key);
      if (state === undefined) {
        state = { packageName, name: testName, outcomes: [], durationMs: 0 };
        states.set(key, state);
        order.push(key);
      }
      const outcome = goOutcome(action);
      if (outcome !== undefined) {
        state.outcomes.push(outcome);
        const elapsed = parsed["Elapsed"];
        if (typeof elapsed === "number" && Number.isFinite(elapsed)) {
          state.durationMs = Math.max(state.durationMs, Math.round(elapsed * 1000));
        }
      }
      continue;
    }
    if (action === "pass" || action === "fail" || action === "skip") {
      if (packageName.length > 0) packageDone.add(packageName);
    }
  }

  const tests: ParsedTestRecord[] = [];
  for (const key of order) {
    const state = states.get(key) as GoTestState;
    if (state.outcomes.length === 0) {
      errors.push(`test ${state.name} in ${state.packageName} has no terminal event`);
      continue;
    }
    const last = state.outcomes[state.outcomes.length - 1] as TestOutcome;
    const earlier = state.outcomes.slice(0, -1);
    const outcome = earlier.length > 0 && last === "pass" && earlier.some((value) => value !== "pass") ? "flaky" : last;
    const retries = state.outcomes.length > 1 ? state.outcomes.length - 1 : undefined;
    const symbol = state.name.split("/")[0];
    const file = state.packageName.length > 0 ? state.packageName : "unknown";
    tests.push({
      id: canonicalTestId(GO_ADAPTER_ID, file, state.name),
      file,
      name: state.name,
      ...(symbol === undefined || symbol.length === 0 ? {} : { symbol }),
      kind: classifyTestKind({ file, name: state.name, adapter: GO_ADAPTER_ID }),
      outcome,
      durationMs: state.durationMs,
      ...(retries === undefined ? {} : { retries }),
      ...(state.packageName.length > 0 ? { package: state.packageName } : {}),
    });
  }

  for (const started of packageStarted) {
    if (!packageDone.has(started)) {
      errors.push(`package ${started} has no terminal event`);
    }
  }
  if (buildFailures.length > 0) errors.push("go test reported build failures");

  if (parsedCount === 0) {
    return {
      adapter: GO_ADAPTER_ID,
      format: "go-json",
      recognized: false,
      complete: false,
      completeness: "unknown",
      tests: [],
      unmatchedFilters: [],
      noTests: false,
      timedOut,
      buildFailures,
      errors: errors.length > 0 ? errors : ["empty go test JSON output"],
    };
  }

  const seen = {
    files: new Set(tests.map((test) => test.file)),
    names: tests.map((test) => test.name),
    nodeIds: new Set<string>(),
    packages: new Set(tests.map((test) => test.package ?? test.file)),
  };
  const unmatchedFilters = computeUnmatchedFilters(input.selection, seen, input.workspaceRoot);
  const complete = errors.length === 0;
  return {
    adapter: GO_ADAPTER_ID,
    format: "go-json",
    recognized: true,
    complete,
    completeness: complete ? "complete" : "partial",
    tests,
    unmatchedFilters,
    noTests: tests.length === 0 && buildFailures.length === 0 && complete,
    timedOut,
    buildFailures,
    errors,
  };
}
