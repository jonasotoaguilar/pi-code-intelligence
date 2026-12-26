import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import { createReadSnapshots, hashRawBytes } from "../../lib/context/read-snapshots.ts";
import { refreshReadSnapshotFromDisk } from "../../lib/pi/hooks/mutation-result.ts";
import {
  applyRewriteFrozenPlan,
  createRewriteFrozenPlan,
  type RewriteApplyAuthorization,
  type RewriteFrozenPlan,
  type RewriteFrozenTarget,
} from "../../lib/pi/tools/rewrite-apply.ts";

/**
 * F15/S55 (T17) follow-up: the two snapshot record sites outside the tools —
 * `refreshReadSnapshotFromDisk` (mutation observer) and the rewrite apply engine —
 * must pass the generation captured at operation start so a `clearAll()` landing
 * while their async work is in flight drops the late write; adjacent `forget()`
 * calls must not drop a newer generation's snapshot.
 */

const scratch: string[] = [];
function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-late-recording-hooks-"));
  scratch.push(root);
  return root;
}
after(() => {
  for (const root of scratch) rmSync(root, { recursive: true, force: true });
});
function write(root: string, relativePath: string, content: string | Buffer): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

describe("mutation-result refresh late recording (F15)", () => {
  test("a snapshot recorded after a clear during the disk read is dropped", async () => {
    const root = scratchRoot();
    const content = "alpha\nbeta\ngamma\n";
    write(root, "note.txt", content);
    const snapshots = createReadSnapshots();
    // fsOpen/stream are async I/O: this synchronous clear lands while the read is pending.
    const pending = refreshReadSnapshotFromDisk(snapshots, "note.txt", root);
    snapshots.clearAll();
    await pending;
    assert.equal(snapshots.lookup("note.txt", root), undefined);
  });

  test("a snapshot is recorded when no clear intervenes (PRESERVE)", async () => {
    const root = scratchRoot();
    const content = "alpha\nbeta\ngamma\n";
    write(root, "note.txt", content);
    const snapshots = createReadSnapshots();
    await refreshReadSnapshotFromDisk(snapshots, "note.txt", root);
    assert.equal(snapshots.lookup("note.txt", root), hashRawBytes(Buffer.from(content, "utf8")));
  });

  test("a late failure forget does not drop a newer generation's snapshot", async () => {
    const root = scratchRoot();
    const snapshots = createReadSnapshots();
    const pending = refreshReadSnapshotFromDisk(snapshots, "missing.txt", root);
    snapshots.clearAll();
    const newer = Buffer.from("newer generation bytes\n", "utf8");
    snapshots.record("missing.txt", newer, root);
    await pending;
    assert.equal(snapshots.lookup("missing.txt", root), hashRawBytes(newer));
  });

  test("an over-cap forget still drops the snapshot when no clear intervenes (PRESERVE)", async () => {
    const root = scratchRoot();
    const snapshots = createReadSnapshots();
    const small = Buffer.from("small\n", "utf8");
    snapshots.record("big.txt", small, root);
    write(root, "big.txt", Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
    await refreshReadSnapshotFromDisk(snapshots, "big.txt", root);
    assert.equal(snapshots.lookup("big.txt", root), undefined);
  });
});

describe("rewrite apply late snapshot recording (F15)", () => {
  function targetOf(root: string, path: string, occurrences: number): RewriteFrozenTarget {
    const bytes = readFileSync(join(root, path));
    return { path, contentHash: createHash("sha256").update(bytes).digest("hex"), byteLength: bytes.length, occurrences };
  }
  function planOf(root: string): RewriteFrozenPlan {
    return createRewriteFrozenPlan({
      workspace: { id: "ws-apply", canonicalRoot: realpathSync(root) },
      targets: [targetOf(root, "a.txt", 1)],
      oldText: "foo",
      newText: "bar",
    });
  }
  function authorityFor(root: string): RewriteApplyAuthorization {
    return { workspace: { id: "ws-apply", root: realpathSync(root) } };
  }

  test("a snapshot recorded after a clear during the rewrite write is dropped (file still edited)", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "foo\n");
    const snapshots = createReadSnapshots();
    const result = await applyRewriteFrozenPlan(planOf(root), authorityFor(root), {
      snapshots,
      beforeWrite: () => {
        snapshots.clearAll();
      },
    });
    assert.equal(result.edited, 1);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "bar\n");
    assert.equal(snapshots.lookup("a.txt", root), undefined);
  });

  test("the rewritten snapshot is recorded when no clear intervenes (PRESERVE)", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "foo\n");
    const snapshots = createReadSnapshots();
    const result = await applyRewriteFrozenPlan(planOf(root), authorityFor(root), { snapshots });
    assert.equal(result.edited, 1);
    assert.equal(snapshots.lookup("a.txt", root), hashRawBytes(Buffer.from("bar\n", "utf8")));
  });
});
