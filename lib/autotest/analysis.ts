import { statSync } from "node:fs";
import { join } from "node:path";

import type { Adapter, TestRef } from "./adapters/types.ts";
import { walkWorkspaceFilesWithVersion } from "./adapters/fs.ts";
import { digestFile, digestFileSet } from "./fingerprints.ts";
import { normalizeRelativePath } from "./graph/context.ts";
import { confineWorkspacePath } from "./paths.ts";
import type { GraphGap, MapFingerprintInput } from "./graph/types.ts";

/**
 * Shared adapter analysis for one workspace pass (T8b).
 *
 * Detection, test enumeration and config/fingerprint input hashing are computed once and
 * passed to `ensureTestMap`, `selectTests` and hook execution instead of repeating walks.
 * A bounded per-workspace cache reuses them across edits only while every validation input
 * still matches: directory-mtime walk version, file mtime+size stamps, config paths, environment
 * fingerprint and adapter identity. Test/config/new-file changes invalidate eagerly.
 */

export interface EnumeratedAdapters {
  readonly tests: readonly TestRef[];
  readonly gaps: readonly GraphGap[];
}

const CONFIG_LIKE_NAMES = new Set([
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "tsconfig.json",
  "pyproject.toml",
  "pytest.ini",
  "requirements.txt",
  "poetry.lock",
  "go.mod",
  "go.sum",
  "go.work",
  "go.work.sum",
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "rust-toolchain",
  ".config/nextest.toml",
]);

function isConfigLikePath(path: string): boolean {
  if (CONFIG_LIKE_NAMES.has(path)) return true;
  const base = path.split("/").pop() ?? path;
  if (CONFIG_LIKE_NAMES.has(base)) return true;
  return (
    /(?:^|\/)(?:vitest|vite|jest|jest\.config|babel)\.config\.[cm]?[jt]s$/.test(path) ||
    /(?:^|\/)\.config\/nextest\.toml$/.test(path) ||
    /(?:^|\/)__snapshots__\//.test(path) ||
    /\.snap$/.test(path)
  );
}

export function detectAvailableAdapters(root: string, adapters: readonly Adapter[]): Adapter[] {
  const available: Adapter[] = [];
  for (const adapter of adapters) {
    try {
      if (adapter.detect({ root }).status === "available") available.push(adapter);
    } catch {
      // Detection failures make an adapter unavailable; selection widens/reports.
    }
  }
  return available.sort((left, right) => left.id.localeCompare(right.id) || left.version.localeCompare(right.version));
}

export function enumerateAdapters(root: string, adapters: readonly Adapter[]): EnumeratedAdapters {
  const refs: TestRef[] = [];
  const gaps: GraphGap[] = [];
  for (const adapter of adapters) {
    try {
      const result = adapter.enumerate({ root });
      refs.push(...result.tests);
      if (!result.complete || result.unknowns.length > 0) {
        const unknowns = result.unknowns.length > 0 ? result.unknowns : [undefined];
        let genericRecorded = false;
        for (const marker of unknowns) {
          if (marker !== undefined && marker.startsWith("dynamic-subtest:")) {
            const file = marker.slice("dynamic-subtest:".length);
            if (file.length > 0) {
              gaps.push({ code: "dynamic-subtest", file, detail: `${adapter.id}: ${marker}` });
              continue;
            }
          }
          if (!genericRecorded) {
            gaps.push({
              code: "adapter-enumeration-incomplete",
              detail: `${adapter.id}: ${marker ?? "enumeration is incomplete"}`,
            });
            genericRecorded = true;
          }
        }
      }
    } catch (error) {
      gaps.push({
        code: "adapter-enumeration-incomplete",
        detail: `${adapter.id}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  refs.sort(
    (left, right) =>
      (left.adapter ?? "").localeCompare(right.adapter ?? "") ||
      left.file.localeCompare(right.file) ||
      left.name.localeCompare(right.name) ||
      left.id.localeCompare(right.id),
  );
  const unique = new Map<string, TestRef>();
  for (const ref of refs) {
    if (!unique.has(ref.id)) unique.set(ref.id, ref);
  }
  return {
    tests: [...unique.values()],
    gaps: gaps.sort((left, right) => left.code.localeCompare(right.code) || left.detail.localeCompare(right.detail)),
  };
}

export function collectAdapterFingerprintInputs(
  root: string,
  adapters: readonly Adapter[],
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
      if (path === undefined || roles.has(path)) continue;
      roles.set(path, input.role);
    }
  }
  const result: MapFingerprintInput[] = [];
  for (const [path, role] of [...roles.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const confined = confineWorkspacePath(root, path);
    if (confined.status !== "accepted") continue;
    try {
      result.push({ path: confined.relativePath, role, contentHash: digestFile(confined.absolutePath) });
    } catch {
      // An unreadable input is simply not in the fingerprint.
    }
  }
  return result;
}

export function configFingerprintFromInputs(inputs: readonly MapFingerprintInput[]): string {
  const files = inputs
    .map((entry) => ({ path: entry.path, contentHash: entry.contentHash }))
    .sort((left, right) => left.path.localeCompare(right.path));
  return digestFileSet(files);
}

export interface WorkspaceAnalysis {
  readonly activeAdapters: readonly Adapter[];
  readonly enumeration: EnumeratedAdapters;
  readonly fingerprintInputs: readonly MapFingerprintInput[];
  readonly configFingerprint: string;
}

interface AnalysisCacheEntry {
  readonly signature: string;
  readonly envFingerprint: string | undefined;
  readonly walkVersion: number;
  readonly activeIds: readonly string[];
  readonly enumeration: EnumeratedAdapters;
  readonly testFiles: ReadonlySet<string>;
  readonly fingerprintInputs: readonly MapFingerprintInput[];
  readonly fingerprintStamps: readonly (readonly [string, string])[];
  readonly configFingerprint: string;
}

const ANALYSIS_CACHE = new Map<string, AnalysisCacheEntry>();
const ANALYSIS_CACHE_LIMIT = 32;
const ADAPTER_IDS = new WeakMap<Adapter, number>();
let NEXT_ADAPTER_ID = 1;

function adapterIdentity(adapter: Adapter): string {
  let id = ADAPTER_IDS.get(adapter);
  if (id === undefined) {
    id = NEXT_ADAPTER_ID;
    NEXT_ADAPTER_ID += 1;
    ADAPTER_IDS.set(adapter, id);
  }
  return `${adapter.id}@${adapter.version}#${String(id)}`;
}

function adapterSignature(adapters: readonly Adapter[]): string {
  return adapters
    .map((adapter) => adapterIdentity(adapter))
    .sort((left, right) => left.localeCompare(right))
    .join(",");
}

function absoluteFileStamp(absolutePath: string): string | undefined {
  try {
    const stat = statSync(absolutePath, { bigint: true });
    return `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.ino}`;
  } catch {
    return undefined;
  }
}

export interface WorkspaceAnalysisOptions {
  readonly changedFiles?: readonly string[];
  readonly envFingerprint?: string;
}

/**
 * Returns the workspace adapter analysis, reusing a validated cache entry when safe.
 * The cache is keyed by canonical workspace root and bounded to avoid unbounded growth.
 */
export function analyzeWorkspace(
  root: string,
  adapters: readonly Adapter[],
  options: WorkspaceAnalysisOptions = {},
): WorkspaceAnalysis {
  const signature = adapterSignature(adapters);
  const walk = walkWorkspaceFilesWithVersion(root);
  const changed = (options.changedFiles ?? [])
    .map((file) => normalizeRelativePath(file))
    .filter((file): file is string => file !== undefined);
  const cached = ANALYSIS_CACHE.get(root);
  let reuse = cached !== undefined;
  if (reuse && cached !== undefined) {
    if (
      cached.signature !== signature ||
      cached.envFingerprint !== options.envFingerprint ||
      cached.walkVersion !== walk.version
    ) {
      reuse = false;
    }
  }
  if (reuse && cached !== undefined) {
    for (const [path, stamp] of cached.fingerprintStamps) {
      if (absoluteFileStamp(join(root, path)) !== stamp) {
        reuse = false;
        break;
      }
    }
  }
  if (reuse && cached !== undefined) {
    const inputPaths = new Set(cached.fingerprintInputs.map((entry) => entry.path));
    if (changed.some((file) => inputPaths.has(file) || isConfigLikePath(file))) reuse = false;
  }
  if (!reuse || cached === undefined) {
    const activeAdapters = detectAvailableAdapters(root, adapters);
    const activeIds = activeAdapters.map((adapter) => adapter.id);
    const enumeration = enumerateAdapters(root, activeAdapters);
    const fingerprintInputs = collectAdapterFingerprintInputs(root, activeAdapters);
    const fingerprintStamps = fingerprintInputs.map(
      (entry) => [entry.path, absoluteFileStamp(join(root, entry.path)) ?? ""] as const,
    );
    const entry: AnalysisCacheEntry = {
      signature,
      envFingerprint: options.envFingerprint,
      walkVersion: walk.version,
      activeIds,
      enumeration,
      testFiles: new Set(enumeration.tests.map((ref) => normalizeRelativePath(ref.file)).filter((file): file is string => file !== undefined)),
      fingerprintInputs,
      fingerprintStamps,
      configFingerprint: configFingerprintFromInputs(fingerprintInputs),
    };
    ANALYSIS_CACHE.delete(root);
    ANALYSIS_CACHE.set(root, entry);
    if (ANALYSIS_CACHE.size > ANALYSIS_CACHE_LIMIT) {
      const oldest = ANALYSIS_CACHE.keys().next().value;
      if (oldest !== undefined) ANALYSIS_CACHE.delete(oldest);
    }
    return {
      activeAdapters,
      enumeration: entry.enumeration,
      fingerprintInputs: entry.fingerprintInputs,
      configFingerprint: entry.configFingerprint,
    };
  }

  // Validation passed except possibly work that only depends on changed files: decide whether
  // enumeration must be refreshed for changed test sources (Go/pytest/Rust parse test bodies).
  const byId = new Map(adapters.map((adapter) => [adapter.id, adapter]));
  const activeAdapters = cached.activeIds
    .map((id) => byId.get(id))
    .filter((adapter): adapter is Adapter => adapter !== undefined);
  const needsEnumeration =
    changed.some((file) => cached.testFiles.has(file)) ||
    (cached.activeIds.includes("rust") && changed.some((file) => file.endsWith(".rs")));
  let enumeration = cached.enumeration;
  let testFiles = cached.testFiles;
  const active = activeAdapters;
  const missingAdapter = active.length !== cached.activeIds.length;
  if (needsEnumeration || missingAdapter) {
    const reDetected = missingAdapter ? detectAvailableAdapters(root, adapters) : active;
    enumeration = enumerateAdapters(root, reDetected);
    testFiles = new Set(
      enumeration.tests.map((ref) => normalizeRelativePath(ref.file)).filter((file): file is string => file !== undefined),
    );
    const updated: AnalysisCacheEntry = {
      ...cached,
      activeIds: reDetected.map((adapter) => adapter.id),
      enumeration,
      testFiles,
    };
    ANALYSIS_CACHE.set(root, updated);
    return {
      activeAdapters: reDetected,
      enumeration,
      fingerprintInputs: cached.fingerprintInputs,
      configFingerprint: cached.configFingerprint,
    };
  }
  return {
    activeAdapters: active,
    enumeration,
    fingerprintInputs: cached.fingerprintInputs,
    configFingerprint: cached.configFingerprint,
  };
}

/** Clears cached workspace analyses (tests/diagnostics). */
export function clearWorkspaceAnalysisCache(): void {
  ANALYSIS_CACHE.clear();
}
