import { existsSync, mkdirSync, realpathSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { openDatabase } from "../storage/sqlite/database.ts";
import { readSchemaVersion } from "../storage/sqlite/migrations.ts";
import { computeRunnerFingerprint, digestFileSet, type FileDigestEntry, type RunnerFingerprintInput } from "./fingerprints.ts";
import { confineWorkspacePath } from "./paths.ts";
import { decideRecyclable, type RecycleDecision, type RecycleReason } from "./recycle.ts";
import { isSha256Hex, isTestKind, isTestOutcome, type TestKind, type TestOutcome } from "./types.ts";

/**
 * Auto-test result store.
 *
 * One SQLite WAL database per agent home (never a global singleton), opened
 * through an injected directory. The database is a cache of measured results:
 * a schema version mismatch or a corrupt file is deleted and rebuilt empty,
 * never downgraded or trusted. Every path written is confined to the owning
 * workspace root, every query is parameterized, and no shell is ever started.
 */

export const AUTOTEST_SCHEMA_VERSION = 1;

const EXPECTED_TABLES = [
  "config_fingerprints",
  "depset_fingerprints",
  "env_fingerprints",
  "input_fingerprints",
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
`;

export function autotestDatabasePath(agentDir: string): string {
  return join(agentDir, "code-intelligence", "autotest", "autotest.db");
}

export type StoreResult<T> =
  | { readonly status: "found"; readonly value: T }
  | { readonly status: "invalid"; readonly reason: string }
  | { readonly status: "conflict"; readonly reason: string }
  | { readonly status: "unavailable"; readonly reason: string };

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

export interface AutotestStore {
  readonly databasePath: string;
  readonly schemaVersion: number;
  recordRun(input: RecordRunInput): StoreResult<{ readonly runId: number }>;
  recordTestResults(runId: number, results: readonly TestResultInput[]): StoreResult<{ readonly recorded: number }>;
  queryRecyclablePlan(query: RecyclablePlanQuery): StoreResult<RecyclablePlan>;
  listRecentResults(query: RecentResultsQuery): StoreResult<readonly RecentTestResult[]>;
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
  const runner = input["runner"];
  const adapterVersion = input["adapterVersion"];
  if (!isNonEmptyString(command)) return { status: "invalid", reason: "command must be a non-empty string" };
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
        command: value.command,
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

      const preparedTests: Array<{ testId: string; file: string; name: string; testFileDigest: string; dependencyDigest: string }> = [];
      for (const test of query.tests) {
        if (!isRecord(test)) return { status: "invalid", reason: "selected test must be an object" };
        const testId = test["testId"];
        const file = test["file"];
        const name = test["name"];
        const kind = test["kind"];
        const testFileDigest = test["testFileDigest"];
        const dependencyDigest = test["dependencyDigest"];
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
        preparedTests.push({ testId, file: relativePath, name, testFileDigest, dependencyDigest });
      }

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
        const current = {
          testFileDigest: test.testFileDigest,
          dependencyDigest: test.dependencyDigest,
          envFingerprint: query.envFingerprint,
          runnerFingerprint,
          configFingerprint: query.configFingerprint,
        };
        let decision: RecycleDecision;
        if (row === undefined) {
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
