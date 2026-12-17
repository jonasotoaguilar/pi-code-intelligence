import type { TestGranularity, TestKind, TestOutcome } from "../types.ts";

/** An adapter's normalized reference to one test entity. */
export interface TestRef {
  /** Canonical identifier produced by `canonicalTestId`. */
  readonly id: string;
  /** Workspace-relative POSIX path of the test file. */
  readonly file: string;
  /** Runner test name/id inside the file (node id suffix, Go test path, Rust path). */
  readonly name: string;
  /** Symbol name when the runner id maps directly to one symbol. */
  readonly symbol?: string;
  readonly kind: TestKind;
  readonly granularity: TestGranularity;
  readonly adapter: string;
}

export interface AdapterWorkspace {
  readonly root: string;
}

export type ReportFormat =
  | "tap"
  | "vitest-json"
  | "jest-json"
  | "pytest-junit-xml"
  | "pytest-text"
  | "go-json"
  | "libtest"
  | "libtest-json"
  | "nextest-junit"
  | "unknown";

export interface AdapterCapabilities {
  readonly runner: string;
  readonly displayName: string;
  readonly languages: readonly string[];
  readonly granularity: TestGranularity;
  readonly fileSelectable: boolean;
  readonly nameSelectable: boolean;
  readonly symbolSelectable: boolean;
  /** Static related-selection flags (Jest/Vitest); never dynamic-import safe by itself. */
  readonly supportsRelatedSelection: boolean;
  /** Static listing capability (Rust nextest listing JSON), never executed while indexing. */
  readonly supportsListing: boolean;
  readonly reportFormats: readonly ReportFormat[];
}

export interface AdapterDetection {
  readonly status: "available" | "unavailable";
  readonly reason?: string;
  readonly detail?: string;
  readonly runnerPath?: string;
  readonly manifest?: string;
  readonly config?: string;
}

export interface EnumerationResult {
  readonly adapter: string;
  readonly tests: readonly TestRef[];
  readonly complete: boolean;
  readonly unknowns: readonly string[];
}

export interface TestSelection {
  readonly root: string;
  readonly files?: readonly string[];
  readonly names?: readonly string[];
  readonly nodeIds?: readonly string[];
  readonly packages?: readonly string[];
  readonly reportFile?: string;
  /** Set when selection widened to the complete unfiltered suite for this adapter. */
  readonly fullSuite?: boolean;
}

export interface ArgvPlan {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly report: {
    readonly format: ReportFormat;
    readonly stdout: boolean;
    readonly stderr: boolean;
    readonly file?: string;
  };
  readonly selection: {
    readonly files: readonly string[];
    readonly names: readonly string[];
    readonly granularity: TestGranularity;
  };
}

export interface ReportInput {
  readonly stdout: string;
  readonly stderr?: string;
  readonly reportText?: string;
  readonly workspaceRoot?: string;
  readonly selection?: TestSelection;
  readonly timedOut?: boolean;
  readonly exitCode?: number | null;
  readonly durationMs?: number;
}

export interface ParsedTestRecord {
  readonly id: string;
  readonly file: string;
  readonly name: string;
  readonly symbol?: string;
  readonly kind: TestKind;
  readonly outcome: TestOutcome;
  readonly durationMs: number;
  readonly retries?: number;
  readonly package?: string;
}

export interface ParsedReport {
  readonly adapter: string;
  readonly format: ReportFormat;
  readonly recognized: boolean;
  readonly complete: boolean;
  readonly completeness: "complete" | "partial" | "unknown";
  readonly tests: readonly ParsedTestRecord[];
  readonly unmatchedFilters: readonly string[];
  readonly noTests: boolean;
  readonly timedOut: boolean;
  readonly buildFailures: readonly string[];
  readonly errors: readonly string[];
}

export type FingerprintRole = "manifest" | "lockfile" | "config" | "global-setup" | "snapshot" | "test" | "other";

export interface FingerprintInput {
  readonly path: string;
  readonly role: FingerprintRole;
}

export interface Adapter {
  readonly id: string;
  readonly version: string;
  readonly capabilities: AdapterCapabilities;
  detect(workspace: AdapterWorkspace): AdapterDetection;
  enumerate(workspace: AdapterWorkspace): EnumerationResult;
  argv(selection: TestSelection): ArgvPlan;
  parseReport(input: ReportInput): ParsedReport;
  fingerprintInputs(workspace: AdapterWorkspace): readonly FingerprintInput[];
}

export type EnvRecord = Readonly<Record<string, string | undefined>>;
