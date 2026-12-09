import type {
  BlobStore,
  StorageScope,
  ToolResultRecord,
  ToolResultRepository,
} from "../../../contracts/ports.ts";
import { isSha256Hex, sha256Hex } from "../recall/hash.ts";

/**
 * Full fallback (O05, O-05): a caller that asks to re-deliver gets the complete stored form of the
 * result, always.
 *
 * ADR-0010 keeps delta omission disabled, so there is no partial form here to fall back *from*: no
 * delta, no page, no byte cap, no "already visible" hint. The registry is not a parameter of this
 * module, which is what makes "visibility never changes what is delivered" structural rather than a
 * promise. Nothing is re-executed and nothing is rewritten: the bytes are the stored ones, verified
 * against the hash the capture recorded.
 *
 * A result whose exact captured bytes are gone is served from the stored normalized or rendered
 * snapshot instead, and says so: those are complete stored forms of the same result, never a delta
 * and never a reconstruction.
 */

/** Which stored snapshot answered the re-delivery; each one is complete for its level. */
export type StoredFormLevel = "raw" | "normalized" | "rendered";

export interface FullDelivery {
  readonly status: "full";
  readonly id: string;
  readonly level: StoredFormLevel;
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly byteLength: number;
  readonly note: string;
}

export interface FullDeliveryUnavailable {
  readonly status: "unavailable";
  readonly id: string;
  readonly reason: "not-found" | "expired" | "denied" | "unavailable";
  readonly message: string;
}

export type FullDeliveryOutcome = FullDelivery | FullDeliveryUnavailable;

export interface FullFallbackOptions {
  readonly scope: StorageScope;
  readonly storage: Pick<ToolResultRepository, "byId">;
  readonly blobs: Pick<BlobStore, "get">;
}

export interface FullFallback {
  redeliver(id: string): FullDeliveryOutcome;
}

const FULL_NOTES: Readonly<Record<StoredFormLevel, string>> = Object.freeze({
  raw: "Complete stored form: the exact captured bytes, unchanged.",
  normalized:
    "Complete stored form: the stored normalized snapshot of this result; the exact captured bytes are no longer stored.",
  rendered:
    "Complete stored form: the stored rendered snapshot of this result; the exact captured bytes are no longer stored.",
});

function unavailable(
  id: string,
  reason: FullDeliveryUnavailable["reason"],
  message: string,
): FullDeliveryUnavailable {
  return { status: "unavailable", id, reason, message };
}

/**
 * The snapshots this result can still serve, most faithful first. A level the capture never wrote
 * is skipped; a level whose bytes are gone is skipped; unreadable storage is reported, not papered
 * over. This is the same order `recall` serves from, kept local because the recall service's
 * selector is internal to its session read and this module must not page.
 */
function candidates(
  record: ToolResultRecord,
): ReadonlyArray<{ level: StoredFormLevel; blobId: string | undefined; expected: string }> {
  return [
    { level: "raw", blobId: record.rawBlobId, expected: record.contentHash },
    { level: "normalized", blobId: record.normalizedBlobId, expected: record.normalizedBlobId ?? "" },
    { level: "rendered", blobId: record.renderedBlobId, expected: record.renderedBlobId ?? "" },
  ];
}

export function createFullFallback(options: FullFallbackOptions): FullFallback {
  function redeliver(id: string): FullDeliveryOutcome {
    const row = options.storage.byId(options.scope, id);
    switch (row.status) {
      case "found":
        break;
      case "denied":
        return unavailable(id, "denied", `result "${id}" belongs to a different session or workspace`);
      case "expired":
        return unavailable(id, "expired", "the captured bytes of this result are no longer stored");
      case "unavailable":
        return unavailable(id, "unavailable", `the result store is unavailable: ${row.reason}`);
      case "not-found":
        return unavailable(id, "not-found", `no stored result has id "${id}" in this session`);
      case "conflict":
      case "invalid":
        return unavailable(id, "unavailable", `the result store rejected the lookup: ${row.reason}`);
    }

    for (const candidate of candidates(row.value)) {
      const blobId = candidate.blobId;
      // A level this store never wrote (absent or malformed id) is not a form it can serve.
      if (blobId === undefined || !isSha256Hex(blobId)) {
        continue;
      }
      const blob = options.blobs.get(options.scope, blobId);
      if (blob.status === "found") {
        if (sha256Hex(blob.value.bytes) !== candidate.expected) {
          return unavailable(id, "unavailable", "the stored bytes do not match the recorded content hash");
        }
        return {
          status: "full",
          id,
          level: candidate.level,
          bytes: blob.value.bytes,
          text: Buffer.from(blob.value.bytes).toString("utf8"),
          byteLength: blob.value.bytes.byteLength,
          note: FULL_NOTES[candidate.level],
        };
      }
      if (blob.status === "not-found" || blob.status === "expired") {
        // This form is gone; a weaker but still complete form of the same result may remain.
        continue;
      }
      return unavailable(id, "unavailable", `the blob store is unavailable: ${blob.reason}`);
    }

    return unavailable(id, "expired", "no complete stored form of this result remains in this session");
  }

  return { redeliver };
}
