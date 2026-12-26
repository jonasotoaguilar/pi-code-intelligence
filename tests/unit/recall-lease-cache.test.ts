import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

import { createSessionBlobStore } from "../../lib/context/recall/session-store.ts";
import { sha256Hex } from "../../lib/context/recall/hash.ts";
import { createWorkspaceResolutionCache } from "../../lib/pi/workspace-cache.ts";
import type { WorkspaceResolution } from "../../lib/workspace/identity.ts";

/**
 * Regression tests for F04 (recall session ownership/leases) and F07 (workspace
 * resolution cache rejection eviction and metadata freshness), T14 -> S44, S47.
 */

const roots: string[] = [];

async function freshRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

after(async () => {
  for (const root of roots) {
    await rm(root, { recursive: true, force: true });
  }
});

const SCOPE = { workspaceId: "ws-alpha", sessionId: "session-a" };

function bytesOf(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "utf8"));
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe("F04 recall session ownership", () => {
  test("purge by another live instance does not delete the owner's blob", async () => {
    const root = await freshRoot("pi-recall-lease-");
    const options = { root, maxStoreBytes: 1024 * 1024, staleSessionMs: 60_000, leaseTtlMs: 60_000 };
    const a = createSessionBlobStore(options);
    assert.equal(a.open(SCOPE).status, "opened");
    const bytes = bytesOf("A's blob");
    const contentHash = sha256Hex(bytes);
    assert.equal(a.put(SCOPE, { contentHash, bytes }).status, "stored");

    const b = createSessionBlobStore(options);
    assert.equal(b.open(SCOPE).status, "opened");
    assert.deepEqual(b.purge(SCOPE), { deletedDirectories: 0 });

    const readBack = a.get(SCOPE, contentHash);
    assert.equal(readBack.status, "found");
    if (readBack.status === "found") {
      assert.equal(Buffer.from(readBack.value.bytes).toString("utf8"), "A's blob");
    }
    a.purge(SCOPE);
  });

  test("a session with an old marker but a live lease is not swept", async () => {
    const root = await freshRoot("pi-recall-lease-");
    const options = { root, maxStoreBytes: 1024 * 1024, staleSessionMs: 1_000, leaseTtlMs: 60_000 };
    const a = createSessionBlobStore(options);
    a.open(SCOPE);
    const bytes = bytesOf("live blob");
    const contentHash = sha256Hex(bytes);
    a.put(SCOPE, { contentHash, bytes });

    const stale = new Date(Date.now() - 120_000);
    await utimes(join(a.directory(SCOPE), "session.json"), stale, stale);
    a.heartbeat(SCOPE);
    // Backdating again proves the lease, not the marker age, decides.
    await utimes(join(a.directory(SCOPE), "session.json"), stale, stale);

    const b = createSessionBlobStore(options);
    const report = b.sweep({});
    assert.equal(report.deletedSessions, 0);
    assert.equal(await exists(a.directory(SCOPE)), true);
    assert.equal(a.get(SCOPE, contentHash).status, "found");
    a.purge(SCOPE);
  });

  test("a genuinely stale session (expired lease) is swept", async () => {
    const root = await freshRoot("pi-recall-lease-");
    const options = { root, maxStoreBytes: 1024 * 1024, staleSessionMs: 1_000, leaseTtlMs: 60_000 };
    const a = createSessionBlobStore(options);
    a.open(SCOPE);
    a.heartbeat(SCOPE);

    // Expire every lease file, as a crashed process would leave behind.
    const ownersDir = join(a.directory(SCOPE), "owners");
    const leaseFiles = await readdir(ownersDir);
    assert.ok(leaseFiles.length > 0, "heartbeat must write a lease file");
    for (const file of leaseFiles) {
      const path = join(ownersDir, file);
      const lease = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      lease.expiresAt = new Date(Date.now() - 1_000).toISOString();
      await writeFile(path, JSON.stringify(lease), "utf8");
    }

    const b = createSessionBlobStore(options);
    const report = b.sweep({});
    assert.equal(report.deletedSessions, 1);
    assert.equal(await exists(a.directory(SCOPE)), false);
  });

  test("closing normally releases the lease, and the last owner deletes the directory", async () => {
    const root = await freshRoot("pi-recall-lease-");
    const options = { root, maxStoreBytes: 1024 * 1024, staleSessionMs: 60_000, leaseTtlMs: 60_000 };
    const a = createSessionBlobStore(options);
    const b = createSessionBlobStore(options);
    a.open(SCOPE);
    b.open(SCOPE);
    const bytes = bytesOf("shared blob");
    const contentHash = sha256Hex(bytes);
    a.put(SCOPE, { contentHash, bytes });
    a.heartbeat(SCOPE);
    b.heartbeat(SCOPE);
    const ownersDir = join(a.directory(SCOPE), "owners");
    assert.equal((await readdir(ownersDir)).length, 2);

    // A closes: only its own lease is released; B's data stays readable.
    assert.deepEqual(a.purge(SCOPE), { deletedDirectories: 0 });
    assert.equal((await readdir(ownersDir)).length, 1);
    assert.equal(b.get(SCOPE, contentHash).status, "found");

    // B (last live owner) closes: the directory goes away.
    assert.deepEqual(b.purge(SCOPE), { deletedDirectories: 1 });
    assert.equal(await exists(a.directory(SCOPE)), false);
  });
});

function resolved(cwd: string, head?: string): WorkspaceResolution {
  return {
    status: "resolved",
    workspace: { id: `id:${cwd}`, root: cwd, ...(head === undefined ? {} : { head }) },
  };
}

describe("F07 workspace resolution cache", () => {
  test("a rejected resolution is evicted, so the next call resolves again", async () => {
    let calls = 0;
    const cache = createWorkspaceResolutionCache({
      resolve: async (cwd) => {
        calls += 1;
        if (calls === 1) throw new Error("transient git failure");
        return resolved(cwd);
      },
    });

    await assert.rejects(cache.resolve("/repo"), /transient git failure/);
    assert.deepEqual(await cache.resolve("/repo"), resolved("/repo"));
    assert.equal(calls, 2);
    // The successful resolution is cached again.
    await cache.resolve("/repo");
    assert.equal(calls, 2);
  });

  test("concurrent callers share one in-flight resolution", async () => {
    let calls = 0;
    let release!: (value: WorkspaceResolution) => void;
    const gate = new Promise<WorkspaceResolution>((resolveGate) => {
      release = resolveGate;
    });
    const cache = createWorkspaceResolutionCache({
      resolve: () => {
        calls += 1;
        return gate;
      },
    });

    const first = cache.resolve("/repo");
    const second = cache.resolve("/repo");
    release(resolved("/repo"));
    assert.deepEqual(await first, resolved("/repo"));
    assert.deepEqual(await second, resolved("/repo"));
    assert.equal(calls, 1);
  });

  test("an unresolved (negative) resolution is not cached forever", async () => {
    let calls = 0;
    const cache = createWorkspaceResolutionCache({
      resolve: async (cwd) => {
        calls += 1;
        return calls === 1
          ? { status: "unresolved" as const, reason: "cwd-unresolvable" as const, detail: "nope" }
          : resolved(cwd);
      },
    });

    assert.equal((await cache.resolve("/repo")).status, "unresolved");
    assert.equal((await cache.resolve("/repo")).status, "resolved");
    assert.equal(calls, 2);
  });

  test("a HEAD/refs change invalidates the cached metadata", async () => {
    const root = await freshRoot("pi-workspace-cache-");
    const gitDir = join(root, ".git");
    await mkdir(join(gitDir, "refs", "heads"), { recursive: true });
    const headA = "a".repeat(40);
    const headB = "b".repeat(40);
    await writeFile(join(gitDir, "HEAD"), "ref: refs/heads/main\n", "utf8");
    await writeFile(join(gitDir, "refs", "heads", "main"), `${headA}\n`, "utf8");
    await writeFile(join(gitDir, "index"), "index-bytes", "utf8");
    await writeFile(join(gitDir, "packed-refs"), "", "utf8");

    let currentHead = headA;
    let calls = 0;
    const cache = createWorkspaceResolutionCache({
      resolve: async () => {
        calls += 1;
        return {
          status: "resolved" as const,
          workspace: {
            id: "stable-id",
            root,
            gitDir,
            gitCommonDir: gitDir,
            branch: "main",
            head: currentHead,
          },
        };
      },
    });

    const first = await cache.resolve(root);
    assert.equal(first.status, "resolved");
    if (first.status === "resolved") assert.equal(first.workspace.head, headA);
    // No change: the cached metadata is reused.
    await cache.resolve(root);
    assert.equal(calls, 1);

    // HEAD's ref target moves: the cached metadata is stale and must be refreshed.
    currentHead = headB;
    await writeFile(join(gitDir, "refs", "heads", "main"), `${headB}\n`, "utf8");
    const second = await cache.resolve(root);
    assert.equal(calls, 2);
    assert.equal(second.status, "resolved");
    if (second.status === "resolved") assert.equal(second.workspace.head, headB);
  });
});
