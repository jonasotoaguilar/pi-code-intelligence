/**
 * Filesystem provider: the authoritative-bytes fallback used when a structural
 * or textual backend is absent.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { contextFor, makeTempTree, sha256Hex } from "../workspace/support.ts";
import { createFilesystemProvider } from "../../../lib/providers/filesystem.ts";

const SOURCE = "one\ntwo\nthree\nfour\n";

test("reads the current bytes and records their hash", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", SOURCE);
    const provider = createFilesystemProvider();
    const outcome = await provider.readSource(contextFor(tree.root), { relativePath: "src/a.ts", startLine: 2, endLine: 3 });

    assert.equal(outcome.status, "verified");
    assert.ok(outcome.status === "verified");
    assert.equal(outcome.text, "two\nthree\n");
    assert.equal(outcome.ref.contentHash, sha256Hex(SOURCE));
  } finally {
    tree.cleanup();
  }
});

test("a range over the provider limit is partial, never silently clipped", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", SOURCE);
    const provider = createFilesystemProvider({ maxLines: 2 });
    const outcome = await provider.readSource(contextFor(tree.root), { relativePath: "src/a.ts", startLine: 1, endLine: 4 });

    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.equal(outcome.limit, "max-lines:2");
    assert.equal(outcome.ref.endLine, 2);
  } finally {
    tree.cleanup();
  }
});

test("a call-level limit overrides the provider default", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", SOURCE);
    const provider = createFilesystemProvider({ maxLines: 1 });
    const outcome = await provider.readSource(
      contextFor(tree.root),
      { relativePath: "src/a.ts", startLine: 1, endLine: 4 },
      { maxLines: 4 },
    );
    assert.equal(outcome.status, "verified");
  } finally {
    tree.cleanup();
  }
});

test("denials and missing files keep their own outcomes", async () => {
  const tree = makeTempTree();
  const other = makeTempTree();
  try {
    other.write("secret.ts", "export const secret = 1;\n");
    const provider = createFilesystemProvider();
    const ctx = contextFor(tree.root, { readRoots: [tree.root] });

    const denied = await provider.readSource(ctx, { relativePath: other.path("secret.ts") });
    assert.equal(denied.status, "denied");

    const missing = await provider.readSource(ctx, { relativePath: "src/none.ts" });
    assert.equal(missing.status, "missing");
  } finally {
    tree.cleanup();
    other.cleanup();
  }
});
