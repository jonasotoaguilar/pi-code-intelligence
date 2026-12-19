import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import {
  applyRewriteFrozenPlan,
  createRewriteFrozenPlan,
  type RewriteApplyAuthorization,
  type RewriteFrozenLiteralPlan,
  type RewriteFrozenPlan,
  type RewriteFrozenTarget,
} from "../../../../lib/pi/tools/rewrite-apply.ts";
import { createRewritePreviewTool, type RewritePreviewDetails } from "../../../../lib/pi/tools/rewrite.ts";
import { createReadSnapshots } from "../../../../lib/context/read-snapshots.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";

/**
 * T2 apply slice (S1-S2, S4): the unregistered frozen-plan apply engine.
 * Synthetic tmp fixtures only; the public surface under test is
 * `applyRewriteFrozenPlan` (and its plan constructor).
 */

const scratch: string[] = [];

function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-rewrite-apply-"));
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

function targetOf(root: string, path: string, occurrences: number): RewriteFrozenTarget {
  const bytes = bytesOf(root, path);
  return { path, contentHash: createHash("sha256").update(bytes).digest("hex"), byteLength: bytes.length, occurrences };
}

function planOf(
  root: string,
  specs: readonly (readonly [string, number])[],
  oldText = "foo",
  newText = "bar",
): RewriteFrozenPlan {
  return createRewriteFrozenPlan({
    workspace: { id: "ws-apply", canonicalRoot: realpathSync(root) },
    targets: specs.map(([path, occurrences]) => targetOf(root, path, occurrences)),
    oldText,
    newText,
  });
}

function authorityFor(root: string, id = "ws-apply"): RewriteApplyAuthorization {
  return { workspace: { id, root: realpathSync(root) } };
}

type PreviewTool = ReturnType<typeof createRewritePreviewTool>;

async function previewDetails(root: string, scope: string, oldText: string, newText: string): Promise<RewritePreviewDetails> {
  const resolveWorkspace = async (cwd: string): Promise<WorkspaceResolution> => ({
    status: "resolved",
    workspace: { id: "ws-apply-bound", root: realpathSync(cwd) },
  });
  const tool = createRewritePreviewTool({ resolveWorkspace }) as unknown as PreviewTool;
  const execute = tool.execute as unknown as (
    id: string,
    params: unknown,
    signal: undefined,
    onUpdate: undefined,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
  const result = await execute("call-1", { scope, oldText, newText }, undefined, undefined, { cwd: root });
  return result["details"] as RewritePreviewDetails;
}

async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    assert.fail("expected rejection");
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe("rewrite apply: a frozen plan applies exactly its previewed set", () => {
  test("two planned files are edited with exact bytes; an unrelated new match is untouched and undiscovered", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo and foo\nFOO stays\n");
    write(root, "src/b.txt", "\uFEFFfoo\r\nfoo\r\n");
    const plan = planOf(root, [["src/a.txt", 2], ["src/b.txt", 2]]);
    // Created after the preview: apply must never discover it.
    write(root, "src/late.txt", "foo late\n");

    const result = await applyRewriteFrozenPlan(plan, authorityFor(root));

    assert.deepEqual(
      result.entries.map((entry) => [entry.path, entry.status, entry.occurrences]),
      [["src/a.txt", "edited", 2], ["src/b.txt", "edited", 2]],
    );
    assert.equal(result.edited, 2);
    assert.equal(result.failed, 0);
    assert.equal(result.notAttempted, 0);
    assert.equal(bytesOf(root, "src/a.txt").toString("utf8"), "bar and bar\nFOO stays\n");
    assert.equal(bytesOf(root, "src/b.txt").toString("utf8"), "\uFEFFbar\r\nbar\r\n");
    assert.equal(bytesOf(root, "src/late.txt").toString("utf8"), "foo late\n");
    assert.match(result.text, /src\/a\.txt/);
    assert.match(result.text, /not atomic|no rollback/i, result.text);
  });

  test("a stale second target refuses the whole plan before the first file is written", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    write(root, "src/b.txt", "foo\n");
    const plan = planOf(root, [["src/a.txt", 1], ["src/b.txt", 1]]);
    write(root, "src/b.txt", "foo changed since preview\n");

    const message = await rejection(applyRewriteFrozenPlan(plan, authorityFor(root)));

    assert.match(message, /stale|changed since/i, message);
    assert.equal(bytesOf(root, "src/a.txt").toString("utf8"), "foo\n");
    assert.equal(bytesOf(root, "src/b.txt").toString("utf8"), "foo changed since preview\n");
  });

  test("unauthorized or wrong-workspace authority refuses before any write", async () => {
    const root = scratchRoot();
    const other = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const plan = planOf(root, [["src/a.txt", 1]]);

    for (const authority of [
      authorityFor(other),
      authorityFor(root, "ws-other"),
      undefined,
      { workspace: { id: "ws-apply" } },
    ] as unknown[]) {
      const message = await rejection(
        applyRewriteFrozenPlan(plan, authority as RewriteApplyAuthorization),
      );
      assert.match(message, /authorization|workspace/i, message);
      assert.equal(bytesOf(root, "src/a.txt").toString("utf8"), "foo\n");
    }
  });

  test("a per-file failure stops the apply: earlier edits stay, later targets are not attempted, no rollback is claimed", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo a\n");
    write(root, "src/b.txt", "foo b\n");
    write(root, "src/c.txt", "foo c\n");
    const plan = planOf(root, [["src/a.txt", 1], ["src/b.txt", 1], ["src/c.txt", 1]]);

    const result = await applyRewriteFrozenPlan(plan, authorityFor(root), {
      beforeWrite(target) {
        if (target.path === "src/b.txt") throw new Error("injected write failure");
      },
    });

    assert.deepEqual(
      result.entries.map((entry) => [entry.path, entry.status]),
      [["src/a.txt", "edited"], ["src/b.txt", "failed"], ["src/c.txt", "notAttempted"]],
    );
    assert.match(result.entries[1]?.error ?? "", /injected write failure/);
    assert.equal(result.edited, 1);
    assert.equal(result.failed, 1);
    assert.equal(result.notAttempted, 1);
    // No rollback claim and no silent undo: the edited file stays edited.
    assert.equal(bytesOf(root, "src/a.txt").toString("utf8"), "bar a\n");
    assert.equal(bytesOf(root, "src/b.txt").toString("utf8"), "foo b\n");
    assert.equal(bytesOf(root, "src/c.txt").toString("utf8"), "foo c\n");
    assert.match(result.text, /no rollback/i, result.text);
    assert.match(result.text, /not atomic/i, result.text);
  });

  test("malformed, duplicate, outside, sensitive and count-mismatched plans refuse before any write", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    write(root, "src/.env.synthetic", "foo secret\n");
    const good = planOf(root, [["src/a.txt", 1]]);
    const first = good.targets[0] as RewriteFrozenTarget;
    const variants: RewriteFrozenPlan[] = [
      { ...good, targets: [...good.targets, ...good.targets] },
      { ...good, targets: [{ ...targetOf(root, "src/a.txt", 1), path: "../outside.txt" }] },
      { ...good, targets: [targetOf(root, "src/.env.synthetic", 1)] },
      { ...good, targets: [{ ...first, occurrences: 99 }] },
      { ...good, targets: [{ ...first, contentHash: "not-a-hash" }] },
      { ...(good as RewriteFrozenLiteralPlan), oldText: "" },
      { ...(good as RewriteFrozenLiteralPlan), oldText: "foo", newText: "foo" },
    ];
    for (const plan of variants) {
      const message = await rejection(applyRewriteFrozenPlan(plan, authorityFor(root)));
      assert.match(message, /rewrite apply:/, message);
      assert.equal(bytesOf(root, "src/a.txt").toString("utf8"), "foo\n");
      assert.equal(bytesOf(root, "src/.env.synthetic").toString("utf8"), "foo secret\n");
    }
  });

  test("a planned path replaced by a symlink refuses in preflight, before any write", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    write(root, "src/b.txt", "foo\n");
    const plan = planOf(root, [["src/a.txt", 1], ["src/b.txt", 1]]);
    rmSync(join(root, "src/b.txt"));
    symlinkSync(join(root, "src/a.txt"), join(root, "src/b.txt"));

    const message = await rejection(applyRewriteFrozenPlan(plan, authorityFor(root)));

    assert.match(message, /symlink|revalidat|ineligible/i, message);
    assert.equal(bytesOf(root, "src/a.txt").toString("utf8"), "foo\n");
  });

  test("a frozen target with a separator-ambiguous or drive/stream spelling refuses before any target IO", async () => {
    const root = scratchRoot();
    // Benign synthetic name: one POSIX entry whose `\\` would be a separator on Windows.
    write(root, "src/win\\name.txt", "foo backslash\n");
    write(root, "src/a.txt", "foo\n");
    const good = planOf(root, [["src/a.txt", 1]]);
    const first = good.targets[0] as RewriteFrozenTarget;
    const variants: RewriteFrozenPlan[] = [
      { ...good, targets: [{ ...targetOf(root, "src/win\\name.txt", 1) }] },
      { ...good, targets: [{ ...first, path: "src/stream:name.txt" }] },
      { ...good, targets: [{ ...first, path: "C:evil.txt" }] },
      { ...good, targets: [{ ...first, path: "src\\\\server\\share.txt" }] },
    ];
    for (const plan of variants) {
      const message = await rejection(applyRewriteFrozenPlan(plan, authorityFor(root)));
      assert.match(message, /rewrite apply:/, message);
      assert.equal(bytesOf(root, "src/win\\name.txt").toString("utf8"), "foo backslash\n");
      assert.equal(bytesOf(root, "src/a.txt").toString("utf8"), "foo\n");
    }
  });

  test("unpaired UTF-16 surrogates refuse before apply; valid paired Unicode is written exactly", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo \u{1F642}\n");
    const good = planOf(root, [["src/a.txt", 1]]);
    for (const plan of [
      { ...good, newText: "bar\uD800" },
      { ...good, oldText: "\uDC00", newText: "bar" },
    ] as RewriteFrozenPlan[]) {
      const message = await rejection(applyRewriteFrozenPlan(plan, authorityFor(root)));
      assert.match(message, /surrogate/i, message);
      assert.equal(bytesOf(root, "src/a.txt").toString("utf8"), "foo \u{1F642}\n");
    }
    const valid = planOf(root, [["src/a.txt", 1]], "\u{1F642}", "bar");
    const result = await applyRewriteFrozenPlan(valid, authorityFor(root));
    assert.equal(result.edited, 1);
    assert.equal(bytesOf(root, "src/a.txt").toString("utf8"), "foo bar\n");
  });

  test("CRLF-spanning matches share one output bound: preview-eligible 1,048,576 chars applies exactly, and actual over-bound still refuses", async () => {
    const root = scratchRoot();
    const replacement = "x".repeat(32);
    write(root, "src/crlf.txt", "a\r\n".repeat(32_768));

    const preview = await previewDetails(root, "src/crlf.txt", "a\n", replacement);
    assert.equal(preview.complete, true);
    assert.equal(preview.targets.length, 1);
    assert.equal(preview.targets[0]?.path, "src/crlf.txt");
    assert.equal(preview.targets[0]?.occurrences, 32_768);
    assert.equal(preview.targets[0]?.transformedLengthChars, 1_048_576);
    assert.equal(preview.targets[0]?.outputExceedsBound, false);

    const plan = planOf(root, [["src/crlf.txt", 32_768]], "a\n", replacement);
    const result = await applyRewriteFrozenPlan(plan, authorityFor(root));
    assert.equal(result.edited, 1);
    assert.equal(bytesOf(root, "src/crlf.txt").equals(Buffer.from(replacement.repeat(32_768), "utf8")), true);

    // One more match is genuinely over the bound (1,048,608 chars): preview flags it and apply refuses without writing.
    write(root, "src/over.txt", "a\r\n".repeat(32_769));
    const overPreview = await previewDetails(root, "src/over.txt", "a\n", replacement);
    assert.equal(overPreview.targets[0]?.outputExceedsBound, true);
    const overPlan = planOf(root, [["src/over.txt", 32_769]], "a\n", replacement);
    const message = await rejection(applyRewriteFrozenPlan(overPlan, authorityFor(root)));
    assert.match(message, /would exceed.*output bound/i, message);
    assert.equal(bytesOf(root, "src/over.txt").toString("utf8"), "a\r\n".repeat(32_769));
  });

  test("a syntax-aware frozen plan re-parses its snapshot, verifies spans, and applies exact bytes", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "log(log(x));\nlog(1, 2);\n");
    write(root, "src/b.tsx", "\uFEFFlog(9);\r\n");
    const astPreview = (async (): Promise<RewritePreviewDetails> => {
      const resolveWorkspace = async (cwd: string): Promise<WorkspaceResolution> => ({
        status: "resolved",
        workspace: { id: "ws-apply-ast", root: realpathSync(cwd) },
      });
      const tool = createRewritePreviewTool({ resolveWorkspace }) as unknown as {
        execute: (id: string, params: unknown, signal: undefined, onUpdate: undefined, ctx: unknown) => Promise<Record<string, unknown>>;
      };
      const result = await tool.execute("call-1", { scope: "src/a.ts", pattern: "log($A)", replacement: "warn($A)" }, undefined, undefined, { cwd: root });
      return result["details"] as RewritePreviewDetails;
    })();
    const details = await astPreview;
    const target = details.targets[0];
    assert.ok(target !== undefined && target.spanSignature !== undefined);
    const plan = createRewriteFrozenPlan({
      workspace: { id: "ws-apply", canonicalRoot: realpathSync(root) },
      targets: [
        {
          path: target.path,
          contentHash: target.snapshot.contentHash,
          byteLength: target.snapshot.byteLength,
          occurrences: target.occurrences,
          spanSignature: target.spanSignature,
        },
      ],
      form: "ast",
      pattern: "log($A)",
      replacement: "warn($A)",
    });
    const result = await applyRewriteFrozenPlan(plan, authorityFor(root));
    assert.equal(result.edited, 1);
    assert.equal(bytesOf(root, "src/a.ts").toString("utf8"), "warn(log(x));\nlog(1, 2);\n");

    // A tampered occurrence count no longer matches the recomputed span signature.
    write(root, "src/a.ts", "log(log(x));\nlog(1, 2);\n");
    const tampered = createRewriteFrozenPlan({
      ...plan,
      targets: [{ ...(plan.targets[0] as RewriteFrozenTarget), occurrences: 2 }],
    });
    const message = await rejection(applyRewriteFrozenPlan(tampered, authorityFor(root)));
    assert.match(message, /changed since the preview|stale/i, message);
    assert.equal(bytesOf(root, "src/a.ts").toString("utf8"), "log(log(x));\nlog(1, 2);\n");
  });

  test("a syntax-aware plan with a missing backend, or mixed literal fields, refuses before any write", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "log(1);\n");
    const bytes = bytesOf(root, "src/a.ts");
    const plan = createRewriteFrozenPlan({
      workspace: { id: "ws-apply", canonicalRoot: realpathSync(root) },
      targets: [
        {
          path: "src/a.ts",
          contentHash: createHash("sha256").update(bytes).digest("hex"),
          byteLength: bytes.length,
          occurrences: 1,
          spanSignature: "0".repeat(64),
        },
      ],
      form: "ast",
      pattern: "log($A)",
      replacement: "warn($A)",
    });
    const backendMessage = await rejection(
      applyRewriteFrozenPlan(plan, authorityFor(root), { loadAstBackend: async () => null }),
    );
    assert.match(backendMessage, /unsupported-backend/i, backendMessage);
    assert.equal(bytesOf(root, "src/a.ts").toString("utf8"), "log(1);\n");

    const mixed = await rejection(
      applyRewriteFrozenPlan({ ...plan, oldText: "log", newText: "warn" } as unknown as RewriteFrozenPlan, authorityFor(root)),
    );
    assert.match(mixed, /rewrite apply:/, mixed);
    assert.equal(bytesOf(root, "src/a.ts").toString("utf8"), "log(1);\n");
  });

  test("an already-aborted signal refuses before any write", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const plan = planOf(root, [["src/a.txt", 1]]);
    const controller = new AbortController();
    controller.abort();

    const message = await rejection(
      applyRewriteFrozenPlan(plan, authorityFor(root), { signal: controller.signal }),
    );

    assert.match(message, /aborted/i, message);
    assert.equal(bytesOf(root, "src/a.txt").toString("utf8"), "foo\n");
  });

  test("an over-bound syntax-aware plan refuses in preflight before any write (huge replacements counted arithmetically)", async () => {
    const root = scratchRoot();
    const content = "log(1);\n".repeat(4_000);
    write(root, "src/big.ts", content);
    const bytes = bytesOf(root, "src/big.ts");
    const plan = createRewriteFrozenPlan({
      workspace: { id: "ws-apply", canonicalRoot: realpathSync(root) },
      targets: [
        {
          path: "src/big.ts",
          contentHash: createHash("sha256").update(bytes).digest("hex"),
          byteLength: bytes.length,
          occurrences: 4_000,
          spanSignature: "0".repeat(64),
        },
      ],
      form: "ast",
      pattern: "log($A)",
      replacement: `warn($A, "${"y".repeat(60_000)}")`,
    });
    const message = await rejection(applyRewriteFrozenPlan(plan, authorityFor(root)));
    assert.match(message, /output bound|exceed/i, message);
    assert.equal(bytesOf(root, "src/big.ts").toString("utf8"), content);
  });

  test("a syntax-aware plan for a dynamic grammar (python, BOM+CRLF) re-parses, verifies spans, and applies exact bytes", async () => {
    const root = scratchRoot();
    const content = '\uFEFFprint("é😀")\r\n# print(2)\r\n';
    write(root, "src/main.py", Buffer.from(content, "utf8"));
    const resolveWorkspace = async (cwd: string): Promise<WorkspaceResolution> => ({
      status: "resolved",
      workspace: { id: "ws-apply-ast", root: realpathSync(cwd) },
    });
    const tool = createRewritePreviewTool({ resolveWorkspace }) as unknown as {
      execute: (id: string, params: unknown, signal: undefined, onUpdate: undefined, ctx: unknown) => Promise<Record<string, unknown>>;
    };
    const result = await tool.execute("call-1", { scope: "src/main.py", pattern: "print($A)", replacement: "write($A)" }, undefined, undefined, { cwd: root });
    const details = result["details"] as RewritePreviewDetails;
    const target = details.targets[0];
    assert.ok(target !== undefined && target.spanSignature !== undefined);
    const plan = createRewriteFrozenPlan({
      workspace: { id: "ws-apply", canonicalRoot: realpathSync(root) },
      targets: [
        {
          path: target.path,
          contentHash: target.snapshot.contentHash,
          byteLength: target.snapshot.byteLength,
          occurrences: target.occurrences,
          spanSignature: target.spanSignature,
        },
      ],
      form: "ast",
      pattern: "print($A)",
      replacement: "write($A)",
    });
    const applied = await applyRewriteFrozenPlan(plan, authorityFor(root));
    assert.equal(applied.edited, 1);
    assert.equal(bytesOf(root, "src/main.py").toString("utf8"), content.replace('print("é😀")', 'write("é😀")'));
  });

  test("a syntax-aware plan whose dynamic grammar is reported missing refuses unsupported-language before any write", async () => {
    const root = scratchRoot();
    write(root, "src/main.py", "print(1)\n");
    const bytes = bytesOf(root, "src/main.py");
    const plan = createRewriteFrozenPlan({
      workspace: { id: "ws-apply", canonicalRoot: realpathSync(root) },
      targets: [
        {
          path: "src/main.py",
          contentHash: createHash("sha256").update(bytes).digest("hex"),
          byteLength: bytes.length,
          occurrences: 1,
          spanSignature: "0".repeat(64),
        },
      ],
      form: "ast",
      pattern: "print($A)",
      replacement: "write($A)",
    });
    const { loadDefaultAstGrepBackend } = await import("../../../../lib/pi/tools/rewrite-ast.ts");
    const real = await loadDefaultAstGrepBackend();
    assert.ok(real !== null);
    const message = await rejection(
      applyRewriteFrozenPlan(plan, authorityFor(root), {
        loadAstBackend: async () => ({ ...real, ensureLanguage: async () => false }),
      }),
    );
    assert.match(message, /unsupported-language/i, message);
    assert.equal(bytesOf(root, "src/main.py").toString("utf8"), "print(1)\n");
  });
});

describe("rewrite apply refreshes read snapshots (T1): final bytes recorded, no new refusal", () => {
  test("after a successful applied write the snapshot hashes the final bytes", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo and foo\n");
    const plan = planOf(root, [["src/a.txt", 2]]);
    const snapshots = createReadSnapshots();
    // A deliberately stale prior snapshot must not refuse the rewrite (it hash-checks its own frozen plan).
    snapshots.record(join(realpathSync(root), "src/a.txt"), Buffer.from("unrelated prior bytes"));
    const result = await applyRewriteFrozenPlan(plan, authorityFor(root), { snapshots });
    assert.equal(result.edited, 1);
    assert.equal(bytesOf(root, "src/a.txt").toString("utf8"), "bar and bar\n");
    const finalHash = createHash("sha256").update(bytesOf(root, "src/a.txt")).digest("hex");
    assert.equal(snapshots.lookup(join(realpathSync(root), "src/a.txt")), finalHash);
    assert.equal(snapshots.isStale(join(realpathSync(root), "src/a.txt"), bytesOf(root, "src/a.txt")), false);
  });

  test("without a snapshots option the apply is unchanged", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo foo\n");
    const plan = planOf(root, [["src/a.txt", 2]]);
    const result = await applyRewriteFrozenPlan(plan, authorityFor(root));
    assert.equal(result.edited, 1);
    assert.equal(/[0-9a-f]{64}/.test(result.text), false);
  });
});
