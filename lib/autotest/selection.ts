import { posix } from "node:path";

import { createDefaultAdapters } from "./adapters/index.ts";
import type { Adapter, ArgvPlan, TestRef, TestSelection } from "./adapters/types.ts";
import { detectAvailableAdapters, enumerateAdapters, type EnumeratedAdapters } from "./analysis.ts";
import { isRustDoctestName } from "./adapters/rust.ts";
import { queryAffectedTests, type AffectedTestsResult } from "./graph/map.ts";
import { isGlobalGap } from "./graph/gaps.ts";
import type { SelectionCompleteness, SelectionGap, SelectionReason } from "./graph/types.ts";
import { confineWorkspacePath } from "./paths.ts";
import type { AutotestStore, StoreResult, WorkspaceRef } from "./store.ts";
import type { TestGranularity, TestKind } from "./types.ts";

/** Selection reach around changed files; `transitive` is the historical full closure. */
export type SelectionScope = "transitive" | "direct" | "depth1" | "depth2";

/** Reverse-edge hops allowed from a changed file to a test file for each narrowed scope. */
const SCOPE_MAX_HOPS: Readonly<Record<Exclude<SelectionScope, "transitive">, number>> = {
  direct: 1,
  depth1: 2,
  depth2: 3,
};

export interface SelectTestsOptions {
  readonly store: AutotestStore;
  readonly adapters?: readonly Adapter[];
  /** Already-detected active adapters shared by the hook pass. */
  readonly detectedAdapters?: readonly Adapter[];
  /** Already-enumerated tests/gaps shared by the hook pass. */
  readonly enumerated?: EnumeratedAdapters;
  readonly envFingerprint?: string;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly maxTests?: number;
  readonly fullSuite?: boolean;
  readonly scope?: SelectionScope;
  readonly signal?: AbortSignal;
}

export interface SelectionTarget {
  readonly testId: string;
  readonly id: string;
  readonly adapterId: string;
  readonly adapter: string;
  readonly file: string;
  readonly name: string;
  readonly symbol?: string | null;
  readonly kind: TestKind;
  readonly granularity: TestGranularity;
  /** True when the map closure is uncertain/local-gap; never recycled. */
  readonly uncertain?: boolean;
}

export interface AdapterSelectionFilter {
  readonly adapterId: string;
  readonly selection: TestSelection;
}

export interface SelectionResult {
  readonly adapterId: string | null;
  readonly targets: readonly SelectionTarget[];
  readonly wholeSuite: boolean;
  readonly filtered: boolean;
  readonly reasons: readonly SelectionReason[];
  readonly completeness: SelectionCompleteness;
  readonly gaps: readonly SelectionGap[];
  readonly status: "selected" | "degraded" | "unavailable";
  readonly truncated: boolean;
  readonly durationMs: number;
  readonly filters: readonly AdapterSelectionFilter[];
  readonly argvPlans: readonly ArgvPlan[];
  /** Policy scope applied to this selection; `transitive` is the default full closure. */
  readonly scope: SelectionScope;
  /** True only for a bounded, filtered selection where clean closures may recycle. */
  readonly recycleEligible: boolean;
}

interface Enumerated {
  readonly refs: readonly TestRef[];
  readonly gaps: readonly SelectionGap[];
}

function normalizeChanged(root: string, files: readonly string[]): string[] {
  const result: string[] = [];
  for (const file of files) {
    const confined = confineWorkspacePath(root, file);
    if (confined.status === "accepted") result.push(confined.relativePath);
  }
  return [...new Set(result)].sort((left, right) => left.localeCompare(right));
}

function dedupeReasons(reasons: readonly SelectionReason[]): SelectionReason[] {
  const map = new Map<string, SelectionReason>();
  for (const reason of reasons) {
    const key = `${reason.code}\u0000${reason.detail}`;
    if (!map.has(key)) map.set(key, reason);
  }
  return [...map.values()];
}

function dedupeGaps(gaps: readonly SelectionGap[]): SelectionGap[] {
  const map = new Map<string, SelectionGap>();
  for (const gap of gaps) {
    const key = `${gap.code}\u0000${gap.file ?? ""}\u0000${gap.detail}`;
    if (!map.has(key)) map.set(key, gap);
  }
  return [...map.values()];
}

function toSelectionTarget(ref: TestRef, uncertain = false): SelectionTarget {
  return {
    testId: ref.id,
    id: ref.id,
    adapterId: ref.adapter,
    adapter: ref.adapter,
    file: ref.file,
    name: ref.name,
    ...(ref.symbol === undefined ? {} : { symbol: ref.symbol }),
    kind: ref.kind,
    granularity: ref.granularity,
    uncertain,
  };
}

function goPackage(file: string): string {
  const dir = posix.dirname(file);
  return dir === "." ? "." : `./${dir}`;
}

export interface TargetArgvPlan {
  readonly adapterId: string;
  readonly adapter: Adapter;
  readonly selection: TestSelection;
  readonly plan: ArgvPlan;
}

export interface BuildTargetArgvPlansOptions {
  readonly fullSuite?: boolean;
}

/**
 * Builds deterministic adapter argv plans for an explicit target list. Shared by the selection
 * engine and the hook executor so both invoke a runner with the same argv and ordering.
 */
export function buildTargetArgvPlans(
  root: string,
  targets: readonly SelectionTarget[],
  adapters: readonly Adapter[],
  options: BuildTargetArgvPlansOptions = {},
): TargetArgvPlan[] {
  const byAdapter = new Map<string, SelectionTarget[]>();
  for (const target of targets) {
    const list = byAdapter.get(target.adapterId) ?? [];
    list.push(target);
    byAdapter.set(target.adapterId, list);
  }
  const result: TargetArgvPlan[] = [];
  for (const [adapterId, list] of [...byAdapter.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const adapter = adapters.find((candidate) => candidate.id === adapterId);
    if (adapter === undefined) continue;
    if (adapterId === "rust" && options.fullSuite === true) {
      const selection: TestSelection = { root, fullSuite: true };
      try {
        result.push({ adapterId, adapter, selection, plan: adapter.argv(selection) });
      } catch {
        // A runner that cannot build argv is reported by the callback's fallback path.
      }
      continue;
    }
    if (adapterId === "rust") {
      const groups = [
        list.filter((target) => !isRustDoctestName(target.name)),
        list.filter((target) => isRustDoctestName(target.name)),
      ];
      for (const group of groups) {
        if (group.length === 0) continue;
        const files = [...new Set(group.map((target) => target.file))].sort((left, right) => left.localeCompare(right));
        const names = [...new Set(group.map((target) => target.name))].sort((left, right) => left.localeCompare(right));
        const selection: TestSelection = { root, files, names };
        try {
          result.push({ adapterId, adapter, selection, plan: adapter.argv(selection) });
        } catch {
          // A runner that cannot build argv is reported by the callback's fallback path.
        }
      }
      continue;
    }
    const files = [...new Set(list.map((target) => target.file))].sort((left, right) => left.localeCompare(right));
    const names = [...new Set(list.map((target) => target.name))].sort((left, right) => left.localeCompare(right));
    let selection: TestSelection;
    if (adapterId === "go") {
      const packages = [...new Set(files.map(goPackage))].sort((left, right) => left.localeCompare(right));
      // `go test -json` reports package import paths, never source file paths; keep file
      // selectors out of the plan selection so they are not misread as unmatched filters.
      selection = { root, packages, names };
    } else {
      selection = { root, files };
    }
    try {
      result.push({ adapterId, adapter, selection, plan: adapter.argv(selection) });
    } catch {
      // A runner that cannot build argv is reported by the callback's fallback path.
    }
  }
  return result;
}

function buildArgvPlans(
  root: string,
  targets: readonly SelectionTarget[],
  adapters: readonly Adapter[],
  fullSuite = false,
): { readonly filters: AdapterSelectionFilter[]; readonly argvPlans: ArgvPlan[] } {
  const plans = buildTargetArgvPlans(root, targets, adapters, fullSuite ? { fullSuite: true } : {});
  return {
    filters: plans.map((entry) => ({ adapterId: entry.adapterId, selection: entry.selection })),
    argvPlans: plans.map((entry) => entry.plan),
  };
}

function adapterIdOf(adapters: readonly Adapter[]): string | null {
  if (adapters.length === 0) return null;
  return adapters.map((adapter) => adapter.id).sort((left, right) => left.localeCompare(right)).join(",");
}

function applyBounds(
  refs: readonly TestRef[],
  maxTests: number,
  reasons: readonly SelectionReason[],
  completeness: SelectionCompleteness,
): { readonly refs: readonly TestRef[]; readonly truncated: boolean; readonly reasons: readonly SelectionReason[]; readonly completeness: SelectionCompleteness } {
  if (refs.length <= maxTests) {
    return { refs, truncated: false, reasons, completeness };
  }
  return {
    refs: refs.slice(0, maxTests),
    truncated: true,
    reasons: [
      ...reasons,
      { code: "max-tests-bound", detail: `selection exceeded the ${maxTests} test bound and was truncated` },
    ],
    completeness: completeness === "complete" ? "partial" : completeness,
  };
}

function fallbackResult(input: {
  readonly root: string;
  readonly adapters: readonly Adapter[];
  readonly allRefs: readonly TestRef[];
  readonly normalizedChanged: readonly string[];
  readonly reasonCode: string;
  readonly detail: string;
  readonly maxTests: number;
  readonly durationMs: number;
  readonly scope: SelectionScope;
  readonly completeness?: SelectionCompleteness;
}): SelectionResult {
  const changedSet = new Set(input.normalizedChanged);
  const changedTestRefs = input.allRefs.filter((ref) => changedSet.has(ref.file));
  const wholeSuite = changedTestRefs.length === 0;
  const rawTargets = wholeSuite ? input.allRefs : changedTestRefs;
  const bounded = applyBounds(rawTargets, input.maxTests, [], input.completeness ?? "partial");
  const targets = bounded.refs.map((ref) => toSelectionTarget(ref));
  const { filters, argvPlans } = buildArgvPlans(input.root, targets, input.adapters, wholeSuite);
  return {
    adapterId: adapterIdOf(input.adapters),
    targets,
    wholeSuite,
    filtered: !wholeSuite,
    reasons: [
      { code: input.reasonCode, detail: input.detail },
      ...bounded.reasons,
    ],
    completeness: bounded.completeness,
    gaps: [{ code: input.reasonCode, detail: input.detail }],
    status: "degraded",
    truncated: bounded.truncated,
    durationMs: input.durationMs,
    filters,
    argvPlans,
    scope: input.scope,
    recycleEligible: false,
  };
}

/**
 * Selection engine: detects adapters, consults the precomputed indexed map via
 * one bounded query, applies conservative widening rules and builds argv-ready
 * filter targets. It never executes tests or spawns a runner.
 */
export function selectTests(
  workspace: WorkspaceRef,
  changedFiles: readonly string[],
  options: SelectTestsOptions,
): SelectionResult {
  const now = options.now ?? (() => Date.now());
  const start = now();
  const timeoutMs = options.timeoutMs ?? 500;
  const maxTests = options.maxTests ?? 200;
  const scope: SelectionScope = options.scope ?? "transitive";
  const elapsed = (): number => Math.max(0, now() - start);
  const root = workspace.root;
  const adaptersInput = options.adapters ?? createDefaultAdapters();
  const available =
    options.detectedAdapters !== undefined
      ? [...options.detectedAdapters].sort(
          (left, right) => left.id.localeCompare(right.id) || left.version.localeCompare(right.version),
        )
      : detectAvailableAdapters(root, adaptersInput);
  if (available.length === 0) {
    const detail = "no test runner adapter is available for this workspace";
    return {
      adapterId: null,
      targets: [],
      wholeSuite: true,
      filtered: false,
      reasons: [{ code: "no-adapter-detected", detail }],
      completeness: "unknown",
      gaps: [{ code: "no-adapter-detected", detail }],
      status: "unavailable",
      truncated: false,
      durationMs: elapsed(),
      filters: [],
      argvPlans: [],
      scope,
      recycleEligible: false,
    };
  }

  const normalizedChanged = normalizeChanged(root, changedFiles);
  let enumerated: Enumerated | undefined;
  const enumerate = (): Enumerated => {
    if (enumerated === undefined) {
      if (options.enumerated !== undefined) {
        const unique = new Map<string, TestRef>();
        for (const ref of options.enumerated.tests) {
          if (!unique.has(ref.id)) unique.set(ref.id, ref);
        }
        enumerated = {
          refs: [...unique.values()].sort(
            (left, right) =>
              left.adapter.localeCompare(right.adapter) ||
              left.file.localeCompare(right.file) ||
              left.name.localeCompare(right.name) ||
              left.id.localeCompare(right.id),
          ),
          gaps: options.enumerated.gaps.map((gap) => ({
            code: gap.code,
            detail: gap.detail,
            ...(gap.file === undefined ? {} : { file: gap.file }),
          })),
        };
      } else {
        const result = enumerateAdapters(root, available);
        enumerated = { refs: result.tests, gaps: [...result.gaps] };
      }
    }
    return enumerated;
  };

  if (options.fullSuite === true) {
    const current = enumerate();
    const reasons: SelectionReason[] = [
      { code: "explicit-full-suite", detail: "caller requested the explicit full suite" },
    ];
    let completeness: SelectionCompleteness = "complete";
    const globalEnumerationGaps = current.gaps.filter(isGlobalGap);
    if (globalEnumerationGaps.length > 0) {
      completeness = "partial";
      reasons.push({ code: "enumerate-incomplete", detail: globalEnumerationGaps.map((gap) => gap.detail).join("; ") });
    }
    const bounded = applyBounds(current.refs, maxTests, reasons, completeness);
    const targets = bounded.refs.map((ref) => toSelectionTarget(ref));
    const plans = buildArgvPlans(root, targets, available, true);
    return {
      adapterId: adapterIdOf(available),
      targets,
      wholeSuite: true,
      filtered: false,
      reasons: dedupeReasons(bounded.reasons),
      completeness: bounded.completeness,
      gaps: dedupeGaps(current.gaps),
      status: "selected",
      truncated: bounded.truncated,
      durationMs: elapsed(),
      filters: plans.filters,
      argvPlans: plans.argvPlans,
      scope,
      recycleEligible: false,
    };
  }

  const remaining = Math.max(0, timeoutMs - elapsed());
  let query: StoreResult<AffectedTestsResult>;
  if (remaining <= 0) {
    query = { status: "unavailable", reason: "query-timeout", detail: `selection budget ${timeoutMs}ms exhausted before map query` };
  } else {
    query = queryAffectedTests(workspace, changedFiles, {
      store: options.store,
      now,
      timeoutMs: remaining,
      maxTests,
      ...(options.envFingerprint === undefined ? {} : { envFingerprint: options.envFingerprint }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  }
  if (query.status !== "found") {
    const detail =
      query.status === "unavailable"
        ? `${query.reason}${query.detail === undefined ? "" : `: ${query.detail}`}`
        : `${query.status}: ${query.reason}`;
    const reasonCode =
      query.status === "unavailable" && query.reason === "query-aborted"
        ? "aborted-fallback"
        : query.status === "unavailable" && query.reason === "query-timeout"
          ? "timeout-fallback"
          : "error-fallback";
    const current = enumerate();
    return fallbackResult({
      root,
      adapters: available,
      allRefs: current.refs,
      normalizedChanged,
      reasonCode,
      detail,
      maxTests,
      durationMs: elapsed(),
      scope,
    });
  }

  const current = enumerate();
  const data = query.value;
  const reasons: SelectionReason[] = data.reasons.map((reason) => ({
    code: reason.code,
    detail: reason.detail,
    ...(reason.files === undefined ? {} : { files: reason.files }),
  }));
  const gaps: SelectionGap[] = data.gaps.map((gap) => ({
    code: gap.code,
    detail: gap.detail,
    ...(gap.file === undefined ? {} : { file: gap.file }),
  }));
  let wholeSuite = data.wholeSuite;
  let completeness = data.completeness;
  let truncated = data.truncated;
  const uncertainById = new Map(data.tests.map((test) => [test.testId, test.uncertain === true]));

  const globalEnumerationGaps = current.gaps.filter(isGlobalGap);
  if (globalEnumerationGaps.length > 0) {
    wholeSuite = true;
    if (completeness === "complete") completeness = "partial";
    reasons.push({
      code: "enumerate-incomplete",
      detail: "adapter enumeration reported workspace-level unknowns; widening to the whole suite",
    });
    gaps.push(...current.gaps);
  }

  let selectedRefs: TestRef[];
  if (wholeSuite) {
    selectedRefs = [...current.refs];
  } else {
    const matchedIds = new Set(data.tests.map((test) => test.testId));
    selectedRefs = current.refs.filter((ref) => matchedIds.has(ref.id));
    if (matchedIds.size > 0 && selectedRefs.length < matchedIds.size) {
      wholeSuite = true;
      completeness = "partial";
      reasons.push({
        code: "map-adapter-mismatch",
        detail: "map test ids do not match the current adapter enumeration; widening to the whole suite",
      });
      gaps.push({ code: "map-adapter-mismatch", detail: "map and adapter test inventories differ" });
      selectedRefs = [...current.refs];
    } else if (selectedRefs.length === 0) {
      wholeSuite = true;
      completeness = "unknown";
      reasons.push({ code: "no-matched-tests", detail: "no enumerated tests matched the map selection" });
      gaps.push({ code: "no-matched-tests", detail: "no enumerated tests matched changed files" });
      selectedRefs = [...current.refs];
    }
  }

  if (!wholeSuite) {
    if (selectedRefs.some((ref) => ref.kind === "e2e")) {
      wholeSuite = true;
      reasons.push({ code: "e2e-widening", detail: "e2e tests are never selected by symbol/file" });
      selectedRefs = [...current.refs];
    } else if (selectedRefs.some((ref) => ref.kind === "unknown")) {
      wholeSuite = true;
      reasons.push({ code: "unknown-test-kind", detail: "selected test kind is unknown; widening to the whole suite" });
      selectedRefs = [...current.refs];
    }
  }

  if (!wholeSuite && scope !== "transitive" && selectedRefs.length > 0) {
    // Narrow scope only filters clean matched tests; uncertain closures are always kept, and any
    // safety widening (e2e/unknown/config/global gaps) already set `wholeSuite` above.
    const maxHops = SCOPE_MAX_HOPS[scope];
    const reachable = new Set<string>();
    let frontier = [...normalizedChanged];
    const visited = new Set(frontier);
    let edgeReadFailed = false;
    for (let hop = 0; hop < maxHops && frontier.length > 0; hop += 1) {
      const edges = options.store.readTestMapEdges({ workspaceId: workspace.id, to: frontier });
      if (edges.status !== "found") {
        edgeReadFailed = true;
        break;
      }
      const next = new Set<string>();
      for (const edge of edges.value) {
        if (!visited.has(edge.from)) {
          visited.add(edge.from);
          next.add(edge.from);
          reachable.add(edge.from);
        }
      }
      frontier = [...next].sort((left, right) => left.localeCompare(right));
    }
    if (edgeReadFailed) {
      reasons.push({
        code: "scope-degraded",
        detail: `scope ${scope} could not read map edges; keeping the transitive selection`,
      });
    } else {
      const before = selectedRefs.length;
      selectedRefs = selectedRefs.filter(
        (ref) => uncertainById.get(ref.id) === true || reachable.has(ref.file),
      );
      if (selectedRefs.length < before) {
        reasons.push({
          code: "scope-filtered",
          detail: `scope ${scope} kept ${String(selectedRefs.length)} of ${String(before)} matched test(s)`,
        });
      }
    }
  }

  if (now() > start + Math.max(0, timeoutMs)) {
    return fallbackResult({
      root,
      adapters: available,
      allRefs: current.refs,
      normalizedChanged,
      reasonCode: "timeout-fallback",
      detail: `selection exceeded the ${timeoutMs}ms hard timeout during post-query processing`,
      maxTests,
      durationMs: elapsed(),
      scope,
    });
  }

  const bounded = applyBounds(selectedRefs, maxTests, dedupeReasons(reasons), completeness);
  const finalRefs = bounded.refs;
  const targets = finalRefs.map((ref) => toSelectionTarget(ref, uncertainById.get(ref.id) === true));
  const plans = buildArgvPlans(root, targets, available, wholeSuite);
  const finalTruncated = truncated || bounded.truncated;
  return {
    adapterId: adapterIdOf(available),
    targets,
    wholeSuite,
    filtered: !wholeSuite,
    reasons: dedupeReasons(bounded.reasons),
    completeness: bounded.completeness,
    gaps: dedupeGaps(gaps),
    status: "selected",
    truncated: finalTruncated,
    durationMs: elapsed(),
    filters: plans.filters,
    argvPlans: plans.argvPlans,
    scope,
    recycleEligible: !wholeSuite && !finalTruncated,
  };
}
