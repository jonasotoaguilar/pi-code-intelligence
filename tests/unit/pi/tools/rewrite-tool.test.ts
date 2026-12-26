import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import Value from "typebox/value";

import { createReadSnapshots } from "../../../../lib/context/read-snapshots.ts";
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
    assert.deepEqual(Object.keys(properties).sort(), ["newText", "oldText", "pattern", "planRef", "replacement", "scope"]);
  });

  test("the description carries literal, syntax-aware and apply-only examples (T2)", () => {
    const handle = harness(scratchRoot());
    const description = handle.definition.description;
    for (const example of [
      'rewrite({scope:"src",oldText:"foo",newText:"bar"})',
      'rewrite({scope:"src",pattern:"console.log($A)",replacement:"logger.log($A)"})',
      "rewrite({planRef})",
      "PHP/Vue syntax-aware is unsupported",
    ]) {
      assert.ok(description.includes(example), `description carries: ${example}`);
    }
    assert.ok(Buffer.byteLength(description, "utf8") <= 1600, "description stays inside the 1600-byte budget");
    assert.match(description, /python\/sed/);
    assert.match(description, /edit/);
    assert.match(String(handle.definition.promptSnippet ?? ""), /rewrite/);
    assert.deepEqual(handle.definition.promptGuidelines, [
      "One/few known files: use edit({path,edits:[...]}); many/unknown files: rewrite.",
    ]);
    const contract = readFileSync(new URL("../../../../contracts/TOOL_CONTRACTS.md", import.meta.url), "utf8");
    assert.ok(contract.includes("One/few known files: use edit({path,edits:[...]}); many/unknown files: rewrite."), "the contract quotes the shipped rewrite guideline");
  });
});

describe("rewrite tool: compact preview text", () => {
  test("model-visible preview text is a compact target summary while structured details keep excerpts", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo foo\n");
    const handle = harness(root);
    const result = await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root);
    const previewText = text(result);
    assert.match(previewText, /rewrite preview: 1 target\(s\), 2 occurrence\(s\)/);
    assert.match(previewText, /- src\/a\.txt: 2 occurrence\(s\)/);
    assert.doesNotMatch(previewText, /foo foo/, "preview text stays compact and does not dump before/after bodies");
    const preview = structured(result);
    assert.equal(preview.outcome, "preview");
    if (preview.outcome !== "preview") assert.fail("expected preview");
    assert.equal(preview.targets[0]?.beforePreview, "foo foo\n");
    assert.equal(preview.targets[0]?.afterPreview, "bar bar\n");
    assert.ok(preview.planRef !== undefined);
    assert.ok(previewText.includes(preview.planRef));
  });
});

describe("rewrite tool: syntax-aware preview and apply (T3, S2-S3)", () => {
  test("matches real calls only, ignores comments and strings, writes nothing on preview, applies exact bytes", async () => {
    const root = scratchRoot();
    const source = "log(foo);\n// log(bar)\nconst s = \"log(baz)\";\nlog(42);\n";
    write(root, "src/a.ts", source);
    const handle = harness(root);

    const previewResult = await execute(handle, { scope: "src", pattern: "log($A)", replacement: "warn($A)" }, root);
    const preview = structured(previewResult);
    assert.equal(preview.outcome, "preview");
    if (preview.outcome !== "preview") assert.fail("expected a preview outcome");
    assert.equal(preview.mode, "ast");
    assert.ok(preview.planRef !== undefined);
    assert.equal(preview.complete, true);
    assert.deepEqual(preview.targets.map((t) => [t.path, t.occurrences]), [["src/a.ts", 2]]);
    assert.equal(preview.targets[0]?.afterPreview, "warn(foo);\n// log(bar)\nconst s = \"log(baz)\";\nwarn(42);\n");
    assert.equal(textOf(root, "src/a.ts"), source);

    const applied = structured(await execute(handle, { planRef: preview.planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/a.ts"), "warn(foo);\n// log(bar)\nconst s = \"log(baz)\";\nwarn(42);\n");
    assertNoLeaks(previewResult, root);
  });

  test("unicode before a match keeps exact offsets and bytes through preview and apply", async () => {
    const root = scratchRoot();
    write(root, "src/u.ts", "const e = \"\u{1F600}\";\nlog(1);\n");
    write(root, "src/u.tsx", "// \u{1F600}\u{1F600}\nlog(2);\n");
    const handle = harness(root);
    const preview = structured(await execute(handle, { scope: "src", pattern: "log($A)", replacement: "warn($A)" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    assert.deepEqual(preview.targets.map((t) => t.afterPreview), [
      "const e = \"\u{1F600}\";\nwarn(1);\n",
      "// \u{1F600}\u{1F600}\nwarn(2);\n",
    ]);
    const applied = structured(await execute(handle, { planRef: preview.planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/u.ts"), "const e = \"\u{1F600}\";\nwarn(1);\n");
    assert.equal(textOf(root, "src/u.tsx"), "// \u{1F600}\u{1F600}\nwarn(2);\n");
  });

  test("nested matches keep the outermost, report the skipped count, and $$$ preserves separators", async () => {
    const root = scratchRoot();
    write(root, "src/n.ts", "log(log(x));\nlog(1, 2, 3);\n");
    const handle = harness(root);
    const nested = structured(await execute(handle, { scope: "src/n.ts", pattern: "log($A)", replacement: "warn($A)" }, root));
    if (nested.outcome !== "preview") assert.fail("expected a preview");
    assert.equal(nested.targets[0]?.occurrences, 1);
    assert.equal(nested.targets[0]?.skippedNestedMatches, 1);
    assert.equal(nested.targets[0]?.afterPreview, "warn(log(x));\nlog(1, 2, 3);\n");

    const multi = structured(await execute(handle, { scope: "src/n.ts", pattern: "log($A, $$$REST)", replacement: "wrap($A, $$$REST)" }, root));
    if (multi.outcome !== "preview" || multi.planRef === undefined) assert.fail("expected a planRef");
    assert.equal(multi.targets[0]?.afterPreview, "log(log(x));\nwrap(1, 2, 3);\n");
    const applied = structured(await execute(handle, { planRef: multi.planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/n.ts"), "log(log(x));\nwrap(1, 2, 3);\n");
  });

  test("BOM and CRLF are preserved exactly; untouched lines keep their endings", async () => {
    const root = scratchRoot();
    write(root, "src/c.ts", "\uFEFFlog(1);\r\nkeep();\r\n");
    const handle = harness(root);
    const preview = structured(await execute(handle, { scope: "src", pattern: "log($A)", replacement: "warn($A)" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    assert.equal(preview.targets[0]?.afterPreview, "\uFEFFwarn(1);\r\nkeep();\r\n");
    const applied = structured(await execute(handle, { planRef: preview.planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(readFileSync(join(root, "src/c.ts"), "utf8"), "\uFEFFwarn(1);\r\nkeep();\r\n");
  });

  test("a deep first match anchors the preview sample at the AST change and writes nothing", async () => {
    const root = scratchRoot();
    const content = `const pad = "${"x".repeat(500)}";\nlog(1);\n`;
    write(root, "src/deep.ts", content);
    const handle = harness(root);
    const preview = structured(await execute(handle, { scope: "src", pattern: "log($A)", replacement: "warn($A)" }, root));
    if (preview.outcome !== "preview") assert.fail("expected a preview");
    const target = preview.targets[0];
    assert.ok(target !== undefined);
    const matchAt = content.indexOf("log(1)");
    assert.equal(target.omittedBeforeChars, matchAt - 384);
    assert.equal(target.beforePreview.indexOf("log(1)"), 384);
    assert.equal(target.afterPreview.indexOf("warn(1)"), 384);
    assert.equal(textOf(root, "src/deep.ts"), content);
  });

  test("an empty replacement deletes the matched node; an empty or identical pattern/replacement refuses", async () => {
    const root = scratchRoot();
    write(root, "src/d.ts", "log(1);\nkeep();\n");
    const handle = harness(root);
    const preview = structured(await execute(handle, { scope: "src", pattern: "log($A);", replacement: "" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    assert.equal(preview.targets[0]?.afterPreview, "\nkeep();\n");
    const applied = structured(await execute(handle, { planRef: preview.planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/d.ts"), "\nkeep();\n");

    for (const params of [
      { scope: "src", pattern: "", replacement: "warn($A)" },
      { scope: "src", pattern: "  \n ", replacement: "warn($A)" },
      { scope: "src", pattern: "log($A)", replacement: "log($A)" },
    ]) {
      const refused = structured(await execute(handle, params, root));
      assert.equal(refused.outcome, "error", JSON.stringify(params));
      assert.equal(textOf(root, "src/d.ts"), "\nkeep();\n");
    }
  });

  test("unsupported extensions are surfaced ineligible, never silently skipped, and never written", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "log(1);\n");
    // T4: .py is supported now; .vue has no claimed SFC grammar and stays explicitly unsupported.
    write(root, "src/b.vue", "log(2)\n");
    write(root, "src/c.md", "log(3)\n");
    const handle = harness(root);
    const preview = structured(await execute(handle, { scope: "src", pattern: "log($A)", replacement: "warn($A)" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    assert.deepEqual(preview.ineligible, [
      { path: "src/b.vue", reason: "unsupported-language" },
      { path: "src/c.md", reason: "unsupported-language" },
    ]);
    assert.equal(preview.complete, true);
    const applied = structured(await execute(handle, { planRef: preview.planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/a.ts"), "warn(1);\n");
    assert.equal(textOf(root, "src/b.vue"), "log(2)\n");
    assert.equal(textOf(root, "src/c.md"), "log(3)\n");
  });

  test("a dynamic-grammar (python) AST preview applies exactly the previewed bytes through the facade", async () => {
    const root = scratchRoot();
    const content = 'print("hi")\n# print("comment")\n';
    write(root, "src/main.py", content);
    const handle = harness(root);
    const preview = structured(await execute(handle, { scope: "src/main.py", pattern: "print($A)", replacement: "write($A)" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    assert.equal(preview.mode, "ast");
    assert.equal(textOf(root, "src/main.py"), content);
    const applied = structured(await execute(handle, { planRef: preview.planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/main.py"), 'write("hi")\n# print("comment")\n');
  });

  test("B1-residual: python cost $HOME and go fmt.Println($5) preview then apply exact bytes", async () => {
    const root = scratchRoot();
    write(root, "src/a.py", 'print("cost $HOME")\n');
    const pyHandle = harness(root);
    const pyPreview = structured(await execute(pyHandle, { scope: "src/a.py", pattern: 'print("cost $HOME")', replacement: 'write("cost $HOME")' }, root));
    if (pyPreview.outcome !== "preview" || pyPreview.planRef === undefined) assert.fail("expected a python planRef");
    assert.equal(structured(await execute(pyHandle, { planRef: pyPreview.planRef }, root)).outcome, "applied");
    assert.equal(textOf(root, "src/a.py"), 'write("cost $HOME")\n');

    write(root, "src/b.go", 'package main\nfunc main() { fmt.Println("$5") }\n');
    const goHandle = harness(root);
    const goPreview = structured(await execute(goHandle, { scope: "src/b.go", pattern: 'fmt.Println("$5")', replacement: 'logCall("$5")' }, root));
    if (goPreview.outcome !== "preview" || goPreview.planRef === undefined) assert.fail("expected a go planRef");
    assert.equal(structured(await execute(goHandle, { planRef: goPreview.planRef }, root)).outcome, "applied");
    assert.equal(textOf(root, "src/b.go"), 'package main\nfunc main() { logCall("$5") }\n');
  });

  test("a scope file with no AST match previews complete with no targets and no plan", async () => {
    const root = scratchRoot();
    write(root, "src/none.ts", "foo(1);\n");
    const handle = harness(root);
    const preview = structured(await execute(handle, { scope: "src", pattern: "log($A)", replacement: "warn($A)" }, root));
    assert.equal(preview.outcome, "preview");
    if (preview.outcome !== "preview") assert.fail("expected a preview");
    assert.equal(preview.complete, true);
    assert.deepEqual(preview.targets, []);
    assert.equal(preview.planRef, undefined);
  });
});

describe("rewrite tool: syntax-aware refusals change nothing (T3)", () => {
  test("malformed pattern, unbound and kind-mismatched replacement refs refuse before any write", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "log(1);\n");
    const handle = harness(root);
    for (const [params, pattern] of [
      [{ scope: "src", pattern: "log($A", replacement: "warn($A)" }, /pattern/i],
      [{ scope: "src", pattern: "log($A)", replacement: "warn($B)" }, /bind|unbound/i],
      [{ scope: "src", pattern: "log($A)", replacement: "warn($$$A)" }, /bind|unbound|multi/i],
      [{ scope: "src", pattern: "log($$$A)", replacement: "warn($A)" }, /bind|unbound|multi|single/i],
      [{ scope: "src", pattern: "log($A, $$$A)", replacement: "warn($A)" }, /ambiguous|conflict|both/i],
    ] as const) {
      const result = await execute(handle, params, root);
      const outcome = structured(result);
      assert.equal(outcome.outcome, "error", JSON.stringify(params));
      assert.equal(result["isError"], true, JSON.stringify(params));
      if (outcome.outcome === "error") assert.match(outcome.message, pattern, JSON.stringify(params));
      assert.equal(textOf(root, "src/a.ts"), "log(1);\n");
    }
  });

  test("a source file with a parse ERROR refuses the preview and writes nothing", async () => {
    const root = scratchRoot();
    write(root, "src/bad.ts", "const x = ;\nlog(1);\n");
    write(root, "src/good.ts", "log(2);\n");
    const handle = harness(root);
    const result = await execute(handle, { scope: "src", pattern: "log($A)", replacement: "warn($A)" }, root);
    const outcome = structured(result);
    assert.equal(outcome.outcome, "error");
    assert.equal(result["isError"], true);
    assert.equal(textOf(root, "src/bad.ts"), "const x = ;\nlog(1);\n");
    assert.equal(textOf(root, "src/good.ts"), "log(2);\n");
    assertNoLeaks(result, root);
  });

  test("a missing backend refuses the AST form by name while literal preview and apply still work", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "log(1);\n");
    write(root, "src/b.txt", "foo\n");
    const handle = harness(root, { loadAstBackend: async () => null });
    const refused = structured(await execute(handle, { scope: "src", pattern: "log($A)", replacement: "warn($A)" }, root));
    assert.equal(refused.outcome, "error");
    if (refused.outcome === "error") assert.match(refused.message, /unsupported-backend/i);
    assert.equal(textOf(root, "src/a.ts"), "log(1);\n");

    const literal = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    if (literal.outcome !== "preview" || literal.planRef === undefined) assert.fail("expected a literal planRef");
    const applied = structured(await execute(handle, { planRef: literal.planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/b.txt"), "bar\n");
  });

  test("a backend that cannot compile the grammar refuses by name and writes nothing", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "log(1);\n");
    const real = (await import("@ast-grep/napi")) as unknown as {
      parse: (lang: string, src: string) => unknown;
    };
    const handle = harness(root, {
      loadAstBackend: async () => ({
        parse: (lang: string, src: string) => real.parse(lang, src) as never,
        pattern: () => {
          throw new Error("grammar Tsx unavailable in fake backend");
        },
      }),
    });
    const refused = structured(await execute(handle, { scope: "src", pattern: "log($A)", replacement: "warn($A)" }, root));
    assert.equal(refused.outcome, "error");
    if (refused.outcome === "error") assert.match(refused.message, /unsupported-grammar|pattern|backend/i);
    assert.equal(textOf(root, "src/a.ts"), "log(1);\n");
  });

  test("mixed forms are typed errors and a pending literal plan survives them", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    write(root, "src/a.ts", "log(1);\n");
    const handle = harness(root);
    const preview = structured(await execute(handle, { scope: "src/a.txt", oldText: "foo", newText: "bar" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    const planRef = preview.planRef;
    for (const params of [
      { scope: "src", pattern: "log($A)", replacement: "warn($A)", oldText: "foo" },
      { scope: "src", pattern: "log($A)" },
      { scope: "src", replacement: "warn($A)" },
      { pattern: "log($A)", replacement: "warn($A)" },
      { planRef, pattern: "log($A)", replacement: "warn($A)" },
      { planRef, replacement: "warn($A)" },
    ]) {
      const result = await execute(handle, params, root);
      assert.equal(structured(result).outcome, "error", JSON.stringify(params));
      assert.equal(textOf(root, "src/a.txt"), "foo\n");
      assert.equal(textOf(root, "src/a.ts"), "log(1);\n");
    }
    const applied = structured(await execute(handle, { planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/a.txt"), "bar\n");
  });

  test("a stale AST target after preview refuses the whole apply before any write; late matches stay untouched", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "log(1);\n");
    write(root, "src/b.ts", "log(2);\n");
    write(root, "src/late.ts", "keep();\n");
    const handle = harness(root);
    const preview = structured(await execute(handle, { scope: "src", pattern: "log($A)", replacement: "warn($A)" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    write(root, "src/late.ts", "log(99);\n");
    write(root, "src/b.ts", "log(2); // changed\n");
    const result = await execute(handle, { planRef: preview.planRef }, root);
    const outcome = structured(result);
    assert.equal(outcome.outcome, "error");
    assert.equal(result["isError"], true);
    assert.equal(textOf(root, "src/a.ts"), "log(1);\n");
    assert.equal(textOf(root, "src/b.ts"), "log(2); // changed\n");
    assert.equal(textOf(root, "src/late.ts"), "log(99);\n");
  });
});

describe("rewrite tool: string/template captures (verifier blocker 1)", () => {
  test("a whole-string capture binds fragment text and renders into strings, templates and identifiers", async () => {
    const root = scratchRoot();
    write(root, "src/s.ts", "log(\"hello\");\n");
    write(root, "src/t.ts", "log(`hello`);\n");
    write(root, "src/i.ts", "log(value);\n");
    const handle = harness(root);

    const str = structured(await execute(handle, { scope: "src/s.ts", pattern: "log(\"$A\")", replacement: "warn(\"$A\")" }, root));
    if (str.outcome !== "preview" || str.planRef === undefined) assert.fail("expected a planRef for the string capture");
    assert.equal(str.targets[0]?.afterPreview, "warn(\"hello\");\n");
    assert.equal(structured(await execute(handle, { planRef: str.planRef }, root)).outcome, "applied");
    assert.equal(textOf(root, "src/s.ts"), "warn(\"hello\");\n");

    const tpl = structured(await execute(handle, { scope: "src/t.ts", pattern: "log(`$A`)", replacement: "warn(`$A`)" }, root));
    if (tpl.outcome !== "preview" || tpl.planRef === undefined) assert.fail("expected a planRef for the template capture");
    assert.equal(tpl.targets[0]?.afterPreview, "warn(`hello`);\n");
    assert.equal(structured(await execute(handle, { planRef: tpl.planRef }, root)).outcome, "applied");
    assert.equal(textOf(root, "src/t.ts"), "warn(`hello`);\n");

    const ident = structured(await execute(handle, { scope: "src/i.ts", pattern: "log($A)", replacement: "warn(\"$A\")" }, root));
    if (ident.outcome !== "preview" || ident.planRef === undefined) assert.fail("expected a planRef for identifier-to-string");
    assert.equal(ident.targets[0]?.afterPreview, "warn(\"value\");\n");
    assert.equal(structured(await execute(handle, { planRef: ident.planRef }, root)).outcome, "applied");
    assert.equal(textOf(root, "src/i.ts"), "warn(\"value\");\n");
  });

  test("a string capture renders as identifier text when the template uses it bare", async () => {
    const root = scratchRoot();
    write(root, "src/s.ts", "log(\"hello\");\n");
    const handle = harness(root);
    const preview = structured(await execute(handle, { scope: "src/s.ts", pattern: "log(\"$A\")", replacement: "warn($A)" }, root));
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef (string capture must be bound)");
    assert.equal(preview.targets[0]?.afterPreview, "warn(hello);\n");
    assert.equal(structured(await execute(handle, { planRef: preview.planRef }, root)).outcome, "applied");
    assert.equal(textOf(root, "src/s.ts"), "warn(hello);\n");
  });

  test("comments stay excluded and literal dollar strings stay literal", async () => {
    const root = scratchRoot();
    write(root, "src/c.ts", "log(1); // log(2)\n");
    const handle = harness(root);
    // $B appears only in a replacement comment: not a reference, renders literally.
    const preview = structured(
      await execute(handle, { scope: "src/c.ts", pattern: "log($A)", replacement: "warn($A) // $B" }, root),
    );
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    assert.equal(preview.targets[0]?.afterPreview, "warn(1) // $B; // log(2)\n");
    // A $B that appears only in a pattern comment is not bound either.
    const refused = structured(
      await execute(handle, { scope: "src/c.ts", pattern: "log($A) // $B", replacement: "warn($B)" }, root),
    );
    assert.equal(refused.outcome, "error");
    if (refused.outcome === "error") assert.match(refused.message, /bind|unbound/i);
    // Literal dollar strings in the template are not references ($5, $x stay as written).
    const literal = structured(
      await execute(handle, { scope: "src/c.ts", pattern: "log($A)", replacement: "warn($A, \"$5 and $x\")" }, root),
    );
    if (literal.outcome !== "preview") assert.fail("expected a preview");
    assert.equal(literal.targets[0]?.afterPreview, "warn(1, \"$5 and $x\"); // log(2)\n");
    assert.equal(textOf(root, "src/c.ts"), "log(1); // log(2)\n");
  });
});

describe("rewrite tool: per-grammar validation (verifier blocker 3)", () => {
  test("TypeScript angle-bracket assertions validate and apply in .ts files", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "const x = <number>y;\n");
    const handle = harness(root);
    const preview = structured(
      await execute(handle, { scope: "src/a.ts", pattern: "<number>$A", replacement: "$A as number" }, root),
    );
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    assert.equal(preview.targets[0]?.afterPreview, "const x = y as number;\n");
    assert.equal(structured(await execute(handle, { planRef: preview.planRef }, root)).outcome, "applied");
    assert.equal(textOf(root, "src/a.ts"), "const x = y as number;\n");
  });

  test("a replacement using a TS angle assertion validates for .ts targets", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "const x = y;\n");
    const handle = harness(root);
    const preview = structured(
      await execute(handle, { scope: "src/a.ts", pattern: "const x = $A;", replacement: "const x = <number>$A;" }, root),
    );
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    assert.equal(preview.targets[0]?.afterPreview, "const x = <number>y;\n");
    assert.equal(structured(await execute(handle, { planRef: preview.planRef }, root)).outcome, "applied");
    assert.equal(textOf(root, "src/a.ts"), "const x = <number>y;\n");
  });

  test("JSX patterns validate and apply in .tsx files", async () => {
    const root = scratchRoot();
    write(root, "src/a.tsx", "const e = <div>{v}</div>;\n");
    const handle = harness(root);
    const preview = structured(
      await execute(handle, { scope: "src/a.tsx", pattern: "<div>{$A}</div>", replacement: "<span>{$A}</span>" }, root),
    );
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a planRef");
    assert.equal(preview.targets[0]?.afterPreview, "const e = <span>{v}</span>;\n");
    assert.equal(structured(await execute(handle, { planRef: preview.planRef }, root)).outcome, "applied");
    assert.equal(textOf(root, "src/a.tsx"), "const e = <span>{v}</span>;\n");
  });

  test("a malformed replacement still refuses in a .ts scope, and a malformed pattern refuses directory-wide", async () => {
    const root = scratchRoot();
    write(root, "src/a.ts", "log(1);\n");
    const handle = harness(root);
    const badReplacement = structured(
      await execute(handle, { scope: "src/a.ts", pattern: "log($A)", replacement: "warn($A as" }, root),
    );
    assert.equal(badReplacement.outcome, "error");
    if (badReplacement.outcome === "error") assert.match(badReplacement.message, /replacement/i);
    const badPattern = structured(
      await execute(handle, { scope: "src", pattern: "log($A", replacement: "warn($A)" }, root),
    );
    assert.equal(badPattern.outcome, "error");
    if (badPattern.outcome === "error") assert.match(badPattern.message, /pattern/i);
    assert.equal(textOf(root, "src/a.ts"), "log(1);\n");
  });
});

describe("rewrite tool: huge AST replacements stay bounded (verifier blocker 2)", () => {
  test("4000 matches with 60k replacements preview exact counts/lengths with a bounded sample and no plan", async () => {
    const root = scratchRoot();
    const content = "log(1);\n".repeat(4_000);
    write(root, "src/big.ts", content);
    const replacement = `warn($A, "${"x".repeat(60_000)}")`;
    const handle = harness(root);
    const preview = structured(
      await execute(handle, { scope: "src/big.ts", pattern: "log($A)", replacement }, root),
    );
    assert.equal(preview.outcome, "preview");
    if (preview.outcome !== "preview") assert.fail("expected a preview");
    const target = preview.targets[0];
    assert.ok(target !== undefined);
    assert.equal(target.occurrences, 4_000);
    assert.equal(target.outputExceedsBound, true);
    assert.equal(preview.planRef, undefined);
    const renderedLength = replacement.replace("$A", "1").length;
    assert.equal(target.transformedLengthChars, content.length - 4_000 * "log(1)".length + 4_000 * renderedLength);
    assert.ok(target.afterPreview.length <= 1_024, `sample bounded, got ${String(target.afterPreview.length)}`);
    assert.ok(target.afterPreview.includes("warn(1, \"") , target.afterPreview.slice(0, 80));
    assert.equal(target.omittedBeforeChars, 0);
    assert.equal(
      target.omittedBeforeChars + target.afterPreview.length + target.omittedAfterChars,
      target.transformedLengthChars,
    );
    assert.equal(textOf(root, "src/big.ts"), content);
  });

  test("one match rendering a hundred million chars still previews a bounded 1024-char sample and no plan", async () => {
    const root = scratchRoot();
    const capture = "a".repeat(50_000);
    const content = `log("${capture}");\n`;
    write(root, "src/one.ts", content);
    const replacement = "$A,".repeat(1_999) + "$A";
    const handle = harness(root);
    const preview = structured(
      await execute(handle, { scope: "src/one.ts", pattern: "log($A)", replacement }, root),
    );
    assert.equal(preview.outcome, "preview");
    if (preview.outcome !== "preview") assert.fail("expected a preview");
    const target = preview.targets[0];
    assert.ok(target !== undefined);
    assert.equal(target.occurrences, 1);
    assert.equal(target.outputExceedsBound, true);
    assert.equal(preview.planRef, undefined);
    assert.equal(target.afterPreview.length, 1_024);
    // The capture is the whole string node, quotes included, so the sample starts with a quote.
    assert.equal(target.afterPreview, `"${"a".repeat(1_023)}`);
    const renderedLength = 2_000 * 50_002 + 1_999;
    const matchLength = `log("${capture}")`.length;
    assert.equal(target.transformedLengthChars, content.length - matchLength + renderedLength);
    assert.equal(textOf(root, "src/one.ts"), content);
  });
});

describe("rewrite structured-output parity audit (T6c)", () => {
  test("every outcome's structuredContent is the declared canonical object itself, mirrored in details", async () => {
    const root = scratchRoot();
    write(root, "src/alpha.txt", "foo foo\n");
    const handle = harness(root);
    // The one declared outputSchema, no alias or gate-on duplicate: rewrite shipped canonical.
    assert.equal(handle.definition.outputSchema, RewriteToolOutputSchema);
    const deniedRaw = await execute(handle, { planRef: "unknown-plan" }, root);
    const denied = structured(deniedRaw);
    assert.equal(denied.outcome, "denied");
    assert.equal(deniedRaw["isError"], true);
    assert.deepEqual(deniedRaw["details"], deniedRaw["structuredContent"]);
    const previewRaw = await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root);
    const preview = structured(previewRaw);
    assert.equal(preview.outcome, "preview");
    assert.deepEqual(previewRaw["details"], previewRaw["structuredContent"]);
    assert.ok(text(previewRaw).length > 0, "direct compact text is kept beside the object");
    if (preview.outcome !== "preview" || preview.planRef === undefined) assert.fail("expected a plan");
    const appliedRaw = await execute(handle, { planRef: preview.planRef }, root);
    const applied = structured(appliedRaw);
    assert.equal(applied.outcome, "applied");
    assert.deepEqual(appliedRaw["details"], appliedRaw["structuredContent"]);
    assert.equal(appliedRaw["isError"], undefined);
    assert.equal(textOf(root, "src/alpha.txt"), "bar bar\n");
    assertNoLeaks(appliedRaw, root);
  });
});

describe("rewrite tool refreshes read snapshots on apply (T1)", () => {
  test("snapshots wired through tool deps hash the final applied bytes", async () => {
    const root = scratchRoot();
    write(root, "src/alpha.txt", "foo foo\n");
    const snapshots = createReadSnapshots();
    const handle = harness(root, { snapshots });
    const preview = structured(await execute(handle, { scope: "src", oldText: "foo", newText: "bar" }, root));
    assert.equal(preview.outcome, "preview");
    if (preview.outcome !== "preview") assert.fail("expected a preview");
    const applied = structured(await execute(handle, { planRef: preview.planRef }, root));
    assert.equal(applied.outcome, "applied");
    assert.equal(textOf(root, "src/alpha.txt"), "bar bar\n");
    const finalHash = createHash("sha256").update(readFileSync(join(root, "src/alpha.txt"))).digest("hex");
    assert.equal(snapshots.lookup(join(realpathSync(root), "src/alpha.txt")), finalHash);
  });
});
