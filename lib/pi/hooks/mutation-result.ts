import { existsSync } from "node:fs";
import { open as fsOpen } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import Type from "typebox";
import Value from "typebox/value";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import {
  fingerprintDeliveredLines,
  splitDeliveredLines,
  type DeliveredFunctions,
} from "../../context/delivered-functions.ts";
import type { EvidenceRegistry } from "../../context/evidence/registry.ts";
import {
  READ_SNAPSHOT_MAX_BYTES,
  resolveSnapshotPath,
  type ReadSnapshots,
} from "../../context/read-snapshots.ts";

/**
 * Mutating-tool observer (A03): the native `edit` and `write` tools changed a file, so evidence
 * this session already cached may describe bytes that are no longer there.
 *
 * It observes only. The handler returns `undefined` in every case, because a returned patch is a
 * replacement in the host's `tool_result` chain — returning `content` alone even drops
 * `structuredContent` — so nothing here may return one. No content, details, structured content,
 * `isError` or usage is touched, no file is read and nothing is executed. A failed, cancelled or
 * error result, and a result that reports no actual change, invalidates nothing.
 *
 * One exception, because the `rewrite` tool reports per file: its apply result carries
 * `details.files` and aggregates `isError` (true when any file failed), so a *partial* apply is
 * an error result that still wrote bytes. Every file the apply reports as `edited` is a change;
 * a file it reports as `error`/`failed`/`notAttempted` is treated as unchanged: the refusals
 * (missing or ambiguous text, bounds, form) all happen before any write, so a failed file
 * contributes no fact instead of an invalidation this observer cannot prove. A failure during an
 * in-place write can leave changed bytes behind an error status; this observer does not see that
 * case (T38 documents it). A `rewrite` preview or denial carries no `edited` entries, so it
 * never invalidates. The unified `edit` tool is single-file: its owned details name `path` with
 * `changed: true`, and a pure-text delegation carries the host's own details, so the single-file
 * path below covers it.
 *
 * `find` and `ls` only read the tree, so they need no observer and are left untouched.
 */

export const OBSERVED_MUTATION_TOOLS = ["edit", "write", "rewrite"] as const;

export type ObservedMutationTool = (typeof OBSERVED_MUTATION_TOOLS)[number];

/**
 * Everything the observer reads is validated as plain data first: the host payload is external, so
 * an unreadable shape is ignored instead of being guessed at.
 */
const MutationEventSchema = Type.Object({
  toolName: Type.Union([Type.Literal("edit"), Type.Literal("write"), Type.Literal("rewrite")]),
  toolCallId: Type.String({ minLength: 1 }),
  input: Type.Object({ path: Type.Optional(Type.String()) }),
  isError: Type.Boolean(),
});

/**
 * The result details that answer "did this call change anything": `changed: false` is a host
 * report of a no-op write, and the native `edit` diff is empty when every replacement was
 * identical. `path` is accepted here too, because that is the only place a result can name the
 * file without the input.
 */
const DetailsSchema = Type.Object({
  path: Type.Optional(Type.String()),
  changed: Type.Optional(Type.Boolean()),
  patch: Type.Optional(Type.String()),
});

/** One file of a `rewrite` apply result, read only as far as "did this file change". */
const BatchFileSchema = Type.Object({
  path: Type.String({ minLength: 1 }),
  status: Type.Union([
    Type.Literal("edited"),
    Type.Literal("error"),
    Type.Literal("failed"),
    Type.Literal("notAttempted"),
  ]),
  replaced: Type.Optional(Type.Number()),
  error: Type.Optional(Type.String()),
});

/** The `rewrite` apply details: one entry per planned file, where `status` is the per-file truth. */
const BatchDetailsSchema = Type.Object({
  files: Type.Array(BatchFileSchema),
  edited: Type.Optional(Type.Number()),
  failed: Type.Optional(Type.Number()),
});

interface BatchFile {
  path: string;
  status: "edited" | "error" | "failed" | "notAttempted";
}

interface BatchDetails {
  files: readonly BatchFile[];
}

/**
 * The first file a rewrite apply reports as edited, or `undefined` when it reports none. The tracker's mark
 * is one bit for the whole session, so the first edited file already answers "evidence may be
 * stale"; the file is kept in the fact because that is what a fact is.
 */
function batchEditedPaths(detailsValue: unknown): string[] {
  if (detailsValue === undefined || !Value.Check(BatchDetailsSchema, detailsValue)) {
    return [];
  }
  const paths: string[] = [];
  for (const file of (detailsValue as BatchDetails).files) {
    if (file.status === "edited") {
      const path = readablePath(file.path);
      if (path !== undefined) {
        paths.push(path);
      }
    }
  }
  return paths;
}

function batchEditedPath(detailsValue: unknown): string | undefined {
  return batchEditedPaths(detailsValue)[0];
}

interface Details {
  path?: string;
  changed?: boolean;
  patch?: string;
}

/** One file the session observed a real change in. */
export interface MutationFacts {
  readonly toolName: ObservedMutationTool;
  /** The path the result named, exactly as reported; never resolved and never read from disk. */
  readonly path: string;
}

function readablePath(...candidates: Array<string | undefined>): string | undefined {
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate.trim().length > 0) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * What one `tool_result` reported about a mutation. `undefined` means this result proves no change,
 * not that nothing changed on disk: a write that failed part-way can leave changed bytes behind an
 * error status, which this observer does not see (T38).
 */
export function readMutationFacts(event: unknown): MutationFacts | undefined {
  try {
    if (!Value.Check(MutationEventSchema, event)) {
      return undefined;
    }
    const record = event as Record<string, unknown>;
    const detailsValue = record["details"];
    const toolName = record["toolName"] as ObservedMutationTool;
    // A rewrite apply answers per file, so the call's aggregate `isError` cannot decide for the
    // files that were written: a partial apply is an error and a real change at the same time.
    const batchPath = batchEditedPath(detailsValue);
    if (batchPath !== undefined) {
      return { toolName, path: batchPath };
    }
    if (record["isError"] === true) {
      // A failed or aborted single call is treated as unchanged: the host's refusals come before its
      // write. A failure during the write itself can leave bytes behind, which this does not see.
      return undefined;
    }
    const details =
      detailsValue !== undefined && Value.Check(DetailsSchema, detailsValue)
        ? (detailsValue as Details)
        : undefined;
    if (details?.changed === false) {
      return undefined;
    }
    if (details?.patch !== undefined && details.patch.trim() === "") {
      return undefined;
    }
    const path = readablePath(details?.path, (record["input"] as { path?: string }).path);
    if (path === undefined) {
      return undefined;
    }
    return { toolName, path };
  } catch {
    // An unreadable payload is not a change.
    return undefined;
  }
}

/**
 * The pending invalidation mark: one bit, so two mutations and two thousand mutations cost the
 * same, and the reader that re-derives evidence consumes them all at once.
 */
export interface MutationTracker {
  /** Records one observed mutation; every record coalesces into the single pending mark. */
  record(facts: MutationFacts): void;
  /** True while a mutation was observed and no consumer has re-derived its evidence yet. */
  pending(): boolean;
  /** Reads and clears the mark; `true` means the caller must re-check what it cached. */
  take(): boolean;
}

export function createMutationTracker(): MutationTracker {
  let marked = false;
  return {
    record(): void {
      marked = true;
    },
    pending: (): boolean => marked,
    take(): boolean {
      const invalidated = marked;
      marked = false;
      return invalidated;
    },
  };
}

/**
 * Every file one result proves changed: all edited rewrite entries, or the single fact. The
 * tracker's one-bit mark needs only the first, but snapshot refresh needs each path.
 */
export function readMutationFactsList(event: unknown): MutationFacts[] {
  const first = readMutationFacts(event);
  if (first === undefined) return [];
  try {
    const detailsValue = (event as Record<string, unknown>)?.["details"];
    const paths = batchEditedPaths(detailsValue);
    if (paths.length > 0) return paths.map((path) => ({ toolName: first.toolName, path }));
  } catch {
    // Fall through to the single fact already read.
  }
  return [first];
}

/**
 * Refreshes one snapshot from disk with a bounded read (T1): at most the snapshot cap is ever
 * held, over-cap forgets, and any failure forgets without throwing. Exported so the composition
 * can supply it as the native-write callback; the hook itself only calls it when wired.
 */
export async function refreshReadSnapshotFromDisk(
  snapshots: ReadSnapshots,
  path: string,
  cwd?: string,
): Promise<void> {
  const absolutePath = resolveSnapshotPath(path, cwd);
  // F15: capture the generation this refresh started in; a clearAll() during the async
  // read advances it, dropping the late record and sparing a newer snapshot from forget.
  const generation = typeof snapshots.generation === "function" ? snapshots.generation() : undefined;
  const forgetIfCurrent = (): void => {
    if (generation === undefined || typeof snapshots.generation !== "function" || snapshots.generation() === generation) {
      snapshots.forget(absolutePath);
    }
  };
  try {
    const handle = await fsOpen(absolutePath, "r");
    try {
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of handle.createReadStream()) {
        total += chunk.byteLength;
        if (total > READ_SNAPSHOT_MAX_BYTES) {
          forgetIfCurrent();
          return;
        }
        chunks.push(Buffer.from(chunk));
      }
      snapshots.record(absolutePath, Buffer.concat(chunks), undefined, generation);
    } finally {
      await handle.close();
    }
  } catch {
    try {
      forgetIfCurrent();
    } catch {
      // Best-effort bookkeeping only.
    }
  }
}

/** Callback the composition may supply for a native `write`: refresh the snapshot for the file. */
export type NativeWriteSnapshotRefresh = (
  facts: MutationFacts,
  cwd: string | undefined,
) => void | Promise<void>;

export interface MutationResultHookOptions {
  /**
   * Called (and awaited when it returns a promise) for every file a proven
   * `edit`/`write`/`rewrite` result changed, with the session cwd from the
   * handler context. This is the CIE invalidation seam: the composition
   * forwards each fact to the session index manager. A throwing callback is
   * swallowed and never changes the host result.
   */
  onMutation?: (facts: MutationFacts, cwd: string | undefined) => void | Promise<void>;
  /**
   * When supplied (and no `onNativeWrite` callback is), a proven native `write` refreshes its
   * snapshot from disk with a bounded read. Absent both, this hook reads no file at all and
   * keeps its original observe-only contract exactly.
   */
  snapshots?: ReadSnapshots;
  /**
   * Called (and awaited when it returns a promise) for each file a successful native `write`
   * proves changed, with the session cwd from the handler context. Owned `edit`/`rewrite`
   * refresh in-tool and never invoke this. A throwing callback is swallowed.
   */
  onNativeWrite?: NativeWriteSnapshotRefresh;
  /**
   * T8: session evidence registry invalidated (per proven file) on every proven mutation
   * fact — including each edited file of a partial rewrite — and, gate-on only, minted
   * for verified whole-file Write / single-range Edit results (see `mintVerifiedMutationEvidence`).
   */
  evidence?: EvidenceRegistry;
  /** T8: shipped delivered-block registry cleared per proven mutated file. */
  delivered?: DeliveredFunctions;
  /** `features.contextReuse`; minting requires it true. Invalidation is gate-independent. */
  contextReuse?: () => boolean;
  /** Nested/codemode call ids: their args are not model-visible, so they never mint. */
  isNestedCall?: (toolCallId: string) => boolean;
}

/**
 * Session/branch ids from a hook context, with the tools' `session-unknown`/`main`
 * defaults. F02/S42: the branch identity is the ROOT entry of `getBranch()` (stable
 * across appends; Pi exposes no stable branch id), with the leaf only as fallback.
 */
function sessionIdsOfValue(value: unknown): { sessionId: string; branchId: string } {
  try {
    const manager = (value as { sessionManager?: { getSessionId?: () => unknown; getLeafId?: () => unknown; getBranch?: () => unknown } } | undefined)?.sessionManager;
    const sessionId = manager?.getSessionId?.();
    let branchId: unknown;
    try {
      const branch = manager?.getBranch?.();
      branchId = Array.isArray(branch) ? (branch[0] as { id?: unknown } | undefined)?.id : undefined;
    } catch {
      branchId = undefined;
    }
    if (typeof branchId !== "string" || branchId.length === 0) branchId = manager?.getLeafId?.();
    return {
      sessionId: typeof sessionId === "string" && sessionId.length > 0 ? sessionId : "session-unknown",
      branchId: typeof branchId === "string" && branchId.length > 0 ? branchId : "main",
    };
  } catch {
    return { sessionId: "session-unknown", branchId: "main" };
  }
}

/** Bounded read of a file's final bytes (snapshot cap); `undefined` on any failure/over-cap. */
async function readBoundedFile(path: string, cwd?: string): Promise<string | undefined> {
  const absolutePath = resolveSnapshotPath(path, cwd);
  try {
    const handle = await fsOpen(absolutePath, "r");
    try {
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of handle.createReadStream()) {
        total += chunk.byteLength;
        if (total > READ_SNAPSHOT_MAX_BYTES) return undefined;
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return count;
    count += 1;
    from = at + Math.max(1, needle.length);
  }
}

/**
 * T8 verified mutation evidence (conservative subset). Mints ONE evidence record (and its
 * delivered block) only when every condition is demonstrable from the `tool_result` event
 * plus the file's final bytes on disk:
 *
 * - the result proves a successful single-file `write` or `edit` (rewrite never mints here;
 *   failed/partial/denied/no-op results prove nothing);
 * - `features.contextReuse` is on and the call is not nested/codemode (args model-visible);
 * - the event carries the model-visible args: whole-file `input.content` for write, exactly
 *   one `{oldText,newText}` edit for edit;
 * - final bytes hash-prove the args: write content byte-equal to the file, or edit newText
 *   occurring exactly once with oldText absent (single-range, unambiguous).
 *
 * Anything less mints nothing (fail-open to full reads). Exact live limitation: if the host's
 * `tool_result` event omits `input` args, no evidence is minted — args are never inferred.
 * Returns whether a record was minted.
 */
export async function mintVerifiedMutationEvidence(
  event: unknown,
  ctx: unknown,
  options: {
    readonly evidence: EvidenceRegistry;
    readonly delivered?: DeliveredFunctions;
    readonly contextReuse?: () => boolean;
    readonly isNestedCall?: (toolCallId: string) => boolean;
  },
): Promise<boolean> {
  try {
    if (options.contextReuse?.() !== true) return false;
    const facts = readMutationFacts(event);
    if (facts === undefined || facts.toolName === "rewrite") return false;
    const record = event as Record<string, unknown>;
    const toolCallId = typeof record["toolCallId"] === "string" ? (record["toolCallId"] as string) : "";
    if (toolCallId.length === 0) return false;
    const parent = (ctx as { parentToolCallId?: unknown } | undefined)?.parentToolCallId;
    if ((typeof parent === "string" && parent.length > 0) || options.isNestedCall?.(toolCallId) === true) return false;
    const input = (record["input"] as Record<string, unknown> | undefined) ?? {};
    const cwd = cwdOfValue(ctx) ?? cwdOfValue(record);
    // F15: capture the generation this mint started in, before the async file read;
    // a compact/tree/session change meanwhile advances it and the writes below drop.
    const generation = typeof options.evidence.generation === "function" ? options.evidence.generation() : undefined;
    const deliveredGeneration = typeof options.delivered?.generation === "function" ? options.delivered.generation() : undefined;
    const finalText = await readBoundedFile(facts.path, cwd);
    if (finalText === undefined) return false;
    const fileLines = splitDeliveredLines(finalText);
    let startLine: number;
    let endLine: number;
    if (facts.toolName === "write") {
      const content = input["content"];
      if (typeof content !== "string" || content !== finalText) return false;
      if (fileLines.length === 0) return false;
      startLine = 1;
      endLine = fileLines.length;
    } else {
      const edits = input["edits"];
      if (!Array.isArray(edits) || edits.length !== 1) return false;
      const only = edits[0] as Record<string, unknown> | undefined;
      const oldText = only?.["oldText"];
      const newText = only?.["newText"];
      if (typeof oldText !== "string" || typeof newText !== "string" || newText.length === 0 || oldText === newText) return false;
      if (countOccurrences(finalText, newText) !== 1) return false;
      if (oldText.length > 0 && countOccurrences(finalText, oldText) !== 0) return false;
      // F03/S43: a partial-line replacement never proves the model saw the whole line,
      // and CRLF offsets are guesswork — fail open to a full read in both cases.
      if (finalText.includes("\r")) return false;
      const at = finalText.indexOf(newText);
      const endAt = at + newText.length;
      const alignedStart = at === 0 || finalText[at - 1] === "\n";
      const alignedEnd = endAt === finalText.length || finalText[endAt] === "\n";
      if (!alignedStart || !alignedEnd) return false;
      startLine = finalText.slice(0, at).split("\n").length;
      endLine = startLine + Math.max(1, splitDeliveredLines(newText).length) - 1;
      if (endLine > fileLines.length) return false;
    }
    const workspace = cwd !== undefined ? resolve(cwd) : resolveSnapshotPath(facts.path, cwd);
    const absolute = resolveSnapshotPath(facts.path, cwd);
    const rel = relative(workspace, absolute).split(sep).join("/");
    if (rel.length === 0 || rel === ".." || rel.startsWith("../")) return false;
    const { sessionId, branchId } = sessionIdsOfValue(ctx);
    const evidenceId = options.evidence.record({
      workspace,
      path: rel,
      startLine,
      endLine,
      contentHash: fingerprintDeliveredLines(fileLines.slice(startLine - 1, endLine)),
      sourceTool: facts.toolName,
      toolCallId,
      complete: true,
      freshnessClass: "verified-range",
      sessionId,
      branchId,
      observedInTranscript: true,
      ...(generation === undefined ? {} : { generation }),
    });
    if (evidenceId === undefined) return false;
    options.delivered?.record(workspace, rel, {
      startLine,
      endLine,
      fingerprint: fingerprintDeliveredLines(fileLines.slice(startLine - 1, endLine)),
      evidenceId,
      ...(deliveredGeneration === undefined ? {} : { generation: deliveredGeneration }),
    });
    return true;
  } catch {
    return false;
  }
}

function cwdOfValue(value: unknown): string | undefined {
  const cwd = (value as { cwd?: unknown } | undefined)?.cwd;
  return typeof cwd === "string" && cwd.length > 0 ? cwd : undefined;
}

/**
 * Registers the `tool_result` handler beside the Bash one. With no snapshot options it stays
 * registration-only (no I/O); wired with snapshots or a callback, a proven native `write`
 * additionally refreshes that file's snapshot. The handler still returns `undefined` in every
 * case, so the host result is untouched. If the host does not await an async handler, a
 * callback refresh can race a following edit — the conservative reading is that the stale
 * guard then sees the pre-write snapshot and may refuse, never that it edits stale bytes.
 */
export function registerMutationResultHook(
  pi: Pick<ExtensionAPI, "on">,
  tracker: MutationTracker,
  options: MutationResultHookOptions = {},
): void {
  pi.on("tool_result", async (event: unknown, ctx?: unknown) => {
    try {
      const all = readMutationFactsList(event);
      const facts = all[0];
      if (facts !== undefined) {
        tracker.record(facts);
        const cwd = cwdOfValue(ctx) ?? cwdOfValue(event);
        // T8: proven facts (incl. each edited file of a partial rewrite; denials/no-ops
        // produced no fact above) invalidate that file's evidence/delivered/snapshot
        // state. Hash checks remain as backstop; clearing is the conservative half.
        if (options.evidence !== undefined || options.delivered !== undefined || (options.snapshots !== undefined && facts.toolName !== "write")) {
          const { sessionId, branchId } = sessionIdsOfValue(ctx);
          const workspace = cwd !== undefined ? resolve(cwd) : undefined;
          for (const fact of all) {
            try {
              const absolute = resolveSnapshotPath(fact.path, cwd);
              const rel = workspace !== undefined ? relative(workspace, absolute).split(sep).join("/") : "";
              const inside = rel.length > 0 && rel !== ".." && !rel.startsWith("../");
              if (inside && workspace !== undefined) {
                options.evidence?.invalidatePath({ workspace, path: rel, sessionId, branchId });
                options.delivered?.clear(workspace, rel);
              }
              if (fact.toolName !== "write") {
                options.snapshots?.forget(fact.path, cwd);
              }
            } catch {
              // Invalidation bookkeeping never changes the host result.
            }
          }
        }
        // T8: verified Write / single-range Edit evidence minting (gate-on, non-nested,
        // final-bytes proven). Runs after invalidation so a mint replaces stale state.
        if (options.evidence !== undefined && (facts.toolName === "write" || facts.toolName === "edit") && all.length === 1) {
          try {
            await mintVerifiedMutationEvidence(event, ctx, {
              evidence: options.evidence,
              ...(options.delivered === undefined ? {} : { delivered: options.delivered }),
              ...(options.contextReuse === undefined ? {} : { contextReuse: options.contextReuse }),
              ...(options.isNestedCall === undefined ? {} : { isNestedCall: options.isNestedCall }),
            });
          } catch {
            // Minting failure never changes the host result.
          }
        }
        if (options.onMutation !== undefined) {
          for (const fact of all) {
            try {
              await options.onMutation(fact, cwd);
            } catch {
              // A CIE invalidation failure never changes the result the host already has.
            }
          }
        }
        if (facts.toolName === "write" && (options.onNativeWrite !== undefined || options.snapshots !== undefined)) {
          for (const fact of all) {
            try {
              if (options.onNativeWrite !== undefined) {
                await options.onNativeWrite(fact, cwd);
              } else if (options.snapshots !== undefined) {
                await refreshReadSnapshotFromDisk(options.snapshots, fact.path, cwd);
              }
            } catch {
              // A refresh failure never changes the result the host already has.
            }
          }
        }
      }
    } catch {
      // An observation never changes the result the host already has.
    }
    // Exactly what makes the result untouched: no content, details or structured content patch.
    return undefined;
  });
}

/**
 * The slice of the CIE index manager the mutation notifiers need. Structural
 * so the composition can pass its session manager (or nothing) without this
 * hook module depending on the indexer implementation.
 */
export interface CieMutationManagerLike {
  status(): {
    readonly closed: boolean;
    readonly workspaces: readonly { readonly root: string; readonly manifestRevision: number | null }[];
  };
  notePathChanged(target: string, relativePath?: string): boolean;
}

/** Deepest (longest-root) first: a nested primed workspace beats its primed parent. */
function byMostSpecificRoot(workspaces: readonly { readonly root: string; readonly manifestRevision: number | null }[]): readonly { readonly root: string; readonly manifestRevision: number | null }[] {
  return [...workspaces].sort((a, b) => b.root.length - a.root.length || (a.root < b.root ? -1 : a.root > b.root ? 1 : 0));
}

function primedWorkspaces(manager: CieMutationManagerLike | undefined): readonly { readonly root: string; readonly manifestRevision: number | null }[] {
  if (manager === undefined) return [];
  try {
    if (manager.status().closed) return [];
    // Only a workspace the manager has already refreshed (manifestRevision
    // set) is noted: scheduling a refresh for a merely registered workspace
    // would force an index build no search asked for.
    return manager.status().workspaces.filter((ws) => ws.manifestRevision !== null);
  } catch {
    return [];
  }
}

/**
 * Forwards one proven mutation path to the CIE manager of the primed
 * workspace containing it (absolute paths, cwd-relative paths, and paths
 * already workspace-relative are all accepted). Returns whether a manager
 * workspace was noted. Never throws and never forces a build: with no
 * manager, or no primed workspace containing the path, it is a no-op.
 */
export function noteCiePathChanged(
  manager: CieMutationManagerLike | undefined,
  cwd: string | undefined,
  path: string,
): boolean {
  try {
    if (path.trim().length === 0) return false;
    const workspaces = primedWorkspaces(manager);
    if (manager === undefined || workspaces.length === 0) return false;
    const absolute = isAbsolute(path) ? resolve(path) : cwd !== undefined ? resolve(cwd, path) : resolve(path);
    for (const ws of byMostSpecificRoot(workspaces)) {
      const rel = relative(ws.root, absolute);
      if (rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) {
        if (manager.notePathChanged(ws.root, rel.split(sep).join("/"))) return true;
      }
    }
    if (!isAbsolute(path)) {
      for (const ws of byMostSpecificRoot(workspaces)) {
        if (existsSync(join(ws.root, path)) && manager.notePathChanged(ws.root, path.split(sep).join("/"))) return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Forwards a possible-mutation signal with no single file (a successful
 * `bash` result) to the primed workspace containing `cwd`, or to every
 * primed workspace when no cwd is known. Returns whether anything was
 * noted. Never throws and never forces a build.
 */
export function noteCieWorkspaceChanged(
  manager: CieMutationManagerLike | undefined,
  cwd: string | undefined,
): boolean {
  try {
    const workspaces = primedWorkspaces(manager);
    if (manager === undefined || workspaces.length === 0) return false;
    if (cwd === undefined || cwd.trim().length === 0) {
      let noted = false;
      for (const ws of workspaces) noted = manager.notePathChanged(ws.root) || noted;
      return noted;
    }
    const absolute = resolve(cwd);
    for (const ws of byMostSpecificRoot(workspaces)) {
      const rel = relative(ws.root, absolute);
      if (rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) {
        return manager.notePathChanged(ws.root);
      }
    }
    return false;
  } catch {
    return false;
  }
}
