import { posix } from "node:path";

import { walkWorkspaceFiles } from "../adapters/fs.ts";
import type { Adapter, TestRef } from "../adapters/types.ts";
import { digestContent, digestFileSet, type FileDigestEntry } from "../fingerprints.ts";
import { confineWorkspacePath } from "../paths.ts";
import type { AutotestStore, StoreResult, WorkspaceRef } from "../store.ts";
import { languageForFile, normalizeRelativePath, uniqueSorted, WorkspaceView } from "./context.ts";
import { extractFileFromView } from "./extract.ts";
import type {
  FileDependencyResult,
  GraphGap,
  MapFingerprintInput,
  TestMapFileRecord,
  TestMapGapRecord,
  TestMapMetadata,
  TestMapTestRecord,
  TestMapTestRef,
  WriteTestMapInput,
} from "./types.ts";

export const GRAPH_EXTRACTOR_VERSION = "1.0.0";

const DEFAULT_MAX_DEPTH = 4;
const DEFAULT_MAX_DEPENDENCIES_PER_TEST = 200;
const DEFAULT_MAX_FILES = 5_000;
const DEFAULT_MAX_FILE_BYTES = 1_000_000;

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
}

export interface TestMapBuildReport {
  readonly mode: "full" | "incremental";
  readonly reason: string;
  readonly extractedFiles: readonly string[];
  readonly reusedFiles: number;
  readonly tests: number;
  readonly gaps: readonly GraphGap[];
  readonly metadata: TestMapMetadata;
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
  readonly wholeSuite: boolean;
  readonly filtered: boolean;
  readonly reasons: readonly { readonly code: string; readonly detail: string; readonly files?: readonly string[] }[];
  readonly gaps: readonly GraphGap[];
  readonly completeness: "complete" | "partial" | "unknown";
  readonly metadata?: TestMapMetadata;
  readonly totalTests: number;
  readonly truncated: boolean;
  readonly queryMs: number;
}

interface BuildState {
  readonly files: Map<string, TestMapFileRecord>;
  readonly edges: Map<string, Set<string>>;
  readonly perFileGaps: Map<string, TestMapGapRecord[]>;
  readonly globalGaps: Map<string, GraphGap>;
}

function emptyState(): BuildState {
  return {
    files: new Map(),
    edges: new Map(),
    perFileGaps: new Map(),
    globalGaps: new Map(),
  };
}

function addGlobalGap(state: BuildState, gap: GraphGap): void {
  const key = `${gap.file ?? ""}\u0000${gap.code}\u0000${gap.detail}`;
  if (!state.globalGaps.has(key)) state.globalGaps.set(key, gap);
}

function addPerFileGap(state: BuildState, file: string, gap: GraphGap): void {
  const list = state.perFileGaps.get(file) ?? [];
  const exists = list.some((entry) => entry.code === gap.code && entry.detail === gap.detail);
  if (!exists) list.push({ file, code: gap.code, detail: gap.detail });
  state.perFileGaps.set(file, list);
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
    addGlobalGap(state, gap.file === undefined ? { ...gap, file } : gap);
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
        addGlobalGap(state, gap);
        addPerFileGap(state, from, gap);
      }
    }
    state.edges.set(from, filtered);
  }
}

interface ClosureResult {
  readonly dependencies: readonly FileDigestEntry[];
  readonly dependencyDigest: string;
}

function computeTestClosure(
  state: BuildState,
  view: WorkspaceView,
  testRef: TestMapTestRef,
  maxDepth: number,
  maxDependenciesPerTest: number,
): ClosureResult {
  const testFile = testRef.file;
  if (!state.files.has(testFile)) {
    ensureFileRecord(state, view, testFile);
  }
  if (!state.files.has(testFile)) {
    const gap: GraphGap = {
      code: "test-file-missing",
      file: testFile,
      detail: `${testRef.testId} file is not part of the static map`,
    };
    addGlobalGap(state, gap);
    addPerFileGap(state, testFile, gap);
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
    const gap: GraphGap = {
      code: "max-depth-exceeded",
      file: testFile,
      detail: `${testRef.testId} dependency closure exceeded depth ${maxDepth}`,
    };
    addGlobalGap(state, gap);
    addPerFileGap(state, testFile, gap);
  }
  let paths = [...visited.keys()].sort((left, right) => left.localeCompare(right));
  if (paths.length > maxDependenciesPerTest) {
    const gap: GraphGap = {
      code: "max-dependencies-exceeded",
      file: testFile,
      detail: `${testRef.testId} dependency closure exceeded ${maxDependenciesPerTest} files`,
    };
    addGlobalGap(state, gap);
    addPerFileGap(state, testFile, gap);
    const withoutTest = paths.filter((path) => path !== testFile).slice(0, Math.max(0, maxDependenciesPerTest - 1));
    paths = [testFile, ...withoutTest].sort((left, right) => left.localeCompare(right));
  }
  const dependencies: FileDigestEntry[] = [];
  for (const path of paths) {
    const record = state.files.get(path) ?? ensureFileRecord(state, view, path);
    if (record === undefined) {
      const gap: GraphGap = {
        code: "missing-dependency",
        file: testFile,
        detail: `dependency ${path} could not be hashed`,
      };
      addGlobalGap(state, gap);
      addPerFileGap(state, testFile, gap);
      continue;
    }
    dependencies.push({ path, contentHash: record.contentHash });
  }
  const unique = new Map<string, string>();
  for (const dependency of dependencies) unique.set(dependency.path, dependency.contentHash);
  const sortedDependencies = [...unique.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, contentHash]) => ({ path, contentHash }));
  return {
    dependencies: sortedDependencies,
    dependencyDigest: digestFileSet(sortedDependencies),
  };
}

function activeAdapters(root: string, adapters: readonly Adapter[]): Adapter[] {
  const active: Adapter[] = [];
  for (const adapter of adapters) {
    try {
      const detected = adapter.detect({ root });
      if (detected.status === "available") active.push(adapter);
    } catch {
      // Unavailable detection is reported through selection, never thrown from map build.
    }
  }
  return active.sort((left, right) => left.id.localeCompare(right.id) || left.version.localeCompare(right.version));
}

function adapterSetString(adapters: readonly Adapter[]): string {
  if (adapters.length === 0) return "none";
  return adapters.map((adapter) => `${adapter.id}@${adapter.version}`).join(",");
}

function collectFingerprintInputs(
  root: string,
  adapters: readonly Adapter[],
  view: WorkspaceView,
): MapFingerprintInput[] {
  const roles = new Map<string, MapFingerprintInput["role"]>();
  for (const adapter of adapters) {
    let inputs: readonly { readonly path: string; readonly role: MapFingerprintInput["role"] }[] = [];
    try {
      inputs = adapter.fingerprintInputs({ root });
    } catch {
      inputs = [];
    }
    for (const input of inputs) {
      const path = normalizeRelativePath(input.path);
      if (path === undefined) continue;
      if (!roles.has(path)) roles.set(path, input.role);
    }
  }
  const result: MapFingerprintInput[] = [];
  for (const [path, role] of [...roles.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const hash = view.digest(path);
    if (hash === undefined) continue;
    result.push({ path, role, contentHash: hash });
  }
  return result;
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

function enumerateTests(
  root: string,
  adapters: readonly Adapter[],
  state: BuildState,
): TestRef[] {
  const tests: TestRef[] = [];
  for (const adapter of adapters) {
    try {
      const result = adapter.enumerate({ root });
      if (!result.complete || result.unknowns.length > 0) {
        addGlobalGap(state, {
          code: "adapter-enumeration-incomplete",
          detail: `${adapter.id}: ${result.unknowns[0] ?? "enumeration is incomplete"}`,
        });
      }
      tests.push(...result.tests);
    } catch (error) {
      addGlobalGap(state, {
        code: "adapter-enumeration-incomplete",
        detail: `${adapter.id}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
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
      addGlobalGap(state, {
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

function stateGlobalGaps(state: BuildState): GraphGap[] {
  return [...state.globalGaps.values()].sort(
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
  const input: WriteTestMapInput = {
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
  };
  const written = store.writeTestMap(input);
  if (written.status !== "found") return written;
  return { status: "found", value: null };
}

/**
 * Builds (or incrementally updates) the precomputed test map in the store.
 * The map records direct file edges, per-test dependency closures and content
 * hashes; selection queries only perform indexed lookups afterwards.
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
  const timestamp = now();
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
  const deadlineAt = options.timeoutMs === undefined ? undefined : timestamp + Math.max(0, options.timeoutMs);
  const timedOut = (): boolean => deadlineAt !== undefined && now() >= deadlineAt;
  const root = workspace.root;

  const walked = walkWorkspaceFiles(root, { maxFiles });
  const walkLimitHit = walked.length >= maxFiles;
  const view = new WorkspaceView(root, { files: walked, maxFiles, maxFileBytes });
  const active = activeAdapters(root, adapters);
  const adapterSet = adapterSetString(active);
  const fingerprintInputs = collectFingerprintInputs(root, active, view);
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
  const changedSet = new Set(normalizedChanged.normalized);
  const deletionDetected = normalizedChanged.normalized.some((file) => !view.hasFile(file));

  let mode: "full" | "incremental" = "full";
  let reason = "initial";
  let oldSnapshot: ReturnType<typeof options.store.readTestMapSnapshot> | undefined;

  if (oldMetadata === undefined) {
    mode = "full";
    reason = "initial";
  } else if (options.forceRebuild === true) {
    reason = "force-rebuild";
  } else if (oldMetadata.graphVersion !== GRAPH_EXTRACTOR_VERSION) {
    reason = "graph-version-changed";
  } else if (oldMetadata.adapterSet !== adapterSet) {
    reason = "adapter-set-changed";
  } else if (!oldMetadata.complete) {
    reason = "incomplete-map";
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
  } else if (deletionDetected) {
    reason = "file-deleted";
  } else if (oldMetadata.fingerprintInputs.some((input) => changedSet.has(input.path))) {
    reason = "config-changed";
  } else {
    const snapshot = options.store.readTestMapSnapshot({ workspaceId: workspace.id });
    if (snapshot.status !== "found") {
      reason = "snapshot-unavailable";
    } else {
      oldSnapshot = snapshot;
      mode = "incremental";
      reason = "changed-files";
    }
  }

  if (mode === "incremental" && oldSnapshot !== undefined && oldSnapshot.status === "found") {
    const old = oldSnapshot.value;
    const state = emptyState();
    for (const file of old.files) state.files.set(file.path, file);
    for (const edge of old.edges) {
      const list = state.edges.get(edge.from) ?? new Set<string>();
      list.add(edge.to);
      state.edges.set(edge.from, list);
    }
    for (const gap of old.gaps) {
      const list = state.perFileGaps.get(gap.file) ?? [];
      if (!list.some((entry) => entry.code === gap.code && entry.detail === gap.detail)) {
        list.push(gap);
      }
      state.perFileGaps.set(gap.file, list);
    }
    const extractedFiles: string[] = [];
    for (const file of normalizedChanged.normalized) {
      if (timedOut()) return { status: "unavailable", reason: "map-build-timeout" };
      if (!view.hasFile(file)) continue;
      const language = languageForFile(file);
      const previous = state.files.get(file);
      if (language === "unknown") {
        if (previous !== undefined) {
          const hash = view.digest(file);
          if (hash !== undefined) {
            state.files.set(file, { ...previous, contentHash: hash });
          }
        }
        continue;
      }
      const extracted = extractFileFromView(view, file);
      state.edges.delete(file);
      state.perFileGaps.delete(file);
      addFileDependencies(state, view, file, extracted);
      extractedFiles.push(file);
    }
    finalizeDependencyFiles(state, view);
    if (timedOut()) return { status: "unavailable", reason: "map-build-timeout" };
    const refs = enumerateTests(root, active, state);
    const tests = buildTests(state, view, refs, maxDepth, maxDependenciesPerTest);
    const gaps = stateGlobalGaps(state);
    const complete = gaps.length === 0;
    const metadata: Omit<TestMapMetadata, "workspaceId"> = {
      adapterSet,
      mapFingerprint,
      ...(options.envFingerprint === undefined ? {} : { envFingerprint: options.envFingerprint }),
      builtAt: old.metadata.builtAt,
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
        mode: "incremental",
        reason: "changed-files",
        extractedFiles: uniqueSorted(extractedFiles),
        reusedFiles: old.files.filter((file) => !changedSet.has(file.path)).length,
        tests: tests.size,
        gaps,
        metadata: { workspaceId: workspace.id, ...metadata },
      },
    };
  }

  const state = emptyState();
  if (walkLimitHit) {
    addGlobalGap(state, {
      code: "file-walk-limit",
      detail: `workspace walk reached the ${maxFiles} file bound; the map is incomplete`,
    });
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
  const refs = enumerateTests(root, active, state);
  const tests = buildTests(state, view, refs, maxDepth, maxDependenciesPerTest);
  const gaps = stateGlobalGaps(state);
  const complete = gaps.length === 0;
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
 * Fast indexed selection query. It only reads the persisted map (no graph
 * traversal, no adapter enumeration, no process spawn) and returns the tests
 * affected by the changed files together with widening decisions.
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
      reasons.push({ code: "map-incomplete", detail: "precomputed map has build gaps" });
      gaps.push(...metadata.buildGaps);
    }
    for (const changed of normalized.normalized) {
      if (isGeneratedPath(changed)) {
        wholeSuite = true;
        reasons.push({ code: "generated-file", detail: `generated file ${changed}`, files: [changed] });
        gaps.push({ code: "generated-file", file: changed, detail: "generated file changed" });
      }
      const input = metadata.fingerprintInputs.find((entry) => entry.path === changed);
      if (input !== undefined && CONFIG_ROLES.has(input.role)) {
        wholeSuite = true;
        reasons.push({
          code: reasonForConfigRole(input.role),
          detail: `${input.role} ${changed} changed`,
          files: [changed],
        });
        gaps.push({ code: reasonForConfigRole(input.role), file: changed, detail: `${input.role} changed` });
      }
    }
    for (const gap of data.changedGaps) {
      wholeSuite = true;
      completeness = "partial";
      reasons.push({ code: gap.code, detail: `${gap.file}: ${gap.detail}`, files: [gap.file] });
      gaps.push({ code: gap.code, file: gap.file, detail: gap.detail });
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
        if (knownChanged.has(changed)) continue;
        const language = languageForFile(changed);
        if (language === "unknown") {
          wholeSuite = true;
          completeness = "partial";
          const gap: GraphGap = {
            code: "unsupported-language",
            file: changed,
            detail: `no static extractor for ${posix.extname(changed) || "extensionless"} files`,
          };
          gaps.push(gap);
          reasons.push({ code: "unsupported-language", detail: gap.detail, files: [changed] });
        } else {
          wholeSuite = true;
          completeness = "partial";
          const gap: GraphGap = { code: "unmapped-file", file: changed, detail: "changed file is not present in the map" };
          gaps.push(gap);
          reasons.push({ code: "unmapped-file", detail: gap.detail, files: [changed] });
        }
      }
    }
    if (!wholeSuite && data.tests.length === 0) {
      wholeSuite = true;
      completeness = "unknown";
      reasons.push({ code: "no-matched-tests", detail: "no tests matched the changed files; refusing to claim unaffected" });
      gaps.push({ code: "no-matched-tests", detail: "no tests matched changed files" });
    }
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
      wholeSuite,
      filtered: !wholeSuite,
      reasons,
      gaps,
      completeness,
      ...(metadata === undefined ? {} : { metadata }),
      totalTests: data.totalTests,
      truncated,
      queryMs: elapsed(),
    },
  };
}
