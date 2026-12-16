import { basename } from "node:path";

import type { StaleLocation } from "../../../contracts/evidence.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import type { OutputRecord } from "../../output/adapters/records.ts";
import type { ComparisonDetail } from "../../output/comparison.ts";
import {
  DEFAULT_MAX_FAILURE_ANCHORS,
  deriveFailures,
  type FailureAnchor,
  type FailureChange,
  type FailureComparison,
  type FailureCounts,
} from "./derive.ts";
import { workspaceRelative } from "./paths.ts";
import { isDecodableText, readSourceRange } from "../../workspace/source.ts";
import { isSensitiveFile } from "../../workspace/sensitive.ts";

/**
 * E04 requirements 2-4: the bounded, authorized read of the exact current source of the failures the
 * stored comparison called new or modified.
 *
 * Nothing in this path executes anything. The capture was already parsed by the adapters, the
 * comparison was already made by O04, and the only I/O is the same verified current-byte read
 * `explore` uses: the authorized scope decides what may be read, the current bytes decide whether
 * the location still holds, and a span that does not verify is reported as stale instead of being
 * returned. Both bounds — failures and spans — are documented constants here, a bitten bound is
 * reported as a coverage limit, and the call's own deadline and cancellation stop the reads.
 *
 * What verification can and cannot prove: a captured report carries no content hash, so a span is
 * verified as "readable inside the authorized scope, in a file that exists, at a range the current
 * bytes still have". A file that shrank past the line, a removed file or a denied path is therefore
 * caught, and a file that was edited in place on the same line is not — the runner's code frame is
 * not used as expected text, because a frame may re-indent or truncate the line it prints. That is
 * the honest limit of deriving source from a capture, and it is stated rather than papered over.
 *
 * Two things are refused instead of being read out loud, and both use the existing `unresolved`
 * channel — the same one a denied or outside-scope span already uses — so the block says what it
 * did not retrieve and never hints at what the bytes hold: a path the sensitive-name policy names
 * (`sensitive-path`, refused before the file is opened), and a range whose bytes are binary or not
 * valid UTF-8 (`undecodable-source`, refused after the read).
 */

/**
 * How one unretrieved failure reads in the block: the reason first, the identity after it.
 *
 * The block bounds a line at `MAX_ANNOTATION_LINE_CHARS`, and a parameterized test title can be a
 * paragraph, so an entry written identity-first loses its reason to the cut: the block then says a
 * failure was not retrieved and not why, which is the part a reader cannot reconstruct. The title
 * is what gives instead — the counters above already say which failures the comparison found.
 */
const UNRESOLVED_IDENTITY_CHARS = 100;

function unresolvedEntry(identity: string, reason: string): string {
  const title =
    identity.length <= UNRESOLVED_IDENTITY_CHARS
      ? identity
      : `${identity.slice(0, UNRESOLVED_IDENTITY_CHARS - 1)}…`;
  return `${reason} (${title})`;
}

/**
 * Spans one call may read, and the number the annotation block can carry: the block is the only
 * model-visible surface of this arm, so the read bound and the published bound are the same number
 * rather than one reading source nobody sees.
 */
export const DEFAULT_MAX_FAILURE_SPANS = 2;

/** What one call may do: the flag, the two bounds and the clock of the call deadline. */
export interface FailureRetrievalSettings {
  /**
   * `features.failureRetrieval`. Off means the call is not reached: nothing is derived, nothing is
   * read, and no file is opened. It is asked exactly once, before anything else.
   */
  enabled(): boolean;
  /** Overrides `DEFAULT_MAX_FAILURE_ANCHORS`. */
  readonly maxAnchors?: number;
  /** Overrides `DEFAULT_MAX_FAILURE_SPANS`. */
  readonly maxSpans?: number;
  /** Injected clock for the call deadline; defaults to `Date.now`. */
  readonly now?: () => number;
}

export interface FailureRetrievalRequest {
  /** The stored comparison of this capture against the baseline of the same operation. */
  readonly comparison: ComparisonDetail;
  /** The normalized record the comparison compared: the current capture. */
  readonly record: OutputRecord;
  readonly ctx: RequestContext;
}

/** One verified failure location: the exact current bytes of the line the capture pointed at. */
export interface FailureSpan {
  readonly identity: string;
  readonly change: FailureChange;
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  /** SHA-256 of the whole file as it was read for this span. */
  readonly contentHash: string;
  /** The exact current bytes of the range, never a reconstruction of the capture. */
  readonly text: string;
  readonly column?: number;
  /** TypeScript diagnostic code, when the anchor came from a compiler report. */
  readonly code?: string;
}

/**
 * What one call produced. `found` and `stale` are ordinary outcomes: source that verified, and
 * source that did not verify and was therefore not returned. `cancelled` and `timeout` can carry
 * spans already read, and `disabled` carries nothing at all.
 */
export interface FailureRetrievalResult {
  readonly status: "disabled" | "refused" | "empty" | "found" | "stale" | "cancelled" | "timeout";
  /** Absent exactly when the flag was off: a disabled call consulted no comparison. */
  readonly comparison?: FailureComparison;
  /** Absent exactly when the flag was off. */
  readonly counts?: FailureCounts;
  readonly anchors: readonly FailureAnchor[];
  readonly spans: readonly FailureSpan[];
  /** Locations the current bytes did not verify; they are reported, never returned. */
  readonly stale: readonly StaleLocation[];
  /** Failures this call could not place or was not allowed to read, with the reason. */
  readonly unresolved: readonly string[];
  readonly limits: readonly string[];
  /** Why nothing was derived, in the comparison's or the record's own words. */
  readonly reason?: string;
}

function emptyResult(status: FailureRetrievalResult["status"]): FailureRetrievalResult {
  return { status, anchors: [], spans: [], stale: [], unresolved: [], limits: [] };
}

/**
 * Derives the failure anchors of one capture and reads their exact current source.
 *
 * It never throws for an ordinary absence: a missing file, an unverifiable range, a bound or a
 * cancellation is a reported state. The flag is asked first, so a flag-off call performs no read
 * and consults no comparison.
 */
export async function retrieveFailures(
  request: FailureRetrievalRequest,
  settings: FailureRetrievalSettings,
): Promise<FailureRetrievalResult> {
  if (!settings.enabled()) {
    return emptyResult("disabled");
  }

  const derivation = deriveFailures(
    { comparison: request.comparison, record: request.record },
    { maxAnchors: settings.maxAnchors ?? DEFAULT_MAX_FAILURE_ANCHORS },
  );
  const unresolved = [...derivation.unresolved];
  const limits = [...derivation.limits];
  const base = {
    comparison: derivation.comparison,
    counts: derivation.counts,
    anchors: derivation.anchors,
  };

  if (derivation.status === "refused") {
    return {
      status: "refused",
      ...base,
      ...(derivation.reason === undefined ? {} : { reason: derivation.reason }),
      spans: [],
      stale: [],
      unresolved,
      limits,
    };
  }
  if (derivation.anchors.length === 0) {
    return { status: "empty", ...base, spans: [], stale: [], unresolved, limits };
  }

  const ctx = request.ctx;
  const now = settings.now ?? Date.now;
  const maxSpans = settings.maxSpans ?? DEFAULT_MAX_FAILURE_SPANS;
  const deadlineAt = now() + ctx.deadlineMs;
  const spans: FailureSpan[] = [];
  const stale: StaleLocation[] = [];
  let reads = 0;
  let status: FailureRetrievalResult["status"] = "empty";

  for (const anchor of derivation.anchors) {
    if (ctx.signal.aborted) {
      status = "cancelled";
      break;
    }
    if (now() >= deadlineAt) {
      limits.push(`failure-time-budget:exhausted:${String(ctx.deadlineMs)}ms`);
      status = "timeout";
      break;
    }
    if (reads >= maxSpans) {
      limits.push(`failure-spans-limit:${String(maxSpans)}`);
      break;
    }
    if (anchor.capturedPath === undefined || anchor.line === undefined) {
      unresolved.push(unresolvedEntry(anchor.identity, "the capture printed no source location for this failure"));
      continue;
    }
    const placed = workspaceRelative(anchor.capturedPath, ctx.workspace.root);
    if (placed.status === "outside") {
      unresolved.push(unresolvedEntry(anchor.identity, placed.detail));
      continue;
    }
    // Refused before the read, in the shape a denied span already uses: a credential is never a
    // failure's current source, and saying so needs no knowledge of what the file holds.
    if (isSensitiveFile(basename(placed.relativePath))) {
      unresolved.push(unresolvedEntry(anchor.identity, `sensitive-path: ${placed.relativePath}`));
      continue;
    }

    reads += 1;
    const read = await readSourceRange(ctx, {
      relativePath: placed.relativePath,
      startLine: anchor.line,
      endLine: anchor.line,
    });
    switch (read.status) {
      case "verified":
      case "partial":
        // The bytes were decoded leniently to reach this point, so a range that carries a NUL byte
        // or the replacement character is binary or undecodable and is refused instead of quoted.
        if (!isDecodableText(read.text)) {
          unresolved.push(
            unresolvedEntry(
              anchor.identity,
              `undecodable-source: ${read.ref.relativePath}:${String(read.ref.startLine)}`,
            ),
          );
          break;
        }
        spans.push({
          identity: anchor.identity,
          change: anchor.change,
          relativePath: read.ref.relativePath,
          startLine: read.ref.startLine,
          endLine: read.ref.endLine,
          contentHash: read.ref.contentHash,
          text: read.text,
          ...(anchor.column === undefined ? {} : { column: anchor.column }),
          ...(anchor.code === undefined ? {} : { code: anchor.code }),
        });
        if (read.status === "partial") {
          limits.push(read.limit);
        }
        break;
      case "stale":
        stale.push(read.stale);
        break;
      case "missing":
        stale.push({
          relativePath: placed.relativePath,
          startLine: anchor.line,
          endLine: anchor.line,
          reason: "path-missing",
          detail: read.detail,
        });
        break;
      case "denied":
        unresolved.push(unresolvedEntry(anchor.identity, `${read.reason}: ${read.detail}`));
        break;
    }
  }

  if (status === "empty") {
    status = spans.length > 0 ? "found" : stale.length > 0 ? "stale" : "empty";
  }
  return { status, ...base, spans, stale, unresolved, limits };
}
