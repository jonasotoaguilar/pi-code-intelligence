/**
 * Current-source verification (DATA_CONTRACTS: "graph location is a hint until
 * source is verified").
 *
 * Every read goes through the scope guard, hashes the bytes it actually read and
 * compares the requested range with the current file. A changed file yields
 * `stale` with the current hash and line count; old ranges are never served.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { contextFor, makeTempTree, scopeFor, sha256Hex, workspaceFor } from "./support.ts";
import { readSourceRange, verifySourceRange, isDecodableText } from "../../../lib/workspace/source.ts";

const FORMAT = `export class Format {\n  static Price(cents: number): string {\n    return (cents / 100).toFixed(2);\n  }\n}\n`;

test("verifies a range against current bytes and returns exact text", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const outcome = await readSourceRange(contextFor(tree.root), {
      relativePath: "src/format.ts",
      startLine: 2,
      endLine: 4,
    });

    assert.equal(outcome.status, "verified");
    assert.ok(outcome.status === "verified");
    assert.equal(outcome.text, "  static Price(cents: number): string {\n    return (cents / 100).toFixed(2);\n  }\n");
    assert.equal(outcome.lineCount, 5);
    assert.equal(outcome.ref.contentHash, sha256Hex(FORMAT));
    assert.equal(outcome.ref.relativePath, "src/format.ts");
    assert.equal(outcome.ref.startLine, 2);
    assert.equal(outcome.ref.endLine, 4);
    assert.equal(outcome.truncated, false);
  } finally {
    tree.cleanup();
  }
});

test("a range before the end of the file does not invent a trailing newline", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "one\ntwo\nthree\n");
    const outcome = await readSourceRange(contextFor(tree.root), {
      relativePath: "src/a.ts",
      startLine: 1,
      endLine: 2,
    });
    assert.ok(outcome.status === "verified");
    assert.equal(outcome.text, "one\ntwo\n");
  } finally {
    tree.cleanup();
  }
});

test("records the current hash when the request carries none and keeps symbol metadata", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "export function a(): number {\n  return 1;\n}\n");
    const outcome = await readSourceRange(contextFor(tree.root), {
      relativePath: "src/a.ts",
      startLine: 1,
      endLine: 3,
      symbol: "a",
      indexGeneration: "index-7",
    });
    assert.ok(outcome.status === "verified");
    assert.equal(outcome.ref.symbol, "a");
    assert.equal(outcome.ref.indexGeneration, "index-7");
    assert.equal(outcome.ref.contentHash, sha256Hex("export function a(): number {\n  return 1;\n}\n"));
  } finally {
    tree.cleanup();
  }
});

test("a changed file is stale with the re-resolved status and no old text", async () => {
  const tree = makeTempTree();
  try {
    const path = tree.write("src/a.ts", "export function a(): number {\n  return 1;\n}\n");
    const before = await readSourceRange(contextFor(tree.root), { relativePath: "src/a.ts", startLine: 1, endLine: 3 });
    assert.ok(before.status === "verified");

    tree.write("src/a.ts", "export function a(): number {\n  return 2;\n}\n\nexport function b(): number {\n  return 3;\n}\n");
    const after = await verifySourceRange(contextFor(tree.root), before.ref);

    assert.equal(after.status, "stale");
    assert.ok(after.status === "stale");
    assert.equal(after.stale.reason, "content-changed");
    assert.equal(after.stale.relativePath, "src/a.ts");
    assert.equal(after.current.contentHash, sha256Hex(readFileSync(path, "utf8")));
    assert.equal(after.current.lineCount, 7);
    assert.equal("text" in after, false, "a stale location must not serve old text");
  } finally {
    tree.cleanup();
  }
});

test("a range that no longer exists is stale, not silently clipped", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "one\ntwo\n");
    const outcome = await readSourceRange(contextFor(tree.root), {
      relativePath: "src/a.ts",
      startLine: 1,
      endLine: 9,
    });
    assert.equal(outcome.status, "stale");
    assert.ok(outcome.status === "stale");
    assert.equal(outcome.stale.reason, "range-out-of-bounds");
    assert.equal(outcome.current.lineCount, 2);
  } finally {
    tree.cleanup();
  }
});

test("expected text that no longer matches is stale", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "one\ntwo\n");
    const outcome = await readSourceRange(contextFor(tree.root), {
      relativePath: "src/a.ts",
      startLine: 1,
      endLine: 1,
      expectedText: "zero",
    });
    assert.equal(outcome.status, "stale");
    assert.ok(outcome.status === "stale");
    assert.equal(outcome.stale.reason, "range-text-mismatch");
  } finally {
    tree.cleanup();
  }
});

test("a missing file and a denied path are distinct outcomes", async () => {
  const tree = makeTempTree();
  const other = makeTempTree();
  try {
    other.write("secret.ts", "export const secret = 1;\n");
    const ctx = contextFor(tree.root, { readRoots: [tree.root] });

    const missing = await readSourceRange(ctx, { relativePath: "src/none.ts" });
    assert.equal(missing.status, "missing");
    assert.ok(missing.status === "missing");
    assert.equal(missing.relativePath, "src/none.ts");

    const denied = await readSourceRange(ctx, { relativePath: other.path("secret.ts") });
    assert.equal(denied.status, "denied");
    assert.ok(denied.status === "denied");
    assert.equal(denied.reason, "outside-scope");
  } finally {
    tree.cleanup();
    other.cleanup();
  }
});

test("a range over the line limit is partial and says which limit cut it", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "1\n2\n3\n4\n5\n");
    const outcome = await readSourceRange(
      contextFor(tree.root),
      { relativePath: "src/a.ts", startLine: 2, endLine: 5 },
      { maxLines: 3 },
    );
    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.equal(outcome.limit, "max-lines:3");
    assert.equal(outcome.truncated, true);
    assert.equal(outcome.text, "2\n3\n4\n");
    assert.equal(outcome.ref.startLine, 2);
    assert.equal(outcome.ref.endLine, 4);
  } finally {
    tree.cleanup();
  }
});

test("a CRLF file is served byte-exact", async () => {
  const tree = makeTempTree();
  try {
    const content = "one\r\ntwo\r\nthree\r\n";
    tree.write("src/crlf.ts", content);
    const outcome = await readSourceRange(contextFor(tree.root), { relativePath: "src/crlf.ts", startLine: 1, endLine: 2 });
    assert.ok(outcome.status === "verified");
    assert.equal(outcome.text, "one\r\ntwo\r\n");
    assert.equal(outcome.ref.contentHash, sha256Hex(content));
  } finally {
    tree.cleanup();
  }
});

test("the guard is consulted before any bytes are read", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "one\n");
    const ctx = contextFor(tree.root, { readRoots: [], allowedTools: ["read"] });
    const outcome = await readSourceRange(ctx, { relativePath: "src/a.ts" });
    assert.equal(outcome.status, "denied");
    assert.ok(outcome.status === "denied");
    assert.equal(outcome.reason, "unknown-scope");

    const workspace = workspaceFor(tree.root);
    assert.equal(workspace.root, tree.root);
    assert.equal(sha256Hex("x").length, 64);
    assert.deepEqual(scopeFor([tree.root]).readRoots, [tree.root]);
  } finally {
    tree.cleanup();
  }
});

/**
 * The decision a caller needs when it may not print what it read: `readSourceRange` decodes
 * leniently on purpose, so a range that is not text is refused instead of being quoted.
 */
test("a range that decodes to text is text, and binary or undecodable bytes are not", () => {
  assert.equal(isDecodableText("export const ONE = 1;\n"), true);
  assert.equal(isDecodableText(""), true);
  // A NUL byte survives a lenient decode, and the replacement character is what an invalid
  // sequence becomes: both mean the range is not source text.
  assert.equal(isDecodableText(`a${String.fromCharCode(0)}b`), false);
  assert.equal(isDecodableText(`a${String.fromCharCode(0xfffd)}b`), false);
});
