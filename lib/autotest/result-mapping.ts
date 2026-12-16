import { readFileSync } from "node:fs";
import { join, posix } from "node:path";

import type { ParsedTestRecord } from "./adapters/types.ts";
import { digestContent, digestFile, digestFileSet, type FileDigestEntry } from "./fingerprints.ts";
import { confineWorkspacePath } from "./paths.ts";
import type { TestResultInput } from "./store.ts";
import { isTestKind, isTestOutcome, type TestGranularity, type TestKind, type TestOutcome } from "./types.ts";

/**
 * Maps parsed runner test records onto the store's target identities (T5).
 *
 * File-level adapters (node --test, Vitest, Jest) report one target per file in the precomputed
 * map, while their reports list individual test cases; outcomes for the same file target are
 * aggregated conservatively (any failure keeps the target failed, a skip never becomes a pass).
 * Per-test adapters match by canonical id, with a conservative unique-name/package fallback when
 * a parser reports a package id rather than the source path (Go).
 */

export interface ResultTarget {
  readonly testId: string;
  readonly adapterId?: string;
  readonly file: string;
  readonly name: string;
  readonly symbol?: string | null;
  readonly kind: TestKind;
  readonly granularity?: TestGranularity;
  readonly dependencyDigest?: string;
  readonly dependencies?: readonly FileDigestEntry[];
}

export interface ResultTestNameHint {
  readonly file: string;
  readonly name: string;
}

export interface ResultMappingOptions {
  readonly root?: string;
  /** Expected test names for this run; only used when the inventory is complete/reliable. */
  readonly expectedTestNames?: readonly ResultTestNameHint[];
  readonly expectedTestNamesComplete?: boolean;
}

function normalizeHintName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

export interface MappedTargetTests {
  readonly target: ResultTarget;
  readonly tests: readonly ParsedTestRecord[];
}

export interface MappedParseResult {
  readonly mapped: readonly MappedTargetTests[];
  readonly unmapped: readonly ParsedTestRecord[];
}

function parsedAdapterId(test: ParsedTestRecord): string | undefined {
  const index = test.id.indexOf("|");
  return index > 0 ? test.id.slice(0, index) : undefined;
}

function readGoModule(root: string | undefined): string | undefined {
  if (root === undefined) return undefined;
  try {
    const text = readFileSync(join(root, "go.mod"), "utf8");
    const match = /^\s*module\s+(\S+)/m.exec(text);
    return match?.[1];
  } catch {
    return undefined;
  }
}

function goPackageImportPath(file: string, module: string): string {
  const dir = posix.dirname(file);
  return dir === "." || dir === "" ? module : `${module}/${dir}`;
}

export function mapParsedTestsToTargets(
  parsedTests: readonly ParsedTestRecord[],
  targets: readonly ResultTarget[],
  options: ResultMappingOptions = {},
): MappedParseResult {
  const exactById = new Map<string, ResultTarget>();
  const fileLevelByFile = new Map<string, ResultTarget[]>();
  const byName = new Map<string, ResultTarget[]>();
  for (const target of targets) {
    exactById.set(target.testId, target);
    const list = byName.get(target.name) ?? [];
    list.push(target);
    byName.set(target.name, list);
    if (target.granularity === "file" && target.name === target.file) {
      const files = fileLevelByFile.get(target.file) ?? [];
      files.push(target);
      fileLevelByFile.set(target.file, files);
    }
  }
  const goModule = readGoModule(options.root);
  const groups = new Map<string, { target: ResultTarget; tests: ParsedTestRecord[] }>();
  const unmapped: ParsedTestRecord[] = [];

  const add = (target: ResultTarget, test: ParsedTestRecord): void => {
    const existing = groups.get(target.testId);
    if (existing === undefined) groups.set(target.testId, { target, tests: [test] });
    else existing.tests.push(test);
  };

  for (const test of parsedTests) {
    const adapter = parsedAdapterId(test);
    const exact = exactById.get(test.id);
    if (exact !== undefined) {
      add(exact, test);
      continue;
    }
    if (test.file === "unknown") {
      // Location-less synthetic TAP results can be attributed by unique expected test name when
      // the caller supplies a complete inventory for the run; ambiguity stays unmapped.
      if (options.expectedTestNames !== undefined && options.expectedTestNamesComplete !== false) {
        const normalized = normalizeHintName(test.name);
        const candidateFiles = new Set(
          options.expectedTestNames
            .filter((hint) => normalizeHintName(hint.name) === normalized)
            .map((hint) => hint.file),
        );
        if (candidateFiles.size === 1) {
          const candidateFile = [...candidateFiles][0] as string;
          const namedFileTargets = (fileLevelByFile.get(candidateFile) ?? []).filter(
            (target) => adapter === undefined || target.adapterId === undefined || target.adapterId === adapter,
          );
          if (namedFileTargets.length === 1) {
            add(namedFileTargets[0] as ResultTarget, test);
            continue;
          }
        }
      }
      // A file-level runner (Node TAP) omits locations for plain runs. Only an unambiguous
      // single file-level target for that adapter can receive the result; several targets stay
      // unmapped so a parse gap cannot be attributed to the wrong file.
      const unknownCandidates = targets.filter(
        (target) =>
          target.granularity === "file" &&
          (adapter === undefined || target.adapterId === undefined || target.adapterId === adapter),
      );
      if (unknownCandidates.length === 1) {
        add(unknownCandidates[0] as ResultTarget, test);
        continue;
      }
    }
    if (test.file !== "unknown") {
      const fileTargets = (fileLevelByFile.get(test.file) ?? []).filter(
        (target) => adapter === undefined || target.adapterId === undefined || target.adapterId === adapter,
      );
      if (fileTargets.length === 1) {
        add(fileTargets[0] as ResultTarget, test);
        continue;
      }
    }
    if (adapter === "go" && test.package !== undefined && goModule !== undefined) {
      const packageMatches = targets.filter(
        (target) =>
          target.name === test.name &&
          (target.adapterId === undefined || target.adapterId === "go") &&
          goPackageImportPath(target.file, goModule) === test.package,
      );
      if (packageMatches.length === 1) {
        add(packageMatches[0] as ResultTarget, test);
        continue;
      }
    }
    const named = (byName.get(test.name) ?? []).filter(
      (target) => adapter === undefined || target.adapterId === undefined || target.adapterId === adapter,
    );
    if (named.length === 1) {
      add(named[0] as ResultTarget, test);
      continue;
    }
    unmapped.push(test);
  }

  const mapped: MappedTargetTests[] = [];
  for (const target of targets) {
    const group = groups.get(target.testId);
    if (group !== undefined) mapped.push({ target, tests: group.tests });
  }
  return { mapped, unmapped };
}

export function aggregateParsedOutcomes(
  tests: readonly ParsedTestRecord[],
): { readonly outcome: TestOutcome; readonly durationMs: number } {
  let durationMs = 0;
  const outcomes: TestOutcome[] = [];
  for (const test of tests) {
    outcomes.push(isTestOutcome(test.outcome) ? test.outcome : "error");
    durationMs += Number.isFinite(test.durationMs) ? Math.max(0, Math.round(test.durationMs)) : 0;
  }
  let outcome: TestOutcome;
  if (outcomes.includes("fail")) outcome = "fail";
  else if (outcomes.includes("error")) outcome = "error";
  else if (outcomes.includes("flaky")) outcome = "flaky";
  else if (outcomes.includes("skip")) outcome = "skip";
  else outcome = outcomes.length > 0 ? "pass" : "error";
  return { outcome, durationMs: Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, durationMs)) };
}

export function safeTestFileDigest(root: string, file: string): { digest: string; path: string; validPath: boolean } {
  const confined = confineWorkspacePath(root, file);
  if (confined.status === "accepted") {
    try {
      return { digest: digestFile(confined.absolutePath), path: confined.relativePath, validPath: true };
    } catch {
      return { digest: digestContent(`missing-test-file:${confined.relativePath}`), path: confined.relativePath, validPath: false };
    }
  }
  return { digest: digestContent(`invalid-test-path:${file}`), path: "unknown", validPath: false };
}

function fallbackDependencyDigest(file: string, digest: string, validPath: boolean): string {
  if (!validPath || file === "unknown") {
    return digestFileSet([]);
  }
  try {
    return digestFileSet([{ path: file, contentHash: digest }]);
  } catch {
    return digestFileSet([]);
  }
}

export function buildResultInputsForTargets(
  root: string,
  parsedTests: readonly ParsedTestRecord[],
  targets: readonly ResultTarget[],
  options: ResultMappingOptions = {},
): {
  readonly inputs: readonly TestResultInput[];
  readonly mappedTargetIds: readonly string[];
  readonly mappedParsedCount: number;
  readonly unmapped: readonly ParsedTestRecord[];
} {
  const { mapped, unmapped } = mapParsedTestsToTargets(parsedTests, targets, options);
  const inputs: TestResultInput[] = [];
  const mappedTargetIds: string[] = [];
  for (const group of mapped) {
    const target = group.target;
    const safe = safeTestFileDigest(root, target.file);
    const dependencyDigest =
      target.dependencyDigest ?? fallbackDependencyDigest(safe.path, safe.digest, safe.validPath);
    const aggregated = aggregateParsedOutcomes(group.tests);
    mappedTargetIds.push(target.testId);
    inputs.push({
      testId: target.testId,
      file: safe.path,
      name: target.name,
      ...(typeof target.symbol === "string" ? { symbol: target.symbol } : {}),
      kind: isTestKind(target.kind) ? target.kind : "unknown",
      outcome: aggregated.outcome,
      durationMs: aggregated.durationMs,
      testFileDigest: safe.digest,
      dependencyDigest,
      ...(target.dependencies === undefined ? {} : { dependencies: [...target.dependencies] }),
    });
  }
  for (const test of unmapped) {
    const safe = safeTestFileDigest(root, test.file);
    const kind: TestKind = isTestKind(test.kind) ? test.kind : "unknown";
    const outcome: TestOutcome = isTestOutcome(test.outcome) ? test.outcome : "error";
    inputs.push({
      testId: test.id.length > 0 ? test.id : `autotest|${safe.path}|${test.name}`,
      file: safe.path,
      name: test.name.length > 0 ? test.name : "test",
      ...(test.symbol === undefined ? {} : { symbol: test.symbol }),
      kind,
      outcome,
      durationMs: Math.max(0, Math.round(Number.isFinite(test.durationMs) ? test.durationMs : 0)),
      testFileDigest: safe.digest,
      dependencyDigest: fallbackDependencyDigest(safe.path, safe.digest, safe.validPath),
    });
  }
  return {
    inputs,
    mappedTargetIds,
    mappedParsedCount: mapped.reduce((total, group) => total + group.tests.length, 0),
    unmapped,
  };
}
