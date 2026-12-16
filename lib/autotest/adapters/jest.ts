import type { TestKind } from "../types.ts";
import { existingInputs, findBinary, readWorkspaceText, snapshotInputs, walkWorkspaceFiles, workspaceFileExists } from "./fs.ts";
import { parseJsRunnerJson } from "./js-json.ts";
import {
  canonicalTestId,
  classifyTestKind,
  extractArrayStrings,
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

// Toolchain note: jest is not installed here; detection, enumeration, argv and
// JSON parsing are verified with a fake-runner shim and deterministic fixture.
export const JEST_ADAPTER_ID = "jest";
export const JEST_ADAPTER_VERSION = "1.0.0";

const CONFIG_NAMES = [
  "jest.config.ts",
  "jest.config.js",
  "jest.config.cjs",
  "jest.config.mjs",
  "jest.config.json",
] as const;
const LOCKFILES = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
] as const;
const DEFAULT_PATTERNS = ["**/*.test.*", "**/*.spec.*", "**/__tests__/**/*"];

export interface JestAdapterOptions {
  readonly env?: EnvRecord;
  readonly testMatch?: readonly string[];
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

function packageHasJest(pkg: Record<string, unknown> | undefined): boolean {
  if (pkg === undefined) return false;
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    const section = pkg[field];
    if (typeof section === "object" && section !== null && !Array.isArray(section) && "jest" in section) return true;
  }
  if (typeof pkg["jest"] === "object" && pkg["jest"] !== null) return true;
  const scripts = pkg["scripts"];
  if (typeof scripts === "object" && scripts !== null && !Array.isArray(scripts)) {
    return Object.values(scripts as Record<string, unknown>).some(
      (value) => typeof value === "string" && /\bjest\b/.test(value),
    );
  }
  return false;
}

function makeCapabilities(): AdapterCapabilities {
  return {
    runner: "jest",
    displayName: "Jest",
    languages: ["typescript", "javascript"],
    granularity: "file",
    fileSelectable: true,
    nameSelectable: true,
    symbolSelectable: false,
    supportsRelatedSelection: true,
    supportsListing: false,
    reportFormats: ["jest-json"],
  };
}

export function createJestAdapter(options: JestAdapterOptions = {}): Adapter {
  const adapter: Adapter = {
    id: JEST_ADAPTER_ID,
    version: JEST_ADAPTER_VERSION,
    capabilities: makeCapabilities(),

    detect(workspace: AdapterWorkspace): AdapterDetection {
      const pkg = readPackage(workspace.root);
      if (pkg.status === "invalid") {
        return { status: "unavailable", reason: "unsupported-syntax", detail: "package.json is not valid JSON" };
      }
      const config = findConfig(workspace.root);
      if (config === undefined && !packageHasJest(pkg.value)) {
        return { status: "unavailable", reason: "not-detected", detail: "no jest config or dependency" };
      }
      const binary = findBinary(workspace.root, ["jest"], options.env);
      if (binary === undefined) {
        return { status: "unavailable", reason: "runner-not-found", detail: "jest binary is not available" };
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
      let patterns: readonly string[] | undefined = options.testMatch;
      if (patterns === undefined && configText !== undefined) {
        patterns = extractArrayStrings(configText, "testMatch");
      }
      if (patterns === undefined) {
        const pkg = readPackage(workspace.root);
        const jestConfig = pkg.status === "ok" ? pkg.value?.["jest"] : undefined;
        if (typeof jestConfig === "object" && jestConfig !== null && !Array.isArray(jestConfig)) {
          const match = (jestConfig as Record<string, unknown>)["testMatch"];
          if (Array.isArray(match) && match.every((value) => typeof value === "string")) {
            patterns = match as string[];
          }
        }
      }
      const unknowns: string[] = [];
      const effectivePatterns = patterns ?? DEFAULT_PATTERNS;
      const regexes: RegExp[] = [];
      for (const pattern of effectivePatterns) {
        const regex = globToRegExp(pattern);
        if (regex === undefined) unknowns.push(`unsupported-glob:${config ?? "default"}:${pattern}`);
        else regexes.push(regex);
      }
      const files = walkWorkspaceFiles(workspace.root);
      const tests: TestRef[] = files
        .filter((file) => matchGlobs(file, regexes))
        .map((file) => {
          const kind: TestKind = classifyTestKind({ file, adapter: JEST_ADAPTER_ID });
          return {
            id: canonicalTestId(JEST_ADAPTER_ID, file, file),
            file,
            name: file,
            kind,
            granularity: "file",
            adapter: JEST_ADAPTER_ID,
          };
        });
      return { adapter: JEST_ADAPTER_ID, tests, complete: unknowns.length === 0, unknowns };
    },

    argv(selection: TestSelection): ArgvPlan {
      const files = normalizeSelectionFiles(selection.root, selection.files);
      const names = [...(selection.names ?? [])].sort((left, right) => left.localeCompare(right));
      const args = ["--runTestsByPath", "--json"];
      if (names.length > 0) args.push("-t", names.join("|"));
      args.push(...files);
      return {
        command: "jest",
        args,
        cwd: selection.root,
        report: { format: "jest-json", stdout: true, stderr: true },
        selection: { files, names, granularity: "file" },
      };
    },

    parseReport(input: ReportInput): ParsedReport {
      return parseJsRunnerJson(input, JEST_ADAPTER_ID, "jest-json");
    },

    fingerprintInputs(workspace: AdapterWorkspace): readonly FingerprintInput[] {
      const config = findConfig(workspace.root);
      const configText = config === undefined ? undefined : readWorkspaceText(workspace.root, config);
      const specifications: Array<{ path: string; role: FingerprintInput["role"] }> = [
        { path: "package.json", role: "manifest" },
        ...LOCKFILES.map((path) => ({ path, role: "lockfile" as const })),
        { path: "tsconfig.json", role: "config" },
        ...CONFIG_NAMES.map((path) => ({ path, role: "config" as const })),
      ];
      if (configText !== undefined) {
        for (const key of ["setupFiles", "setupFilesAfterEnv", "globalSetup", "globalTeardown"]) {
          const values = extractArrayStrings(configText, key) ?? [];
          for (const value of values) {
            specifications.push({
              path: relativeToWorkspace(workspace.root, value.replace(/^<rootDir>\//, "")),
              role: key.includes("setup") || key.includes("Teardown") ? "global-setup" : "config",
            });
          }
        }
      }
      return [...existingInputs(workspace.root, specifications), ...snapshotInputs(workspace.root)];
    },
  };
  return adapter;
}

export const jestAdapter: Adapter = createJestAdapter();
