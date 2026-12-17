import { posix } from "node:path";

import { walkWorkspaceFiles } from "../adapters/fs.ts";
import type { Adapter, TestRef } from "../adapters/types.ts";
import {
  collectAdapterFingerprintInputs,
  detectAvailableAdapters,
  enumerateAdapters,
} from "../analysis.ts";
import { digestContent, digestFileSet, type FileDigestEntry } from "../fingerprints.ts";
import { confineWorkspacePath } from "../paths.ts";
import type { AutotestStore, StoreResult, WorkspaceRef } from "../store.ts";
import { languageForFile, normalizeRelativePath, uniqueSorted, WorkspaceView } from "./context.ts";
import { extractFileFromView } from "./extract.ts";
import {
  CLOSURE_GAP_CODES,
  isGlobalGap,
  isLocalGap,
  RESOLUTION_GAP_CODES,
} from "./gaps.ts";
import type {
  FileDependencyResult,
  GraphGap,
  MapFingerprintInput,
  TestMapFileRecord,
  TestMapGapRecord,
  TestMapIncrementalInput,
  TestMapMetadata,
  TestMapTestRecord,
  TestMapTestRef,
} from "./types.ts";

export const GRAPH_EXTRACTOR_VERSION = "1.2.0";

const DEFAULT_MAX_DEPTH = 4;
const DEFAULT_MAX_DEPENDENCIES_PER_TEST = 200;
const DEFAULT_MAX_FILES = 5_000;
const DEFAULT_MAX_FILE_BYTES = 1_000_000;

const GLOBAL_REBUILD_FILES = new Set([
  "tsconfig.json",
  "go.mod",
  "go.sum",
  "go.work",
  "go.work.sum",
  "Cargo.toml",
  "Cargo.lock",
]);

export interface EnsureTestMapOptions {
  readonly store: AutotestStore;
  readonly changedFiles?: readonly string[];
  readonly forceRebuild?: boolean;
  readonly envFingerprint?: string;
  readonly now?: () => number;
  readonly maxDepth?: number;
  readonly maxDependenciesPerTest?: number;
  readonly maxFiles?: number;
  readonly maxFileBytes?: number;
  /** Optional bound on the synchronous map build/update; expiry returns unavailable. */
  readonly timeoutMs?: number;
  /** Already-detected active adapters shared by the hook pass. */
  readonly detectedAdapters?: readonly Adapter[];
  /** Already-enumerated tests/gaps shared by the hook pass. */
  readonly enumerated?: { readonly tests: readonly TestRef[]; readonly gaps: readonly GraphGap[] };
  /** Already-hashed adapter fingerprint inputs shared by the hook pass. */
  readonly fingerprintInputs?: readonly MapFingerprintInput[];
}

export interface TestMapBuildReport {
  readonly mode: "full" | "incremental";
  readonly reason: string;
  readonly extractedFiles: readonly string[];
  readonly reusedFiles: number;
  readonly tests: number;
  readonly gaps: readonly GraphGap[];
  readonly metadata: TestMapMetadata;
  readonly rowsTouched?: {
    readonly files: number;
    readonly edges: number;
    readonly gaps: number;
    readonly tests: number;
    readonly dependencies: number;
  };
}

export interface QueryAffectedTestsOptions {
  readonly store: AutotestStore;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly maxTests?: number;
  readonly envFingerprint?: string;
  readonly signal?: AbortSignal;
}

export interface AffectedTestsResult {
  readonly changedFiles: readonly string[];
  readonly tests: readonly TestMapTestRef[];
  readonly matchedFileCount?: number;
  readonly wholeSuite: boolean;
  readonly filtered: boolean;
  readonly reasons: readonly { readonly code: string; readonly detail: string; readonly files?: readonly string[] }[];
  readonly gaps: readonly GraphGap[];
  readonly completeness: "complete" | "partial" | "unknown";
  readonly metadata?: TestMapMetadata;
  readonly totalTests: number;
  readonly truncated: boolean;
  readonly queryMs: number;
  readonly uncertainCount?: number;
}

interface BuildState {
  readonly files: Map<string, TestMapFileRecord>;
  readonly edges: Map<string, Set<string>>;
  readonly perFileGaps: Map<string, TestMapGapRecord[]>;
  readonly allGaps: Map<string, GraphGap>;
}

function emptyState(): BuildState {
  return {
    files: new Map(),
    edges: new Map(),
    perFileGaps: new Map(),
    allGaps: new Map(),
  };
}

function gapKey(gap: Pick<GraphGap, "code" | "detail" | "file">): string {
  return `${gap.file ?? ""}\u0000${gap.code}\u0000${gap.detail}`;
}

function addAllGap(state: BuildState, gap: GraphGap): void {
  const key = gapKey(gap);
  if (!state.allGaps.has(key)) state.allGaps.set(key, gap);
}

function addPerFileGap(state: BuildState, file: string, gap: GraphGap): void {
  const list = state.perFileGaps.get(file) ?? [];
  const exists = list.some((entry) => entry.code === gap.code && entry.detail === gap.detail);
  if (!exists) list.push({ file, code: gap.code, detail: gap.detail });
  state.perFileGaps.set(file, list);
  addAllGap(state, { ...gap, file });
}

function ensureFileRecord(state: BuildState, view: WorkspaceView, path: string): TestMapFileRecord | undefined {
  const existing = state.files.get(path);
  if (existing !== undefined) return existing;
  const hash = view.digest(path);
  if (hash === undefined) return undefined;
  const language = languageForFile(path);
  const record: TestMapFileRecord = {
    path,
    language: language === "unknown" ? "asset" : language,
    contentHash: hash,
    supported: true,
    inGraph: true,
  };
  state.files.set(path, record);
  return record;
}

function addFileDependencies(
  state: BuildState,
  view: WorkspaceView,
  file: string,
  extracted: FileDependencyResult,
): void {
  const hash = view.digest(file) ?? digestContent("");
  const language = languageForFile(file);
  state.files.set(file, {
    path: file,
    language: language === "unknown" ? "asset" : language,
    contentHash: hash,
    supported: extracted.supported,
    inGraph: true,
  });
  const edgeSet = new Set<string>();
  for (const dependency of extracted.dependencies) {
    if (dependency === file) {
      edgeSet.add(dependency);
      continue;
    }
    if (!view.hasFile(dependency)) continue;
    ensureFileRecord(state, view, dependency);
    edgeSet.add(dependency);
  }
  state.edges.set(file, edgeSet);
  for (const gap of extracted.gaps) {
    const gapFile = gap.file ?? file;
    addPerFileGap(state, gapFile, gap);
  }
}

function finalizeDependencyFiles(state: BuildState, view: WorkspaceView): void {
  for (const [from, targets] of state.edges) {
    const filtered = new Set<string>();
    for (const target of targets) {
      if (state.files.has(target)) {
        filtered.add(target);
        continue;
      }
      const record = ensureFileRecord(state, view, target);
      if (record !== undefined) {
        filtered.add(target);
      } else {
        const gap: GraphGap = {
          code: "missing-dependency",
          file: from,
          detail: `dependency ${target} could not be read`,
        };
        addPerFileGap(state, from, gap);
      }
    }
    state.edges.set(from, filtered);
  }
}

interface ClosureResult {
  readonly dependencies: readonly FileDigestEntry[];
  readonly dependencyDigest: string;
  readonly uncertainty: readonly TestMapGapRecord[];
  readonly closureGaps: readonly TestMapGapRecord[];
}

function computeTestClosure(
  state: BuildState,
  view: WorkspaceView,
  testRef: TestMapTestRef,
  maxDepth: number,
  maxDependenciesPerTest: number,
): ClosureResult {
  const testFile = testRef.file;
  const closureGaps: TestMapGapRecord[] = [];
  const addClosureGap = (gap: GraphGap): void => {
    const record: TestMapGapRecord = { file: gap.file ?? testFile, code: gap.code, detail: gap.detail };
    if (!closureGaps.some((entry) => entry.file === record.file && entry.code === record.code && entry.detail === record.detail)) {
      closureGaps.push(record);
    }
    addAllGap(state, { file: record.file, code: record.code, detail: record.detail });
  };
  if (!state.files.has(testFile)) {
    ensureFileRecord(state, view, testFile);
  }
  if (!state.files.has(testFile)) {
    addClosureGap({
      code: "test-file-missing",
      file: testFile,
      detail: `${testRef.testId} file is not part of the static map`,
    });
  }
  const queue: Array<{ file: string; depth: number }> = [{ file: testFile, depth: 0 }];
  const visited = new Map<string, number>([[testFile, 0]]);
  let depthExceeded = false;
  while (queue.length > 0) {
    const current = queue.shift() as { file: string; depth: number };
    const neighbors = [...(state.edges.get(current.file) ?? [])].sort((left, right) => left.localeCompare(right));
    if (current.depth >= maxDepth) {
      if (neighbors.some((neighbor) => !visited.has(neighbor))) depthExceeded = true;
      continue;
    }
    for (const neighbor of neighbors) {
      if (visited.has(neighbor)) continue;
      visited.set(neighbor, current.depth + 1);
      queue.push({ file: neighbor, depth: current.depth + 1 });
    }
  }
  if (depthExceeded) {
    addClosureGap({
      code: "max-depth-exceeded",
      file: testFile,
      detail: `${testRef.testId} dependency closure exceeded depth ${maxDepth}`,
    });
  }
  let paths = [...visited.keys()].sort((left, right) => left.localeCompare(right));
  if (paths.length > maxDependenciesPerTest) {
    addClosureGap({
      code: "max-dependencies-exceeded",
      file: testFile,
      detail: `${testRef.testId} dependency closure exceeded ${maxDependenciesPerTest} files`,
    });
    const withoutTest = paths.filter((path) => path !== testFile).slice(0, Math.max(0, maxDependenciesPerTest - 1));
    paths = [testFile, ...withoutTest].sort((left, right) => left.localeCompare(right));
  }
  const dependencies: FileDigestEntry[] = [];
  const uncertainty: TestMapGapRecord[] = [...closureGaps];
  for (const path of paths) {
    const record = state.files.get(path) ?? ensureFileRecord(state, view, path);
    if (record === undefined) {
      const detail = `dependency ${path} could not be hashed`;
      addClosureGap({ code: "missing-dependency", file: testFile, detail: `${testRef.testId} ${detail}` });
      continue;
    }
    dependencies.push({ path, contentHash: record.contentHash });
  }
  for (const path of visited.keys()) {
    for (const gap of state.perFileGaps.get(path) ?? []) {
      if (!isLocalGap(gap)) continue;
      if (!uncertainty.some((entry) => entry.file === gap.file && entry.code === gap.code && entry.detail === gap.detail)) {
        uncertainty.push(gap);
      }
    }
  }
  const unique = new Map<string, string>();
  for (const dependency of dependencies) unique.set(dependency.path, dependency.contentHash);
  const sortedDependencies = [...unique.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, contentHash]) => ({ path, contentHash }));
  return {
    dependencies: sortedDependencies,
    dependencyDigest: digestFileSet(sortedDependencies),
    uncertainty: uncertainty.sort(
      (left, right) =>
        left.file.localeCompare(right.file) || left.code.localeCompare(right.code) || left.detail.localeCompare(right.detail),
    ),
    closureGaps: closureGaps.sort(
      (left, right) =>
        left.file.localeCompare(right.file) || left.code.localeCompare(right.code) || left.detail.localeCompare(right.detail),
    ),
  };
}

function adapterSetString(adapters: readonly Adapter[]): string {
  if (adapters.length === 0) return "none";
  return adapters
    .map((adapter) => `${adapter.id}@${adapter.version}`)
    .sort((left, right) => left.localeCompare(right))
    .join(",");
}

function computeMapFingerprint(input: {
  readonly graphVersion: string;
  readonly adapterSet: string;
  readonly envFingerprint?: string;
  readonly maxDepth: number;
  readonly maxDependenciesPerTest: number;
  readonly fingerprintInputs: readonly MapFingerprintInput[];
}): string {
  return digestContent(
    JSON.stringify({
      graphVersion: input.graphVersion,
      adapterSet: input.adapterSet,
      envFingerprint: input.envFingerprint ?? null,
      maxDepth: input.maxDepth,
      maxDependenciesPerTest: input.maxDependenciesPerTest,
      fingerprintInputs: input.fingerprintInputs
        .map((entry) => ({ path: entry.path, role: entry.role, contentHash: entry.contentHash }))
        .sort((left, right) => left.path.localeCompare(right.path)),
    }),
  );
}

function normalizeChangedPaths(
  root: string,
  files: readonly string[] | undefined,
): { readonly normalized: readonly string[]; readonly invalid: readonly string[] } {
  if (files === undefined) return { normalized: [], invalid: [] };
  const normalized: string[] = [];
  const invalid: string[] = [];
  for (const file of files) {
    const confined = confineWorkspacePath(root, file);
    if (confined.status === "accepted") normalized.push(confined.relativePath);
    else invalid.push(file);
  }
  return {
    normalized: uniqueSorted(normalized),
    invalid,
  };
}

function normalizeTestRefs(rawRefs: readonly TestRef[]): TestRef[] {
  const tests: TestRef[] = [];
  for (const ref of rawRefs) {
    const file = normalizeRelativePath(ref.file);
    if (file === undefined) continue;
    tests.push({ ...ref, file });
  }
  return tests.sort(
    (left, right) =>
      (left.adapter ?? "").localeCompare(right.adapter ?? "") ||
      left.file.localeCompare(right.file) ||
      left.name.localeCompare(right.name) ||
      left.id.localeCompare(right.id),
  );
}

function buildTests(
  state: BuildState,
  view: WorkspaceView,
  refs: readonly TestRef[],
  maxDepth: number,
  maxDependenciesPerTest: number,
): Map<string, TestMapTestRecord> {
  const tests = new Map<string, TestMapTestRecord>();
  for (const ref of refs) {
    const file = normalizeRelativePath(ref.file);
    if (file === undefined) {
      addAllGap(state, {
        code: "test-file-missing",
        detail: `${ref.id} has an invalid file path`,
      });
      continue;
    }
    const adapterId = ref.adapter.length > 0 ? ref.adapter : "unknown";
    const testRef: TestMapTestRef = {
      testId: ref.id,
      adapterId,
      file,
      name: ref.name,
      ...(ref.symbol === undefined ? {} : { symbol: ref.symbol }),
      kind: ref.kind,
      granularity: ref.granularity,
    };
    const closure = computeTestClosure(state, view, testRef, maxDepth, maxDependenciesPerTest);
    tests.set(testRef.testId, {
      ...testRef,
      dependencyDigest: closure.dependencyDigest,
      dependencies: closure.dependencies,
      uncertain: closure.uncertainty.length > 0,
      uncertainty: closure.uncertainty,
    });
  }
  return tests;
}

function flattenPerFileGaps(state: BuildState): TestMapGapRecord[] {
  const result: TestMapGapRecord[] = [];
  for (const [, gaps] of [...state.perFileGaps.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    result.push(...gaps);
  }
  return result.sort(
    (left, right) =>
      left.file.localeCompare(right.file) || left.code.localeCompare(right.code) || left.detail.localeCompare(right.detail),
  );
}

function stateAllGaps(state: BuildState): GraphGap[] {
  return [...state.allGaps.values()].sort(
    (left, right) =>
      (left.file ?? "").localeCompare(right.file ?? "") ||
      left.code.localeCompare(right.code) ||
      left.detail.localeCompare(right.detail),
  );
}

function sortGaps(gaps: Iterable<GraphGap>): GraphGap[] {
  return [...gaps].sort(
    (left, right) =>
      (left.file ?? "").localeCompare(right.file ?? "") ||
      left.code.localeCompare(right.code) ||
      left.detail.localeCompare(right.detail),
  );
}

function writeSnapshot(
  store: AutotestStore,
  workspace: WorkspaceRef,
  metadata: Omit<TestMapMetadata, "workspaceId">,
  state: BuildState,
  tests: Map<string, TestMapTestRecord>,
): StoreResult<null> {
  const written = store.writeTestMap({
    workspace,
    metadata,
    files: [...state.files.values()].sort((left, right) => left.path.localeCompare(right.path)),
    edges: [...state.edges.entries()]
      .flatMap(([from, targets]) => [...targets].map((to) => ({ from, to })))
      .sort((left, right) => left.from.localeCompare(right.from) || left.to.localeCompare(right.to)),
    gaps: flattenPerFileGaps(state),
    tests: [...tests.values()].sort(
      (left, right) =>
        left.adapterId.localeCompare(right.adapterId) ||
        left.file.localeCompare(right.file) ||
        left.name.localeCompare(right.name) ||
        left.testId.localeCompare(right.testId),
    ),
  });
  if (written.status !== "found") return written;
  return { status: "found", value: null };
}

interface ClosureContext {
  readonly store: AutotestStore;
  readonly workspaceId: string;
  readonly pendingFiles: Map<string, TestMapFileRecord>;
  readonly deletedFiles: ReadonlySet<string>;
  readonly pendingEdges: Map<string, readonly string[]>;
  pendingGaps: Map<string, readonly TestMapGapRecord[]>;
  readonly fileCache: Map<string, TestMapFileRecord | undefined>;
  readonly edgesCache: Map<string, readonly string[]>;
  readonly gapsCache: Map<string, readonly TestMapGapRecord[]>;
}

function contextFile(context: ClosureContext, path: string): TestMapFileRecord | undefined {
  if (context.deletedFiles.has(path)) return undefined;
  const pending = context.pendingFiles.get(path);
  if (pending !== undefined) return pending;
  if (context.fileCache.has(path)) return context.fileCache.get(path);
  const result = context.store.readTestMapFiles({ workspaceId: context.workspaceId, paths: [path] });
  const record = result.status === "found" ? result.value[0] : undefined;
  context.fileCache.set(path, record);
  return record;
}

function contextEdges(context: ClosureContext, file: string): readonly string[] {
  if (context.deletedFiles.has(file)) return [];
  const pending = context.pendingEdges.get(file);
  if (pending !== undefined) return pending;
  if (context.edgesCache.has(file)) {
    return (context.edgesCache.get(file) as readonly string[]).filter((target) => !context.deletedFiles.has(target));
  }
  const result = context.store.readTestMapEdges({ workspaceId: context.workspaceId, from: [file] });
  const targets =
    result.status === "found"
      ? result.value
          .map((edge) => edge.to)
          .filter((target) => !context.deletedFiles.has(target))
          .sort((left, right) => left.localeCompare(right))
      : [];
  context.edgesCache.set(file, targets);
  return targets;
}

function contextGaps(context: ClosureContext, file: string): readonly TestMapGapRecord[] {
  if (context.deletedFiles.has(file)) return [];
  const pending = context.pendingGaps.get(file);
  if (pending !== undefined) return pending;
  if (context.gapsCache.has(file)) return context.gapsCache.get(file) as readonly TestMapGapRecord[];
  const result = context.store.readTestMapGaps({ workspaceId: context.workspaceId, files: [file] });
  const gaps = result.status === "found" ? result.value : [];
  context.gapsCache.set(file, gaps);
  return gaps;
}

function computeOverlayClosure(
  context: ClosureContext,
  testRef: TestMapTestRef,
  maxDepth: number,
  maxDependenciesPerTest: number,
): ClosureResult {
  const testFile = testRef.file;
  const closureGaps: TestMapGapRecord[] = [];
  const addClosureGap = (gap: GraphGap): void => {
    const record: TestMapGapRecord = { file: gap.file ?? testFile, code: gap.code, detail: gap.detail };
    if (!closureGaps.some((entry) => entry.file === record.file && entry.code === record.code && entry.detail === record.detail)) {
      closureGaps.push(record);
    }
  };
  if (contextFile(context, testFile) === undefined) {
    addClosureGap({
      code: "test-file-missing",
      file: testFile,
      detail: `${testRef.testId} file is not part of the static map`,
    });
  }
  const queue: Array<{ file: string; depth: number }> = [{ file: testFile, depth: 0 }];
  const visited = new Map<string, number>([[testFile, 0]]);
  let depthExceeded = false;
  while (queue.length > 0) {
    const current = queue.shift() as { file: string; depth: number };
    const neighbors = [...contextEdges(context, current.file)].sort((left, right) => left.localeCompare(right));
    if (current.depth >= maxDepth) {
      if (neighbors.some((neighbor) => !visited.has(neighbor))) depthExceeded = true;
      continue;
    }
    for (const neighbor of neighbors) {
      if (visited.has(neighbor)) continue;
      visited.set(neighbor, current.depth + 1);
      queue.push({ file: neighbor, depth: current.depth + 1 });
    }
  }
  if (depthExceeded) {
    addClosureGap({
      code: "max-depth-exceeded",
      file: testFile,
      detail: `${testRef.testId} dependency closure exceeded depth ${maxDepth}`,
    });
  }
  let paths = [...visited.keys()].sort((left, right) => left.localeCompare(right));
  if (paths.length > maxDependenciesPerTest) {
    addClosureGap({
      code: "max-dependencies-exceeded",
      file: testFile,
      detail: `${testRef.testId} dependency closure exceeded ${maxDependenciesPerTest} files`,
    });
    const withoutTest = paths.filter((path) => path !== testFile).slice(0, Math.max(0, maxDependenciesPerTest - 1));
    paths = [testFile, ...withoutTest].sort((left, right) => left.localeCompare(right));
  }
  const dependencies: FileDigestEntry[] = [];
  const uncertainty: TestMapGapRecord[] = [...closureGaps];
  for (const path of paths) {
    const record = contextFile(context, path);
    if (record === undefined) {
      addClosureGap({
        code: "missing-dependency",
        file: testFile,
        detail: `${testRef.testId} dependency ${path} could not be hashed`,
      });
      continue;
    }
    dependencies.push({ path, contentHash: record.contentHash });
  }
  for (const path of visited.keys()) {
    for (const gap of contextGaps(context, path)) {
      const graphGap = { code: gap.code, detail: gap.detail, file: gap.file };
      if (!isLocalGap(graphGap)) continue;
      if (!uncertainty.some((entry) => entry.file === gap.file && entry.code === gap.code && entry.detail === gap.detail)) {
        uncertainty.push(gap);
      }
    }
  }
  const unique = new Map<string, string>();
  for (const dependency of dependencies) unique.set(dependency.path, dependency.contentHash);
  const sortedDependencies = [...unique.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, contentHash]) => ({ path, contentHash }));
  return {
    dependencies: sortedDependencies,
    dependencyDigest: digestFileSet(sortedDependencies),
    uncertainty: uncertainty.sort(
      (left, right) =>
        left.file.localeCompare(right.file) || left.code.localeCompare(right.code) || left.detail.localeCompare(right.detail),
    ),
    closureGaps: closureGaps.sort(
      (left, right) =>
        left.file.localeCompare(right.file) || left.code.localeCompare(right.code) || left.detail.localeCompare(right.detail),
    ),
  };
}

function activeAdaptersFor(
  root: string,
  adapters: readonly Adapter[],
  options: EnsureTestMapOptions,
): Adapter[] {
  if (options.detectedAdapters !== undefined) {
    return [...options.detectedAdapters].sort(
      (left, right) => left.id.localeCompare(right.id) || left.version.localeCompare(right.version),
    );
  }
  return detectAvailableAdapters(root, adapters);
}

function enumerationFor(
  root: string,
  active: readonly Adapter[],
  options: EnsureTestMapOptions,
): {
  refs: TestRef[];
  gaps: GraphGap[];
} {
  if (options.enumerated !== undefined) {
    return {
      refs: normalizeTestRefs(options.enumerated.tests),
      gaps: [...options.enumerated.gaps],
    };
  }
  const enumerated = enumerateAdapters(root, active);
  return { refs: normalizeTestRefs(enumerated.tests), gaps: [...enumerated.gaps] };
}

/**
 * Builds (or incrementally updates) the precomputed test map in the store.
 * Local file gaps are stored per file/test closure (uncertain tests) and never force a full
 * rebuild or whole-suite widening by themselves; global workspace gaps still do.
 */
export function ensureTestMap(
  workspace: WorkspaceRef,
  adapters: readonly Adapter[],
  options: EnsureTestMapOptions,
): StoreResult<TestMapBuildReport> {
  if (
    typeof workspace !== "object" ||
    workspace === null ||
    typeof workspace.id !== "string" ||
    workspace.id.length === 0 ||
    typeof workspace.root !== "string" ||
    workspace.root.length === 0
  ) {
    return { status: "invalid", reason: "workspace id and root are required" };
  }
  const now = options.now ?? (() => Date.now());
  const clockStart = now();
  const timestamp = Math.trunc(clockStart);
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxDependenciesPerTest = options.maxDependenciesPerTest ?? DEFAULT_MAX_DEPENDENCIES_PER_TEST;
  if (!Number.isInteger(maxDepth) || maxDepth < 0) {
    return { status: "invalid", reason: "maxDepth must be a non-negative integer" };
  }
  if (!Number.isInteger(maxDependenciesPerTest) || maxDependenciesPerTest < 1) {
    return { status: "invalid", reason: "maxDependenciesPerTest must be a positive integer" };
  }
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const deadlineAt = options.timeoutMs === undefined ? undefined : clockStart + Math.max(0, options.timeoutMs);
  const timedOut = (): boolean => deadlineAt !== undefined && now() >= deadlineAt;
  const root = workspace.root;

  const walked = walkWorkspaceFiles(root, { maxFiles });
  const walkLimitHit = walked.length >= maxFiles;
  const view = new WorkspaceView(root, { files: walked, maxFiles, maxFileBytes });
  const active = activeAdaptersFor(root, adapters, options);
  const adapterSet = adapterSetString(active);
  const fingerprintInputs =
    options.fingerprintInputs !== undefined
      ? [...options.fingerprintInputs].sort((left, right) => left.path.localeCompare(right.path))
      : collectAdapterFingerprintInputs(root, active);
  const mapFingerprint = computeMapFingerprint({
    graphVersion: GRAPH_EXTRACTOR_VERSION,
    adapterSet,
    ...(options.envFingerprint === undefined ? {} : { envFingerprint: options.envFingerprint }),
    maxDepth,
    maxDependenciesPerTest,
    fingerprintInputs,
  });

  const oldResult = options.store.readTestMapMetadata({ workspaceId: workspace.id });
  if (oldResult.status !== "found") return oldResult;
  const oldMetadata = oldResult.value;
  const normalizedChanged = normalizeChangedPaths(root, options.changedFiles);

  let mode: "full" | "incremental" = "full";
  let reason = "initial";
  if (oldMetadata === undefined) {
    reason = "initial";
  } else if (options.forceRebuild === true) {
    reason = "force-rebuild";
  } else if (oldMetadata.graphVersion !== GRAPH_EXTRACTOR_VERSION) {
    reason = "graph-version-changed";
  } else if (oldMetadata.adapterSet !== adapterSet) {
    reason = "adapter-set-changed";
  } else if (oldMetadata.envFingerprint !== options.envFingerprint) {
    reason = "env-changed";
  } else if (JSON.stringify(oldMetadata.fingerprintInputs) !== JSON.stringify(fingerprintInputs)) {
    reason = "config-changed";
  } else if (oldMetadata.mapFingerprint !== mapFingerprint) {
    reason = "fingerprint-changed";
  } else if (options.changedFiles === undefined) {
    reason = "rebuild-requested";
  } else if (normalizedChanged.invalid.length > 0) {
    reason = "invalid-changed-files";
  } else if (normalizedChanged.normalized.some((file) => GLOBAL_REBUILD_FILES.has(file))) {
    reason = "config-changed";
  } else {
    mode = "incremental";
    reason = "changed-files";
  }

  if (mode === "incremental" && oldMetadata !== undefined) {
    const changedList = normalizedChanged.normalized;
    const deletedPathSet = new Set(changedList.filter((file) => !view.hasFile(file)));
    const oldChangedResult = options.store.readTestMapFiles({
      workspaceId: workspace.id,
      paths: changedList,
    });
    if (oldChangedResult.status !== "found") return oldChangedResult;
    const oldChangedByPath = new Map(oldChangedResult.value.map((file) => [file.path, file]));
    const addedPaths = changedList.filter((file) => view.hasFile(file) && !oldChangedByPath.has(file));
    if (addedPaths.length > 0) {
      // An add/rename can leave an old path absent without naming it in changedFiles; detect
      // deleted map files here (rare add/rename path; steady edits never read all files).
      const allOldFiles = options.store.readTestMapFiles({ workspaceId: workspace.id });
      if (allOldFiles.status !== "found") return allOldFiles;
      for (const file of allOldFiles.value) {
        if (!view.hasFile(file.path)) deletedPathSet.add(file.path);
      }
    }
    const deletedPaths = [...deletedPathSet].sort((left, right) => left.localeCompare(right));
    const deletedSet = new Set(deletedPaths);

    const reExtract = new Set<string>();
    for (const file of changedList) {
      if (!view.hasFile(file)) continue;
      const language = languageForFile(file);
      if (language !== "unknown" || oldChangedByPath.has(file)) reExtract.add(file);
    }
    if (deletedPaths.length > 0 || addedPaths.length > 0) {
      if (deletedPaths.length > 0) {
        const incoming = options.store.readTestMapEdges({ workspaceId: workspace.id, to: deletedPaths });
        if (incoming.status !== "found") return incoming;
        for (const edge of incoming.value) {
          if (view.hasFile(edge.from) && languageForFile(edge.from) !== "unknown") reExtract.add(edge.from);
        }
      }
      const resolutionGaps = options.store.readTestMapGaps({
        workspaceId: workspace.id,
        codes: [...RESOLUTION_GAP_CODES],
      });
      if (resolutionGaps.status !== "found") return resolutionGaps;
      for (const gap of resolutionGaps.value) {
        if (deletedSet.has(gap.file)) continue;
        if (view.hasFile(gap.file) && languageForFile(gap.file) !== "unknown") reExtract.add(gap.file);
      }
    }
    if (timedOut()) return { status: "unavailable", reason: "map-build-timeout" };

    const extractedMap = new Map<string, FileDependencyResult>();
    const pendingFiles = new Map<string, TestMapFileRecord>();
    const pendingEdges = new Map<string, readonly string[]>();
    const pendingGapsBySource = new Map<string, TestMapGapRecord[]>();
    const upsertGaps: TestMapGapRecord[] = [];
    const upsertEdges: Array<{ from: string; to: string }> = [];
    const dirtyFiles = new Set<string>([...reExtract, ...deletedPaths]);
    const extractedFiles: string[] = [];
    const serviceContext: ClosureContext = {
      store: options.store,
      workspaceId: workspace.id,
      pendingFiles,
      deletedFiles: deletedSet,
      pendingEdges,
      pendingGaps: new Map(),
      fileCache: new Map(),
      edgesCache: new Map(),
      gapsCache: new Map(),
    };

    for (const file of [...reExtract].sort((left, right) => left.localeCompare(right))) {
      if (timedOut()) return { status: "unavailable", reason: "map-build-timeout" };
      const language = languageForFile(file);
      const oldRecord = oldChangedByPath.get(file);
      if (language === "unknown") {
        if (oldRecord !== undefined) {
          const hash = view.digest(file);
          if (hash !== undefined) pendingFiles.set(file, { ...oldRecord, contentHash: hash });
        }
        continue;
      }
      const extracted = extractFileFromView(view, file);
      extractedMap.set(file, extracted);
      extractedFiles.push(file);
      const hash = view.digest(file) ?? digestContent("");
      pendingFiles.set(file, {
        path: file,
        language,
        contentHash: hash,
        supported: extracted.supported,
        inGraph: true,
      });
      const gaps: TestMapGapRecord[] = [];
      for (const gap of extracted.gaps) {
        const gapFile = gap.file ?? file;
        const record: TestMapGapRecord = { file: gapFile, code: gap.code, detail: gap.detail };
        if (!gaps.some((entry) => entry.file === record.file && entry.code === record.code && entry.detail === record.detail)) {
          gaps.push(record);
        }
        if (!upsertGaps.some((entry) => entry.file === record.file && entry.code === record.code && entry.detail === record.detail)) {
          upsertGaps.push(record);
        }
      }
      pendingGapsBySource.set(file, gaps);
    }

    // Resolve edges and dependency file records against the overlay + store.
    for (const [file, extracted] of extractedMap) {
      const edgeSet = new Set<string>();
      for (const dependency of extracted.dependencies) {
        if (dependency === file) {
          edgeSet.add(dependency);
          continue;
        }
        if (!view.hasFile(dependency)) continue;
        if (contextFile(serviceContext, dependency) === undefined) {
          const hash = view.digest(dependency);
          if (hash === undefined) continue;
          const depLanguage = languageForFile(dependency);
          pendingFiles.set(dependency, {
            path: dependency,
            language: depLanguage === "unknown" ? "asset" : depLanguage,
            contentHash: hash,
            supported: true,
            inGraph: true,
          });
        }
        edgeSet.add(dependency);
      }
      const edges = [...edgeSet].sort((left, right) => left.localeCompare(right));
      pendingEdges.set(file, edges);
      for (const to of edges) upsertEdges.push({ from: file, to });
    }
    serviceContext.pendingGaps = pendingGapsBySource;

    // Determine which tests might be affected by the dirty files/gaps/edges.
    const dirtyList = [...dirtyFiles].sort((left, right) => left.localeCompare(right));
    const affectedResult = options.store.listTestMapDependents({
      workspaceId: workspace.id,
      files: dirtyList,
    });
    if (affectedResult.status !== "found") return affectedResult;
    const recomputeIds = new Set<string>(affectedResult.value);

    const changedOldTestRecords = options.store.readTestMapTestRecords({
      workspaceId: workspace.id,
      files: changedList,
    });
    if (changedOldTestRecords.status !== "found") return changedOldTestRecords;
    const needsEnumerate =
      changedOldTestRecords.value.length > 0 ||
      deletedPaths.length > 0 ||
      addedPaths.length > 0 ||
      (active.some((adapter) => adapter.id === "rust") && changedList.some((file) => file.endsWith(".rs")));

    let newRefs = new Map<string, TestMapTestRef>();
    let removedTestIds: string[] = [];
    let changedTestIds = new Set<string>();
    let enumerationGaps: GraphGap[] = [];
    if (needsEnumerate) {
      const enumerated = enumerationFor(root, active, options);
      enumerationGaps = enumerated.gaps;
      for (const gap of enumerationGaps) {
        if (!isLocalGap(gap) || gap.file === undefined || gap.file.length === 0) continue;
        const record: TestMapGapRecord = { file: gap.file, code: gap.code, detail: gap.detail };
        const existing = pendingGapsBySource.get(gap.file) ?? [];
        if (!existing.some((entry) => entry.code === record.code && entry.detail === record.detail)) {
          existing.push(record);
        }
        pendingGapsBySource.set(gap.file, existing);
        if (
          !upsertGaps.some(
            (entry) => entry.file === record.file && entry.code === record.code && entry.detail === record.detail,
          )
        ) {
          upsertGaps.push(record);
        }
      }
      const existingRefsResult = options.store.listTestMapTests({ workspaceId: workspace.id, limit: 100_000 });
      if (existingRefsResult.status !== "found") return existingRefsResult;
      const existingById = new Map(existingRefsResult.value.map((test) => [test.testId, test]));
      for (const ref of enumerated.refs) {
        const testId = ref.id;
        const adapterId = ref.adapter.length > 0 ? ref.adapter : "unknown";
        newRefs.set(testId, {
          testId,
          adapterId,
          file: ref.file,
          name: ref.name,
          ...(ref.symbol === undefined ? {} : { symbol: ref.symbol }),
          kind: ref.kind,
          granularity: ref.granularity,
        });
      }
      removedTestIds = [...existingById.keys()].filter((testId) => !newRefs.has(testId)).sort();
      for (const [testId, ref] of newRefs) {
        const existing = existingById.get(testId);
        if (existing === undefined) {
          recomputeIds.add(testId);
          changedTestIds.add(testId);
          continue;
        }
        if (
          existing.adapterId !== ref.adapterId ||
          existing.file !== ref.file ||
          existing.name !== ref.name ||
          (existing.symbol ?? undefined) !== (ref.symbol ?? undefined) ||
          existing.kind !== ref.kind ||
          existing.granularity !== ref.granularity
        ) {
          recomputeIds.add(testId);
          changedTestIds.add(testId);
        }
      }
    } else {
      const affectedRecords = options.store.readTestMapTestRecords({
        workspaceId: workspace.id,
        testIds: [...recomputeIds],
      });
      if (affectedRecords.status !== "found") return affectedRecords;
      for (const record of affectedRecords.value) {
        newRefs.set(record.testId, {
          testId: record.testId,
          adapterId: record.adapterId,
          file: record.file,
          name: record.name,
          ...(record.symbol === undefined ? {} : { symbol: record.symbol }),
          kind: record.kind,
          granularity: record.granularity,
        });
      }
    }
    for (const testId of removedTestIds) recomputeIds.delete(testId);
    const recomputeIdList = [...recomputeIds].sort();
    const oldRecordsResult = options.store.readTestMapTestRecords({
      workspaceId: workspace.id,
      testIds: [...new Set([...recomputeIdList, ...removedTestIds])],
    });
    if (oldRecordsResult.status !== "found") return oldRecordsResult;
    const oldRecordsById = new Map(oldRecordsResult.value.map((record) => [record.testId, record]));

    const allGaps = new Map<string, GraphGap>();
    for (const gap of oldMetadata.buildGaps) allGaps.set(gapKey(gap), gap);
    // Remove workspace-global enumeration/file-walk gaps that are recomputed below.
    for (const [key, gap] of [...allGaps]) {
      if (gap.code === "file-walk-limit") allGaps.delete(key);
      if (needsEnumerate && gap.code === "adapter-enumeration-incomplete") allGaps.delete(key);
    }
    for (const file of dirtyList) {
      for (const [key, gap] of [...allGaps]) {
        if (gap.file === file) allGaps.delete(key);
      }
    }
    for (const record of oldRecordsById.values()) {
      for (const gap of [...(record.uncertainty ?? [])]) {
        if (!CLOSURE_GAP_CODES.has(gap.code)) continue;
        allGaps.delete(gapKey(gap));
      }
    }
    for (const gap of upsertGaps) {
      const graphGap: GraphGap = { code: gap.code, file: gap.file, detail: gap.detail };
      allGaps.set(gapKey(graphGap), graphGap);
    }
    if (walkLimitHit) {
      const gap: GraphGap = {
        code: "file-walk-limit",
        detail: `workspace walk reached the ${maxFiles} file bound; the map is incomplete`,
      };
      allGaps.set(gapKey(gap), gap);
    }
    for (const gap of enumerationGaps) allGaps.set(gapKey(gap), gap);

    // Prefetch the affected tests' previous dependency files/edges/gaps in a few targeted
    // queries (proportional to affected tests, never the whole map snapshot).
    const prefetchPaths = new Set<string>(dirtyList);
    for (const record of oldRecordsById.values()) {
      prefetchPaths.add(record.file);
      for (const dependency of record.dependencies) prefetchPaths.add(dependency.path);
    }
    const prefetchList = [...prefetchPaths].sort((left, right) => left.localeCompare(right));
    if (prefetchList.length > 0) {
      const prefetchFiles = options.store.readTestMapFiles({ workspaceId: workspace.id, paths: prefetchList });
      if (prefetchFiles.status === "found") {
        const byPath = new Map(prefetchFiles.value.map((file) => [file.path, file]));
        for (const path of prefetchList) serviceContext.fileCache.set(path, byPath.get(path));
      }
      const prefetchGaps = options.store.readTestMapGaps({ workspaceId: workspace.id, files: prefetchList });
      if (prefetchGaps.status === "found") {
        const byFile = new Map<string, TestMapGapRecord[]>();
        for (const path of prefetchList) byFile.set(path, []);
        for (const gap of prefetchGaps.value) {
          const list = byFile.get(gap.file) ?? [];
          list.push(gap);
          byFile.set(gap.file, list);
        }
        for (const [path, gaps] of byFile) serviceContext.gapsCache.set(path, gaps);
      }
      const prefetchEdges = options.store.readTestMapEdges({ workspaceId: workspace.id, from: prefetchList });
      if (prefetchEdges.status === "found") {
        const byFrom = new Map<string, string[]>();
        for (const path of prefetchList) byFrom.set(path, []);
        for (const edge of prefetchEdges.value) {
          const list = byFrom.get(edge.from) ?? [];
          if (!deletedSet.has(edge.to)) list.push(edge.to);
          byFrom.set(edge.from, list);
        }
        for (const [path, targets] of byFrom) {
          serviceContext.edgesCache.set(path, targets.sort((left, right) => left.localeCompare(right)));
        }
      }
    }

    const newTests = new Map<string, TestMapTestRecord>();
    for (const testId of recomputeIdList) {
      if (timedOut()) return { status: "unavailable", reason: "map-build-timeout" };
      const testRef = newRefs.get(testId) ?? oldRecordsById.get(testId);
      if (testRef === undefined) continue;
      const ref: TestMapTestRef = {
        testId: testRef.testId,
        adapterId: testRef.adapterId,
        file: testRef.file,
        name: testRef.name,
        ...(testRef.symbol === undefined ? {} : { symbol: testRef.symbol }),
        kind: testRef.kind,
        granularity: testRef.granularity,
      };
      const closure = computeOverlayClosure(serviceContext, ref, maxDepth, maxDependenciesPerTest);
      for (const gap of closure.closureGaps) {
        if (!CLOSURE_GAP_CODES.has(gap.code)) continue;
        const graphGap: GraphGap = { code: gap.code, file: gap.file, detail: gap.detail };
        allGaps.set(gapKey(graphGap), graphGap);
      }
      newTests.set(testId, {
        ...ref,
        dependencyDigest: closure.dependencyDigest,
        dependencies: closure.dependencies,
        uncertain: closure.uncertainty.length > 0,
        uncertainty: closure.uncertainty,
      });
    }

    const buildGaps = sortGaps(allGaps.values());
    const complete = buildGaps.filter((gap) => isGlobalGap(gap)).length === 0;
    const metadata: Omit<TestMapMetadata, "workspaceId"> = {
      adapterSet,
      mapFingerprint,
      ...(options.envFingerprint === undefined ? {} : { envFingerprint: options.envFingerprint }),
      builtAt: oldMetadata.builtAt,
      updatedAt: timestamp,
      complete,
      graphVersion: GRAPH_EXTRACTOR_VERSION,
      buildGaps,
      fingerprintInputs,
    };
    const oldFileCountResult = options.store.countTestMapFiles({ workspaceId: workspace.id });
    const oldFileCount = oldFileCountResult.status === "found" ? oldFileCountResult.value : 0;
    const existingOldDirtyFiles = dirtyList.filter((file) => oldChangedByPath.has(file)).length;
    const incrementalInput: TestMapIncrementalInput = {
      workspace,
      metadata,
      upsertFiles: [...pendingFiles.values()].sort((left, right) => left.path.localeCompare(right.path)),
      deleteFiles: deletedPaths,
      deleteEdgesFrom: dirtyList,
      deleteEdgesTo: deletedPaths,
      upsertEdges: upsertEdges.sort((left, right) => left.from.localeCompare(right.from) || left.to.localeCompare(right.to)),
      deleteGapsFiles: dirtyList,
      upsertGaps,
      deleteTests: removedTestIds,
      upsertTests: [...newTests.values()].sort(
        (left, right) =>
          left.adapterId.localeCompare(right.adapterId) ||
          left.file.localeCompare(right.file) ||
          left.name.localeCompare(right.name) ||
          left.testId.localeCompare(right.testId),
      ),
    };
    const applied = options.store.applyTestMapChanges(incrementalInput);
    if (applied.status !== "found") return applied;
    const testCountResult = options.store.countTestMapTests({ workspaceId: workspace.id });
    const testCount = testCountResult.status === "found" ? testCountResult.value : newTests.size;
    return {
      status: "found",
      value: {
        mode: "incremental",
        reason: "changed-files",
        extractedFiles: uniqueSorted(extractedFiles),
        reusedFiles: Math.max(0, oldFileCount - existingOldDirtyFiles),
        tests: testCount,
        gaps: buildGaps,
        metadata: { workspaceId: workspace.id, ...metadata },
        rowsTouched: {
          files: applied.value.filesUpserted + applied.value.filesDeleted,
          edges: applied.value.edgesUpserted + applied.value.edgesDeleted,
          gaps: applied.value.gapsUpserted + applied.value.gapsDeleted,
          tests: applied.value.testsUpserted + applied.value.testsDeleted,
          dependencies: applied.value.dependenciesUpserted,
        },
      },
    };
  }

  const state = emptyState();
  if (walkLimitHit) {
    const gap: GraphGap = {
      code: "file-walk-limit",
      detail: `workspace walk reached the ${maxFiles} file bound; the map is incomplete`,
    };
    addAllGap(state, gap);
  }
  const extractedFiles: string[] = [];
  for (const file of walked) {
    if (timedOut()) return { status: "unavailable", reason: "map-build-timeout" };
    const language = languageForFile(file);
    if (language === "unknown") continue;
    const extracted = extractFileFromView(view, file);
    addFileDependencies(state, view, file, extracted);
    extractedFiles.push(file);
  }
  finalizeDependencyFiles(state, view);
  if (timedOut()) return { status: "unavailable", reason: "map-build-timeout" };
  const enumeration = enumerationFor(root, active, options);
  for (const gap of enumeration.gaps) {
    if (isLocalGap(gap) && gap.file !== undefined && gap.file.length > 0) {
      addPerFileGap(state, gap.file, gap);
    } else {
      addAllGap(state, gap);
    }
  }
  const tests = buildTests(state, view, enumeration.refs, maxDepth, maxDependenciesPerTest);
  const gaps = stateAllGaps(state);
  const complete = gaps.filter((gap) => isGlobalGap(gap)).length === 0;
  const metadata: Omit<TestMapMetadata, "workspaceId"> = {
    adapterSet,
    mapFingerprint,
    ...(options.envFingerprint === undefined ? {} : { envFingerprint: options.envFingerprint }),
    builtAt: timestamp,
    updatedAt: timestamp,
    complete,
    graphVersion: GRAPH_EXTRACTOR_VERSION,
    buildGaps: gaps,
    fingerprintInputs,
  };
  const written = writeSnapshot(options.store, workspace, metadata, state, tests);
  if (written.status !== "found") return written;
  return {
    status: "found",
    value: {
      mode: "full",
      reason,
      extractedFiles: uniqueSorted(extractedFiles),
      reusedFiles: 0,
      tests: tests.size,
      gaps,
      metadata: { workspaceId: workspace.id, ...metadata },
      rowsTouched: {
        files: state.files.size,
        edges: [...state.edges.values()].reduce((total, targets) => total + targets.size, 0),
        gaps: flattenPerFileGaps(state).length,
        tests: tests.size,
        dependencies: [...tests.values()].reduce((total, test) => total + test.dependencies.length, 0),
      },
    },
  };
}

const CONFIG_ROLES = new Set(["manifest", "lockfile", "config", "global-setup", "snapshot"]);

export function isGeneratedPath(file: string): boolean {
  const segments = file.replaceAll("\\", "/").split("/");
  const fileName = segments[segments.length - 1] ?? "";
  return (
    segments.some((segment) => ["generated", "dist", "build", "coverage", ".next", ".nuxt", "out"].includes(segment)) ||
    /\.(?:generated|gen)\.[^.]+$/.test(fileName) ||
    /(?:^|_)(?:generated|gen)\.[^.]+$/.test(fileName)
  );
}

function reasonForConfigRole(role: string): string {
  switch (role) {
    case "manifest":
      return "manifest-change";
    case "lockfile":
      return "lockfile-change";
    case "global-setup":
      return "global-setup-change";
    case "snapshot":
      return "snapshot-change";
    default:
      return "config-change";
  }
}

/**
 * Fast indexed selection query. It only reads indexed map rows (no full snapshot reload,
 * no graph traversal, no adapter enumeration, no process spawn) and returns affected tests
 * plus local/global gap scoping and widening decisions.
 */
export function queryAffectedTests(
  workspace: WorkspaceRef,
  changedFiles: readonly string[],
  options: QueryAffectedTestsOptions,
): StoreResult<AffectedTestsResult> {
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? 500;
  const maxTests = options.maxTests ?? 200;
  const start = now();
  const deadline = start + Math.max(0, timeoutMs);
  const elapsed = (): number => Math.max(0, now() - start);
  const checkBudget = (): StoreResult<never> | undefined => {
    if (options.signal?.aborted === true) {
      return { status: "unavailable", reason: "query-aborted", detail: "selection signal was aborted" };
    }
    if (now() > deadline) {
      return { status: "unavailable", reason: "query-timeout", detail: `selection exceeded ${timeoutMs}ms` };
    }
    return undefined;
  };
  if (
    typeof workspace !== "object" ||
    workspace === null ||
    typeof workspace.id !== "string" ||
    workspace.id.length === 0 ||
    typeof workspace.root !== "string" ||
    workspace.root.length === 0
  ) {
    return { status: "invalid", reason: "workspace id and root are required" };
  }
  const preBudget = checkBudget();
  if (preBudget !== undefined) return preBudget;
  const normalized = normalizeChangedPaths(workspace.root, changedFiles);
  if (normalized.invalid.length > 0) {
    const gaps: GraphGap[] = normalized.invalid.map((file) => ({
      code: "invalid-changed-path",
      file,
      detail: "changed path is not inside the workspace",
    }));
    return {
      status: "found",
      value: {
        changedFiles: normalized.normalized,
        tests: [],
        wholeSuite: true,
        filtered: false,
        reasons: [{ code: "invalid-changed-path", detail: "changed path is not inside the workspace", files: normalized.invalid }],
        gaps,
        completeness: "unknown",
        totalTests: 0,
        truncated: false,
        queryMs: elapsed(),
      },
    };
  }
  let queryResult: ReturnType<AutotestStore["queryTestMapAffected"]>;
  try {
    queryResult = options.store.queryTestMapAffected({
      workspaceId: workspace.id,
      files: normalized.normalized,
      maxTests,
      ...(options.envFingerprint === undefined ? {} : { envFingerprint: options.envFingerprint }),
    });
  } catch (error) {
    return {
      status: "unavailable",
      reason: "query-error",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  const postBudget = checkBudget();
  if (postBudget !== undefined) return postBudget;
  if (queryResult.status !== "found") {
    if (queryResult.status === "unavailable") {
      return {
        status: "unavailable",
        reason: queryResult.reason,
        ...(queryResult.detail === undefined ? {} : { detail: queryResult.detail }),
      };
    }
    return { status: queryResult.status, reason: queryResult.reason };
  }
  const data = queryResult.value;
  const metadata = data.metadata;
  const reasons: Array<{ code: string; detail: string; files?: readonly string[] }> = [];
  const gaps: GraphGap[] = [];
  let wholeSuite = false;
  let completeness: "complete" | "partial" | "unknown" = "complete";
  let truncated = false;
  let localGapSeen = false;

  if (metadata === undefined) {
    wholeSuite = true;
    completeness = "unknown";
    reasons.push({ code: "map-missing", detail: "no precomputed test map exists for this workspace" });
    gaps.push({ code: "map-missing", detail: "test map has not been built" });
  } else {
    if (options.envFingerprint !== undefined && metadata.envFingerprint !== undefined && metadata.envFingerprint !== options.envFingerprint) {
      wholeSuite = true;
      completeness = "partial";
      reasons.push({ code: "stale-env", detail: "map env fingerprint differs from the current environment" });
      gaps.push({ code: "stale-env", detail: "map env fingerprint changed" });
    }
    if (options.envFingerprint !== undefined && metadata.envFingerprint === undefined) {
      wholeSuite = true;
      completeness = "partial";
      reasons.push({ code: "stale-env", detail: "map has no env fingerprint to compare" });
      gaps.push({ code: "stale-env", detail: "map env fingerprint missing" });
    }
    if (!metadata.complete) {
      wholeSuite = true;
      completeness = "partial";
      const globalGaps = metadata.buildGaps.filter((gap) => isGlobalGap(gap));
      reasons.push({ code: "map-incomplete", detail: "precomputed map has workspace-level build gaps" });
      gaps.push(...(globalGaps.length > 0 ? globalGaps : metadata.buildGaps));
    }
    for (const changed of normalized.normalized) {
      const generated = isGeneratedPath(changed);
      if (generated) {
        wholeSuite = true;
        reasons.push({ code: "generated-file", detail: `generated file ${changed}`, files: [changed] });
        gaps.push({ code: "generated-file", file: changed, detail: "generated file changed" });
      }
      const input = metadata.fingerprintInputs.find((entry) => entry.path === changed);
      const config = input !== undefined && CONFIG_ROLES.has(input.role);
      if (config) {
        wholeSuite = true;
        reasons.push({
          code: reasonForConfigRole(input.role),
          detail: `${input.role} ${changed} changed`,
          files: [changed],
        });
        gaps.push({ code: reasonForConfigRole(input.role), file: changed, detail: `${input.role} changed` });
      }
      if (!generated && !config && languageForFile(changed) === "unknown") {
        wholeSuite = true;
        completeness = "partial";
        const detail = `no static extractor for ${posix.extname(changed) || "extensionless"} files`;
        reasons.push({ code: "unsupported-language", detail, files: [changed] });
        gaps.push({ code: "unsupported-language", file: changed, detail });
      }
    }
    for (const gap of data.changedGaps) {
      if (isGlobalGap(gap)) {
        wholeSuite = true;
        completeness = "partial";
        reasons.push({ code: gap.code, detail: `${gap.file}: ${gap.detail}`, files: [gap.file] });
        gaps.push({ code: gap.code, file: gap.file, detail: gap.detail });
      } else {
        localGapSeen = true;
        completeness = "partial";
        reasons.push({ code: gap.code, detail: `${gap.file}: ${gap.detail}`, files: [gap.file] });
        gaps.push({ code: gap.code, file: gap.file, detail: gap.detail });
      }
    }
    if (data.kindCounts.e2e > 0) {
      wholeSuite = true;
      reasons.push({ code: "e2e-widening", detail: "e2e tests are never selected by symbol and widen conservatively" });
    }
    if (data.kindCounts.unknown > 0) {
      wholeSuite = true;
      reasons.push({ code: "unknown-test-kind", detail: "workspace contains tests with unknown kind" });
    }
    if (data.truncated) {
      wholeSuite = true;
      truncated = true;
      completeness = "partial";
      reasons.push({ code: "max-tests-exceeded", detail: `matched tests exceed the ${maxTests} test bound` });
    }
    if (!wholeSuite) {
      const knownChanged = new Set(data.changedFiles.map((file) => file.path));
      for (const changed of normalized.normalized) {
        if (languageForFile(changed) === "unknown") continue;
        if (knownChanged.has(changed)) continue;
        wholeSuite = true;
        completeness = "partial";
        const gap: GraphGap = { code: "unmapped-file", file: changed, detail: "changed file is not present in the map" };
        gaps.push(gap);
        reasons.push({ code: "unmapped-file", detail: gap.detail, files: [changed] });
      }
    }
    const uncertaintyGaps: TestMapGapRecord[] = [];
    for (const test of data.tests) {
      for (const gap of test.uncertainty ?? []) {
        if (!gaps.some((entry) => entry.file === gap.file && entry.code === gap.code && entry.detail === gap.detail)) {
          gaps.push({ code: gap.code, file: gap.file, detail: gap.detail });
          uncertaintyGaps.push(gap);
        }
      }
    }
    if ((data.uncertainCount ?? 0) > 0) {
      localGapSeen = true;
      if (completeness === "complete") completeness = "partial";
      reasons.push({
        code: "uncertain-closure",
        detail: `${String(data.uncertainCount)} test(s) have uncertain dependency closures and are always selected`,
      });
    }
    if (!wholeSuite && data.matchedFileCount === 0) {
      wholeSuite = true;
      completeness = "unknown";
      reasons.push({ code: "no-matched-tests", detail: "no tests matched the changed files; refusing to claim unaffected" });
      gaps.push({ code: "no-matched-tests", detail: "no tests matched changed files" });
    }
    if (!wholeSuite && localGapSeen && completeness === "complete") completeness = "partial";
  }

  let tests: readonly TestMapTestRef[] = data.tests;
  if (wholeSuite) {
    const listed = options.store.listTestMapTests({ workspaceId: workspace.id, limit: maxTests + 1 });
    if (listed.status === "found") {
      truncated = truncated || listed.value.length > maxTests;
      tests = listed.value.slice(0, maxTests);
    }
  }
  const finalBudget = checkBudget();
  if (finalBudget !== undefined) return finalBudget;
  return {
    status: "found",
    value: {
      changedFiles: normalized.normalized,
      tests,
      matchedFileCount: data.matchedFileCount,
      wholeSuite,
      filtered: !wholeSuite,
      reasons,
      gaps,
      completeness,
      ...(metadata === undefined ? {} : { metadata }),
      totalTests: data.totalTests,
      truncated,
      queryMs: elapsed(),
      uncertainCount: data.uncertainCount ?? 0,
    },
  };
}
