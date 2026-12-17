import { existsSync, mkdirSync, realpathSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { openDatabase } from "../storage/sqlite/database.ts";
import { readSchemaVersion } from "../storage/sqlite/migrations.ts";
import { computeRunnerFingerprint, digestFileSet, type FileDigestEntry, type RunnerFingerprintInput } from "./fingerprints.ts";
import { confineWorkspacePath } from "./paths.ts";
import { decideRecyclable, type RecycleDecision, type RecycleReason } from "./recycle.ts";
import { isSha256Hex, isTestGranularity, isTestKind, isTestOutcome, type TestKind, type TestOutcome } from "./types.ts";
import type {
  GraphGap,
  MapFingerprintInput,
  TestMapAffectedQuery,
  TestMapAffectedResult,
  TestMapEdgeRecord,
  TestMapFileRecord,
  TestMapGapRecord,
  TestMapIncrementalInput,
  TestMapIncrementalResult,
  TestMapMetadata,
  TestMapSnapshot,
  TestMapTestRecord,
  TestMapTestRef,
  WriteTestMapInput,
  WriteTestMapResult,
} from "./graph/types.ts";

/**
 * Auto-test result store.
 *
 * One SQLite WAL database per agent home (never a global singleton), opened
 * through an injected directory. The database is a cache of measured results:
 * a schema version mismatch or a corrupt file is deleted and rebuilt empty,
 * never downgraded or trusted. Every path written is confined to the owning
 * workspace root, every query is parameterized, and no shell is ever started.
 */

export const AUTOTEST_SCHEMA_VERSION = 4;

const EXPECTED_TABLES = [
  "config_fingerprints",
  "depset_fingerprints",
  "env_fingerprints",
  "input_fingerprints",
  "map_file_edges",
  "map_file_gaps",
  "map_files",
  "map_metadata",
  "map_test_dependencies",
  "map_tests",
  "run_details",
  "runs",
  "schema_meta",
  "test_results",
  "tests",
  "workspaces",
] as const;

const SCHEMA_SQL = `
CREATE TABLE schema_meta (
  version INTEGER NOT NULL
);
CREATE TABLE workspaces (
  workspace_id TEXT NOT NULL PRIMARY KEY,
  root TEXT NOT NULL UNIQUE
);
CREATE TABLE env_fingerprints (
  fingerprint TEXT NOT NULL PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE TABLE config_fingerprints (
  fingerprint TEXT NOT NULL PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE TABLE input_fingerprints (
  workspace_id TEXT NOT NULL,
  path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, path),
  FOREIGN KEY (workspace_id) REFERENCES workspaces (workspace_id) ON DELETE CASCADE
);
CREATE TABLE depset_fingerprints (
  workspace_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  deps TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, digest),
  FOREIGN KEY (workspace_id) REFERENCES workspaces (workspace_id) ON DELETE CASCADE
);
CREATE TABLE tests (
  workspace_id TEXT NOT NULL,
  test_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  name TEXT NOT NULL,
  symbol TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('unit', 'component', 'integration', 'e2e', 'unknown')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, test_id),
  FOREIGN KEY (workspace_id) REFERENCES workspaces (workspace_id) ON DELETE CASCADE
);
CREATE TABLE runs (
  run_id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
  filtered INTEGER NOT NULL CHECK (filtered IN (0, 1)),
  hermetic INTEGER NOT NULL CHECK (hermetic IN (0, 1)),
  command TEXT NOT NULL,
  runner TEXT NOT NULL,
  adapter_version TEXT NOT NULL,
  filter TEXT,
  runner_fingerprint TEXT NOT NULL,
  env_fingerprint TEXT NOT NULL,
  config_fingerprint TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  exit_code INTEGER,
  FOREIGN KEY (workspace_id) REFERENCES workspaces (workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (env_fingerprint) REFERENCES env_fingerprints (fingerprint),
  FOREIGN KEY (config_fingerprint) REFERENCES config_fingerprints (fingerprint)
);
CREATE INDEX runs_workspace ON runs (workspace_id, run_id);
CREATE TABLE test_results (
  result_id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  workspace_id TEXT NOT NULL,
  test_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  name TEXT NOT NULL,
  symbol TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('unit', 'component', 'integration', 'e2e', 'unknown')),
  outcome TEXT NOT NULL CHECK (outcome IN ('pass', 'fail', 'error', 'skip', 'flaky')),
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  test_file_digest TEXT NOT NULL,
  dependency_digest TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  FOREIGN KEY (run_id) REFERENCES runs (run_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id) REFERENCES workspaces (workspace_id) ON DELETE CASCADE
);
CREATE INDEX test_results_latest ON test_results (workspace_id, test_id, run_id DESC, result_id DESC);
CREATE INDEX test_results_recent ON test_results (workspace_id, result_id DESC);
CREATE TABLE run_details (
  run_id INTEGER NOT NULL PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  output TEXT NOT NULL,
  truncated INTEGER NOT NULL CHECK (truncated IN (0, 1)),
  reason TEXT,
  recorded_at INTEGER NOT NULL,
  FOREIGN KEY (run_id) REFERENCES runs (run_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id) REFERENCES workspaces (workspace_id) ON DELETE CASCADE
);
CREATE INDEX run_details_workspace ON run_details (workspace_id, run_id);
CREATE TABLE map_metadata (
  workspace_id TEXT NOT NULL PRIMARY KEY,
  adapter_set TEXT NOT NULL,
  map_fingerprint TEXT NOT NULL,
  env_fingerprint TEXT,
  built_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
  graph_version TEXT NOT NULL,
  build_gaps TEXT NOT NULL,
  fingerprint_inputs TEXT NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces (workspace_id) ON DELETE CASCADE
);
CREATE TABLE map_files (
  workspace_id TEXT NOT NULL,
  path TEXT NOT NULL,
  language TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  supported INTEGER NOT NULL CHECK (supported IN (0, 1)),
  in_graph INTEGER NOT NULL CHECK (in_graph IN (0, 1)),
  PRIMARY KEY (workspace_id, path),
  FOREIGN KEY (workspace_id) REFERENCES workspaces (workspace_id) ON DELETE CASCADE
);
CREATE INDEX map_files_language ON map_files (workspace_id, language);
CREATE TABLE map_file_edges (
  workspace_id TEXT NOT NULL,
  from_path TEXT NOT NULL,
  to_path TEXT NOT NULL,
  PRIMARY KEY (workspace_id, from_path, to_path),
  FOREIGN KEY (workspace_id) REFERENCES workspaces (workspace_id) ON DELETE CASCADE
);
CREATE INDEX map_file_edges_to ON map_file_edges (workspace_id, to_path, from_path);
CREATE TABLE map_file_gaps (
  workspace_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  code TEXT NOT NULL,
  detail TEXT NOT NULL,
  PRIMARY KEY (workspace_id, file_path, code, detail),
  FOREIGN KEY (workspace_id) REFERENCES workspaces (workspace_id) ON DELETE CASCADE
);
CREATE INDEX map_file_gaps_file ON map_file_gaps (workspace_id, file_path);
CREATE TABLE map_tests (
  workspace_id TEXT NOT NULL,
  test_id TEXT NOT NULL,
  adapter_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  name TEXT NOT NULL,
  symbol TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('unit', 'component', 'integration', 'e2e', 'unknown')),
  granularity TEXT NOT NULL CHECK (granularity IN ('symbol', 'file', 'suite', 'package')),
  dependency_digest TEXT NOT NULL,
  uncertain INTEGER NOT NULL DEFAULT 0 CHECK (uncertain IN (0, 1)),
  uncertainty TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, test_id),
  FOREIGN KEY (workspace_id) REFERENCES workspaces (workspace_id) ON DELETE CASCADE
);
CREATE INDEX map_tests_file ON map_tests (workspace_id, file_path);
CREATE INDEX map_tests_adapter ON map_tests (workspace_id, adapter_id);
CREATE INDEX map_tests_uncertain ON map_tests (workspace_id, uncertain);
CREATE TABLE map_test_dependencies (
  workspace_id TEXT NOT NULL,
  test_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  PRIMARY KEY (workspace_id, test_id, file_path),
  FOREIGN KEY (workspace_id, test_id) REFERENCES map_tests (workspace_id, test_id) ON DELETE CASCADE
);
CREATE INDEX map_test_dependencies_file ON map_test_dependencies (workspace_id, file_path, test_id);
`; 

export function autotestDatabasePath(agentDir: string): string {
  return join(agentDir, "code-intelligence", "autotest", "autotest.db");
}

export type StoreResult<T> =
  | { readonly status: "found"; readonly value: T }
  | { readonly status: "invalid"; readonly reason: string }
  | { readonly status: "conflict"; readonly reason: string }
  | { readonly status: "unavailable"; readonly reason: string; readonly detail?: string };

export interface WorkspaceRef {
  readonly id: string;
  readonly root: string;
}

export interface RecordRunInput {
  readonly workspace: WorkspaceRef;
  readonly complete: boolean;
  /** True when the run selected only a subset or applied a name/path filter. */
  readonly filtered: boolean;
  readonly hermetic: boolean;
  readonly command: string;
  /** Optional normalized variant used for the runner fingerprint (raw command stays displayed). */
  readonly runnerFingerprintCommand?: string;
  readonly runner: string;
  readonly adapterVersion: string;
  readonly filter?: string | null;
  readonly envFingerprint: string;
  readonly configFingerprint: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly exitCode?: number | null;
}

export interface TestResultInput {
  readonly testId: string;
  readonly file: string;
  readonly name: string;
  readonly symbol?: string | null;
  readonly kind: TestKind;
  readonly outcome: TestOutcome;
  readonly durationMs: number;
  readonly testFileDigest: string;
  readonly dependencyDigest: string;
  readonly dependencies?: readonly FileDigestEntry[];
}

export interface SelectedTestPlan {
  readonly testId: string;
  readonly file: string;
  readonly name: string;
  readonly symbol?: string | null;
  readonly kind: TestKind;
  readonly testFileDigest: string;
  readonly dependencyDigest: string;
  /** When true the map closure is uncertain and the test must never recycle. */
  readonly uncertain?: boolean;
}

export interface RecyclablePlanQuery {
  readonly workspaceId: string;
  readonly runner: RunnerFingerprintInput;
  readonly envFingerprint: string;
  readonly configFingerprint: string;
  readonly tests: readonly SelectedTestPlan[];
}

export interface RecyclablePlanEntry {
  readonly testId: string;
  readonly file: string;
  readonly name: string;
  readonly recyclable: boolean;
  readonly reason: RecycleReason;
}

export interface RecyclablePlan {
  readonly entries: readonly RecyclablePlanEntry[];
  readonly recyclableTestIds: readonly string[];
  readonly mustRunTestIds: readonly string[];
  readonly mustRunEntries: readonly RecyclablePlanEntry[];
}

export interface RecentResultsQuery {
  readonly workspaceId: string;
  readonly limit?: number;
}

export interface RecentTestResult {
  readonly runId: number;
  readonly testId: string;
  readonly file: string;
  readonly name: string;
  readonly symbol?: string;
  readonly kind: TestKind;
  readonly outcome: TestOutcome;
  readonly durationMs: number;
  readonly testFileDigest: string;
  readonly dependencyDigest: string;
  readonly envFingerprint: string;
  readonly runnerFingerprint: string;
  readonly configFingerprint: string;
  readonly complete: boolean;
  readonly filtered: boolean;
  readonly hermetic: boolean;
  readonly command: string;
  readonly runner: string;
  readonly recordedAt: number;
}

export interface RecordRunDetailInput {
  readonly runId: number;
  readonly workspaceId: string;
  readonly output: string;
  readonly truncated?: boolean;
  readonly reason?: string;
}

export interface RunDetailRecord {
  readonly runId: number;
  readonly workspaceId: string;
  readonly command: string;
  readonly runner: string;
  readonly adapterVersion: string;
  readonly complete: boolean;
  readonly filtered: boolean;
  readonly exitCode: number | null;
  readonly output: string;
  readonly truncated: boolean;
  readonly reason?: string;
  readonly recordedAt: number;
}

export interface AutotestStore {
  readonly databasePath: string;
  readonly schemaVersion: number;
  recordRun(input: RecordRunInput): StoreResult<{ readonly runId: number }>;
  recordTestResults(runId: number, results: readonly TestResultInput[]): StoreResult<{ readonly recorded: number }>;
  recordRunDetail(input: RecordRunDetailInput): StoreResult<{ readonly runId: number; readonly recorded: boolean }>;
  readRunDetail(query: {
    readonly workspaceId: string;
    readonly runId: number;
  }): StoreResult<RunDetailRecord>;
  queryRecyclablePlan(query: RecyclablePlanQuery): StoreResult<RecyclablePlan>;
  listRecentResults(query: RecentResultsQuery): StoreResult<readonly RecentTestResult[]>;
  readTestMapMetadata(query: { readonly workspaceId: string }): StoreResult<TestMapMetadata | undefined>;
  readTestMapSnapshot(query: { readonly workspaceId: string }): StoreResult<TestMapSnapshot>;
  writeTestMap(input: WriteTestMapInput): StoreResult<WriteTestMapResult>;
  applyTestMapChanges(input: TestMapIncrementalInput): StoreResult<TestMapIncrementalResult>;
  readTestMapFiles(query: {
    readonly workspaceId: string;
    readonly paths?: readonly string[];
  }): StoreResult<readonly TestMapFileRecord[]>;
  readTestMapEdges(query: {
    readonly workspaceId: string;
    readonly from?: readonly string[];
    readonly to?: readonly string[];
  }): StoreResult<readonly TestMapEdgeRecord[]>;
  readTestMapGaps(query: {
    readonly workspaceId: string;
    readonly files?: readonly string[];
    readonly codes?: readonly string[];
  }): StoreResult<readonly TestMapGapRecord[]>;
  listTestMapDependents(query: {
    readonly workspaceId: string;
    readonly files: readonly string[];
  }): StoreResult<readonly string[]>;
  readTestMapTestRecords(query: {
    readonly workspaceId: string;
    readonly testIds?: readonly string[];
    readonly files?: readonly string[];
    readonly limit?: number;
  }): StoreResult<readonly TestMapTestRecord[]>;
  countTestMapFiles(query: { readonly workspaceId: string }): StoreResult<number>;
  countTestMapTests(query: { readonly workspaceId: string }): StoreResult<number>;
  queryTestMapAffected(query: TestMapAffectedQuery): StoreResult<TestMapAffectedResult>;
  listTestMapTests(query: { readonly workspaceId: string; readonly limit?: number }): StoreResult<readonly TestMapTestRef[]>;
  close(): void;
}

export type RebuildReason = "none" | "schema-mismatch" | "schema-newer" | "corrupt";

export interface AutotestStoreReport {
  readonly databasePath: string;
  readonly schemaVersion: number;
  readonly rebuilt: RebuildReason;
  readonly journalMode: string;
  readonly warnings: readonly { readonly code: string; readonly detail: string }[];
}

export interface OpenAutotestStoreOptions {
  /** Agent home; the database lives at `<agentDir>/code-intelligence/autotest/autotest.db`. */
  readonly agentDir?: string;
  /** Explicit database path (tests and diagnostics); takes precedence over `agentDir`. */
  readonly databasePath?: string;
  readonly busyTimeoutMs?: number;
  readonly now?: () => number;
}

export type OpenAutotestStoreResult =
  | { readonly status: "opened"; readonly store: AutotestStore; readonly report: AutotestStoreReport }
  | { readonly status: "unavailable"; readonly reason: string; readonly detail?: string };

type Row = Record<string, unknown>;

const DEFAULT_BUSY_TIMEOUT_MS = 2_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function asNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

function asBoolean(value: unknown): boolean {
  return value === 1 || value === 1n || value === true;
}

function isCorruptionMessage(message: string): boolean {
  return /not a database|malformed|corrupt|file is encrypted|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("\u0000");
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && Number.isFinite(value);
}

function removeDatabaseFiles(databasePath: string): void {
  if (databasePath === ":memory:") return;
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    try {
      unlinkSync(`${databasePath}${suffix}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        // Keep going; a leftover sidecar will be handled by the next open attempt.
      }
    }
  }
}

function listTables(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Row[];
  return new Set(rows.map((row) => asString(row["name"])));
}

type SchemaInspection =
  | { readonly status: "fresh" }
  | { readonly status: "current" }
  | { readonly status: "mismatch" }
  | { readonly status: "newer" };

function inspectSchema(db: DatabaseSync): SchemaInspection {
  const userVersion = readSchemaVersion(db);
  const tables = listTables(db);
  if (userVersion === 0 && tables.size === 0) return { status: "fresh" };
  if (userVersion > AUTOTEST_SCHEMA_VERSION) return { status: "newer" };
  if (userVersion !== AUTOTEST_SCHEMA_VERSION) return { status: "mismatch" };
  for (const table of EXPECTED_TABLES) {
    if (!tables.has(table)) return { status: "mismatch" };
  }
  try {
    const row = db.prepare("SELECT version FROM schema_meta LIMIT 1").get() as Row | undefined;
    if (row === undefined || asNumber(row["version"]) !== AUTOTEST_SCHEMA_VERSION) return { status: "mismatch" };
  } catch {
    return { status: "mismatch" };
  }
  return { status: "current" };
}

function quickCheck(db: DatabaseSync): { ok: boolean; detail?: string } {
  try {
    const rows = db.prepare("PRAGMA quick_check").all() as Row[];
    const values = rows.map((row) => Object.values(row)[0]);
    if (values.length === 1 && values[0] === "ok") return { ok: true };
    return { ok: false, detail: values.map(String).join("; ") };
  } catch (error) {
    return { ok: false, detail: messageOf(error) };
  }
}

function createSchema(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(SCHEMA_SQL);
    db.exec(`PRAGMA user_version = ${AUTOTEST_SCHEMA_VERSION}`);
    db.prepare("INSERT INTO schema_meta (version) VALUES (?)").run(AUTOTEST_SCHEMA_VERSION);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Transaction already rolled back.
    }
    throw error;
  }
}

function validateWorkspace(input: unknown): { status: "ok"; id: string; root: string } | { status: "invalid"; reason: string } {
  if (!isRecord(input)) return { status: "invalid", reason: "workspace must be an object" };
  const id = input["id"];
  const root = input["root"];
  if (!isNonEmptyString(id)) return { status: "invalid", reason: "workspace id must be a non-empty string" };
  if (!isNonEmptyString(root) || !isAbsolute(root)) {
    return { status: "invalid", reason: "workspace root must be an absolute path" };
  }
  let canonical: string;
  try {
    canonical = existsSync(root) ? realpathSync(root) : resolve(root);
  } catch {
    return { status: "invalid", reason: "workspace root cannot be resolved" };
  }
  return { status: "ok", id, root: canonical };
}

function validateRunInput(input: unknown): { status: "ok"; value: {
  workspaceId: string;
  workspaceRoot: string;
  complete: boolean;
  filtered: boolean;
  hermetic: boolean;
  command: string;
  runnerFingerprintCommand: string;
  runner: string;
  adapterVersion: string;
  filter: string | null;
  envFingerprint: string;
  configFingerprint: string;
  startedAt: number;
  finishedAt: number;
  exitCode: number | null;
} } | { status: "invalid"; reason: string } {
  if (!isRecord(input)) return { status: "invalid", reason: "run input must be an object" };
  const workspace = validateWorkspace(input["workspace"]);
  if (workspace.status !== "ok") return { status: "invalid", reason: workspace.reason };
  const complete = input["complete"];
  const filtered = input["filtered"];
  const hermetic = input["hermetic"];
  if (typeof complete !== "boolean" || typeof filtered !== "boolean" || typeof hermetic !== "boolean") {
    return { status: "invalid", reason: "complete, filtered and hermetic must be booleans" };
  }
  const command = input["command"];
  const runnerFingerprintCommand = input["runnerFingerprintCommand"];
  const runner = input["runner"];
  const adapterVersion = input["adapterVersion"];
  if (!isNonEmptyString(command)) return { status: "invalid", reason: "command must be a non-empty string" };
  if (runnerFingerprintCommand !== undefined && !isNonEmptyString(runnerFingerprintCommand)) {
    return { status: "invalid", reason: "runnerFingerprintCommand must be a non-empty string" };
  }
  if (!isNonEmptyString(runner)) return { status: "invalid", reason: "runner must be a non-empty string" };
  if (!isNonEmptyString(adapterVersion)) return { status: "invalid", reason: "adapterVersion must be a non-empty string" };
  const rawFilter = input["filter"];
  if (rawFilter !== undefined && rawFilter !== null && typeof rawFilter !== "string") {
    return { status: "invalid", reason: "filter must be a string or null" };
  }
  const filter = typeof rawFilter === "string" && rawFilter.trim() !== "" ? rawFilter : null;
  if (filtered && filter === null) {
    return { status: "invalid", reason: "a filtered run must name its filter" };
  }
  if (!filtered && filter !== null) {
    return { status: "invalid", reason: "an unfiltered run must not carry a filter" };
  }
  const envFingerprint = input["envFingerprint"];
  const configFingerprint = input["configFingerprint"];
  if (!isSha256Hex(envFingerprint)) return { status: "invalid", reason: "envFingerprint must be a SHA-256 hex digest" };
  if (!isSha256Hex(configFingerprint)) {
    return { status: "invalid", reason: "configFingerprint must be a SHA-256 hex digest" };
  }
  const startedAt = input["startedAt"];
  const finishedAt = input["finishedAt"];
  if (!isInteger(startedAt) || !isInteger(finishedAt)) {
    return { status: "invalid", reason: "startedAt and finishedAt must be integer timestamps" };
  }
  if (finishedAt < startedAt) return { status: "invalid", reason: "finishedAt must not precede startedAt" };
  const rawExit = input["exitCode"];
  if (rawExit !== undefined && rawExit !== null && !isInteger(rawExit)) {
    return { status: "invalid", reason: "exitCode must be an integer or null" };
  }
  return {
    status: "ok",
    value: {
      workspaceId: workspace.id,
      workspaceRoot: workspace.root,
      complete,
      filtered,
      hermetic,
      command,
      runnerFingerprintCommand: runnerFingerprintCommand ?? command,
      runner,
      adapterVersion,
      filter,
      envFingerprint,
      configFingerprint,
      startedAt,
      finishedAt,
      exitCode: rawExit === undefined ? null : (rawExit as number | null),
    },
  };
}

function normalizeSafeRelativePath(candidate: string): string | undefined {
  if (!isNonEmptyString(candidate)) return undefined;
  let path = candidate.replaceAll("\\", "/");
  while (path.startsWith("./")) path = path.slice(2);
  if (path.length === 0 || path.startsWith("/") || path.split("/").includes("..")) return undefined;
  return path;
}

function parseJsonText(value: unknown): unknown {
  if (typeof value !== "string") return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function parseGapArray(value: unknown): GraphGap[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const gaps: GraphGap[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return undefined;
    const code = entry["code"];
    const detail = entry["detail"];
    const file = entry["file"];
    if (!isNonEmptyString(code) || typeof detail !== "string") return undefined;
    if (file !== undefined && (typeof file !== "string" || file.includes("\u0000"))) return undefined;
    gaps.push(file === undefined ? { code, detail } : { code, detail, file });
  }
  return gaps;
}

function parseFingerprintInputs(value: unknown): MapFingerprintInput[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const inputs: MapFingerprintInput[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return undefined;
    const path = entry["path"];
    const role = entry["role"];
    const contentHash = entry["contentHash"];
    const safePath = typeof path === "string" ? normalizeSafeRelativePath(path) : undefined;
    if (safePath === undefined || !isNonEmptyString(role) || !isSha256Hex(contentHash)) return undefined;
    inputs.push({ path: safePath, role: role as MapFingerprintInput["role"], contentHash });
  }
  return inputs;
}

function mapMetadataFromRow(row: Row | undefined): TestMapMetadata | undefined {
  if (row === undefined) return undefined;
  const buildGaps = parseGapArray(parseJsonText(row["build_gaps"]));
  const fingerprintInputs = parseFingerprintInputs(parseJsonText(row["fingerprint_inputs"]));
  if (buildGaps === undefined || fingerprintInputs === undefined) return undefined;
  const workspaceId = row["workspace_id"];
  const adapterSet = row["adapter_set"];
  const mapFingerprint = row["map_fingerprint"];
  const envFingerprint = row["env_fingerprint"];
  const builtAt = row["built_at"];
  const updatedAt = row["updated_at"];
  const graphVersion = row["graph_version"];
  if (!isNonEmptyString(workspaceId) || !isNonEmptyString(adapterSet) || !isNonEmptyString(graphVersion)) return undefined;
  if (!isNonEmptyString(mapFingerprint) || !isInteger(builtAt) || !isInteger(updatedAt)) return undefined;
  if (envFingerprint !== null && envFingerprint !== undefined && !isNonEmptyString(envFingerprint)) return undefined;
  return {
    workspaceId,
    adapterSet,
    mapFingerprint,
    ...(typeof envFingerprint === "string" ? { envFingerprint } : {}),
    builtAt,
    updatedAt,
    complete: asBoolean(row["complete"]),
    graphVersion,
    buildGaps,
    fingerprintInputs,
  };
}

function validateMapMetadataInput(
  raw: unknown,
): { readonly status: "ok"; readonly value: Omit<TestMapMetadata, "workspaceId"> } | { readonly status: "invalid"; readonly reason: string } {
  if (!isRecord(raw)) return { status: "invalid", reason: "map metadata must be an object" };
  const adapterSet = raw["adapterSet"];
  const mapFingerprint = raw["mapFingerprint"];
  const envFingerprint = raw["envFingerprint"];
  const builtAt = raw["builtAt"];
  const updatedAt = raw["updatedAt"];
  const complete = raw["complete"];
  const graphVersion = raw["graphVersion"];
  if (!isNonEmptyString(adapterSet)) return { status: "invalid", reason: "adapterSet must be a non-empty string" };
  if (!isSha256Hex(mapFingerprint)) return { status: "invalid", reason: "mapFingerprint must be a SHA-256 hex digest" };
  if (envFingerprint !== undefined && envFingerprint !== null && !isNonEmptyString(envFingerprint)) {
    return { status: "invalid", reason: "envFingerprint must be a non-empty string" };
  }
  if (!isInteger(builtAt) || !isInteger(updatedAt)) {
    return { status: "invalid", reason: "builtAt and updatedAt must be integer timestamps" };
  }
  if (typeof complete !== "boolean") return { status: "invalid", reason: "complete must be a boolean" };
  if (!isNonEmptyString(graphVersion)) return { status: "invalid", reason: "graphVersion must be a non-empty string" };
  const buildGaps = parseGapArray(raw["buildGaps"]);
  if (buildGaps === undefined) return { status: "invalid", reason: "buildGaps must be a gap array" };
  const fingerprintInputs = parseFingerprintInputs(raw["fingerprintInputs"]);
  if (fingerprintInputs === undefined) {
    return { status: "invalid", reason: "fingerprintInputs must be a fingerprint input array" };
  }
  return {
    status: "ok",
    value: {
      adapterSet,
      mapFingerprint,
      ...(typeof envFingerprint === "string" ? { envFingerprint } : {}),
      builtAt,
      updatedAt,
      complete,
      graphVersion,
      buildGaps,
      fingerprintInputs,
    },
  };
}


function validateMapFiles(rawInput: unknown): { ok: true; value: TestMapFileRecord[] } | { ok: false; reason: string } {
  if (!Array.isArray(rawInput)) return { ok: false, reason: "map files must be an array" };
  const files: TestMapFileRecord[] = [];
  for (const raw of rawInput) {
    if (!isRecord(raw)) return { ok: false, reason: "map file must be an object" };
    const path = typeof raw["path"] === "string" ? normalizeSafeRelativePath(raw["path"]) : undefined;
    const language = raw["language"];
    const contentHash = raw["contentHash"];
    const supported = raw["supported"];
    const inGraph = raw["inGraph"];
    if (path === undefined) return { ok: false, reason: "map file path is invalid" };
    if (!isNonEmptyString(language)) return { ok: false, reason: "map file language must be a non-empty string" };
    if (!isSha256Hex(contentHash)) return { ok: false, reason: "map file contentHash must be a SHA-256 hex digest" };
    if (typeof supported !== "boolean" || typeof inGraph !== "boolean") {
      return { ok: false, reason: "map file supported/inGraph must be booleans" };
    }
    files.push({ path, language, contentHash, supported, inGraph });
  }
  return { ok: true, value: files };
}

function validateMapEdges(rawInput: unknown): { ok: true; value: TestMapEdgeRecord[] } | { ok: false; reason: string } {
  if (!Array.isArray(rawInput)) return { ok: false, reason: "map edges must be an array" };
  const edges: TestMapEdgeRecord[] = [];
  for (const raw of rawInput) {
    if (!isRecord(raw)) return { ok: false, reason: "map edge must be an object" };
    const from = typeof raw["from"] === "string" ? normalizeSafeRelativePath(raw["from"]) : undefined;
    const to = typeof raw["to"] === "string" ? normalizeSafeRelativePath(raw["to"]) : undefined;
    if (from === undefined || to === undefined) return { ok: false, reason: "map edge path is invalid" };
    edges.push({ from, to });
  }
  return { ok: true, value: edges };
}

function validateMapGaps(rawInput: unknown, label = "map gaps"): { ok: true; value: TestMapGapRecord[] } | { ok: false; reason: string } {
  if (!Array.isArray(rawInput)) return { ok: false, reason: `${label} must be an array` };
  const gaps: TestMapGapRecord[] = [];
  for (const raw of rawInput) {
    if (!isRecord(raw)) return { ok: false, reason: "map gap must be an object" };
    const file = typeof raw["file"] === "string" ? normalizeSafeRelativePath(raw["file"]) : undefined;
    const code = raw["code"];
    const detail = raw["detail"];
    if (file === undefined || !isNonEmptyString(code) || typeof detail !== "string") {
      return { ok: false, reason: "map gap fields are invalid" };
    }
    gaps.push({ file, code, detail });
  }
  return { ok: true, value: gaps };
}

interface PreparedMapTest {
  readonly ref: TestMapTestRef;
  readonly dependencyDigest: string;
  readonly dependencies: readonly FileDigestEntry[];
  readonly uncertain: boolean;
  readonly uncertainty: readonly TestMapGapRecord[];
}

function validateMapTests(rawInput: unknown): { ok: true; value: PreparedMapTest[] } | { ok: false; reason: string } {
  if (!Array.isArray(rawInput)) return { ok: false, reason: "map tests must be an array" };
  const tests: PreparedMapTest[] = [];
  for (const raw of rawInput) {
    if (!isRecord(raw)) return { ok: false, reason: "map test must be an object" };
    const testId = raw["testId"];
    const adapterId = raw["adapterId"];
    const file = typeof raw["file"] === "string" ? normalizeSafeRelativePath(raw["file"]) : undefined;
    const name = raw["name"];
    const symbol = raw["symbol"];
    const kind = raw["kind"];
    const granularity = raw["granularity"];
    const dependencyDigest = raw["dependencyDigest"];
    if (!isNonEmptyString(testId) || !isNonEmptyString(adapterId) || file === undefined || !isNonEmptyString(name)) {
      return { ok: false, reason: "map test identity is invalid" };
    }
    if (symbol !== undefined && symbol !== null && (typeof symbol !== "string" || symbol.includes("\u0000"))) {
      return { ok: false, reason: "map test symbol must be a string or null" };
    }
    if (!isTestKind(kind)) return { ok: false, reason: "map test kind is invalid" };
    if (!isTestGranularity(granularity)) return { ok: false, reason: "map test granularity is invalid" };
    if (!isSha256Hex(dependencyDigest)) {
      return { ok: false, reason: "map test dependencyDigest must be a SHA-256 hex digest" };
    }
    if (!Array.isArray(raw["dependencies"])) {
      return { ok: false, reason: "map test dependencies must be an array" };
    }
    const dependencies: FileDigestEntry[] = [];
    for (const dependency of raw["dependencies"]) {
      if (!isRecord(dependency)) return { ok: false, reason: "map dependency must be an object" };
      const depPath = typeof dependency["path"] === "string" ? normalizeSafeRelativePath(dependency["path"]) : undefined;
      const depHash = dependency["contentHash"];
      if (depPath === undefined) return { ok: false, reason: "map dependency path is invalid" };
      if (!isSha256Hex(depHash)) return { ok: false, reason: "map dependency contentHash must be a SHA-256 hex digest" };
      dependencies.push({ path: depPath, contentHash: depHash });
    }
    try {
      if (digestFileSet(dependencies) !== dependencyDigest) {
        return { ok: false, reason: "map test dependencyDigest does not match dependencies" };
      }
    } catch (error) {
      return { ok: false, reason: messageOf(error) };
    }
    let uncertainty: TestMapGapRecord[] = [];
    if (raw["uncertainty"] !== undefined) {
      const parsed = validateMapGaps(raw["uncertainty"], "map test uncertainty");
      if (!parsed.ok) return parsed;
      uncertainty = parsed.value;
    }
    const uncertain = raw["uncertain"] === undefined ? uncertainty.length > 0 : raw["uncertain"] === true;
    if (raw["uncertain"] !== undefined && typeof raw["uncertain"] !== "boolean") {
      return { ok: false, reason: "map test uncertain must be a boolean" };
    }
    tests.push({
      ref: {
        testId,
        adapterId,
        file,
        name,
        ...(typeof symbol === "string" ? { symbol } : {}),
        kind,
        granularity,
      },
      dependencyDigest,
      dependencies,
      uncertain: uncertain || uncertainty.length > 0,
      uncertainty,
    });
  }
  return { ok: true, value: tests };
}

function parseUncertaintyColumn(value: unknown): TestMapGapRecord[] {
  const parsed = parseGapArray(parseJsonText(value));
  if (parsed === undefined) return [];
  const result: TestMapGapRecord[] = [];
  for (const gap of parsed) {
    if (typeof gap.file !== "string" || gap.file.length === 0) continue;
    result.push({ file: gap.file, code: gap.code, detail: gap.detail });
  }
  return result;
}

function mapTestRecordFromRow(row: Row): TestMapTestRecord {
  const symbol = row["symbol"];
  const testId = asString(row["test_id"]);
  const uncertainty = parseUncertaintyColumn(row["uncertainty"]);
  const uncertain = asBoolean(row["uncertain"]) || uncertainty.length > 0;
  return {
    testId,
    adapterId: asString(row["adapter_id"]),
    file: asString(row["file_path"]),
    name: asString(row["name"]),
    ...(typeof symbol === "string" ? { symbol } : {}),
    kind: isTestKind(row["kind"]) ? (row["kind"] as TestKind) : "unknown",
    granularity: isTestGranularity(row["granularity"])
      ? (row["granularity"] as TestMapTestRecord["granularity"])
      : "file",
    dependencyDigest: asString(row["dependency_digest"]),
    dependencies: [],
    uncertain,
    uncertainty,
  };
}

function insertMapMetadata(
  db: DatabaseSync,
  workspaceId: string,
  md: Omit<TestMapMetadata, "workspaceId">,
): void {
  db.prepare(
    `INSERT INTO map_metadata (
       workspace_id, adapter_set, map_fingerprint, env_fingerprint, built_at, updated_at,
       complete, graph_version, build_gaps, fingerprint_inputs
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    workspaceId,
    md.adapterSet,
    md.mapFingerprint,
    md.envFingerprint ?? null,
    md.builtAt,
    md.updatedAt,
    md.complete ? 1 : 0,
    md.graphVersion,
    JSON.stringify(md.buildGaps),
    JSON.stringify(md.fingerprintInputs),
  );
}

function createStore(db: DatabaseSync, databasePath: string, now: () => number): AutotestStore {
  const findWorkspaceRoot = (workspaceId: string): string | undefined => {
    const row = db.prepare("SELECT root FROM workspaces WHERE workspace_id = ?").get(workspaceId) as Row | undefined;
    return row === undefined ? undefined : asString(row["root"]);
  };

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    db.close();
  };

  return {
    databasePath,
    schemaVersion: AUTOTEST_SCHEMA_VERSION,

    close,

    recordRun(input: RecordRunInput): StoreResult<{ readonly runId: number }> {
      const validated = validateRunInput(input);
      if (validated.status !== "ok") return { status: "invalid", reason: validated.reason };
      const value = validated.value;
      const existingByRoot = db
        .prepare("SELECT workspace_id FROM workspaces WHERE root = ?")
        .get(value.workspaceRoot) as Row | undefined;
      if (existingByRoot !== undefined && asString(existingByRoot["workspace_id"]) !== value.workspaceId) {
        return { status: "conflict", reason: "workspace root is owned by another workspace id" };
      }
      const existingById = db
        .prepare("SELECT root FROM workspaces WHERE workspace_id = ?")
        .get(value.workspaceId) as Row | undefined;
      if (existingById !== undefined && asString(existingById["root"]) !== value.workspaceRoot) {
        return { status: "conflict", reason: "workspace id is registered with a different root" };
      }

      const runnerFingerprint = computeRunnerFingerprint({
        runner: value.runner,
        adapterVersion: value.adapterVersion,
        command: value.runnerFingerprintCommand,
        filter: value.filter,
      });
      const timestamp = now();
      try {
        db.exec("BEGIN IMMEDIATE");
        db.prepare("INSERT INTO workspaces (workspace_id, root) VALUES (?, ?) ON CONFLICT(workspace_id) DO NOTHING").run(
          value.workspaceId,
          value.workspaceRoot,
        );
        db.prepare("INSERT OR IGNORE INTO env_fingerprints (fingerprint, created_at) VALUES (?, ?)").run(
          value.envFingerprint,
          timestamp,
        );
        db.prepare("INSERT OR IGNORE INTO config_fingerprints (fingerprint, created_at) VALUES (?, ?)").run(
          value.configFingerprint,
          timestamp,
        );
        const inserted = db
          .prepare(
            `INSERT INTO runs (
              workspace_id, complete, filtered, hermetic, command, runner, adapter_version, filter,
              runner_fingerprint, env_fingerprint, config_fingerprint, started_at, finished_at, exit_code
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            value.workspaceId,
            value.complete ? 1 : 0,
            value.filtered ? 1 : 0,
            value.hermetic ? 1 : 0,
            value.command,
            value.runner,
            value.adapterVersion,
            value.filter,
            runnerFingerprint,
            value.envFingerprint,
            value.configFingerprint,
            value.startedAt,
            value.finishedAt,
            value.exitCode,
          );
        db.exec("COMMIT");
        return { status: "found", value: { runId: Number(inserted.lastInsertRowid) } };
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Transaction already rolled back.
        }
        return { status: "invalid", reason: `recordRun failed: ${messageOf(error)}` };
      }
    },

    recordTestResults(runId: number, results: readonly TestResultInput[]): StoreResult<{ readonly recorded: number }> {
      if (!isInteger(runId) || runId < 1) return { status: "invalid", reason: "runId must be a positive integer" };
      if (!Array.isArray(results)) return { status: "invalid", reason: "results must be an array" };
      const runRow = db
        .prepare(
          `SELECT r.workspace_id AS workspace_id, w.root AS root
           FROM runs r JOIN workspaces w ON w.workspace_id = r.workspace_id
           WHERE r.run_id = ?`,
        )
        .get(runId) as Row | undefined;
      if (runRow === undefined) return { status: "invalid", reason: "run does not exist" };
      const workspaceId = asString(runRow["workspace_id"]);
      const workspaceRoot = asString(runRow["root"]);

      interface PreparedResult {
        testId: string;
        file: string;
        name: string;
        symbol: string | null;
        kind: TestKind;
        outcome: TestOutcome;
        durationMs: number;
        testFileDigest: string;
        dependencyDigest: string;
        dependencies: FileDigestEntry[] | undefined;
      }
      const prepared: PreparedResult[] = [];
      for (const result of results) {
        if (!isRecord(result)) return { status: "invalid", reason: "test result must be an object" };
        const testId = result["testId"];
        const file = result["file"];
        const name = result["name"];
        const rawSymbol = result["symbol"];
        const kind = result["kind"];
        const outcome = result["outcome"];
        const durationMs = result["durationMs"];
        const testFileDigest = result["testFileDigest"];
        const dependencyDigest = result["dependencyDigest"];
        if (!isNonEmptyString(testId)) return { status: "invalid", reason: "testId must be a non-empty string" };
        if (!isNonEmptyString(file)) return { status: "invalid", reason: "file must be a non-empty string" };
        const confined = confineWorkspacePath(workspaceRoot, file);
        if (confined.status !== "accepted") return { status: "invalid", reason: `invalid test path: ${confined.reason}` };
        if (!isNonEmptyString(name)) return { status: "invalid", reason: "name must be a non-empty string" };
        if (rawSymbol !== undefined && rawSymbol !== null && (typeof rawSymbol !== "string" || rawSymbol.includes("\u0000"))) {
          return { status: "invalid", reason: "symbol must be a string or null" };
        }
        if (!isTestKind(kind)) return { status: "invalid", reason: "unknown test kind" };
        if (!isTestOutcome(outcome)) return { status: "invalid", reason: "unknown test outcome" };
        if (!isInteger(durationMs) || durationMs < 0) {
          return { status: "invalid", reason: "durationMs must be a non-negative integer" };
        }
        if (!isSha256Hex(testFileDigest)) return { status: "invalid", reason: "testFileDigest must be a SHA-256 hex digest" };
        if (!isSha256Hex(dependencyDigest)) {
          return { status: "invalid", reason: "dependencyDigest must be a SHA-256 hex digest" };
        }
        let dependencies: FileDigestEntry[] | undefined;
        if (result["dependencies"] !== undefined) {
          if (!Array.isArray(result["dependencies"])) return { status: "invalid", reason: "dependencies must be an array" };
          dependencies = [];
          for (const dependency of result["dependencies"] as unknown[]) {
            if (!isRecord(dependency)) return { status: "invalid", reason: "dependency must be an object" };
            const depPath = dependency["path"];
            const depHash = dependency["contentHash"];
            if (!isNonEmptyString(depPath)) return { status: "invalid", reason: "dependency path must be a non-empty string" };
            const depConfined = confineWorkspacePath(workspaceRoot, depPath);
            if (depConfined.status !== "accepted") {
              return { status: "invalid", reason: `invalid dependency path: ${depConfined.reason}` };
            }
            if (!isSha256Hex(depHash)) return { status: "invalid", reason: "dependency contentHash must be a SHA-256 hex digest" };
            dependencies.push({ path: depConfined.relativePath, contentHash: depHash });
          }
          try {
            if (digestFileSet(dependencies) !== dependencyDigest) {
              return { status: "invalid", reason: "dependencyDigest does not match dependencies" };
            }
          } catch (error) {
            return { status: "invalid", reason: messageOf(error) };
          }
        }
        prepared.push({
          testId,
          file: confined.relativePath,
          name,
          symbol: typeof rawSymbol === "string" ? rawSymbol : null,
          kind,
          outcome,
          durationMs,
          testFileDigest,
          dependencyDigest,
          dependencies,
        });
      }

      const timestamp = now();
      try {
        db.exec("BEGIN IMMEDIATE");
        const upsertTest = db.prepare(
          `INSERT INTO tests (workspace_id, test_id, file_path, name, symbol, kind, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(workspace_id, test_id) DO UPDATE SET
             file_path = excluded.file_path,
             name = excluded.name,
             symbol = excluded.symbol,
             kind = excluded.kind,
             updated_at = excluded.updated_at`,
        );
        const insertResult = db.prepare(
          `INSERT INTO test_results (
             run_id, workspace_id, test_id, file_path, name, symbol, kind, outcome, duration_ms,
             test_file_digest, dependency_digest, recorded_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const upsertInput = db.prepare(
          `INSERT INTO input_fingerprints (workspace_id, path, content_hash, recorded_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(workspace_id, path) DO UPDATE SET
             content_hash = excluded.content_hash,
             recorded_at = excluded.recorded_at`,
        );
        const insertDeps = db.prepare(
          `INSERT OR IGNORE INTO depset_fingerprints (workspace_id, digest, deps, created_at)
           VALUES (?, ?, ?, ?)`,
        );

        for (const result of prepared) {
          upsertTest.run(
            workspaceId,
            result.testId,
            result.file,
            result.name,
            result.symbol,
            result.kind,
            timestamp,
          );
          insertResult.run(
            runId,
            workspaceId,
            result.testId,
            result.file,
            result.name,
            result.symbol,
            result.kind,
            result.outcome,
            result.durationMs,
            result.testFileDigest,
            result.dependencyDigest,
            timestamp,
          );
          upsertInput.run(workspaceId, result.file, result.testFileDigest, timestamp);
          const dependencies = [...(result.dependencies ?? [])].sort((left, right) => left.path.localeCompare(right.path));
          for (const dependency of dependencies) {
            upsertInput.run(workspaceId, dependency.path, dependency.contentHash, timestamp);
          }
          insertDeps.run(workspaceId, result.dependencyDigest, JSON.stringify(dependencies), timestamp);
        }
        db.exec("COMMIT");
        return { status: "found", value: { recorded: prepared.length } };
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Transaction already rolled back.
        }
        return { status: "invalid", reason: `recordTestResults failed: ${messageOf(error)}` };
      }
    },

    queryRecyclablePlan(query: RecyclablePlanQuery): StoreResult<RecyclablePlan> {
      if (!isRecord(query)) return { status: "invalid", reason: "query must be an object" };
      if (!isNonEmptyString(query.workspaceId)) return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      if (!isSha256Hex(query.envFingerprint)) return { status: "invalid", reason: "envFingerprint must be a SHA-256 hex digest" };
      if (!isSha256Hex(query.configFingerprint)) {
        return { status: "invalid", reason: "configFingerprint must be a SHA-256 hex digest" };
      }
      if (!isRecord(query.runner) || !isNonEmptyString(query.runner.runner) || !isNonEmptyString(query.runner.adapterVersion) || !isNonEmptyString(query.runner.command)) {
        return { status: "invalid", reason: "runner requires runner, adapterVersion and command strings" };
      }
      if (!Array.isArray(query.tests)) return { status: "invalid", reason: "tests must be an array" };
      const runnerFingerprint = computeRunnerFingerprint(query.runner);
      const workspaceRoot = findWorkspaceRoot(query.workspaceId);

      const preparedTests: Array<{ testId: string; file: string; name: string; testFileDigest: string; dependencyDigest: string; uncertain: boolean }> = [];
      for (const test of query.tests) {
        if (!isRecord(test)) return { status: "invalid", reason: "selected test must be an object" };
        const testId = test["testId"];
        const file = test["file"];
        const name = test["name"];
        const kind = test["kind"];
        const testFileDigest = test["testFileDigest"];
        const dependencyDigest = test["dependencyDigest"];
        const rawUncertain = test["uncertain"];
        if (rawUncertain !== undefined && typeof rawUncertain !== "boolean") {
          return { status: "invalid", reason: "selected test uncertain must be a boolean" };
        }
        if (!isNonEmptyString(testId)) return { status: "invalid", reason: "testId must be a non-empty string" };
        if (!isNonEmptyString(file) || !isNonEmptyString(name)) {
          return { status: "invalid", reason: "selected test requires file and name" };
        }
        if (!isTestKind(kind)) return { status: "invalid", reason: "unknown test kind" };
        if (!isSha256Hex(testFileDigest)) return { status: "invalid", reason: "testFileDigest must be a SHA-256 hex digest" };
        if (!isSha256Hex(dependencyDigest)) {
          return { status: "invalid", reason: "dependencyDigest must be a SHA-256 hex digest" };
        }
        let relativePath: string;
        if (workspaceRoot !== undefined) {
          const confined = confineWorkspacePath(workspaceRoot, file);
          if (confined.status !== "accepted") {
            return { status: "invalid", reason: `invalid test path: ${confined.reason}` };
          }
          relativePath = confined.relativePath;
        } else {
          const safe = normalizeSafeRelativePath(file);
          if (safe === undefined) return { status: "invalid", reason: "invalid test path" };
          relativePath = safe;
        }
        preparedTests.push({
          testId,
          file: relativePath,
          name,
          testFileDigest,
          dependencyDigest,
          uncertain: rawUncertain === true,
        });
      }

      const mapUncertainStatement = db.prepare(
        "SELECT uncertain, uncertainty FROM map_tests WHERE workspace_id = ? AND test_id = ?",
      );
      const latestStatement = db.prepare(
        `SELECT
           tr.file_path AS file_path,
           tr.name AS name,
           tr.outcome AS outcome,
           tr.test_file_digest AS test_file_digest,
           tr.dependency_digest AS dependency_digest,
           r.complete AS complete,
           r.filtered AS filtered,
           r.hermetic AS hermetic,
           r.runner_fingerprint AS runner_fingerprint,
           r.env_fingerprint AS env_fingerprint,
           r.config_fingerprint AS config_fingerprint
         FROM test_results tr
         JOIN runs r ON r.run_id = tr.run_id
         WHERE tr.workspace_id = ? AND tr.test_id = ?
         ORDER BY r.run_id DESC, tr.result_id DESC
         LIMIT 1`,
      );

      const entries: RecyclablePlanEntry[] = [];
      const recyclableTestIds: string[] = [];
      const mustRunTestIds: string[] = [];
      const mustRunEntries: RecyclablePlanEntry[] = [];

      for (const test of preparedTests) {
        const row = latestStatement.get(query.workspaceId, test.testId) as Row | undefined;
        const mapRow = mapUncertainStatement.get(query.workspaceId, test.testId) as Row | undefined;
        const mapUncertain =
          mapRow !== undefined &&
          (asBoolean(mapRow["uncertain"]) || parseUncertaintyColumn(mapRow["uncertainty"]).length > 0);
        const current = {
          testFileDigest: test.testFileDigest,
          dependencyDigest: test.dependencyDigest,
          envFingerprint: query.envFingerprint,
          runnerFingerprint,
          configFingerprint: query.configFingerprint,
        };
        let decision: RecycleDecision;
        if (test.uncertain || mapUncertain) {
          decision = { recyclable: false, reason: "uncertain-closure" };
        } else if (row === undefined) {
          decision = decideRecyclable(undefined, current);
        } else if (asString(row["file_path"]) !== test.file || asString(row["name"]) !== test.name) {
          decision = { recyclable: false, reason: "changed-test-file" };
        } else {
          const outcome = asString(row["outcome"]);
          decision = decideRecyclable(
            {
              outcome: isTestOutcome(outcome) ? outcome : "fail",
              complete: asBoolean(row["complete"]),
              filtered: asBoolean(row["filtered"]),
              hermetic: asBoolean(row["hermetic"]),
              testFileDigest: asString(row["test_file_digest"]),
              dependencyDigest: asString(row["dependency_digest"]),
              envFingerprint: asString(row["env_fingerprint"]),
              runnerFingerprint: asString(row["runner_fingerprint"]),
              configFingerprint: asString(row["config_fingerprint"]),
            },
            current,
          );
        }
        const entry: RecyclablePlanEntry = {
          testId: test.testId,
          file: test.file,
          name: test.name,
          recyclable: decision.recyclable,
          reason: decision.reason,
        };
        entries.push(entry);
        if (decision.recyclable) {
          recyclableTestIds.push(test.testId);
        } else {
          mustRunTestIds.push(test.testId);
          mustRunEntries.push(entry);
        }
      }

      return { status: "found", value: { entries, recyclableTestIds, mustRunTestIds, mustRunEntries } };
    },

    listRecentResults(query: RecentResultsQuery): StoreResult<readonly RecentTestResult[]> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      const limit = query.limit ?? 50;
      if (!isInteger(limit) || limit < 1 || limit > 1000) {
        return { status: "invalid", reason: "limit must be an integer between 1 and 1000" };
      }
      const rows = db
        .prepare(
          `SELECT
             tr.run_id AS run_id,
             tr.test_id AS test_id,
             tr.file_path AS file_path,
             tr.name AS name,
             tr.symbol AS symbol,
             tr.kind AS kind,
             tr.outcome AS outcome,
             tr.duration_ms AS duration_ms,
             tr.test_file_digest AS test_file_digest,
             tr.dependency_digest AS dependency_digest,
             tr.recorded_at AS recorded_at,
             r.env_fingerprint AS env_fingerprint,
             r.runner_fingerprint AS runner_fingerprint,
             r.config_fingerprint AS config_fingerprint,
             r.complete AS complete,
             r.filtered AS filtered,
             r.hermetic AS hermetic,
             r.command AS command,
             r.runner AS runner
           FROM test_results tr
           JOIN runs r ON r.run_id = tr.run_id
           WHERE tr.workspace_id = ?
           ORDER BY tr.result_id DESC
           LIMIT ?`,
        )
        .all(query.workspaceId, limit) as Row[];
      const results = rows.map((row): RecentTestResult => {
        const kind = asString(row["kind"]);
        const outcome = asString(row["outcome"]);
        const symbol = row["symbol"];
        return {
          runId: asNumber(row["run_id"]),
          testId: asString(row["test_id"]),
          file: asString(row["file_path"]),
          name: asString(row["name"]),
          ...(typeof symbol === "string" ? { symbol } : {}),
          kind: isTestKind(kind) ? kind : "unknown",
          outcome: isTestOutcome(outcome) ? outcome : "error",
          durationMs: asNumber(row["duration_ms"]),
          testFileDigest: asString(row["test_file_digest"]),
          dependencyDigest: asString(row["dependency_digest"]),
          envFingerprint: asString(row["env_fingerprint"]),
          runnerFingerprint: asString(row["runner_fingerprint"]),
          configFingerprint: asString(row["config_fingerprint"]),
          complete: asBoolean(row["complete"]),
          filtered: asBoolean(row["filtered"]),
          hermetic: asBoolean(row["hermetic"]),
          command: asString(row["command"]),
          runner: asString(row["runner"]),
          recordedAt: asNumber(row["recorded_at"]),
        };
      });
      return { status: "found", value: results };
    },

    recordRunDetail(input: RecordRunDetailInput): StoreResult<{ readonly runId: number; readonly recorded: boolean }> {
      if (!isRecord(input)) return { status: "invalid", reason: "run detail input must be an object" };
      if (!isInteger(input.runId) || input.runId < 1) {
        return { status: "invalid", reason: "runId must be a positive integer" };
      }
      if (!isNonEmptyString(input.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      if (typeof input.output !== "string") {
        return { status: "invalid", reason: "output must be a string" };
      }
      if (input.truncated !== undefined && typeof input.truncated !== "boolean") {
        return { status: "invalid", reason: "truncated must be a boolean" };
      }
      const reason = input.reason;
      if (reason !== undefined && (typeof reason !== "string" || reason.trim().length === 0)) {
        return { status: "invalid", reason: "reason must be a non-empty string" };
      }
      const runRow = db
        .prepare("SELECT workspace_id FROM runs WHERE run_id = ?")
        .get(input.runId) as Row | undefined;
      if (runRow === undefined) return { status: "invalid", reason: "run does not exist" };
      if (asString(runRow["workspace_id"]) !== input.workspaceId) {
        return { status: "invalid", reason: "run does not belong to this workspace" };
      }
      const timestamp = now();
      try {
        db.exec("BEGIN IMMEDIATE");
        db.prepare(
          `INSERT INTO run_details (run_id, workspace_id, output, truncated, reason, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(run_id) DO UPDATE SET
             output = excluded.output,
             truncated = excluded.truncated,
             reason = excluded.reason,
             recorded_at = excluded.recorded_at`,
        ).run(
          input.runId,
          input.workspaceId,
          input.output,
          input.truncated === true ? 1 : 0,
          reason === undefined ? null : reason,
          timestamp,
        );
        db.exec("COMMIT");
        return { status: "found", value: { runId: input.runId, recorded: true } };
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Transaction already rolled back.
        }
        return { status: "invalid", reason: `recordRunDetail failed: ${messageOf(error)}` };
      }
    },

    readRunDetail(query: {
      readonly workspaceId: string;
      readonly runId: number;
    }): StoreResult<RunDetailRecord> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      if (!isInteger(query.runId) || query.runId < 1) {
        return { status: "invalid", reason: "runId must be a positive integer" };
      }
      const row = db
        .prepare(
          `SELECT
             d.run_id AS run_id,
             d.workspace_id AS workspace_id,
             d.output AS output,
             d.truncated AS truncated,
             d.reason AS reason,
             d.recorded_at AS recorded_at,
             r.command AS command,
             r.runner AS runner,
             r.adapter_version AS adapter_version,
             r.complete AS complete,
             r.filtered AS filtered,
             r.exit_code AS exit_code
           FROM run_details d
           JOIN runs r ON r.run_id = d.run_id
           WHERE d.run_id = ? AND d.workspace_id = ? AND r.workspace_id = ?`,
        )
        .get(query.runId, query.workspaceId, query.workspaceId) as Row | undefined;
      if (row === undefined) return { status: "invalid", reason: "run-detail-not-found" };
      const rawExit = row["exit_code"];
      const rawReason = row["reason"];
      return {
        status: "found",
        value: {
          runId: asNumber(row["run_id"]),
          workspaceId: asString(row["workspace_id"]),
          command: asString(row["command"]),
          runner: asString(row["runner"]),
          adapterVersion: asString(row["adapter_version"]),
          complete: asBoolean(row["complete"]),
          filtered: asBoolean(row["filtered"]),
          exitCode: rawExit === null || rawExit === undefined ? null : asNumber(rawExit),
          output: asString(row["output"]),
          truncated: asBoolean(row["truncated"]),
          ...(typeof rawReason === "string" ? { reason: rawReason } : {}),
          recordedAt: asNumber(row["recorded_at"]),
        },
      };
    },

    readTestMapMetadata(query: { readonly workspaceId: string }): StoreResult<TestMapMetadata | undefined> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      const row = db
        .prepare("SELECT * FROM map_metadata WHERE workspace_id = ?")
        .get(query.workspaceId) as Row | undefined;
      if (row === undefined) return { status: "found", value: undefined };
      const metadata = mapMetadataFromRow(row);
      if (metadata === undefined) return { status: "invalid", reason: "stored map metadata is malformed" };
      return { status: "found", value: metadata };
    },

    writeTestMap(input: WriteTestMapInput): StoreResult<WriteTestMapResult> {
      if (!isRecord(input)) return { status: "invalid", reason: "map input must be an object" };
      const workspace = validateWorkspace(input.workspace);
      if (workspace.status !== "ok") return { status: "invalid", reason: workspace.reason };
      const existingByRoot = db
        .prepare("SELECT workspace_id FROM workspaces WHERE root = ?")
        .get(workspace.root) as Row | undefined;
      if (existingByRoot !== undefined && asString(existingByRoot["workspace_id"]) !== workspace.id) {
        return { status: "conflict", reason: "workspace root is owned by another workspace id" };
      }
      const existingById = db
        .prepare("SELECT root FROM workspaces WHERE workspace_id = ?")
        .get(workspace.id) as Row | undefined;
      if (existingById !== undefined && asString(existingById["root"]) !== workspace.root) {
        return { status: "conflict", reason: "workspace id is registered with a different root" };
      }
      const metadata = validateMapMetadataInput(input.metadata);
      if (metadata.status !== "ok") return { status: "invalid", reason: metadata.reason };
      if (!Array.isArray(input.gaps)) return { status: "invalid", reason: "map files, edges, gaps and tests must be arrays" };
      const files = validateMapFiles(input.files);
      if (!files.ok) return { status: "invalid", reason: files.reason };
      const edges = validateMapEdges(input.edges);
      if (!edges.ok) return { status: "invalid", reason: edges.reason };
      const gaps = validateMapGaps(input.gaps);
      if (!gaps.ok) return { status: "invalid", reason: gaps.reason };
      const tests = validateMapTests(input.tests);
      if (!tests.ok) return { status: "invalid", reason: tests.reason };
      const md = metadata.value;
      try {
        db.exec("BEGIN IMMEDIATE");
        db.prepare("INSERT INTO workspaces (workspace_id, root) VALUES (?, ?) ON CONFLICT(workspace_id) DO NOTHING").run(
          workspace.id,
          workspace.root,
        );
        db.prepare("DELETE FROM map_test_dependencies WHERE workspace_id = ?").run(workspace.id);
        db.prepare("DELETE FROM map_tests WHERE workspace_id = ?").run(workspace.id);
        db.prepare("DELETE FROM map_file_edges WHERE workspace_id = ?").run(workspace.id);
        db.prepare("DELETE FROM map_file_gaps WHERE workspace_id = ?").run(workspace.id);
        db.prepare("DELETE FROM map_files WHERE workspace_id = ?").run(workspace.id);
        db.prepare("DELETE FROM map_metadata WHERE workspace_id = ?").run(workspace.id);
        insertMapMetadata(db, workspace.id, md);
        const insertFile = db.prepare(
          `INSERT INTO map_files (workspace_id, path, language, content_hash, supported, in_graph)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const file of files.value) {
          insertFile.run(
            workspace.id,
            file.path,
            file.language,
            file.contentHash,
            file.supported ? 1 : 0,
            file.inGraph ? 1 : 0,
          );
        }
        const insertEdge = db.prepare(
          `INSERT OR IGNORE INTO map_file_edges (workspace_id, from_path, to_path) VALUES (?, ?, ?)`,
        );
        for (const edge of edges.value) insertEdge.run(workspace.id, edge.from, edge.to);
        const insertGap = db.prepare(
          `INSERT OR IGNORE INTO map_file_gaps (workspace_id, file_path, code, detail) VALUES (?, ?, ?, ?)`,
        );
        for (const gap of gaps.value) insertGap.run(workspace.id, gap.file, gap.code, gap.detail);
        const insertTest = db.prepare(
          `INSERT INTO map_tests (
             workspace_id, test_id, adapter_id, file_path, name, symbol, kind, granularity,
             dependency_digest, uncertain, uncertainty, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const insertDependency = db.prepare(
          `INSERT INTO map_test_dependencies (workspace_id, test_id, file_path, content_hash)
           VALUES (?, ?, ?, ?)`,
        );
        for (const test of tests.value) {
          insertTest.run(
            workspace.id,
            test.ref.testId,
            test.ref.adapterId,
            test.ref.file,
            test.ref.name,
            test.ref.symbol ?? null,
            test.ref.kind,
            test.ref.granularity,
            test.dependencyDigest,
            test.uncertain ? 1 : 0,
            JSON.stringify(test.uncertainty),
            md.updatedAt,
          );
          for (const dependency of test.dependencies) {
            insertDependency.run(workspace.id, test.ref.testId, dependency.path, dependency.contentHash);
          }
        }
        db.exec("COMMIT");
        return {
          status: "found",
          value: {
            files: files.value.length,
            edges: edges.value.length,
            gaps: gaps.value.length,
            tests: tests.value.length,
          },
        };
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Transaction already rolled back.
        }
        return { status: "invalid", reason: `writeTestMap failed: ${messageOf(error)}` };
      }
    },

    applyTestMapChanges(input: TestMapIncrementalInput): StoreResult<TestMapIncrementalResult> {
      if (!isRecord(input)) return { status: "invalid", reason: "map incremental input must be an object" };
      const workspace = validateWorkspace(input.workspace);
      if (workspace.status !== "ok") return { status: "invalid", reason: workspace.reason };
      const existingByRoot = db
        .prepare("SELECT workspace_id FROM workspaces WHERE root = ?")
        .get(workspace.root) as Row | undefined;
      if (existingByRoot !== undefined && asString(existingByRoot["workspace_id"]) !== workspace.id) {
        return { status: "conflict", reason: "workspace root is owned by another workspace id" };
      }
      const existingById = db
        .prepare("SELECT root FROM workspaces WHERE workspace_id = ?")
        .get(workspace.id) as Row | undefined;
      if (existingById !== undefined && asString(existingById["root"]) !== workspace.root) {
        return { status: "conflict", reason: "workspace id is registered with a different root" };
      }
      const metadata = validateMapMetadataInput(input.metadata);
      if (metadata.status !== "ok") return { status: "invalid", reason: metadata.reason };
      const files = validateMapFiles(input.upsertFiles);
      if (!files.ok) return { status: "invalid", reason: files.reason };
      const edges = validateMapEdges(input.upsertEdges);
      if (!edges.ok) return { status: "invalid", reason: edges.reason };
      const gaps = validateMapGaps(input.upsertGaps);
      if (!gaps.ok) return { status: "invalid", reason: gaps.reason };
      const tests = validateMapTests(input.upsertTests);
      if (!tests.ok) return { status: "invalid", reason: tests.reason };
      const deleteList = (value: unknown, label: string): { ok: true; value: string[] } | { ok: false; reason: string } => {
        if (!Array.isArray(value)) return { ok: false, reason: `${label} must be an array` };
        const result: string[] = [];
        for (const entry of value) {
          if (typeof entry !== "string") return { ok: false, reason: `${label} paths must be strings` };
          const normalized = normalizeSafeRelativePath(entry);
          if (normalized === undefined) return { ok: false, reason: `${label} path is invalid` };
          result.push(normalized);
        }
        return { ok: true, value: [...new Set(result)] };
      };
      const deleteFiles = deleteList(input.deleteFiles, "deleteFiles");
      if (!deleteFiles.ok) return { status: "invalid", reason: deleteFiles.reason };
      const deleteEdgesFrom = deleteList(input.deleteEdgesFrom, "deleteEdgesFrom");
      if (!deleteEdgesFrom.ok) return { status: "invalid", reason: deleteEdgesFrom.reason };
      const deleteEdgesTo = deleteList(input.deleteEdgesTo, "deleteEdgesTo");
      if (!deleteEdgesTo.ok) return { status: "invalid", reason: deleteEdgesTo.reason };
      const deleteGapsFiles = deleteList(input.deleteGapsFiles, "deleteGapsFiles");
      if (!deleteGapsFiles.ok) return { status: "invalid", reason: deleteGapsFiles.reason };
      if (!Array.isArray(input.deleteTests) || !input.deleteTests.every((entry) => typeof entry === "string" && entry.length > 0)) {
        return { status: "invalid", reason: "deleteTests must be a non-empty string array" };
      }
      const deleteTests = [...new Set(input.deleteTests)];
      const md = metadata.value;
      try {
        db.exec("BEGIN IMMEDIATE");
        db.prepare("INSERT INTO workspaces (workspace_id, root) VALUES (?, ?) ON CONFLICT(workspace_id) DO NOTHING").run(
          workspace.id,
          workspace.root,
        );
        db.prepare("DELETE FROM map_metadata WHERE workspace_id = ?").run(workspace.id);
        insertMapMetadata(db, workspace.id, md);

        const deleteFileStatement = db.prepare("DELETE FROM map_files WHERE workspace_id = ? AND path = ?");
        let filesDeleted = 0;
        for (const path of deleteFiles.value) {
          filesDeleted += Number(deleteFileStatement.run(workspace.id, path).changes);
        }
        const upsertFile = db.prepare(
          `INSERT INTO map_files (workspace_id, path, language, content_hash, supported, in_graph)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(workspace_id, path) DO UPDATE SET
             language = excluded.language,
             content_hash = excluded.content_hash,
             supported = excluded.supported,
             in_graph = excluded.in_graph`,
        );
        for (const file of files.value) {
          upsertFile.run(
            workspace.id,
            file.path,
            file.language,
            file.contentHash,
            file.supported ? 1 : 0,
            file.inGraph ? 1 : 0,
          );
        }

        let edgesDeleted = 0;
        const deleteEdgeFrom = db.prepare("DELETE FROM map_file_edges WHERE workspace_id = ? AND from_path = ?");
        for (const path of [...new Set([...deleteEdgesFrom.value, ...deleteFiles.value])]) {
          edgesDeleted += Number(deleteEdgeFrom.run(workspace.id, path).changes);
        }
        const deleteEdgeTo = db.prepare("DELETE FROM map_file_edges WHERE workspace_id = ? AND to_path = ?");
        for (const path of [...new Set([...deleteEdgesTo.value, ...deleteFiles.value])]) {
          edgesDeleted += Number(deleteEdgeTo.run(workspace.id, path).changes);
        }
        const insertEdge = db.prepare(
          `INSERT OR IGNORE INTO map_file_edges (workspace_id, from_path, to_path) VALUES (?, ?, ?)`,
        );
        let edgesUpserted = 0;
        for (const edge of edges.value) {
          edgesUpserted += Number(insertEdge.run(workspace.id, edge.from, edge.to).changes);
        }

        let gapsDeleted = 0;
        const deleteGap = db.prepare("DELETE FROM map_file_gaps WHERE workspace_id = ? AND file_path = ?");
        for (const path of [...new Set([...deleteGapsFiles.value, ...deleteFiles.value])]) {
          gapsDeleted += Number(deleteGap.run(workspace.id, path).changes);
        }
        const insertGap = db.prepare(
          `INSERT OR IGNORE INTO map_file_gaps (workspace_id, file_path, code, detail) VALUES (?, ?, ?, ?)`,
        );
        let gapsUpserted = 0;
        for (const gap of gaps.value) {
          gapsUpserted += Number(insertGap.run(workspace.id, gap.file, gap.code, gap.detail).changes);
        }

        let testsDeleted = 0;
        const deleteDepsForTest = db.prepare(
          "DELETE FROM map_test_dependencies WHERE workspace_id = ? AND test_id = ?",
        );
        const deleteTest = db.prepare("DELETE FROM map_tests WHERE workspace_id = ? AND test_id = ?");
        for (const testId of [...new Set([...deleteTests, ...tests.value.map((test) => test.ref.testId)])]) {
          deleteDepsForTest.run(workspace.id, testId);
        }
        for (const testId of deleteTests) {
          testsDeleted += Number(deleteTest.run(workspace.id, testId).changes);
        }

        const upsertTest = db.prepare(
          `INSERT INTO map_tests (
             workspace_id, test_id, adapter_id, file_path, name, symbol, kind, granularity,
             dependency_digest, uncertain, uncertainty, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(workspace_id, test_id) DO UPDATE SET
             adapter_id = excluded.adapter_id,
             file_path = excluded.file_path,
             name = excluded.name,
             symbol = excluded.symbol,
             kind = excluded.kind,
             granularity = excluded.granularity,
             dependency_digest = excluded.dependency_digest,
             uncertain = excluded.uncertain,
             uncertainty = excluded.uncertainty,
             updated_at = excluded.updated_at`,
        );
        const insertDependency = db.prepare(
          `INSERT INTO map_test_dependencies (workspace_id, test_id, file_path, content_hash)
           VALUES (?, ?, ?, ?)`,
        );
        let dependenciesUpserted = 0;
        for (const test of tests.value) {
          upsertTest.run(
            workspace.id,
            test.ref.testId,
            test.ref.adapterId,
            test.ref.file,
            test.ref.name,
            test.ref.symbol ?? null,
            test.ref.kind,
            test.ref.granularity,
            test.dependencyDigest,
            test.uncertain ? 1 : 0,
            JSON.stringify(test.uncertainty),
            md.updatedAt,
          );
          for (const dependency of test.dependencies) {
            dependenciesUpserted += Number(
              insertDependency.run(workspace.id, test.ref.testId, dependency.path, dependency.contentHash).changes,
            );
          }
        }
        db.exec("COMMIT");
        return {
          status: "found",
          value: {
            filesUpserted: files.value.length,
            filesDeleted,
            edgesUpserted,
            edgesDeleted,
            gapsUpserted,
            gapsDeleted,
            testsUpserted: tests.value.length,
            testsDeleted,
            dependenciesUpserted,
          },
        };
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Transaction already rolled back.
        }
        return { status: "invalid", reason: `applyTestMapChanges failed: ${messageOf(error)}` };
      }
    },

    readTestMapFiles(query: {
      readonly workspaceId: string;
      readonly paths?: readonly string[];
    }): StoreResult<readonly TestMapFileRecord[]> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      if (query.paths !== undefined && (!Array.isArray(query.paths) || !query.paths.every((entry) => typeof entry === "string"))) {
        return { status: "invalid", reason: "paths must be a string array" };
      }
      const select = `SELECT path, language, content_hash, supported, in_graph FROM map_files WHERE workspace_id = ?`;
      const mapFile = (row: Row): TestMapFileRecord => ({
        path: asString(row["path"]),
        language: asString(row["language"]),
        contentHash: asString(row["content_hash"]),
        supported: asBoolean(row["supported"]),
        inGraph: asBoolean(row["in_graph"]),
      });
      if (query.paths === undefined) {
        const rows = db.prepare(`${select} ORDER BY path`).all(query.workspaceId) as Row[];
        return { status: "found", value: rows.map(mapFile) };
      }
      const paths = [...new Set(query.paths)];
      if (paths.length === 0) return { status: "found", value: [] };
      const statement = db.prepare(`${select} AND path = ?`);
      const files: TestMapFileRecord[] = [];
      for (const path of paths) {
        const row = statement.get(query.workspaceId, path) as Row | undefined;
        if (row !== undefined) files.push(mapFile(row));
      }
      files.sort((left, right) => left.path.localeCompare(right.path));
      return { status: "found", value: files };
    },

    readTestMapEdges(query: {
      readonly workspaceId: string;
      readonly from?: readonly string[];
      readonly to?: readonly string[];
    }): StoreResult<readonly TestMapEdgeRecord[]> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      for (const key of ["from", "to"] as const) {
        const value = query[key];
        if (value !== undefined && (!Array.isArray(value) || !value.every((entry) => typeof entry === "string"))) {
          return { status: "invalid", reason: `${key} must be a string array` };
        }
      }
      const clauses = ["workspace_id = ?"];
      const params: Array<string> = [query.workspaceId];
      const addList = (column: string, values: readonly string[]): void => {
        const unique = [...new Set(values)];
        if (unique.length === 0) {
          clauses.push("1 = 0");
          return;
        }
        clauses.push(`${column} IN (${unique.map(() => "?").join(", ")})`);
        params.push(...unique);
      };
      if (query.from !== undefined) addList("from_path", query.from);
      if (query.to !== undefined) addList("to_path", query.to);
      const rows = db
        .prepare(`SELECT from_path, to_path FROM map_file_edges WHERE ${clauses.join(" AND ")} ORDER BY from_path, to_path`)
        .all(...params) as Row[];
      return {
        status: "found",
        value: rows.map((row) => ({ from: asString(row["from_path"]), to: asString(row["to_path"]) })),
      };
    },

    readTestMapGaps(query: {
      readonly workspaceId: string;
      readonly files?: readonly string[];
      readonly codes?: readonly string[];
    }): StoreResult<readonly TestMapGapRecord[]> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      for (const key of ["files", "codes"] as const) {
        const value = query[key];
        if (value !== undefined && (!Array.isArray(value) || !value.every((entry) => typeof entry === "string"))) {
          return { status: "invalid", reason: `${key} must be a string array` };
        }
      }
      const clauses = ["workspace_id = ?"];
      const params: Array<string> = [query.workspaceId];
      if (query.files !== undefined) {
        const unique = [...new Set(query.files)];
        if (unique.length === 0) clauses.push("1 = 0");
        else {
          clauses.push(`file_path IN (${unique.map(() => "?").join(", ")})`);
          params.push(...unique);
        }
      }
      if (query.codes !== undefined) {
        const unique = [...new Set(query.codes)];
        if (unique.length === 0) clauses.push("1 = 0");
        else {
          clauses.push(`code IN (${unique.map(() => "?").join(", ")})`);
          params.push(...unique);
        }
      }
      const rows = db
        .prepare(`SELECT file_path, code, detail FROM map_file_gaps WHERE ${clauses.join(" AND ")} ORDER BY file_path, code, detail`)
        .all(...params) as Row[];
      return {
        status: "found",
        value: rows.map((row) => ({
          file: asString(row["file_path"]),
          code: asString(row["code"]),
          detail: asString(row["detail"]),
        })),
      };
    },

    listTestMapDependents(query: {
      readonly workspaceId: string;
      readonly files: readonly string[];
    }): StoreResult<readonly string[]> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      if (!Array.isArray(query.files) || !query.files.every((entry) => typeof entry === "string")) {
        return { status: "invalid", reason: "files must be a string array" };
      }
      const files = [...new Set(query.files)];
      if (files.length === 0) return { status: "found", value: [] };
      const rows = db
        .prepare(
          `SELECT DISTINCT test_id FROM map_test_dependencies
           WHERE workspace_id = ? AND file_path IN (${files.map(() => "?").join(", ")})
           ORDER BY test_id`,
        )
        .all(query.workspaceId, ...files) as Row[];
      return { status: "found", value: rows.map((row) => asString(row["test_id"])) };
    },

    readTestMapTestRecords(query: {
      readonly workspaceId: string;
      readonly testIds?: readonly string[];
      readonly files?: readonly string[];
      readonly limit?: number;
    }): StoreResult<readonly TestMapTestRecord[]> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      for (const key of ["testIds", "files"] as const) {
        const value = query[key];
        if (value !== undefined && (!Array.isArray(value) || !value.every((entry) => typeof entry === "string"))) {
          return { status: "invalid", reason: `${key} must be a string array` };
        }
      }
      const limit = query.limit ?? 100_000;
      if (!isInteger(limit) || limit < 1 || limit > 100_000) {
        return { status: "invalid", reason: "limit must be between 1 and 100000" };
      }
      const clauses = ["workspace_id = ?"];
      const params: Array<string | number> = [query.workspaceId];
      const addList = (column: string, values: readonly string[] | undefined): void => {
        if (values === undefined) return;
        const unique = [...new Set(values)];
        if (unique.length === 0) {
          clauses.push("1 = 0");
          return;
        }
        clauses.push(`${column} IN (${unique.map(() => "?").join(", ")})`);
        params.push(...unique);
      };
      addList("test_id", query.testIds);
      addList("file_path", query.files);
      const rows = db
        .prepare(
          `SELECT test_id, adapter_id, file_path, name, symbol, kind, granularity, dependency_digest,
                  uncertain, uncertainty
           FROM map_tests WHERE ${clauses.join(" AND ")}
           ORDER BY adapter_id, file_path, name, test_id LIMIT ?`,
        )
        .all(...params, limit) as Row[];
      if (rows.length === 0) return { status: "found", value: [] };
      const testIds = rows.map((row) => asString(row["test_id"]));
      const depRows = db
        .prepare(
          `SELECT test_id, file_path, content_hash FROM map_test_dependencies
           WHERE workspace_id = ? AND test_id IN (${testIds.map(() => "?").join(", ")})
           ORDER BY test_id, file_path`,
        )
        .all(query.workspaceId, ...testIds) as Row[];
      const depsByTest = new Map<string, FileDigestEntry[]>();
      for (const row of depRows) {
        const testId = asString(row["test_id"]);
        const list = depsByTest.get(testId) ?? [];
        list.push({ path: asString(row["file_path"]), contentHash: asString(row["content_hash"]) });
        depsByTest.set(testId, list);
      }
      const records = rows.map((row) => {
        const record = mapTestRecordFromRow(row);
        return { ...record, dependencies: depsByTest.get(record.testId) ?? [] };
      });
      return { status: "found", value: records };
    },

    countTestMapFiles(query: { readonly workspaceId: string }): StoreResult<number> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      const row = db
        .prepare("SELECT COUNT(*) AS count FROM map_files WHERE workspace_id = ?")
        .get(query.workspaceId) as Row | undefined;
      return { status: "found", value: asNumber(row?.["count"] ?? 0) };
    },

    countTestMapTests(query: { readonly workspaceId: string }): StoreResult<number> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      const row = db
        .prepare("SELECT COUNT(*) AS count FROM map_tests WHERE workspace_id = ?")
        .get(query.workspaceId) as Row | undefined;
      return { status: "found", value: asNumber(row?.["count"] ?? 0) };
    },

    readTestMapSnapshot(query: { readonly workspaceId: string }): StoreResult<TestMapSnapshot> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      const metaRow = db
        .prepare("SELECT * FROM map_metadata WHERE workspace_id = ?")
        .get(query.workspaceId) as Row | undefined;
      if (metaRow === undefined) return { status: "invalid", reason: "map-not-found" };
      const metadata = mapMetadataFromRow(metaRow);
      if (metadata === undefined) return { status: "invalid", reason: "stored map metadata is malformed" };
      const fileRows = db
        .prepare("SELECT path, language, content_hash, supported, in_graph FROM map_files WHERE workspace_id = ? ORDER BY path")
        .all(query.workspaceId) as Row[];
      const files = fileRows.map((row): TestMapFileRecord => ({
        path: asString(row["path"]),
        language: asString(row["language"]),
        contentHash: asString(row["content_hash"]),
        supported: asBoolean(row["supported"]),
        inGraph: asBoolean(row["in_graph"]),
      }));
      const edgeRows = db
        .prepare("SELECT from_path, to_path FROM map_file_edges WHERE workspace_id = ? ORDER BY from_path, to_path")
        .all(query.workspaceId) as Row[];
      const edges = edgeRows.map((row): TestMapEdgeRecord => ({
        from: asString(row["from_path"]),
        to: asString(row["to_path"]),
      }));
      const gapRows = db
        .prepare("SELECT file_path, code, detail FROM map_file_gaps WHERE workspace_id = ? ORDER BY file_path, code, detail")
        .all(query.workspaceId) as Row[];
      const gaps = gapRows.map((row): TestMapGapRecord => ({
        file: asString(row["file_path"]),
        code: asString(row["code"]),
        detail: asString(row["detail"]),
      }));
      const depRows = db
        .prepare(
          `SELECT test_id, file_path, content_hash FROM map_test_dependencies
           WHERE workspace_id = ? ORDER BY test_id, file_path`,
        )
        .all(query.workspaceId) as Row[];
      const depsByTest = new Map<string, FileDigestEntry[]>();
      for (const row of depRows) {
        const testId = asString(row["test_id"]);
        const list = depsByTest.get(testId) ?? [];
        list.push({ path: asString(row["file_path"]), contentHash: asString(row["content_hash"]) });
        depsByTest.set(testId, list);
      }
      const testRows = db
        .prepare(
          `SELECT test_id, adapter_id, file_path, name, symbol, kind, granularity, dependency_digest,
                  uncertain, uncertainty
           FROM map_tests WHERE workspace_id = ? ORDER BY adapter_id, file_path, name, test_id`,
        )
        .all(query.workspaceId) as Row[];
      const tests = testRows.map((row): TestMapTestRecord => {
        const record = mapTestRecordFromRow(row);
        return { ...record, dependencies: depsByTest.get(record.testId) ?? [] };
      });
      const allGaps = new Map<string, TestMapGapRecord>();
      for (const gap of gaps) allGaps.set(`${gap.file}\u0000${gap.code}\u0000${gap.detail}`, gap);
      for (const test of tests) {
        for (const gap of test.uncertainty) allGaps.set(`${gap.file}\u0000${gap.code}\u0000${gap.detail}`, gap);
      }
      const mergedGaps = [...allGaps.values()].sort(
        (left, right) =>
          left.file.localeCompare(right.file) || left.code.localeCompare(right.code) || left.detail.localeCompare(right.detail),
      );
      return { status: "found", value: { metadata, files, edges, gaps: mergedGaps, tests } };
    },

    queryTestMapAffected(query: TestMapAffectedQuery): StoreResult<TestMapAffectedResult> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      if (!Array.isArray(query.files)) return { status: "invalid", reason: "files must be an array" };
      const maxTests = query.maxTests ?? 200;
      if (!isInteger(maxTests) || maxTests < 1 || maxTests > 100_000) {
        return { status: "invalid", reason: "maxTests must be a positive integer" };
      }
      if (query.envFingerprint !== undefined && !isNonEmptyString(query.envFingerprint)) {
        return { status: "invalid", reason: "envFingerprint must be a non-empty string" };
      }
      const normalizedFiles: string[] = [];
      for (const rawFile of query.files) {
        const normalized = typeof rawFile === "string" ? normalizeSafeRelativePath(rawFile) : undefined;
        if (normalized === undefined) return { status: "invalid", reason: "file path is invalid" };
        normalizedFiles.push(normalized);
      }
      const uniqueFiles = [...new Set(normalizedFiles)].sort((left, right) => left.localeCompare(right));
      const kindCounts: Record<TestKind, number> = { unit: 0, component: 0, integration: 0, e2e: 0, unknown: 0 };
      const metaRow = db
        .prepare("SELECT * FROM map_metadata WHERE workspace_id = ?")
        .get(query.workspaceId) as Row | undefined;
      if (metaRow === undefined) {
        return {
          status: "found",
          value: {
            metadata: undefined,
            changedFiles: [],
            changedGaps: [],
            tests: [],
            matchedCount: 0,
            matchedFileCount: 0,
            uncertainCount: 0,
            totalTests: 0,
            kindCounts,
            truncated: false,
          },
        };
      }
      const metadata = mapMetadataFromRow(metaRow);
      if (metadata === undefined) return { status: "invalid", reason: "stored map metadata is malformed" };
      const fileStatement = db.prepare(
        "SELECT path, language, content_hash, supported, in_graph FROM map_files WHERE workspace_id = ? AND path = ?",
      );
      const gapStatement = db.prepare(
        "SELECT file_path, code, detail FROM map_file_gaps WHERE workspace_id = ? AND file_path = ? ORDER BY code, detail",
      );
      const changedFiles: TestMapFileRecord[] = [];
      const changedGaps: TestMapGapRecord[] = [];
      for (const file of uniqueFiles) {
        const row = fileStatement.get(query.workspaceId, file) as Row | undefined;
        if (row !== undefined) {
          changedFiles.push({
            path: asString(row["path"]),
            language: asString(row["language"]),
            contentHash: asString(row["content_hash"]),
            supported: asBoolean(row["supported"]),
            inGraph: asBoolean(row["in_graph"]),
          });
        }
        const gapRows = gapStatement.all(query.workspaceId, file) as Row[];
        for (const gapRow of gapRows) {
          changedGaps.push({
            file: asString(gapRow["file_path"]),
            code: asString(gapRow["code"]),
            detail: asString(gapRow["detail"]),
          });
        }
      }
      const countRow = db
        .prepare("SELECT COUNT(*) AS count FROM map_tests WHERE workspace_id = ?")
        .get(query.workspaceId) as Row | undefined;
      const totalTests = asNumber(countRow?.["count"] ?? 0);
      const kindRows = db
        .prepare("SELECT kind, COUNT(*) AS count FROM map_tests WHERE workspace_id = ? GROUP BY kind")
        .all(query.workspaceId) as Row[];
      for (const row of kindRows) {
        const kind = row["kind"];
        if (isTestKind(kind)) kindCounts[kind] = asNumber(row["count"]);
      }
      const matchStatement = db.prepare(
        `SELECT t.test_id, t.adapter_id, t.file_path, t.name, t.symbol, t.kind, t.granularity,
                t.uncertain, t.uncertainty
         FROM map_test_dependencies d
         JOIN map_tests t ON t.workspace_id = d.workspace_id AND t.test_id = d.test_id
         WHERE d.workspace_id = ? AND d.file_path = ?
         ORDER BY t.adapter_id, t.file_path, t.name, t.test_id
         LIMIT ?`,
      );
      const matched = new Map<string, TestMapTestRef>();
      const addRef = (row: Row): void => {
        const record = mapTestRecordFromRow(row);
        if (matched.has(record.testId)) return;
        matched.set(record.testId, {
          testId: record.testId,
          adapterId: record.adapterId,
          file: record.file,
          name: record.name,
          ...(record.symbol === undefined ? {} : { symbol: record.symbol }),
          kind: record.kind,
          granularity: record.granularity,
          uncertain: record.uncertain,
          uncertainty: record.uncertainty,
        });
      };
      for (const file of uniqueFiles) {
        const rows = matchStatement.all(query.workspaceId, file, maxTests + 1) as Row[];
        for (const row of rows) addRef(row);
      }
      const matchedFileCount = matched.size;
      const uncertainRow = db
        .prepare("SELECT COUNT(*) AS count FROM map_tests WHERE workspace_id = ? AND uncertain = 1")
        .get(query.workspaceId) as Row | undefined;
      const uncertainCount = asNumber(uncertainRow?.["count"] ?? 0);
      if (uncertainCount > 0) {
        // Soundness: a test with any uncertain/gap closure is always included in selection.
        const uncertainRows = db
          .prepare(
            `SELECT test_id, adapter_id, file_path, name, symbol, kind, granularity, uncertain, uncertainty
             FROM map_tests WHERE workspace_id = ? AND uncertain = 1
             ORDER BY adapter_id, file_path, name, test_id LIMIT ?`,
          )
          .all(query.workspaceId, maxTests + 1) as Row[];
        for (const row of uncertainRows) addRef(row);
      }
      const refs = [...matched.values()].sort(
        (left, right) =>
          left.adapterId.localeCompare(right.adapterId) ||
          left.file.localeCompare(right.file) ||
          left.name.localeCompare(right.name) ||
          left.testId.localeCompare(right.testId),
      );
      const matchedCount = refs.length;
      const truncated = matchedCount > maxTests;
      return {
        status: "found",
        value: {
          metadata,
          changedFiles,
          changedGaps,
          tests: truncated ? refs.slice(0, maxTests) : refs,
          matchedCount,
          matchedFileCount,
          uncertainCount,
          totalTests,
          kindCounts,
          truncated,
        },
      };
    },

    listTestMapTests(query: { readonly workspaceId: string; readonly limit?: number }): StoreResult<readonly TestMapTestRef[]> {
      if (!isRecord(query) || !isNonEmptyString(query.workspaceId)) {
        return { status: "invalid", reason: "workspaceId must be a non-empty string" };
      }
      const limit = query.limit ?? 500;
      if (!isInteger(limit) || limit < 1 || limit > 100_000) {
        return { status: "invalid", reason: "limit must be an integer between 1 and 100000" };
      }
      const rows = db
        .prepare(
          `SELECT test_id, adapter_id, file_path, name, symbol, kind, granularity, uncertain, uncertainty
           FROM map_tests WHERE workspace_id = ?
           ORDER BY adapter_id, file_path, name, test_id LIMIT ?`,
        )
        .all(query.workspaceId, limit) as Row[];
      const tests = rows.map((row): TestMapTestRef => {
        const record = mapTestRecordFromRow(row);
        return {
          testId: record.testId,
          adapterId: record.adapterId,
          file: record.file,
          name: record.name,
          ...(record.symbol === undefined ? {} : { symbol: record.symbol }),
          kind: record.kind,
          granularity: record.granularity,
          uncertain: record.uncertain,
          uncertainty: record.uncertainty,
        };
      });
      return { status: "found", value: tests };
    },

  };
}

export function openAutotestStore(options: OpenAutotestStoreOptions): OpenAutotestStoreResult {
  const databasePath =
    options.databasePath ?? (typeof options.agentDir === "string" && options.agentDir.length > 0 ? autotestDatabasePath(options.agentDir) : undefined);
  if (databasePath === undefined || databasePath.length === 0) {
    return { status: "unavailable", reason: "store-path-missing", detail: "agentDir or databasePath is required" };
  }
  const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  let rebuilt: RebuildReason = "none";

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (databasePath !== ":memory:") {
      try {
        mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
      } catch (error) {
        return { status: "unavailable", reason: "store-directory-failed", detail: messageOf(error) };
      }
    }
    const opened = openDatabase({ path: databasePath, busyTimeoutMs });
    if (opened.status !== "opened") {
      const detail = opened.detail ?? "";
      if (attempt === 0 && databasePath !== ":memory:" && isCorruptionMessage(detail)) {
        removeDatabaseFiles(databasePath);
        rebuilt = "corrupt";
        continue;
      }
      return {
        status: "unavailable",
        reason: opened.reason,
        ...(opened.detail === undefined ? {} : { detail: opened.detail }),
      };
    }
    const { db } = opened;
    try {
      const check = quickCheck(db);
      if (!check.ok) {
        try {
          db.close();
        } catch {
          // The connection is no longer usable.
        }
        if (attempt === 0 && databasePath !== ":memory:") {
          removeDatabaseFiles(databasePath);
          rebuilt = "corrupt";
          continue;
        }
        return { status: "unavailable", reason: "store-corrupt", detail: check.detail };
      }
      const inspection = inspectSchema(db);
      if (inspection.status === "mismatch" || inspection.status === "newer") {
        try {
          db.close();
        } catch {
          // The connection is no longer usable.
        }
        if (attempt === 0 && databasePath !== ":memory:") {
          removeDatabaseFiles(databasePath);
          rebuilt = inspection.status === "newer" ? "schema-newer" : "schema-mismatch";
          continue;
        }
        return { status: "unavailable", reason: "schema-mismatch" };
      }
      if (inspection.status === "fresh") {
        createSchema(db);
      }
      const store = createStore(db, databasePath, now);
      return {
        status: "opened",
        store,
        report: {
          databasePath,
          schemaVersion: AUTOTEST_SCHEMA_VERSION,
          rebuilt,
          journalMode: opened.journalMode,
          warnings: opened.warnings,
        },
      };
    } catch (error) {
      const detail = messageOf(error);
      try {
        db.close();
      } catch {
        // The connection is no longer usable.
      }
      if (attempt === 0 && databasePath !== ":memory:" && isCorruptionMessage(detail)) {
        removeDatabaseFiles(databasePath);
        rebuilt = "corrupt";
        continue;
      }
      return { status: "unavailable", reason: isCorruptionMessage(detail) ? "store-corrupt" : "store-open-failed", detail };
    }
  }
  return { status: "unavailable", reason: "store-unavailable" };
}
