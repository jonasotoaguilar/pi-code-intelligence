import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import Value from "typebox/value";

import type { WorkspaceIdentity } from "../../../../contracts/workspace.ts";
import {
  createRewriteTool,
  RewriteToolOutputSchema,
  type RewriteToolDeps,
  type RewriteToolHandle,
  type RewriteToolOutput,
} from "../../../../lib/pi/tools/rewrite-tool.ts";

/**
 * T2 façade slice (S1-S2, S4): the unregistered typed `rewrite` tool.
 * Synthetic tmp fixtures only; the public surface under test is the tool's `execute`.
 */

const scratch: string[] = [];

function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-rewrite-tool-"));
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

function textOf(root: string, relativePath: string): string {
  return readFileSync(join(root, relativePath), "utf8");
}

function workspaceOf(root: string, id = "ws-rewrite-tool"): WorkspaceIdentity {
  return { id, root: realpathSync(root) };
}

interface Deferred {
  readonly promise: Promise<void>;
  readonly release: () => void;
}

function deferred(): Deferred {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

type ExecuteResult = Record<string, unknown>;

async function execute(
  handle: RewriteToolHandle,
  params: unknown,
  root: string,
  signal?: AbortSignal,
): Promise<ExecuteResult> {
  return (await handle.definition.execute(
    "call-1",
    params as never,
    signal,
    undefined,
    { cwd: root } as never,
  )) as unknown as ExecuteResult;
}

function structured(result: ExecuteResult): RewriteToolOutput {
  const value = result["structuredContent"];
  assert.equal(Value.Check(RewriteToolOutputSchema, value), true, JSON.stringify(value));
  return value as RewriteToolOutput;
}

function text(result: ExecuteResult): string {
  const content = result["content"];
  assert.ok(Array.isArray(content), "the result carries content blocks");
  return (content as Array<{ text?: string }>).map((block) => block.text ?? "").join("\n");
}

function assertNoLeaks(result: ExecuteResult, root: string): void {
  const structuredJson = JSON.stringify(result["structuredContent"] ?? {});
  const shown = text(result);
  for (const secret of [realpathSync(root), "contentHash", "snapshot", "canonicalRoot", '"plan"']) {
    assert.equal(structuredJson.includes(secret), false, `structuredContent leaks ${secret}`);
    assert.equal(shown.includes(realpathSync(root)), false, `text leaks the canonical root`);
  }
}

function harness(root: string, deps: Partial<RewriteToolDeps> = {}): RewriteToolHandle {
  return createRewriteTool({
    activeWorkspace: async () => workspaceOf(root),
    ...deps,
  });
}

describe("rewrite tool: preview then apply through one plan reference", () => {
  test("an authorized two-file preview issues an opaque planRef, writes nothing, and apply edits the exact previewed bytes", async () => {
    const root = scratchRoot();
    write(root, "src/alpha.txt", "foo and foo\nFOO stays\n");
    write(root, "src/nested/beta.txt", "\uFEFFfoo\r\nfoo\r\n");
    write(root, "src/nomatch.txt", "nothing here\n");
    write(root, "src/late-note.txt", "placeholder\n");
    const handle = harness(root);

    const previewResult = await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root);
    const preview = structured(previewResult);
    assert.equal(preview.outcome, "preview");
    assert.equal(previewResult["isError"], undefined);
    if (preview.outcome !== "preview") assert.fail("expected a preview outcome");
    assert.match(preview.planRef ?? "", /^[0-9a-f-]{36}$/);
    assert.equal(preview.complete, true);
    assert.deepEqual(
      preview.targets.map((target) => [target.path, target.occurrences]),
      [
        ["src/alpha.txt", 2],
        ["src/nested/beta.txt", 2],
      ],
    );
    assert.equal(preview.targets[0]?.afterPreview, "bar and bar\nFOO stays\n");
    assert.equal(preview.targets[1]?.afterPreview, "\uFEFFbar\r\nbar\r\n");
    assert.match(text(previewResult), /no files were changed/);
    assert.ok(text(previewResult).includes(preview.planRef ?? ""), "the text carries the planRef for the next call");
    assertNoLeaks(previewResult, root);
    // Preview wrote nothing.
    assert.equal(textOf(root, "src/alpha.txt"), "foo and foo\nFOO stays\n");
    assert.equal(textOf(root, "src/nested/beta.txt"), "\uFEFFfoo\r\nfoo\r\n");

    // A match appearing after the preview is never discovered by apply.
    write(root, "src/late-note.txt", "foo late\n");
    const appliedResult = await execute(handle, { planRef: preview.planRef }, root);
    const applied = structured(appliedResult);
    assert.equal(appliedResult["isError"], undefined);
    assert.equal(applied.outcome, "applied");
    if (applied.outcome !== "applied") assert.fail("expected an applied outcome");
    assert.deepEqual(
      applied.files.map((file) => [file.path, file.status, file.occurrences]),
      [
        ["src/alpha.txt", "edited", 2],
        ["src/nested/beta.txt", "edited", 2],
      ],
    );
    assert.equal(applied.edited, 2);
    assert.equal(applied.failed, 0);
    assert.equal(applied.notAttempted, 0);
    assert.equal(textOf(root, "src/alpha.txt"), "bar and bar\nFOO stays\n");
    assert.equal(textOf(root, "src/nested/beta.txt"), "\uFEFFbar\r\nbar\r\n");
    assert.equal(textOf(root, "src/late-note.txt"), "foo late\n");
    assertNoLeaks(appliedResult, root);
  });
});

describe("rewrite tool: a preview that cannot be applied issues no plan", () => {
  test("incomplete coverage, no matches and oversized transformed targets issue no planRef and write nothing", async () => {
    const root = scratchRoot();
    write(root, "src/keep.txt", "foo\n");
    write(root, "src/bad.synthetic.txt", Buffer.concat([Buffer.from("foo "), Buffer.from([0xff]), Buffer.from("\n")]));
    const handle = harness(root);

    const incompleteResult = await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root);
    const incomplete = structured(incompleteResult);
    assert.equal(incomplete.outcome, "preview");
    if (incomplete.outcome !== "preview") assert.fail("expected a preview outcome");
    assert.equal(incomplete.complete, false);
    assert.equal(incomplete.coverageIncomplete, true);
    assert.equal(incomplete.planRef, undefined);
    assert.match(text(incompleteResult), /no plan/i);
    assert.equal(textOf(root, "src/keep.txt"), "foo\n");

    const noMatches = structured(await execute(handle, { scope: "src/nomatch", oldText: "foo", newText: "bar" }, root));
    // A missing scope is a typed error rather than a plan; either way no ref exists to apply.
    assert.equal(noMatches.outcome, "error");

    write(root, "src-many/many.txt", "a".repeat(3_000));
    const oversizedResult = await execute(
      handle,
      { scope: "src-many", oldText: "a", newText: "b".repeat(500) },
      root,
    );
    const oversized = structured(oversizedResult);
    assert.equal(oversized.outcome, "preview");
    if (oversized.outcome !== "preview") assert.fail("expected a preview outcome");
    assert.equal(oversized.targets[0]?.outputExceedsBound, true);
    assert.equal(oversized.planRef, undefined);
    assert.match(text(oversizedResult), /no plan/i);
    assert.equal(textOf(root, "src-many/many.txt"), "a".repeat(3_000));
  });

  test("a new preview replaces the previous plan, even when the new preview issues none", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const handle = harness(root);
    const first = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (first.outcome !== "preview" || first.planRef === undefined) assert.fail("expected a planRef");
    const firstRef = first.planRef;

    write(root, "src/bad.synthetic.txt", Buffer.concat([Buffer.from("foo "), Buffer.from([0xff])]));
    const second = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    assert.equal(second.outcome, "preview");
    if (second.outcome === "preview") assert.equal(second.planRef, undefined);

    const stale = structured(await execute(handle, { planRef: firstRef }, root));
    assert.equal(stale.outcome, "denied");
    assert.equal(textOf(root, "src/a.txt"), "foo\n");
  });

  test("clearing during a preview resolution invalidates that preview's plan", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const gate = deferred();
    let calls = 0;
    const handle = harness(root, {
      activeWorkspace: async () => {
        calls += 1;
        if (calls === 1) await gate.promise;
        return workspaceOf(root);
      },
    });

    const racing = execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root);
    handle.clearPendingPlan();
    gate.release();
    const raced = structured(await racing);
    assert.equal(raced.outcome, "preview");
    if (raced.outcome === "preview") assert.equal(raced.planRef, undefined);
    assert.equal(textOf(root, "src/a.txt"), "foo\n");
  });

  test("a newer preview finishing first is not overwritten by an earlier preview resolving later", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const gate = deferred();
    let calls = 0;
    const handle = harness(root, {
      activeWorkspace: async () => {
        calls += 1;
        if (calls === 1) await gate.promise;
        return workspaceOf(root);
      },
    });

    const earlier = execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root);
    const newer = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "baz" }, root));
    if (newer.outcome !== "preview" || newer.planRef === undefined) assert.fail("expected the newer preview to issue a planRef");
    const newerRef = newer.planRef;
    gate.release();

    const raced = structured(await earlier);
    assert.equal(raced.outcome, "preview");
    if (raced.outcome === "preview") assert.equal(raced.planRef, undefined);

    const applied = structured(await execute(handle, { planRef: newerRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/a.txt"), "baz\n");
  });
});

describe("rewrite tool: plan consumption is synchronous and single-use", () => {
  test("unknown, consumed and cleared planRefs are denied without writing", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const handle = harness(root);

    const unknownResult = await execute(handle, { planRef: "00000000-0000-4000-8000-000000000000" }, root);
    assert.equal(structured(unknownResult).outcome, "denied");
    assert.equal(unknownResult["isError"], true);
    assert.equal(textOf(root, "src/a.txt"), "foo\n");

    const preview = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    handle.clearPendingPlan();
    const cleared = structured(await execute(handle, { planRef: preview.planRef }, root));
    assert.equal(cleared.outcome, "denied");
    assert.equal(textOf(root, "src/a.txt"), "foo\n");

    const again = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (again.outcome !== "preview" || again.planRef === undefined) assert.fail("expected a planRef");
    const applied = structured(await execute(handle, { planRef: again.planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/a.txt"), "bar\n");
    const consumed = structured(await execute(handle, { planRef: again.planRef }, root));
    assert.equal(consumed.outcome, "denied");
    assert.equal(textOf(root, "src/a.txt"), "bar\n");
  });

  test("a concurrent second apply of the same planRef is rejected while the first is still revalidating", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const gate = deferred();
    let blockNext = false;
    const handle = harness(root, {
      activeWorkspace: async () => {
        if (blockNext) {
          blockNext = false;
          await gate.promise;
        }
        return workspaceOf(root);
      },
    });
    const preview = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");

    blockNext = true;
    const first = execute(handle, { planRef: preview.planRef }, root);
    const secondResult = await execute(handle, { planRef: preview.planRef }, root);
    assert.equal(structured(secondResult).outcome, "denied");
    assert.equal(textOf(root, "src/a.txt"), "foo\n");
    gate.release();
    const applied = structured(await first);
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/a.txt"), "bar\n");
  });

  test("apply under a different active workspace is denied and the plan stays consumed", async () => {
    const root = scratchRoot();
    const other = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    let current = root;
    let currentId = "ws-rewrite-tool";
    const handle = harness(root, {
      activeWorkspace: async () => workspaceOf(current, currentId),
    });
    const preview = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");

    current = other;
    currentId = "ws-other";
    const denied = structured(await execute(handle, { planRef: preview.planRef }, root));
    assert.equal(denied.outcome, "denied");
    assert.equal(textOf(root, "src/a.txt"), "foo\n");

    current = root;
    currentId = "ws-rewrite-tool";
    const retry = structured(await execute(handle, { planRef: preview.planRef }, root));
    assert.equal(retry.outcome, "denied");
    assert.equal(textOf(root, "src/a.txt"), "foo\n");
  });
});

describe("rewrite tool: admission fails closed", () => {
  test("no active workspace, or a throwing resolver, denies preview and apply", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");

    const absent = harness(root, { activeWorkspace: async () => undefined });
    const absentResult = await execute(absent, { scope: "src", oldText: "foo", newText: "bar" }, root);
    assert.equal(structured(absentResult).outcome, "denied");
    assert.equal(absentResult["isError"], true);
    assertNoLeaks(absentResult, root);

    const throwing = harness(root, {
      activeWorkspace: async () => {
        throw new Error(`boom in ${realpathSync(root)}`);
      },
    });
    const throwingResult = await execute(throwing, { scope: "src", oldText: "foo", newText: "bar" }, root);
    assert.equal(structured(throwingResult).outcome, "denied");
    assertNoLeaks(throwingResult, root);
    assert.equal(textOf(root, "src/a.txt"), "foo\n");
  });
});

describe("rewrite tool: incompatible input forms are typed errors and change nothing", () => {
  test("scope/literal fields beside planRef, a raw plan, and empty forms are errors; the pending plan survives", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const handle = harness(root);
    const preview = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    const planRef = preview.planRef;

    for (const params of [
      { planRef, scope: "src" },
      { planRef, oldText: "foo", newText: "bar" },
      { planRef, scope: "src", oldText: "foo", newText: "bar" },
      { plan: { workspace: { id: "x", canonicalRoot: root }, targets: [], oldText: "foo", newText: "bar" } },
      { planRef: { workspace: { id: "x" } } },
      { planRef: 42 },
      {},
      { scope: "src" },
      { oldText: "foo", newText: "bar" },
    ]) {
      const result = await execute(handle, params, root);
      const outcome = structured(result);
      assert.equal(outcome.outcome, "error", JSON.stringify(params));
      assert.equal(result["isError"], true, JSON.stringify(params));
      assert.equal(textOf(root, "src/a.txt"), "foo\n", JSON.stringify(params));
    }

    // Rejected forms consumed nothing: the previewed plan still applies exactly once.
    const applied = structured(await execute(handle, { planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/a.txt"), "bar\n");
  });

  test("a stale target after preview is a typed error before any write", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    write(root, "src/b.txt", "foo\n");
    const handle = harness(root);
    const preview = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");

    write(root, "src/b.txt", "foo changed since preview\n");
    const result = await execute(handle, { planRef: preview.planRef }, root);
    const outcome = structured(result);
    assert.equal(outcome.outcome, "error");
    assert.equal(result["isError"], true);
    assert.equal(textOf(root, "src/a.txt"), "foo\n");
    assert.equal(textOf(root, "src/b.txt"), "foo changed since preview\n");
  });

  test("a partial execution is an error carrying honest edited/failed/notAttempted files and no rollback claim", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo a\n");
    write(root, "src/b.txt", "foo b\n");
    write(root, "src/c.txt", "foo c\n");
    const handle = harness(root, {
      beforeWrite(target) {
        if (target.path === "src/b.txt") throw new Error("injected write failure");
      },
    });
    const preview = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");

    const result = await execute(handle, { planRef: preview.planRef }, root);
    const outcome = structured(result);
    assert.equal(outcome.outcome, "error");
    assert.equal(result["isError"], true);
    if (outcome.outcome !== "error") assert.fail("expected an error outcome");
    assert.deepEqual(
      (outcome.files ?? []).map((file) => [file.path, file.status]),
      [
        ["src/a.txt", "edited"],
        ["src/b.txt", "failed"],
        ["src/c.txt", "notAttempted"],
      ],
    );
    assert.equal(outcome.edited, 1);
    assert.equal(outcome.failed, 1);
    assert.equal(outcome.notAttempted, 1);
    assert.match(text(result), /not atomic/i);
    assert.match(text(result), /no rollback/i);
    assert.equal(textOf(root, "src/a.txt"), "bar a\n");
    assert.equal(textOf(root, "src/b.txt"), "foo b\n");
    assert.equal(textOf(root, "src/c.txt"), "foo c\n");
    assertNoLeaks(result, root);
  });
});

describe("rewrite tool: session clear cancels an apply already awaiting authorization", () => {
  test("clearing while the apply awaits the active workspace refuses it with no writes, even when the same workspace later returns", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const gate = deferred();
    let blockNext = false;
    const handle = harness(root, {
      activeWorkspace: async () => {
        if (blockNext) {
          blockNext = false;
          await gate.promise;
        }
        return workspaceOf(root);
      },
    });
    const preview = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");

    blockNext = true;
    const applying = execute(handle, { planRef: preview.planRef }, root);
    handle.clearPendingPlan();
    gate.release();
    const refusedResult = await applying;
    const refused = structured(refusedResult);
    assert.equal(refused.outcome, "denied");
    assert.equal(refusedResult["isError"], true);
    if (refused.outcome === "denied") assert.match(refused.message, /clear|session/i);
    assert.equal(textOf(root, "src/a.txt"), "foo\n");
    assertNoLeaks(refusedResult, root);

    // The lifecycle rotated on clear: a fresh preview in the new session still applies.
    const again = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (again.outcome !== "preview" || again.planRef === undefined) assert.fail("expected a planRef");
    const applied = structured(await execute(handle, { planRef: again.planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/a.txt"), "bar\n");
  });

  test("aborting the host signal while the apply awaits authorization still refuses it before any write", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const gate = deferred();
    let blockNext = false;
    const handle = harness(root, {
      activeWorkspace: async () => {
        if (blockNext) {
          blockNext = false;
          await gate.promise;
        }
        return workspaceOf(root);
      },
    });
    const preview = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");

    const controller = new AbortController();
    blockNext = true;
    const applying = execute(handle, { planRef: preview.planRef }, root, controller.signal);
    controller.abort();
    gate.release();
    const refused = structured(await applying);
    assert.equal(refused.outcome, "error");
    if (refused.outcome === "error") assert.match(refused.message, /aborted/i);
    assert.equal(textOf(root, "src/a.txt"), "foo\n");
  });

  test("clearing after a real committed edit reports that edit and refuses the rest, with no rollback", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo a\n");
    write(root, "src/b.txt", "foo b\n");
    write(root, "src/c.txt", "foo c\n");
    const holder: { handle?: RewriteToolHandle } = {};
    const handle = harness(root, {
      beforeWrite(target) {
        if (target.path === "src/b.txt") holder.handle?.clearPendingPlan();
      },
    });
    holder.handle = handle;
    const preview = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");

    const result = await execute(handle, { planRef: preview.planRef }, root);
    const outcome = structured(result);
    assert.equal(outcome.outcome, "error");
    assert.equal(result["isError"], true);
    if (outcome.outcome !== "error") assert.fail("expected an error outcome");
    assert.deepEqual(
      (outcome.files ?? []).map((file) => [file.path, file.status]),
      [
        ["src/a.txt", "edited"],
        ["src/b.txt", "failed"],
        ["src/c.txt", "notAttempted"],
      ],
    );
    assert.equal(outcome.edited, 1);
    assert.equal(outcome.failed, 1);
    assert.equal(outcome.notAttempted, 1);
    assert.match(text(result), /no rollback/i);
    assert.equal(textOf(root, "src/a.txt"), "bar a\n");
    assert.equal(textOf(root, "src/b.txt"), "foo b\n");
    assert.equal(textOf(root, "src/c.txt"), "foo c\n");
  });

  test("the host ctx cwd is passed to activeWorkspace for preview and apply; an absent cwd passes undefined", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const seen: (string | undefined)[] = [];
    const handle = harness(root, {
      activeWorkspace: async (cwd) => {
        seen.push(cwd);
        return workspaceOf(root);
      },
    });
    const preview = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    const applied = structured(await execute(handle, { planRef: preview.planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.deepEqual(seen, [root, root]);

    const withoutCtx = (await handle.definition.execute(
      "call-2",
      { scope: "src", oldText: "bar", newText: "foo" } as never,
      undefined,
      undefined,
      {} as never,
    )) as unknown as ExecuteResult;
    assert.equal(structured(withoutCtx).outcome, "preview");
    assert.deepEqual(seen, [root, root, undefined]);
  });
});

describe("rewrite tool: declarations", () => {
  test("the definition is named rewrite, carries the output schema, and does not accept a plan field", () => {
    const root = scratchRoot();
    const handle = harness(root);
    assert.equal(handle.definition.name, "rewrite");
    assert.equal(handle.definition.outputSchema, RewriteToolOutputSchema);
    assert.equal(typeof handle.clearPendingPlan, "function");
    const properties = (handle.definition.parameters as { properties?: Record<string, unknown> }).properties ?? {};
    assert.deepEqual(Object.keys(properties).sort(), ["newText", "oldText", "planRef", "scope"]);
  });
});
