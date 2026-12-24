/**
 * Cross-agent handoff bundle (Context Engine evolution slice 7, plan §7).
 *
 * The bundle is keyed by worktree identity + revision (HEAD plus dirty-content fingerprint,
 * matching CIE manifest/workspace identity). It carries span references only — never source
 * text — plus the language/tier label each span was produced under. Labels travel exactly and
 * are never upgraded on receipt: a textual-partial span stays textual. The receiving side
 * re-verifies identity, revision and per-span content hashes before trusting anything; any
 * mismatch means re-retrieve (fresh spans from the receiver's own retrieval), never reuse of
 * the sender's spans, and a bundle from another worktree is rejected outright so no cross-
 * worktree content can leak. The host still owns delegation/routing; this module only
 * produces/consumes the keyed bundle through the existing session-context surface (identity
 * resolution + fingerprint probes live at the call site).
 */

import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import type { WorkspaceIdentity } from "../../../contracts/workspace.ts";
import type { DiffLanguageTier } from "./project-wiring.ts";

export type HandoffLanguageTier = DiffLanguageTier;

const TIERS: ReadonlySet<string> = new Set(["verified-syntax", "delegated-AST", "textual-partial", "unknown"]);

/** One handed-off span reference. Labels are the producer's, preserved verbatim. */
export interface HandoffSpan {
  readonly relativePath: string;
  readonly language: string;
  /** Producer tier, never upgraded on receipt (textual-partial stays textual). */
  readonly tier: HandoffLanguageTier;
  readonly contentHash?: string;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly symbol?: string;
}

export interface HandoffRevision {
  readonly head?: string;
  readonly dirtyFingerprint: string;
  readonly manifestRevision?: number;
}

export interface HandoffBundle {
  readonly schemaVersion: 1;
  readonly workspaceId: string;
  readonly head?: string;
  readonly dirtyFingerprint: string;
  readonly manifestRevision?: number;
  readonly spans: readonly HandoffSpan[];
}

export interface HandoffCurrent {
  readonly identity: Pick<WorkspaceIdentity, "id" | "root"> & Partial<Pick<WorkspaceIdentity, "head">>;
  readonly revision: HandoffRevision;
}

export type HandoffVerifyStatus = "accepted" | "partial" | "re-retrieve";

/** Why spans were re-retrieved rather than reused; a re-retrieval can have both causes. */
export type HandoffRereadReason = "revision-mismatch" | "content-mismatch";

export interface HandoffVerifyOutcome {
  readonly status: HandoffVerifyStatus;
  readonly action: "reuse" | "re-retrieve";
  readonly reason?: "cross-worktree" | "revision-mismatch" | "content-mismatch";
  /** Every re-retrieval cause that applies (revision mismatch, and/or unverified sender spans). */
  readonly reasons?: readonly HandoffRereadReason[];
  /** Spans trusted for delivery. On re-retrieve these are the retriever's fresh spans, or none. */
  readonly spans: readonly HandoffSpan[];
  /** Spans whose re-verification failed; their labels are preserved for reporting. */
  readonly stale: readonly HandoffSpan[];
  readonly detail: string;
}

export type HandoffRetriever = (
  refs: readonly HandoffSpan[],
  current: HandoffCurrent,
) => Promise<readonly HandoffSpan[]>;

/** Reads current workspace bytes for a span-relative path; `undefined` when absent/unreadable/outside. */
export type WorktreeReadInside = (relativePath: string) => Promise<Uint8Array | string | undefined>;

function containsSymbol(line: string, symbol: string): boolean {
  if (symbol === "") return false;
  // ECMAScript identifier-continuation semantics: Unicode ID_Continue (plus
  // `$`, ZWNJ and ZWJ, per spec) — e.g. `é` in `oldGoé` and U+203F in
  // `oldGo‿` continue the identifier, so a renamed symbol is never matched
  // under its old ASCII prefix.
  const isIdentChar = (ch: string): boolean => /[\p{ID_Continue}$\u200C\u200D]/u.test(ch);
  const charBefore = (index: number): string => {
    if (index <= 0) return "";
    const code = line.codePointAt(index - 1);
    if (code !== undefined && code > 0xffff) return String.fromCodePoint(code);
    if (index >= 2) {
      const pair = line.codePointAt(index - 2);
      if (pair !== undefined && pair > 0xffff) return String.fromCodePoint(pair);
    }
    return line[index - 1] ?? "";
  };
  const charAfter = (index: number): string => {
    if (index >= line.length) return "";
    const code = line.codePointAt(index);
    return code === undefined ? "" : String.fromCodePoint(code);
  };
  let from = 0;
  for (;;) {
    const at = line.indexOf(symbol, from);
    if (at < 0) return false;
    const before = charBefore(at);
    const after = charAfter(at + symbol.length);
    if ((before === "" || !isIdentChar(before)) && (after === "" || !isIdentChar(after))) return true;
    from = at + Math.max(1, symbol.length);
  }
}

/**
 * The built-in (no injected retriever) re-retrieval: re-reads each referenced
 * file in THIS worktree and verifies the sender span against current bytes
 * before emitting anything. A span is emitted fresh (current whole-file
 * content hash, producer language/tier preserved exactly — never upgraded)
 * only when its range is still in bounds and, when a symbol is recorded, that
 * symbol still occurs inside the recorded range. A deleted/moved-out symbol,
 * an out-of-bounds range or a missing file withholds the span entirely: a
 * stale symbol is never re-emitted as verified. Withholding every span
 * resolves upstream to an honest re-retrieve with nothing delivered.
 *
 * When `workspaceRoot` is supplied, containment is enforced on real paths
 * before any read: a span whose file resolves (following symlinks) outside
 * the real workspace root is withheld and never read, while a symlink whose
 * realpath stays inside the root may be read. Without a root the injected
 * `readInside` alone decides containment (in-memory/unit callers).
 */
export function createBuiltInRereadRetriever(readInside: WorktreeReadInside, workspaceRoot?: string): HandoffRetriever {
  return async (refs) => {
    const fresh: HandoffSpan[] = [];
    let realRoot: string | undefined;
    for (const ref of refs) {
      if (workspaceRoot !== undefined) {
        try {
          realRoot ??= await realpath(workspaceRoot);
          const realTarget = await realpath(resolve(workspaceRoot, ref.relativePath));
          const rel = relative(realRoot, realTarget);
          if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue;
        } catch {
          continue;
        }
      }
      let raw: Uint8Array | string | undefined;
      try {
        raw = await readInside(ref.relativePath);
      } catch {
        raw = undefined;
      }
      if (raw === undefined) continue;
      const bytes = typeof raw === "string" ? new TextEncoder().encode(raw) : raw;
      const lines = new TextDecoder().decode(bytes).split(/\r?\n/);
      const hasRange = ref.startLine !== undefined || ref.endLine !== undefined;
      if (hasRange) {
        const start = ref.startLine ?? 1;
        const end = ref.endLine ?? start;
        if (start < 1 || end < start || end > lines.length) continue;
        if (ref.symbol !== undefined) {
          const inRange = lines.slice(start - 1, end).some((line) => containsSymbol(line, ref.symbol as string));
          if (!inRange) continue;
        }
        fresh.push({ ...ref, contentHash: createHash("sha256").update(bytes).digest("hex") });
      } else if (ref.symbol !== undefined) {
        const found = lines.findIndex((line) => containsSymbol(line, ref.symbol as string));
        if (found < 0) continue;
        fresh.push({ ...ref, contentHash: createHash("sha256").update(bytes).digest("hex"), startLine: found + 1, endLine: found + 1 });
      } else {
        fresh.push({ ...ref, contentHash: createHash("sha256").update(bytes).digest("hex") });
      }
    }
    return fresh;
  };
}

function isSafeRelativePath(path: string): boolean {
  if (path.trim() === "" || path.startsWith("/") || path.includes("\\") || path.includes("\u0000")) return false;
  return !path.split("/").some((part) => part === ".." || part === "");
}

/** Preserve a producer label exactly; an unrecognized tier is a downgrade to `unknown`, never an upgrade. */
function preserveTier(tier: string | undefined): HandoffLanguageTier {
  return tier !== undefined && TIERS.has(tier) ? (tier as HandoffLanguageTier) : "unknown";
}

function normalizeSpan(span: HandoffSpan): HandoffSpan | undefined {
  if (!isSafeRelativePath(span.relativePath)) return undefined;
  const language = span.language?.trim() ? span.language.trim().slice(0, 48) : "unknown";
  return {
    relativePath: span.relativePath,
    language,
    tier: preserveTier(span.tier),
    ...(span.contentHash !== undefined && span.contentHash.trim() !== "" ? { contentHash: span.contentHash.trim() } : {}),
    ...(span.startLine !== undefined && Number.isFinite(span.startLine) ? { startLine: Math.floor(span.startLine) } : {}),
    ...(span.endLine !== undefined && Number.isFinite(span.endLine) ? { endLine: Math.floor(span.endLine) } : {}),
    ...(span.symbol !== undefined && span.symbol.trim() !== "" ? { symbol: span.symbol.trim().slice(0, 200) } : {}),
  };
}

/**
 * Build a bundle keyed by the producer's worktree identity + revision. Unsafe paths are refused
 * and duplicate refs collapse to the first (labels of the first producer win — never merged up).
 */
export function createHandoffBundle(input: {
  readonly identity: Pick<WorkspaceIdentity, "id">;
  readonly revision: HandoffRevision;
  readonly spans: readonly HandoffSpan[];
}): HandoffBundle {
  const seen = new Set<string>();
  const spans: HandoffSpan[] = [];
  for (const raw of input.spans) {
    const span = normalizeSpan(raw);
    if (span === undefined) continue;
    const key = `${span.relativePath}\u0000${span.startLine ?? ""}\u0000${span.endLine ?? ""}\u0000${span.symbol ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    spans.push(span);
  }
  return {
    schemaVersion: 1,
    workspaceId: input.identity.id,
    ...(input.revision.head !== undefined ? { head: input.revision.head } : {}),
    dirtyFingerprint: input.revision.dirtyFingerprint,
    ...(input.revision.manifestRevision !== undefined ? { manifestRevision: input.revision.manifestRevision } : {}),
    spans,
  };
}

/** Stable key over worktree identity + revision; any part changing changes the key. */
export function handoffBundleKey(bundle: HandoffBundle): string {
  return createHash("sha256")
    .update(
      [
        bundle.workspaceId,
        bundle.head ?? "",
        bundle.dirtyFingerprint,
        bundle.manifestRevision === undefined ? "" : String(bundle.manifestRevision),
      ].join("\u0000"),
    )
    .digest("hex");
}

function revisionMatches(bundle: HandoffBundle, current: HandoffCurrent): boolean {
  if (bundle.dirtyFingerprint !== current.revision.dirtyFingerprint) return false;
  const bundleHead = bundle.head ?? current.identity.head;
  const currentHead = current.revision.head ?? current.identity.head;
  if (bundleHead !== undefined && currentHead !== undefined && bundleHead !== currentHead) return false;
  if (
    bundle.manifestRevision !== undefined &&
    current.revision.manifestRevision !== undefined &&
    bundle.manifestRevision !== current.revision.manifestRevision
  ) {
    return false;
  }
  return true;
}

async function freshSpans(
  bundle: HandoffBundle,
  current: HandoffCurrent,
  retrieve: HandoffRetriever | undefined,
): Promise<readonly HandoffSpan[]> {
  if (retrieve === undefined) return [];
  const retrieved = await retrieve(bundle.spans, current);
  const spans: HandoffSpan[] = [];
  for (const raw of retrieved) {
    const span = normalizeSpan(raw);
    if (span !== undefined) spans.push(span);
  }
  return spans;
}

/**
 * Receiving side: re-verify before trusting. Cross-worktree bundles are rejected (the sender's
 * spans are never delivered); revision or content-hash mismatch re-retrieves. When a retriever
 * is supplied its fresh spans (with their own labels, preserved) are returned instead.
 */
export async function verifyHandoffBundle(
  bundle: HandoffBundle,
  current: HandoffCurrent,
  options: {
    readonly readContentHash?: (relativePath: string) => Promise<string | undefined>;
    readonly retrieve?: HandoffRetriever;
  } = {},
): Promise<HandoffVerifyOutcome> {
  if (bundle.workspaceId !== current.identity.id) {
    // Rejected outright: the retriever is never consulted with sender refs
    // and no span (sender or fresh) is delivered for another worktree.
    return {
      status: "re-retrieve",
      action: "re-retrieve",
      reason: "cross-worktree",
      spans: [],
      stale: bundle.spans,
      detail: "handoff bundle belongs to a different worktree; rejected, no spans delivered",
    };
  }
  if (!revisionMatches(bundle, current)) {
    return {
      status: "re-retrieve",
      action: "re-retrieve",
      reason: "revision-mismatch",
      reasons: bundle.spans.some((s) => s.contentHash === undefined)
        ? ["revision-mismatch", "content-mismatch"]
        : ["revision-mismatch"],
      spans: await freshSpans(bundle, current, options.retrieve),
      stale: bundle.spans,
      detail: "handoff bundle revision does not match this worktree (HEAD/dirty fingerprint); re-retrieve",
    };
  }
  if (options.readContentHash === undefined) {
    // Revision alone never verifies a hashless span: without a content hash
    // there is nothing to re-verify against, so it is withheld (partial when
    // hashed spans remain, re-retrieve when none do).
    const hashless = bundle.spans.filter((s) => s.contentHash === undefined);
    if (hashless.length === 0) {
      return {
        status: "accepted",
        action: "reuse",
        spans: bundle.spans,
        stale: [],
        detail: "worktree identity and revision re-verified",
      };
    }
    if (hashless.length === bundle.spans.length) {
      return {
        status: "re-retrieve",
        action: "re-retrieve",
        reason: "content-mismatch",
        reasons: ["content-mismatch"],
        spans: await freshSpans(bundle, current, options.retrieve),
        stale: bundle.spans,
        detail: `${hashless.length} handoff span(s) lack a content hash and cannot be verified; re-retrieve`,
      };
    }
    const hashed = bundle.spans.filter((s) => s.contentHash !== undefined);
    return {
      status: "partial",
      action: "reuse",
      reason: "content-mismatch",
      reasons: ["content-mismatch"],
      spans: hashed,
      stale: hashless,
      detail: `${hashless.length} handoff span(s) lack a content hash and cannot be verified; withheld, ${hashed.length} revision-verified`,
    };
  }
  const accepted: HandoffSpan[] = [];
  const stale: HandoffSpan[] = [];
  let hashlessCount = 0;
  for (const span of bundle.spans) {
    if (span.contentHash === undefined) {
      // Per-span verification contract: a hashless span can never be
      // accepted as verified — withhold it exactly like a mismatch.
      hashlessCount += 1;
      stale.push(span);
      continue;
    }
    let currentHash: string | undefined;
    try {
      currentHash = await options.readContentHash(span.relativePath);
    } catch {
      currentHash = undefined;
    }
    if (currentHash !== undefined && currentHash === span.contentHash) {
      accepted.push(span);
    } else {
      stale.push(span);
    }
  }
  const staleDetail =
    hashlessCount > 0
      ? `${stale.length} handoff span(s) withheld (${hashlessCount} without a content hash, cannot be verified)`
      : `${stale.length} handoff span(s) no longer match current content`;
  if (stale.length === 0) {
    return { status: "accepted", action: "reuse", spans: accepted, stale, detail: "identity, revision and content hashes re-verified" };
  }
  if (accepted.length === 0) {
    return {
      status: "re-retrieve",
      action: "re-retrieve",
      reason: "content-mismatch",
      reasons: ["content-mismatch"],
      spans: await freshSpans(bundle, current, options.retrieve),
      stale,
      detail: `${staleDetail}; re-retrieve`,
    };
  }
  return {
    status: "partial",
    action: "reuse",
    reason: "content-mismatch",
    reasons: ["content-mismatch"],
    spans: accepted,
    stale,
    detail: `${staleDetail}; ${accepted.length} re-verified`,
  };
}

/** Bounded rendering for delivery; labels printed exactly as produced. */
export function renderHandoffBundle(
  bundle: HandoffBundle,
  maxBytes = 4096,
  options: { readonly retrieved?: boolean; readonly reasons?: readonly HandoffRereadReason[] } = {},
): string {
  const cap = Math.max(128, Math.floor(maxBytes) || 4096);
  const encoder = new TextEncoder();
  // Name only the re-retrieval cause(s) that actually occurred: a hashless/
  // unverified span under a matching revision must not claim a revision change.
  const reasons = options.reasons ?? (options.retrieved === true ? ["revision-mismatch"] : []);
  const header = options.retrieved === true || reasons.length > 0
    ? reasons.includes("revision-mismatch") && reasons.includes("content-mismatch")
      ? "Handoff (re-retrieved in this worktree after revision mismatch and unverified sender spans; sender spans withheld; labels preserved, never upgraded)"
      : reasons.includes("content-mismatch")
        ? "Handoff (re-retrieved in this worktree after sender spans could not be verified; sender spans withheld; labels preserved, never upgraded)"
        : "Handoff (re-retrieved in this worktree after revision mismatch; sender spans withheld; labels preserved, never upgraded)"
    : "Handoff (verified worktree+revision; labels preserved, never upgraded)";
  const lines = [header];
  let used = encoder.encode(header).length;
  for (const span of bundle.spans) {
    const range =
      span.startLine !== undefined ? `:${span.startLine}${span.endLine !== undefined ? `-${span.endLine}` : ""}` : "";
    const symbol = span.symbol !== undefined ? ` ${span.symbol}` : "";
    const line = `- ${span.relativePath}${range}${symbol} (${span.language}, ${span.tier})`;
    const bytes = encoder.encode(line).length + 1;
    if (used + bytes > cap) break;
    lines.push(line);
    used += bytes;
  }
  return lines.join("\n");
}
