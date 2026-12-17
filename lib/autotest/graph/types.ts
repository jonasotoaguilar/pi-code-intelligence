import type { FingerprintRole } from "../adapters/types.ts";
import type { FileDigestEntry } from "../fingerprints.ts";
import type { TestGranularity, TestKind } from "../types.ts";

/** Languages with a static extractor in our own layer. */
export type SourceLanguage = "js" | "python" | "go" | "rust" | "unknown";

export type GraphGapCode =
  | "unsupported-language"
  | "read-error"
  | "oversized-file"
  | "dynamic-import"
  | "dynamic-require"
  | "unresolved-import"
  | "unresolved-path-alias"
  | "tsconfig-unparseable"
  | "dynamic-python-import"
  | "unresolved-module"
  | "go-mod-missing"
  | "unresolved-local-package"
  | "parse-error"
  | "rust-module-unresolved"
  | "rust-include-unresolved"
  | "missing-dependency"
  | "file-walk-limit"
  | "adapter-enumeration-incomplete"
  | "test-file-missing"
  | "max-depth-exceeded"
  | "max-dependencies-exceeded";

export interface GraphGap {
  readonly code: GraphGapCode | string;
  readonly detail: string;
  readonly file?: string;
}

export interface FileDependencyResult {
  readonly file: string;
  readonly language: SourceLanguage;
  readonly supported: boolean;
  readonly dependencies: readonly string[];
  readonly gaps: readonly GraphGap[];
  readonly externalImports?: readonly string[];
}

export interface ExtractFileOptions {
  readonly files?: readonly string[];
  readonly maxFiles?: number;
  readonly maxFileBytes?: number;
}

export interface MapFingerprintInput {
  readonly path: string;
  readonly role: FingerprintRole;
  readonly contentHash: string;
}

export interface TestMapMetadata {
  readonly workspaceId: string;
  readonly adapterSet: string;
  readonly mapFingerprint: string;
  readonly envFingerprint?: string;
  readonly builtAt: number;
  readonly updatedAt: number;
  readonly complete: boolean;
  readonly graphVersion: string;
  readonly buildGaps: readonly GraphGap[];
  readonly fingerprintInputs: readonly MapFingerprintInput[];
}

export interface TestMapFileRecord {
  readonly path: string;
  readonly language: string;
  readonly contentHash: string;
  readonly supported: boolean;
  readonly inGraph: boolean;
}

export interface TestMapEdgeRecord {
  readonly from: string;
  readonly to: string;
}

export interface TestMapGapRecord {
  readonly file: string;
  readonly code: string;
  readonly detail: string;
}

export interface TestMapTestRef {
  readonly testId: string;
  readonly adapterId: string;
  readonly file: string;
  readonly name: string;
  readonly symbol?: string | null;
  readonly kind: TestKind;
  readonly granularity: TestGranularity;
  /** True when the test closure contains a local gap or exceeded a closure bound. */
  readonly uncertain?: boolean;
  /** Gap details explaining why the closure is uncertain. */
  readonly uncertainty?: readonly TestMapGapRecord[];
}

export interface TestMapTestRecord extends TestMapTestRef {
  readonly dependencyDigest: string;
  readonly dependencies: readonly FileDigestEntry[];
  readonly uncertain: boolean;
  readonly uncertainty: readonly TestMapGapRecord[];
}

export interface TestMapSnapshot {
  readonly metadata: TestMapMetadata;
  readonly files: readonly TestMapFileRecord[];
  readonly edges: readonly TestMapEdgeRecord[];
  readonly gaps: readonly TestMapGapRecord[];
  readonly tests: readonly TestMapTestRecord[];
}

export interface WriteTestMapInput {
  readonly workspace: { readonly id: string; readonly root: string };
  readonly metadata: Omit<TestMapMetadata, "workspaceId">;
  readonly files: readonly TestMapFileRecord[];
  readonly edges: readonly TestMapEdgeRecord[];
  readonly gaps: readonly TestMapGapRecord[];
  readonly tests: readonly TestMapTestRecord[];
}

export interface WriteTestMapResult {
  readonly files: number;
  readonly edges: number;
  readonly gaps: number;
  readonly tests: number;
}

export interface TestMapIncrementalInput {
  readonly workspace: { readonly id: string; readonly root: string };
  readonly metadata: Omit<TestMapMetadata, "workspaceId">;
  readonly upsertFiles: readonly TestMapFileRecord[];
  readonly deleteFiles: readonly string[];
  readonly deleteEdgesFrom: readonly string[];
  readonly deleteEdgesTo: readonly string[];
  readonly upsertEdges: readonly TestMapEdgeRecord[];
  readonly deleteGapsFiles: readonly string[];
  readonly upsertGaps: readonly TestMapGapRecord[];
  readonly deleteTests: readonly string[];
  readonly upsertTests: readonly TestMapTestRecord[];
}

export interface TestMapIncrementalResult {
  readonly filesUpserted: number;
  readonly filesDeleted: number;
  readonly edgesUpserted: number;
  readonly edgesDeleted: number;
  readonly gapsUpserted: number;
  readonly gapsDeleted: number;
  readonly testsUpserted: number;
  readonly testsDeleted: number;
  readonly dependenciesUpserted: number;
}

export interface TestMapAffectedQuery {
  readonly workspaceId: string;
  readonly files: readonly string[];
  readonly maxTests?: number;
  readonly envFingerprint?: string;
}

export interface TestMapAffectedResult {
  readonly metadata: TestMapMetadata | undefined;
  readonly changedFiles: readonly TestMapFileRecord[];
  readonly changedGaps: readonly TestMapGapRecord[];
  readonly tests: readonly TestMapTestRef[];
  readonly matchedCount: number;
  readonly matchedFileCount: number;
  readonly uncertainCount?: number;
  readonly totalTests: number;
  readonly kindCounts: Readonly<Record<TestKind, number>>;
  readonly truncated: boolean;
}

export type SelectionCompleteness = "complete" | "partial" | "unknown";

export interface SelectionReason {
  readonly code: string;
  readonly detail: string;
  readonly files?: readonly string[];
}

export interface SelectionGap {
  readonly code: string;
  readonly detail: string;
  readonly file?: string;
}
