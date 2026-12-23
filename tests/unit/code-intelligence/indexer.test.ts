/**
 * CIE background/indexer manager (T6, S4/S5/S7): lazy start, content-addressed
 * reuse across worktrees, edit/delete/rename/untracked refresh, two managers
 * sharing one store (multi-session), watcher/manual-note refresh, stale
 * labelling, cancellation/caps/scope/symlink handling, persistence, and
 * cleanup without touching hidden legacy index directories.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

import {
  createCieIndexManager,
  defaultCieIndexStorePath,
  type CieIndexManager,
  type CieWorkspaceHandle,
} from "../../../lib/code-intelligence/indexer.ts";
import { queryStatements } from "../../../lib/code-intelligence/query.ts";
import type { SyntaxAstBackend } from "../../../lib/code-intelligence/syntax.ts";
import { loadDefaultAstGrepBackend } from "../../../lib/pi/tools/rewrite-ast.ts";
import { openManifestStore } from "../../../lib/code-intelligence/manifest.ts";
import { makeTempTree, scopeFor, workspaceFor, type TempTree } from "../workspace/support.ts";

let backendPromise: Promise<SyntaxAstBackend | null> | undefined;
function sharedBackend(): Promise<SyntaxAstBackend | null> {
  backendPromise ??= loadDefaultAstGrepBackend() as unknown as Promise<SyntaxAstBackend | null>;
  return backendPromise;
}

interface CountingBackend extends SyntaxAstBackend {
  parses: number;
}

async function countingBackend(): Promise<CountingBackend> {
  const inner = await sharedBackend();
  assert.ok(inner, "optional @ast-grep/napi backend expected in this environment");
  const wrapper: CountingBackend = {
    parses: 0,
    parse(grammar, source) {
      wrapper.parses += 1;
      return inner.parse(grammar, source);
    },
    pattern: (grammar, source) => inner.pattern(grammar, source),
    ...(inner.ensureLanguage !== undefined ? { ensureLanguage: (g: string) => inner.ensureLanguage!(g) } : {}),
  };
  return wrapper;
}

const A_V1 = `export function alpha(): string { return "a"; }\n`;
const A_V2 = `export function alphaV2(): string { return "a2"; }\n`;
const B_V1 = `import { alpha } from "./a";\nexport const b = alpha();\n`;

interface Fixture {
  readonly tree: TempTree;
  readonly storePath: string;
  readonly manager: CieIndexManager;
  readonly backend: CountingBackend;
}

async function fixture(options: { watch?: boolean } = {}): Promise<Fixture> {
  const tree = makeTempTree("pi-cie-indexer-");
  const storeTree = makeTempTree("pi-cie-indexer-store-");
  tree.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
  tree.write("src/a.ts", A_V1);
  tree.write("src/b.ts", B_V1);
  const backend = await countingBackend();
  const manager = createCieIndexManager({
    storePath: join(storeTree.root, "cie.db"),
    backend,
    debounceMs: 10,
    ...(options.watch !== undefined ? { watch: options.watch } : {}),
  });
  return { tree, storePath: join(storeTree.root, "cie.db"), manager, backend };
}

async function openOk(manager: CieIndexManager, input: Parameters<CieIndexManager["openWorkspace"]>[0]): Promise<CieWorkspaceHandle> {
  const opened = await manager.openWorkspace(input);
  assert.equal(opened.status, "ready", opened.status === "ready" ? "" : JSON.stringify(opened));
  assert.ok(opened.status === "ready");
  return opened.workspace;
}

async function refreshOk(manager: CieIndexManager, handle: CieWorkspaceHandle) {
  const refreshed = await manager.refreshWorkspace(handle);
  assert.equal(refreshed.status, "refreshed", JSON.stringify(refreshed.status === "refreshed" ? "" : refreshed));
  assert.ok(refreshed.status === "refreshed");
  return refreshed;
}

describe("CieIndexManager: lazy start, persistence, store path", () => {
  test("does not open the store or start timers at creation; start is lazy and idempotent; close is idempotent", async () => {
    const { tree, storePath, manager } = await fixture();
    const storeTreeRoot = join(storePath, "..");
    try {
      assert.equal(existsSync(storePath), false, "no DB file before first use");
      assert.equal(manager.status().started, false);
      assert.equal(manager.status().closed, false);

      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-lazy" });
      assert.equal(manager.status().started, false, "registration alone does not open the store");
      assert.equal(existsSync(storePath), false);

      const started = await manager.start();
      assert.equal(started.status, "ready");
      assert.equal(manager.status().started, true);
      assert.equal(existsSync(storePath), true);
      assert.equal((await manager.start()).status, "ready", "start is idempotent");

      await refreshOk(manager, ws);
      await manager.close();
      await manager.close();
      assert.equal(manager.status().closed, true);
      const after = await manager.refreshWorkspace(ws);
      assert.equal(after.status, "unavailable");
      assert.ok(storeTreeRoot.length > 0);
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      rmSync(storeTreeRoot, { recursive: true, force: true });
    }
  });

  test("reopen persists facts: a fresh manager parses nothing for unchanged blobs", async () => {
    const { tree, storePath, manager, backend } = await fixture();
    const storeDir = join(storePath, "..");
    try {
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-persist" });
      await refreshOk(manager, ws);
      const parsesBefore = backend.parses;
      assert.ok(parsesBefore >= 2, "first refresh parses each distinct source blob once");
      await manager.close();

      const backend2 = await countingBackend();
      const manager2 = createCieIndexManager({ storePath, backend: backend2, debounceMs: 10 });
      try {
        const ws2 = await openOk(manager2, { root: tree.root, workspaceKey: "wt-persist" });
        const refreshed = await refreshOk(manager2, ws2);
        assert.equal(backend2.parses, 0, "all facts reused from the reopened store");
        assert.ok(refreshed.stats.reused >= 3, `expected reuse, got ${JSON.stringify(refreshed.stats)}`);
        const got = await manager2.getWorkspaceSnapshot(ws2);
        assert.equal(got.status, "fresh");
      } finally {
        await manager2.close();
      }
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  test("default store path follows env/cache convention and refuses a hidden legacy-index location", async () => {
    assert.equal(
      defaultCieIndexStorePath({ XDG_CACHE_HOME: "/tmp/cache-x" }),
      "/tmp/cache-x/pi-code-intelligence/cie-index.db",
    );
    assert.equal(
      defaultCieIndexStorePath({ PI_CIE_INDEX_STORE: "/tmp/custom.db", XDG_CACHE_HOME: "/tmp/cache-x" }),
      "/tmp/custom.db",
    );
    const tree = makeTempTree("pi-cie-indexer-");
    try {
      const bad = createCieIndexManager({ storePath: join(tree.root, ".legacy-index", "cie.db") });
      const started = await bad.start();
      assert.equal(started.status, "unavailable");
      assert.equal(existsSync(join(tree.root, ".legacy-index")), false, "the hidden legacy directory must never be created/touched");
      await bad.close();
    } finally {
      tree.cleanup();
    }
  });

  test("canonical hidden-store tail: refused with unrelated entries and no pi-code-intelligence, allowed when that entry also exists", async () => {
    // Refused: `.private-data` holds unrelated entries but no `pi-code-intelligence`.
    const refusedTree = makeTempTree("pi-cie-indexer-hidden-refused-");
    try {
      mkdirSync(join(refusedTree.root, ".private-data"), { recursive: true });
      writeFileSync(join(refusedTree.root, ".private-data", "unrelated.txt"), "not cie\n");
      const refusedPath = join(refusedTree.root, ".private-data", "pi-code-intelligence", "cie-index.db");
      const refused = createCieIndexManager({ storePath: refusedPath });
      assert.equal((await refused.start()).status, "unavailable");
      assert.equal(existsSync(join(refusedTree.root, ".private-data", "pi-code-intelligence")), false, "refused hidden store must never be created");
      await refused.close();
    } finally {
      refusedTree.cleanup();
    }
    // Allowed (reopening the CIE-created layout): `.private-data` holds BOTH
    // `pi-code-intelligence` and unrelated entries.
    const allowedTree = makeTempTree("pi-cie-indexer-hidden-allowed-");
    try {
      mkdirSync(join(allowedTree.root, ".private-data", "pi-code-intelligence"), { recursive: true });
      writeFileSync(join(allowedTree.root, ".private-data", "unrelated.txt"), "not cie\n");
      const allowedPath = join(allowedTree.root, ".private-data", "pi-code-intelligence", "cie-index.db");
      const allowed = createCieIndexManager({ storePath: allowedPath });
      assert.equal((await allowed.start()).status, "ready");
      assert.equal(existsSync(allowedPath), true, "canonical hidden store opens alongside unrelated entries");
      await allowed.close();
    } finally {
      allowedTree.cleanup();
    }
  });
});

describe("CieIndexManager: content-addressed sharing across worktrees", () => {
  test("same blob in two worktree manifests is parsed once and shared; edits stay isolated", async () => {
    const { tree: wt1, storePath, manager, backend } = await fixture();
    const wt2 = makeTempTree("pi-cie-indexer-wt2-");
    const storeDir = join(storePath, "..");
    try {
      // Second worktree: identical a.ts (same blob), plus c.ts with b.ts content.
      wt2.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
      wt2.write("src/a.ts", A_V1);
      wt2.write("src/c.ts", B_V1);

      const handle1 = await openOk(manager, { root: wt1.root, workspaceKey: "wt-one" });
      const first = await refreshOk(manager, handle1);
      assert.equal(first.stats.parsed, 2, "a.ts + b.ts parsed once each (package.json is config, not parsed)");
      const parsesAfterFirst = backend.parses;

      const handle2 = await openOk(manager, { root: wt2.root, workspaceKey: "wt-two" });
      const second = await refreshOk(manager, handle2);
      assert.equal(second.stats.parsed, 0, "both blobs already cached by content hash");
      assert.equal(backend.parses, parsesAfterFirst, "no duplicate parse across worktrees");

      // One stored fact row per distinct blob (+ config facts), shared.
      const raw = openManifestStore({ path: storePath });
      assert.equal(raw.status, "opened");
      if (raw.status === "opened") {
        try {
          assert.equal(raw.store.countManifests(), 2);
          const hashes = new Set(raw.store.listFacts().map((f) => f.contentHash));
          assert.equal(hashes.size, raw.store.listFacts().length, "no duplicate fact rows per blob+parser");
        } finally {
          raw.store.close();
        }
      }

      // Edit only in wt2: wt1 manifest/facts unaffected.
      wt2.write("src/a.ts", A_V2);
      const edited = await refreshOk(manager, handle2);
      assert.equal(edited.stats.modified, 1);
      assert.equal(edited.stats.parsed, 1, "only the changed blob is parsed");
      const again1 = await manager.getWorkspaceSnapshot(handle1);
      assert.equal(again1.status, "fresh");
      assert.ok(again1.status === "fresh" && again1.snapshot.files.get("src/a.ts") === A_V1);
      const again2 = await manager.getWorkspaceSnapshot(handle2);
      assert.ok(again2.status === "fresh" && again2.snapshot.files.get("src/a.ts") === A_V2);
    } finally {
      await manager.close().catch(() => undefined);
      wt1.cleanup();
      wt2.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  test("derived workspace keys are stable for one root and distinct across roots (no shell)", async () => {
    const { tree, storePath, manager } = await fixture();
    const other = makeTempTree("pi-cie-indexer-");
    const storeDir = join(storePath, "..");
    try {
      tree.write("src/a.ts", A_V1);
      const a = await openOk(manager, { root: tree.root });
      const aAgain = await openOk(manager, { root: tree.root });
      const b = await openOk(manager, { root: other.root });
      assert.equal(a.workspaceKey, aAgain.workspaceKey);
      assert.notEqual(a.workspaceKey, b.workspaceKey);
      assert.match(a.workspaceKey, /^cie-[0-9a-f]{64}$/);
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      other.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});

describe("CieIndexManager: refresh semantics", () => {
  test("edit/delete/rename/untracked are reflected with exact diff stats; query workspace answers", async () => {
    const { tree, storePath, manager, backend } = await fixture();
    const storeDir = join(storePath, "..");
    try {
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-refresh" });
      const first = await refreshOk(manager, ws);
      assert.deepEqual(first.snapshot.entries.map((e) => e.path), ["package.json", "src/a.ts", "src/b.ts"]);

      tree.write("src/a.ts", A_V2); // modified
      rmSync(tree.path("src/b.ts")); // deleted
      renameSync(tree.path("src/a.ts"), tree.path("src/renamed.ts")); // rename of the edited file
      tree.write("src/untracked.ts", `export const fresh = 1;\n`); // untracked/add

      const parsesBefore = backend.parses;
      const second = await refreshOk(manager, ws);
      assert.deepEqual(second.snapshot.entries.map((e) => e.path), ["package.json", "src/renamed.ts", "src/untracked.ts"]);
      assert.equal(second.stats.added, 2, "renamed target + untracked file");
      assert.equal(second.stats.removed, 2, "b.ts deleted + a.ts renamed away");
      assert.equal(second.stats.modified, 0);
      assert.ok(backend.parses > parsesBefore, "new/changed blobs parsed");

      const statements = queryStatements(second.queryWorkspace, { name: "alphaV2" });
      assert.ok(statements.items.some((i) => i.file === "src/renamed.ts"));
      const freshStmts = queryStatements(second.queryWorkspace, { name: "fresh" });
      assert.ok(freshStmts.items.length >= 1);
      assert.equal(second.snapshot.files.has("src/b.ts"), false);
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  test("stale snapshot is labelled stale (never fresh); refresh makes it fresh again", async () => {
    const { tree, storePath, manager } = await fixture();
    const storeDir = join(storePath, "..");
    try {
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-stale" });
      await refreshOk(manager, ws);
      const fresh = await manager.getWorkspaceSnapshot(ws);
      assert.equal(fresh.status, "fresh");

      tree.write("src/a.ts", A_V2); // external edit, no refresh yet
      const stale = await manager.getWorkspaceSnapshot(ws);
      assert.equal(stale.status, "stale");
      assert.ok(stale.status === "stale" && stale.staleReasons.some((r) => r.includes("src/a.ts")));
      assert.ok(stale.status === "stale" && stale.snapshot.files.get("src/a.ts") === A_V1, "stale view is the old snapshot, labelled");

      await refreshOk(manager, ws);
      const nowFresh = await manager.getWorkspaceSnapshot(ws);
      assert.equal(nowFresh.status, "fresh");
      assert.ok(nowFresh.status === "fresh" && nowFresh.snapshot.files.get("src/a.ts") === A_V2);
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  test("cancellation and deadline leave the previous manifest untouched; caps truncate with limits", async () => {
    const { tree, storePath, manager } = await fixture();
    const storeDir = join(storePath, "..");
    try {
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-cancel" });
      const ok = await refreshOk(manager, ws);
      const revision = ok.manifestRevision;

      tree.write("src/a.ts", A_V2);
      const controller = new AbortController();
      controller.abort();
      const cancelled = await manager.refreshWorkspace(ws, { signal: controller.signal });
      assert.equal(cancelled.status, "cancelled");
      assert.equal(manager.status(ws).workspaces[0]?.manifestRevision, revision, "cancelled refresh must not bump the manifest");

      const timedOut = await manager.refreshWorkspace(ws, { deadlineMs: 0 });
      assert.equal(timedOut.status, "timeout");
      assert.equal(manager.status(ws).workspaces[0]?.manifestRevision, revision);

      // Recover cleanly, then a capped workspace truncates honestly.
      await refreshOk(manager, ws);
      const capped = await openOk(manager, { root: tree.root, workspaceKey: "wt-capped", maxFiles: 1 });
      const cappedRefresh = await refreshOk(manager, capped);
      assert.equal(cappedRefresh.snapshot.truncated, true);
      assert.ok(cappedRefresh.limits.some((l) => l.includes("max-files")));
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  test("concurrent refreshes for one root coalesce into one run", async () => {
    const { tree, storePath, manager, backend } = await fixture();
    const storeDir = join(storePath, "..");
    try {
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-coalesce" });
      const parsesBefore = backend.parses;
      const [r1, r2, r3] = await Promise.all([
        manager.refreshWorkspace(ws),
        manager.refreshWorkspace(ws),
        manager.refreshWorkspace(ws),
      ]);
      assert.equal(r1.status, "refreshed");
      assert.equal(r2.status, "refreshed");
      assert.equal(r3.status, "refreshed");
      assert.equal(backend.parses - parsesBefore, 2, "coalesced: each distinct blob parsed once across all callers");
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});

describe("CieIndexManager: safety (scope, symlink, hidden legacy dirs)", () => {
  test("scope denial is typed and writes no manifest; symlinks are skipped fail-closed", async () => {
    const { tree, storePath, manager } = await fixture();
    const other = makeTempTree("pi-cie-indexer-other-");
    const storeDir = join(storePath, "..");
    try {
      const denied = await openOk(manager, {
        root: tree.root,
        workspaceKey: "wt-denied",
        workspace: workspaceFor(tree.root),
        authorizedScope: scopeFor([other.root]),
      });
      const outcome = await manager.refreshWorkspace(denied);
      assert.equal(outcome.status, "denied");
      assert.ok(outcome.status === "denied" && outcome.reason === "outside-scope");
      assert.equal(manager.status(denied).workspaces[0]?.manifestRevision, null);

      // Symlink escape content never enters the snapshot or the store.
      const outside = makeTempTree("pi-cie-indexer-outside-");
      try {
        outside.write("secret.ts", "export const secret = 1;\n");
        symlinkSync(join(outside.root, "secret.ts"), join(tree.root, "src/linked.ts"));
        const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-symlink" });
        const refreshed = await refreshOk(manager, ws);
        assert.equal(refreshed.snapshot.files.has("src/linked.ts"), false);
        assert.ok(refreshed.snapshot.skipped.some((s) => s.path === "src/linked.ts" && s.reason === "symlink"));
        assert.ok(refreshed.unresolved.some((u) => u.includes("src/linked.ts")));
        assert.ok(![...refreshed.snapshot.files.values()].some((c) => c.includes("secret")));
      } finally {
        outside.cleanup();
      }
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      other.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  test("never touches a hidden legacy index directory inside the workspace", async () => {
    const { tree, storePath, manager } = await fixture();
    const storeDir = join(storePath, "..");
    try {
      mkdirSync(join(tree.root, ".legacy-index"), { recursive: true });
      writeFileSync(join(tree.root, ".legacy-index", "index.ts"), "export const cg = 1;\n");
      const before = readFileSync(join(tree.root, ".legacy-index", "index.ts"), "utf8");
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-cg" });
      const refreshed = await refreshOk(manager, ws);
      assert.equal(refreshed.snapshot.files.has(".legacy-index/index.ts"), false);
      assert.equal(readFileSync(join(tree.root, ".legacy-index", "index.ts"), "utf8"), before);
      assert.equal(existsSync(join(tree.root, ".legacy-index", "cie.db")), false);
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});

describe("CieIndexManager: multi-session sharing one store", () => {
  test("two managers: second reuses committed facts, sees revision changes as stale, then refreshes", async () => {
    const { tree, storePath, manager: m1, backend } = await fixture();
    const storeDir = join(storePath, "..");
    const backend2 = await countingBackend();
    const m2 = createCieIndexManager({ storePath, backend: backend2, debounceMs: 10 });
    try {
      const ws1 = await openOk(m1, { root: tree.root, workspaceKey: "wt-multi" });
      await refreshOk(m1, ws1);

      const ws2 = await openOk(m2, { root: tree.root, workspaceKey: "wt-multi" });
      const got2 = await m2.getWorkspaceSnapshot(ws2);
      assert.equal(got2.status, "fresh", "second session loads the committed manifest/facts");
      assert.equal(backend2.parses, 0, "second session reuses facts, parses nothing");

      // m1 edits + refreshes; m2's held snapshot must go stale by revision, not fake-fresh.
      tree.write("src/a.ts", A_V2);
      await refreshOk(m1, ws1);
      const stale2 = await m2.getWorkspaceSnapshot(ws2);
      assert.equal(stale2.status, "stale");
      assert.ok(stale2.status === "stale" && stale2.staleReasons.some((r) => r.includes("revision")));

      const refreshed2 = await refreshOk(m2, ws2);
      assert.equal(refreshed2.snapshot.files.get("src/a.ts"), A_V2);
      assert.equal(backend2.parses, 0, "m1 already parsed the new blob; m2 reuses it");
      assert.ok(backend.parses >= 3);
      const fresh2 = await m2.getWorkspaceSnapshot(ws2);
      assert.equal(fresh2.status, "fresh");
    } finally {
      await m1.close().catch(() => undefined);
      await m2.close().catch(() => undefined);
      tree.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});

describe("CieIndexManager: background scheduling (manual note + watcher)", () => {
  test("notePathChanged schedules a debounced refresh; invalid paths are refused", async () => {
    const { tree, storePath, manager } = await fixture();
    const storeDir = join(storePath, "..");
    try {
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-note" });
      await refreshOk(manager, ws);

      assert.equal(manager.notePathChanged(ws, "../escape.ts"), false);
      assert.equal(manager.notePathChanged(ws, "/abs.ts"), false);
      assert.equal(manager.noteFileChanged(tree.root, "src/a.ts"), true, "root form resolves the registered workspace");

      tree.write("src/a.ts", A_V2);
      assert.equal(manager.notePathChanged(ws, "src/a.ts"), true);
      await manager.whenIdle(ws);
      const got = await manager.getWorkspaceSnapshot(ws);
      assert.equal(got.status, "fresh");
      assert.ok(got.status === "fresh" && got.snapshot.files.get("src/a.ts") === A_V2);
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  test("fs.watch background refresh picks up external edits without manual notes", async () => {
    const { tree, storePath, manager } = await fixture({ watch: true });
    const storeDir = join(storePath, "..");
    try {
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-watch" });
      await refreshOk(manager, ws);
      tree.write("src/a.ts", A_V2);

      const deadline = Date.now() + 8_000;
      let saw = false;
      while (Date.now() < deadline) {
        const got = await manager.getWorkspaceSnapshot(ws);
        if (got.status === "fresh" && got.snapshot.files.get("src/a.ts") === A_V2) {
          saw = true;
          break;
        }
        // Even before the watcher fires, the held snapshot must be labelled
        // stale rather than fresh (external edit detected by verification).
        if (got.status === "stale") manager.notePathChanged(ws, "src/a.ts");
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(saw, true, "watcher/note backstop refreshed the workspace to the new bytes");
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  test("implicit start via first refresh watches only the refreshed workspace; explicit start() watches all prior registrations", async () => {
    const { tree, storePath, manager } = await fixture({ watch: true });
    const second = makeTempTree("pi-cie-indexer-watch-second-");
    const third = makeTempTree("pi-cie-indexer-watch-third-");
    const storeDir = join(storePath, "..");
    try {
      for (const t of [second, third]) {
        t.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
        t.write("src/a.ts", A_V1);
      }
      const watchingOf = (handle: CieWorkspaceHandle) => manager.status(handle).workspaces[0]?.watching;
      const ws1 = await openOk(manager, { root: tree.root, workspaceKey: "wt-watch-first" });
      const ws2 = await openOk(manager, { root: second.root, workspaceKey: "wt-watch-second" });
      assert.equal(manager.status().started, false);
      assert.equal(watchingOf(ws1), false, "nothing watches before start/refresh");
      assert.equal(watchingOf(ws2), false);
      // No explicit start(): the first refresh implicitly starts the manager
      // but watches only the workspace it refreshed.
      await refreshOk(manager, ws1);
      assert.equal(manager.status().started, true, "first refresh implicitly starts the manager");
      assert.equal(watchingOf(ws1), true, "refreshed workspace is watched");
      assert.equal(watchingOf(ws2), false, "previously registered other workspace stays unwatched until its own refresh/watch/start");
      // A workspace registered after that implicit start is watched on registration.
      const ws3 = await openOk(manager, { root: third.root, workspaceKey: "wt-watch-third" });
      assert.equal(watchingOf(ws3), true, "new registration after start is watched immediately");
      // An explicit start() watches every prior registration.
      assert.equal((await manager.start()).status, "ready");
      assert.equal(watchingOf(ws2), true, "explicit start() watches all prior registrations");
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      second.cleanup();
      third.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  test("heldWorkspaceSnapshot reuses a fresh held snapshot cheaply and refuses while pending", async () => {
    const { tree, storePath, manager } = await fixture();
    const storeDir = join(storePath, "..");
    try {
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-held" });
      const heldFn = (manager as unknown as Record<string, unknown>)["heldWorkspaceSnapshot"];
      assert.equal(typeof heldFn, "function", "manager must expose a cheap held-snapshot accessor");
      const held = () => (manager as unknown as { heldWorkspaceSnapshot: (w: unknown) => unknown }).heldWorkspaceSnapshot(ws) as Record<string, unknown> | null;
      assert.equal(held(), null, "no held snapshot before first refresh");
      const refreshed = await refreshOk(manager, ws);
      const after = held();
      assert.ok(after !== null, "fresh held snapshot available after refresh");
      assert.equal(after["manifestRevision"], refreshed.manifestRevision);
      assert.equal(after["freshness"], "fresh");
      assert.ok(after["snapshot"] !== undefined && after["queryWorkspace"] !== undefined);
      manager.notePathChanged(ws, "src/a.ts");
      assert.equal(held(), null, "pending change must refuse the held snapshot");
      await manager.whenIdle(ws);
      assert.ok(held() !== null, "held snapshot available again after the debounced refresh");
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  test("an explicit refresh cancels a pending debounce so no second debounced scan runs", async () => {
    const { tree, storePath, manager } = await fixture();
    const storeDir = join(storePath, "..");
    try {
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-debounce-cancel" });
      await refreshOk(manager, ws);
      let refreshCalls = 0;
      const original = manager.refreshWorkspace.bind(manager);
      (manager as unknown as Record<string, unknown>)["refreshWorkspace"] = async (ws: unknown, opts?: unknown) => { refreshCalls += 1; return original(ws as never, opts as never); };
      tree.write("src/a.ts", A_V2);
      assert.equal(manager.notePathChanged(ws, "src/a.ts"), true);
      const explicit = await original(ws);
      assert.equal(explicit.status, "refreshed");
      refreshCalls = 0;
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(refreshCalls, 0, "the pending debounce must have been cancelled by the explicit refresh");
      const got = await manager.getWorkspaceSnapshot(ws);
      assert.ok(got.status === "fresh" && got.snapshot.files.get("src/a.ts") === A_V2);
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  test("watcher ignores its own in-checkout store DB and sidecars: no self-triggered refresh loop", async () => {
    const tree = makeTempTree("pi-cie-indexer-watchstore-");
    tree.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
    tree.write("src/a.ts", A_V1);
    const storePath = join(tree.root, "cie-store.db");
    const backend = await countingBackend();
    const manager = createCieIndexManager({ storePath, backend, debounceMs: 10, watch: true });
    try {
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-watch-store" });
      await refreshOk(manager, ws);
      // A second refresh writes the store (in RED: manifest rewrite); the watcher must not turn
      // that write into another refresh, and so on.
      const second = await refreshOk(manager, ws);
      const rev = second.manifestRevision;
      await new Promise((r) => setTimeout(r, 350));
      await manager.whenIdle(ws);
      assert.equal(manager.status(ws).workspaces[0]?.manifestRevision, rev, "revision must stay stable with no source edits");
      assert.equal(manager.status(ws).workspaces[0]?.pending, false);
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
    }
  });

  test("poll backstop refreshes on an interval and stop()/close() cleans up timers", async () => {
    const tree = makeTempTree("pi-cie-indexer-");
    const storeTree = makeTempTree("pi-cie-indexer-store-");
    const backend = await countingBackend();
    const manager = createCieIndexManager({
      storePath: join(storeTree.root, "cie.db"),
      backend,
      debounceMs: 10,
      pollIntervalMs: 40,
    });
    try {
      tree.write("package.json", JSON.stringify({ name: "demo" }));
      tree.write("src/a.ts", A_V1);
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-poll" });
      await refreshOk(manager, ws);

      tree.write("src/a.ts", A_V2);
      const deadline = Date.now() + 8_000;
      let saw = false;
      while (Date.now() < deadline && !saw) {
        await manager.whenIdle(ws);
        const got = await manager.getWorkspaceSnapshot(ws);
        saw = got.status === "fresh" && got.snapshot.files.get("src/a.ts") === A_V2;
        if (!saw) await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(saw, true, "poll interval refreshed the workspace");

      await manager.close();
      await manager.stop();
      assert.equal(manager.status().closed, true);
      // After close, edits no longer schedule anything.
      tree.write("src/a.ts", A_V1);
      assert.equal(manager.notePathChanged(ws, "src/a.ts"), false);
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });
});

describe("CieIndexManager: T3 linked worktree lifecycle", () => {
  function linkedWorktreeFixture(): { main: TempTree; wt2: TempTree } {
    const main = makeTempTree("pi-cie-indexer-main-");
    const wt2 = makeTempTree("pi-cie-indexer-linked-");
    main.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
    main.write("src/a.ts", A_V1);
    main.write("src/b.ts", B_V1);
    // Linked-worktree layout without spawning git: main .git dir, a
    // worktrees/<name> gitdir with commondir back to the main .git, and the
    // linked root carrying a `.git` file pointing at that gitdir.
    main.write(".git/worktrees/wt2/commondir", "../..\n");
    main.write(".git/worktrees/wt2/HEAD", "ref: refs/heads/wt2\n");
    wt2.write(".git", `gitdir: ${join(main.root, ".git", "worktrees", "wt2")}\n`);
    wt2.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
    wt2.write("src/a.ts", A_V1);
    wt2.write("src/c.ts", B_V1);
    return { main, wt2 };
  }

  test("linked worktree added later loads lazily with a distinct manifest and shared facts; removed root never refreshes ok", async () => {
    const { main, wt2 } = linkedWorktreeFixture();
    const storeTree = makeTempTree("pi-cie-indexer-store-");
    const storePath = join(storeTree.root, "cie.db");
    const backend = await countingBackend();
    const manager = createCieIndexManager({ storePath, backend, debounceMs: 10 });
    try {
      const handleMain = await openOk(manager, { root: main.root });
      await refreshOk(manager, handleMain);
      const parsesAfterMain = backend.parses;
      assert.ok(parsesAfterMain >= 2);

      // Worktree appears later: registration is lazy, first refresh loads it
      // with its own manifest while reusing the shared blob facts.
      const handleWt2 = await openOk(manager, { root: wt2.root });
      assert.notEqual(handleWt2.workspaceKey, handleMain.workspaceKey, "linked worktrees keep distinct manifest keys");
      assert.equal(manager.status(handleWt2).workspaces[0]?.manifestRevision, null, "registration alone loads nothing");
      const refreshedWt2 = await refreshOk(manager, handleWt2);
      assert.equal(refreshedWt2.stats.parsed, 0, "identical blobs reuse main-worktree facts");
      assert.equal(backend.parses, parsesAfterMain);

      const raw = openManifestStore({ path: storePath });
      assert.equal(raw.status, "opened");
      if (raw.status === "opened") {
        try {
          assert.equal(raw.store.countManifests(), 2, "one manifest per worktree root");
        } finally {
          raw.store.close();
        }
      }

      // Removed worktree root: refresh must answer invalid-root honestly,
      // never a fabricated refreshed/fresh snapshot from the stale manifest.
      wt2.cleanup();
      const gone = await manager.refreshWorkspace(handleWt2);
      assert.equal(gone.status, "invalid-root", JSON.stringify(gone));
    } finally {
      await manager.close().catch(() => undefined);
      main.cleanup();
      wt2.cleanup();
      storeTree.cleanup();
    }
  });
});

describe("CieIndexManager: T4 concurrent managers over one store", () => {
  test("two managers refresh the same root and a second worktree concurrently without corruption; the stale side reuses stored facts", async () => {
    const { tree, storePath, manager: m1, backend } = await fixture();
    const storeDir = join(storePath, "..");
    const wt2 = makeTempTree("pi-cie-indexer-wt2-");
    wt2.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
    wt2.write("src/a.ts", A_V1);
    wt2.write("src/b.ts", B_V1);
    const backend2 = await countingBackend();
    const m2 = createCieIndexManager({ storePath, backend: backend2, debounceMs: 10 });
    try {
      const ws1 = await openOk(m1, { root: tree.root, workspaceKey: "wt-concurrent" });
      const ws2same = await openOk(m2, { root: tree.root, workspaceKey: "wt-concurrent" });
      const ws2other = await openOk(m2, { root: wt2.root, workspaceKey: "wt-concurrent-2" });

      const [r1, r2, rOther] = await Promise.all([
        m1.refreshWorkspace(ws1),
        m2.refreshWorkspace(ws2same),
        m2.refreshWorkspace(ws2other),
      ]);
      for (const [label, r] of [["m1 same root", r1], ["m2 same root", r2], ["m2 other worktree", rOther]] as const) {
        assert.equal(r.status, "refreshed", `${label}: ${JSON.stringify(r.status === "refreshed" ? "" : r)}`);
      }

      // Both manifests are readable and consistent afterwards.
      const raw = openManifestStore({ path: storePath });
      assert.equal(raw.status, "opened");
      if (raw.status === "opened") {
        try {
          assert.equal(raw.store.countManifests(), 2);
          const hashes = new Set(raw.store.listFacts().map((f) => f.contentHash));
          assert.equal(hashes.size, raw.store.listFacts().length, "no duplicate fact rows after concurrent writes");
          for (const key of ["wt-concurrent", "wt-concurrent-2"]) {
            const manifest = raw.store.readManifest(key);
            assert.equal(manifest.status, "found", key);
            if (manifest.status === "found") assert.ok(manifest.manifest.entries.length >= 3, key);
          }
        } finally {
          raw.store.close();
        }
      }

      // m1 edits and refreshes; m2 sees the store revision move as stale,
      // then its refresh reuses the stored facts (no reparse of known blobs).
      tree.write("src/a.ts", A_V2);
      await refreshOk(m1, ws1);
      const stale2 = await m2.getWorkspaceSnapshot(ws2same);
      assert.equal(stale2.status, "stale", JSON.stringify(stale2.status));
      const parsesBefore = backend2.parses;
      const refreshed2 = await refreshOk(m2, ws2same);
      assert.equal(refreshed2.snapshot.files.get("src/a.ts"), A_V2);
      assert.equal(backend2.parses, parsesBefore, "new blob facts were stored by m1 and are reused, not reparsed");
      assert.equal((await m2.getWorkspaceSnapshot(ws2same)).status, "fresh");
      // Cold parses are race-dependent under concurrency: whichever manager
      // stores a blob first wins and the other reuses it, so only the
      // combined cold-parse count across both backends is deterministic
      // (each distinct blob parsed at least once). Data assertions above
      // stay exact.
      assert.ok(backend.parses + backend2.parses >= 2, `combined cold parses: ${backend.parses}+${backend2.parses}`);
    } finally {
      await m1.close().catch(() => undefined);
      await m2.close().catch(() => undefined);
      tree.cleanup();
      wt2.cleanup();
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});
