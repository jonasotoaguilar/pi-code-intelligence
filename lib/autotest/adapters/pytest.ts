import type { TestKind, TestOutcome } from "../types.ts";
import { existingInputs, findBinary, readWorkspaceText, walkWorkspaceFiles, workspaceFileExists } from "./fs.ts";
import { parseJUnitXml } from "./junit.ts";
import {
  canonicalTestId,
  classifyTestKind,
  computeUnmatchedFilters,
  extractArrayStrings,
  globToRegExp,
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

// Toolchain note: pytest is not installed in this environment, so report
// parsing is verified with JUnit XML / node-id fixtures and a fake pytest binary;
// detection/enumeration only read project text.
export const PYTEST_ADAPTER_ID = "pytest";
export const PYTEST_ADAPTER_VERSION = "1.0.0";

const CONFIG_NAMES = ["pyproject.toml", "pytest.ini", "setup.cfg", "tox.ini"] as const;
const DEFAULT_PYTHON_FILES = ["test_*.py", "*_test.py"];

export interface PytestAdapterOptions {
  readonly env?: EnvRecord;
  readonly reportFile?: string;
}

function findConfig(root: string): string | undefined {
  return CONFIG_NAMES.filter((name) => workspaceFileExists(root, name)).sort((left, right) => left.localeCompare(right))[0];
}

function validateIniLike(text: string): boolean {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[") && !trimmed.includes("]")) return false;
  }
  return true;
}

function parseTestPaths(source: string | undefined): string[] {
  if (source === undefined) return [];
  const fromArray = extractArrayStrings(source, "testpaths");
  if (fromArray !== undefined) return fromArray;
  const line = /^\s*testpaths\s*=\s*(.+)$/m.exec(source);
  if (line === null) return [];
  return (line[1] as string)
    .split(/[\s,]+/)
    .map((value) => value.trim().replace(/^["']|["']$/g, ""))
    .filter((value) => value.length > 0);
}

function parsePythonFiles(source: string | undefined): string[] {
  if (source === undefined) return DEFAULT_PYTHON_FILES;
  const fromArray = extractArrayStrings(source, "python_files");
  if (fromArray !== undefined && fromArray.length > 0) return fromArray;
  const line = /^\s*python_files\s*=\s*(.+)$/m.exec(source);
  if (line === null) return DEFAULT_PYTHON_FILES;
  const values = (line[1] as string)
    .split(/[\s,]+/)
    .map((value) => value.trim().replace(/^["']|["']$/g, ""))
    .filter((value) => value.length > 0);
  return values.length > 0 ? values : DEFAULT_PYTHON_FILES;
}

function matchesPythonName(file: string, patterns: readonly string[]): boolean {
  const base = file.split("/").pop() ?? file;
  for (const pattern of patterns) {
    const regex = globToRegExp(pattern);
    if (regex !== undefined && regex.test(base)) return true;
  }
  return false;
}

function makeCapabilities(): AdapterCapabilities {
  return {
    runner: "pytest",
    displayName: "pytest",
    languages: ["python"],
    granularity: "symbol",
    fileSelectable: true,
    nameSelectable: true,
    symbolSelectable: true,
    supportsRelatedSelection: false,
    supportsListing: false,
    reportFormats: ["pytest-junit-xml", "pytest-text"],
  };
}

export function createPytestAdapter(options: PytestAdapterOptions = {}): Adapter {
  const adapter: Adapter = {
    id: PYTEST_ADAPTER_ID,
    version: PYTEST_ADAPTER_VERSION,
    capabilities: makeCapabilities(),

    detect(workspace: AdapterWorkspace): AdapterDetection {
      const pyproject = readWorkspaceText(workspace.root, "pyproject.toml");
      if (pyproject !== undefined && !validateIniLike(pyproject)) {
        return { status: "unavailable", reason: "unsupported-syntax", detail: "pyproject.toml section header is unclosed" };
      }
      const config = findConfig(workspace.root);
      const hasTestFiles = walkWorkspaceFiles(workspace.root).some((file) =>
        matchesPythonName(file, DEFAULT_PYTHON_FILES),
      );
      if (config === undefined && !hasTestFiles && !workspaceFileExists(workspace.root, "conftest.py")) {
        return { status: "unavailable", reason: "not-detected", detail: "no pytest config or test files" };
      }
      const binary = findBinary(workspace.root, ["pytest"], options.env);
      if (binary === undefined) {
        return { status: "unavailable", reason: "runner-not-found", detail: "pytest binary is not available" };
      }
      return {
        status: "available",
        runnerPath: binary,
        ...(config === undefined ? {} : { config }),
      };
    },

    enumerate(workspace: AdapterWorkspace): EnumerationResult {
      const config = findConfig(workspace.root);
      const configText = config === undefined ? undefined : readWorkspaceText(workspace.root, config);
      const testPaths = parseTestPaths(configText).map((path) => path.replace(/^\.\//, "").replace(/\/$/, ""));
      const pythonFiles = parsePythonFiles(configText);
      const unknowns: string[] = [];
      const files = walkWorkspaceFiles(workspace.root).filter((file) => {
        if (!matchesPythonName(file, pythonFiles)) return false;
        if (testPaths.length === 0) return true;
        return testPaths.some((base) => file === base || file.startsWith(`${base}/`));
      });
      const tests: TestRef[] = [];
      for (const file of files) {
        const source = readWorkspaceText(workspace.root, file);
        if (source === undefined) {
          unknowns.push(`unreadable:${file}`);
          continue;
        }
        if (/pytest_generate_tests\b/.test(source)) {
          unknowns.push(`pytest_generate_tests:${file}`);
        }
        let currentClass: string | undefined;
        const occurrences = new Map<string, number>();
        for (const line of source.split("\n")) {
          const classMatch = /^class\s+([A-Za-z_]\w*)/.exec(line);
          if (classMatch !== null) {
            currentClass = classMatch[1] as string;
            continue;
          }
          const defMatch = /^(\s*)(?:async\s+)?def\s+(test_[A-Za-z0-9_]*)\s*\(/.exec(line);
          if (defMatch === null) {
            if (/^\S/.test(line) && !line.startsWith("@") && !line.startsWith("#") && !line.startsWith(")")) {
              currentClass = undefined;
            }
            continue;
          }
          const indent = (defMatch[1] as string).length;
          const fnName = defMatch[2] as string;
          let name = fnName;
          if (indent > 0 && currentClass !== undefined) {
            name = `${currentClass}::${fnName}`;
          } else if (indent === 0) {
            currentClass = undefined;
          }
          const kind: TestKind = classifyTestKind({ file, name: fnName, adapter: PYTEST_ADAPTER_ID });
          const granularity = name === fnName && isSymbolSelectable(kind) ? "symbol" : "file";
          const occurrence = occurrences.get(name) ?? 0;
          occurrences.set(name, occurrence + 1);
          tests.push({
            id: canonicalTestId(PYTEST_ADAPTER_ID, file, name, occurrence),
            file,
            name,
            symbol: fnName,
            kind,
            granularity,
            adapter: PYTEST_ADAPTER_ID,
          });
        }
      }
      return { adapter: PYTEST_ADAPTER_ID, tests, complete: unknowns.length === 0, unknowns };
    },

    argv(selection: TestSelection): ArgvPlan {
      const reportFile = selection.reportFile ?? ".pi-autotest/pytest-junit.xml";
      const files = normalizeSelectionFiles(selection.root, selection.files);
      const names = [...(selection.names ?? [])].sort((left, right) => left.localeCompare(right));
      const nodeIds = [...new Set(selection.nodeIds ?? [])].sort((left, right) => left.localeCompare(right));
      const args = [`--junitxml=${reportFile}`, "-q"];
      if (nodeIds.length > 0) {
        args.push(...nodeIds);
      } else {
        args.push(...files);
      }
      if (names.length > 0) {
        args.push("-k", names.join(" or "));
      }
      return {
        command: "pytest",
        args,
        cwd: selection.root,
        report: { format: "pytest-junit-xml", stdout: true, stderr: true, file: reportFile },
        selection: { files, names, granularity: "file" },
      };
    },

    parseReport(input: ReportInput): ParsedReport {
      const reportText = input.reportText ?? "";
      if (/<testsuite\b|<testsuites\b/.test(reportText)) {
        return parsePytestJUnit(input, reportText);
      }
      return parsePytestText(input);
    },

    fingerprintInputs(workspace: AdapterWorkspace): readonly FingerprintInput[] {
      return existingInputs(workspace.root, [
        { path: "pyproject.toml", role: "manifest" },
        { path: "pytest.ini", role: "config" },
        { path: "setup.cfg", role: "config" },
        { path: "tox.ini", role: "config" },
        { path: "conftest.py", role: "global-setup" },
        { path: "requirements.txt", role: "manifest" },
        { path: "requirements-dev.txt", role: "manifest" },
        { path: "poetry.lock", role: "lockfile" },
        { path: "Pipfile.lock", role: "lockfile" },
        { path: "uv.lock", role: "lockfile" },
      ]);
    },
  };
  return adapter;
}

export const pytestAdapter: Adapter = createPytestAdapter();

function pytestFile(workspaceRoot: string | undefined, file: string | undefined, classname: string | undefined): string {
  if (file !== undefined && file.length > 0) return relativeToWorkspace(workspaceRoot, file);
  if (classname !== undefined && classname.length > 0) {
    const base = classname.replace(/\.(Test[A-Za-z0-9_]*|[A-Z][A-Za-z0-9_]*)$/, "");
    return `${base.replaceAll(".", "/")}.py`;
  }
  return "unknown";
}

function parsePytestJUnit(input: ReportInput, reportText: string): ParsedReport {
  const parsed = parseJUnitXml(reportText);
  if (!parsed.ok) {
    return {
      adapter: PYTEST_ADAPTER_ID,
      format: "pytest-junit-xml",
      recognized: false,
      complete: false,
      completeness: "unknown",
      tests: [],
      unmatchedFilters: [],
      noTests: false,
      timedOut: input.timedOut === true,
      buildFailures: [],
      errors: [parsed.error],
    };
  }
  interface Group {
    file: string;
    name: string;
    classname: string;
    outcomes: TestOutcome[];
    durationMs: number;
  }
  const groups = new Map<string, Group>();
  const order: string[] = [];
  for (const testcase of parsed.cases) {
    const file = pytestFile(input.workspaceRoot, testcase.file, testcase.classname);
    const classname = testcase.classname ?? "";
    const key = `${file}\u0000${classname}\u0000${testcase.name}`;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, {
        file,
        name: testcase.name,
        classname,
        outcomes: [testcase.outcome],
        durationMs: testcase.durationMs,
      });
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
    let outcome = last;
    let retries: number | undefined;
    if (group.outcomes.length > 1) {
      retries = group.outcomes.length - 1;
      outcome = last === "pass" && group.outcomes.slice(0, -1).some((value) => value !== "pass") ? "flaky" : last;
    }
    const occKey = `${group.file}\u0000${group.name}`;
    const occurrence = occurrences.get(occKey) ?? 0;
    occurrences.set(occKey, occurrence + 1);
    const symbol = identifierLike(group.name) ? group.name : undefined;
    tests.push({
      id: canonicalTestId(PYTEST_ADAPTER_ID, group.file, group.name, occurrence),
      file: group.file,
      name: group.name,
      ...(symbol === undefined ? {} : { symbol }),
      kind: classifyTestKind({ file: group.file, name: group.name, adapter: PYTEST_ADAPTER_ID }),
      outcome,
      durationMs: group.durationMs,
      ...(retries === undefined ? {} : { retries }),
    });
  }
  const seen = {
    files: new Set(tests.map((test) => test.file)),
    names: tests.map((test) => test.name),
    nodeIds: new Set(tests.map((test) => `${test.file}::${test.name}`)),
    packages: new Set<string>(),
  };
  const unmatchedFilters = computeUnmatchedFilters(input.selection, seen, input.workspaceRoot);
  return {
    adapter: PYTEST_ADAPTER_ID,
    format: "pytest-junit-xml",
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

function pytestTextOutcome(token: string): TestOutcome {
  switch (token) {
    case "PASSED":
      return "pass";
    case "FAILED":
      return "fail";
    case "ERROR":
      return "error";
    case "SKIPPED":
    case "XFAIL":
      return "skip";
    case "XPASS":
      return "pass";
    default:
      return "error";
  }
}

function parsePytestText(input: ReportInput): ParsedReport {
  const timedOut = input.timedOut === true;
  const lines = input.stdout.replaceAll("\r\n", "\n").split("\n");
  const errors: string[] = [];
  let sawSummary = false;
  let noTestsSummary = false;
  const records: ParsedTestRecord[] = [];
  const occurrences = new Map<string, number>();
  const rowPattern = /^(\S+?::\S+)\s+(PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS)\b/;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const row = rowPattern.exec(trimmed);
    if (row !== null) {
      const nodeId = row[1] as string;
      const token = row[2] as string;
      const separator = nodeId.indexOf("::");
      const rawFile = nodeId.slice(0, separator);
      const name = nodeId.slice(separator + 2);
      const file = relativeToWorkspace(input.workspaceRoot, rawFile);
      const occKey = `${file}\u0000${name}`;
      const occurrence = occurrences.get(occKey) ?? 0;
      occurrences.set(occKey, occurrence + 1);
      const symbolPart = name.split("::").pop() ?? name;
      records.push({
        id: canonicalTestId(PYTEST_ADAPTER_ID, file, name, occurrence),
        file,
        name,
        ...(identifierLike(symbolPart) ? { symbol: symbolPart } : {}),
        kind: classifyTestKind({ file, name, adapter: PYTEST_ADAPTER_ID }),
        outcome: pytestTextOutcome(token),
        durationMs: 0,
      });
      continue;
    }
    if (/^=+.*=+$/.test(trimmed)) {
      sawSummary = true;
      if (/no tests ran/i.test(trimmed)) noTestsSummary = true;
    }
  }

  if (records.length === 0 && !sawSummary) {
    return {
      adapter: PYTEST_ADAPTER_ID,
      format: "pytest-text",
      recognized: false,
      complete: false,
      completeness: "unknown",
      tests: [],
      unmatchedFilters: [],
      noTests: false,
      timedOut,
      buildFailures: [],
      errors: ["output does not look like pytest node-id output"],
    };
  }
  if (!sawSummary) errors.push("pytest summary line is missing");
  const seen = {
    files: new Set(records.map((test) => test.file)),
    names: records.map((test) => test.name),
    nodeIds: new Set(records.map((test) => `${test.file}::${test.name}`)),
    packages: new Set<string>(),
  };
  const unmatchedFilters = computeUnmatchedFilters(input.selection, seen, input.workspaceRoot);
  const complete = errors.length === 0;
  return {
    adapter: PYTEST_ADAPTER_ID,
    format: "pytest-text",
    recognized: true,
    complete,
    completeness: complete ? "complete" : "partial",
    tests: records,
    unmatchedFilters,
    noTests: noTestsSummary || (records.length === 0 && complete),
    timedOut,
    buildFailures: [],
    errors,
  };
}
