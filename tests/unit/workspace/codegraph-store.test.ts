/**
 * Central managed CodeGraph index store (S2).
 *
 * Every test keeps its store and worktrees under the OS temp directory, never
 * under the real user cache. The store helpers are exercised directly: key
 * separation, lock ownership/serialization, atomic symlink binding/refusal,
 * metadata identity validation and bounded GC.
 */

import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";

import { makeTempTree } from "./support.ts";
import {
  CODEGRAPH_METADATA_SCHEMA_VERSION,
  CODEGRAPH_STORE_ENV,
  acquireCodegraphIndexLock,
  bindManagedCodegraphIndex,
  canonicalizeCodegraphPath,
  codegraphStoreKey,
  codegraphStorePaths,
  defaultCodegraphStoreRoot,
  garbageCollectCodegraphIndexes,
  readCodegraphIndexMetadata,
  withManagedCodegraphIndex,
  writeCodegraphIndexMetadata,
  type CodegraphStoreIdentity,
} from "../../../lib/workspace/codegraph-store.ts";

function storeRootTree() {
  const tree = makeTempTree("pi-cg-store-test-");
  return { root: join(tree.root, "store"), tree };
}

function makeWorktree(root: string, common = join(root, ".git")): CodegraphStoreIdentity {
  mkdirSync(root, { recursive: true });
  mkdirSync(common, { recursive: true });
  const gitDir = join(common, "worktrees", "x");
  mkdirSync(gitDir, { recursive: true });
  return { id: `ws-${root}`, root, gitCommonDir: common, gitDir };
}

test("the default store root honours the env override and XDG cache home", () => {
  const override = defaultCodegraphStoreRoot({
    [CODEGRAPH_STORE_ENV]: "/tmp/pi-cg-override",
    XDG_CACHE_HOME: "/tmp/ignored",
  });
  assert.equal(override, resolve("/tmp/pi-cg-override"));
  assert.equal(defaultCodegraphStoreRoot({ XDG_CACHE_HOME: "/tmp/xdg" }), resolve("/tmp/xdg/pi-code-intelligence/codegraph-index"));
  assert.match(
    defaultCodegraphStoreRoot({}),
    /\.cache\/pi-code-intelligence\/codegraph-index$/,
  );
});

test("store keys are distinct for sibling worktrees and include repository identity", async () => {
  const first = makeTempTree("pi-cg-key-a-");
  const second = makeTempTree("pi-cg-key-b-");
  try {
    const common = join(first.root, ".git");
    const keyA = codegraphStoreKey({ id: "same", root: first.root, gitCommonDir: common });
    const keyB = codegraphStoreKey({ id: "same", root: second.root, gitCommonDir: common });
    assert.match(keyA, /^[0-9a-f]{64}$/);
    assert.notEqual(keyA, keyB, "sibling worktrees must not share a key");

    const keyOtherRepo = codegraphStoreKey({ id: "same", root: first.root, gitCommonDir: join(first.root, ".other-git") });
    assert.notEqual(keyA, keyOtherRepo, "the repository identity is part of the key");

    const linked = join(first.root, "link");
    symlinkSync(first.root, linked);
    assert.equal(
      codegraphStoreKey({ id: "same", root: first.root, gitCommonDir: common }),
      codegraphStoreKey({ id: "same", root: linked, gitCommonDir: common }),
      "the canonical worktree root is part of the key",
    );
    assert.equal(await canonicalizeCodegraphPath(linked), realpathSync(first.root));
  } finally {
    first.cleanup();
    second.cleanup();
  }
});

test("the per-key lock serializes owners, reclaims dead pids and respects ownership on release", async () => {
  const { root, tree } = storeRootTree();
  try {
    const worktree = makeTempTree("pi-cg-lock-worktree-");
    try {
      const identity = makeWorktree(worktree.root);
      const paths = codegraphStorePaths(identity, { storeRoot: root });
      const first = await acquireCodegraphIndexLock(identity, { storeRoot: root, timeoutMs: 0 });
      assert.equal(first.status, "acquired");
      assert.ok(first.status === "acquired");

      const blocked = await acquireCodegraphIndexLock(identity, { storeRoot: root, timeoutMs: 30, pollMs: 5 });
      assert.equal(blocked.status, "busy");
      assert.ok(blocked.status === "busy");
      assert.equal(blocked.owner?.pid, process.pid);

      await first.release();
      const second = await acquireCodegraphIndexLock(identity, { storeRoot: root, timeoutMs: 0 });
      assert.equal(second.status, "acquired");
      assert.ok(second.status === "acquired");
      assert.equal(existsSync(paths.lockPath), true);

      // A replacement owner token must not be removed by the old holder's release.
      const ownerPath = join(paths.lockPath, "owner.json");
      writeFileSync(ownerPath, `${JSON.stringify({ token: "other-owner", pid: process.pid, acquiredAt: new Date().toISOString() })}\n`);
      await second.release();
      assert.equal(existsSync(paths.lockPath), true, "release must not remove another owner's lock");
      rmSync(paths.lockPath, { recursive: true, force: true });

      // Dead pid ownership is stale and reclaimable.
      mkdirSync(paths.lockPath, { recursive: true });
      writeFileSync(
        ownerPath,
        `${JSON.stringify({ token: "dead", pid: 2147483647, acquiredAt: new Date(0).toISOString() })}\n`,
      );
      const reclaimed = await acquireCodegraphIndexLock(identity, { storeRoot: root, timeoutMs: 100, pollMs: 5 });
      assert.equal(reclaimed.status, "acquired");
      assert.ok(reclaimed.status === "acquired");
      await reclaimed.release();

      // A malformed fresh lock is not stolen before its stale threshold.
      mkdirSync(paths.lockPath, { recursive: true });
      const fresh = await acquireCodegraphIndexLock(identity, { storeRoot: root, timeoutMs: 20, pollMs: 5, staleMs: 60_000 });
      assert.equal(fresh.status, "busy");
    } finally {
      worktree.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("binding creates a managed index, metadata and atomic symlink and then reuses it", async () => {
  const { root, tree } = storeRootTree();
  try {
    const worktree = makeTempTree("pi-cg-bind-");
    try {
      const identity = makeWorktree(worktree.root);
      const first = await bindManagedCodegraphIndex(identity, { storeRoot: root });
      assert.equal(first.status, "managed");
      assert.ok(first.status === "managed");
      assert.equal(first.created, true);
      assert.equal(first.paths.managedDir, join(resolve(root), "projects", first.paths.key));
      assert.equal(lstatSync(join(worktree.root, ".codegraph")).isSymbolicLink(), true);
      assert.equal(realpathSync(join(worktree.root, ".codegraph")), realpathSync(first.paths.managedDir));
      assert.equal(readlinkSync(join(worktree.root, ".codegraph")), first.paths.managedDir);

      const metadata = await readCodegraphIndexMetadata(first.paths.managedDir);
      assert.ok(metadata);
      assert.equal(metadata.schemaVersion, CODEGRAPH_METADATA_SCHEMA_VERSION);
      assert.equal(metadata.managed, true);
      assert.equal(metadata.key, first.paths.key);
      assert.equal(metadata.worktreeRoot, realpathSync(worktree.root));
      assert.equal(metadata.gitCommonDir, realpathSync(join(worktree.root, ".git")));
      assert.equal(metadata.repoIdentity, realpathSync(join(worktree.root, ".git")));

      const second = await bindManagedCodegraphIndex(identity, { storeRoot: root });
      assert.equal(second.status, "managed");
      assert.ok(second.status === "managed");
      assert.equal(second.created, false);
      assert.equal(second.paths.managedDir, first.paths.managedDir);
      assert.equal(
        readdirSync(worktree.root).some((entry) => entry.startsWith(".codegraph.pi-code-intelligence-")),
        false,
        "no temporary symlink is left behind",
      );
    } finally {
      worktree.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("two divergent worktrees bind to separate managed indexes", async () => {
  const { root, tree } = storeRootTree();
  try {
    const repo = makeTempTree("pi-cg-divergent-repo-");
    const sibling = makeTempTree("pi-cg-divergent-sibling-");
    try {
      const common = join(repo.root, ".git");
      const first = await bindManagedCodegraphIndex(makeWorktree(repo.root, common), { storeRoot: root });
      const second = await bindManagedCodegraphIndex(makeWorktree(sibling.root, common), { storeRoot: root });
      assert.equal(first.status, "managed");
      assert.equal(second.status, "managed");
      assert.ok(first.status === "managed" && second.status === "managed");
      assert.notEqual(first.paths.managedDir, second.paths.managedDir);
      assert.notEqual(realpathSync(join(repo.root, ".codegraph")), realpathSync(join(sibling.root, ".codegraph")));
      assert.equal(first.metadata.worktreeRoot, realpathSync(repo.root));
      assert.equal(second.metadata.worktreeRoot, realpathSync(sibling.root));
    } finally {
      repo.cleanup();
      sibling.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("an existing local .codegraph directory stays local and untouched", async () => {
  const { root, tree } = storeRootTree();
  try {
    const worktree = makeTempTree("pi-cg-local-");
    try {
      const identity = makeWorktree(worktree.root);
      mkdirSync(join(worktree.root, ".codegraph"), { recursive: true });
      writeFileSync(join(worktree.root, ".codegraph", "sentinel"), "keep");
      const bound = await bindManagedCodegraphIndex(identity, { storeRoot: root });
      assert.equal(bound.status, "local");
      assert.ok(bound.status === "local");
      assert.equal(bound.indexPath, join(worktree.root, ".codegraph"));
      assert.equal(lstatSync(join(worktree.root, ".codegraph")).isDirectory(), true);
      assert.equal(readFileSync(join(worktree.root, ".codegraph", "sentinel"), "utf8"), "keep");
      assert.equal(existsSync(join(resolve(root), "projects", codegraphStoreKey(identity))), false);
    } finally {
      worktree.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("foreign symlinks, unexpected entries and mismatched metadata are refused without replacement", async () => {
  const { root, tree } = storeRootTree();
  try {
    const worktree = makeTempTree("pi-cg-refuse-");
    const foreign = makeTempTree("pi-cg-foreign-");
    try {
      const identity = makeWorktree(worktree.root);
      writeFileSync(join(foreign.root, "sentinel"), "foreign");
      symlinkSync(foreign.root, join(worktree.root, ".codegraph"), "dir");
      const refused = await bindManagedCodegraphIndex(identity, { storeRoot: root });
      assert.equal(refused.status, "refused");
      assert.ok(refused.status === "refused");
      assert.equal(refused.reason, "foreign-symlink");
      assert.equal(readlinkSync(join(worktree.root, ".codegraph")), foreign.root);
      assert.equal(readFileSync(join(foreign.root, "sentinel"), "utf8"), "foreign");

      rmSync(join(worktree.root, ".codegraph"), { force: true });
      writeFileSync(join(worktree.root, ".codegraph"), "not-a-directory");
      const unexpected = await bindManagedCodegraphIndex(identity, { storeRoot: root });
      assert.equal(unexpected.status, "refused");
      assert.ok(unexpected.status === "refused");
      assert.equal(unexpected.reason, "unexpected-entry");
      rmSync(join(worktree.root, ".codegraph"), { force: true });

      const bound = await bindManagedCodegraphIndex(identity, { storeRoot: root });
      assert.equal(bound.status, "managed");
      assert.ok(bound.status === "managed");
      const tampered = { ...bound.metadata, worktreeRoot: realpathSync(foreign.root) };
      await writeCodegraphIndexMetadata(bound.paths.managedDir, tampered);
      const mismatch = await bindManagedCodegraphIndex(identity, { storeRoot: root });
      assert.equal(mismatch.status, "refused");
      assert.ok(mismatch.status === "refused");
      assert.equal(mismatch.reason, "metadata-mismatch");
      assert.equal(lstatSync(join(worktree.root, ".codegraph")).isSymbolicLink(), true);
    } finally {
      worktree.cleanup();
      foreign.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("withManagedCodegraphIndex holds the key lock and updates metadata after the body", async () => {
  const { root, tree } = storeRootTree();
  try {
    const worktree = makeTempTree("pi-cg-with-");
    try {
      const identity = makeWorktree(worktree.root);
      let lockSeen = false;
      const result = await withManagedCodegraphIndex(identity, { storeRoot: root, now: () => 1_000 }, async (binding) => {
        lockSeen = existsSync(codegraphStorePaths(identity, { storeRoot: root }).lockPath);
        assert.equal(binding.status, "managed");
        return "done";
      });
      assert.equal(result.status, "ok");
      assert.ok(result.status === "ok");
      assert.equal(result.value, "done");
      assert.equal(lockSeen, true);
      assert.equal(existsSync(codegraphStorePaths(identity, { storeRoot: root }).lockPath), false);
      const updated = await readCodegraphIndexMetadata(result.binding.paths.managedDir);
      assert.equal(updated?.updatedAt, new Date(1_000).toISOString());

      // While the lock is held, another owner is refused instead of waiting forever.
      const held = await acquireCodegraphIndexLock(identity, { storeRoot: root, timeoutMs: 0 });
      assert.equal(held.status, "acquired");
      const blocked = await withManagedCodegraphIndex(identity, { storeRoot: root, lockTimeoutMs: 10 }, async () => "never");
      assert.equal(blocked.status, "locked");
      if (held.status === "acquired") await held.release();
    } finally {
      worktree.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("GC removes only aged, unlocked, stale managed indexes and supports dry-run", async () => {
  const { root, tree } = storeRootTree();
  try {
    const deletedRoot = makeTempTree("pi-cg-gc-deleted-");
    const activeRoot = makeTempTree("pi-cg-gc-active-");
    const recentRoot = makeTempTree("pi-cg-gc-recent-");
    try {
      const deletedIdentity = makeWorktree(deletedRoot.root, join(deletedRoot.root, ".git"));
      const activeIdentity = makeWorktree(activeRoot.root, join(activeRoot.root, ".git"));
      const recentIdentity = makeWorktree(recentRoot.root, join(recentRoot.root, ".git"));
      const deleted = await bindManagedCodegraphIndex(deletedIdentity, { storeRoot: root });
      const active = await bindManagedCodegraphIndex(activeIdentity, { storeRoot: root });
      const recent = await bindManagedCodegraphIndex(recentIdentity, { storeRoot: root });
      assert.ok(deleted.status === "managed" && active.status === "managed" && recent.status === "managed");

      const old = new Date(Date.now() - 48 * 60 * 60_000).toISOString();
      await writeCodegraphIndexMetadata(deleted.paths.managedDir, { ...deleted.metadata, updatedAt: old });
      await writeCodegraphIndexMetadata(active.paths.managedDir, { ...active.metadata, updatedAt: old });

      // The deleted worktree root is gone; the active one still exists.
      rmSync(deletedRoot.root, { recursive: true, force: true });
      // Unmanaged directory and foreign symlink inside the projects root must never be touched.
      const unmanaged = join(resolve(root), "projects", "not-managed");
      mkdirSync(unmanaged, { recursive: true });
      writeFileSync(join(unmanaged, "keep"), "keep");
      const foreignTarget = makeTempTree("pi-cg-gc-foreign-");
      const foreignLink = join(resolve(root), "projects", "foreign-link");
      symlinkSync(foreignTarget.root, foreignLink, "dir");
      try {
        const held = await acquireCodegraphIndexLock(deletedIdentity, { storeRoot: root, timeoutMs: 0 });
        assert.equal(held.status, "acquired");
        if (held.status === "acquired") {
          const locked = await garbageCollectCodegraphIndexes({ storeRoot: root, minAgeMs: 60_000, dryRun: true });
          assert.deepEqual(locked.candidates, [], "a locked index is not a GC candidate");
          await held.release();
        }

        const dryRun = await garbageCollectCodegraphIndexes({ storeRoot: root, minAgeMs: 60_000, dryRun: true });
        assert.equal(dryRun.dryRun, true);
        assert.deepEqual(dryRun.candidates, [deleted.paths.managedDir]);
        assert.deepEqual(dryRun.removed, []);
        assert.equal(existsSync(deleted.paths.managedDir), true);

        const collected = await garbageCollectCodegraphIndexes({ storeRoot: root, minAgeMs: 60_000 });
        assert.deepEqual(collected.removed, [deleted.paths.managedDir]);
        assert.equal(existsSync(deleted.paths.managedDir), false);
        assert.equal(existsSync(active.paths.managedDir), true, "an active worktree index stays");
        assert.equal(existsSync(recent.paths.managedDir), true, "a recent index stays below the age threshold");
        assert.equal(existsSync(unmanaged), true);
        assert.equal(readFileSync(join(unmanaged, "keep"), "utf8"), "keep");
        assert.equal(lstatSync(foreignLink).isSymbolicLink(), true, "foreign symlinks are never deleted");
      } finally {
        foreignTarget.cleanup();
      }
    } finally {
      deletedRoot.cleanup();
      activeRoot.cleanup();
      recentRoot.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("GC rejects metadata that does not match the managed store or key", async () => {
  const { root, tree } = storeRootTree();
  try {
    const worktree = makeTempTree("pi-cg-gc-mismatch-");
    try {
      const identity = makeWorktree(worktree.root, join(worktree.root, ".git"));
      const bound = await bindManagedCodegraphIndex(identity, { storeRoot: root });
      assert.ok(bound.status === "managed");
      rmSync(worktree.root, { recursive: true, force: true });
      const old = new Date(Date.now() - 48 * 60 * 60_000).toISOString();
      await writeCodegraphIndexMetadata(bound.paths.managedDir, {
        ...bound.metadata,
        storeRoot: join(root, "other-store"),
        updatedAt: old,
      });
      const report = await garbageCollectCodegraphIndexes({ storeRoot: root, minAgeMs: 60_000 });
      assert.deepEqual(report.removed, []);
      assert.equal(existsSync(bound.paths.managedDir), true, "metadata for another store is not managed by this store");
      assert.equal(
        report.skipped.some((entry) => entry.path === bound.paths.managedDir && entry.reason === "store-mismatch"),
        true,
      );
      assert.equal(
        dirname(bound.paths.managedDir),
        join(resolve(root), "projects"),
      );
    } finally {
      worktree.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("a delayed stale reclaimer cannot steal the newly acquired lock", async () => {
  const { root, tree } = storeRootTree();
  try {
    const worktree = makeTempTree("pi-cg-lock-race-");
    try {
      const identity = makeWorktree(worktree.root, join(worktree.root, ".git"));
      const config = { storeRoot: root, timeoutMs: 0 };
      const { lockPath } = codegraphStorePaths(identity, config);
      mkdirSync(lockPath, { recursive: true });
      writeFileSync(
        join(lockPath, "owner.json"),
        JSON.stringify({ pid: 2147483647, token: "dead", acquiredAt: new Date(0).toISOString() }),
      );
      const original = fsPromises.rename;
      const gate = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      let first = true;
      const mutable = fsPromises as unknown as { rename: typeof fsPromises.rename };
      mutable.rename = async (from, to) => {
        if (from === lockPath && first) {
          first = false;
          entered.resolve();
          await gate.promise;
        }
        return await original(from, to);
      };
      syncBuiltinESMExports();
      try {
        const delayed = acquireCodegraphIndexLock(identity, config);
        await entered.promise;
        // All stale transitions share the serialized transition lock: a contender cannot
        // reclaim or acquire while A is between inspection and moving the stale entry.
        const contender = await acquireCodegraphIndexLock(identity, config);
        assert.equal(contender.status, "busy");
        const staleOwner = JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8")) as { token?: string };
        assert.equal(staleOwner.token, "dead", "the stale entry is untouched while A holds the transition");
        gate.resolve();
        const late = await delayed;
        assert.equal(late.status, "acquired");
        if (late.status === "acquired") {
          const owner = JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8")) as { token?: string };
          assert.equal(owner.token, late.token, "exactly one owner token is published at the lock path");
          await late.release();
        }
      } finally {
        mutable.rename = original;
        syncBuiltinESMExports();
      }
    } finally {
      worktree.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("simultaneous stale recovery admits exactly one live holder", async () => {
  const { root, tree } = storeRootTree();
  try {
    const worktree = makeTempTree("pi-cg-lock-many-");
    try {
      const identity = makeWorktree(worktree.root, join(worktree.root, ".git"));
      const config = { storeRoot: root, timeoutMs: 0 };
      const { lockPath } = codegraphStorePaths(identity, config);
      for (let round = 0; round < 6; round += 1) {
        mkdirSync(lockPath, { recursive: true });
        writeFileSync(
          join(lockPath, "owner.json"),
          JSON.stringify({ token: "dead", pid: 2147483647, acquiredAt: new Date(0).toISOString() }),
        );
        const results = await Promise.all(
          Array.from({ length: 32 }, () => acquireCodegraphIndexLock(identity, config)),
        );
        const winners = results.filter((result) => result.status === "acquired");
        assert.equal(winners.length, 1, `round ${String(round)} admitted ${String(winners.length)} owners`);
        for (const winner of winners) {
          if (winner.status === "acquired") await winner.release();
        }
      }
    } finally {
      worktree.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("binding does not overwrite a foreign entry published during the race", async () => {
  const { root, tree } = storeRootTree();
  try {
    const worktree = makeTempTree("pi-cg-publish-race-");
    try {
      const identity = makeWorktree(worktree.root, join(worktree.root, ".git"));
      const config = { storeRoot: root };
      const link = join(worktree.root, ".codegraph");
      const foreign = join(worktree.root, "missing-foreign-target");
      const originalRename = fsPromises.rename;
      const originalLink = fsPromises.link;
      let injected = false;
      const inject = (): void => {
        if (!injected) {
          injected = true;
          symlinkSync(foreign, link, "dir");
        }
      };
      const mutable = fsPromises as unknown as {
        rename: typeof fsPromises.rename;
        link: typeof fsPromises.link;
      };
      mutable.rename = async (from, to) => {
        if (to === link) inject();
        return await originalRename(from, to);
      };
      mutable.link = async (from, to) => {
        if (to === link) inject();
        return await originalLink(from, to);
      };
      syncBuiltinESMExports();
      try {
        const binding = await bindManagedCodegraphIndex(identity, config);
        assert.equal(binding.status, "refused");
        assert.equal(readlinkSync(link), foreign);
      } finally {
        mutable.rename = originalRename;
        mutable.link = originalLink;
        syncBuiltinESMExports();
      }
    } finally {
      worktree.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("replacing the managed directory with a symlink cannot redirect binding writes", async () => {
  const { root, tree } = storeRootTree();
  try {
    const worktree = makeTempTree("pi-cg-redirect-");
    try {
      const identity = makeWorktree(worktree.root, join(worktree.root, ".git"));
      const config = { storeRoot: root };
      const initial = await bindManagedCodegraphIndex(identity, config);
      assert.equal(initial.status, "managed");
      assert.ok(initial.status === "managed");
      const external = join(worktree.root, "external-index");
      (await import("node:fs")).renameSync(initial.paths.managedDir, external);
      symlinkSync(external, initial.paths.managedDir, "dir");
      const metadataBefore = readFileSync(join(external, "metadata.json"), "utf8");
      let called = false;
      const outcome = await withManagedCodegraphIndex(identity, { ...config, now: () => 1_000 }, async () => {
        called = true;
      });
      assert.equal(outcome.status, "refused");
      assert.equal(called, false);
      assert.equal(readFileSync(join(external, "metadata.json"), "utf8"), metadataBefore);
    } finally {
      worktree.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

for (const scenario of ["metadata-symlink", "projects-symlink", "recreated-worktree"] as const) {
  test(`GC preserves ${scenario}`, async () => {
    const { root, tree } = storeRootTree();
    try {
      const worktree = makeTempTree("pi-cg-gc-safety-");
      try {
        const identity = makeWorktree(worktree.root, join(worktree.root, ".git"));
        const config = { storeRoot: root, minAgeMs: 0 };
        const bound = await bindManagedCodegraphIndex(identity, config);
        assert.equal(bound.status, "managed");
        assert.ok(bound.status === "managed");
        await writeCodegraphIndexMetadata(bound.paths.managedDir, {
          ...bound.metadata,
          updatedAt: new Date(0).toISOString(),
        });
        rmSync(worktree.root, { recursive: true, force: true });
        let marker = join(bound.paths.managedDir, "keep");
        let cleanupExternal: (() => void) | undefined;
        if (scenario === "metadata-symlink") {
          const borrowed = join(root, "borrowed.json");
          (await import("node:fs")).renameSync(bound.paths.metadataPath, borrowed);
          symlinkSync(borrowed, bound.paths.metadataPath);
        } else if (scenario === "projects-symlink") {
          const externalParent = makeTempTree("pi-cg-gc-external-");
          cleanupExternal = () => externalParent.cleanup();
          const external = join(externalParent.root, "projects");
          (await import("node:fs")).renameSync(bound.paths.projectsRoot, external);
          symlinkSync(external, bound.paths.projectsRoot, "dir");
          marker = join(external, bound.paths.key, "keep");
        } else {
          mkdirSync(worktree.root, { recursive: true });
          symlinkSync(bound.paths.managedDir, join(worktree.root, ".codegraph"), "dir");
        }
        writeFileSync(marker, "untouched");
        const before = readFileSync(marker, "utf8");
        try {
          const report = await garbageCollectCodegraphIndexes(config);
          assert.deepEqual(report.removed, []);
          assert.deepEqual(report.candidates, []);
          assert.equal(readFileSync(marker, "utf8"), before);
        } finally {
          cleanupExternal?.();
        }
      } finally {
        worktree.cleanup();
      }
    } finally {
      tree.cleanup();
    }
  });
}

test("GC treats an inaccessible workspace parent as unknown, not deleted", { skip: process.getuid?.() === 0 }, async () => {
  const { root, tree } = storeRootTree();
  try {
    const parent = makeTempTree("pi-cg-gc-private-");
    try {
      const worktree = join(parent.root, "ws");
      mkdirSync(worktree, { recursive: true });
      const identity: CodegraphStoreIdentity = { root: worktree };
      const config = { storeRoot: root, minAgeMs: 0 };
      const bound = await bindManagedCodegraphIndex(identity, config);
      assert.equal(bound.status, "managed");
      assert.ok(bound.status === "managed");
      const marker = join(bound.paths.managedDir, "keep");
      writeFileSync(marker, "keep");
      (await import("node:fs")).chmodSync(parent.root, 0o000);
      try {
        const report = await garbageCollectCodegraphIndexes(config);
        assert.deepEqual(report.removed, []);
        assert.deepEqual(report.candidates, []);
        assert.equal(readFileSync(marker, "utf8"), "keep");
      } finally {
        (await import("node:fs")).chmodSync(parent.root, 0o700);
      }
    } finally {
      parent.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("serialized stale recovery keeps at most one live holder across three contenders", async () => {
  const { root, tree } = storeRootTree();
  try {
    const worktree = makeTempTree("pi-cg-lock-three-");
    try {
      const identity = makeWorktree(worktree.root, join(worktree.root, ".git"));
      const config = { storeRoot: root, timeoutMs: 0 };
      const { lockPath } = codegraphStorePaths(identity, config);
      mkdirSync(lockPath, { recursive: true });
      writeFileSync(
        join(lockPath, "owner.json"),
        JSON.stringify({ pid: 2147483647, token: "dead", acquiredAt: new Date(0).toISOString() }),
      );
      const originalRename = fsPromises.rename;
      const enteredMove = Promise.withResolvers<void>();
      const allowMove = Promise.withResolvers<void>();
      const movedLivePath = Promise.withResolvers<void>();
      const allowPostMove = Promise.withResolvers<void>();
      let firstRename = true;
      let moved = false;
      const mutable = fsPromises as unknown as { rename: typeof fsPromises.rename };
      mutable.rename = async (from, to) => {
        if (from === lockPath && firstRename) {
          firstRename = false;
          enteredMove.resolve();
          await allowMove.promise;
          const result = await originalRename(from, to);
          moved = true;
          movedLivePath.resolve();
          await allowPostMove.promise;
          return result;
        }
        return await originalRename(from, to);
      };
      syncBuiltinESMExports();
      const acquired: { release(): Promise<void> }[] = [];
      try {
        const aPromise = acquireCodegraphIndexLock(identity, config);
        await enteredMove.promise;
        const b = await acquireCodegraphIndexLock(identity, config);
        if (b.status === "acquired") acquired.push(b);
        const bOwnerRaw = b.status === "acquired" ? readFileSync(join(lockPath, "owner.json"), "utf8") : undefined;
        const bToken =
          bOwnerRaw === undefined ? undefined : (JSON.parse(bOwnerRaw) as { token?: string }).token;

        allowMove.resolve();
        await movedLivePath.promise;
        assert.equal(moved, true);
        const duringTransitionToken = existsSync(join(lockPath, "owner.json"))
          ? (JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8")) as { token?: string }).token
          : undefined;
        const c = await acquireCodegraphIndexLock(identity, config);
        if (c.status === "acquired") acquired.push(c);
        const afterC = existsSync(join(lockPath, "owner.json"))
          ? readFileSync(join(lockPath, "owner.json"), "utf8")
          : undefined;

        allowPostMove.resolve();
        const a = await aPromise;
        if (a.status === "acquired") acquired.push(a);

        const holders = [a, b, c].filter((result) => result.status === "acquired");
        assert.equal(
          holders.length,
          1,
          `expected exactly one live holder, got a=${a.status} b=${b.status} c=${c.status}`,
        );
        if (b.status === "acquired") {
          assert.equal(c.status, "busy", "C must not acquire beside a live B owner");
          assert.equal(a.status, "busy", "A must not acquire beside a live B owner");
          assert.equal(afterC, bOwnerRaw, "B's owner bytes stay byte-identical while C validates");
          assert.equal(duringTransitionToken, bToken, "B's live lock path/token must not be moved even while A validates");
        } else {
          assert.equal(c.status, "busy", "C must not acquire during A's serialized transition");
          assert.equal(a.status, "acquired", "the winning stale reclaimer owns the lock after its transition");
          assert.equal(
            JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8")).token,
            a.status === "acquired" ? a.token : undefined,
          );
        }
      } finally {
        allowMove.resolve();
        allowPostMove.resolve();
        mutable.rename = originalRename;
        syncBuiltinESMExports();
        for (const lock of acquired) await lock.release();
      }
    } finally {
      worktree.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});
