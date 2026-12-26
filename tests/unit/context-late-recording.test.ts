import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import type { Evidence } from "../../contracts/evidence.ts";
import { createDeliveredFunctions } from "../../lib/context/delivered-functions.ts";
import { createEvidenceRegistry } from "../../lib/context/evidence/registry.ts";
import {
  createReadSnapshots,
  hashRawBytes,
} from "../../lib/context/read-snapshots.ts";
import { createEditReplacementTool } from "../../lib/pi/tools/edit.ts";
import { createReadReplacementTool } from "../../lib/pi/tools/read.ts";
import { createSearchTool, type SearchToolDeps } from "../../lib/pi/tools/search.ts";
import type { WorkspaceResolution } from "../../lib/workspace/identity.ts";
import {
  createFixture,
  evidenceResult,
  fakeStructural,
  fakeTextual,
  refTo,
  sha256,
  type Fixture,
} from "./intelligence/support.ts";

/**
 * F15/S55 (T17): a tool operation that started before a compact/tree/session clear must not
 * record evidence/delivered/snapshot state into the cleared registries when its async work
 * finishes afterwards; the same operation with no intervening clear records normally.
 */

interface Registered {
  execute: (
    id: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const scratch: string[] = [];
function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-late-recording-"));
  scratch.push(root);
  return root;
}
after(() => {
  for (const root of scratch) rmSync(root, { recursive: true, force: true });
});
function write(root: string, relativePath: string, content: string): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

function toolContext(root: string): unknown {
  return {
    cwd: root,
    sessionManager: { getSessionId: () => "session-late", getLeafId: () => "leaf-late" },
  };
}

function workspaceOf(root: string): WorkspaceResolution {
  return { status: "resolved", workspace: { id: sha256(`workspace:${root}`), root } };
}

async function refreshDefinition(fixture: Fixture): Promise<Evidence> {
  return {
    id: "codegraph:src/session.ts:refreshSession",
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(sha256(`workspace:${fixture.root}`), await fixture.hash("src/session.ts"), "src/session.ts", 10, 12, "refreshSession")],
    name: "refreshSession",
    symbolKind: "function",
  };
}

describe("search late recording (F15)", () => {
  async function runSearch(clearWhileAwaiting: boolean): Promise<{ evidenceSize: number; deliveredCount: number }> {
    const fixture = await createFixture();
    try {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const definition = await refreshDefinition(fixture);
      const base = fakeStructural({
        search: (query) => evidenceResult(query.term === "refreshSession" ? [definition] : []),
      });
      const entered = deferred();
      const gate = deferred();
      const structural = {
        ...base,
        async search(ctx: Parameters<typeof base.search>[0], query: Parameters<typeof base.search>[1]) {
          entered.resolve();
          await gate.promise;
          return base.search(ctx, query);
        },
      };
      const deps: SearchToolDeps = {
        providers: () => ({ structural, textual: fakeTextual(() => evidenceResult([])) }),
        resolveWorkspace: async (cwd: string) => workspaceOf(cwd),
        allowedTools: () => ["read", "search"],
        defaults: () => ({ role: "worker", modelProfile: "universal" }),
        now: () => 0,
        delivered,
        evidence,
        contextReuse: () => true,
      };
      const tool = createSearchTool(deps) as unknown as Registered;
      const pending = tool.execute("call-search-late", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
      await entered.promise;
      if (clearWhileAwaiting) {
        evidence.clearAll();
        delivered.clearAll();
      }
      gate.resolve();
      await pending;
      return { evidenceSize: evidence.size(), deliveredCount: delivered.lookup(fixture.root, "src/session.ts").length };
    } finally {
      await fixture.cleanup();
    }
  }

  test("a search that finishes after a clear records neither evidence nor delivered blocks", async () => {
    const outcome = await runSearch(true);
    assert.equal(outcome.evidenceSize, 0);
    assert.equal(outcome.deliveredCount, 0);
  });

  test("a search with no intervening clear records both (PRESERVE)", async () => {
    const outcome = await runSearch(false);
    assert.equal(outcome.evidenceSize, 1);
    assert.equal(outcome.deliveredCount, 1);
  });
});

describe("read late recording (F15)", () => {
  test("a read snapshot is dropped when the registry is cleared while the host read is pending", async () => {
    const root = scratchRoot();
    const content = "alpha\nbeta\ngamma\n";
    write(root, "note.txt", content);
    const snapshots = createReadSnapshots();
    const tool = createReadReplacementTool({
      resolveWorkspace: async (cwd: string) => workspaceOf(cwd),
      snapshots,
    }) as unknown as Registered;
    const pending = tool.execute("call-read-snap", { path: "note.txt" }, undefined, undefined, toolContext(root));
    // The host read is a real async boundary: clearing now is while it is still pending.
    snapshots.clearAll();
    await pending;
    assert.equal(snapshots.lookup("note.txt", root), undefined);
  });

  test("a read snapshot is recorded when no clear intervenes (PRESERVE)", async () => {
    const root = scratchRoot();
    const content = "alpha\nbeta\ngamma\n";
    write(root, "note.txt", content);
    const snapshots = createReadSnapshots();
    const tool = createReadReplacementTool({
      resolveWorkspace: async (cwd: string) => workspaceOf(cwd),
      snapshots,
    }) as unknown as Registered;
    await tool.execute("call-read-snap-ok", { path: "note.txt" }, undefined, undefined, toolContext(root));
    assert.equal(snapshots.lookup("note.txt", root), hashRawBytes(Buffer.from(content, "utf8")));
  });

  async function runReadEvidence(clearWhileAwaiting: boolean): Promise<number> {
    const root = scratchRoot();
    write(root, "note.txt", "alpha\nbeta\ngamma\n");
    const evidence = createEvidenceRegistry();
    const entered = deferred();
    const gate = deferred();
    let resolveCalls = 0;
    const tool = createReadReplacementTool({
      resolveWorkspace: async (cwd: string) => {
        resolveCalls += 1;
        if (resolveCalls === 1) {
          entered.resolve();
          await gate.promise;
        }
        return workspaceOf(cwd);
      },
      evidence,
      contextReuse: () => true,
    }) as unknown as Registered;
    const pending = tool.execute("call-read-ev", { path: "note.txt" }, undefined, undefined, toolContext(root));
    await entered.promise;
    if (clearWhileAwaiting) evidence.clearAll();
    gate.resolve();
    await pending;
    return evidence.size();
  }

  test("read evidence is dropped when cleared while the read is awaiting workspace resolution", async () => {
    assert.equal(await runReadEvidence(true), 0);
  });

  test("read evidence is recorded when no clear intervenes (PRESERVE)", async () => {
    assert.equal(await runReadEvidence(false), 1);
  });
});

describe("edit late snapshot recording (F15)", () => {
  const SAMPLE = "ALPHA\nBETA\nGAMMA\n";

  test("a delegated (host) edit's snapshot refresh is dropped after a clear during the host edit", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", SAMPLE);
    const snapshots = createReadSnapshots();
    const entered = deferred();
    const gate = deferred();
    const tool = createEditReplacementTool({
      snapshots,
      editDefinition: () => ({
        execute: async (_id: string, params: { path: string }) => {
          entered.resolve();
          await gate.promise;
          writeFileSync(join(root, params.path), "ALPHA\nCHANGED\nGAMMA\n", "utf8");
          return { content: [{ type: "text", text: "ok" }] };
        },
      }) as never,
    }) as unknown as Registered;
    const pending = tool.execute(
      "call-edit-host",
      { path: "sample.txt", edits: [{ oldText: "BETA", newText: "CHANGED" }] },
      undefined,
      undefined,
      { cwd: root },
    );
    await entered.promise;
    snapshots.clearAll();
    gate.resolve();
    await pending;
    assert.equal(snapshots.lookup("sample.txt", root), undefined);
  });

  test("a delegated (host) edit's snapshot refresh is recorded with no clear (PRESERVE)", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", SAMPLE);
    const snapshots = createReadSnapshots();
    const tool = createEditReplacementTool({
      snapshots,
      editDefinition: () => ({
        execute: async (_id: string, params: { path: string }) => {
          writeFileSync(join(root, params.path), "ALPHA\nCHANGED\nGAMMA\n", "utf8");
          return { content: [{ type: "text", text: "ok" }] };
        },
      }) as never,
    }) as unknown as Registered;
    await tool.execute(
      "call-edit-host-ok",
      { path: "sample.txt", edits: [{ oldText: "BETA", newText: "CHANGED" }] },
      undefined,
      undefined,
      { cwd: root },
    );
    assert.equal(
      snapshots.lookup("sample.txt", root),
      hashRawBytes(Buffer.from("ALPHA\nCHANGED\nGAMMA\n", "utf8")),
    );
  });

  test("an owned edit's snapshot record is dropped after a clear during its write", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", SAMPLE);
    const snapshots = createReadSnapshots();
    const entered = deferred();
    const gate = deferred();
    const tool = createEditReplacementTool({
      snapshots,
      fileIo: {
        writeFile: async (absolutePath: string, content: string) => {
          entered.resolve();
          await gate.promise;
          writeFileSync(absolutePath, content, "utf8");
        },
      },
    }) as unknown as Registered;
    const pending = tool.execute(
      "call-edit-owned",
      { path: "sample.txt", edits: [{ range: { startLine: 2, endLine: 2 }, content: "CHANGED" }] },
      undefined,
      undefined,
      { cwd: root },
    );
    await entered.promise;
    snapshots.clearAll();
    gate.resolve();
    await pending;
    assert.equal(snapshots.lookup("sample.txt", root), undefined);
  });

  test("an owned edit's snapshot record happens with no clear (PRESERVE)", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", SAMPLE);
    const snapshots = createReadSnapshots();
    const tool = createEditReplacementTool({ snapshots }) as unknown as Registered;
    await tool.execute(
      "call-edit-owned-ok",
      { path: "sample.txt", edits: [{ range: { startLine: 2, endLine: 2 }, content: "CHANGED" }] },
      undefined,
      undefined,
      { cwd: root },
    );
    assert.equal(
      snapshots.lookup("sample.txt", root),
      hashRawBytes(Buffer.from("ALPHA\nCHANGED\nGAMMA\n", "utf8")),
    );
  });
});
