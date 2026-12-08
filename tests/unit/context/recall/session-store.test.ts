import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, stat, writeFile, mkdir, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";

import { createSessionBlobStore, type SessionBlobStore } from "../../../../lib/context/recall/session-store.ts";
import { sha256Hex } from "../../../../lib/context/recall/hash.ts";

const ROOT_PREFIX = "pi-recall-store-";
const SCOPE = { workspaceId: "ws-alpha", sessionId: "session-a" };
const OTHER_SCOPE = { workspaceId: "ws-alpha", sessionId: "session-b" };

const roots: string[] = [];

async function freshRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), ROOT_PREFIX));
  roots.push(root);
  return root;
}

async function storeOptions(overrides: Partial<Parameters<typeof createSessionBlobStore>[0]> = {}) {
  const root = await freshRoot();
  return {
    root,
    maxStoreBytes: 1024 * 1024,
    staleSessionMs: 60_000,
    ...overrides,
  };
}

function bytesOf(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "utf8"));
}

after(async () => {
  const { rm } = await import("node:fs/promises");
  for (const root of roots) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("session blob store", () => {
  let store: SessionBlobStore;
  let root: string;

  beforeEach(async () => {
    const options = await storeOptions();
    root = options.root;
    store = createSessionBlobStore(options);
    assert.equal(store.open(SCOPE).status, "opened");
  });

  test("stores bytes under this session's directory and returns them hash-verified", async () => {
    const bytes = bytesOf("line 1\nline 2\n");
    const contentHash = sha256Hex(bytes);

    const written = store.put(SCOPE, { contentHash, bytes });
    assert.equal(written.status, "stored");

    const readBack = store.get(SCOPE, contentHash);
    assert.equal(readBack.status, "found");
    if (readBack.status !== "found") return;
    assert.equal(Buffer.from(readBack.value.bytes).toString("utf8"), "line 1\nline 2\n");
    assert.equal(store.usageBytes(), bytes.byteLength);
  });

  test("creates every directory it owns readable by this user only", async () => {
    const { readdir, stat } = await import("node:fs/promises");
    store.put(SCOPE, { contentHash: sha256Hex(bytesOf("x")), bytes: bytesOf("x") });
    const sessions = await readdir(root);
    assert.ok(sessions.length > 0);
    const directories: string[] = [];
    const walk = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          const path = join(directory, entry.name);
          directories.push(path);
          await walk(path);
        }
      }
    };
    await walk(root);
    assert.ok(directories.length >= 2, "expected the session and blobs directories");
    for (const directory of directories) {
      assert.equal((await stat(directory)).mode & 0o777, 0o700, directory);
    }
  });

  test("the session directory name is opaque and never contains the raw ids", () => {
    const directory = store.directory(SCOPE);
    assert.match(directory, /\/[0-9a-f]{64}$/);
    assert.doesNotMatch(directory, /session-a|ws-alpha/);
  });

  test("rejects a hash that does not match the bytes and writes nothing", () => {
    const bytes = bytesOf("hello");
    const written = store.put(SCOPE, { contentHash: sha256Hex(bytesOf("other")), bytes });
    assert.deepEqual(written, { status: "invalid", reason: "content-hash-mismatch" });
    assert.equal(store.usageBytes(), 0);
  });

  test("rejects a write that would exceed the store budget", async () => {
    const options = await storeOptions({ maxStoreBytes: 8 });
    const small = createSessionBlobStore(options);
    small.open(SCOPE);

    const written = small.put(SCOPE, { contentHash: sha256Hex(bytesOf("0123456789")), bytes: bytesOf("0123456789") });
    assert.deepEqual(written, { status: "rejected", reason: "budget-exceeded" });
    assert.equal(small.usageBytes(), 0);
  });

  test("a missing blob is not-found, and unreadable bytes are not returned", async () => {
    const bytes = bytesOf("gone soon");
    const contentHash = sha256Hex(bytes);
    store.put(SCOPE, { contentHash, bytes });
    await assert.rejects(readFile(join(store.directory(SCOPE), "blobs", `${contentHash}.blob.tmp`)));

    const missing = store.get(SCOPE, sha256Hex(bytesOf("never stored")));
    assert.equal(missing.status, "not-found");
    assert.deepEqual(store.get(SCOPE, "not-a-hash"), { status: "denied", reason: "invalid-blob-id" });
  });

  test("purge deletes only this session's directory", async () => {
    store.open(OTHER_SCOPE);
    const first = bytesOf("session a bytes");
    const second = bytesOf("session b bytes");
    store.put(SCOPE, { contentHash: sha256Hex(first), bytes: first });
    store.put(OTHER_SCOPE, { contentHash: sha256Hex(second), bytes: second });
    await writeFile(join(root, "unrelated.txt"), "keep me", "utf8");

    assert.deepEqual(store.purge(SCOPE), { deletedDirectories: 1 });
    assert.equal(store.get(SCOPE, sha256Hex(first)).status, "not-found");
    assert.equal(store.get(OTHER_SCOPE, sha256Hex(second)).status, "found");
    assert.equal(await readFile(join(root, "unrelated.txt"), "utf8"), "keep me");
  });

  test("command labels live with the session and are purged with it", () => {
    store.open(SCOPE);
    store.write("Rabc123-001", "seq 1 2500");
    assert.equal(store.read("Rabc123-001"), "seq 1 2500");
    assert.equal(store.read("Rzzzzzz-001"), undefined);

    store.purge(SCOPE);
    assert.equal(store.read("Rabc123-001"), undefined);
  });

  test("an over-long command label is bounded and marked as truncated", () => {
    store.open(SCOPE);
    store.write("Rabc123-002", "x".repeat(20_000));
    const label = store.read("Rabc123-002") ?? "";
    assert.ok(label.length < 20_000);
    assert.match(label, /truncated/);
  });
});

describe("session sweep", () => {
  test("removes an owned session directory left behind by a crash, and keeps the current one", async () => {
    const options = await storeOptions({ staleSessionMs: 1_000 });
    const root = options.root;
    const store = createSessionBlobStore(options);
    store.open(SCOPE);

    // A previous process crashed: its directory is older than the grace period.
    const orphanScope = { workspaceId: "ws-alpha", sessionId: "session-crashed" };
    const orphan = createSessionBlobStore(options);
    orphan.open(orphanScope);
    const stale = new Date(Date.now() - 60_000);
    await utimes(join(orphan.directory(orphanScope), "session.json"), stale, stale);

    // A directory this store did not create, and a plain file, are never touched.
    await mkdir(join(root, "not-ours"), { recursive: true });
    await writeFile(join(root, "not-ours", "keep.txt"), "keep", "utf8");
    await writeFile(join(root, "stray.txt"), "keep", "utf8");

    const report = store.sweep({ keep: SCOPE });

    assert.equal(report.deletedSessions, 1);
    assert.equal(await exists(orphan.directory(orphanScope)), false);
    assert.equal(await exists(store.directory(SCOPE)), true);
    assert.equal(await exists(join(root, "not-ours", "keep.txt")), true);
    assert.equal(await exists(join(root, "stray.txt")), true);
  });

  test("keeps a recent session directory of another process and removes only stale temp files", async () => {
    const options = await storeOptions({ staleSessionMs: 60_000 });
    const store = createSessionBlobStore(options);
    store.open(SCOPE);
    const otherStore = createSessionBlobStore(options);
    otherStore.open(OTHER_SCOPE);

    const temp = join(store.directory(SCOPE), "tmp", "leftover.blob");
    await writeFile(temp, "partial", "utf8");
    const old = new Date(Date.now() - 120_000);
    await utimes(temp, old, old);
    const freshTemp = join(store.directory(SCOPE), "tmp", "in-flight.blob");
    await writeFile(freshTemp, "partial", "utf8");

    const report = store.sweep({ keep: SCOPE });

    assert.equal(report.deletedSessions, 0);
    assert.equal(report.deletedTempFiles, 1);
    assert.equal(await exists(store.directory(OTHER_SCOPE)), true);
    assert.equal(await exists(temp), false);
    assert.equal(await exists(freshTemp), true);
  });

  test("sweeping reports the blob files it removed with their session", async () => {
    const options = await storeOptions({ staleSessionMs: 1_000 });
    const store = createSessionBlobStore(options);
    store.open(SCOPE);
    const bytes = bytesOf("orphan bytes");
    store.put(SCOPE, { contentHash: sha256Hex(bytes), bytes });
    const stale = new Date(Date.now() - 60_000);
    await utimes(join(store.directory(SCOPE), "session.json"), stale, stale);

    const report = store.sweep({});

    assert.equal(report.deletedSessions, 1);
    assert.equal(report.deletedBlobFiles, 1);
    assert.equal(store.usageBytes(), 0);
  });
});

async function exists(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isDirectory() || info.isFile();
  } catch {
    return false;
  }
}

describe("session store layout", () => {
  test("keeps one directory per scope and never shares blobs between scopes", async () => {
    const options = await storeOptions();
    const store = createSessionBlobStore(options);
    store.open(SCOPE);
    store.open(OTHER_SCOPE);
    const bytes = bytesOf("same bytes");
    const contentHash = sha256Hex(bytes);

    store.put(SCOPE, { contentHash, bytes });

    assert.equal(store.get(OTHER_SCOPE, contentHash).status, "not-found");
    const scopeDirectories = (await readdir(options.root)).filter((entry) => /^[0-9a-f]{64}$/.test(entry));
    assert.equal(scopeDirectories.length, 2);
  });
});
