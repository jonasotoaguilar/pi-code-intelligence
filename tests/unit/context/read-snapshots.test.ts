import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";

import {
  createReadSnapshots,
  hashRawBytes,
  READ_SNAPSHOT_MAX_BYTES,
  READ_SNAPSHOT_MAX_ENTRIES,
  readSnapshotStaleMessage,
  resolveSnapshotPath,
} from "../../../lib/context/read-snapshots.ts";

/**
 * Session read snapshots (T1, S1–S4): an internal, bounded registry of raw-byte hashes.
 * The hash is never model-visible; it exists only so a later edit can tell whether the
 * file changed on disk since it was read.
 */

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

describe("read snapshot registry", () => {
  test("records, looks up and forgets by normalized absolute path", () => {
    const snapshots = createReadSnapshots();
    const bytes = Buffer.from("héllo\r\nworld €\n", "utf8");
    snapshots.record("src/a.txt", bytes, "/repo");
    assert.equal(snapshots.lookup("/repo/src/a.txt"), sha(bytes));
    assert.equal(snapshots.lookup("./src/a.txt", "/repo"), sha(bytes));
    assert.equal(snapshots.lookup("@src/a.txt", "/repo"), sha(bytes));
    assert.equal(snapshots.lookup("src\u00A0dir/a.txt", "/repo"), undefined);
    snapshots.forget("src/a.txt", "/repo");
    assert.equal(snapshots.lookup("/repo/src/a.txt"), undefined);
  });

  test("hash is over exact raw bytes (BOM, CRLF, unicode)", () => {
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("a\r\nb €😀\n", "utf8"),
    ]);
    assert.equal(hashRawBytes(bytes), sha(bytes));
    const snapshots = createReadSnapshots();
    snapshots.record("/repo/bom.txt", bytes);
    assert.equal(snapshots.lookup("/repo/bom.txt"), sha(bytes));
    const lfOnly = Buffer.from(bytes.toString("utf8").replaceAll("\r\n", "\n"), "utf8");
    assert.equal(snapshots.isStale("/repo/bom.txt", lfOnly), true);
    assert.equal(snapshots.isStale("/repo/bom.txt", bytes), false);
    assert.equal(snapshots.isStale("/repo/absent.txt", bytes), false);
  });

  test("FIFO bound: 257th record evicts the oldest; re-record moves to newest", () => {
    assert.equal(READ_SNAPSHOT_MAX_ENTRIES, 256);
    const snapshots = createReadSnapshots();
    for (let index = 0; index < READ_SNAPSHOT_MAX_ENTRIES; index += 1) {
      snapshots.record(`/repo/f${String(index)}.txt`, Buffer.from(`v${String(index)}`));
    }
    // Re-recording the oldest makes it newest, so the next eviction takes f1.
    snapshots.record("/repo/f0.txt", Buffer.from("v0-new"));
    snapshots.record("/repo/final.txt", Buffer.from("last"));
    assert.equal(snapshots.lookup("/repo/f0.txt"), sha(Buffer.from("v0-new")));
    assert.equal(snapshots.lookup("/repo/f1.txt"), undefined);
    assert.equal(snapshots.lookup("/repo/final.txt"), sha(Buffer.from("last")));
    assert.equal(snapshots.lookup(`/repo/f${String(READ_SNAPSHOT_MAX_ENTRIES - 1)}.txt`), sha(Buffer.from(`v${String(READ_SNAPSHOT_MAX_ENTRIES - 1)}`)));
  });

  test("over-cap bytes are skipped and forget any prior snapshot", () => {
    assert.equal(READ_SNAPSHOT_MAX_BYTES, 2 * 1024 * 1024);
    const snapshots = createReadSnapshots();
    snapshots.record("/repo/big.txt", Buffer.from("small"));
    assert.equal(snapshots.lookup("/repo/big.txt"), sha(Buffer.from("small")));
    snapshots.record("/repo/big.txt", Buffer.alloc(READ_SNAPSHOT_MAX_BYTES + 1, 0x61));
    assert.equal(snapshots.lookup("/repo/big.txt"), undefined);
    // Exactly at the cap is recorded.
    const atCap = Buffer.alloc(READ_SNAPSHOT_MAX_BYTES, 0x62);
    snapshots.record("/repo/at-cap.txt", atCap);
    assert.equal(snapshots.lookup("/repo/at-cap.txt"), sha(atCap));
  });

  test("clearAll drops everything (session start / compact / shutdown)", () => {
    const snapshots = createReadSnapshots();
    snapshots.record("/repo/a.txt", Buffer.from("a"));
    snapshots.record("/repo/b.txt", Buffer.from("b"));
    snapshots.clearAll();
    assert.equal(snapshots.lookup("/repo/a.txt"), undefined);
    assert.equal(snapshots.lookup("/repo/b.txt"), undefined);
  });

  test("path normalization mirrors the edit resolver: @, ~, unicode spaces, relative", () => {
    assert.equal(resolveSnapshotPath("@src/a.txt", "/repo"), "/repo/src/a.txt");
    assert.equal(resolveSnapshotPath("src\u2003a.txt", "/repo"), "/repo/src a.txt");
    assert.equal(resolveSnapshotPath("src/../a.txt", "/repo"), "/repo/a.txt");
    assert.equal(resolveSnapshotPath("/repo//a.txt", "/elsewhere"), "/repo/a.txt");
    const tilde = resolveSnapshotPath("~/a.txt", "/repo");
    assert.ok(tilde.endsWith("/a.txt") && !tilde.startsWith("/repo"), tilde);
    assert.equal(resolveSnapshotPath("~", "/repo").endsWith("/repo"), false);
  });

  test("the stale message names the path as given and carries no digest", () => {
    assert.equal(
      readSnapshotStaleMessage("src/a.txt"),
      "edit: file changed on disk since it was read in src/a.txt; nothing was changed.",
    );
    assert.equal(/[0-9a-f]{64}/.test(readSnapshotStaleMessage("src/a.txt")), false);
  });
});
