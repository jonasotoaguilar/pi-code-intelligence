import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { autotestDatabasePath } from "../../lib/autotest/store.ts";
import type {
  AutoTestMetrics,
  AutoTestSummarySignals,
  ObservedRecord,
} from "./types.ts";

/**
 * Auto-test instrumentation for one benchmark cell.
 *
 * Two independent evidence sources are read:
 *  - The event stream: the hook appends deterministic `Transitive tests ...` / `Test changed ...`
 *    summaries to tool results, so scanning the records records what the model actually saw.
 *  - The cell's SQLite store (`<agentDir>/code-intelligence/autotest/autotest.db`): runs, details
 *    and test results are read through a read-only connection with bounded row limits. A missing,
 *    corrupt or older database returns `undefined`/zeros instead of failing the cell.
 *
 * The store schema has no `source` column yet, so source is derived from the run filter:
 * `hook:<trigger>:<mode>:...` is a hook run, `bash:...` is a filtered bash observation, and an
 * unfiltered complete run is a bash observation. An unfiltered incomplete run cannot be attributed
 * by the stored columns and is counted as `unknown`; hook duration comes from
 * `runs.started_at`/`runs.finished_at` when those columns exist.
 */

const SUMMARY_PATTERN =
  /(Transitive tests|Test changed) (\d+)\/(\d+) (PASSED|FAILED)(?: \(([^)]*)\))?, detail in (AT-[1-9][0-9]*)/g;

const EMPTY_SUMMARIES: AutoTestSummarySignals = Object.freeze({
  total: 0,
  transitive: 0,
  testChanged: 0,
  passed: 0,
  failed: 0,
  recycledTests: 0,
  refs: Object.freeze([]) as readonly string[],
});

export function emptyAutoTestSummarySignals(): AutoTestSummarySignals {
  return { ...EMPTY_SUMMARIES, refs: [] };
}

/** Summary lines the auto-test hook appended, deduplicated by identical line and ref. */
export function extractAutoTestSummarySignals(
  records: readonly ObservedRecord[],
): AutoTestSummarySignals {
  let transitive = 0;
  let testChanged = 0;
  let passed = 0;
  let failed = 0;
  let recycledTests = 0;
  const refs = new Set<string>();
  const seen = new Set<string>();
  for (const observed of records) {
    let text: string;
    try {
      text = JSON.stringify(observed.record);
    } catch {
      continue;
    }
    if (!text.includes("detail in AT-")) {
      continue;
    }
    SUMMARY_PATTERN.lastIndex = 0;
    let match = SUMMARY_PATTERN.exec(text);
    while (match !== null) {
      const full = match[0];
      if (!seen.has(full)) {
        seen.add(full);
        const kind = match[1];
        const status = match[4];
        const parenthetical = match[5] ?? "";
        const recycled = /(\d+)\s+recycled/.exec(parenthetical);
        if (kind === "Test changed") {
          testChanged += 1;
        } else {
          transitive += 1;
        }
        if (status === "FAILED") {
          failed += 1;
        } else {
          passed += 1;
        }
        if (recycled?.[1] !== undefined) {
          recycledTests += Number(recycled[1]);
        }
        refs.add(match[6] ?? "");
      }
      match = SUMMARY_PATTERN.exec(text);
    }
  }
  return {
    total: transitive + testChanged,
    transitive,
    testChanged,
    passed,
    failed,
    recycledTests,
    refs: [...refs]
      .filter((ref) => ref.length > 0)
      .sort((left, right) => {
        const leftNumber = Number(left.slice(3));
        const rightNumber = Number(right.slice(3));
        return leftNumber - rightNumber || left.localeCompare(right);
      }),
  };
}

export function zeroAutoTestMetrics(
  summaries: AutoTestSummarySignals = emptyAutoTestSummarySignals(),
  dbPresent = false,
): AutoTestMetrics {
  return {
    dbPresent,
    runsTotal: 0,
    runsBySource: { hook: 0, bash: 0, unknown: 0 },
    hookRuns: 0,
    completeRuns: 0,
    filteredRuns: 0,
    hookCompleteRuns: 0,
    hookFilteredRuns: 0,
    recycledTests: 0,
    recycledRuns: 0,
    widenRuns: 0,
    widenReasons: {},
    timeoutRuns: 0,
    timeoutReasons: {},
    failureReasons: {},
    selectedTests: 0,
    executedTests: 0,
    hookSelectedTests: 0,
    hookExecutedTests: 0,
    hookDurationSumMs: 0,
    hookDurationMaxMs: 0,
    hookDurationSamples: 0,
    summaries,
  };
}

type Row = Record<string, unknown>;

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  return undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asBoolean(value: unknown): boolean {
  return value === 1 || value === 1n || value === true;
}

function bump(target: Record<string, number>, key: string): void {
  target[key] = (target[key] ?? 0) + 1;
}

function tableNames(db: DatabaseSync): Set<string> {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Row[];
  return new Set(
    rows
      .map((row) => asString(row["name"]))
      .filter((name): name is string => name !== undefined),
  );
}

function columnNames(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
  return new Set(
    rows
      .map((row) => asString(row["name"]))
      .filter((name): name is string => name !== undefined),
  );
}

function sourceOfRun(run: Row): "hook" | "bash" | "unknown" {
  const filter = asString(run["filter"]);
  if (filter !== undefined) {
    if (filter.startsWith("hook:")) return "hook";
    if (filter.startsWith("bash:")) return "bash";
  }
  if (asBoolean(run["complete"])) return "bash";
  return "unknown";
}

function filterModeOf(filter: string | undefined): string | undefined {
  if (filter === undefined || !filter.startsWith("hook:")) return undefined;
  const parts = filter.split(":");
  return parts.length >= 3 ? parts[2] : undefined;
}

/**
 * Reads the cell's auto-test SQLite database read-only with bounded queries. Returns `undefined`
 * when the database does not exist or cannot be opened, so ordinary cells keep their old record.
 */
export function extractAutoTestDatabaseMetrics(agentDir: string): AutoTestMetrics | undefined {
  const databasePath = autotestDatabasePath(agentDir);
  if (!existsSync(databasePath)) return undefined;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(databasePath, { readOnly: true, timeout: 100 });
    const tables = tableNames(db);
    if (!tables.has("runs")) {
      return zeroAutoTestMetrics(undefined, true);
    }
    const runColumns = columnNames(db, "runs");
    const hasDetails = tables.has("run_details");
    const hasResults = tables.has("test_results");
    const hasDuration = runColumns.has("started_at") && runColumns.has("finished_at");

    const runs = db.prepare("SELECT * FROM runs ORDER BY run_id LIMIT 1000").all() as Row[];
    const details = new Map<number, Row>();
    if (hasDetails) {
      const detailRows = db.prepare("SELECT * FROM run_details ORDER BY run_id LIMIT 1000").all() as Row[];
      for (const row of detailRows) {
        const runId = asNumber(row["run_id"]);
        if (runId !== undefined) details.set(runId, row);
      }
    }
    const resultCounts = new Map<number, number>();
    if (hasResults) {
      const resultColumns = columnNames(db, "test_results");
      const rows = resultColumns.has("outcome")
        ? (db
            .prepare(
              "SELECT run_id, COUNT(*) AS count FROM test_results GROUP BY run_id, outcome LIMIT 5000",
            )
            .all() as Row[])
        : (db
            .prepare("SELECT run_id, COUNT(*) AS count FROM test_results GROUP BY run_id LIMIT 5000")
            .all() as Row[]);
      for (const row of rows) {
        const runId = asNumber(row["run_id"]);
        const count = asNumber(row["count"]);
        if (runId === undefined || count === undefined) continue;
        resultCounts.set(runId, (resultCounts.get(runId) ?? 0) + count);
      }
    }

    const runsBySource = { hook: 0, bash: 0, unknown: 0 };
    const widenReasons: Record<string, number> = {};
    const timeoutReasons: Record<string, number> = {};
    const failureReasons: Record<string, number> = {};
    let runsTotal = 0;
    let hookRuns = 0;
    let completeRuns = 0;
    let filteredRuns = 0;
    let hookCompleteRuns = 0;
    let hookFilteredRuns = 0;
    let recycledTests = 0;
    let recycledRuns = 0;
    let widenRuns = 0;
    let timeoutRuns = 0;
    let selectedTests = 0;
    let executedTests = 0;
    let hookSelectedTests = 0;
    let hookExecutedTests = 0;
    let hookDurationSumMs = 0;
    let hookDurationMaxMs = 0;
    let hookDurationSamples = 0;

    for (const run of runs) {
      runsTotal += 1;
      const source = sourceOfRun(run);
      runsBySource[source] += 1;
      const complete = asBoolean(run["complete"]);
      const filtered = asBoolean(run["filtered"]);
      if (complete) completeRuns += 1;
      if (filtered) filteredRuns += 1;
      const runId = asNumber(run["run_id"]);
      if (source === "hook") {
        hookRuns += 1;
        if (complete) hookCompleteRuns += 1;
        if (filtered) hookFilteredRuns += 1;
      }
      const filter = asString(run["filter"]);
      const mode = filterModeOf(filter);
      const detail = runId === undefined ? undefined : details.get(runId);
      const reason = detail === undefined ? undefined : asString(detail["reason"]);
      let runWidened = false;
      if (mode === "whole-suite") {
        runWidened = true;
        bump(widenReasons, "whole-suite");
      }
      if (reason !== undefined && reason.length > 0) {
        bump(failureReasons, reason);
        if (/timeout/i.test(reason)) {
          timeoutRuns += 1;
          bump(timeoutReasons, reason);
        }
        if (/widen/i.test(reason) && !runWidened) {
          runWidened = true;
          bump(widenReasons, reason);
        }
      }
      if (runWidened) widenRuns += 1;

      const output = detail === undefined ? undefined : asString(detail["output"]);
      const recycledMatch = output === undefined ? null : /Recycled (\d+) PASS target\(s\)/.exec(output);
      const recycled = recycledMatch?.[1] === undefined ? 0 : Number(recycledMatch[1]);
      if (recycled > 0) {
        recycledTests += recycled;
        recycledRuns += 1;
      }
      const runResults = runId === undefined ? 0 : (resultCounts.get(runId) ?? 0);
      const runExecuted = Math.max(0, runResults - recycled);
      selectedTests += runResults;
      executedTests += runExecuted;
      if (source === "hook") {
        hookSelectedTests += runResults;
        hookExecutedTests += runExecuted;
      }
      if (source === "hook" && hasDuration) {
        const startedAt = asNumber(run["started_at"]);
        const finishedAt = asNumber(run["finished_at"]);
        if (startedAt !== undefined && finishedAt !== undefined) {
          const duration = Math.max(0, finishedAt - startedAt);
          hookDurationSamples += 1;
          hookDurationSumMs += duration;
          hookDurationMaxMs = Math.max(hookDurationMaxMs, duration);
        }
      }
    }

    return {
      dbPresent: true,
      runsTotal,
      runsBySource,
      hookRuns,
      completeRuns,
      filteredRuns,
      hookCompleteRuns,
      hookFilteredRuns,
      recycledTests,
      recycledRuns,
      widenRuns,
      widenReasons,
      timeoutRuns,
      timeoutReasons,
      failureReasons,
      selectedTests,
      executedTests,
      hookSelectedTests,
      hookExecutedTests,
      hookDurationSumMs,
      hookDurationMaxMs,
      hookDurationSamples,
      summaries: emptyAutoTestSummarySignals(),
    };
  } catch {
    return undefined;
  } finally {
    try {
      db?.close();
    } catch {
      // A connection that could not close leaves no evidence to report; the cell stays graceful.
    }
  }
}

/** Convenience: database counters when present plus summaries detected in the event stream. */
export function extractAutoTestMetrics(
  agentDir: string,
  records: readonly ObservedRecord[],
): AutoTestMetrics | undefined {
  const summaries = extractAutoTestSummarySignals(records);
  const database = extractAutoTestDatabaseMetrics(agentDir);
  if (database === undefined && summaries.total === 0) return undefined;
  const base = database ?? zeroAutoTestMetrics(summaries, false);
  return { ...base, summaries };
}
