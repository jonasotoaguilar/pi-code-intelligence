import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import { createDeliveredFunctions, splitDeliveredLines } from "../../../../lib/context/delivered-functions.ts";
import { createEvidenceRegistry } from "../../../../lib/context/evidence/registry.ts";
import { createReadSnapshots } from "../../../../lib/context/read-snapshots.ts";
import { createCieIndexManager } from "../../../../lib/code-intelligence/indexer.ts";
import { isProvablyReadOnlyBashCommand, registerBashResultHook } from "../../../../lib/pi/hooks/bash-result.ts";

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

describe("CIE mutation invalidation (T2): onMutation reaches every proven mutation", () => {
  test("edit, write and rewrite facts invoke onMutation with cwd; failed edits do not", async () => {
    const seen: Array<{ toolName: string; path: string; cwd: string | undefined }> = [];
    const { host } = setup(createMutationTracker(), {
      onMutation: (facts, cwd) => { seen.push({ ...facts, cwd }); },
    });
    await emit(host, "tool_result", eventFor("edit", { path: "src/a.ts" }), { cwd: "/repo" });
    await emit(host, "tool_result", eventFor("write", { path: "src/b.ts" }), { cwd: "/repo" });
    await emit(host, "tool_result", {
      type: "tool_result", toolName: "rewrite", toolCallId: "rewrite-9", input: { planRef: "p" },
      content: [{ type: "text", text: "applied" }], isError: false,
      details: { outcome: "applied", files: [{ path: "src/c.ts", status: "edited" }], edited: 1, failed: 0, notAttempted: 0 },
    }, { cwd: "/repo" });
    await emit(host, "tool_result", eventFor("edit", { path: "src/a.ts", isError: true }), { cwd: "/repo" });
    assert.deepEqual(seen, [
      { toolName: "edit", path: "src/a.ts", cwd: "/repo" },
      { toolName: "write", path: "src/b.ts", cwd: "/repo" },
      { toolName: "rewrite", path: "src/c.ts", cwd: "/repo" },
    ]);
  });

  test("a throwing onMutation callback never breaks the tool result", async () => {
    const { host, tracker } = setup(createMutationTracker(), {
      onMutation: () => { throw new Error("cie exploded"); },
    });
    assert.equal(await emit(host, "tool_result", eventFor("edit", { path: "src/a.ts" }), { cwd: "/repo" }), undefined);
    assert.equal(tracker.take(), true);
  });
});

describe("CIE mutation invalidation (T2): path/workspace notifiers reach a real manager", () => {
  async function cieHelpers(): Promise<{
    noteCiePathChanged: (manager: unknown, cwd: string | undefined, path: string) => boolean;
    noteCieWorkspaceChanged: (manager: unknown, cwd: string | undefined) => boolean;
  }> {
    const mod = (await import("../../../../lib/pi/hooks/mutation-result.ts")) as unknown as Record<string, unknown>;
    assert.equal(typeof mod["noteCiePathChanged"], "function", "noteCiePathChanged helper must exist");
    assert.equal(typeof mod["noteCieWorkspaceChanged"], "function", "noteCieWorkspaceChanged helper must exist");
    return mod as never;
  }

  function scratchProject(): { root: string; storePath: string; cleanup(): void } {
    const root = mkdtempSync(join(tmpdir(), "pi-cie-notify-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
    writeFileSync(join(root, "src", "a.ts"), "export function alphaV1(): string { return \"a\"; }\n");
    const storeRoot = mkdtempSync(join(tmpdir(), "pi-cie-notify-store-"));
    return {
      root,
      storePath: join(storeRoot, "cie.db"),
      cleanup: () => { rmSync(root, { recursive: true, force: true }); rmSync(storeRoot, { recursive: true, force: true }); },
    };
  }

  test("a proven edit path notes the primed workspace and the debounced refresh serves the new bytes", async () => {
    const { noteCiePathChanged } = await cieHelpers();
    const proj = scratchProject();
    const manager = createCieIndexManager({ storePath: proj.storePath, debounceMs: 10 });
    try {
      const opened = await manager.openWorkspace({ root: proj.root });
      assert.equal(opened.status, "ready");
      assert.equal((await manager.refreshWorkspace(proj.root)).status, "refreshed");

      writeFileSync(join(proj.root, "src", "a.ts"), "export function alphaV2(): string { return \"a2\"; }\n");
      assert.equal(noteCiePathChanged(manager, proj.root, join(proj.root, "src", "a.ts")), true);
      await manager.whenIdle(proj.root);
      const got = await manager.getWorkspaceSnapshot(proj.root);
      assert.equal(got.status, "fresh");
      assert.ok(got.status === "fresh" && got.snapshot.files.get("src/a.ts")?.includes("alphaV2"), "manager refreshed to the edited bytes");

      // A path outside every primed workspace notes nothing.
      assert.equal(noteCiePathChanged(manager, proj.root, join(tmpdir(), "elsewhere.ts")), false);
    } finally {
      await manager.close().catch(() => undefined);
      proj.cleanup();
    }
  });

  test("notifiers no-op without a primed workspace: they never force an index build", async () => {
    const { noteCiePathChanged, noteCieWorkspaceChanged } = await cieHelpers();
    const proj = scratchProject();
    const manager = createCieIndexManager({ storePath: proj.storePath, debounceMs: 10 });
    try {
      // Registered but never refreshed: noting must not schedule a build.
      assert.equal((await manager.openWorkspace({ root: proj.root })).status, "ready");
      assert.equal(noteCiePathChanged(manager, proj.root, "src/a.ts"), false);
      assert.equal(noteCieWorkspaceChanged(manager, proj.root), false);
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(existsSync(proj.storePath), false, "no store was opened by a mutation note");
      assert.equal(manager.status().workspaces[0]?.manifestRevision, null);
    } finally {
      await manager.close().catch(() => undefined);
      proj.cleanup();
    }
  });

  test("the workspace notifier (bash path) dirties only the primed workspace containing cwd", async () => {
    const { noteCieWorkspaceChanged } = await cieHelpers();
    const proj = scratchProject();
    const manager = createCieIndexManager({ storePath: proj.storePath, debounceMs: 10 });
    try {
      assert.equal((await manager.openWorkspace({ root: proj.root })).status, "ready");
      assert.equal((await manager.refreshWorkspace(proj.root)).status, "refreshed");
      writeFileSync(join(proj.root, "src", "a.ts"), "export function alphaBash(): string { return \"b\"; }\n");
      assert.equal(noteCieWorkspaceChanged(manager, join(proj.root, "src")), true);
      await manager.whenIdle(proj.root);
      const got = await manager.getWorkspaceSnapshot(proj.root);
      assert.ok(got.status === "fresh" && got.snapshot.files.get("src/a.ts")?.includes("alphaBash"), JSON.stringify(got.status));
      assert.equal(noteCieWorkspaceChanged(manager, tmpdir()), false, "an unrelated cwd notes nothing");
    } finally {
      await manager.close().catch(() => undefined);
      proj.cleanup();
    }
  });
});

describe("CIE bash invalidation (verifier A/B): explicit workdir target and read-only skip", () => {
  interface TwoRoots { base: string; sessionRoot: string; targetRoot: string; storePath: string; cleanup(): void }
  function twoRoots(): TwoRoots {
    const base = mkdtempSync(join(tmpdir(), "pi-cie-bash-wd-"));
    const sessionRoot = join(base, "session-wt");
    const targetRoot = join(base, "target-wt");
    const storeRoot = mkdtempSync(join(tmpdir(), "pi-cie-bash-wd-store-"));
    for (const root of [sessionRoot, targetRoot]) {
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
      writeFileSync(join(root, "src", "a.ts"), "export function alphaV1(): string { return \"a\"; }\n");
    }
    return { base, sessionRoot, targetRoot, storePath: join(storeRoot, "cie.db"), cleanup: () => { rmSync(base, { recursive: true, force: true }); rmSync(storeRoot, { recursive: true, force: true }); } };
  }

  async function setupBash(roots: TwoRoots) {
    const { noteCieWorkspaceChanged } = (await import("../../../../lib/pi/hooks/mutation-result.ts")) as unknown as { noteCieWorkspaceChanged: (m: unknown, cwd: string | undefined) => boolean };
    const manager = createCieIndexManager({ storePath: roots.storePath, debounceMs: 10 });
    assert.equal((await manager.openWorkspace({ root: roots.sessionRoot })).status, "ready");
    assert.equal((await manager.openWorkspace({ root: roots.targetRoot })).status, "ready");
    assert.equal((await manager.refreshWorkspace(roots.sessionRoot)).status, "refreshed");
    assert.equal((await manager.refreshWorkspace(roots.targetRoot)).status, "refreshed");
    const host = createFakeHost();
    registerBashResultHook(host.pi as never, {
      features: () => ({ outputShaping: false, recall: false }),
      recallService: () => undefined,
      scope: () => ({ workspaceId: "ws", sessionId: "s", branchId: "main" }),
      onSuccessfulBash: (cwd) => { noteCieWorkspaceChanged(manager, cwd ?? roots.sessionRoot); },
    });
    const pendingOf = (root: string) => manager.status(root).workspaces[0]?.pending;
    const revisionOf = (root: string) => manager.status(root).workspaces[0]?.manifestRevision;
    return { manager, host, pendingOf, revisionOf };
  }

  function bashToolResult(callId: string, command: string, workdir?: string): Record<string, unknown> {
    return {
      type: "tool_result", toolName: "bash", toolCallId: callId,
      input: workdir === undefined ? { command } : { command, workdir },
      content: [{ type: "text", text: "ok\n" }], isError: false,
      structuredContent: { output: "ok\n", truncated: false, exit_code: 0 },
    };
  }

  test("relative workdir: the target worktree is noted/refreshed and the session root is not moved", async () => {
    const roots = twoRoots();
    const { manager, host, pendingOf, revisionOf } = await setupBash(roots);
    try {
      const sessionRev = revisionOf(roots.sessionRoot);
      const targetRev = revisionOf(roots.targetRoot);
      writeFileSync(join(roots.targetRoot, "src", "a.ts"), "export function targetOnlyFn(): string { return \"t\"; }\n");
      await emit(host, "tool_result", bashToolResult("bash-wd-1", "make generate", "../target-wt"), { cwd: roots.sessionRoot });
      assert.equal(pendingOf(roots.targetRoot), true, "target worktree must be marked changed");
      assert.equal(pendingOf(roots.sessionRoot), false, "session root must not be noted");
      await manager.whenIdle(roots.targetRoot);
      const got = await manager.getWorkspaceSnapshot(roots.targetRoot);
      assert.ok(got.status === "fresh" && got.snapshot.files.get("src/a.ts")?.includes("targetOnlyFn"), "target refreshed to new bytes");
      assert.ok((revisionOf(roots.targetRoot) ?? 0) > (targetRev ?? 0), "target revision moved");
      assert.equal(revisionOf(roots.sessionRoot), sessionRev, "session revision unchanged");
      assert.equal(pendingOf(roots.sessionRoot), false);
    } finally { await manager.close().catch(() => undefined); roots.cleanup(); }
  });

  test("absolute workdir with a redirection (possible mutation) still notes the resolved target", async () => {
    const roots = twoRoots();
    const { manager, host, pendingOf } = await setupBash(roots);
    try {
      writeFileSync(join(roots.targetRoot, "src", "a.ts"), "export function absTargetFn(): string { return \"t\"; }\n");
      await emit(host, "tool_result", bashToolResult("bash-wd-2", "node gen.mjs > gen.log", roots.targetRoot), { cwd: roots.sessionRoot });
      assert.equal(pendingOf(roots.targetRoot), true, "redirection command must count as possible mutation");
      assert.equal(pendingOf(roots.sessionRoot), false);
      await manager.whenIdle(roots.targetRoot);
      const got = await manager.getWorkspaceSnapshot(roots.targetRoot);
      assert.ok(got.status === "fresh" && got.snapshot.files.get("src/a.ts")?.includes("absTargetFn"));
    } finally { await manager.close().catch(() => undefined); roots.cleanup(); }
  });

  test("provably read-only single commands (pwd/ls/cat/git status/...) do not note any workspace", async () => {
    const roots = twoRoots();
    const { manager, host, pendingOf, revisionOf } = await setupBash(roots);
    try {
      const sessionRev = revisionOf(roots.sessionRoot);
      const targetRev = revisionOf(roots.targetRoot);
      const readOnly = ["pwd", "ls -la", "cat src/a.ts", "head -5 src/a.ts", "wc -l src/a.ts", "git status --short", "git branch --show-current", "grep -rn alpha src", "rg alpha src", "find src -name a.ts", "echo hello", "node -v", "true"];
      for (const [i, command] of readOnly.entries()) {
        await emit(host, "tool_result", bashToolResult(`bash-ro-${i}`, command, roots.targetRoot), { cwd: roots.sessionRoot });
        assert.equal(pendingOf(roots.targetRoot), false, `${JSON.stringify(command)} must not note the target`);
        assert.equal(pendingOf(roots.sessionRoot), false, `${JSON.stringify(command)} must not note the session root`);
      }
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(revisionOf(roots.sessionRoot), sessionRev);
      assert.equal(revisionOf(roots.targetRoot), targetRev);
    } finally { await manager.close().catch(() => undefined); roots.cleanup(); }
  });

  test("every git diff/show/log form notes the target workspace (conservative allowlist: no driver-flag exceptions)", async () => {
    const roots = twoRoots();
    const { manager, host, pendingOf } = await setupBash(roots);
    try {
      const possibleMutations = [
        "git diff --function-context",
        "git diff",
        "git show HEAD",
        "git show",
        "git log -p -1",
        "git log --stat -1",
        "git log --patch -1",
        // Formerly-"safe" flag forms and obscure options count too: the
        // allowlist proves nothing about diff/log/show at all.
        "git diff --no-ext-diff --no-textconv --function-context -- main.ts",
        "git show --no-ext-diff --no-textconv HEAD",
        "git log -p --no-ext-diff --no-textconv -1",
        "git log --stat --no-ext-diff --no-textconv -1",
        "git log --oneline -3",
        "git log --check -1",
        "git diff --check",
        "git log --binary -1",
        "git log -SAfter -1",
        "git log -L 1,1:a.ts -1",
        "git log --format=oneline -1",
        "git diff --name-width=40 --output=local.patch",
      ];
      for (const [i, command] of possibleMutations.entries()) {
        await emit(host, "tool_result", bashToolResult(`bash-gitdrivers-${i}`, command, roots.targetRoot), { cwd: roots.sessionRoot });
        assert.equal(pendingOf(roots.targetRoot), true, `${JSON.stringify(command)} must note the target (only git status / git branch --show-current are provably read-only)`);
        assert.equal(pendingOf(roots.sessionRoot), false);
        await manager.whenIdle(roots.targetRoot);
      }
    } finally { await manager.close().catch(() => undefined); roots.cleanup(); }
  });
});

describe("T8 evidence invalidation + verified mutation evidence (mutation hook)", () => {
  function t8Root(): { root: string; cleanup(): void } {
    const root = mkdtempSync(join(tmpdir(), "pi-t8-mutation-"));
    mkdirSync(join(root, "src"), { recursive: true });
    return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
  }
  function t8Ctx(root: string): Record<string, unknown> {
    return { cwd: root, sessionManager: { getSessionId: () => "s-t8", getLeafId: () => "leaf-t8" } };
  }
  function t8Setup(root: string) {
    const evidence = createEvidenceRegistry();
    const delivered = createDeliveredFunctions();
    const snapshots = createReadSnapshots();
    const host = createFakeHost();
    registerMutationResultHook(host.pi as never, createMutationTracker(), {
      evidence,
      delivered,
      snapshots,
      contextReuse: () => true,
    });
    return { evidence, delivered, snapshots, host, root };
  }
  test("a proven edit invalidates evidence/delivered/snapshot for that file; a denial does not", async () => {
    const { root, cleanup } = t8Root();
    try {
      writeFileSync(join(root, "src/a.ts"), "export const v = 1;\n", "utf8");
      const s = t8Setup(root);
      const { fingerprintDeliveredLines } = await import("../../../../lib/context/delivered-functions.ts");
      s.evidence.record({ workspace: root, path: "src/a.ts", startLine: 1, endLine: 1, contentHash: fingerprintDeliveredLines(["export const v = 1;"]), sourceTool: "read", complete: true, freshnessClass: "verified-range", sessionId: "s-t8", branchId: "leaf-t8", observedInTranscript: true });
      s.delivered.record(root, "src/a.ts", { startLine: 1, endLine: 1, fingerprint: fingerprintDeliveredLines(["export const v = 1;"]) });
      s.snapshots.record("src/a.ts", Buffer.from("export const v = 1;\n"), root);
      // denial / no-op: nothing invalidated
      await emit(s.host, "tool_result", eventFor("edit", { path: "src/a.ts", isError: true, contentText: "denied" }), t8Ctx(root));
      assert.equal(s.evidence.size(), 1, "denial invalidates nothing");
      assert.equal(s.delivered.lookup(root, "src/a.ts").length, 1);
      // proven edit (input shape of the native edit; final bytes on disk already changed)
      const event = eventFor("edit", { path: "src/a.ts" });
      event["input"] = { path: "src/a.ts", edits: [{ oldText: "export const v = 1;", newText: "export const v = 2;" }] };
      await emit(s.host, "tool_result", event, t8Ctx(root));
      assert.equal(s.evidence.byEvidenceId(s.evidence.candidates({ workspace: root, path: "src/a.ts", sessionId: "s-t8", branchId: "leaf-t8" })[0]?.evidenceId ?? "missing"), undefined, "pre-edit evidence id invalidated (replaced only by a verified mint, checked separately)");
      assert.equal(s.delivered.lookup(root, "src/a.ts").length, 0, "delivered block cleared");
      assert.equal(s.snapshots.lookup("src/a.ts", root), undefined, "snapshot forgotten on proven edit");
    } finally { cleanup(); }
  });

  test("verified whole-file Write mints evidence only when final bytes equal the model-visible args", async () => {
    const { root, cleanup } = t8Root();
    try {
      const content = "export const w = 42;\n";
      writeFileSync(join(root, "src/w.ts"), content, "utf8");
      const s = t8Setup(root);
      const event = eventFor("write", { path: "src/w.ts" });
      event["input"] = { path: "src/w.ts", content };
      await emit(s.host, "tool_result", event, t8Ctx(root));
      const entries = s.evidence.candidates({ workspace: root, path: "src/w.ts", sessionId: "s-t8", branchId: "leaf-t8" });
      assert.equal(entries.length, 1, "verified write mints one evidence record");
      assert.equal(entries[0]?.sourceTool, "write");
      assert.equal(entries[0]?.startLine, 1);
      assert.equal(entries[0]?.endLine, 1);
      assert.equal(typeof entries[0]?.evidenceId, "string");
      // mismatch: args say other bytes than disk -> mint nothing (and prior record invalidated)
      const bad = eventFor("write", { path: "src/w.ts", toolCallId: "write-bad" });
      bad["input"] = { path: "src/w.ts", content: "export const w = 99;\n" };
      await emit(s.host, "tool_result", bad, t8Ctx(root));
      assert.equal(s.evidence.candidates({ workspace: root, path: "src/w.ts", sessionId: "s-t8", branchId: "leaf-t8" }).length, 0, "mismatched final bytes mint nothing");
    } finally { cleanup(); }
  });

  test("verified single-range Edit mints its range; ambiguous/failed/partial mint nothing", async () => {
    const { root, cleanup } = t8Root();
    try {
      // final bytes on disk already carry the replacement (the hook proves args vs disk)
      writeFileSync(join(root, "src/e.ts"), "const a = 1;\nconst b = 3;\n", "utf8");
      const s = t8Setup(root);
      const ok = eventFor("edit", { path: "src/e.ts" });
      ok["input"] = { path: "src/e.ts", edits: [{ oldText: "const b = 2;", newText: "const b = 3;" }] };
      await emit(s.host, "tool_result", ok, t8Ctx(root));
      const entries = s.evidence.candidates({ workspace: root, path: "src/e.ts", sessionId: "s-t8", branchId: "leaf-t8" });
      assert.equal(entries.length, 1, "single-range verified edit mints");
      assert.equal(entries[0]?.startLine, 2);
      assert.equal(entries[0]?.endLine, 2);
      // ambiguous newText occurs twice on disk -> no mint
      writeFileSync(join(root, "src/e.ts"), "const b = 3;\nconst b = 3;\n", "utf8");
      const amb = eventFor("edit", { path: "src/e.ts", toolCallId: "edit-amb" });
      amb["input"] = { path: "src/e.ts", edits: [{ oldText: "const b = 2;", newText: "const b = 3;" }] };
      await emit(s.host, "tool_result", amb, t8Ctx(root));
      assert.equal(s.evidence.candidates({ workspace: root, path: "src/e.ts", sessionId: "s-t8", branchId: "leaf-t8" }).length, 0, "ambiguous occurrence mints nothing");
      // multi-edit batch -> no mint (conservative single-range subset)
      const multi = eventFor("edit", { path: "src/e.ts", toolCallId: "edit-multi" });
      multi["input"] = { path: "src/e.ts", edits: [{ oldText: "x", newText: "const b = 3;" }, { oldText: "y", newText: "const b = 3;" }] };
      await emit(s.host, "tool_result", multi, t8Ctx(root));
      assert.equal(s.evidence.candidates({ workspace: root, path: "src/e.ts", sessionId: "s-t8", branchId: "leaf-t8" }).length, 0);
      // partial rewrite: edited file invalidated, nothing minted
      const rw = {
        type: "tool_result", toolName: "rewrite", toolCallId: "rw-t8",
        input: { planRef: "p" }, content: [{ type: "text", text: "partial" }], isError: true,
        details: { outcome: "error", files: [{ path: "src/e.ts", status: "edited" }, { path: "src/e.ts", status: "failed" }], edited: 1, failed: 1 },
      };
      await emit(s.host, "tool_result", rw, t8Ctx(root));
      assert.equal(s.evidence.candidates({ workspace: root, path: "src/e.ts", sessionId: "s-t8", branchId: "leaf-t8" }).length, 0, "rewrite never mints in this slice");
      void splitDeliveredLines;
    } finally { cleanup(); }
  });

  test("nested mutation args mint nothing; gate-off mints nothing but still invalidates", async () => {
    const { root, cleanup } = t8Root();
    try {
      writeFileSync(join(root, "src/n.ts"), "export const n = 1;\n", "utf8");
      // nested
      const evidence1 = createEvidenceRegistry();
      const host1 = createFakeHost();
      registerMutationResultHook(host1.pi as never, createMutationTracker(), { evidence: evidence1, contextReuse: () => true, isNestedCall: () => true });
      const nestedEvent = eventFor("write", { path: "src/n.ts" });
      nestedEvent["input"] = { path: "src/n.ts", content: "export const n = 1;\n" };
      await emit(host1, "tool_result", nestedEvent, t8Ctx(root));
      assert.equal(evidence1.size(), 0, "nested/codemode args are not model-visible");
      // gate off
      const evidence2 = createEvidenceRegistry();
      const host2 = createFakeHost();
      registerMutationResultHook(host2.pi as never, createMutationTracker(), { evidence: evidence2, contextReuse: () => false });
      const offEvent = eventFor("write", { path: "src/n.ts", toolCallId: "w-off" });
      offEvent["input"] = { path: "src/n.ts", content: "export const n = 1;\n" };
      await emit(host2, "tool_result", offEvent, t8Ctx(root));
      assert.equal(evidence2.size(), 0, "gate off mints nothing");
    } finally { cleanup(); }
  });
});

describe("CIE nested-workspace notifiers (independent verify blocker 1): most specific primed workspace wins", () => {
  async function setupNested() {
    const { noteCiePathChanged, noteCieWorkspaceChanged } = await import("../../../../lib/pi/hooks/mutation-result.ts");
    const base = mkdtempSync(join(tmpdir(), "pi-cie-nested-"));
    const parent = join(base, "parent");
    const nested = join(parent, "nested");
    const storeRoot = mkdtempSync(join(tmpdir(), "pi-cie-nested-store-"));
    for (const root of [parent, nested]) {
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
      writeFileSync(join(root, "src", "a.ts"), "export function alphaV1(): string { return \"a\"; }\n");
    }
    const manager = createCieIndexManager({ storePath: join(storeRoot, "cie.db"), debounceMs: 10 });
    // Parent registered/primed FIRST: two correct helpers must not stop at it.
    assert.equal((await manager.openWorkspace({ root: parent })).status, "ready");
    assert.equal((await manager.openWorkspace({ root: nested })).status, "ready");
    assert.equal((await manager.refreshWorkspace(parent)).status, "refreshed");
    assert.equal((await manager.refreshWorkspace(nested)).status, "refreshed");
    const pendingOf = (root: string) => manager.status(root).workspaces[0]?.pending;
    const cleanup = async () => { await manager.close().catch(() => undefined); rmSync(base, { recursive: true, force: true }); rmSync(storeRoot, { recursive: true, force: true }); };
    return { noteCiePathChanged, noteCieWorkspaceChanged, manager, parent, nested, pendingOf, cleanup };
  }

  test("noteCieWorkspaceChanged with workdir=nested notes nested only, not the parent", async () => {
    const s = await setupNested();
    try {
      assert.equal(s.noteCieWorkspaceChanged(s.manager, s.nested), true);
      assert.equal(s.pendingOf(s.nested), true, "nested workspace must be marked changed");
      assert.equal(s.pendingOf(s.parent), false, "parent workspace must stay clean");
    } finally { await s.cleanup(); }
  });

  test("noteCiePathChanged for a nested path notes nested only (absolute and parent-relative)", async () => {
    const s = await setupNested();
    try {
      assert.equal(s.noteCiePathChanged(s.manager, s.parent, join(s.nested, "src", "a.ts")), true);
      assert.equal(s.pendingOf(s.nested), true, "nested workspace must be marked changed for its own file");
      assert.equal(s.pendingOf(s.parent), false, "parent workspace must stay clean for a nested file");
      await s.manager.whenIdle(s.nested);
      assert.equal(s.pendingOf(s.parent), false);
      assert.equal(s.noteCiePathChanged(s.manager, s.parent, "nested/src/a.ts"), true);
      assert.equal(s.pendingOf(s.nested), true);
      assert.equal(s.pendingOf(s.parent), false);
    } finally { await s.cleanup(); }
  });
});

describe("read-only bash predicate (independent verify blocker 2): write-capable options are possible mutations", () => {
  test("Git allowlist is minimal: every git log/diff/show form is a possible mutation, flags or not", () => {
    const forms = [
      "git log -p --grep --no-textconv --no-ext-diff -1",
      "git log --binary -1",
      "git log --binary -- --no-ext-diff --no-textconv",
      "git log -p -W --no-ext-diff --no-textconv -1",
      "git log -p --diff-merges=first-parent --no-ext-diff --no-textconv -1",
      "git log --compact-summary --no-ext-diff --no-textconv -1",
      "git log --patch-with-stat --no-ext-diff --no-textconv -1",
      "git log --dirstat=files --no-ext-diff --no-textconv -1",
      "git log --pretty --output=report -1",
      "git log --color-moved --output=report -1",
      "git log --no-textconv --no-ext-diff -U --output=report -1",
      "git log -SAfter --no-ext-diff --no-textconv -1",
      "git log -GAfter --no-ext-diff --no-textconv -1",
      "git log -L 1,1:a.ts --no-ext-diff --no-textconv -1",
      "git log --check -1",
      "git log --check --no-ext-diff --no-textconv -1",
      "git diff --check",
      "git log --oneline -3",
      "git log --format=oneline -3",
      "git log --name-width=40 -1",
      "git diff --name-width=40 --output=local.patch",
      "git log",
      "git diff",
      "git show HEAD",
      "git diff --no-ext-diff --no-textconv",
      "git show --no-ext-diff --no-textconv HEAD",
      "git log -p --no-ext-diff --no-textconv -1",
    ];
    for (const command of forms) {
      assert.equal(isProvablyReadOnlyBashCommand(command), false, command);
    }
  });

  test("only git status (recognised forms) and exact git branch --show-current stay provably read-only", () => {
    for (const command of [
      "git status",
      "git status --short",
      "git status -uno",
      "git status -u",
      "git status --untracked-files=no",
      "git status --porcelain",
      "git status --branch --ahead-behind",
      "git branch --show-current",
      "git -C /repo status --short",
      "git -C /repo branch --show-current",
    ]) {
      assert.equal(isProvablyReadOnlyBashCommand(command), true, command);
    }
    for (const command of [
      // Verbose status can emit a patch (`diff --git ...` for a staged file),
      // so it counts as a possible mutation like the diff-producing forms.
      "git status -v",
      "git status --verbose",
      "git status -sv",
      "git status --verbose --short",
      "git status --output=local.patch",
      "git status --unknown-option",
      "git branch",
      "git branch -a",
      "git branch --show-current --force",
      "git rev-parse HEAD",
      "git ls-files",
    ]) {
      assert.equal(isProvablyReadOnlyBashCommand(command), false, command);
    }
  });

  test("write-capable option forms are NOT provably read-only", () => {
    const writeCapable = [
      "git diff --output=local.patch -- main.ts",
      "git diff --output local.patch -- main.ts",
      "git log --output=local.patch -1",
      "git show --output=local.patch HEAD",
      "git status --output=local.patch",
      "git diff --ext-diff HEAD",
      "git diff --textconv HEAD",
      "git diff -o local.patch",
      "rg --pre cat alpha src",
      "rg --pre=cat alpha src",
      "rg --pre-glob ts alpha src",
      "rg --unknown-option alpha src",
      "find src -fprint out.txt",
      "find src -fprint0 out.txt",
      "find src -fprintf out.txt %p",
      "find src -delete",
      "sed -i s/a/b/ src/a.ts",
      "ls --output=x",
      "cat --output=x src/a.ts",
      "grep --output=x alpha src",
      "git log --open-files-in-pager=cat -1",
      // Boolean-flag neighbours must not swallow a following write option as their value.
      "git diff --function-context --output=local.patch -- main.ts",
      "git diff --function-context --output local.patch -- main.ts",
      "git diff --function-context --ext-diff HEAD",
      "git log --invert-grep --output=local.patch -1",
      "git show --output=local.patch HEAD",
      "git log --oneline --output local.patch -1",
      "git diff -o=local.patch HEAD",
      // Configured diff.external / textconv drivers (repo config or gitattributes)
      // can execute/write on plain diff, show, and patch-producing log forms.
      "git diff --function-context",
      "git diff",
      "git diff HEAD",
      "git diff --stat main.ts",
      "git diff --cached",
      "git show HEAD",
      "git show",
      "git show --stat HEAD",
      "git diff --no-ext-diff HEAD",
      "git diff --no-textconv HEAD",
      "git diff --no-ext-diff -- main.ts",
      "git log -p -1",
      "git log -u -1",
      "git log --patch -1",
      "git log --stat -1",
      "git log --raw -1",
      "git log --name-only -1",
      "git log --no-ext-diff -p -1",
      "git log --no-textconv --patch -1",
      "git log --check -1",
      "git diff --check",
      "git show --check HEAD",
    ];
    for (const command of writeCapable) {
      assert.equal(isProvablyReadOnlyBashCommand(command), false, `${JSON.stringify(command)} must count as a possible mutation`);
    }
  });

  test("plain read forms stay provably read-only", () => {
    const readOnly = [
      "pwd", "ls -la", "cat src/a.ts", "head -5 src/a.ts", "tail -n 5 src/a.ts", "wc -l src/a.ts",
      "git status --short", "git status", "git branch --show-current",
      "grep -rn alpha src", "rg alpha src", "rg -n alpha src", "find src -name a.ts", "find src -name a.ts -type f",
      "echo hello", "node -v", "true",
      // Nearby read-only forms that must not churn a false-positive note.
      "grep -l plainFn main.ts",
      "grep -P plainFn main.ts",
      "grep -r plainFn src",
      "grep -rn plainFn src",
      "grep -L plainFn main.ts",
      "grep --files-with-matches plainFn main.ts",
      "grep --perl-regexp plainFn main.ts",
      "git status -uno",
      "git status -u",
      "git status -uno --short",
      "git status --untracked-files=no",
      "git status --porcelain=v1",
      "git status -s -b",
    ];
    for (const command of readOnly) {
      assert.equal(isProvablyReadOnlyBashCommand(command), true, `${JSON.stringify(command)} must stay read-only`);
    }
  });
});
