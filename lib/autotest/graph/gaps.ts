import type { GraphGap } from "./types.ts";

/**
 * Scoped map-gap classification (T8b).
 *
 * Global gaps mean the workspace graph itself cannot be trusted for any file, so selection
 * widens to the whole suite. Local gaps belong to one file/edge and are scoped to the tests
 * whose dependency closure includes that file (those tests become uncertain and are always
 * selected, never recycled). Unknown codes with a file are treated as global conservatively.
 */
export const GLOBAL_GAP_CODES = new Set<string>([
  "file-walk-limit",
  "adapter-enumeration-incomplete",
  "go-mod-missing",
  "tsconfig-unparseable",
]);

export const LOCAL_GAP_CODES = new Set<string>([
  "unsupported-language",
  "read-error",
  "oversized-file",
  "dynamic-import",
  "dynamic-require",
  "unresolved-import",
  "unresolved-path-alias",
  "dynamic-python-import",
  "unresolved-module",
  "unresolved-local-package",
  "dynamic-subtest",
  "parse-error",
  "rust-module-unresolved",
  "rust-include-unresolved",
  "missing-dependency",
  "test-file-missing",
  "max-depth-exceeded",
  "max-dependencies-exceeded",
]);

/** Closure-generated gaps (not extraction gaps) that are stored on the test's uncertainty. */
export const CLOSURE_GAP_CODES = new Set<string>([
  "test-file-missing",
  "max-depth-exceeded",
  "max-dependencies-exceeded",
]);

/** Gaps that indicate a file's static extraction may be missing a dynamic/unresolved edge. */
export const UNRESOLVED_EDGE_GAP_CODES = new Set<string>([
  "dynamic-import",
  "dynamic-require",
  "unresolved-import",
  "unresolved-path-alias",
  "dynamic-python-import",
  "unresolved-module",
  "unresolved-local-package",
  "rust-module-unresolved",
  "rust-include-unresolved",
  "missing-dependency",
]);

/** Gaps whose presence newly depends on files that may be added or deleted. */
export const RESOLUTION_GAP_CODES = new Set<string>([
  "unresolved-import",
  "unresolved-path-alias",
  "unresolved-module",
  "unresolved-local-package",
  "rust-module-unresolved",
  "missing-dependency",
]);

export function isGlobalGap(gap: Pick<GraphGap, "code" | "file">): boolean {
  if (GLOBAL_GAP_CODES.has(gap.code)) return true;
  if (gap.file === undefined || gap.file.length === 0) return true;
  return !LOCAL_GAP_CODES.has(gap.code);
}

export function isLocalGap(gap: Pick<GraphGap, "code" | "file">): boolean {
  return !isGlobalGap(gap);
}
