import type { DeltaState, DeltaUnknownReason } from "../../../contracts/comparison.ts";
import type { OutputRecord } from "../../output/adapters/records.ts";
import type { ComparisonDetail, DeltaItem } from "../../output/comparison.ts";
import { failureIdentity } from "../../output/labels.ts";
import { sameFile } from "./paths.ts";

/**
 * E04 requirement 1: the failure identities a captured test or compiler report holds, separated by
 * what the stored comparison proved about them.
 *
 * The comparison is the only authority on which failures moved. This module reads its `added` and
 * `modified` items — never a guess about a rerun — and maps each of them back to the entry of the
 * *current* capture that produced it, so an anchor carries the identity, the diagnostic text and
 * the location the capture itself printed. Fixed failures (`removed`) and unchanged failures are
 * counted and never become anchors: they retrieve nothing.
 *
 * Nothing here reads a file, runs a command or re-parses captured bytes into a claim the capture
 * does not make: the location of a failure is the location its own diagnostic printed, and a
 * capture that printed none yields an anchor without a line instead of a searching heuristic.
 */

/**
 * The adapters whose record is a failure report. A caller reads this from the pipeline's own
 * attribution, so a capture is never parsed a second time to decide whether it is one.
 */
export const FAILURE_REPORT_ADAPTERS = ["vitest", "js-test", "typescript"] as const;

export function isFailureReportAdapter(adapter: string | undefined): boolean {
  return adapter !== undefined && (FAILURE_REPORT_ADAPTERS as readonly string[]).includes(adapter);
}

/** The two change kinds that retrieve source; a fixed failure is not one of them. */
export const FAILURE_CHANGES = ["new", "modified"] as const;
export type FailureChange = (typeof FAILURE_CHANGES)[number];

/** What kind of captured entry an anchor came from; it decides nothing about the change kind. */
export const FAILURE_KINDS = ["test", "suite", "diagnostic"] as const;
export type FailureKind = (typeof FAILURE_KINDS)[number];

/**
 * Why a capture cannot contribute failure anchors at all. Both are ordinary outcomes: a comparison
 * that proved nothing and a record that is not a failure report are reported, not worked around.
 */
export const FAILURE_REFUSALS = ["comparison-unknown", "not-a-failure-report"] as const;
export type FailureRefusal = (typeof FAILURE_REFUSALS)[number];

/**
 * Failures one call may derive, before any source is read. The comparison still counts everything
 * it proved; only the number of anchors — and therefore the reads — is bounded, and the bound is
 * reported as a coverage limit when it bites.
 */
export const DEFAULT_MAX_FAILURE_ANCHORS = 8;

/** One failure the current capture holds that the comparison found new or modified. */
export interface FailureAnchor {
  /** The identity exactly as the capture names it: `file > name`, a file, or a diagnostic id. */
  readonly identity: string;
  readonly change: FailureChange;
  readonly kind: FailureKind;
  /** The captured diagnostic, verbatim; it is never re-read as source. */
  readonly diagnostic: string;
  /** The path the capture printed for this failure, in its own spelling. */
  readonly capturedPath?: string;
  /** 1-based line the capture printed, absent when it printed none. */
  readonly line?: number;
  readonly column?: number;
  /** TypeScript diagnostic code (`TS2322`), present only for a compiler diagnostic. */
  readonly code?: string;
}

/** What the comparison proved about this capture, in the vocabulary of the change kinds. */
export interface FailureCounts {
  /** The delta's `added`: failures the baseline did not hold. */
  readonly new: number;
  /** The delta's `removed`: failures that are gone. They retrieve nothing. */
  readonly fixed: number;
  /** Failures held on both sides whose captured content changed. */
  readonly modified: number;
  /** Failures held on both sides with identical content. They are never repeated. */
  readonly unchanged: number;
}

/** The comparison state this derivation rested on, so a caller can publish it unchanged. */
export interface FailureComparison {
  readonly state: DeltaState;
  readonly reason?: DeltaUnknownReason;
}

export interface FailureDerivation {
  /**
   * `derived` when the comparison could name failures (possibly none), `refused` when it could
   * not. A refused derivation never carries an anchor.
   */
  readonly status: "derived" | "refused";
  /** Present exactly when `status` is `refused`. */
  readonly refusal?: FailureRefusal;
  /** Why, in the comparison's own words: the delta's `reason` or the record's kind. */
  readonly reason?: string;
  readonly comparison: FailureComparison;
  readonly counts: FailureCounts;
  /** New and modified failures, in the current capture's order and bounded by the anchor cap. */
  readonly anchors: readonly FailureAnchor[];
  readonly limits: readonly string[];
  /** Anchors this module could not attribute; a comparison mismatch is never hidden. */
  readonly unresolved: readonly string[];
}

export interface FailureDerivationInput {
  /** The stored comparison of `record` against its baseline of the same operation. */
  readonly comparison: ComparisonDetail;
  /** The normalized record the comparison compared: the current capture. */
  readonly record: OutputRecord;
}

export interface FailureDerivationOptions {
  readonly maxAnchors?: number;
}

/**
 * One entry of the current capture, with the pair the comparison identifies it by: the identity a
 * model reads and the captured content that changed.
 */
interface Entry {
  readonly kind: FailureKind;
  readonly identity: string;
  readonly value: string;
  readonly capturedPath?: string;
  readonly line?: number;
  readonly column?: number;
  readonly code?: string;
}

/** A location the captured diagnostic printed; never a location this package inferred. */
interface CapturedLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

/**
 * The frame grammars of the captured runners, in the order a diagnostic prints them: a Vitest
 * `\u276f path:line:col` line, a parenthesised frame (`at fn (path:line:col)`, a `node:test`
 * stack), a bare `at path:line:col`, and the `node:test` `location:` block key.
 */
const FRAME_PATTERNS: readonly RegExp[] = [
  /^\s*\u276f\s+(\S+?):(\d+):(\d+)\s*$/u,
  /\((\S+?):(\d+):(\d+)\)/u,
  /^\s*at\s+(\S+?):(\d+):(\d+)\s*$/u,
  /^\s*location:\s*'(.+?):(\d+):(\d+)'\s*$/u,
];

/** A frame of the runtime or of a dependency never identifies the file under test. */
function isRunnerInternal(path: string): boolean {
  return (
    path === "" ||
    path.startsWith("node:") ||
    path.startsWith("<") ||
    path.includes("node_modules/") ||
    path.includes("internal/")
  );
}

function isPosition(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}

/**
 * The location the capture printed for this failure: the first frame that names the failure's own
 * file, or the first frame at all when the record names no file. A frame that names another file
 * is never substituted for the failure's own.
 */
function capturedLocation(diagnostic: string, file: string | undefined): CapturedLocation | undefined {
  const candidates: CapturedLocation[] = [];
  for (const line of diagnostic.split("\n")) {
    for (const pattern of FRAME_PATTERNS) {
      const match = pattern.exec(line);
      if (match === null) {
        continue;
      }
      const path = match[1] as string;
      const lineNumber = Number(match[2]);
      const column = Number(match[3]);
      if (isRunnerInternal(path) || !isPosition(lineNumber) || !isPosition(column)) {
        break;
      }
      candidates.push({ path, line: lineNumber, column });
      break;
    }
  }
  if (file === undefined) {
    return candidates[0];
  }
  return candidates.find((candidate) => sameFile(candidate.path, file));
}

type TestReport = Extract<OutputRecord, { kind: "vitest" | "js-test" }>;

function testEntries(record: TestReport): Entry[] {
  const entries: Entry[] = [];
  for (const failure of record.failures) {
    const location = capturedLocation(failure.diagnostic, failure.file);
    // The record's own file stands in when the capture printed no frame: an anchor without a line
    // still names the failure, and the reader reports what it could not place.
    entries.push(placing("test", failure.file, {
      identity: failureIdentity({ file: failure.file, name: failure.name }),
      value: failure.diagnostic,
      ...(location === undefined ? {} : { capturedPath: location.path }),
      ...(location === undefined ? {} : { line: location.line, ...(location.column === undefined ? {} : { column: location.column }) }),
    }));
  }
  for (const suite of record.suiteFailures) {
    const name = "name" in suite ? suite.name : undefined;
    const location = capturedLocation(suite.diagnostic, suite.file);
    entries.push(placing("suite", suite.file, {
      identity: failureIdentity({ file: suite.file, name }),
      value: suite.diagnostic,
      ...(location === undefined ? {} : { capturedPath: location.path }),
      ...(location === undefined ? {} : { line: location.line, ...(location.column === undefined ? {} : { column: location.column }) }),
    }));
  }
  return entries;
}

/** Fills the captured path from the record when the capture printed no frame to read one from. */
function placing(kind: FailureKind, file: string | undefined, entry: Omit<Entry, "kind">): Entry {
  const capturedPath = entry.capturedPath ?? file;
  return {
    kind,
    ...entry,
    ...(capturedPath === undefined ? {} : { capturedPath }),
  };
}

function compilerEntries(record: Extract<OutputRecord, { kind: "typescript" }>): Entry[] {
  return record.diagnostics.map((diagnostic) => ({
    kind: "diagnostic",
    identity: diagnostic.id,
    value: diagnostic.message,
    ...(diagnostic.path === undefined ? {} : { capturedPath: diagnostic.path }),
    ...(diagnostic.line === undefined ? {} : { line: diagnostic.line }),
    ...(diagnostic.column === undefined ? {} : { column: diagnostic.column }),
    code: diagnostic.code,
  }));
}

/** Which identity family the record belongs to, or `undefined` when it is not a failure report. */
function entriesOf(record: OutputRecord): Entry[] | undefined {
  switch (record.kind) {
    case "vitest":
    case "js-test":
      return testEntries(record);
    case "typescript":
      return compilerEntries(record);
    default:
      return undefined;
  }
}

/** The pair the comparison identifies an item by, with multiplicity so duplicates never merge. */
function pairKey(item: DeltaItem): string {
  return JSON.stringify([item.label, item.value]);
}

function countPairs(items: readonly DeltaItem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = pairKey(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function take(counts: Map<string, number>, key: string): boolean {
  const available = counts.get(key) ?? 0;
  if (available <= 0) {
    return false;
  }
  counts.set(key, available - 1);
  return true;
}

function leftovers(counts: Map<string, number>, change: FailureChange): string[] {
  const named: string[] = [];
  for (const [key, value] of counts) {
    if (value <= 0) {
      continue;
    }
    const [label, content] = JSON.parse(key) as [string, string];
    named.push(`${label} is reported ${change} but the current capture does not hold it (${content.slice(0, 80)})`);
  }
  return named;
}

/**
 * The failure anchors of one capture. The current record supplies the order, the identity, the
 * diagnostic text and the printed location; the comparison supplies nothing but the change kind.
 */
export function deriveFailures(
  input: FailureDerivationInput,
  options: FailureDerivationOptions = {},
): FailureDerivation {
  const { delta, family } = input.comparison;
  const comparison: FailureComparison = {
    state: delta.state,
    ...(delta.reason === undefined ? {} : { reason: delta.reason }),
  };
  const counts: FailureCounts = {
    new: delta.added,
    fixed: delta.removed,
    modified: delta.modified,
    unchanged: delta.unchanged,
  };
  const refused = (refusal: FailureRefusal, reason: string): FailureDerivation => ({
    status: "refused",
    refusal,
    reason,
    comparison,
    counts,
    anchors: [],
    limits: [],
    unresolved: [],
  });

  const entries = entriesOf(input.record);
  if (entries === undefined) {
    return refused("not-a-failure-report", `${input.record.kind} is not a test or compiler failure report`);
  }
  // An unprovable comparison proved nothing about newness, so nothing is derived from it.
  if (delta.state === "unknown") {
    return refused("comparison-unknown", delta.reason ?? "the comparison is unknown");
  }
  // A test report is compared in the `failures` family and a compiler report in its own item family;
  // a comparison that answered in the other family did not compare this record at all.
  const expectedFamily = input.record.kind === "typescript" ? "items" : "failures";
  if (family !== expectedFamily) {
    return refused("not-a-failure-report", `a ${input.record.kind} record is never compared as ${family}`);
  }

  const modified = countPairs(input.comparison.modified);
  const added = countPairs(input.comparison.added);
  const anchors: FailureAnchor[] = [];
  const limits: string[] = [];
  const maxAnchors = options.maxAnchors ?? DEFAULT_MAX_FAILURE_ANCHORS;
  let capped = false;

  for (const entry of entries) {
    const key = JSON.stringify([entry.identity, entry.value]);
    const change: FailureChange | undefined = take(modified, key)
      ? "modified"
      : take(added, key)
        ? "new"
        : undefined;
    if (change === undefined) {
      continue;
    }
    if (anchors.length >= maxAnchors) {
      capped = true;
      continue;
    }
    anchors.push({
      identity: entry.identity,
      change,
      kind: entry.kind,
      diagnostic: entry.value,
      ...(entry.capturedPath === undefined ? {} : { capturedPath: entry.capturedPath }),
      ...(entry.line === undefined ? {} : { line: entry.line }),
      ...(entry.column === undefined ? {} : { column: entry.column }),
      ...(entry.code === undefined ? {} : { code: entry.code }),
    });
  }

  if (capped) {
    limits.push(`failure-anchors-limit:${String(maxAnchors)}`);
  }

  return {
    status: "derived",
    comparison,
    counts,
    anchors,
    limits,
    unresolved: [...leftovers(added, "new"), ...leftovers(modified, "modified")],
  };
}
