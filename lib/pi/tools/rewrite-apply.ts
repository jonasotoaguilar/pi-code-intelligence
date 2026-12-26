/**
 * The `rewrite` apply engine (T2, S1-S2/S4): applies one internal frozen literal-replacement
 * plan. Deliberately unregistered — no tool definition, no model-visible parameters, no plan
 * store and no ownership/lifetime registry; a future UI slice binds plan ownership and calls
 * this engine with the current trusted workspace authorization it resolved itself. Absolute
 * paths and session authority never enter through plan data: the plan carries only the
 * canonical workspace identity, exact repo-relative preview targets (path, SHA-256, byte
 * length, occurrence count) and the validated literal pair.
 *
 * Safety shape, in order:
 * - The plan is revalidated as untrusted data (shape, duplicates, repo-relative confinement,
 *   sensitive/ignored policy, preview bounds) and the supplied authorization must name the
 *   same workspace id and canonical root, or the apply refuses before opening any target.
 * - Every planned target is preflighted through the bounded descriptor reader
 *   (`rewrite-file.ts`) and must still match its frozen hash, byte length and occurrence
 *   count, be valid UTF-8, and pass a worst-case expansion guard computed before any
 *   transformed text is materialized. Any failure refuses the whole plan before the first
 *   write. Preflight opens only the frozen set: no enumeration or rediscovery either here
 *   or during apply, so a match that appears later is never touched. Preflight retains only
 *   the already scan-capped original bytes plus bounded per-target match offsets and BOM
 *   marker; each transformed output is materialized for one target just before its queued
 *   write and dropped after it.
 * - Each file is then mutated under Pi's `withFileMutationQueue` exactly once (the host's own
 *   edit is never executed inside its own queue), revalidating the same scoped regular file
 *   and expected raw bytes on the opened descriptor and writing only through that verified
 *   descriptor. The first per-file failure stops the apply; later targets are reported
 *   `notAttempted`. Earlier edits stay edited: this is not atomic and claims no rollback.
 *   Abort observed before a write refuses/returns without claiming that file was edited;
 *   a write that completed reports `edited` even if abort is observed right after.
 *
 * Syntax-aware (AST) plans (T3) freeze the pattern/replacement pair instead of the literal
 * pair, plus each target's span signature: preflight reloads the lazy optional backend
 * (`rewrite-ast.ts`), revalidates the pair, re-parses the same snapshot bytes and recomputes
 * the exact spans/replacements, refusing on any signature or count drift before the first
 * write. Literal plans involve no parser and never load the backend. No shell or Python is
 * involved in either form, and ast-grep filesystem traversal is never used.
 *
 * Residual: the queue serialises host tool calls per path, but an external writer can still
 * race the namespace between checks; the descriptor binding narrows but does not close that
 * window (see `rewrite-file.ts`).
 */

import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";

import type { WorkspaceIdentity } from "../../../contracts/workspace.ts";
import type { ReadSnapshots } from "../../context/read-snapshots.ts";
import { isIgnoredDirectory, isIgnoredFile, isSensitiveFile } from "../../providers/knowledge/policy.ts";
import {
  applyNormalizedReplacements,
  findLiteralOccurrences,
  normalizeToLF,
} from "./literal-replacements.ts";
import {
  astGrammarForPath,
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
  type AstSpanMatch,
} from "./rewrite-ast.ts";
import {
  hasUnsupportedPathSpelling,
  REWRITE_PREVIEW_MAX_PER_FILE_BYTES,
  REWRITE_PREVIEW_MAX_REPLACEMENT_BYTES,
  REWRITE_PREVIEW_MAX_SCAN_BYTES,
  REWRITE_PREVIEW_MAX_SCANNED_FILES,
  REWRITE_PREVIEW_MAX_TARGETS,
} from "./rewrite.ts";
import {
  createBoundedReadBudget,
  readRegularFileBounded,
  writeRegularFileBounded,
} from "./rewrite-file.ts";
import {
  layoutRewriteSpanShapes,
  layoutRewriteSpans,
  REWRITE_PREVIEW_MAX_OUTPUT_CHARS_PER_FILE,
  type RewriteMatchLayout,
} from "./rewrite-sample.ts";

const OPERATION_ABORTED = "Operation aborted";

/** Canonical workspace identity a frozen plan was previewed against. */
export interface RewriteFrozenWorkspace {
  readonly id: string;
  /** Canonical (realpath-resolved) workspace root; never a model-supplied path. */
  readonly canonicalRoot: string;
}

/** One exact previewed target: repo-relative path plus its snapshot and occurrence count. */
export interface RewriteFrozenTarget {
  readonly path: string;
  readonly contentHash: string;
  readonly byteLength: number;
  readonly occurrences: number;
  /** AST plans only: signature of the previewed spans, recomputed and compared at apply. */
  readonly spanSignature?: string;
}

/** The frozen literal plan: workspace identity, exact target set and the literal pair. */
export interface RewriteFrozenLiteralPlan {
  readonly workspace: RewriteFrozenWorkspace;
  readonly targets: readonly RewriteFrozenTarget[];
  readonly form?: "literal";
  readonly oldText: string;
  readonly newText: string;
}

/**
 * The frozen syntax-aware plan: workspace identity, exact target set, the pattern/replacement
 * pair, and (per target) the span signature of the previewed matches. Apply re-parses the
 * frozen byte snapshots and must recompute identical spans before writing anything.
 */
export interface RewriteFrozenAstPlan {
  readonly workspace: RewriteFrozenWorkspace;
  readonly targets: readonly RewriteFrozenTarget[];
  readonly form: "ast";
  readonly pattern: string;
  readonly replacement: string;
}

/** A frozen plan of either form; a missing `form` is the literal form (pre-T3 plans). */
export type RewriteFrozenPlan = RewriteFrozenLiteralPlan | RewriteFrozenAstPlan;

/** Current trusted workspace authorization, supplied by the calling host — never by a model. */
export interface RewriteApplyAuthorization {
  readonly workspace: WorkspaceIdentity;
}

export interface RewriteApplyOptions {
  readonly signal?: AbortSignal;
  /**
   * Benign failure-injection seam for tests: invoked inside each file's mutation queue after
   * revalidation and before the first written byte. Throwing fails only that file's write.
   */
  readonly beforeWrite?: (target: RewriteFrozenTarget) => void | Promise<void>;
  /** Test seam for the optional AST backend; only AST plans load it. */
  readonly loadAstBackend?: AstBackendLoader;
  /**
   * Session read-snapshot registry (T1). After a target's write succeeds, its final bytes
   * are recorded so a later edit guards against the rewritten content. This adds no stale
   * refusal of its own — the frozen-plan hash check above is the rewrite's guard, unchanged.
   */
  readonly snapshots?: ReadSnapshots;
}

export interface RewriteApplyEntry {
  readonly path: string;
  readonly status: "edited" | "failed" | "notAttempted";
  readonly occurrences?: number;
  readonly error?: string;
}

export interface RewriteApplyResult {
  readonly entries: readonly RewriteApplyEntry[];
  readonly edited: number;
  readonly failed: number;
  readonly notAttempted: number;
  readonly aborted?: boolean;
  readonly text: string;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new Error(OPERATION_ABORTED);
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function malformed(detail: string): Error {
  return new Error(`rewrite apply: the frozen plan is malformed (${detail}); nothing was applied.`);
}

function unauthorized(): Error {
  return new Error(
    "rewrite apply: the supplied workspace authorization does not match the frozen plan's workspace; nothing was applied.",
  );
}

function recordOf(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw malformed(`${what} must be an object`);
  return value as Record<string, unknown>;
}

function stringOf(value: unknown, what: string): string {
  if (typeof value !== "string") throw malformed(`${what} must be a string`);
  return value;
}

/**
 * Repo-relative segments of a plan path, or `undefined` when the path is not the single
 * portable canonical representation: absolute in POSIX or Windows form, empty, carrying an
 * empty, `.` or `..` segment, or carrying a separator-ambiguous `\\` or a Windows
 * drive/stream `:` spelling anywhere (each segment is one plain name).
 */
function targetSegments(path: string): string[] | undefined {
  if (
    path.length === 0 ||
    path.includes("\0") ||
    hasUnsupportedPathSpelling(path) ||
    isAbsolute(path) ||
    /^[a-zA-Z]:[\\/]/.test(path) ||
    path.startsWith("\\\\")
  ) {
    return undefined;
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return undefined;
  return segments;
}

/** The preview's name policy for one planned path, or `undefined` when the path is eligible. */
function targetPolicyReason(segments: readonly string[]): "sensitive" | "ignored" | undefined {
  for (const segment of segments.slice(0, -1)) {
    if (isSensitiveFile(segment)) return "sensitive";
    if (isIgnoredDirectory(segment) || isIgnoredFile(segment)) return "ignored";
  }
  const basename = segments[segments.length - 1] ?? "";
  if (isSensitiveFile(basename)) return "sensitive";
  if (isIgnoredFile(basename)) return "ignored";
  return undefined;
}

/**
 * Revalidates an untrusted plan value into a deep-frozen `RewriteFrozenPlan`, throwing before
 * any filesystem access beyond the caller's own authorization check. A later apply revalidates
 * again, so a plan forged or mutated after construction still cannot widen the frozen set.
 */
export function validateRewriteFrozenPlan(value: unknown): RewriteFrozenPlan {
  const plan = recordOf(value, "plan");
  const workspace = recordOf(plan["workspace"], "plan.workspace");
  const id = stringOf(workspace["id"], "plan.workspace.id");
  const canonicalRoot = stringOf(workspace["canonicalRoot"], "plan.workspace.canonicalRoot");
  if (id.trim() === "") throw malformed("plan.workspace.id must not be empty");
  if (!isAbsolute(canonicalRoot) || resolve(canonicalRoot) !== canonicalRoot || canonicalRoot.includes("\0")) {
    throw malformed("plan.workspace.canonicalRoot must be an absolute canonical path");
  }
  const formRaw = plan["form"];
  if (formRaw !== undefined && formRaw !== "literal" && formRaw !== "ast") {
    throw malformed('plan.form must be "literal" or "ast" when present');
  }
  const hasAstPair = plan["pattern"] !== undefined || plan["replacement"] !== undefined;
  const isAst = formRaw === "ast" || hasAstPair;
  if (isAst && formRaw === "literal") throw malformed("a literal plan must not carry pattern/replacement");
  const rawTargets = plan["targets"];
  if (!Array.isArray(rawTargets) || rawTargets.length === 0) throw malformed("targets must be a non-empty array");
  if (rawTargets.length > REWRITE_PREVIEW_MAX_TARGETS) {
    throw malformed(`targets exceed the ${String(REWRITE_PREVIEW_MAX_TARGETS)}-target bound`);
  }
  const seen = new Set<string>();
  const targets: RewriteFrozenTarget[] = [];
  for (const raw of rawTargets) {
    const target = recordOf(raw, "plan target");
    const path = stringOf(target["path"], "target.path");
    const segments = targetSegments(path);
    if (segments === undefined) throw malformed(`target path "${path}" is not a plain repo-relative path`);
    const policyReason = targetPolicyReason(segments);
    if (policyReason !== undefined) {
      throw new Error(`rewrite apply: target "${path}" is ineligible (${policyReason}); nothing was applied.`);
    }
    if (seen.has(path)) throw malformed(`duplicate target path "${path}"`);
    seen.add(path);
    const contentHash = stringOf(target["contentHash"], "target.contentHash");
    if (!/^[0-9a-f]{64}$/.test(contentHash)) throw malformed(`target "${path}" contentHash must be a lowercase SHA-256 hex digest`);
    const byteLength = target["byteLength"];
    if (typeof byteLength !== "number" || !Number.isInteger(byteLength) || byteLength < 0 || byteLength > REWRITE_PREVIEW_MAX_PER_FILE_BYTES) {
      throw malformed(`target "${path}" byteLength is outside the preview bounds`);
    }
    const occurrences = target["occurrences"];
    if (typeof occurrences !== "number" || !Number.isInteger(occurrences) || occurrences < 1 || occurrences > REWRITE_PREVIEW_MAX_PER_FILE_BYTES) {
      throw malformed(`target "${path}" occurrences must be a positive integer within the preview bounds`);
    }
    const spanSignature = target["spanSignature"];
    if (spanSignature !== undefined && (typeof spanSignature !== "string" || !/^[0-9a-f]{64}$/.test(spanSignature))) {
      throw malformed(`target "${path}" spanSignature must be a lowercase SHA-256 hex digest`);
    }
    targets.push(
      Object.freeze({
        path,
        contentHash,
        byteLength,
        occurrences,
        ...(spanSignature === undefined ? {} : { spanSignature: spanSignature as string }),
      }),
    );
  }
  const frozenWorkspace = Object.freeze({ id, canonicalRoot });
  const frozenTargets = Object.freeze(targets);
  if (isAst) {
    if (plan["oldText"] !== undefined || plan["newText"] !== undefined) {
      throw malformed("a syntax-aware plan must not carry oldText/newText");
    }
    const pattern = stringOf(plan["pattern"], "plan.pattern");
    const replacement = stringOf(plan["replacement"], "plan.replacement");
    if (!pattern.isWellFormed() || !replacement.isWellFormed()) {
      throw malformed("pattern and replacement must not contain unpaired UTF-16 surrogates");
    }
    if (normalizeToLF(pattern).trim() === "") throw malformed("pattern must not be empty");
    if (normalizeToLF(pattern) === normalizeToLF(replacement)) {
      throw malformed("pattern and replacement must differ");
    }
    const astPairBytes = Buffer.byteLength(pattern, "utf8") + Buffer.byteLength(replacement, "utf8");
    if (astPairBytes > REWRITE_PREVIEW_MAX_REPLACEMENT_BYTES) {
      throw malformed(`pattern plus replacement carry ${String(astPairBytes)} bytes, over the ${String(REWRITE_PREVIEW_MAX_REPLACEMENT_BYTES)}-byte bound`);
    }
    for (const target of targets) {
      if (target.spanSignature === undefined) {
        throw malformed(`target "${target.path}" must carry the frozen spanSignature of its previewed AST matches`);
      }
      if (astGrammarForPath(target.path) === undefined) {
        throw malformed(`target "${target.path}" has an unsupported extension for syntax-aware rewrite`);
      }
    }
    return Object.freeze({ workspace: frozenWorkspace, targets: frozenTargets, form: "ast" as const, pattern, replacement });
  }
  for (const target of targets) {
    if (target.spanSignature !== undefined) {
      throw malformed(`target "${target.path}" spanSignature belongs only to a syntax-aware plan`);
    }
  }
  const oldText = stringOf(plan["oldText"], "plan.oldText");
  const newText = stringOf(plan["newText"], "plan.newText");
  if (!oldText.isWellFormed() || !newText.isWellFormed()) {
    throw malformed("oldText and newText must not contain unpaired UTF-16 surrogates");
  }
  const normalizedOld = normalizeToLF(oldText);
  if (normalizedOld.length === 0) throw malformed("oldText must not be empty");
  if (normalizedOld === normalizeToLF(newText)) throw malformed("oldText and newText must differ");
  const pairBytes = Buffer.byteLength(oldText, "utf8") + Buffer.byteLength(newText, "utf8");
  if (pairBytes > REWRITE_PREVIEW_MAX_REPLACEMENT_BYTES) {
    throw malformed(`oldText plus newText carry ${String(pairBytes)} bytes, over the ${String(REWRITE_PREVIEW_MAX_REPLACEMENT_BYTES)}-byte bound`);
  }
  return Object.freeze({
    workspace: frozenWorkspace,
    targets: frozenTargets,
    oldText,
    newText,
  });
}

/** Builds (and freezes) a plan from preview data; the same validation reruns at apply time. */
export function createRewriteFrozenPlan(input: RewriteFrozenPlan): RewriteFrozenPlan {
  return validateRewriteFrozenPlan(input);
}

/** The plan's canonical root, but only when the supplied authorization names this same workspace. */
async function authorizedCanonicalRoot(
  authorization: RewriteApplyAuthorization,
  plan: RewriteFrozenPlan,
): Promise<string> {
  const workspace = (authorization as { readonly workspace?: unknown } | undefined)?.workspace;
  if (typeof workspace !== "object" || workspace === null || Array.isArray(workspace)) throw unauthorized();
  const { id, root } = workspace as { readonly id?: unknown; readonly root?: unknown };
  if (typeof id !== "string" || typeof root !== "string" || id === "" || root === "") throw unauthorized();
  if (id !== plan.workspace.id) throw unauthorized();
  const planRoot = await realpath(plan.workspace.canonicalRoot).catch(() => undefined);
  if (planRoot === undefined || planRoot !== plan.workspace.canonicalRoot) throw unauthorized();
  const authorizedRoot = await realpath(root).catch(() => undefined);
  if (authorizedRoot === undefined || authorizedRoot !== plan.workspace.canonicalRoot) throw unauthorized();
  return plan.workspace.canonicalRoot;
}

interface PreparedTarget {
  readonly target: RewriteFrozenTarget;
  readonly absolutePath: string;
  /** Already scan-capped original bytes; the only file-sized state preflight retains. */
  readonly expectedBytes: Buffer;
  /** Bounded auxiliary preflight state: kept spans in LF-normalized coordinates, plus the BOM marker. */
  readonly spans: readonly AstSpanMatch[];
  readonly bom: string;
}

/** Materializes one target's transformed bytes from its retained snapshot; caller drops it after the write. */
function materializeTransformedBytes(item: PreparedTarget): Buffer {
  const raw = item.expectedBytes.toString("utf-8");
  const content = item.bom === "" ? raw : raw.slice(1);
  const transformed = applyNormalizedReplacements(
    content,
    item.spans.map((span) => ({ matchIndex: span.start, matchLength: span.end - span.start, newText: span.replacement })),
  );
  return Buffer.from(item.bom + transformed, "utf-8");
}

/**
 * Preflights every planned target against its frozen snapshot — hash, byte length, valid UTF-8,
 * exact occurrence count and a worst-case expansion guard computed before any transformed text
 * is materialized. Throws (applying nothing) on the first mismatch; opens only planned paths.
 */
async function preflightPlan(
  plan: RewriteFrozenPlan,
  canonicalRoot: string,
  signal: AbortSignal | undefined,
  astBackend: AstGrepBackend | undefined,
): Promise<PreparedTarget[]> {
  const normalizedOld = plan.form === "ast" ? "" : normalizeToLF(plan.oldText);
  const normalizedNew = plan.form === "ast" ? "" : normalizeToLF(plan.newText);
  const normalizedPattern = plan.form === "ast" ? normalizeToLF(plan.pattern) : "";
  const normalizedReplacement = plan.form === "ast" ? normalizeToLF(plan.replacement) : "";
  const compiledByGrammar = new Map<AstGrammarId, AstCompiledPattern>();
  const refsByGrammar = new Map<AstGrammarId, readonly AstCaptureRef[]>();
  const budget = createBoundedReadBudget({
    maxFiles: REWRITE_PREVIEW_MAX_SCANNED_FILES,
    maxBytes: REWRITE_PREVIEW_MAX_SCAN_BYTES,
    maxPerFileBytes: REWRITE_PREVIEW_MAX_PER_FILE_BYTES,
  });
  const prepared: PreparedTarget[] = [];
  for (const target of plan.targets) {
    throwIfAborted(signal);
    const segments = target.path.split("/");
    const canonicalPath = join(canonicalRoot, ...segments);
    const read = await readRegularFileBounded({ absolutePath: canonicalPath, canonicalPath, canonicalRoot, budget, signal });
    if (read.status !== "ok") {
      throw new Error(
        `rewrite apply: target "${target.path}" could not be revalidated (${read.status}: ${read.reason}); nothing was applied.`,
      );
    }
    const rawBytes = read.bytes;
    const stale = (detail: string): Error =>
      new Error(`rewrite apply: target "${target.path}" changed since the preview (${detail}); nothing was applied.`);
    if (rawBytes.length !== target.byteLength) throw stale(`byte length ${String(rawBytes.length)} != frozen ${String(target.byteLength)}`);
    if (createHash("sha256").update(rawBytes).digest("hex") !== target.contentHash) throw stale("content hash differs from the frozen snapshot");
    if (!isUtf8(rawBytes)) {
      throw new Error(`rewrite apply: target "${target.path}" is not valid UTF-8; nothing was applied.`);
    }
    const raw = rawBytes.toString("utf-8");
    const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
    const content = bom === "" ? raw : raw.slice(1);
    // Recompute the exact kept spans from the frozen snapshot: literal occurrences, or —
    // AST form — a re-parse whose spans and rendered replacements must reproduce the
    // previewed occurrence count and span signature exactly. No rediscovery beyond the
    // frozen targets happens in either form.
    const boundError = new Error(
      `rewrite apply: target "${target.path}" would exceed the ${String(REWRITE_PREVIEW_MAX_OUTPUT_CHARS_PER_FILE)}-character output bound; nothing was applied.`,
    );
    let spans: readonly AstSpanMatch[];
    let astLayout: RewriteMatchLayout | undefined;
    if (plan.form === "ast") {
      const backend = astBackend as AstGrepBackend;
      const grammar = astGrammarForPath(target.path) as AstGrammarId;
      let compiled = compiledByGrammar.get(grammar);
      if (compiled === undefined) {
        compiled = compileAstPattern(backend, grammar, normalizedPattern);
        compiledByGrammar.set(grammar, compiled);
      }
      let refs = refsByGrammar.get(grammar);
      if (refs === undefined) {
        refs = replacementRefsForGrammar(backend, grammar, normalizedReplacement);
        refsByGrammar.set(grammar, refs);
      }
      const scan = findAstSpans({
        backend,
        grammar,
        patternConfig: compiled.config,
        literalGuards: compiled.literalGuards,
        extendMatchEndToSemicolon: compiled.extendMatchToSemicolon,
        replacement: normalizedReplacement,
        replacementRefs: refs,
        normalizedSource: normalizeToLF(content),
        pathLabel: target.path,
      });
      if (scan.occurrences !== target.occurrences) {
        throw stale(`expected ${String(target.occurrences)} occurrence(s), found ${String(scan.occurrences)}`);
      }
      // The matcher streams under the output bound: an over-bound target retains no
      // rendered spans, so its bound is judged from the arithmetic shapes and refused
      // here — before any signature comparison or write, and without ever having held
      // every rendered replacement.
      astLayout =
        scan.planSpans !== undefined
          ? layoutRewriteSpans(content, scan.planSpans)
          : layoutRewriteSpanShapes(content, scan.spanShapes);
      if (astLayout.outputExceedsBound || scan.planSpans === undefined) {
        throw boundError;
      }
      spans = scan.planSpans;
      if (spanSignatureForSpans(spans) !== target.spanSignature) {
        throw stale("span signature differs from the frozen snapshot");
      }
    } else {
      const matches = findLiteralOccurrences(normalizeToLF(content), normalizedOld);
      if (matches.length !== target.occurrences) {
        throw stale(`expected ${String(target.occurrences)} occurrence(s), found ${String(matches.length)}`);
      }
      spans = matches.map((match) => ({ start: match, end: match + normalizedOld.length, replacement: normalizedNew }));
    }
    // Same shared bound as preview: removed spans are true original spans (a CRLF-spanning
    // match removes more than its normalized length); every replacement's `\n`s may each grow by
    // one CR character in the worst case. Computed arithmetically, before materializing.
    // (The AST branch already judged its bound above, from retained spans or shapes alike.)
    const layout = astLayout ?? layoutRewriteSpans(content, spans);
    if (layout.outputExceedsBound) {
      throw boundError;
    }
    prepared.push({
      target,
      absolutePath: canonicalPath,
      expectedBytes: rawBytes,
      spans,
      bom,
    });
  }
  throwIfAborted(signal);
  return prepared;
}

function applyText(entries: readonly RewriteApplyEntry[], aborted: boolean): string {
  const lines = entries.map((entry, index) => {
    const head = `[rewrite apply ${String(index + 1)}/${String(entries.length)}: ${entry.path} — ${entry.status}]`;
    return entry.error === undefined ? head : `${head}: ${entry.error}`;
  });
  lines.push(
    "[rewrite apply: not atomic — edited files stay edited and there is no rollback; " +
      "a failed file may have changed bytes if its failure happened during the write.]",
  );
  if (aborted) lines.push("[rewrite apply: aborted; targets not yet attempted were not attempted.]");
  return lines.join("\n");
}

function applyResult(entries: RewriteApplyEntry[], aborted: boolean): RewriteApplyResult {
  return {
    entries,
    edited: entries.filter((entry) => entry.status === "edited").length,
    failed: entries.filter((entry) => entry.status === "failed").length,
    notAttempted: entries.filter((entry) => entry.status === "notAttempted").length,
    ...(aborted ? { aborted: true } : {}),
    text: applyText(entries, aborted),
  };
}

function notAttemptedEntries(prepared: readonly PreparedTarget[], from: number, entries: RewriteApplyEntry[]): void {
  for (let index = from; index < prepared.length; index += 1) {
    entries.push({ path: (prepared[index] as PreparedTarget).target.path, status: "notAttempted" });
  }
}

/**
 * Applies a frozen plan after full preflight. Plan/authorization/preflight refusals throw before
 * any write; a per-file write failure is returned as a `failed` entry with later targets
 * `notAttempted` (earlier edits remain — no rollback, no atomicity claim).
 */
export async function applyRewriteFrozenPlan(
  planInput: RewriteFrozenPlan,
  authorization: RewriteApplyAuthorization,
  options: RewriteApplyOptions = {},
): Promise<RewriteApplyResult> {
  const signal = options.signal;
  // F15: capture the snapshot generation at operation start; a clearAll() while
  // preflight/writes run advances it and the registry drops the late record below.
  const snapshotGeneration =
    typeof options.snapshots?.generation === "function" ? options.snapshots.generation() : undefined;
  throwIfAborted(signal);
  const plan = validateRewriteFrozenPlan(planInput as unknown);
  const canonicalRoot = await authorizedCanonicalRoot(authorization, plan);
  throwIfAborted(signal);
  // AST plans reload the lazy backend and revalidate the frozen pair before preflight
  // opens any target; a missing backend refuses by name (never a literal fallback).
  let astBackend: AstGrepBackend | undefined;
  if (plan.form === "ast") {
    const backend = await (options.loadAstBackend ?? loadDefaultAstGrepBackend)().catch(() => null);
    if (backend === null) throw new Error(REWRITE_AST_BACKEND_UNAVAILABLE_MESSAGE);
    // Validate the frozen pair against the target grammar(s) — never a fixed grammar:
    // a plan for `.ts` targets may use angle-bracket assertions, `.tsx` targets JSX, and a
    // plan for dynamic-grammar targets (`.py`, `.rs`, ...) validates under its own grammar
    // only after that grammar's package is confirmed loadable — a missing/broken grammar
    // refuses by name (unsupported-language) before any target is opened.
    const targetGrammars = [...new Set(plan.targets.map((target) => astGrammarForPath(target.path) as AstGrammarId))];
    for (const grammar of targetGrammars) {
      await ensureAstLanguage(backend, grammar);
      // Exact per-grammar validation (not any-of): every planned target's grammar must
      // bind the frozen replacement's references, so a vacuous parse under one grammar
      // cannot smuggle an unbound template into another target's apply.
      validateAstPattern(backend, normalizeToLF(plan.pattern), normalizeToLF(plan.replacement), [grammar]);
    }
    astBackend = backend;
  }
  throwIfAborted(signal);
  const prepared = await preflightPlan(plan, canonicalRoot, signal, astBackend);

  const entries: RewriteApplyEntry[] = [];
  for (const [index, item] of prepared.entries()) {
    const { target } = item;
    if (signal?.aborted === true) {
      if (entries.length === 0) throw new Error(OPERATION_ABORTED);
      notAttemptedEntries(prepared, index, entries);
      return applyResult(entries, true);
    }
    try {
      // One transformed output at a time, materialized just before its queued write.
      const newBytes = materializeTransformedBytes(item);
      // Exactly one queue entry per file; the descriptor write inside revalidates the file.
      const written = await withFileMutationQueue(item.absolutePath, async () => {
        throwIfAborted(signal);
        return writeRegularFileBounded({
          absolutePath: item.absolutePath,
          canonicalPath: item.absolutePath,
          canonicalRoot,
          budget: createBoundedReadBudget({
            maxFiles: 1,
            maxBytes: REWRITE_PREVIEW_MAX_SCAN_BYTES,
            maxPerFileBytes: REWRITE_PREVIEW_MAX_PER_FILE_BYTES,
          }),
          signal,
          expectedBytes: item.expectedBytes,
          newBytes,
          ...(options.beforeWrite === undefined
            ? {}
            : { beforeWrite: () => options.beforeWrite?.(target) }),
        });
      });
      if (written.status === "ok") {
        // Refresh only: record the exact bytes just written (over-cap forgets). A refresh
        // failure must never turn an edited file into a failed one.
        try {
          options.snapshots?.record(item.absolutePath, newBytes, undefined, snapshotGeneration);
        } catch {
          // The write already succeeded; the snapshot is bookkeeping.
        }
        entries.push({ path: target.path, status: "edited", occurrences: target.occurrences });
        continue;
      }
      const error =
        written.status === "changed"
          ? `file changed after preflight in ${target.path}; nothing was written to it`
          : written.status === "failed"
            ? written.detail
            : `${written.status}: ${written.reason}`;
      entries.push({ path: target.path, status: "failed", occurrences: target.occurrences, error });
      notAttemptedEntries(prepared, index + 1, entries);
      return applyResult(entries, false);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      entries.push({ path: target.path, status: "failed", occurrences: target.occurrences, error: message });
      notAttemptedEntries(prepared, index + 1, entries);
      return applyResult(entries, isAborted(signal));
    }
  }
  return applyResult(entries, false);
}
