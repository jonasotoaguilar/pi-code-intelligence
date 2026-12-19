import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import { createReadSnapshots } from "../../../../lib/context/read-snapshots.ts";

import {
  OBSERVED_MUTATION_TOOLS,
  createMutationTracker,
  readMutationFacts,
  registerMutationResultHook,
  type MutationTracker,
} from "../../../../lib/pi/hooks/mutation-result.ts";
import { createFakeHost, emit, type FakeHost } from "../support.ts";

/**
 * The mutating-tool observer (A03): it records that evidence may be stale and never changes the
 * result the host renders. Every case below therefore also asserts the host-visible result.
 */

interface HookSetup {
  host: FakeHost;
  tracker: MutationTracker;
}

function setup(
  tracker: MutationTracker = createMutationTracker(),
  options?: Parameters<typeof registerMutationResultHook>[2],
): HookSetup {
  const host = createFakeHost();
  registerMutationResultHook(host.pi as never, tracker, options);
  return { host, tracker };
}

interface EventOverrides {
  toolCallId?: string;
  path?: string | undefined;
  isError?: boolean;
  contentText?: string;
  details?: Record<string, unknown> | undefined;
}

function eventFor(toolName: string, overrides: EventOverrides = {}): Record<string, unknown> {
  const path = "path" in overrides ? overrides.path : `src/${toolName}.ts`;
  const input: Record<string, unknown> =
    path === undefined
      ? {}
      : toolName === "write"
        ? { path, content: "export const value = 1;\n" }
        : { path, edits: [{ oldText: "const value = 0;", newText: "const value = 1;" }] };
  const event: Record<string, unknown> = {
    type: "tool_result",
    toolName,
    toolCallId: overrides.toolCallId ?? `${toolName}-1`,
    input,
    content: [{ type: "text", text: overrides.contentText ?? `Successfully wrote to ${path ?? "?"}` }],
    isError: overrides.isError ?? false,
  };
  if (overrides.details !== undefined) {
    event["details"] = overrides.details;
  }
  return event;
}

/** The native `edit` diff of an edit whose content did not change: computed, and empty. */
const UNCHANGED_EDIT_DETAILS = { diff: "", patch: "", firstChangedLine: 1 };

describe("mutation facts", () => {
  test("a successful edit and write name the file they changed", () => {
    assert.deepEqual(readMutationFacts(eventFor("edit", { path: "/repo/src/a.ts" })), {
      toolName: "edit",
      path: "/repo/src/a.ts",
    });
    assert.deepEqual(readMutationFacts(eventFor("write", { path: "src/b.ts" })), {
      toolName: "write",
      path: "src/b.ts",
    });
  });

  test("a path reported in the result details is read before the input, defensively", () => {
    const event = eventFor("write", { path: "src/b.ts" });
    event["details"] = { path: "src/reported.ts" };
    assert.deepEqual(readMutationFacts(event), { toolName: "write", path: "src/reported.ts" });
  });

  test("what cannot be read is ignored instead of guessed", () => {
    const unreadable: unknown[] = [
      undefined,
      null,
      "tool_result",
      {},
      { toolName: "edit" },
      eventFor("bash", { path: "/repo/x.ts" }),
      eventFor("find"),
      eventFor("ls"),
      eventFor("edit", { isError: true }),
      eventFor("write", { isError: true }),
      eventFor("edit", { path: undefined }),
      eventFor("write", { path: "" }),
    ];
    const nonStringPath = eventFor("edit", { path: undefined });
    nonStringPath["input"] = { path: 42 };
    unreadable.push(nonStringPath);
    const hostile = {
      get toolName(): string {
        throw new Error("hostile payload");
      },
    };
    unreadable.push(hostile);

    for (const [index, value] of unreadable.entries()) {
      assert.equal(readMutationFacts(value), undefined, `case ${String(index)} was read as a change`);
    }
  });

  test("only edit, write and rewrite are observed; find and ls read the tree", () => {
    assert.deepEqual([...OBSERVED_MUTATION_TOOLS], ["edit", "write", "rewrite"]);
  });
});

describe("mutation invalidation", () => {
  test("a successful edit and a successful write each leave one pending invalidation", async () => {
    const { host, tracker } = setup();
    assert.equal(await emit(host, "tool_result", eventFor("edit")), undefined);
    assert.equal(tracker.take(), true);
    assert.equal(await emit(host, "tool_result", eventFor("write")), undefined);
    assert.equal(tracker.take(), true);
    assert.equal(tracker.take(), false);
  });

  test("a failed edit, a cancelled call and an unchanged result invalidate nothing", async () => {
    const { host, tracker } = setup();
    // The native edit is atomic: a replacement that does not match throws and writes nothing.
    await emit(host, "tool_result", eventFor("edit", { isError: true, contentText: "Could not find oldText" }));
    // A cancelled call carries no path, or an error result for the aborted operation.
    await emit(host, "tool_result", eventFor("write", { isError: true, path: undefined, contentText: "Operation aborted" }));
    // A write whose result reports no change, and an edit whose diff is empty.
    await emit(host, "tool_result", eventFor("write", { details: { changed: false } }));
    await emit(host, "tool_result", eventFor("edit", { details: UNCHANGED_EDIT_DETAILS }));

    assert.equal(tracker.pending(), false);
    assert.equal(tracker.take(), false);
  });

  test("clean and partial edit batches invalidate workspace evidence", async () => {
    for (const isError of [false, true]) {
      const { host, tracker } = setup();
      const files = [{ path: "a.txt", status: "edited", replaced: 1 }];
      const event = {
        ...eventFor("edit", { isError }),
        input: { files: [{ path: "a.txt", edits: [{ oldText: "OLD", newText: "NEW" }] }] },
        details: { files, edited: 1, failed: isError ? 1 : 0 },
      };
      assert.equal(await emit(host, "tool_result", event), undefined);
      assert.equal(tracker.take(), true);
    }
  });

  test("a partial edit batch names only the files it actually changed", () => {
    const batch = (files: readonly Record<string, unknown>[]): Record<string, unknown> => ({
      ...eventFor("edit"),
      input: { files: [{ path: "a.txt", edits: [{ oldText: "OLD", newText: "NEW" }] }] },
      details: { files, edited: 1, failed: 1 },
    });

    // A file whose edit failed is no evidence of a change this observer can prove: the fact is the file
    // the batch reports as edited, and a batch that only failed reports no fact at all.
    assert.deepEqual(
      readMutationFacts(
        batch([
          { path: "done.txt", status: "edited", replaced: 1 },
          { path: "kept.txt", status: "error", error: "Could not edit file: kept.txt. Error code: ENOENT." },
        ]),
      ),
      { toolName: "edit", path: "done.txt" },
    );
    assert.equal(
      readMutationFacts(batch([{ path: "kept.txt", status: "error", error: "Could not edit file: kept.txt." }])),
      undefined,
    );
  });

  test("a rewrite apply names the edited entries, even when the aggregate failed", () => {
    const rewriteEvent = (details: Record<string, unknown>, isError: boolean): Record<string, unknown> => ({
      type: "tool_result",
      toolName: "rewrite",
      toolCallId: "rewrite-1",
      input: { planRef: "plan-1" },
      content: [{ type: "text", text: "rewrite apply partially failed" }],
      isError,
      details,
    });
    const files = [
      { path: "a.txt", status: "edited", occurrences: 2 },
      { path: "b.txt", status: "failed", error: "changed since preview" },
      { path: "c.txt", status: "notAttempted" },
    ];
    // Aggregate error (partial): the edited entry still invalidates.
    assert.deepEqual(
      readMutationFacts(rewriteEvent({ outcome: "error", message: "partial", files, edited: 1, failed: 1, notAttempted: 1 }, true)),
      { toolName: "rewrite", path: "a.txt" },
    );
    // Clean apply: edited entries invalidate.
    assert.deepEqual(
      readMutationFacts(rewriteEvent({ outcome: "applied", files: [files[0]], edited: 1, failed: 0, notAttempted: 0 }, false)),
      { toolName: "rewrite", path: "a.txt" },
    );
    // No edited entry: failed/notAttempted never invalidate on their own.
    assert.equal(
      readMutationFacts(rewriteEvent({ outcome: "error", message: "none applied", files: [files[1], files[2]], edited: 0, failed: 1, notAttempted: 1 }, true)),
      undefined,
    );
    // Preview and denied outcomes carry no `files` and never invalidate.
    assert.equal(
      readMutationFacts(rewriteEvent({ outcome: "preview", targets: [{ path: "a.txt", occurrences: 2 }] }, false)),
      undefined,
    );
    assert.equal(
      readMutationFacts(rewriteEvent({ outcome: "denied", message: "no trusted workspace" }, true)),
      undefined,
    );
  });

  test("a partial rewrite apply invalidates through the registered hook and passes the result through", async () => {
    const { host, tracker } = setup();
    const event = {
      type: "tool_result",
      toolName: "rewrite",
      toolCallId: "rewrite-1",
      input: { planRef: "plan-1" },
      content: [{ type: "text", text: "partial" }],
      isError: true,
      details: {
        outcome: "error",
        message: "partial",
        files: [
          { path: "a.txt", status: "edited" },
          { path: "b.txt", status: "notAttempted" },
        ],
        edited: 1,
        failed: 0,
        notAttempted: 1,
      },
    };
    const before = JSON.stringify(event);
    assert.equal(await emit(host, "tool_result", event), undefined);
    assert.equal(JSON.stringify(event), before);
    assert.equal(tracker.take(), true);
  });

  test("two mutations coalesce into one pending invalidation instead of growing", async () => {
    const { host, tracker } = setup();
    await emit(host, "tool_result", eventFor("edit", { toolCallId: "edit-1", path: "src/a.ts" }));
    await emit(host, "tool_result", eventFor("edit", { toolCallId: "edit-2", path: "src/b.ts" }));

    assert.equal(tracker.pending(), true);
    // One consumer pass consumes both, and the mark is empty afterwards.
    assert.equal(tracker.take(), true);
    assert.equal(tracker.pending(), false);
    assert.equal(tracker.take(), false);
  });

  test("a repeated observation of one call still leaves a bounded mark", async () => {
    const { host, tracker } = setup();
    const event = eventFor("edit", { toolCallId: "edit-1" });
    for (let attempt = 0; attempt < 1_000; attempt += 1) {
      await emit(host, "tool_result", event);
    }
    assert.equal(tracker.pending(), true);
    assert.equal(tracker.take(), true);
    assert.equal(tracker.take(), false);
  });
});

describe("native result preservation", () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ["edit", eventFor("edit")],
    ["write", eventFor("write")],
    ["failed edit", eventFor("edit", { isError: true, contentText: "Could not edit file: src/edit.ts." })],
    ["cancelled write", eventFor("write", { isError: true, path: undefined, contentText: "Operation aborted" })],
    ["unchanged write", eventFor("write", { details: { changed: false } })],
    ["unchanged edit", eventFor("edit", { details: UNCHANGED_EDIT_DETAILS })],
    ["find", eventFor("find")],
    ["ls", eventFor("ls")],
  ];

  for (const [name, event] of cases) {
    test(`the ${name} result handed back to the host is byte-identical`, async () => {
      const { host } = setup();
      const before = JSON.stringify(event);
      const content = event["content"];
      const returned = await emit(host, "tool_result", event);
      assert.equal(returned, undefined);
      assert.equal(JSON.stringify(event), before);
      assert.equal(event["content"], content);
    });
  }

  test("an unobserved tool invalidates nothing", async () => {
    const { host, tracker } = setup();
    for (const toolName of ["find", "ls", "read", "grep"]) {
      assert.equal(await emit(host, "tool_result", eventFor(toolName)), undefined);
    }
    assert.equal(tracker.pending(), false);
  });

  test("an observer that throws never breaks the tool result", async () => {
    const exploding: MutationTracker = {
      record() {
        throw new Error("tracker exploded");
      },
      pending: () => false,
      take: () => false,
    };
    const { host } = setup(exploding);
    assert.equal(await emit(host, "tool_result", eventFor("edit")), undefined);
    assert.equal(await emit(host, "tool_result", eventFor("write")), undefined);
  });
});

describe("native write snapshot refresh (T1): optional callback, absent means no file read", () => {
  const scratch: string[] = [];
  after(() => {
    for (const root of scratch) rmSync(root, { recursive: true, force: true });
  });
  function scratchRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "pi-mutation-snap-"));
    scratch.push(root);
    return root;
  }
  function writeFile(root: string, relativePath: string, content: string): void {
    mkdirSync(dirname(join(root, relativePath)), { recursive: true });
    writeFileSync(join(root, relativePath), content, "utf8");
  }

  test("with snapshots wired, a native write event refreshes the snapshot from disk (cwd from ctx)", async () => {
    const root = scratchRoot();
    writeFile(root, "src/b.ts", "export const value = 2;\n");
    const snapshots = createReadSnapshots();
    snapshots.record("src/b.ts", Buffer.from("export const value = 1;\n"), root);
    const { host, tracker } = setup(createMutationTracker(), { snapshots });
    const event = eventFor("write", { path: "src/b.ts" });
    const before = JSON.stringify(event);
    assert.equal(await emit(host, "tool_result", event, { cwd: root }), undefined);
    assert.equal(JSON.stringify(event), before, "result untouched");
    assert.equal(tracker.take(), true);
    const expected = createHash("sha256").update(readFileSync(join(root, "src/b.ts"))).digest("hex");
    assert.equal(snapshots.lookup("src/b.ts", root), expected);
  });

  test("an onNativeWrite callback receives the facts and session cwd; edit events do not invoke it", async () => {
    const seen: Array<{ toolName: string; path: string; cwd: string | undefined }> = [];
    const { host } = setup(createMutationTracker(), {
      onNativeWrite: (facts, cwd) => { seen.push({ ...facts, cwd }); },
    });
    assert.equal(await emit(host, "tool_result", eventFor("write", { path: "src/b.ts" }), { cwd: "/repo" }), undefined);
    assert.equal(await emit(host, "tool_result", eventFor("edit", { path: "src/a.ts" }), { cwd: "/repo" }), undefined);
    assert.deepEqual(seen, [{ toolName: "write", path: "src/b.ts", cwd: "/repo" }]);
  });

  test("without callback or snapshots nothing is read and nothing is recorded (contract preserved)", async () => {
    const root = scratchRoot();
    writeFile(root, "src/b.ts", "export const value = 2;\n");
    const { host, tracker } = setup();
    assert.equal(await emit(host, "tool_result", eventFor("write", { path: "src/b.ts" }), { cwd: root }), undefined);
    assert.equal(tracker.take(), true, "invalidation still recorded");
  });

  test("a throwing refresh callback never breaks the tool result", async () => {
    const { host, tracker } = setup(createMutationTracker(), {
      onNativeWrite: () => { throw new Error("refresh exploded"); },
    });
    assert.equal(await emit(host, "tool_result", eventFor("write", { path: "src/b.ts" }), { cwd: "/repo" }), undefined);
    assert.equal(tracker.take(), true);
  });
});
