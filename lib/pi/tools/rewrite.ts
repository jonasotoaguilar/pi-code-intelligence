/**
 * The `rewrite` preview factory (T2, S1-S2; syntax-aware form T3, S2-S3): a bounded,
 * preview-only literal replacement across an explicitly scoped set of files in the current
 * workspace, plus a mutually exclusive syntax-aware form (`pattern`/`replacement`) that
 * matches one AST node per match in the registered grammars' files (JS/TS/TSX/JSX builtin;
 * Python, Rust, Go, Java, C, C++, C#, Ruby, Lua, Bash, JSON and YAML via optional dynamic
 * `@ast-grep/lang-*` grammars; other extensions surface as unsupported-language), through the lazy
 * optional backend in `rewrite-ast.ts` (literal preview never loads it).
 *
 * This factory is deliberately unregistered: no composition wires it to a host, there is no
 * apply mode, and `execute` never writes. A preview names deterministic targets (repo-relative
 * path, occurrence count, bounded before/after change snippets anchored at the first change)
 * plus, per target, the snapshot information a later apply slice needs to revalidate the bytes
 * it previewed — the SHA-256 and byte length of the exact bytes read — without carrying a copy
 * of the file content beyond the bounded snippets.
 *
 * Confinement is not a write grant: `lib/workspace/scope.ts` authorizes *reads* inside declared
 * roots, and this preview only reads. The approved root is the current workspace resolved
 * through the injected `resolveWorkspace`; the scope must be a workspace-relative path the
 * caller names explicitly (there is no whole-workspace default), normalized once and used in
 * that spelling for confinement, policy and scan paths alike. Symlink entries are never
 * followed during discovery, and the existing sensitive/ignore policy is consulted by entry
 * name before any candidate is opened.
 *
 * Bounds are enforced before allocation wherever the preview controls it: the replacement
 * input is byte-capped before any file is touched, directory enumeration streams through
 * `opendir` and stops collecting past the entry bound, and candidates are read only through
 * the bounded reader in `rewrite-file.ts` (shared with a future apply slice): an opened
 * candidate is accounted once per attempt and every byte read is charged — including reads
 * that are then rejected — with each file's size plus its sentinel byte reserved inside the
 * declared scan limit before reading, so rejects cannot collectively overrun it. The full
 * transformed text is never materialized — a worst-case output guard is computed from the
 * occurrence count first, and only a bounded sample around the first change is rendered.
 * No portable atomicity against hostile concurrent namespace changes is claimed; see the
 * residual note in `rewrite-file.ts`.
 *
 * Coverage honesty: deliberate policy exclusions (symlink, sensitive, ignored) are named in
 * `ineligible` and do not by themselves make the preview incomplete. Eligible entries that
 * could not be inspected (unreadable, too-large, invalid UTF-8, unsupported, multiply linked,
 * or carrying a non-portable unsupported-path spelling)
 * and exhausted caps set `coverageIncomplete` and make `complete` false, so absence from
 * `targets` is never conflated with "no match".
 */

import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { lstat, opendir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import Type from "typebox";

import type { WorkspaceIdentity } from "../../../contracts/workspace.ts";
import {
  comparePaths,
  isIgnoredDirectory,
  isIgnoredFile,
  isSensitiveFile,
} from "../../providers/knowledge/policy.ts";
import type { WorkspaceResolution } from "../../workspace/identity.ts";
import { resolveReadablePath } from "../../workspace/scope.ts";
import {
  ALL_AST_GRAMMARS,
  astGrammarForPath,
  availableAstGrammars,
  compileAstPattern,
  ensureAstLanguage,
  findAstSpans,
  loadDefaultAstGrepBackend,
  replacementRefsForGrammar,
  spanSignatureForSpans,
  validateAstPattern,
  REWRITE_AST_BACKEND_UNAVAILABLE_MESSAGE,
  type AstBackendLoader,
  type AstCaptureRef,
  type AstCompiledPattern,
  type AstGrepBackend,
  type AstGrammarId,
} from "./rewrite-ast.ts";
import { findLiteralOccurrences, normalizeToLF } from "./literal-replacements.ts";
import { createBoundedReadBudget, readRegularFileBounded } from "./rewrite-file.ts";
import type { BoundedReadBudget } from "./rewrite-file.ts";
import {
  buildChangeSample,
  buildSpansChangeSample,
  layoutRewriteSpanShapes,
  REWRITE_PREVIEW_MAX_PREVIEW_CHARS,
} from "./rewrite-sample.ts";
import { cwdOf } from "./session-context.ts";

export const REWRITE_TOOL_NAME = "rewrite";

/** Sample bounds live with the sample builder; re-exported here for the preview's public surface. */
export {
  REWRITE_PREVIEW_MAX_OUTPUT_CHARS_PER_FILE,
  REWRITE_PREVIEW_MAX_PREVIEW_CHARS,
  REWRITE_PREVIEW_SNIPPET_CONTEXT_CHARS,
} from "./rewrite-sample.ts";

/** Targets one preview may name; a further match caps the preview instead of extending it. */
export const REWRITE_PREVIEW_MAX_TARGETS = 20;

/** Files one preview may open and scan for matches. */
export const REWRITE_PREVIEW_MAX_SCANNED_FILES = 200;

/** Directory entries one preview may visit while discovering candidates. */
export const REWRITE_PREVIEW_MAX_ENTRIES = 1_000;

/** Bytes one candidate file may carry and still be opened for matching. */
export const REWRITE_PREVIEW_MAX_PER_FILE_BYTES = 262_144;

/** Total bytes one preview may charge across all candidates, rejected reads included. */
export const REWRITE_PREVIEW_MAX_SCAN_BYTES = 2_097_152;

/** Bytes of `oldText` plus `newText` one preview may carry; refused before any scan. */
export const REWRITE_PREVIEW_MAX_REPLACEMENT_BYTES = 65_536;

const OPERATION_ABORTED = "Operation aborted";

export const REWRITE_SCOPE_REQUIRED_MESSAGE =
  'rewrite: "scope" is required; name a workspace-relative directory or file to preview — there is no default whole-workspace search.';

export const REWRITE_OLD_TEXT_TYPE_MESSAGE = "rewrite: oldText and newText must be strings.";

export const REWRITE_OLD_EMPTY_MESSAGE = "rewrite: oldText must not be empty; nothing was scanned.";

export const REWRITE_IDENTICAL_MESSAGE =
  "rewrite: oldText and newText are identical after line-ending normalization; nothing was scanned.";

export const REWRITE_UNPAIRED_SURROGATE_MESSAGE =
  "rewrite: oldText and newText must not contain unpaired UTF-16 surrogates; nothing was scanned.";

export const REWRITE_AST_PATTERN_EMPTY_MESSAGE =
  "rewrite: pattern must not be empty (empty or whitespace-only); nothing was scanned.";

export const REWRITE_AST_IDENTICAL_MESSAGE =
  "rewrite: pattern and replacement are identical after line-ending normalization (a no-op); nothing was scanned.";

export const REWRITE_AST_TEXT_TYPE_MESSAGE = "rewrite: pattern and replacement must be strings.";

export const REWRITE_AST_SURROGATE_MESSAGE =
  "rewrite: pattern and replacement must not contain unpaired UTF-16 surrogates; nothing was scanned.";

export const REWRITE_AST_FORM_MESSAGE =
  "rewrite: the only preview forms are {scope, oldText, newText} (literal) or {scope, pattern, replacement} " +
  "(syntax-aware); the literal and syntax-aware fields are mutually exclusive; nothing was scanned.";

/** The oversized refusal for the syntax-aware pair, mirroring the literal pair's bound and wording. */
export function rewriteAstPairTooLargeMessage(bytes: number): string {
  return (
    `rewrite: pattern plus replacement carry ${String(bytes)} bytes, over the ` +
    `${String(REWRITE_PREVIEW_MAX_REPLACEMENT_BYTES)}-byte bound; nothing was scanned.`
  );
}

/**
 * True when a repo-relative path (or one of its names) has no single portable canonical
 * spelling: a `\\` that is a separator on Windows, or a `:` that introduces a Windows drive
 * or alternate-stream spelling. Such a name is refused by both preview and apply.
 */
export function hasUnsupportedPathSpelling(path: string): boolean {
  return path.includes("\\") || path.includes(":");
}

export function rewriteReplacementTooLargeMessage(bytes: number): string {
  return (
    `rewrite: oldText plus newText carry ${String(bytes)} bytes, over the ` +
    `${String(REWRITE_PREVIEW_MAX_REPLACEMENT_BYTES)}-byte bound; nothing was scanned.`
  );
}

export function rewriteScopeDeniedMessage(scope: string): string {
  return (
    `rewrite: scope "${scope}" is outside the workspace or resolves through a symlink; ` +
    "pass a workspace-relative path inside the workspace that is not a symlink; nothing was previewed."
  );
}

export function rewriteScopeNotFoundMessage(scope: string): string {
  return (
    `rewrite: scope "${scope}" was not found in the workspace; ` +
    "check that scope is an existing workspace-relative path; nothing was previewed."
  );
}

export function rewriteTargetCapMessage(maxTargets: number): string {
  return (
    `rewrite preview capped: more than ${String(maxTargets)} target(s) match; ` +
    "the preview is incomplete and further targets exist beyond the cap."
  );
}

export function rewriteScanCapMessage(detail: string): string {
  return `rewrite preview capped: ${detail}; the preview is incomplete.`;
}

/**
 * The flat preview input: one explicit scope and exactly one form — the literal pair
 * (`oldText`/`newText`) or the syntax-aware pair (`pattern`/`replacement`). The façade
 * enforces the same exclusivity for the registered tool.
 */
export interface RewritePreviewInput {
  readonly scope?: string;
  readonly oldText?: string;
  readonly newText?: string;
  readonly pattern?: string;
  readonly replacement?: string;
}

export const RewritePreviewInputSchema = Type.Object({
  scope: Type.String({
    minLength: 1,
    description:
      "Workspace-relative directory or file to preview in. Required; there is no default whole-workspace search.",
  }),
  oldText: Type.Optional(
    Type.String({ description: "Literal text to find, case-sensitive; every occurrence is counted." }),
  ),
  newText: Type.Optional(
    Type.String({ description: "Literal replacement text for each occurrence in the preview." }),
  ),
  pattern: Type.Optional(
    Type.String({
      description:
        "Syntax-aware AST pattern matching one code node, with $NAME/$$$NAME captures " +
        "(syntax-aware form; mutually exclusive with oldText/newText).",
    }),
  ),
  replacement: Type.Optional(
    Type.String({
      description:
        "Replacement template for matched AST nodes; $NAME/$$$NAME refer to pattern captures " +
        "(an empty string deletes the matched node).",
    }),
  ),
});

/** Snapshot of the exact bytes one target was previewed from, for a later apply to revalidate. */
export interface RewritePreviewSnapshot {
  readonly contentHash: string;
  readonly byteLength: number;
}

/**
 * One file the preview would change: where, how often, and bounded before/after snippets
 * anchored at the first change. The omitted counts are exact
 * character counts of the transformed text (BOM excluded) before/after the shown window, so
 * `omittedBeforeChars + afterPreview-content length + omittedAfterChars` is the full length.
 */
export interface RewritePreviewTarget {
  readonly path: string;
  readonly occurrences: number;
  readonly beforePreview: string;
  readonly afterPreview: string;
  readonly previewTruncated: boolean;
  readonly omittedBeforeChars: number;
  readonly omittedOriginalAfterChars: number;
  readonly omittedAfterChars: number;
  /** Exact length, in characters, of the full transformed content (BOM excluded). */
  readonly transformedLengthChars: number;
  /** True when the worst-case output guard exceeded its bound; only the sample was rendered. */
  readonly outputExceedsBound: boolean;
  readonly snapshot: RewritePreviewSnapshot;
  /** AST form only: nested/overlapping matches skipped because an outer match claimed their span. */
  readonly skippedNestedMatches?: number;
  /** AST form only: deterministic signature of the kept spans, frozen into the apply plan. */
  readonly spanSignature?: string;
}

export type RewriteIneligibleReason =
  | "symlink"
  | "sensitive"
  | "ignored"
  | "hardlink"
  | "too-large"
  | "invalid-utf8"
  | "unsupported-entry"
  | "unsupported-path"
  | "unsupported-language"
  | "unreadable";

/** Reasons that are deliberate policy (`complete` may stay true) versus failed inspection. */
const COVERAGE_INCOMPLETE_REASONS: ReadonlySet<RewriteIneligibleReason> = new Set([
  "hardlink",
  "too-large",
  "invalid-utf8",
  "unsupported-entry",
  "unsupported-path",
  "unreadable",
]);

/** One entry the preview surfaced but did not open (or, for invalid UTF-8, could not use). */
export interface RewriteIneligibleEntry {
  readonly path: string;
  readonly reason: RewriteIneligibleReason;
}

export interface RewritePreviewDetails {
  readonly preview: true;
  /** Present (`"ast"`) only for the syntax-aware form; literal previews omit it. */
  readonly mode?: "ast";
  /** True only when coverage is complete: no cap hit and no eligible entry left uninspected. */
  readonly complete: boolean;
  /** True when a bound (entries, files, bytes, targets) stopped the preview early. */
  readonly capped: boolean;
  readonly capReason?: string;
  /** True when eligible entries could not be inspected or a cap was exhausted. */
  readonly coverageIncomplete: boolean;
  readonly incompleteReason?: string;
  readonly scope: string;
  readonly targets: readonly RewritePreviewTarget[];
  readonly ineligible: readonly RewriteIneligibleEntry[];
  /** Opened candidates accounted once per attempt, rejected reads included. */
  readonly scannedFiles: number;
  /** Bytes actually read and charged, rejected reads included; never over the scan bound. */
  readonly scannedBytes: number;
}

export interface RewritePreviewDeps {
  /** Canonical workspace of the call cwd; the composition reuses its own resolver cache. */
  resolveWorkspace(cwd: string): Promise<WorkspaceResolution>;
  /** Test seam for the optional AST backend; production uses the lazy `@ast-grep/napi` loader. */
  loadAstBackend?: AstBackendLoader;
}

type RewriteExecute = NonNullable<
  ToolDefinition<typeof RewritePreviewInputSchema, RewritePreviewDetails>["execute"]
>;

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new Error(OPERATION_ABORTED);
}

/**
 * The scope as segments, or `undefined` when it is not a plain workspace-relative path: absolute
 * (POSIX or Windows form), empty, or carrying a `..` segment. Callers deny on `undefined`
 * before any filesystem access beyond the workspace resolver's own confinement check.
 */
function scopeSegments(scope: string): string[] | undefined {
  if (isAbsolute(scope) || /^[a-zA-Z]:[\\/]/.test(scope) || scope.startsWith("\\\\")) {
    return undefined;
  }
  const segments = scope.split(/[\\/]+/).filter((segment) => segment !== "" && segment !== ".");
  if (segments.length === 0) {
    const trimmed = scope.trim();
    return trimmed === "." || trimmed === "./" ? [] : undefined;
  }
  if (segments.includes("..")) {
    return undefined;
  }
  return segments;
}

function dirIneligibleReason(name: string): RewriteIneligibleReason | undefined {
  if (hasUnsupportedPathSpelling(name)) return "unsupported-path";
  if (isSensitiveFile(name)) return "sensitive";
  if (isIgnoredDirectory(name) || isIgnoredFile(name)) return "ignored";
  return undefined;
}

function fileIneligibleReason(name: string): RewriteIneligibleReason | undefined {
  if (hasUnsupportedPathSpelling(name)) return "unsupported-path";
  if (isSensitiveFile(name)) return "sensitive";
  if (isIgnoredFile(name)) return "ignored";
  return undefined;
}

/** Per-preview syntax-aware state: the loaded backend plus per-grammar compile caches. */
interface AstPreviewState {
  readonly backend: AstGrepBackend;
  readonly pattern: string;
  readonly replacement: string;
  readonly compiledByGrammar: Map<AstGrammarId, AstCompiledPattern>;
  readonly refsByGrammar: Map<AstGrammarId, readonly AstCaptureRef[]>;
  /** Grammars already confirmed available through the backend's capability hook this preview. */
  readonly ensuredGrammars: Set<AstGrammarId>;
  /** Grammars whose pattern/replacement pair already validated exactly (bound refs included). */
  readonly validatedGrammars: Set<AstGrammarId>;
}

interface PreviewState {
  /** Canonical workspace root the opened files must stay confined to. */
  readonly canonicalRoot: string;
  /** Literal pair (empty strings in AST form, where `ast` carries the pair instead). */
  readonly normalizedOld: string;
  readonly normalizedNew: string;
  readonly ast?: AstPreviewState;
  readonly signal: AbortSignal | undefined;
  readonly targets: RewritePreviewTarget[];
  readonly ineligible: RewriteIneligibleEntry[];
  /** Shared reader budget: opened candidates and bytes read, rejects included. */
  readonly budget: BoundedReadBudget;
  entriesVisited: number;
  capped: boolean;
  capReason?: string;
  eligibleIncomplete: boolean;
}

function cap(state: PreviewState, reason: string): void {
  state.capped = true;
  state.capReason = reason;
}

function markIneligible(state: PreviewState, path: string, reason: RewriteIneligibleReason): void {
  state.ineligible.push({ path, reason });
  if (COVERAGE_INCOMPLETE_REASONS.has(reason)) {
    state.eligibleIncomplete = true;
  }
}

/**
 * Scans one already-policy-checked candidate through the shared bounded reader
 * (`rewrite-file.ts`): the reader owns the open, identity, canonical-name and byte-budget
 * invariants — including charging opened candidates and bytes read on rejected reads — and
 * this function owns only what a preview does with the bytes: UTF-8 validation, matching and
 * the bounded change sample. The candidate's canonical name is its workspace-relative path
 * under the canonical root, so the reader can require that exact name rather than accepting
 * any inside-root resolution.
 */
async function scanFile(state: PreviewState, absolutePath: string, repoPath: string): Promise<void> {
  throwIfAborted(state.signal);
  // AST form: an extension outside the grammar allowlist is surfaced by name before the
  // file is opened or charged to the scan budget — never silently skipped.
  if (state.ast !== undefined && astGrammarForPath(repoPath) === undefined) {
    markIneligible(state, repoPath, "unsupported-language");
    return;
  }
  const canonicalPath = join(state.canonicalRoot, ...repoPath.split("/"));
  const result = await readRegularFileBounded({
    absolutePath,
    canonicalPath,
    canonicalRoot: state.canonicalRoot,
    budget: state.budget,
    signal: state.signal,
  });
  if (result.status === "capped") {
    cap(
      state,
      rewriteScanCapMessage(
        result.reason === "files"
          ? `more than ${String(REWRITE_PREVIEW_MAX_SCANNED_FILES)} files would be scanned`
          : `more than ${String(REWRITE_PREVIEW_MAX_SCAN_BYTES)} bytes would be scanned`,
      ),
    );
    return;
  }
  if (result.status === "ineligible") {
    markIneligible(state, repoPath, result.reason);
    return;
  }
  const rawBytes = result.bytes;
  // The same guard `replace_all` applies: a lossy decode must never become a preview of
  // bytes that cannot be written back. Validated once, then decoded once.
  if (!isUtf8(rawBytes)) {
    markIneligible(state, repoPath, "invalid-utf8");
    return;
  }
  const raw = rawBytes.toString("utf-8");
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const content = bom === "" ? raw : raw.slice(1);
  if (state.ast !== undefined) {
    // An empty/whitespace-only file contains no code node in any grammar, so it can neither
    // match nor meaningfully validate the pair; skipping it here keeps an empty sibling
    // (e.g. an empty .json beside python targets) from aborting the whole preview.
    if (content.trim() === "") return;
    const grammar = astGrammarForPath(repoPath) as AstGrammarId;
    const ast = state.ast;
    // A grammar that is registered by extension but whose package/backend is unavailable
    // refuses the whole preview by name here (unsupported-language) rather than being
    // silently skipped or matched with the wrong grammar.
    if (!ast.ensuredGrammars.has(grammar)) {
      await ensureAstLanguage(ast.backend, grammar);
      ast.ensuredGrammars.add(grammar);
    }
    // The any-of directory validation above can pass vacuously under a permissive grammar
    // (e.g. a YAML scalar swallowing `log($A)`), so the file's own grammar validates the pair
    // exactly — unbound/kind-mismatched refs refuse here, before matching this file.
    if (!ast.validatedGrammars.has(grammar)) {
      validateAstPattern(ast.backend, ast.pattern, ast.replacement, [grammar]);
      ast.validatedGrammars.add(grammar);
    }
    let compiled = ast.compiledByGrammar.get(grammar);
    if (compiled === undefined) {
      compiled = compileAstPattern(ast.backend, grammar, ast.pattern);
      ast.compiledByGrammar.set(grammar, compiled);
    }
    let refs = ast.refsByGrammar.get(grammar);
    if (refs === undefined) {
      refs = replacementRefsForGrammar(ast.backend, grammar, ast.replacement);
      ast.refsByGrammar.set(grammar, refs);
    }
    // Parse/grammar refusals from the matcher propagate: the preview refuses whole rather
    // than reporting a broken tree as "no match". The matcher streams matches under the
    // output bound: `planSpans` is absent for over-bound targets (no rendered text retained
    // beyond the bound), where exact figures come from the arithmetic span shapes and the
    // sample from the bounded retained prefix.
    const scan = findAstSpans({
      backend: ast.backend,
      grammar,
      patternConfig: compiled.config,
      literalGuards: compiled.literalGuards,
      extendMatchEndToSemicolon: compiled.extendMatchToSemicolon,
      replacement: ast.replacement,
      replacementRefs: refs,
      normalizedSource: normalizeToLF(content),
      pathLabel: repoPath,
    });
    if (scan.occurrences === 0) {
      return;
    }
    if (scan.occurrences > REWRITE_PREVIEW_MAX_PER_FILE_BYTES) {
      cap(state, rewriteScanCapMessage(`more than ${String(REWRITE_PREVIEW_MAX_PER_FILE_BYTES)} match(es) in ${repoPath}`));
      return;
    }
    if (state.targets.length >= REWRITE_PREVIEW_MAX_TARGETS) {
      cap(state, rewriteTargetCapMessage(REWRITE_PREVIEW_MAX_TARGETS));
      return;
    }
    const sample =
      scan.planSpans !== undefined
        ? buildSpansChangeSample(content, bom, scan.planSpans)
        : buildSpansChangeSample(content, bom, scan.sampleSpans, layoutRewriteSpanShapes(content, scan.spanShapes));
    state.targets.push({
      path: repoPath,
      occurrences: scan.occurrences,
      beforePreview: sample.beforePreview,
      afterPreview: sample.afterPreview,
      previewTruncated:
        sample.omittedBeforeChars > 0 || sample.omittedOriginalAfterChars > 0 || sample.omittedAfterChars > 0,
      omittedBeforeChars: sample.omittedBeforeChars,
      omittedOriginalAfterChars: sample.omittedOriginalAfterChars,
      omittedAfterChars: sample.omittedAfterChars,
      transformedLengthChars: sample.transformedLengthChars,
      outputExceedsBound: sample.outputExceedsBound,
      snapshot: {
        contentHash: createHash("sha256").update(rawBytes).digest("hex"),
        byteLength: rawBytes.length,
      },
      skippedNestedMatches: scan.skippedNestedMatches,
      // Over-bound targets retain no rendered span set, hence carry no signature (and the
      // façade issues them no plan); within-bound targets freeze the exact signature.
      ...(scan.planSpans === undefined ? {} : { spanSignature: spanSignatureForSpans(scan.planSpans) }),
    });
    return;
  }
  const matches = findLiteralOccurrences(normalizeToLF(content), state.normalizedOld);
  if (matches.length === 0) {
    return;
  }
  if (state.targets.length >= REWRITE_PREVIEW_MAX_TARGETS) {
    cap(state, rewriteTargetCapMessage(REWRITE_PREVIEW_MAX_TARGETS));
    return;
  }
  const sample = buildChangeSample(content, bom, matches, state.normalizedOld.length, state.normalizedNew);
  state.targets.push({
    path: repoPath,
    occurrences: matches.length,
    beforePreview: sample.beforePreview,
    afterPreview: sample.afterPreview,
    previewTruncated:
      sample.omittedBeforeChars > 0 || sample.omittedOriginalAfterChars > 0 || sample.omittedAfterChars > 0,
    omittedBeforeChars: sample.omittedBeforeChars,
    omittedOriginalAfterChars: sample.omittedOriginalAfterChars,
    omittedAfterChars: sample.omittedAfterChars,
    transformedLengthChars: sample.transformedLengthChars,
    outputExceedsBound: sample.outputExceedsBound,
    snapshot: {
      contentHash: createHash("sha256").update(rawBytes).digest("hex"),
      byteLength: rawBytes.length,
    },
  });
}

interface CollectedEntry {
  readonly name: string;
  readonly symbolicLink: boolean;
  readonly directory: boolean;
  readonly file: boolean;
}

/**
 * Deterministic depth-first walk in codepoint order. Enumeration streams through `opendir`
 * and the collection stops at the entry bound instead of materializing a whole directory;
 * symlink, sensitive and ignored entries are recorded by name and never opened or descended
 * into, and a directory that cannot be opened is surfaced as unreadable coverage loss.
 */
async function walk(state: PreviewState, absoluteDir: string, repoDir: string): Promise<void> {
  let dir;
  try {
    dir = await opendir(absoluteDir);
  } catch {
    throwIfAborted(state.signal);
    markIneligible(state, repoDir === "" ? "." : repoDir, "unreadable");
    return;
  }
  const collected: CollectedEntry[] = [];
  let enumerationCapped = false;
  try {
    for await (const entry of dir) {
      throwIfAborted(state.signal);
      state.entriesVisited += 1;
      if (state.entriesVisited > REWRITE_PREVIEW_MAX_ENTRIES) {
        cap(state, rewriteScanCapMessage(`more than ${String(REWRITE_PREVIEW_MAX_ENTRIES)} entries would be visited`));
        enumerationCapped = true;
        break;
      }
      collected.push({
        name: entry.name,
        symbolicLink: entry.isSymbolicLink(),
        directory: entry.isDirectory(),
        file: entry.isFile(),
      });
    }
  } catch {
    throwIfAborted(state.signal);
    markIneligible(state, repoDir === "" ? "." : repoDir, "unreadable");
    return;
  } finally {
    await dir.close().catch(() => undefined);
  }
  if (enumerationCapped) return;
  collected.sort((left, right) => comparePaths(left.name, right.name));
  for (const entry of collected) {
    if (state.capped) return;
    throwIfAborted(state.signal);
    const repoPath = repoDir === "" ? entry.name : `${repoDir}/${entry.name}`;
    const absolutePath = join(absoluteDir, entry.name);
    if (entry.symbolicLink) {
      markIneligible(state, repoPath, "symlink");
      continue;
    }
    if (hasUnsupportedPathSpelling(entry.name)) {
      markIneligible(state, repoPath, "unsupported-path");
      continue;
    }
    if (entry.directory) {
      const reason = dirIneligibleReason(entry.name);
      if (reason !== undefined) {
        markIneligible(state, repoPath, reason);
        continue;
      }
      await walk(state, absolutePath, repoPath);
      continue;
    }
    if (entry.file) {
      const reason = fileIneligibleReason(entry.name);
      if (reason !== undefined) {
        markIneligible(state, repoPath, reason);
        continue;
      }
      await scanFile(state, absolutePath, repoPath);
      continue;
    }
    markIneligible(state, repoPath, "unsupported-entry");
  }
}

function previewText(details: RewritePreviewDetails): string {
  const totalOccurrences = details.targets.reduce((sum, target) => sum + target.occurrences, 0);
  const lines: string[] = [
    `[rewrite preview${details.mode === "ast" ? " (syntax-aware)" : ""}: scope "${details.scope}" — ${String(details.targets.length)} target(s), ` +
      `${String(totalOccurrences)} occurrence(s); no files were changed]`,
  ];
  for (const [position, target] of details.targets.entries()) {
    lines.push(
      `[rewrite preview ${String(position + 1)}/${String(details.targets.length)}: ${target.path} — ` +
        `${String(target.occurrences)} occurrence(s)]`,
    );
    lines.push(`[before: ${target.path}]`);
    lines.push(target.beforePreview);
    lines.push(`[after: ${target.path}]`);
    lines.push(target.afterPreview);
    if ((target.skippedNestedMatches ?? 0) > 0) {
      lines.push(
        `[rewrite preview: ${String(target.skippedNestedMatches)} nested/overlapping match(es) skipped in ${target.path}; the outermost match wins]`,
      );
    }
    if (target.previewTruncated) {
      lines.push(
        `[preview truncated for ${target.path}: bound ${String(REWRITE_PREVIEW_MAX_PREVIEW_CHARS)} characters ` +
          `per snippet; omitted ${String(target.omittedBeforeChars)} character(s) before and ` +
          `${String(target.omittedOriginalAfterChars)} character(s) after in the original; ` +
          `${String(target.omittedAfterChars)} character(s) after in the result]`,
      );
    }
  }
  for (const entry of details.ineligible) {
    lines.push(`[rewrite preview ineligible: ${entry.path} (${entry.reason})]`);
  }
  if (details.incompleteReason !== undefined) {
    lines.push(`[rewrite preview incomplete: ${details.incompleteReason}]`);
  }
  if (details.capped) {
    lines.push(`[rewrite preview incomplete: ${details.capReason ?? "a bound was reached"}]`);
  }
  return lines.join("\n");
}

/**
 * The preview factory. Unregistered by design in this slice: the composition decides if and
 * when a later apply slice registers it, behind the host's tool permissions.
 */
export function createRewritePreviewTool(
  deps: RewritePreviewDeps,
): ToolDefinition<typeof RewritePreviewInputSchema, RewritePreviewDetails> {
  const execute: RewriteExecute = async (_toolCallId, params, signal, _onUpdate, ctx) => {
    throwIfAborted(signal);
    const scope = params.scope;
    if (typeof scope !== "string" || scope.trim() === "") {
      throw new Error(REWRITE_SCOPE_REQUIRED_MESSAGE);
    }
    const hasLiteralField = params.oldText !== undefined || params.newText !== undefined;
    const hasAstField = params.pattern !== undefined || params.replacement !== undefined;
    if (hasLiteralField && hasAstField) {
      throw new Error(REWRITE_AST_FORM_MESSAGE);
    }
    const segments = scopeSegments(scope);
    if (segments === undefined) {
      throw new Error(rewriteScopeDeniedMessage(scope));
    }
    // Form validation happens here, before any workspace resolution or file scan: text
    // rules first, then (AST form only) the lazy backend load and pattern/template
    // validation, so a malformed pattern or a missing backend refuses without scanning.
    let ast: AstPreviewState | undefined;
    let normalizedOld = "";
    let normalizedNew = "";
    if (hasAstField) {
      if (typeof params.pattern !== "string" || typeof params.replacement !== "string") {
        throw new Error(REWRITE_AST_TEXT_TYPE_MESSAGE);
      }
      if (!params.pattern.isWellFormed() || !params.replacement.isWellFormed()) {
        throw new Error(REWRITE_AST_SURROGATE_MESSAGE);
      }
      const normalizedPattern = normalizeToLF(params.pattern);
      const normalizedReplacement = normalizeToLF(params.replacement);
      if (normalizedPattern.trim() === "") {
        throw new Error(REWRITE_AST_PATTERN_EMPTY_MESSAGE);
      }
      if (normalizedPattern === normalizedReplacement) {
        throw new Error(REWRITE_AST_IDENTICAL_MESSAGE);
      }
      const pairBytes = Buffer.byteLength(params.pattern, "utf8") + Buffer.byteLength(params.replacement, "utf8");
      if (pairBytes > REWRITE_PREVIEW_MAX_REPLACEMENT_BYTES) {
        throw new Error(rewriteAstPairTooLargeMessage(pairBytes));
      }
      const backend = await (deps.loadAstBackend ?? loadDefaultAstGrepBackend)().catch(() => null);
      if (backend === null) {
        throw new Error(REWRITE_AST_BACKEND_UNAVAILABLE_MESSAGE);
      }
      // Validate against the scope file's own grammar when the scope names one (a .ts
      // angle-bracket pattern must not be judged by the Tsx grammar); a directory or
      // mixed scope accepts a pair valid under any supported grammar, with per-file
      // grammar validation remaining authoritative during the scan.
      const scopeGrammar = astGrammarForPath(segments.join("/"));
      let validationGrammars: readonly AstGrammarId[];
      if (scopeGrammar !== undefined) {
        // A named dynamic grammar whose package is missing/broken refuses by name before
        // validation or scanning; a builtin or loadable grammar proceeds in its own grammar.
        await ensureAstLanguage(backend, scopeGrammar);
        validationGrammars = [scopeGrammar];
      } else {
        // Directory/mixed scope: validate against the grammars actually available. Files
        // whose grammar is unavailable are refused by name during the scan (ensureAstLanguage
        // in scanFile), never silently dropped.
        validationGrammars = await availableAstGrammars(backend, ALL_AST_GRAMMARS);
        if (validationGrammars.length === 0) {
          throw new Error(
            "rewrite: no syntax-aware grammar is available (unsupported-language/unsupported-backend): " +
              "the optional @ast-grep grammars could not be loaded, so the AST form refuses rather than " +
              "falling back to literal matching; literal rewrite is unaffected and nothing was scanned.",
          );
        }
      }
      validateAstPattern(backend, normalizedPattern, normalizedReplacement, validationGrammars);
      ast = {
        backend,
        pattern: normalizedPattern,
        replacement: normalizedReplacement,
        compiledByGrammar: new Map(),
        refsByGrammar: new Map(),
        ensuredGrammars: new Set(scopeGrammar === undefined ? [] : [scopeGrammar]),
        validatedGrammars: new Set(),
      };
    } else {
      if (typeof params.oldText !== "string" || typeof params.newText !== "string") {
        throw new Error(REWRITE_OLD_TEXT_TYPE_MESSAGE);
      }
      if (!params.oldText.isWellFormed() || !params.newText.isWellFormed()) {
        throw new Error(REWRITE_UNPAIRED_SURROGATE_MESSAGE);
      }
      if (normalizeToLF(params.oldText).length === 0) {
        throw new Error(REWRITE_OLD_EMPTY_MESSAGE);
      }
      if (normalizeToLF(params.oldText) === normalizeToLF(params.newText)) {
        throw new Error(REWRITE_IDENTICAL_MESSAGE);
      }
      const replacementBytes = Buffer.byteLength(params.oldText, "utf8") + Buffer.byteLength(params.newText, "utf8");
      if (replacementBytes > REWRITE_PREVIEW_MAX_REPLACEMENT_BYTES) {
        throw new Error(rewriteReplacementTooLargeMessage(replacementBytes));
      }
      normalizedOld = normalizeToLF(params.oldText);
      normalizedNew = normalizeToLF(params.newText);
    }
    // One normalized spelling, used for confinement, policy and every scan path below.
    const normalizedScope = segments.join("/") === "" ? "." : segments.join("/");

    const cwd = cwdOf(ctx) ?? process.cwd();
    const resolution = await deps.resolveWorkspace(cwd);
    if (resolution.status !== "resolved") {
      throw new Error(
        `rewrite: the workspace of ${cwd} cannot be resolved (${resolution.reason}); nothing was previewed.`,
      );
    }
    const workspace: WorkspaceIdentity = resolution.workspace;
    // Confinement for the read this preview performs — the approved root is the current
    // workspace, and escaping it (lexically or through a symlink) denies before any open.
    const guarded = await resolveReadablePath(
      { readRoots: [workspace.root], allowedTools: [], policyVersion: "rewrite-preview" },
      workspace,
      normalizedScope,
    );
    if (guarded.status === "denied") {
      throw new Error(rewriteScopeDeniedMessage(normalizedScope));
    }
    // No symlink component inside the workspace either: the scope path itself must be plain.
    let prefix = workspace.root;
    for (const segment of segments) {
      prefix = join(prefix, segment);
      const info = await lstat(prefix).catch(() => undefined);
      if (info === undefined) {
        throw new Error(rewriteScopeNotFoundMessage(normalizedScope));
      }
      if (info.isSymbolicLink()) {
        throw new Error(rewriteScopeDeniedMessage(normalizedScope));
      }
    }
    throwIfAborted(signal);

    const state: PreviewState = {
      canonicalRoot: guarded.readRoot,
      normalizedOld,
      normalizedNew,
      ...(ast === undefined ? {} : { ast }),
      signal,
      targets: [],
      ineligible: [],
      budget: createBoundedReadBudget({
        maxFiles: REWRITE_PREVIEW_MAX_SCANNED_FILES,
        maxBytes: REWRITE_PREVIEW_MAX_SCAN_BYTES,
        maxPerFileBytes: REWRITE_PREVIEW_MAX_PER_FILE_BYTES,
      }),
      entriesVisited: 0,
      capped: false,
      eligibleIncomplete: false,
    };

    const scopeInfo = await lstat(guarded.realPath).catch(() => undefined);
    if (scopeInfo === undefined) {
      throw new Error(rewriteScopeNotFoundMessage(normalizedScope));
    }
    // Policy applies to an explicitly named scope too: a path through (or into) an ignored
    // or sensitive directory is surfaced as ineligible, never opened.
    const dirSegments = scopeInfo.isFile() ? segments.slice(0, -1) : segments;
    let policyReason: RewriteIneligibleReason | undefined;
    for (const segment of dirSegments) {
      policyReason = dirIneligibleReason(segment);
      if (policyReason !== undefined) break;
    }
    if (policyReason !== undefined) {
      markIneligible(state, normalizedScope, policyReason);
    } else if (scopeInfo.isFile()) {
      const reason = fileIneligibleReason(segments[segments.length - 1] ?? "");
      if (reason !== undefined) {
        markIneligible(state, normalizedScope, reason);
      } else {
        await scanFile(state, guarded.realPath, normalizedScope);
      }
    } else if (scopeInfo.isDirectory()) {
      const repoDir = normalizedScope === "." ? "" : normalizedScope;
      await walk(state, guarded.realPath, repoDir);
    } else {
      throw new Error(rewriteScopeDeniedMessage(normalizedScope));
    }

    const coverageIncomplete = state.capped || state.eligibleIncomplete;
    const details: RewritePreviewDetails = {
      preview: true,
      ...(ast === undefined ? {} : { mode: "ast" as const }),
      complete: !coverageIncomplete,
      capped: state.capped,
      ...(state.capReason === undefined ? {} : { capReason: state.capReason }),
      coverageIncomplete,
      ...(state.eligibleIncomplete
        ? {
            incompleteReason:
              "some eligible entries could not be inspected (unreadable, too-large, invalid UTF-8, unsupported, unsupported-path or multiply linked); " +
              "absence from the targets is not proof of no match — see the ineligible entries.",
          }
        : {}),
      scope: normalizedScope,
      targets: state.targets,
      ineligible: state.ineligible,
      scannedFiles: state.budget.filesAttempted,
      scannedBytes: state.budget.bytesCharged,
    };
    return { content: [{ type: "text", text: previewText(details) }], details };
  };

  return {
    name: REWRITE_TOOL_NAME,
    label: "Rewrite (preview)",
    description:
      "Preview a bounded replacement across an explicitly scoped set of files in the " +
      "current workspace: names the matching files, their occurrence counts and bounded " +
      "before/after change snippets. Literal form: {scope, oldText, newText}. Syntax-aware " +
      "form: {scope, pattern, replacement} for files in the registered AST grammars (JS/TS/TSX/JSX, Python, Rust, Go, Java, C, C++, C#, Ruby, Lua, Bash, JSON, YAML). Writes nothing.",
    parameters: RewritePreviewInputSchema,
    execute,
  } as unknown as ToolDefinition<typeof RewritePreviewInputSchema, RewritePreviewDetails>;
}
