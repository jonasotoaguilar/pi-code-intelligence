import type { TestKind, TestOutcome } from "../types.ts";
import {
  workspaceFileExists,
  findBinary,
  readWorkspaceText,
  walkWorkspaceFiles,
} from "./fs.ts";
import {
  canonicalTestId,
  classifyTestKind,
  computeUnmatchedFilters,
  escapeRegExpLiteral,
  normalizeSelectionFiles,
  relativeToWorkspace,
} from "./shared.ts";
import { inspectNodeTestInventory, normalizeNodeTestName } from "./node-inventory.ts";
import type {
  Adapter,
  AdapterCapabilities,
  AdapterDetection,
  AdapterWorkspace,
  ArgvPlan,
  EnumerationResult,
  EnvRecord,
  ParsedReport,
  ParsedTestRecord,
  ReportInput,
  TestRef,
  TestSelection,
} from "./types.ts";

/**
 * Node built-in test runner (`node --test`, TAP reporter).
 *
 * Real-toolchain tested: this repository ships Node, so the integration test
 * spawns `node --test` against a temp fixture and parses its TAP output.
 * Enumeration is file-level by convention and never imports the test files.
 */

export const NODE_TEST_ADAPTER_ID = "node-test";
export const NODE_TEST_ADAPTER_VERSION = "1.0.0";

const DEFAULT_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)__tests__\/[^/]+\.[cm]?[jt]sx?$/,
  /\.test\.[cm]?[jt]sx?$/,
];

export interface NodeTestAdapterOptions {
  readonly env?: EnvRecord;
  readonly patterns?: readonly RegExp[];
}

function listNodeTestFiles(root: string, patterns: readonly RegExp[]): string[] {
  return walkWorkspaceFiles(root).filter((file) => patterns.some((pattern) => pattern.test(file)));
}

function makeCapabilities(): AdapterCapabilities {
  return {
    runner: "node-test",
    displayName: "Node built-in test runner",
    languages: ["typescript", "javascript"],
    granularity: "file",
    fileSelectable: true,
    nameSelectable: true,
    symbolSelectable: false,
    supportsRelatedSelection: false,
    supportsListing: false,
    reportFormats: ["tap"],
  };
}

export function createNodeTestAdapter(options: NodeTestAdapterOptions = {}): Adapter {
  const patterns = options.patterns ?? DEFAULT_PATTERNS;

  const adapter: Adapter = {
    id: NODE_TEST_ADAPTER_ID,
    version: NODE_TEST_ADAPTER_VERSION,
    capabilities: makeCapabilities(),

    detect(workspace: AdapterWorkspace): AdapterDetection {
      const packageText = readWorkspaceText(workspace.root, "package.json");
      let scriptSignal = false;
      if (packageText !== undefined) {
        try {
          const parsed = JSON.parse(packageText) as unknown;
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
            const scripts = (parsed as Record<string, unknown>)["scripts"];
            if (typeof scripts === "object" && scripts !== null && !Array.isArray(scripts)) {
              const testScript = (scripts as Record<string, unknown>)["test"];
              scriptSignal = typeof testScript === "string" && /\bnode\s+--test\b/.test(testScript);
            }
          }
        } catch {
          return {
            status: "unavailable",
            reason: "unsupported-syntax",
            detail: "package.json is not valid JSON",
          };
        }
      }
      const testFiles = listNodeTestFiles(workspace.root, patterns);
      if (!scriptSignal && testFiles.length === 0) {
        return { status: "unavailable", reason: "not-detected", detail: "no node --test script or test files" };
      }
      const binary = findBinary(workspace.root, ["node"], options.env);
      if (binary === undefined) {
        return { status: "unavailable", reason: "runner-not-found", detail: "node binary is not available" };
      }
      return {
        status: "available",
        runnerPath: binary,
        ...(workspaceFileExists(workspace.root, "package.json") ? { manifest: "package.json" } : {}),
      };
    },

    enumerate(workspace: AdapterWorkspace): EnumerationResult {
      const files = listNodeTestFiles(workspace.root, patterns);
      const tests: TestRef[] = files.map((file) => {
        const kind: TestKind = classifyTestKind({ file, adapter: NODE_TEST_ADAPTER_ID });
        return {
          id: canonicalTestId(NODE_TEST_ADAPTER_ID, file, file),
          file,
          name: file,
          kind,
          granularity: "file",
          adapter: NODE_TEST_ADAPTER_ID,
        };
      });
      return { adapter: NODE_TEST_ADAPTER_ID, tests, complete: true, unknowns: [] };
    },

    argv(selection: TestSelection): ArgvPlan {
      const files = normalizeSelectionFiles(selection.root, selection.files);
      const names = [...(selection.names ?? [])].sort((left, right) => left.localeCompare(right));
      const args = ["--test", "--test-reporter=tap"];
      if (names.length > 0) {
        args.push(`--test-name-pattern=${names.map(escapeRegExpLiteral).join("|")}`);
      }
      args.push(...files);
      return {
        command: "node",
        args,
        cwd: selection.root,
        report: { format: "tap", stdout: true, stderr: true },
        selection: { files, names, granularity: "file" },
      };
    },

    parseReport(input: ReportInput): ParsedReport {
      return parseTapReport(input);
    },

    fingerprintInputs(workspace: AdapterWorkspace) {
      const candidates: Array<{ path: string; role: "manifest" | "lockfile" | "config" | "global-setup" }> = [
        { path: "package.json", role: "manifest" },
        { path: "package-lock.json", role: "lockfile" },
        { path: "npm-shrinkwrap.json", role: "lockfile" },
        { path: "pnpm-lock.yaml", role: "lockfile" },
        { path: "yarn.lock", role: "lockfile" },
        { path: "bun.lock", role: "lockfile" },
        { path: "bun.lockb", role: "lockfile" },
        { path: "tsconfig.json", role: "config" },
      ];
      const results = candidates.filter((candidate) => workspaceFileExists(workspace.root, candidate.path));
      return results
        .sort((left, right) => left.path.localeCompare(right.path))
        .map((candidate) => ({ path: candidate.path, role: candidate.role }));
    },
  };

  return adapter;
}

export const nodeTestAdapter: Adapter = createNodeTestAdapter();

interface TapEntry {
  readonly indent: number;
  readonly ok: boolean;
  readonly name: string;
  readonly ancestors: readonly string[];
  readonly directive?: "SKIP" | "TODO";
  readonly type?: "test" | "suite";
  readonly durationMs: number;
  readonly location?: string;
}

const TAP_VERSION = /^TAP version \d+$/;
const TAP_SUBTEST = /^(\s*)# Subtest:\s*(.+)$/;
const TAP_RESULT = /^(\s*)(not ok|ok)\s+(\d+)(?:\s*-\s*(.*))?$/;
const TAP_PLAN = /^(\s*)1\.\.(\d+)$/;
const TAP_SUMMARY = /^#\s+(tests|suites|pass|fail|cancelled|skipped|todo)\s+(\d+)$/;
const TAP_DIRECTIVE = /(?:^|\s)#\s*(SKIP|TODO)\b.*$/i;

function stripLocationSuffix(location: string): string {
  return location.replace(/:\d+:\d+$/, "");
}

function parseTapReport(input: ReportInput): ParsedReport {
  const timedOut = input.timedOut === true;
  const lines = input.stdout.replaceAll("\r\n", "\n").split("\n");
  const headerIndex = lines.findIndex((line) => line.trim().length > 0);
  if (headerIndex === -1 || !TAP_VERSION.test((lines[headerIndex] as string).trim())) {
    return {
      adapter: NODE_TEST_ADAPTER_ID,
      format: "tap",
      recognized: false,
      complete: false,
      completeness: "unknown",
      tests: [],
      unmatchedFilters: [],
      noTests: false,
      timedOut,
      buildFailures: [],
      errors: ["output does not start with a TAP version header"],
    };
  }

  const errors: string[] = [];
  const entries: TapEntry[] = [];
  const stack: Array<{ indent: number; name: string }> = [];
  const summary = new Map<string, number>();
  let plan: number | undefined;

  let index = headerIndex + 1;
  while (index < lines.length) {
    const line = lines[index] as string;
    index += 1;
    if (line.trim() === "" || TAP_VERSION.test(line.trim())) continue;

    const subtest = TAP_SUBTEST.exec(line);
    if (subtest !== null) {
      const indent = (subtest[1] as string).length;
      while (stack.length > 0 && (stack[stack.length - 1] as { indent: number }).indent >= indent) stack.pop();
      stack.push({ indent, name: (subtest[2] as string).trim() });
      continue;
    }

    const result = TAP_RESULT.exec(line);
    if (result !== null) {
      const indent = (result[1] as string).length;
      const ok = result[2] === "ok";
      const description = result[4] ?? "";
      let name = description.trim();
      let directive: "SKIP" | "TODO" | undefined;
      const directiveMatch = TAP_DIRECTIVE.exec(description);
      if (directiveMatch !== null) {
        directive = (directiveMatch[1] as string).toUpperCase() as "SKIP" | "TODO";
        name = description.slice(0, directiveMatch.index).trim();
      }
      if (name.length === 0) name = `test ${result[3] as string}`;
      const ancestors = stack.filter((frame) => frame.indent < indent).map((frame) => frame.name);
      const qualified = ancestors.length === 0 ? name : `${ancestors.join(" > ")} > ${name}`;

      let durationMs = 0;
      let type: "test" | "suite" | undefined;
      let location: string | undefined;
      const nextLine = lines[index];
      if (nextLine !== undefined && nextLine.trim() === "---") {
        const blockStartIndent = (nextLine.match(/^\s*/) ?? [""])[0].length;
        while (index < lines.length) {
          const blockLine = lines[index] as string;
          index += 1;
          const trimmed = blockLine.trim();
          if (trimmed === "...") {
            const closeIndent = (blockLine.match(/^\s*/) ?? [""])[0].length;
            if (closeIndent === blockStartIndent) break;
            continue;
          }
          const durationMatch = /^duration_ms:\s*([0-9.]+)/.exec(trimmed);
          if (durationMatch !== null) durationMs = Math.round(Number(durationMatch[1]));
          const typeMatch = /^type:\s*['"]?(test|suite)['"]?/.exec(trimmed);
          if (typeMatch !== null) type = typeMatch[1] as "test" | "suite";
          const locationMatch = /^location:\s*['"]?([^'"]+)['"]?/.exec(trimmed);
          if (locationMatch !== null) location = locationMatch[1] as string;
        }
      }
      entries.push({
        indent,
        ok,
        name: qualified,
        ancestors,
        ...(directive === undefined ? {} : { directive }),
        ...(type === undefined ? {} : { type }),
        durationMs,
        ...(location === undefined ? {} : { location }),
      });
      continue;
    }

    const planMatch = TAP_PLAN.exec(line);
    if (planMatch !== null) {
      if ((planMatch[1] as string).length === 0) {
        if (plan !== undefined) errors.push("more than one top-level TAP plan");
        plan = Number(planMatch[2]);
      }
      continue;
    }

    const summaryMatch = TAP_SUMMARY.exec(line);
    if (summaryMatch !== null) {
      summary.set(summaryMatch[1] as string, Number(summaryMatch[2]));
      continue;
    }
    if (/^\s*#/.test(line) || /^\s*duration_ms:/.test(line)) continue;
    errors.push(`unrecognized TAP line: ${JSON.stringify(line.slice(0, 80))}`);
  }

  const selectionRoot = input.workspaceRoot ?? input.selection?.root;
  const selectedFiles =
    input.selection?.files === undefined
      ? undefined
      : [
          ...new Set(
            input.selection.files.map((file) => relativeToWorkspace(selectionRoot, file)),
          ),
        ].sort((left, right) => left.localeCompare(right));
  const selectedSet = selectedFiles === undefined ? undefined : new Set(selectedFiles);
  const singleSelectedFile = selectedFiles !== undefined && selectedFiles.length === 1 ? selectedFiles[0] : undefined;
  const inventory =
    selectedFiles !== undefined && selectedFiles.length > 1 && input.workspaceRoot !== undefined
      ? inspectNodeTestInventory(input.workspaceRoot, selectedFiles)
      : undefined;
  const uniqueNameFile = (
    name: string,
  ):
    | { readonly status: "unique"; readonly file: string }
    | { readonly status: "ambiguous"; readonly count: number }
    | { readonly status: "none" }
    | { readonly status: "unavailable" } => {
    if (inventory === undefined || !inventory.reliable) return { status: "unavailable" };
    const candidates = inventory.byName.get(normalizeNodeTestName(name));
    if (candidates === undefined || candidates.size === 0) return { status: "none" };
    if (candidates.size === 1) return { status: "unique", file: [...candidates][0] as string };
    return { status: "ambiguous", count: candidates.size };
  };
  const fallbackFile =
    selectedFiles !== undefined && selectedFiles.length === 1
      ? singleSelectedFile ?? "unknown"
      : "unknown";

  const tests: ParsedTestRecord[] = [];
  const occurrences = new Map<string, number>();
  for (const entry of entries) {
    if (entry.type === undefined) errors.push(`TAP result "${entry.name}" does not state its type`);
    if (entry.type === "suite") continue;
    let file: string;
    if (entry.location !== undefined) {
      file = relativeToWorkspace(input.workspaceRoot, stripLocationSuffix(entry.location));
      if (selectedSet !== undefined && !selectedSet.has(file)) {
        errors.push(`TAP result "${entry.name}" location ${file} is outside the selected files`);
      }
      if (inventory !== undefined) {
        const mapped = uniqueNameFile(entry.name);
        if (mapped.status === "unique" && mapped.file !== file) {
          errors.push(
            `TAP result "${entry.name}" location ${file} conflicts with unique test name mapping to ${mapped.file}`,
          );
        }
      }
    } else if (singleSelectedFile !== undefined) {
      file = singleSelectedFile;
    } else if (selectedFiles !== undefined && selectedFiles.length > 1) {
      const mapped = uniqueNameFile(entry.name);
      if (mapped.status === "unique") {
        file = mapped.file;
      } else {
        file = "unknown";
        if (mapped.status === "ambiguous") {
          errors.push(`TAP result "${entry.name}" has no location and matches ${mapped.count} selected test names`);
        } else if (mapped.status === "none") {
          errors.push(`TAP result "${entry.name}" has no location and matches no selected test name`);
        } else {
          errors.push(
            `TAP result "${entry.name}" has no location and selected test names could not be normalized reliably`,
          );
        }
      }
    } else {
      file = fallbackFile;
    }
    let outcome: TestOutcome;
    if (entry.directive === "SKIP" || entry.directive === "TODO") outcome = "skip";
    else outcome = entry.ok ? "pass" : "fail";
    const key = `${file}\u0000${entry.name}`;
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    tests.push({
      id: canonicalTestId(NODE_TEST_ADAPTER_ID, file, entry.name, occurrence),
      file,
      name: entry.name,
      kind: classifyTestKind({ file, name: entry.name, adapter: NODE_TEST_ADAPTER_ID }),
      outcome,
      durationMs: Number.isFinite(entry.durationMs) ? entry.durationMs : 0,
    });
  }

  const topLevelResults = entries.filter((entry) => entry.indent === 0).length;
  if (plan === undefined) {
    errors.push("the TAP report has no top-level plan");
  } else if (plan !== topLevelResults) {
    errors.push(`the TAP plan announces ${plan} top-level results but ${topLevelResults} were listed`);
  }
  const requiredSummary = ["tests", "pass", "fail", "skipped", "todo"] as const;
  for (const key of requiredSummary) {
    if (!summary.has(key)) errors.push(`the TAP summary is missing "# ${key}"`);
  }
  if (summary.has("tests") && summary.get("tests") !== tests.length) {
    errors.push(`the TAP summary reports ${summary.get("tests")} tests but ${tests.length} records were parsed`);
  }
  const actualPass = entries.filter((entry) => entry.type !== "suite" && entry.ok && entry.directive === undefined).length;
  const actualFail = entries.filter((entry) => entry.type !== "suite" && !entry.ok && entry.directive === undefined).length;
  const actualSkipped = entries.filter((entry) => entry.type !== "suite" && entry.directive === "SKIP").length;
  const actualTodo = entries.filter((entry) => entry.type !== "suite" && entry.directive === "TODO").length;
  if (summary.has("pass") && summary.get("pass") !== actualPass) {
    errors.push(`the TAP summary reports ${summary.get("pass")} passed tests but ${actualPass} were listed`);
  }
  if (summary.has("fail") && summary.get("fail") !== actualFail) {
    errors.push(`the TAP summary reports ${summary.get("fail")} failed tests but ${actualFail} were listed`);
  }
  if (summary.has("skipped") && summary.get("skipped") !== actualSkipped) {
    errors.push(`the TAP summary reports ${summary.get("skipped")} skipped tests but ${actualSkipped} were listed`);
  }
  if (summary.has("todo") && summary.get("todo") !== actualTodo) {
    errors.push(`the TAP summary reports ${summary.get("todo")} todo tests but ${actualTodo} were listed`);
  }

  const seen = {
    files: new Set(tests.map((test) => test.file)),
    names: tests.map((test) => test.name),
    nodeIds: new Set<string>(),
    packages: new Set<string>(),
  };
  const unmatchedFilters = computeUnmatchedFilters(input.selection, seen, input.workspaceRoot);
  const complete = errors.length === 0;
  return {
    adapter: NODE_TEST_ADAPTER_ID,
    format: "tap",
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
