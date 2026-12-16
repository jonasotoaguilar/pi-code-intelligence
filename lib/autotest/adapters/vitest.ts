import type { TestKind } from "../types.ts";
import { existingInputs, findBinary, readWorkspaceText, snapshotInputs, walkWorkspaceFiles, workspaceFileExists } from "./fs.ts";
import { parseJsRunnerJson } from "./js-json.ts";
import {
  canonicalTestId,
  classifyTestKind,
  extractArrayStrings,
  extractStringSetting,
  globToRegExp,
  matchGlobs,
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
  ReportInput,
  TestRef,
  TestSelection,
} from "./types.ts";

// Toolchain note: vitest is not installed here; detection, enumeration, argv
// and JSON parsing are verified with a fake-runner shim and deterministic fixture
// (Node itself is the real-toolchain adapter integration).
export const VITEST_ADAPTER_ID = "vitest";
export const VITEST_ADAPTER_VERSION = "1.0.0";

const CONFIG_NAMES = [
  "vitest.config.ts",
  "vitest.config.js",
  "vitest.config.mts",
  "vitest.config.mjs",
  "vitest.config.cjs",
  "vitest.config.cts",
] as const;
const LOCKFILES = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
] as const;
const DEFAULT_INCLUDES = ["**/*.test.*", "**/*.spec.*"];

export interface VitestAdapterOptions {
  readonly env?: EnvRecord;
  readonly include?: readonly string[];
}

function findConfig(root: string): string | undefined {
  return CONFIG_NAMES.filter((name) => workspaceFileExists(root, name)).sort((left, right) => left.localeCompare(right))[0];
}

function readPackage(root: string): { status: "ok"; value?: Record<string, unknown> } | { status: "invalid" } {
  const text = readWorkspaceText(root, "package.json");
  if (text === undefined) return { status: "ok" };
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { status: "invalid" };
    return { status: "ok", value: parsed as Record<string, unknown> };
  } catch {
    return { status: "invalid" };
  }
}

function packageHasDependency(pkg: Record<string, unknown> | undefined, dependency: string): boolean {
  if (pkg === undefined) return false;
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    const section = pkg[field];
    if (typeof section === "object" && section !== null && !Array.isArray(section)) {
      if (dependency in (section as Record<string, unknown>)) return true;
    }
  }
  const scripts = pkg["scripts"];
  if (typeof scripts === "object" && scripts !== null && !Array.isArray(scripts)) {
    return Object.values(scripts as Record<string, unknown>).some(
      (value) => typeof value === "string" && new RegExp(`\\b${dependency}\\b`).test(value),
    );
  }
  return false;
}

function makeCapabilities(): AdapterCapabilities {
  return {
    runner: "vitest",
    displayName: "Vitest",
    languages: ["typescript", "javascript"],
    granularity: "file",
    fileSelectable: true,
    nameSelectable: true,
    symbolSelectable: false,
    supportsRelatedSelection: true,
    supportsListing: false,
    reportFormats: ["vitest-json"],
  };
}

export function createVitestAdapter(options: VitestAdapterOptions = {}): Adapter {
  const adapter: Adapter = {
    id: VITEST_ADAPTER_ID,
    version: VITEST_ADAPTER_VERSION,
    capabilities: makeCapabilities(),

    detect(workspace: AdapterWorkspace): AdapterDetection {
      const pkg = readPackage(workspace.root);
      if (pkg.status === "invalid") {
        return { status: "unavailable", reason: "unsupported-syntax", detail: "package.json is not valid JSON" };
      }
      const config = findConfig(workspace.root);
      const dependencySignal = packageHasDependency(pkg.value, "vitest");
      if (config === undefined && !dependencySignal) {
        return { status: "unavailable", reason: "not-detected", detail: "no vitest config or dependency" };
      }
      const binary = findBinary(workspace.root, ["vitest"], options.env);
      if (binary === undefined) {
        return { status: "unavailable", reason: "runner-not-found", detail: "vitest binary is not available" };
      }
      return {
        status: "available",
        runnerPath: binary,
        ...(workspaceFileExists(workspace.root, "package.json") ? { manifest: "package.json" } : {}),
        ...(config === undefined ? {} : { config }),
      };
    },

    enumerate(workspace: AdapterWorkspace): EnumerationResult {
      const config = findConfig(workspace.root);
      const configText = config === undefined ? undefined : readWorkspaceText(workspace.root, config);
      const includes = options.include ?? (configText === undefined ? undefined : extractArrayStrings(configText, "include")) ?? DEFAULT_INCLUDES;
      const excludes = configText === undefined ? [] : (extractArrayStrings(configText, "exclude") ?? []);
      const unknowns: string[] = [];
      const compile = (patterns: readonly string[], label: string): RegExp[] => {
        const compiled: RegExp[] = [];
        for (const pattern of patterns) {
          const regex = globToRegExp(pattern);
          if (regex === undefined) {
            unknowns.push(`unsupported-glob:${label}:${pattern}`);
          } else {
            compiled.push(regex);
          }
        }
        return compiled;
      };
      const includeRegexes = compile(includes, config ?? "default");
      const excludeRegexes = compile(excludes, config ?? "default");
      const files = walkWorkspaceFiles(workspace.root);
      const tests: TestRef[] = files
        .filter((file) => matchGlobs(file, includeRegexes) && !matchGlobs(file, excludeRegexes))
        .map((file) => {
          const kind: TestKind = classifyTestKind({ file, adapter: VITEST_ADAPTER_ID });
          return {
            id: canonicalTestId(VITEST_ADAPTER_ID, file, file),
            file,
            name: file,
            kind,
            granularity: "file",
            adapter: VITEST_ADAPTER_ID,
          };
        });
      return { adapter: VITEST_ADAPTER_ID, tests, complete: unknowns.length === 0, unknowns };
    },

    argv(selection: TestSelection): ArgvPlan {
      const files = normalizeSelectionFiles(selection.root, selection.files);
      const names = [...(selection.names ?? [])].sort((left, right) => left.localeCompare(right));
      const args = ["--run", "--reporter=json"];
      if (names.length > 0) args.push("-t", names.join("|"));
      args.push(...files);
      return {
        command: "vitest",
        args,
        cwd: selection.root,
        report: { format: "vitest-json", stdout: true, stderr: true },
        selection: { files, names, granularity: "file" },
      };
    },

    parseReport(input: ReportInput): ParsedReport {
      return parseJsRunnerJson(input, VITEST_ADAPTER_ID, "vitest-json");
    },

    fingerprintInputs(workspace: AdapterWorkspace): readonly FingerprintInput[] {
      const config = findConfig(workspace.root);
      const configText = config === undefined ? undefined : readWorkspaceText(workspace.root, config);
      const specifications: Array<{ path: string; role: FingerprintInput["role"] }> = [
        { path: "package.json", role: "manifest" },
        ...LOCKFILES.map((path) => ({ path, role: "lockfile" as const })),
        { path: "tsconfig.json", role: "config" },
        ...CONFIG_NAMES.map((path) => ({ path, role: "config" as const })),
        { path: "vite.config.ts", role: "config" },
        { path: "vite.config.js", role: "config" },
        { path: "vite.config.mts", role: "config" },
      ];
      if (configText !== undefined) {
        const globalSetup = extractStringSetting(configText, "globalSetup");
        const globalSetups = globalSetup === undefined
          ? (extractArrayStrings(configText, "globalSetup") ?? [])
          : [globalSetup];
        for (const setup of globalSetups) {
          specifications.push({ path: relativeToWorkspace(workspace.root, setup.replace(/^<rootDir>\//, "")), role: "global-setup" });
        }
      }
      return [...existingInputs(workspace.root, specifications), ...snapshotInputs(workspace.root)];
    },
  };
  return adapter;
}

export const vitestAdapter: Adapter = createVitestAdapter();
