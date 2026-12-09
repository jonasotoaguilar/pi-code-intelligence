import type {
  BlobContent,
  BlobStore,
  BlobWriteInput,
  BlobWriteResult,
  StorageFailure,
  StorageResult,
  StorageScope,
  ToolResultRecord,
  ToolResultRepository,
} from "../../../../contracts/ports.ts";
import { sha256Hex } from "../../../../lib/context/recall/hash.ts";
import type { RecallLabels } from "../../../../lib/context/recall/service.ts";

/** In-memory `tool_results` repository with the same scope rules as the SQLite one. */
export interface FakeToolResults {
  repository: ToolResultRepository;
  rows: Map<string, ToolResultRecord>;
  /** Every accepted `record` call, including replays that the unique key rejects. */
  writes: ToolResultRecord[];
  /** Makes every call report this failure, to prove the caller degrades instead of throwing. */
  failWith?: StorageFailure;
}

export function createFakeToolResults(): FakeToolResults {
  const rows = new Map<string, ToolResultRecord>();
  const writes: ToolResultRecord[] = [];
  const fake: FakeToolResults = {
    rows,
    writes,
    repository: {
      record(result: ToolResultRecord): StorageResult<ToolResultRecord> {
        if (fake.failWith !== undefined) {
          return fake.failWith;
        }
        writes.push(result);
        if (rows.has(result.id)) {
          return { status: "conflict", reason: "duplicate-id" };
        }
        rows.set(result.id, result);
        return { status: "found", value: result };
      },
      byId(scope: StorageScope, id: string): StorageResult<ToolResultRecord> {
        if (fake.failWith !== undefined) {
          return fake.failWith;
        }
        const row = rows.get(id);
        if (row === undefined) {
          return { status: "not-found" };
        }
        return inScope(row, scope) ? { status: "found", value: row } : { status: "denied", reason: "cross-scope" };
      },
      byCall(scope: StorageScope, branchId: string, callId: string): StorageResult<ToolResultRecord> {
        if (fake.failWith !== undefined) {
          return fake.failWith;
        }
        const matches = [...rows.values()].filter((row) => row.branchId === branchId && row.callId === callId);
        const own = matches.find((row) => inScope(row, scope));
        if (own !== undefined) {
          return { status: "found", value: own };
        }
        return matches.length > 0
          ? { status: "denied", reason: "cross-scope" }
          : { status: "not-found" };
      },
    },
  };
  return fake;
}

function inScope(row: ToolResultRecord, scope: StorageScope): boolean {
  return row.scope.workspaceId === scope.workspaceId && row.scope.sessionId === scope.sessionId;
}

/** In-memory blob store: one namespace per scope, verified hashes, injectable failures. */
export interface FakeBlobs extends BlobStore {
  entries: Map<string, Uint8Array>;
  puts: number;
  /** Next `put` reports this instead of storing. */
  putFailure?: BlobWriteResult;
  /** Next `get` reports this instead of reading. */
  getFailure?: StorageFailure;
}

const keyOf = (scope: StorageScope, contentHash: string): string =>
  `${scope.workspaceId}\u0000${scope.sessionId}\u0000${contentHash}`;

export function createFakeBlobs(): FakeBlobs {
  const entries = new Map<string, Uint8Array>();
  const fake: FakeBlobs = {
    entries,
    puts: 0,
    put(scope: StorageScope, input: BlobWriteInput): BlobWriteResult {
      fake.puts += 1;
      if (fake.putFailure !== undefined) {
        return fake.putFailure;
      }
      if (sha256Hex(input.bytes) !== input.contentHash) {
        return { status: "invalid", reason: "content-hash-mismatch" };
      }
      entries.set(keyOf(scope, input.contentHash), input.bytes);
      return {
        status: "stored",
        blob: {
          contentHash: input.contentHash,
          scope: { workspaceId: scope.workspaceId, sessionId: scope.sessionId },
          sizeBytes: input.bytes.byteLength,
          createdAt: "2026-12-07T10:00:00.000Z",
          expiresAt: input.expiresAt ?? "2026-12-14T10:00:00.000Z",
        },
      };
    },
    get(scope: StorageScope, contentHash: string): StorageResult<BlobContent> {
      if (fake.getFailure !== undefined) {
        return fake.getFailure;
      }
      const bytes = entries.get(keyOf(scope, contentHash));
      return bytes === undefined
        ? { status: "not-found" }
        : { status: "found", value: { contentHash, bytes } };
    },
    usageBytes(): number {
      let total = 0;
      for (const bytes of entries.values()) {
        total += bytes.byteLength;
      }
      return total;
    },
    sweep() {
      return { deletedBlobs: 0, deletedOrphanFiles: 0, deletedTempFiles: 0 };
    },
  };
  return fake;
}

/** In-memory command labels: the row keeps hashes only, so labels live with the session. */
export interface FakeLabels extends RecallLabels {
  entries: Map<string, string>;
}

export function createMemoryLabels(): FakeLabels {
  const entries = new Map<string, string>();
  return {
    entries,
    read(id: string): string | undefined {
      return entries.get(id);
    },
    write(id: string, command: string): void {
      entries.set(id, command);
    },
  };
}
