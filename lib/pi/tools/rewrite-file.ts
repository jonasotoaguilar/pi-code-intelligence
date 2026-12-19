/**
 * The bounded regular-file reader shared by the rewrite preview and a future apply slice:
 * the trust/identity and byte-budget invariants of opening one candidate file, isolated so
 * both callers enforce exactly the same rules. Enumeration, name policy, matching and preview
 * rendering stay with the caller; this module owns only the opened file. The same validation
 * backs the one narrow write use (`writeRegularFileBounded`): it opens the candidate `O_RDWR`
 * instead, compares the descriptor's bytes with the caller's expected snapshot, and writes the
 * replacement only through that verified descriptor — never through a reopened pathname.
 *
 * Invariants, in order:
 * - The path is `lstat`-ed (never followed at the final component): a symlink, a non-regular
 *   entry, a multiply linked file (`nlink > 1`), or a file over the per-file byte bound is
 *   rejected before it is opened, let alone read.
 * - The candidate is opened once with `O_NOFOLLOW` and, where the platform offers it,
 *   `O_NONBLOCK` (so a FIFO swapped in after the `lstat` cannot block the open; the `fstat`
 *   below then rejects it as non-regular). A successfully opened candidate is accounted
 *   exactly once in the budget, before any post-open rejection can drop it.
 * - The opened descriptor must name the same file (device + inode) as the pre-open `lstat`,
 *   must still be regular and singly linked, and must still fit the per-file bound.
 * - The candidate's actual canonical name must be exactly the expected canonical path under
 *   the canonical root — not merely some other inside-root path — and that name must resolve
 *   (by `lstat`) to the same file the descriptor was opened on. A directory component swapped
 *   for a link to another inside-root location therefore rejects instead of reading through it.
 * - The read is bounded to the expected size plus one sentinel byte, and both the expected
 *   size and its sentinel must fit inside the budget's remaining bytes before the read starts:
 *   the sentinel is reserved against the declared limit, never read past it. Every chunk
 *   actually read — file bytes and the sentinel byte alike, on success and on rejection — is
 *   charged to the budget as it arrives, so `bytesCharged` never exceeds `maxBytes` and failed
 *   or changed reads still consume budget. A file that grew past its snapshot, shrank, or
 *   changed state under the descriptor is rejected from the bytes read, never trusted.
 *
 * Residual (no portable atomicity claim): pathname resolution is not atomic. `O_NOFOLLOW`
 * binds only the final component, and between the canonical-name check and the open, or
 * during the read, a concurrent writer who can rename directory components can still redirect
 * the path; the identity checks bind the descriptor to the checked file at check time but
 * cannot bind the namespace to a hostile concurrent swap. Node has no portable
 * `openat2(RESOLVE_BENEATH)`-style anchored open, so this reader narrows — it does not close —
 * that hostile-namespace window. It also assumes sequential calls on one budget: concurrent
 * callers sharing a budget could each reserve against the same remaining bytes.
 *
 * The budget is deliberately a plain mutable record the caller creates per operation: the
 * caller reads `filesAttempted`/`bytesCharged` back for its own reporting, and a later apply
 * slice reuses the same accounting rather than re-deriving it.
 */

import { constants } from "node:fs";
import type { Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

const OPERATION_ABORTED = "Operation aborted";

/** Reasons a candidate was rejected without (or before) a usable read, in this reader's terms. */
export type BoundedFileIneligibleReason =
  | "symlink"
  | "hardlink"
  | "too-large"
  | "unsupported-entry"
  | "unreadable";

/**
 * The byte/file budget one bounded scan charges against. `filesAttempted` counts opened
 * candidates once per attempt — incremented immediately after a successful open, so a
 * post-open rejection (non-regular, multiply linked, identity or canonical-name mismatch,
 * changed or failed read) still consumes one. `bytesCharged` counts bytes actually read,
 * including rejected reads and a sentinel byte when one is read; it never exceeds `maxBytes`.
 */
export interface BoundedReadBudget {
  readonly maxFiles: number;
  readonly maxBytes: number;
  readonly maxPerFileBytes: number;
  filesAttempted: number;
  bytesCharged: number;
}

export function createBoundedReadBudget(limits: {
  readonly maxFiles: number;
  readonly maxBytes: number;
  readonly maxPerFileBytes: number;
}): BoundedReadBudget {
  return {
    maxFiles: limits.maxFiles,
    maxBytes: limits.maxBytes,
    maxPerFileBytes: limits.maxPerFileBytes,
    filesAttempted: 0,
    bytesCharged: 0,
  };
}

/** The opened file's identity snapshot, for a caller to revalidate later (future apply). */
export interface BoundedFileIdentity {
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
}

export type BoundedFileRead =
  | { readonly status: "ok"; readonly bytes: Buffer; readonly identity: BoundedFileIdentity }
  | { readonly status: "ineligible"; readonly reason: BoundedFileIneligibleReason }
  | { readonly status: "capped"; readonly reason: "files" | "bytes" };

/**
 * The narrow write use of this validation path: revalidate `expectedBytes` on the opened
 * descriptor, then write `newBytes` through that same descriptor. `beforeWrite` runs after the
 * byte comparison and before the first written byte, so a failure thrown there leaves the file
 * untouched; it exists so a caller/test can fail one file's write without bypassing any check.
 */
export interface BoundedFileWriteRequest extends BoundedFileReadRequest {
  readonly expectedBytes: Buffer;
  readonly newBytes: Buffer;
  readonly beforeWrite?: () => void | Promise<void>;
}

export type BoundedFileWrite =
  | { readonly status: "ok" }
  | { readonly status: "changed" }
  | { readonly status: "failed"; readonly reason: "write-failed"; readonly detail: string }
  | { readonly status: "ineligible"; readonly reason: BoundedFileIneligibleReason }
  | { readonly status: "capped"; readonly reason: "files" | "bytes" };

export interface BoundedFileReadRequest {
  /** Path to `lstat` and open; constructed by the caller under the workspace. */
  readonly absolutePath: string;
  /** The exact canonical name this file must currently resolve to under `canonicalRoot`. */
  readonly canonicalPath: string;
  /** The canonical workspace root every candidate must stay confined to. */
  readonly canonicalRoot: string;
  readonly budget: BoundedReadBudget;
  readonly signal?: AbortSignal;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new Error(OPERATION_ABORTED);
}

function isInside(parent: string, target: string): boolean {
  const candidate = relative(parent, target);
  return candidate === "" || (!candidate.startsWith("..") && !isAbsolute(candidate));
}

function errorCode(error: unknown): string | undefined {
  return error !== null && typeof error === "object" && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

function sameFileIdentity(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameFileState(left: Stats, right: Stats): boolean {
  return (
    sameFileIdentity(left, right) &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  );
}

function identityOf(info: Stats): BoundedFileIdentity {
  return { dev: info.dev, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs };
}

type OpenValidatedFile =
  | { readonly status: "ok"; readonly handle: FileHandle; readonly bytes: Buffer; readonly identity: BoundedFileIdentity }
  | { readonly status: "ineligible"; readonly reason: BoundedFileIneligibleReason }
  | { readonly status: "capped"; readonly reason: "files" | "bytes" };

/**
 * Opens one candidate under the budget and runs every identity/canonical/bounded-read check,
 * or reports exactly why it was capped or rejected. On `ok` the caller owns the descriptor and
 * must close it; every other path closes it here. Abort is the one rejection that throws
 * instead: an aborted operation must not be downgraded to a per-file ineligible entry by a
 * caller that is already tearing down.
 */
async function openValidatedRegularFile(
  request: BoundedFileReadRequest,
  writable: boolean,
): Promise<OpenValidatedFile> {
  const { absolutePath, canonicalPath, canonicalRoot, budget, signal } = request;
  throwIfAborted(signal);
  if (!isInside(canonicalRoot, canonicalPath)) {
    return { status: "ineligible", reason: "unreadable" };
  }

  let info: Stats;
  try {
    // `lstat`, never `stat`: a symlink swapped in after discovery must not be followed.
    info = await lstat(absolutePath);
  } catch {
    throwIfAborted(signal);
    return { status: "ineligible", reason: "unreadable" };
  }
  if (info.isSymbolicLink()) {
    return { status: "ineligible", reason: "symlink" };
  }
  if (!info.isFile()) {
    return { status: "ineligible", reason: "unsupported-entry" };
  }
  if (info.nlink > 1) {
    // Multiply linked before any byte is read: a second name could alias or mutate this file
    // outside the scanned path, so its content cannot be attributed to one canonical name.
    return { status: "ineligible", reason: "hardlink" };
  }
  if (info.size > budget.maxPerFileBytes) {
    return { status: "ineligible", reason: "too-large" };
  }
  if (budget.filesAttempted >= budget.maxFiles) {
    return { status: "capped", reason: "files" };
  }
  // Reserve the expected bytes plus the one sentinel byte inside the remaining budget before
  // opening: a file that exactly fills what is left still caps, never reads past the limit.
  if (info.size + 1 > budget.maxBytes - budget.bytesCharged) {
    return { status: "capped", reason: "bytes" };
  }

  const noFollow = constants.O_NOFOLLOW ?? 0;
  const nonBlocking = constants.O_NONBLOCK ?? 0;
  let handle: FileHandle | undefined;
  let keepOpen = false;
  let onAbort: (() => void) | undefined;
  try {
    try {
      handle = await open(absolutePath, (writable ? constants.O_RDWR : constants.O_RDONLY) | noFollow | nonBlocking);
    } catch (error) {
      throwIfAborted(signal);
      return {
        status: "ineligible",
        reason: errorCode(error) === "ELOOP" ? "symlink" : "unreadable",
      };
    }
    // Account the opened candidate exactly once, now — every rejection below still counts.
    budget.filesAttempted += 1;
    if (signal !== undefined) {
      onAbort = () => {
        void handle?.close().catch(() => undefined);
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }

    let opened: Stats;
    try {
      opened = await handle.stat();
    } catch {
      throwIfAborted(signal);
      return { status: "ineligible", reason: "unreadable" };
    }
    if (!opened.isFile()) {
      return { status: "ineligible", reason: "unsupported-entry" };
    }
    if (opened.nlink > 1) {
      return { status: "ineligible", reason: "hardlink" };
    }
    if (!sameFileIdentity(opened, info)) {
      // The path now names a different file than the one checked above.
      return { status: "ineligible", reason: "unreadable" };
    }
    if (opened.size > budget.maxPerFileBytes) {
      return { status: "ineligible", reason: "too-large" };
    }
    if (opened.size + 1 > budget.maxBytes - budget.bytesCharged) {
      return { status: "capped", reason: "bytes" };
    }

    throwIfAborted(signal);
    const currentRealPath = await realpath(absolutePath).catch(() => undefined);
    if (
      currentRealPath === undefined ||
      resolve(currentRealPath) !== resolve(canonicalPath) ||
      !isInside(canonicalRoot, currentRealPath)
    ) {
      // The opened file's current canonical name is not the exact expected name under the
      // root (or vanished): some inside-root path is not attribution enough.
      return { status: "ineligible", reason: "unreadable" };
    }
    const named = await lstat(canonicalPath).catch(() => undefined);
    if (
      named === undefined ||
      named.isSymbolicLink() ||
      !named.isFile() ||
      named.nlink > 1 ||
      !sameFileIdentity(named, opened)
    ) {
      // The canonical name no longer names the opened file.
      return { status: "ineligible", reason: "unreadable" };
    }
    throwIfAborted(signal);

    // One sentinel byte past the expected size, reserved above: EOF at exactly the expected
    // size is a clean read; filling the buffer means the file grew past the snapshot its size
    // was checked against, and the sentinel byte (when read) is charged like any other byte.
    const allocation = opened.size + 1;
    const buffer = Buffer.allocUnsafe(allocation);
    let offset = 0;
    let reachedEof = false;
    try {
      while (offset < allocation) {
        throwIfAborted(signal);
        const { bytesRead } = await handle.read(buffer, offset, allocation - offset, offset);
        if (bytesRead === 0) {
          reachedEof = true;
          break;
        }
        offset += bytesRead;
        budget.bytesCharged += bytesRead;
      }
    } catch (error) {
      throwIfAborted(signal);
      return { status: "ineligible", reason: "unreadable" };
    }
    if (!reachedEof || offset !== opened.size) {
      return { status: "ineligible", reason: "unreadable" };
    }
    const afterRead = await handle.stat().catch(() => undefined);
    if (afterRead === undefined || !sameFileState(opened, afterRead)) {
      return { status: "ineligible", reason: "unreadable" };
    }

    keepOpen = true;
    return { status: "ok", handle: handle as FileHandle, bytes: buffer.subarray(0, offset), identity: identityOf(opened) };
  } finally {
    if (onAbort !== undefined && signal !== undefined) {
      signal.removeEventListener("abort", onAbort);
    }
    if (!keepOpen && handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
  }
}

/** Reads one candidate file under the budget; see `openValidatedRegularFile` for the invariants. */
export async function readRegularFileBounded(request: BoundedFileReadRequest): Promise<BoundedFileRead> {
  const opened = await openValidatedRegularFile(request, false);
  if (opened.status !== "ok") return opened;
  try {
    return { status: "ok", bytes: opened.bytes, identity: opened.identity };
  } finally {
    await opened.handle.close().catch(() => undefined);
  }
}

/**
 * Writes `newBytes` to one candidate only when the validated descriptor still carries exactly
 * `expectedBytes`: the byte comparison happens on the opened descriptor, and every replacement
 * byte goes through that same descriptor. Cancellation is checked before the first mutation.
 * Once writing starts, a successful write and truncate report `ok` even if the signal aborts,
 * so cancellation does not deliberately leave a partial file or misreport a completed write.
 * An I/O failure after mutation may leave partial bytes (no atomicity or rollback claim).
 */
export async function writeRegularFileBounded(request: BoundedFileWriteRequest): Promise<BoundedFileWrite> {
  const opened = await openValidatedRegularFile(request, true);
  if (opened.status !== "ok") return opened;
  const handle = opened.handle;
  try {
    if (!opened.bytes.equals(request.expectedBytes)) {
      return { status: "changed" };
    }
    throwIfAborted(request.signal);
    await request.beforeWrite?.();
    throwIfAborted(request.signal);
    let offset = 0;
    while (offset < request.newBytes.length) {
      const { bytesWritten } = await handle.write(
        request.newBytes,
        offset,
        request.newBytes.length - offset,
        offset,
      );
      if (bytesWritten === 0) throw new Error("short write");
      offset += bytesWritten;
    }
    await handle.truncate(request.newBytes.length);
    return { status: "ok" };
  } catch (error) {
    throwIfAborted(request.signal);
    return {
      status: "failed",
      reason: "write-failed",
      detail: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}
