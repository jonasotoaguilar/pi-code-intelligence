import type { Counts, Completeness, ExecutionOutcome } from "../../contracts/results.ts";
import {
  DELTA_CHANGE_KINDS,
  type DeltaChangeKind,
  type DeltaUnknownReason,
  type ResultDelta,
} from "../../contracts/comparison.ts";
import type { OutputRecord } from "./adapters/records.ts";

/**
 * Semantic comparison of two captures of the same operation (O04).
 *
 * The comparison is conservative by construction: it refuses rather than guesses. Two captures
 * are compared only when they name the same fingerprint, hold the same record kind (and, inside
 * the runner family, the same format) and are both exhaustive; anything else is `unknown` with a
 * reason. Within a comparison the items are matched by a stable semantic key per adapter — commit
 * id, status path, match position, diagnostic id, failing test file+name — so an item that moved
 * is an add plus a remove, and an item whose content changed under the same identity is a
 * modification.
 *
 * Order is only reported when the two captures hold exactly the same items: a reordered result is
 * an order change, never a set of new and removed evidence. A full git log window is reported as a
 * window movement rather than a deletion.
 */

/** One capture, with the operation identity and honesty flags the comparison needs. */
export interface ComparableSnapshot {
  /** Fingerprint of the operation that produced this capture. */
  fingerprint: string;
  record: OutputRecord;
  execution: ExecutionOutcome;
  completeness: Completeness;
  /** The exhaustiveness the renderer used; a non-exhaustive capture is never compared. */
  exhaustive: boolean;
}

interface Item {
  key: string;
  value: string;
}

interface ItemDiff {
  added: number;
  removed: number;
  modified: number;
  unchanged: number;
  orderChanged: boolean;
}

interface RecordComparison {
  items: ItemDiff;
  /** Items the current capture holds, when they may be counted. */
  total: number;
  /** Changes that are not item movements. */
  extra: readonly DeltaChangeKind[];
  /** Which counter family item movements are reported in. */
  family: "failures" | "items";
  /** Departures a full git log window explains; absent for every other record kind. */
  outsideWindow?: number;
}

const COMPLETENESS_ORDER: readonly Completeness[] = ["complete", "partial", "unknown"];

function weaker(left: Completeness, right: Completeness): Completeness {
  return (COMPLETENESS_ORDER.indexOf(left) >= COMPLETENESS_ORDER.indexOf(right) ? left : right) as Completeness;
}

/** A composite that cannot be ambiguous even when a key or value contains a separator. */
function composite(item: Item): string {
  return JSON.stringify([item.key, item.value]);
}

function sameSequence(before: readonly Item[], after: readonly Item[]): boolean {
  return before.length === after.length && before.every((item, index) => composite(item) === composite(after[index] as Item));
}

function sameMultiset(before: readonly Item[], after: readonly Item[]): boolean {
  if (before.length !== after.length) {
    return false;
  }
  const left = before.map(composite).sort();
  const right = after.map(composite).sort();
  return left.every((value, index) => value === right[index]);
}

function groupBy(items: readonly Item[]): Map<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const item of items) {
    const values = grouped.get(item.key);
    if (values === undefined) {
      grouped.set(item.key, [item.value]);
    } else {
      values.push(item.value);
    }
  }
  return grouped;
}

/** Match items by key, counting repeated identities as a multiset so duplicates are never merged. */
function diffItems(before: readonly Item[], after: readonly Item[]): ItemDiff {
  const beforeByKey = groupBy(before);
  const afterByKey = groupBy(after);
  let added = 0;
  let removed = 0;
  let modified = 0;
  let unchanged = 0;

  for (const key of new Set([...beforeByKey.keys(), ...afterByKey.keys()])) {
    const left = beforeByKey.get(key) ?? [];
    const right = afterByKey.get(key) ?? [];
    const leftCounts = new Map<string, number>();
    for (const value of left) {
      leftCounts.set(value, (leftCounts.get(value) ?? 0) + 1);
    }
    let same = 0;
    const rightSeen = new Map<string, number>();
    for (const value of right) {
      const seen = (rightSeen.get(value) ?? 0) + 1;
      rightSeen.set(value, seen);
      if ((leftCounts.get(value) ?? 0) >= seen) {
        same += 1;
      }
    }
    unchanged += same;
    const leftOnly = left.length - same;
    const rightOnly = right.length - same;
    const pairs = Math.min(leftOnly, rightOnly);
    modified += pairs;
    added += rightOnly - pairs;
    removed += leftOnly - pairs;
  }

  return {
    added,
    removed,
    modified,
    unchanged,
    orderChanged: sameMultiset(before, after) && !sameSequence(before, after),
  };
}

function sameCounts(left: Counts | undefined, right: Counts | undefined): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return (
    left.total === right.total &&
    left.passed === right.passed &&
    left.failed === right.failed &&
    left.skipped === right.skipped &&
    left.todo === right.todo
  );
}

/** Failing tests and unloadable test files, identified by file plus name. */
function testReportItems(record: Extract<OutputRecord, { kind: "vitest" | "js-test" }>): Item[] {
  const items: Item[] = record.failures.map((failure) => ({
    key: `test\u0001${failure.file ?? ""}\u0001${failure.name}`,
    value: failure.diagnostic,
  }));
  for (const suite of record.suiteFailures) {
    items.push({
      key: `suite\u0001${suite.file}\u0001${"name" in suite ? suite.name : ""}`,
      value: suite.diagnostic,
    });
  }
  return items;
}

function compareTestReport(
  before: Extract<OutputRecord, { kind: "vitest" | "js-test" }>,
  after: Extract<OutputRecord, { kind: "vitest" | "js-test" }>,
): RecordComparison {
  const extra: DeltaChangeKind[] = [];
  if (!sameCounts(before.tests, after.tests) || !sameCounts(before.files, after.files)) {
    extra.push("counts");
  }
  return {
    items: diffItems(testReportItems(before), testReportItems(after)),
    total: after.failures.length + after.suiteFailures.length,
    extra,
    family: "failures",
  };
}

function compareRecords(before: OutputRecord, after: OutputRecord): RecordComparison | DeltaUnknownReason {
  switch (before.kind) {
    case "vitest": {
      if (after.kind !== "vitest") {
        return "record-kind-mismatch";
      }
      return compareTestReport(before, after);
    }
    case "js-test": {
      if (after.kind !== "js-test") {
        return "record-kind-mismatch";
      }
      if (after.format !== before.format) {
        return "format-mismatch";
      }
      return compareTestReport(before, after);
    }
    case "git-log": {
      if (after.kind !== "git-log") {
        return "record-kind-mismatch";
      }
      const items = diffItems(
        before.commits.map((commit) => ({ key: commit.id, value: commit.subject })),
        after.commits.map((commit) => ({ key: commit.id, value: commit.subject })),
      );
      const windowSize = before.windowSize;
      const fullWindow =
        windowSize !== undefined &&
        windowSize === after.windowSize &&
        before.commits.length === windowSize &&
        after.commits.length === windowSize;
      // A full window can push out one commit per arrival: those departures are window movements.
      const outsideWindow = fullWindow ? Math.min(items.added, items.removed) : 0;
      return {
        items: { ...items, removed: items.removed - outsideWindow },
        total: after.commits.length,
        extra: outsideWindow > 0 ? ["window"] : [],
        family: "items",
        outsideWindow,
      };
    }
    case "git-status": {
      if (after.kind !== "git-status") {
        return "record-kind-mismatch";
      }
      const extra: DeltaChangeKind[] = before.branch === after.branch ? [] : ["branch"];
      return {
        items: diffItems(
          before.entries.map((entry) => ({
            key: entry.path,
            value: `${entry.index}${entry.worktree}\u0001${entry.previousPath ?? ""}`,
          })),
          after.entries.map((entry) => ({
            key: entry.path,
            value: `${entry.index}${entry.worktree}\u0001${entry.previousPath ?? ""}`,
          })),
        ),
        total: after.entries.length,
        extra,
        family: "items",
      };
    }
    case "search": {
      if (after.kind !== "search") {
        return "record-kind-mismatch";
      }
      return {
        items: diffItems(searchItems(before), searchItems(after)),
        total: after.matches.length,
        extra: [],
        family: "items",
      };
    }
    case "typescript": {
      if (after.kind !== "typescript") {
        return "record-kind-mismatch";
      }
      return {
        items: diffItems(
          before.diagnostics.map((diagnostic) => ({ key: diagnostic.id, value: diagnostic.message })),
          after.diagnostics.map((diagnostic) => ({ key: diagnostic.id, value: diagnostic.message })),
        ),
        total: after.diagnostics.length,
        extra: [],
        family: "items",
      };
    }
  }
}

function searchItems(record: Extract<OutputRecord, { kind: "search" }>): Item[] {
  return record.matches.map((match) => ({
    key: `${match.path}:${match.line}:${match.column ?? ""}`,
    value: match.text,
  }));
}

function executionChanged(before: ExecutionOutcome, after: ExecutionOutcome): boolean {
  return (
    before.executed !== after.executed ||
    before.status !== after.status ||
    before.exitCode !== after.exitCode
  );
}

function unknown(reason: DeltaUnknownReason, completeness: Completeness): ResultDelta {
  return {
    state: "unknown",
    changes: ["completeness"],
    reason,
    added: 0,
    removed: 0,
    modified: 0,
    unchanged: 0,
    completeness,
  };
}

const ITEM_KINDS = {
  failures: { added: "new-failures", removed: "fixed-failures", modified: "modified-failures" },
  items: { added: "items-added", removed: "items-removed", modified: "items-modified" },
} as const;

export function compareSnapshots(baseline: ComparableSnapshot, current: ComparableSnapshot): ResultDelta {
  const completeness = weaker(baseline.completeness, current.completeness);

  if (baseline.fingerprint !== current.fingerprint) {
    return unknown("fingerprint-mismatch", completeness);
  }
  const comparison = compareRecords(baseline.record, current.record);
  if (typeof comparison === "string") {
    return unknown(comparison, completeness);
  }
  // A capture that may be incomplete cannot support a claim in either direction.
  if (!baseline.exhaustive || !current.exhaustive) {
    return unknown("capture-not-exhaustive", completeness);
  }

  const observed = new Set<DeltaChangeKind>(comparison.extra);
  const itemKinds = ITEM_KINDS[comparison.family];
  const { items } = comparison;
  if (items.added > 0) {
    observed.add(itemKinds.added);
  }
  if (items.removed > 0) {
    observed.add(itemKinds.removed);
  }
  if (items.modified > 0) {
    observed.add(itemKinds.modified);
  }
  if (items.orderChanged) {
    observed.add("order");
  }
  if (executionChanged(baseline.execution, current.execution)) {
    observed.add("execution");
  }

  const changes = DELTA_CHANGE_KINDS.filter((kind) => observed.has(kind));

  return {
    state: changes.length === 0 ? "unchanged" : "changed",
    changes,
    total: comparison.total,
    added: items.added,
    removed: items.removed,
    modified: items.modified,
    unchanged: items.unchanged,
    ...(comparison.outsideWindow === undefined ? {} : { outsideWindow: comparison.outsideWindow }),
    completeness,
  };
}
