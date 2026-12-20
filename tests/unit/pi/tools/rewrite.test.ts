import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, linkSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import {
  createRewritePreviewTool,
  REWRITE_PREVIEW_MAX_TARGETS,
  REWRITE_PREVIEW_MAX_PER_FILE_BYTES,
  REWRITE_PREVIEW_MAX_SCAN_BYTES,
  REWRITE_SCOPE_REQUIRED_MESSAGE,
  rewriteScopeDeniedMessage,
  rewriteTargetCapMessage,
  type RewritePreviewDetails,
  type RewritePreviewInput,
} from "../../../../lib/pi/tools/rewrite.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";

/**
 * T2 first slice (S1-S2, S4): the unregistered rewrite preview factory.
 *
 * Every fixture is synthetic bytes under a fresh tmp root with safe names; no
 * real private file is ever opened. The public surface under test is the
 * tool's own `execute`.
 */

const scratch: string[] = [];

function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-rewrite-preview-"));
  scratch.push(root);
  return root;
}

after(() => {
  for (const root of scratch) {
    rmSync(root, { recursive: true, force: true });
  }
});

function write(root: string, relativePath: string, content: string | Buffer): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function bytesOf(root: string, relativePath: string): Buffer {
  return readFileSync(join(root, relativePath));
}

interface Registered {
  readonly name?: string;
  execute: (
    id: string,
    params: RewritePreviewInput,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

function harness(root: string): Registered {
  const resolveWorkspace = async (cwd: string): Promise<WorkspaceResolution> => ({
    status: "resolved",
    workspace: { id: "ws-rewrite-preview", root: realpathSync(cwd) },
  });
  void root;
  return createRewritePreviewTool({ resolveWorkspace }) as unknown as Registered;
}

async function call(tool: Registered, params: RewritePreviewInput, cwd: string): Promise<Record<string, unknown>> {
  return await tool.execute("call-1", params, undefined, undefined, { cwd });
}

async function rejection(tool: Registered, params: RewritePreviewInput, cwd: string): Promise<string> {
  try {
    const result = await call(tool, params, cwd);
    assert.fail(`expected rejection, got ${JSON.stringify(result)}`);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function textOf(result: Record<string, unknown>): string {
  const content = result["content"];
  assert.ok(Array.isArray(content), "the result carries content blocks");
  return (content as Array<{ text?: string }>).map((block) => block.text ?? "").join("\n");
}

function detailsOf(result: Record<string, unknown>): RewritePreviewDetails {
  return result["details"] as RewritePreviewDetails;
}

describe("rewrite preview: an explicit scope names its targets and writes nothing", () => {
  test("two files preview with exact repo-relative paths, counts and selected preview content; bytes are preserved", async () => {
    const root = scratchRoot();
    write(root, "src/alpha.txt", "foo and foo\nFOO stays\n");
    write(root, "src/nested/beta.txt", "\uFEFFfoo\r\nfoo\r\n");
    write(root, "src/nomatch.txt", "nothing here\n");
    const before = new Map(
      ["src/alpha.txt", "src/nested/beta.txt", "src/nomatch.txt"].map((path) => [path, bytesOf(root, path)]),
    );

    const result = await call(harness(root), { scope: "src", oldText: "foo", newText: "bar" }, root);
    const details = detailsOf(result);

    assert.equal(details.preview, true);
    assert.equal(details.complete, true);
    assert.equal(details.capped, false);
    assert.equal(details.scope, "src");
    // Deterministic walk order, repo-relative paths, zero-match file is not a target.
    assert.deepEqual(
      details.targets.map((target) => [target.path, target.occurrences]),
      [
        ["src/alpha.txt", 2],
        ["src/nested/beta.txt", 2],
      ],
    );
    // Selected preview content: the transformed text, case-sensitive (FOO untouched),
    // BOM and CRLF preserved.
    assert.equal(details.targets[0]?.afterPreview, "bar and bar\nFOO stays\n");
    assert.equal(details.targets[1]?.afterPreview, "\uFEFFbar\r\nbar\r\n");
    // One canonical preview representation: no alias field alongside afterPreview.
    assert.equal("preview" in (details.targets[0] as object), false);
    assert.equal(details.targets[1]?.previewTruncated, false);
    // Snapshot information for later apply: hash and size of the exact bytes previewed,
    // without a second unbounded copy of the file in the result.
    for (const target of details.targets) {
      assert.equal(target.snapshot.contentHash, createHash("sha256").update(before.get(target.path) as Buffer).digest("hex"));
      assert.equal(target.snapshot.byteLength, (before.get(target.path) as Buffer).length);
      assert.deepEqual(Object.keys(target.snapshot).sort(), ["byteLength", "contentHash"]);
    }
    const text = textOf(result);
    assert.match(text, /no files were changed|nothing was changed|no writes/i, text);
    assert.match(text, /src\/alpha\.txt/, text);
    assert.match(text, /src\/nested\/beta\.txt/, text);
    // No writes: every byte is exactly as it was.
    for (const [path, bytes] of before) {
      assert.equal(bytesOf(root, path).equals(bytes), true, `${path} unchanged`);
    }
  });

  test("an escaped scope is rejected by name and never opened", async () => {
    const parent = scratchRoot();
    const root = join(parent, "workspace");
    mkdirSync(root, { recursive: true });
    write(parent, "outside.txt", "foo outside\n");
    const outsideBefore = bytesOf(parent, "outside.txt");

    const message = await rejection(
      harness(root),
      { scope: "../outside.txt", oldText: "foo", newText: "bar" },
      root,
    );
    assert.equal(message, rewriteScopeDeniedMessage("../outside.txt"));
    assert.equal(
      message,
      'rewrite: scope "../outside.txt" is outside the workspace or resolves through a symlink; pass a workspace-relative path inside the workspace that is not a symlink; nothing was previewed.',
    );
    assert.equal(bytesOf(parent, "outside.txt").equals(outsideBefore), true);
  });

  test("a scope that is itself a symlink is rejected, not followed", async () => {
    const root = scratchRoot();
    const outside = scratchRoot();
    write(outside, "escaped.txt", "foo escaped\n");
    symlinkSync(outside, join(root, "linkdir"), "dir");

    const message = await rejection(harness(root), { scope: "linkdir", oldText: "foo", newText: "bar" }, root);
    assert.match(message, /rewrite:/, message);
    assert.equal(readFileSync(join(outside, "escaped.txt"), "utf8"), "foo escaped\n");
  });

  test("symlink, sensitive, ignored and invalid-UTF-8 entries are surfaced as ineligible before any read of them", async () => {
    const root = scratchRoot();
    write(root, "src/keep.txt", "foo\n");
    write(root, "src/.env.synthetic", "foo secret\n");
    write(root, "src/key.synthetic.pem", "foo secret\n");
    write(root, "src/node_modules/dep.txt", "foo vendored\n");
    write(root, "src/bad.synthetic.txt", Buffer.concat([Buffer.from("foo "), Buffer.from([0xff]), Buffer.from("\n")]));
    write(root, "outside-target.txt", "foo via link\n");
    symlinkSync(join(root, "outside-target.txt"), join(root, "src/link.txt"));
    const names = ["src/keep.txt", "src/.env.synthetic", "src/key.synthetic.pem", "src/node_modules/dep.txt", "src/bad.synthetic.txt", "outside-target.txt"];
    const before = new Map(names.map((path) => [path, bytesOf(root, path)]));

    const result = await call(harness(root), { scope: "src", oldText: "foo", newText: "bar" }, root);
    const details = detailsOf(result);

    assert.deepEqual(details.targets.map((target) => target.path), ["src/keep.txt"]);
    const reasons = new Map(details.ineligible.map((entry) => [entry.path, entry.reason]));
    assert.equal(reasons.get("src/link.txt"), "symlink");
    assert.equal(reasons.get("src/.env.synthetic"), "sensitive");
    assert.equal(reasons.get("src/key.synthetic.pem"), "sensitive");
    assert.equal(reasons.get("src/node_modules"), "ignored");
    assert.equal(reasons.get("src/bad.synthetic.txt"), "invalid-utf8");
    // The vendored file inside the ignored directory was never a candidate.
    assert.equal(details.targets.some((target) => target.path.includes("node_modules")), false);
    assert.equal(reasons.has("src/node_modules/dep.txt"), false);
    for (const [path, bytes] of before) {
      assert.equal(bytesOf(root, path).equals(bytes), true, `${path} unchanged`);
    }
    // Naming an ignored path explicitly does not open it either.
    const explicit = detailsOf(await call(harness(root), { scope: "src/node_modules/dep.txt", oldText: "foo", newText: "bar" }, root));
    assert.deepEqual(explicit.targets, []);
    assert.deepEqual(explicit.ineligible, [{ path: "src/node_modules/dep.txt", reason: "ignored" }]);
  });

  test("the named target bound caps the preview and says so instead of silently looking complete", async () => {
    const root = scratchRoot();
    for (let index = 0; index < REWRITE_PREVIEW_MAX_TARGETS + 1; index += 1) {
      write(root, `src/f${String(index)}.txt`, "foo\n");
    }

    const result = await call(harness(root), { scope: "src", oldText: "foo", newText: "bar" }, root);
    const details = detailsOf(result);

    assert.equal(details.complete, false);
    assert.equal(details.capped, true);
    assert.equal(details.targets.length, REWRITE_PREVIEW_MAX_TARGETS);
    const text = textOf(result);
    assert.ok(text.includes(rewriteTargetCapMessage(REWRITE_PREVIEW_MAX_TARGETS)), text);
    assert.match(text, /incomplete|partial/i, text);
  });

  test("a file over the per-file byte bound is ineligible by size, before it is read for matching", async () => {
    const root = scratchRoot();
    write(root, "src/big.txt", "x".repeat(REWRITE_PREVIEW_MAX_PER_FILE_BYTES + 1));
    write(root, "src/small.txt", "foo\n");

    const result = await call(harness(root), { scope: "src", oldText: "foo", newText: "bar" }, root);
    const details = detailsOf(result);

    assert.deepEqual(details.targets.map((target) => target.path), ["src/small.txt"]);
    assert.deepEqual(details.ineligible, [{ path: "src/big.txt", reason: "too-large" }]);
  });

  test("scope is required: there is no default whole-workspace search", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "foo\n");
    const tool = harness(root);
    for (const params of [
      { oldText: "foo", newText: "bar" },
      { scope: "", oldText: "foo", newText: "bar" },
      { scope: "   ", oldText: "foo", newText: "bar" },
    ] as RewritePreviewInput[]) {
      assert.equal(await rejection(tool, params, root), REWRITE_SCOPE_REQUIRED_MESSAGE);
    }
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "foo\n");
  });

  test("a scope that does not exist names the workspace-relative check and previews nothing", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "foo\n");
    const message = await rejection(
      harness(root),
      { scope: "missing-dir", oldText: "foo", newText: "bar" },
      root,
    );
    assert.equal(
      message,
      'rewrite: scope "missing-dir" was not found in the workspace; check that scope is an existing workspace-relative path; nothing was previewed.',
    );
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "foo\n");
  });

  test("a match beyond the old preview prefix is reviewed: before/after snippets anchor at the change with explicit omitted counts", async () => {
    const root = scratchRoot();
    const original = `${"x".repeat(5_000)}foo${"y".repeat(5_000)}\n`;
    write(root, "src/deep.txt", original);

    const result = await call(harness(root), { scope: "src", oldText: "foo", newText: "BARBAZ" }, root);
    const details = detailsOf(result);
    const target = details.targets[0] as RewritePreviewDetails["targets"][number];

    assert.equal(details.targets.length, 1);
    assert.equal(target.occurrences, 1);
    // The change itself is inside the shown snippets, not buried past a 1024-char header slice.
    assert.ok(target.beforePreview.includes("foo"), target.beforePreview);
    assert.ok(target.afterPreview.includes("BARBAZ"), target.afterPreview);
    assert.ok(target.afterPreview.length <= 1_024, String(target.afterPreview.length));
    assert.ok(target.beforePreview.length <= 1_024, String(target.beforePreview.length));
    assert.equal(target.previewTruncated, true);
    // Explicit omitted counts against the bound: chars before/after the shown window.
    assert.ok(target.omittedBeforeChars > 4_000, String(target.omittedBeforeChars));
    assert.ok(target.omittedAfterChars > 4_000, String(target.omittedAfterChars));
    const transformedLength = original.length - 3 + 6;
    assert.equal(target.omittedBeforeChars + target.afterPreview.length + target.omittedAfterChars, transformedLength);
    const text = textOf(result);
    assert.match(text, /omitted/, text);
    assert.equal(readFileSync(join(root, "src/deep.txt"), "utf8"), original);
  });

  test("reports truncation when only the before snippet is clipped", async () => {
    const root = scratchRoot();
    const removed = "x".repeat(1_500);
    const original = `${removed}tail`;
    write(root, "src/a.txt", original);

    const result = await call(harness(root), { scope: "src", oldText: removed, newText: "" }, root);
    const target = detailsOf(result).targets[0];
    assert.equal(target?.beforePreview, "x".repeat(1_024));
    assert.equal(target?.afterPreview, "tail");
    assert.equal(target?.previewTruncated, true);
    assert.match(textOf(result), /480 character\(s\) after in the original; 0 character\(s\) after in the result/);
    assert.equal(readFileSync(join(root, "src/a.txt"), "utf8"), original);
  });

  test("a short needle with a long replacement reports exact occurrences from a bounded sample, never a materialized rewrite", async () => {
    const root = scratchRoot();
    write(root, "src/many.txt", "a".repeat(3_000));
    const result = await call(
      harness(root),
      { scope: "src", oldText: "a", newText: "b".repeat(500) },
      root,
    );
    const details = detailsOf(result);
    const target = details.targets[0] as RewritePreviewDetails["targets"][number];
    assert.equal(target.occurrences, 3_000);
    assert.ok(target.afterPreview.length <= 1_024, String(target.afterPreview.length));
    assert.ok(target.afterPreview.includes("bbb"), target.afterPreview.slice(0, 80));
    assert.equal(target.outputExceedsBound, true);
    assert.equal(target.previewTruncated, true);
    // The match set for this file was counted exactly; truncation of the sample is not missing coverage.
    assert.equal(details.complete, true);
    assert.equal(details.coverageIncomplete, false);
    assert.equal(readFileSync(join(root, "src/many.txt"), "utf8"), "a".repeat(3_000));
  });

  test("omitted counts stay exact when the match itself spans CRLF pairs and for lone-CR files", async () => {
    const root = scratchRoot();
    const crlf = `${"x\r\n".repeat(1500)}one\r\ntwo\r\n${"y\r\n".repeat(1500)}`;
    write(root, "src/crlf.txt", crlf);
    const crlfTarget = detailsOf(
      await call(harness(root), { scope: "src", oldText: "one\ntwo", newText: "1\n2" }, root),
    ).targets[0] as RewritePreviewDetails["targets"][number];
    // Full transform: 9010 - 8 (original span of the match) + 4 ("1\r\n2") = 9006.
    assert.equal(crlfTarget.transformedLengthChars, 9006);
    assert.equal(crlfTarget.omittedBeforeChars, 4116);
    assert.equal(crlfTarget.omittedAfterChars, 3866);
    assert.ok(crlfTarget.beforePreview.includes("one\r\ntwo"), crlfTarget.beforePreview.slice(0, 80));
    assert.ok(crlfTarget.afterPreview.includes("1\r\n2"), crlfTarget.afterPreview.slice(0, 80));

    const cr = `${"x\r".repeat(2000)}foo${"y\r".repeat(2000)}`;
    write(root, "src/cr.txt", cr);
    const crTarget = detailsOf(
      await call(harness(root), { scope: "src/cr.txt", oldText: "foo", newText: "a\nb" }, root),
    ).targets[0] as RewritePreviewDetails["targets"][number];
    // A lone-CR ending replaces `\n` with `\r` at equal length: the transform stays 8003 chars.
    assert.equal(crTarget.transformedLengthChars, 8003);
    assert.equal(crTarget.omittedBeforeChars + crTarget.afterPreview.length + crTarget.omittedAfterChars, 8003);
  });

  test("replacement input over the byte bound is refused before any scan", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const message = await rejection(
      harness(root),
      { scope: "src", oldText: "foo", newText: "y".repeat(70_000) },
      root,
    );
    assert.match(message, /65536|too large|byte bound/i, message);
    assert.equal(readFileSync(join(root, "src/a.txt"), "utf8"), "foo\n");
  });

  test("eligible but uninspectable inputs (invalid UTF-8, too-large, unreadable) make coverage incomplete, unlike policy exclusions", async () => {
    const root = scratchRoot();
    write(root, "src/keep.txt", "foo\n");
    write(root, "src/bad.synthetic.txt", Buffer.concat([Buffer.from("foo "), Buffer.from([0xff]), Buffer.from("\n")]));
    write(root, "src/big.txt", "x".repeat(REWRITE_PREVIEW_MAX_PER_FILE_BYTES + 1));
    write(root, "src/locked.txt", "foo locked\n");
    write(root, "src/.env.synthetic", "foo secret\n");
    write(root, "outside-target.txt", "foo via link\n");
    symlinkSync(join(root, "outside-target.txt"), join(root, "src/link.txt"));
    chmodSync(join(root, "src/locked.txt"), 0o000);
    let details: RewritePreviewDetails;
    try {
      details = detailsOf(await call(harness(root), { scope: "src", oldText: "foo", newText: "bar" }, root));
    } finally {
      chmodSync(join(root, "src/locked.txt"), 0o644);
    }
    assert.deepEqual(details.targets.map((target) => target.path), ["src/keep.txt"]);
    const reasons = new Map(details.ineligible.map((entry) => [entry.path, entry.reason]));
    assert.equal(reasons.get("src/bad.synthetic.txt"), "invalid-utf8");
    assert.equal(reasons.get("src/big.txt"), "too-large");
    assert.equal(reasons.get("src/locked.txt"), "unreadable");
    assert.equal(reasons.get("src/.env.synthetic"), "sensitive");
    assert.equal(reasons.get("src/link.txt"), "symlink");
    assert.equal(details.complete, false);
    assert.equal(details.coverageIncomplete, true);
    assert.equal(details.capped, false);
  });

  test("policy exclusions alone (symlink, sensitive, ignored) keep coverage complete and identified", async () => {
    const root = scratchRoot();
    write(root, "src/keep.txt", "foo\n");
    write(root, "src/.env.synthetic", "foo secret\n");
    write(root, "src/node_modules/dep.txt", "foo vendored\n");
    write(root, "outside-target.txt", "foo via link\n");
    symlinkSync(join(root, "outside-target.txt"), join(root, "src/link.txt"));
    const details = detailsOf(await call(harness(root), { scope: "src", oldText: "foo", newText: "bar" }, root));
    assert.deepEqual(details.targets.map((target) => target.path), ["src/keep.txt"]);
    assert.equal(details.complete, true);
    assert.equal(details.coverageIncomplete, false);
    assert.equal(details.capped, false);
    const reasons = new Map(details.ineligible.map((entry) => [entry.path, entry.reason]));
    assert.equal(reasons.get("src/link.txt"), "symlink");
    assert.equal(reasons.get("src/.env.synthetic"), "sensitive");
    assert.equal(reasons.get("src/node_modules"), "ignored");
  });

  test("scope spelling is normalized once for confinement, policy and scan paths", async () => {
    const root = scratchRoot();
    write(root, "src/nested/a.txt", "foo\n");
    for (const scope of ["./src/", "src//nested", "src\\nested"]) {
      const details = detailsOf(await call(harness(root), { scope, oldText: "foo", newText: "bar" }, root));
      assert.equal(details.scope, scope.startsWith("./") ? "src" : scope.includes("nested") ? "src/nested" : scope, scope);
      assert.deepEqual(details.targets.map((target) => target.path), ["src/nested/a.txt"], scope);
    }
  });

  test("a name with a separator-ambiguous or drive/stream spelling is one explicit unsupported-path state, never a target, and the preview is not complete", async () => {
    const root = scratchRoot();
    // Benign synthetic names: on POSIX these are single directory entries, but `\\` is a
    // separator on Windows and `:` introduces a drive or alternate-stream spelling, so the
    // backslash/colon spelling has no single portable repo-relative canonical form.
    write(root, "src/win\\name.txt", "foo backslash\n");
    write(root, "src/stream:name.txt", "foo colon\n");
    write(root, "src/keep.txt", "foo keep\n");

    const result = await call(harness(root), { scope: "src", oldText: "foo", newText: "bar" }, root);
    const details = detailsOf(result);

    assert.deepEqual(details.targets.map((target) => target.path), ["src/keep.txt"]);
    const reasons = new Map(details.ineligible.map((entry) => [entry.path, entry.reason]));
    assert.equal(reasons.get("src/win\\name.txt"), "unsupported-path");
    assert.equal(reasons.get("src/stream:name.txt"), "unsupported-path");
    assert.equal(details.complete, false);
    assert.equal(details.coverageIncomplete, true);
    assert.equal(readFileSync(join(root, "src/win\\name.txt"), "utf8"), "foo backslash\n");
    assert.equal(readFileSync(join(root, "src/stream:name.txt"), "utf8"), "foo colon\n");
  });

  test("unpaired UTF-16 surrogates in oldText or newText are refused before any scan; valid paired Unicode still previews", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo \u{1F642}\n");
    const tool = harness(root);
    for (const params of [
      { scope: "src", oldText: "foo", newText: "\uD800" },
      { scope: "src", oldText: "foo", newText: "bar\uDC00" },
      { scope: "src", oldText: "\uD800", newText: "bar" },
      { scope: "src", oldText: "\uDC00foo", newText: "bar" },
    ] as RewritePreviewInput[]) {
      const message = await rejection(tool, params, root);
      assert.match(message, /surrogate/i, message);
      assert.equal(readFileSync(join(root, "src/a.txt"), "utf8"), "foo \u{1F642}\n");
    }
    // A valid surrogate pair (U+1F642) is genuine Unicode and previews normally.
    const details = detailsOf(await call(tool, { scope: "src", oldText: "\u{1F642}", newText: "bar" }, root));
    assert.deepEqual(details.targets.map((target) => target.path), ["src/a.txt"]);
    assert.equal(details.targets[0]?.afterPreview, "foo bar\n");
    assert.equal(readFileSync(join(root, "src/a.txt"), "utf8"), "foo \u{1F642}\n");
  });

  test("directory enumeration beyond the entry bound caps the preview instead of collecting the whole directory", async () => {
    const root = scratchRoot();
    for (let index = 0; index < 1_005; index += 1) {
      write(root, `src/f${String(index)}.txt`, "nothing here\n");
    }
    const details = detailsOf(await call(harness(root), { scope: "src", oldText: "foo", newText: "bar" }, root));
    assert.equal(details.capped, true);
    assert.equal(details.complete, false);
    assert.equal(details.coverageIncomplete, true);
    assert.deepEqual(details.targets, []);
  });

  test("an empty oldText and an identical pair are refused before any scan", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const tool = harness(root);
    assert.match(await rejection(tool, { scope: "src", oldText: "", newText: "bar" }, root), /oldText must not be empty/);
    assert.match(await rejection(tool, { scope: "src", oldText: "foo", newText: "foo" }, root), /identical/);
    assert.equal(readFileSync(join(root, "src/a.txt"), "utf8"), "foo\n");
  });

  test("a multiply linked (hardlinked) in-scope file is rejected before reading and makes coverage incomplete", async () => {
    const root = scratchRoot();
    write(root, "src/original.txt", "foo hardlink\n");
    linkSync(join(root, "src/original.txt"), join(root, "src/linked.txt"));
    write(root, "src/keep.txt", "foo\n");

    const details = detailsOf(await call(harness(root), { scope: "src", oldText: "foo", newText: "bar" }, root));

    assert.deepEqual(details.targets.map((target) => target.path), ["src/keep.txt"]);
    const reasons = new Map(details.ineligible.map((entry) => [entry.path, entry.reason]));
    assert.equal(reasons.get("src/original.txt"), "hardlink");
    assert.equal(reasons.get("src/linked.txt"), "hardlink");
    assert.equal(details.complete, false);
    assert.equal(details.coverageIncomplete, true);
    assert.equal(details.capped, false);
    // Rejected before reading: neither hardlink name opened or charged bytes; only keep.txt counted.
    assert.equal(details.scannedFiles, 1);
    assert.equal(details.scannedBytes, 4);
    assert.equal(readFileSync(join(root, "src/original.txt"), "utf8"), "foo hardlink\n");
  });

  test("the sentinel byte is reserved inside the scan budget: files filling it exactly cap instead of overrunning it", async () => {
    const root = scratchRoot();
    const payload = `foo${"x".repeat(REWRITE_PREVIEW_MAX_PER_FILE_BYTES - 3)}`;
    for (let index = 0; index < 8; index += 1) {
      write(root, `src/f${String(index)}.txt`, payload);
    }

    const details = detailsOf(await call(harness(root), { scope: "src", oldText: "foo", newText: "bar" }, root));

    // Eight files of exactly the per-file bound total the scan bound, but the eighth file's
    // sentinel byte has no room left inside the declared limit, so the preview caps honestly.
    assert.equal(details.targets.length, 7);
    assert.equal(details.capped, true);
    assert.equal(details.complete, false);
    assert.equal(details.coverageIncomplete, true);
    assert.equal(details.scannedFiles, 7);
    assert.equal(details.scannedBytes, 7 * REWRITE_PREVIEW_MAX_PER_FILE_BYTES);
    assert.ok(details.scannedBytes <= REWRITE_PREVIEW_MAX_SCAN_BYTES);
  });

  test("opened candidates and bytes from rejected reads are charged, so rejects cannot collectively exceed the budget", async () => {
    const root = scratchRoot();
    for (let index = 0; index < 8; index += 1) {
      write(root, `src/bad${String(index)}.txt`, Buffer.alloc(REWRITE_PREVIEW_MAX_PER_FILE_BYTES, 0xff));
    }

    const details = detailsOf(await call(harness(root), { scope: "src", oldText: "foo", newText: "bar" }, root));

    assert.deepEqual(details.targets, []);
    // Seven invalid-UTF-8 rejects were opened and read; the eighth caps on its sentinel
    // reservation instead of being read past the declared limit.
    assert.equal(details.ineligible.length, 7);
    assert.ok(details.ineligible.every((entry) => entry.reason === "invalid-utf8"));
    assert.equal(details.scannedFiles, 7);
    assert.equal(details.scannedBytes, 7 * REWRITE_PREVIEW_MAX_PER_FILE_BYTES);
    assert.ok(details.scannedBytes <= REWRITE_PREVIEW_MAX_SCAN_BYTES);
    assert.equal(details.capped, true);
    assert.equal(details.complete, false);
    assert.equal(details.coverageIncomplete, true);
  });
});

describe("rewrite preview: syntax-aware form (T3, S2-S3)", () => {
  test("AST preview reports mode, span signature, nested skips and unsupported-language ineligible entries", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "log(log(x));\n");
    // T4: .py is supported now; .vue is the explicit unsupported-language example (no Vue SFC grammar is claimed).
    write(root, "src/b.vue", "log(y)\n");
    const details = detailsOf(
      await call(harness(root), { scope: "src", pattern: "log($A)", replacement: "warn($A)" }, root),
    );
    assert.equal(details.mode, "ast");
    assert.equal(details.complete, true);
    assert.equal(details.targets.length, 1);
    assert.equal(details.targets[0]?.occurrences, 1);
    assert.equal(details.targets[0]?.skippedNestedMatches, 1);
    assert.match(details.targets[0]?.spanSignature ?? "", /^[0-9a-f]{64}$/);
    assert.equal(details.targets[0]?.afterPreview, "warn(log(x));\n");
    assert.deepEqual(details.ineligible, [{ path: "src/b.vue", reason: "unsupported-language" }]);
    assert.equal(readFileSync(join(root, "src/a.ts"), "utf8"), "log(log(x));\n");
  });

  test("malformed pattern and parse-error sources reject the preview factory; literal preview is unaffected", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "log(1);\n");
    const tool = harness(root);
    assert.match(
      await rejection(tool, { scope: "src", pattern: "log($A", replacement: "warn($A)" }, root),
      /pattern/i,
    );
    write(root, "src/bad.ts", "const x = ;\n");
    assert.match(
      await rejection(tool, { scope: "src/bad.ts", pattern: "log($A)", replacement: "warn($A)" }, root),
      /parse/i,
    );
    const literal = detailsOf(await call(tool, { scope: "src/a.ts", oldText: "log", newText: "warn" }, root));
    assert.equal(literal.mode, undefined);
    assert.equal(literal.targets[0]?.occurrences, 1);
  });

  test("a null backend seam refuses the AST form by name and never blocks a literal preview on the same factory", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "log(1);\n");
    const resolveWorkspace = async (cwd: string): Promise<WorkspaceResolution> => ({
      status: "resolved",
      workspace: { id: "ws-rewrite-preview", root: realpathSync(cwd) },
    });
    const tool = createRewritePreviewTool({ resolveWorkspace, loadAstBackend: async () => null }) as unknown as Registered;
    assert.match(
      await rejection(tool, { scope: "src", pattern: "log($A)", replacement: "warn($A)" }, root),
      /unsupported-backend/i,
    );
    const literal = detailsOf(await call(tool, { scope: "src/a.ts", oldText: "log", newText: "warn" }, root));
    assert.equal(literal.targets.length, 1);
  });

  test("mixing literal and AST fields in one preview rejects", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "log(1);\n");
    const tool = harness(root);
    assert.match(
      await rejection(tool, { scope: "src", pattern: "log($A)", replacement: "warn($A)", oldText: "log" } as RewritePreviewInput, root),
      /only forms|mutually exclusive/i,
    );
  });

  test("thousands of huge replacements are counted arithmetically: no span signature is retained over the bound", async () => {
    const root = scratchRoot();
    const content = "log(1);\n".repeat(4_000);
    write(root, "src/big.ts", content);
    const replacement = `warn($A, "${"z".repeat(60_000)}")`;
    const details = detailsOf(
      await call(harness(root), { scope: "src/big.ts", pattern: "log($A)", replacement }, root),
    );
    const target = details.targets[0];
    assert.ok(target !== undefined);
    assert.equal(target.occurrences, 4_000);
    assert.equal(target.outputExceedsBound, true);
    // Over-bound targets retain no rendered span set (nothing to freeze a signature from);
    // a within-bound target below still carries one.
    assert.equal(target.spanSignature, undefined);
    const renderedLength = replacement.replace("$A", "1").length;
    assert.equal(target.transformedLengthChars, content.length - 4_000 * 6 + 4_000 * renderedLength);
    assert.ok(target.afterPreview.length <= 1_024);
    assert.ok(target.afterPreview.includes("warn(1, \"") );

    write(root, "src/small.ts", "log(1);\n");
    const small = detailsOf(
      await call(harness(root), { scope: "src/small.ts", pattern: "log($A)", replacement: "warn($A)" }, root),
    );
    assert.match(small.targets[0]?.spanSignature ?? "", /^[0-9a-f]{64}$/);
    assert.equal(small.targets[0]?.outputExceedsBound, false);
  });
});

describe("rewrite AST matcher: sample retention stays bounded for one huge span (verifier B2 residual)", () => {
  test("findAstSpans retains only a <=1024-char sample prefix when one replacement renders far over the bound", async () => {
    const { compileAstPatternForGrammar, findAstSpans, loadDefaultAstGrepBackend, replacementRefsForGrammar } =
      await import("../../../../lib/pi/tools/rewrite-ast.ts");
    const backend = await loadDefaultAstGrepBackend();
    assert.ok(backend !== null, "the installed backend must load for this probe");
    const source = `log("${"a".repeat(5_000)}");\n`;
    const replacement = "$A,".repeat(1_999) + "$A";
    const config = compileAstPatternForGrammar(backend, "TypeScript", "log($A)");
    const refs = replacementRefsForGrammar(backend, "TypeScript", replacement);
    const scan = findAstSpans({
      backend,
      grammar: "TypeScript",
      patternConfig: config,
      replacement,
      replacementRefs: refs,
      normalizedSource: source,
      pathLabel: "src/big.ts",
    });
    assert.equal(scan.occurrences, 1);
    assert.equal(scan.planSpans, undefined);
    // The capture is the whole string node (quotes included): 5002 chars, rendered 2000 times.
    assert.equal(scan.spanShapes[0]?.renderedLength, 2_000 * 5_002 + 1_999);
    assert.equal(scan.sampleSpans.length, 1);
    const sampleReplacement = scan.sampleSpans[0]?.replacement ?? "";
    assert.ok(sampleReplacement.length <= 1_024, `sample prefix bounded, got ${String(sampleReplacement.length)}`);
    assert.equal(sampleReplacement, `"${"a".repeat(1_023)}`);
  });
});

describe("rewrite preview: multi-language AST grammars (T4, S2-S6)", () => {
  async function previewOf(
    root: string,
    scope: string,
    pattern: string,
    replacement: string,
  ): Promise<RewritePreviewDetails> {
    return detailsOf(await call(harness(root), { scope, pattern, replacement }, root));
  }

  test("the shared registry maps every installed grammar's extensions and leaves .vue/.php/.md unmapped", async () => {
    const { ALL_AST_GRAMMARS, AST_GRAMMAR_BY_EXTENSION, astGrammarForPath } = await import(
      "../../../../lib/pi/tools/ast-languages.ts"
    );
    const expected: Record<string, string> = {
      "a.py": "python", "a.pyi": "python", "a.rs": "rust", "a.go": "go", "a.java": "java",
      "a.c": "c", "a.h": "c", "a.cc": "cpp", "a.cpp": "cpp", "a.cxx": "cpp", "a.hpp": "cpp",
      "a.hh": "cpp", "a.hxx": "cpp", "a.cs": "csharp", "a.rb": "ruby", "a.lua": "lua",
      "a.sh": "bash", "a.bash": "bash", "a.json": "json", "a.yaml": "yaml", "a.yml": "yaml",
      "a.js": "JavaScript", "a.mjs": "JavaScript", "a.cjs": "JavaScript", "a.jsx": "JavaScript",
      "a.ts": "TypeScript", "a.mts": "TypeScript", "a.cts": "TypeScript", "a.tsx": "Tsx",
    };
    for (const [path, grammar] of Object.entries(expected)) {
      assert.equal(astGrammarForPath(path), grammar, path);
      assert.equal(ALL_AST_GRAMMARS.includes(grammar as never), true, grammar);
    }
    // No Vue SFC grammar is installed or claimed; PHP pattern compilation through the napi
    // pattern() API is not usable (see ast-languages.ts), so .php is not silently mapped either.
    for (const path of ["a.vue", "a.php", "a.md", "a.txt", "noext", ".py"]) {
      assert.equal(astGrammarForPath(path), undefined, path);
    }
    assert.equal(AST_GRAMMAR_BY_EXTENSION[".vue"], undefined);
    assert.equal(AST_GRAMMAR_BY_EXTENSION[".php"], undefined);
  });

  test("python: real call matches, comments/strings untouched, nested outermost wins, lambda captures", async () => {
    const root = scratchRoot();
    const main = 'def add(x):\n    return x + 1\n\nprint(add(2))\n# print(99)\nnote = "print(100)"\n';
    write(root, "src/main.py", main);
    write(root, "src/nested.py", "print(print(1))\n");
    const details = await previewOf(root, "src", "print($A)", "write($A)");
    assert.equal(details.mode, "ast");
    assert.equal(details.complete, true);
    assert.deepEqual(details.targets.map((t) => [t.path, t.occurrences]), [["src/main.py", 1], ["src/nested.py", 1]]);
    assert.equal(details.targets[0]?.beforePreview, main);
    assert.equal(details.targets[0]?.afterPreview, main.replace("print(add(2))", "write(add(2))"));
    assert.equal(details.targets[1]?.skippedNestedMatches, 1);
    assert.equal(details.targets[1]?.afterPreview, "write(print(1))\n");
    assert.equal(readFileSync(join(root, "src/main.py"), "utf8"), main);

    write(root, "src/lambda.py", "f = lambda x: x + 1\n");
    const lambda = await previewOf(root, "src/lambda.py", "lambda $A: $B", "lambda $A: ($B)");
    assert.equal(lambda.targets[0]?.afterPreview, "f = lambda x: (x + 1)\n");
  });

  test("rust: macro call matches, comments/strings untouched, pub fn captures", async () => {
    const root = scratchRoot();
    const main = 'pub fn add(x: i32) -> i32 { x + 1 }\nfn main() {\n    println!("{}", add(2));\n    // println!("commented");\n    let s = "println!(9)";\n}\n';
    write(root, "src/main.rs", main);
    const details = await previewOf(root, "src/main.rs", "println!($$$A)", "eprintln!($$$A)");
    assert.equal(details.targets[0]?.occurrences, 1);
    assert.equal(details.targets[0]?.afterPreview, main.replace('println!("{}", add(2))', 'eprintln!("{}", add(2))'));
    const fn = await previewOf(root, "src/main.rs", "pub fn $F($A: $T) -> $R { $$$B }", "pub fn $F($A: $T) -> $R { ($$$B) }");
    assert.equal(fn.targets[0]?.occurrences, 1);
    assert.ok((fn.targets[0]?.afterPreview ?? "").includes("pub fn add(x: i32) -> i32 { (x + 1) }"));
  });

  test("go: call captures with unicode preserved, comments untouched, exported func wrapper", async () => {
    const root = scratchRoot();
    const main = 'package main\n\nimport "fmt"\n\nfunc Main() {\n\tfmt.Println("é😀")\n\t// fmt.Println("comment")\n}\n';
    write(root, "src/main.go", main);
    const details = await previewOf(root, "src/main.go", "$F($A)", "logCall($A)");
    assert.equal(details.targets[0]?.occurrences, 1);
    assert.equal(details.targets[0]?.afterPreview, main.replace('fmt.Println("é😀")', 'logCall("é😀")'));
    const wrapped = await previewOf(root, "src/main.go", "func $F() { fmt.Println($A) }", "func $F() { logCall($A) }");
    assert.equal(wrapped.targets[0]?.occurrences, 1);
    // The replacement template's own single-line shape replaces the whole function span.
    assert.ok((wrapped.targets[0]?.afterPreview ?? "").includes('func Main() { logCall("é😀") }'));
  });

  test("java and csharp: call matches render in their own grammar", async () => {
    const root = scratchRoot();
    const java = 'class Main {\n    public static void main(String[] args) {\n        System.out.println("hi");\n        // System.out.println("comment");\n    }\n}\n';
    write(root, "src/Main.java", java);
    const javaDetails = await previewOf(root, "src/Main.java", "System.out.println($A)", "System.err.println($A)");
    assert.equal(javaDetails.targets[0]?.afterPreview, java.replace('System.out.println("hi")', 'System.err.println("hi")'));

    const csharp = 'using System;\nclass Program {\n    static void Main() {\n        Console.WriteLine("hi");\n    }\n}\n';
    write(root, "src/Program.cs", csharp);
    const csDetails = await previewOf(root, "src/Program.cs", "Console.WriteLine($A)", "Console.Error.WriteLine($A)");
    assert.equal(csDetails.targets[0]?.afterPreview, csharp.replace('Console.WriteLine("hi")', 'Console.Error.WriteLine("hi")'));
  });

  test("c and cpp: statement/call patterns match in their own grammars", async () => {
    const root = scratchRoot();
    const c = '#include <stdio.h>\nint main(void) {\n    printf("hi");\n    // printf("comment");\n    return 0;\n}\n';
    write(root, "src/main.c", c);
    const cDetails = await previewOf(root, "src/main.c", "printf($A);", "puts($A);");
    assert.equal(cDetails.targets[0]?.afterPreview, c.replace('printf("hi");', 'puts("hi");'));

    // NOTE (probed): a bare `std::cout << $A` pattern parses as a declaration with ERROR
    // nodes at top level and `std::cout << $A;` compiles to a declaration matcher that
    // matches nothing in a function body, so the statement-shaped call pattern is the
    // honest C++ shape here, exactly as in C.
    const cpp = '#include <cstdio>\nint main() {\n    printf("hi");\n    return 0;\n}\n';
    write(root, "src/main.cpp", cpp);
    const cppDetails = await previewOf(root, "src/main.cpp", "printf($A);", "puts($A);");
    assert.equal(cppDetails.targets[0]?.afterPreview, cpp.replace('printf("hi");', 'puts("hi");'));
  });

  test("ruby and lua: calls and named function definitions match", async () => {
    const root = scratchRoot();
    const ruby = 'def greet(name)\n  puts "hello"\nend\n# puts "comment"\nputs "hi"\n';
    write(root, "src/main.rb", ruby);
    const rubyDetails = await previewOf(root, "src/main.rb", "puts $A", "warn $A");
    assert.equal(rubyDetails.targets[0]?.occurrences, 2);
    assert.equal(rubyDetails.targets[0]?.afterPreview, ruby.replaceAll("puts \"", "warn \"").replace('# warn', '# puts'));

    const lua = 'local function add(x)\n  return x + 1\nend\nprint(add(2))\n-- print("comment")\nlocal note = "print(9)"\n';
    write(root, "src/main.lua", lua);
    const luaDetails = await previewOf(root, "src/main.lua", "print($A)", "warn($A)");
    assert.equal(luaDetails.targets[0]?.afterPreview, lua.replace("print(add(2))", "warn(add(2))"));
    const luaFn = await previewOf(root, "src/main.lua", "local function $F($A) return $B end", "local function $F($A) return ($B) end");
    // The replacement template's own single-line shape replaces the whole function span.
    assert.ok((luaFn.targets[0]?.afterPreview ?? "").includes("local function add(x) return (x + 1) end"));
  });

  test("bash, json and yaml: command, document and mapping patterns match", async () => {
    const root = scratchRoot();
    const bash = 'echo start\n# echo comment\nname="echo not-a-command"\necho done\n';
    write(root, "src/run.sh", bash);
    const bashDetails = await previewOf(root, "src/run.sh", "echo $A", "printf $A");
    assert.equal(bashDetails.targets[0]?.occurrences, 2);
    assert.equal(bashDetails.targets[0]?.afterPreview, 'printf start\n# echo comment\nname="echo not-a-command"\nprintf done\n');

    write(root, "src/data.json", '{"a": 1}\n');
    const jsonDetails = await previewOf(root, "src/data.json", '{"a": $$A}', '{"a": $$A, "b": 2}');
    assert.equal(jsonDetails.targets[0]?.occurrences, 1);
    assert.equal(jsonDetails.targets[0]?.afterPreview, '{"a": 1, "b": 2}\n');

    write(root, "src/config.yaml", 'a: 1\nb: x\n');
    const yamlDetails = await previewOf(root, "src/config.yaml", "a: $A", "a: [$A]");
    assert.equal(yamlDetails.targets[0]?.occurrences, 1);
    assert.equal(yamlDetails.targets[0]?.afterPreview, 'a: [1]\nb: x\n');
  });

  test("python CRLF/BOM/unicode preview preserves exact line endings and the BOM", async () => {
    const root = scratchRoot();
    const content = '\uFEFFprint("é😀")\r\n# print(2)\r\n';
    write(root, "src/crlf.py", Buffer.from(content, "utf8"));
    const details = await previewOf(root, "src/crlf.py", "print($A)", "write($A)");
    assert.equal(details.targets[0]?.beforePreview, content);
    assert.equal(details.targets[0]?.afterPreview, content.replace('print("é😀")', 'write("é😀")'));
    assert.equal(bytesOf(root, "src/crlf.py").toString("utf8"), content);
  });

  test("JS/TS regression: exported arrow in .js and angle assertion in .ts still match", async () => {
    const root = scratchRoot();
    write(root, "src/app.js", "export const add = (x) => x + 1;\n");
    const arrow = await previewOf(root, "src/app.js", "const $F = ($A) => $B;", "const $F = ($A) => ($B);");
    assert.equal(arrow.targets[0]?.afterPreview, "export const add = (x) => (x + 1);\n");
    write(root, "src/check.ts", "const ok = <string>value;\nlog(1);\n");
    const ts = await previewOf(root, "src/check.ts", "log($A)", "warn($A)");
    assert.equal(ts.targets[0]?.occurrences, 1);
  });

  test("dynamic-grammar malformed/unbound/parse-error inputs refuse by name and change nothing", async () => {
    const root = scratchRoot();
    write(root, "src/main.py", "print(1)\n");
    assert.match(
      await rejection(harness(root), { scope: "src/main.py", pattern: "print($A)", replacement: "write($B)" }, root),
      /bind|unbound/i,
    );
    // Probed: `def broken(:` recovers without an ERROR node in tree-sitter-python; an
    // unclosed paren is the python shape that reliably yields one.
    write(root, "src/broken.py", "print(1)\nx = (\n");
    assert.match(
      await rejection(harness(root), { scope: "src/broken.py", pattern: "print($A)", replacement: "write($A)" }, root),
      /parse/i,
    );
    write(root, "src/main.go", "package main\nfunc main() { println(1) }\n");
    assert.match(
      await rejection(harness(root), { scope: "src/main.go", pattern: "$F($A", replacement: "g($A)" }, root),
      /pattern/i,
    );
    assert.equal(readFileSync(join(root, "src/main.py"), "utf8"), "print(1)\n");
  });

  test("an injected backend that reports a dynamic grammar missing refuses unsupported-language; literal is unaffected", async () => {
    const root = scratchRoot();
    write(root, "src/main.py", "print(1)\n");
    const { loadDefaultAstGrepBackend } = await import("../../../../lib/pi/tools/rewrite-ast.ts");
    const real = await loadDefaultAstGrepBackend();
    assert.ok(real !== null);
    const loadAstBackend = async () => ({
      ...real,
      ensureLanguage: async (grammar: string) => grammar !== "python",
    });
    const resolveWorkspace = async (cwd: string): Promise<WorkspaceResolution> => ({
      status: "resolved",
      workspace: { id: "ws-rewrite-preview", root: realpathSync(cwd) },
    });
    const tool = createRewritePreviewTool({ resolveWorkspace, loadAstBackend: loadAstBackend as never }) as unknown as Registered;
    let message = "";
    try {
      await call(tool, { scope: "src/main.py", pattern: "print($A)", replacement: "write($A)" }, root);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    assert.match(message, /unsupported-language/i, "expected an explicit unsupported-language refusal");
    assert.equal(readFileSync(join(root, "src/main.py"), "utf8"), "print(1)\n");
    const literal = detailsOf(await call(tool, { scope: "src/main.py", oldText: "print", newText: "write" }, root));
    assert.equal(literal.targets.length, 1);
  });
});

describe("rewrite preview: verifier regressions B1-B4 (literal $, MISSING recovery, _ expando, cpp <<)", () => {
  async function previewOf(
    root: string,
    scope: string,
    pattern: string,
    replacement: string,
  ): Promise<RewritePreviewDetails> {
    return detailsOf(await call(harness(root), { scope, pattern, replacement }, root));
  }

  test("B1: literal $ inside python/rust strings and rust macro $x:expr match literally", async () => {
    const root = scratchRoot();
    const cases: ReadonlyArray<readonly [string, string, string, string, string]> = [
      // path, pattern, replacement, source, expected after
      ["src/a.py", 'print("$5")', 'write("$5")', 'print("$5")\n', 'write("$5")\n'],
      ["src/b.py", 'print("$home")', 'write("$home")', 'print("$home")\n', 'write("$home")\n'],
      ["src/c.py", 'print("$")', 'write("$")', 'print("$")\n', 'write("$")\n'],
      ["src/d.py", 'print("$$")', 'write("$$")', 'print("$$")\n', 'write("$$")\n'],
      ["src/e.rs", 'println!("$5")', 'eprintln!("$5")', 'fn main() { println!("$5"); }\n', 'fn main() { eprintln!("$5"); }\n'],
      ["src/f.rs", "macro_rules! $M { ($x:expr) => { $$$B } }", "macro_rules! $M { ($x:expr) => { ($$$B) } }", "macro_rules! m { ($x:expr) => { $x + 1 } }\n", "macro_rules! m { ($x:expr) => { ($x + 1) } }\n"],
    ];
    for (const [path, pattern, replacement, source, expected] of cases) {
      write(root, path, source);
      const details = await previewOf(root, path, pattern, replacement);
      assert.equal(details.targets[0]?.occurrences, 1, `${path} pattern ${pattern}`);
      assert.equal(details.targets[0]?.afterPreview, expected, path);
      assert.equal(readFileSync(join(root, path), "utf8"), source, path);
    }
  });

  test("B1: literal $ in go/c/cpp/csharp/ruby strings and ruby $stdout match literally", async () => {
    const root = scratchRoot();
    const cases: ReadonlyArray<readonly [string, string, string, string, string]> = [
      ["src/a.go", '$F("$5")', 'logCall("$5")', 'package main\nfunc main() { fmt.Println("$5") }\n', 'package main\nfunc main() { logCall("$5") }\n'],
      ["src/b.c", 'printf("$5");', 'puts("$5");', 'int main(void) { printf("$5"); }\n', 'int main(void) { puts("$5"); }\n'],
      ["src/c.cpp", 'printf("$5");', 'puts("$5");', 'int main() { printf("$5"); }\n', 'int main() { puts("$5"); }\n'],
      ["src/d.cs", 'Console.WriteLine("$5")', 'Console.Error.WriteLine("$5")', 'class A { static void Main() { Console.WriteLine("$5"); } }\n', 'class A { static void Main() { Console.Error.WriteLine("$5"); } }\n'],
      ["src/e.rb", 'puts "$1"', 'warn "$1"', 'puts "$1"\n', 'warn "$1"\n'],
      ["src/f.rb", "puts $stdout", "warn $stdout", "puts $stdout\n", "warn $stdout\n"],
    ];
    for (const [path, pattern, replacement, source, expected] of cases) {
      write(root, path, source);
      const details = await previewOf(root, path, pattern, replacement);
      assert.equal(details.targets[0]?.occurrences, 1, `${path} pattern ${pattern}`);
      assert.equal(details.targets[0]?.afterPreview, expected, path);
      assert.equal(readFileSync(join(root, path), "utf8"), source, path);
    }
  });

  test("B3: literal _ identifiers in c/cpp replacements are not unbound captures; real $ captures still bind", async () => {
    const root = scratchRoot();
    write(root, "src/a.c", 'int main(void) { printf("x"); }\n');
    const cDetails = await previewOf(root, "src/a.c", "printf($A);", "puts(_GNU_SOURCE);");
    assert.equal(cDetails.targets[0]?.afterPreview, 'int main(void) { puts(_GNU_SOURCE); }\n');
    write(root, "src/b.cpp", 'int main() { printf("x"); }\n');
    const cppDetails = await previewOf(root, "src/b.cpp", "printf($A);", "puts(_WIN32);");
    assert.equal(cppDetails.targets[0]?.afterPreview, "int main() { puts(_WIN32); }\n");
    write(root, "src/c.c", 'int main(void) { printf("x"); }\n');
    const mixed = await previewOf(root, "src/c.c", "printf($A);", "puts($A); /* _GNU_SOURCE */");
    assert.equal(mixed.targets[0]?.occurrences, 1);
  });

  test("B4: cpp std::cout pattern spans include/exclude the semicolon exactly as written", async () => {
    const root = scratchRoot();
    const source = 'int main() { std::cout << "hi"; }\n';
    write(root, "src/main.cpp", source);
    // Pattern WITH semicolon: span includes it, replacement WITH semicolon -> exactly one.
    const semi = await previewOf(root, "src/main.cpp", "std::cout << $A;", "std::cerr << $A;");
    assert.equal(semi.targets[0]?.occurrences, 1);
    assert.equal(semi.targets[0]?.afterPreview, 'int main() { std::cerr << "hi"; }\n');
    // Pattern WITHOUT semicolon: expression span, source semicolon preserved exactly.
    const bare = await previewOf(root, "src/main.cpp", "std::cout << $A", "std::cerr << $A");
    assert.equal(bare.targets[0]?.occurrences, 1);
    assert.equal(bare.targets[0]?.afterPreview, 'int main() { std::cerr << "hi"; }\n');
    assert.equal(readFileSync(join(root, "src/main.cpp"), "utf8"), source);
  });

  test("B1-residual: python cost $HOME and go fmt.Println($5) literal patterns match exactly", async () => {
    const root = scratchRoot();
    write(root, "src/a.py", 'print("cost $HOME")\nprint("other")\n');
    const py = await previewOf(root, "src/a.py", 'print("cost $HOME")', 'write("cost $HOME")');
    assert.equal(py.targets[0]?.occurrences, 1);
    assert.equal(py.targets[0]?.afterPreview, 'write("cost $HOME")\nprint("other")\n');
    write(root, "src/b.go", 'package main\nfunc main() { fmt.Println("$5") }\n');
    const go = await previewOf(root, "src/b.go", 'fmt.Println("$5")', 'logCall("$5")');
    assert.equal(go.targets[0]?.occurrences, 1);
    assert.equal(go.targets[0]?.afterPreview, 'package main\nfunc main() { logCall("$5") }\n');
    write(root, "src/c.go", 'package main\nfunc main() { fmt.Println("hi") }\n');
    const goCapture = await previewOf(root, "src/c.go", "fmt.Println($A)", "logCall($A)");
    assert.equal(goCapture.targets[0]?.occurrences, 1);
    assert.equal(goCapture.targets[0]?.afterPreview, 'package main\nfunc main() { logCall("hi") }\n');
  });

  test("B2-residual: incomplete ruby def pattern and replacement refuse as malformed; valid ruby method still matches", async () => {
    const root = scratchRoot();
    const source = 'def greet()\n  puts "hi"\nend\n';
    write(root, "src/a.rb", source);
    assert.match(
      await rejection(harness(root), { scope: "src/a.rb", pattern: "def $F()", replacement: "def $F()" }, root),
      /malformed|pattern|replacement/i,
    );
    assert.match(
      await rejection(harness(root), { scope: "src/a.rb", pattern: "def $F()\n  puts $A\nend", replacement: "def $F()" }, root),
      /malformed|replacement/i,
    );
    const valid = await previewOf(root, "src/a.rb", "def $F()\n  puts $A\nend", "def $F()\n  warn $A\nend");
    assert.equal(valid.targets[0]?.occurrences, 1);
    assert.equal(valid.targets[0]?.afterPreview, 'def greet()\n  warn "hi"\nend\n');
    assert.equal(readFileSync(join(root, "src/a.rb"), "utf8"), source);
  });

  test("B2-residual: empty source files are valid no-match siblings, never a MISSING-root abort", async () => {
    const root = scratchRoot();
    for (const name of ["empty.py", "empty.ts", "empty.cpp", "empty.rs", "empty.go", "empty.sh", "empty.lua", "empty.rb", "empty.yaml", "empty.json"]) {
      write(root, `src/${name}`, "");
    }
    write(root, "src/ws.py", "  \n\n");
    write(root, "src/entry.py", "print(1)\n");
    const details = await previewOf(root, "src", "print($A)", "write($A)");
    assert.equal(details.complete, true);
    assert.deepEqual(details.targets.map((t) => t.path), ["src/entry.py"]);
  });

  test("B2: malformed JSON/C/C++/Rust/Ruby/Lua/Java/Python patterns and replacements refuse, bytes unchanged", async () => {
    const root = scratchRoot();
    const cases: ReadonlyArray<readonly [string, string, string, string, RegExp]> = [
      // path, pattern, replacement, source, refusal message
      ["src/a.json", '{"a": $$A}', '{"a": $$A', '{"a":1}\n', /replacement.*malformed|malformed/i],
      ["src/b.json", '{"a": $$A', '{"a": $$A, "b": 2}', '{"a":1}\n', /pattern.*malformed|malformed/i],
      ["src/c.c", "printf($A);", "puts($A;", 'int main(void) { printf("x"); }\n', /replacement.*malformed|malformed/i],
      ["src/d.cpp", "printf($A);", "puts($A;", 'int main() { printf("x"); }\n', /replacement.*malformed|malformed/i],
      ["src/e.rs", "println!($A)", "eprintln!($A;", 'fn main() { println!("x"); }\n', /replacement.*malformed|malformed/i],
      ["src/f.rb", "puts $A", "warn($A", 'puts "x"\n', /replacement.*malformed|malformed/i],
      ["src/g.lua", "print($A)", "warn($A", 'print("x")\n', /replacement.*malformed|malformed/i],
      ["src/h.lua", "print($A", "warn($A)", 'print("x")\n', /pattern.*malformed|malformed/i],
      ["src/i.java", "System.out.println($A", "System.err.println($A)", 'class A { void m() { System.out.println("x"); } }\n', /pattern.*malformed|malformed/i],
      ["src/j.py", "print($A", "write($A)", 'print("x")\n', /pattern.*malformed|malformed/i],
      ["src/k.rb", "puts($A", "warn($A)", 'puts "x"\n', /pattern.*malformed|malformed/i],
      ["src/l.cpp", "printf($A", "puts($A);", 'int main() { printf("x"); }\n', /pattern.*malformed|malformed/i],
    ];
    for (const [path, pattern, replacement, source, message] of cases) {
      write(root, path, source);
      assert.match(
        await rejection(harness(root), { scope: path, pattern, replacement }, root),
        message,
        `${path} pattern ${pattern} replacement ${replacement}`,
      );
      assert.equal(readFileSync(join(root, path), "utf8"), source, path);
    }
  });

  test("B2: a source with MISSING-token recovery (lua unclosed call) refuses as parse error", async () => {
    const root = scratchRoot();
    write(root, "src/broken.lua", 'print("x"\n');
    assert.match(
      await rejection(harness(root), { scope: "src/broken.lua", pattern: "print($A)", replacement: "warn($A)" }, root),
      /parse/i,
    );
    assert.equal(readFileSync(join(root, "src/broken.lua"), "utf8"), 'print("x"\n');
  });

  test("B1-collision: a user capture named like a generated literal guard still binds; the guard stays exact", async () => {
    const root = scratchRoot();
    // The reported collision: the generated guard for `"cost $HOME"` must not reuse the
    // user's $LITGUARD0 capture name (that silently bound both nodes to one meta-variable
    // and matched nothing). The real capture must render the argument, in swapped order.
    write(root, "src/a.py", 'print("cost $HOME", 1)\n');
    const main = await previewOf(root, "src/a.py", 'print("cost $HOME", $LITGUARD0)', "write($LITGUARD0)");
    assert.equal(main.complete, true);
    assert.equal(main.targets[0]?.occurrences, 1);
    assert.equal(main.targets[0]?.afterPreview, "write(1)\n");
    // Near misses: generated-like names that differ from the guard base in one character
    // are ordinary user captures and bind their own arguments.
    const nearMisses: ReadonlyArray<readonly [string, string, string]> = [
      ["$LITGUARD0X", "write(1)\n", 'print("cost $HOME", 1)\n'],
      ["$LITGUARD00", "write(1)\n", 'print("cost $HOME", 1)\n'],
      ["$LITGUARD", "write(1)\n", 'print("cost $HOME", 1)\n'],
      ["$XLITGUARD0", "write(1)\n", 'print("cost $HOME", 1)\n'],
    ];
    for (const [capture, expected, source] of nearMisses) {
      write(root, "src/near.py", source);
      const details = await previewOf(root, "src/near.py", `print("cost $HOME", ${capture})`, `write(${capture})`);
      assert.equal(details.targets[0]?.occurrences, 1, capture);
      assert.equal(details.targets[0]?.afterPreview, expected, capture);
    }
    // Both generated-like names taken at once, plus two literal guards: each real capture
    // binds distinctly (swapped in the replacement) and each guard checks its own string.
    write(root, "src/b.py", 'print("cost $HOME", 1, "tip $PATH", 2)\n');
    const both = await previewOf(
      root,
      "src/b.py",
      'print("cost $HOME", $LITGUARD0, "tip $PATH", $LITGUARD1)',
      "write($LITGUARD1, $LITGUARD0)",
    );
    assert.equal(both.targets[0]?.occurrences, 1);
    assert.equal(both.targets[0]?.afterPreview, "write(2, 1)\n");
    // Guard exactness: a different literal in the guarded string is not a match...
    write(root, "src/c.py", 'print("cost $OTHER", 1)\n');
    const miss = await previewOf(root, "src/c.py", 'print("cost $HOME", $LITGUARD0)', "write($LITGUARD0)");
    assert.equal(miss.complete, true);
    assert.equal(miss.targets.length, 0);
    assert.equal(readFileSync(join(root, "src/c.py"), "utf8"), 'print("cost $OTHER", 1)\n');
    // ...and the internal guard name is never bindable from the replacement side.
    write(root, "src/d.py", 'print("cost $HOME", 1)\n');
    assert.match(
      await rejection(harness(root), { scope: "src/d.py", pattern: 'print("cost $HOME", $A)', replacement: "write($LITGUARD0)" }, root),
      /unbound/i,
    );
    assert.equal(readFileSync(join(root, "src/d.py"), "utf8"), 'print("cost $HOME", 1)\n');
  });

  test("B4-terminator: cpp statement pattern owns its terminator (replacement with or without ';', next-line ';')", async () => {
    const root = scratchRoot();
    write(root, "src/main.cpp", 'int main() { std::cout << "hi"; }\n');
    // Replacement without ';' must not drop the source terminator (invalid C++).
    const noSemi = await previewOf(root, "src/main.cpp", "std::cout << $A;", "std::cerr << $A");
    assert.equal(noSemi.targets[0]?.occurrences, 1);
    assert.equal(noSemi.targets[0]?.afterPreview, 'int main() { std::cerr << "hi"; }\n');
    // Replacement with ';' keeps exactly one.
    const semi = await previewOf(root, "src/main.cpp", "std::cout << $A;", "std::cerr << $A;");
    assert.equal(semi.targets[0]?.occurrences, 1);
    assert.equal(semi.targets[0]?.afterPreview, 'int main() { std::cerr << "hi"; }\n');
    // Terminator on the next line is owned by the statement span, not left behind.
    write(root, "src/next.cpp", 'int main() { std::cout << "hi"\n; }\n');
    const nextLine = await previewOf(root, "src/next.cpp", "std::cout << $A;", "std::cerr << $A;");
    assert.equal(nextLine.targets[0]?.occurrences, 1);
    assert.equal(nextLine.targets[0]?.afterPreview, 'int main() { std::cerr << "hi"; }\n');
    const nextLineBare = await previewOf(root, "src/next.cpp", "std::cout << $A;", "std::cerr << $A");
    assert.equal(nextLineBare.targets[0]?.afterPreview, 'int main() { std::cerr << "hi"; }\n');
    assert.equal(readFileSync(join(root, "src/next.cpp"), "utf8"), 'int main() { std::cout << "hi"\n; }\n');
  });

  test("B4-context: a cpp statement pattern does not match a nested expression; bare patterns still do", async () => {
    const root = scratchRoot();
    const nestedOnly = 'auto &f() { return std::cout << "nested"; }\n';
    write(root, "src/nested.cpp", nestedOnly);
    const nested = await previewOf(root, "src/nested.cpp", "std::cout << $A;", "std::cerr << $A;");
    assert.equal(nested.complete, true);
    assert.equal(nested.targets.length, 0);
    // Mixed file: only the standalone statement matches, with exactly one terminator,
    // for a replacement written with or without its own ';'.
    const mixed = nestedOnly + 'int main() { std::cout << "hi"; }\n';
    write(root, "src/mixed.cpp", mixed);
    const expected = nestedOnly + 'int main() { std::cerr << "hi"; }\n';
    for (const replacement of ["std::cerr << $A;", "std::cerr << $A"]) {
      const details = await previewOf(root, "src/mixed.cpp", "std::cout << $A;", replacement);
      assert.equal(details.targets[0]?.occurrences, 1, replacement);
      assert.equal(details.targets[0]?.afterPreview, expected, replacement);
    }
    // Preserve bare-pattern semantics: without ';' the pattern is a bare expression and
    // still matches inside the return statement, leaving the source ';' in place.
    const bare = await previewOf(root, "src/nested.cpp", "std::cout << $A", "std::cerr << $A");
    assert.equal(bare.targets[0]?.occurrences, 1);
    assert.equal(bare.targets[0]?.afterPreview, 'auto &f() { return std::cerr << "nested"; }\n');
    assert.equal(readFileSync(join(root, "src/mixed.cpp"), "utf8"), mixed);
  });

  test("B4-comments: statement terminator placement is comment/trivia-aware (verifier cases)", async () => {
    const root = scratchRoot();
    const single = 'int main() { std::cout << "hi"; }\n';
    const multi = 'int main() {\n  std::cout << "hi";\n}\n';
    // Verifier case 1: replacement already terminated before a trailing block comment —
    // no extra `;` may be appended after the comment.
    write(root, "src/case1.cpp", single);
    const case1 = await previewOf(root, "src/case1.cpp", "std::cout << $A;", "std::cerr << $A; /* note */");
    assert.equal(case1.targets[0]?.occurrences, 1);
    assert.equal(case1.targets[0]?.afterPreview, 'int main() { std::cerr << "hi"; /* note */ }\n');
    // Verifier case 2: unterminated replacement ending in a line comment — the owned `;`
    // goes immediately after the last code token, before the comment, and the template's
    // trailing newline is preserved exactly (hence the blank line before `}`).
    write(root, "src/case2.cpp", multi);
    const case2 = await previewOf(root, "src/case2.cpp", "std::cout << $A;", "std::cerr << $A // note\n");
    assert.equal(case2.targets[0]?.occurrences, 1);
    assert.equal(case2.targets[0]?.afterPreview, 'int main() {\n  std::cerr << "hi"; // note\n\n}\n');
  });

  test("B4-comments: trailing trivia variants place (or omit) exactly one terminator", async () => {
    const root = scratchRoot();
    const single = 'int main() { std::cout << "hi"; }\n';
    const multi = 'int main() {\n  std::cout << "hi";\n}\n';
    const cases: ReadonlyArray<readonly [string, string, string, string]> = [
      // label, source, replacement, expected afterPreview
      ["block comment, no semi", single, "std::cerr << $A /* note */", 'int main() { std::cerr << "hi"; /* note */ }\n'],
      ["line comment with semi", multi, "std::cerr << $A; // note\n", 'int main() {\n  std::cerr << "hi"; // note\n\n}\n'],
      ["trailing whitespace with semi", single, "std::cerr << $A;   ", 'int main() { std::cerr << "hi";    }\n'],
      ["trailing whitespace, no semi", single, "std::cerr << $A  ", 'int main() { std::cerr << "hi";   }\n'],
      ["multiple block comments with semi", single, "std::cerr << $A; /* one */ /* two */", 'int main() { std::cerr << "hi"; /* one */ /* two */ }\n'],
      ["multiple trailing comments, no semi", multi, "std::cerr << $A /* one */ // two\n", 'int main() {\n  std::cerr << "hi"; /* one */ // two\n\n}\n'],
      ["semicolon inside block comment is not a terminator", single, "std::cerr << $A /* ; */", 'int main() { std::cerr << "hi"; /* ; */ }\n'],
      ["multi-line replacement, semi on its own line", single, "std::cerr << $A\n; /* note */", 'int main() { std::cerr << "hi"\n; /* note */ }\n'],
      ["multi-line replacement, line comment, no semi", multi, "std::cerr\n  << $A // note\n", 'int main() {\n  std::cerr\n  << "hi"; // note\n\n}\n'],
      ["comment markers inside a string are code", single, 'std::cerr << $A << "// x"', 'int main() { std::cerr << "hi" << "// x"; }\n'],
    ];
    for (const [label, source, replacement, expected] of cases) {
      write(root, "src/case.cpp", source);
      const details = await previewOf(root, "src/case.cpp", "std::cout << $A;", replacement);
      assert.equal(details.targets[0]?.occurrences, 1, label);
      assert.equal(details.targets[0]?.afterPreview, expected, label);
      assert.equal(readFileSync(join(root, "src/case.cpp"), "utf8"), source, label);
    }
  });

  test("B4-literals: terminator lands after raw strings (all prefixes) and separated numeric/char literals", async () => {
    const root = scratchRoot();
    const source = 'int main() {\n  std::cout << "hi";\n}\n';
    // label, stream, trailing literal: replacement is `${stream} << $A << ${literal}`
    // with no terminator of its own, so exactly one `;` must land after the literal.
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ["u8R raw with tag, quote/comment markers/newline in body (verifier)", "std::cerr", 'u8R"tag(first " // ;\n/* literal */ second)tag"'],
      ["LR raw with tag, quote/comment markers/newline in body (verifier)", "std::wcerr", 'LR"tag(first " // ;\n/* literal */ second)tag"'],
      ["hex digit separator (verifier)", "std::cerr", "0xAB'CD"],
      ["uR raw, empty delimiter", "std::cerr", 'uR"(x " // ; y)"'],
      ["UR raw, tagged delimiter", "std::cerr", 'UR"dd(body /* ; */ "x)dd"'],
      ["R raw, empty delimiter", "std::cerr", 'R"(body // ; "x)"'],
      ["R raw, tagged delimiter, newline in body", "std::cerr", 'R"tag(raw " // ;\nnext)tag"'],
      ["binary digit separator", "std::cerr", "0b1010'1010"],
      ["decimal digit separators", "std::cerr", "1'000'000"],
      ["octal digit separator", "std::cerr", "0777'777"],
      ["exponent digit separator", "std::cerr", "2.5e1'0"],
      ["hex float with separator in fraction digits", "std::cerr", "0x1'F.8p2"],
      ["char literal semicolon is not a terminator", "std::cerr", "';'"],
      ["char literal escaped quote", "std::cerr", "'\\''"],
      ["string literal full of comment markers", "std::cerr", '"// ; /* x */"'],
    ];
    for (const [label, stream, literal] of cases) {
      write(root, "src/lit.cpp", source);
      const replacement = `${stream} << $A << ${literal}`;
      const expected = `int main() {\n  ${stream} << "hi" << ${literal};\n}\n`;
      const details = await previewOf(root, "src/lit.cpp", "std::cout << $A;", replacement);
      assert.equal(details.targets[0]?.occurrences, 1, label);
      assert.equal(details.targets[0]?.afterPreview, expected, label);
      assert.equal(readFileSync(join(root, "src/lit.cpp"), "utf8"), source, label);
    }
  });
});
