import Type from "typebox";
import Value from "typebox/value";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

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
 * One exception, because the `edit` replacement and the `rewrite` tool report per file: a batch
 * result carries `details.files` and aggregates `isError` (true when any file failed), so a
 * *partial* batch is an error result that still wrote bytes. Every file the batch reports as
 * `edited` is a change; a file it reports as `error`/`failed`/`notAttempted` is treated as
 * unchanged: the host's refusals (missing or ambiguous text, bounds, form) all happen before its
 * write, so a failed file contributes no fact instead of an invalidation this observer cannot
 * prove. A failure during the host's own in-place write can leave changed bytes behind an error
 * status; this observer does not see that case (T38 documents it). A `rewrite` preview or denial
 * carries no `files` entries, so it never invalidates.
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

/** One file of an `edit` batch result, read only as far as "did this file change". */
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

/** The `edit` batch details: one entry per requested file, where `status` is the per-file truth. */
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
 * The first file a batch reports as edited, or `undefined` when it reports none. The tracker's mark
 * is one bit for the whole session, so the first edited file already answers "evidence may be
 * stale"; the file is kept in the fact because that is what a fact is.
 */
function batchEditedPath(detailsValue: unknown): string | undefined {
  if (detailsValue === undefined || !Value.Check(BatchDetailsSchema, detailsValue)) {
    return undefined;
  }
  for (const file of (detailsValue as BatchDetails).files) {
    if (file.status === "edited") {
      const path = readablePath(file.path);
      if (path !== undefined) {
        return path;
      }
    }
  }
  return undefined;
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
    // A batch answers per file, so the call's aggregate `isError` cannot decide for the files that
    // were written: a partial batch is an error and a real change at the same time.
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
 * Registers the `tool_result` handler beside the Bash one. Registration only: no I/O, no process
 * and no scheduling, and nothing is re-indexed when the mark is set.
 */
export function registerMutationResultHook(pi: Pick<ExtensionAPI, "on">, tracker: MutationTracker): void {
  pi.on("tool_result", (event: unknown) => {
    try {
      const facts = readMutationFacts(event);
      if (facts !== undefined) {
        tracker.record(facts);
      }
    } catch {
      // An observation never changes the result the host already has.
    }
    // Exactly what makes the result untouched: no content, details or structured content patch.
    return undefined;
  });
}
