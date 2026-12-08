/**
 * Read authorization (S9 / TECHNICAL_SPEC §1.2).
 *
 * The guard fails closed: unknown scope denies, only canonical paths inside a
 * declared read root are readable, and neither tool permissions nor edit
 * allowlists can widen what may be read.
 */

import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { test } from "node:test";

import { contextFor, makeTempTree, scopeFor, workspaceFor } from "./support.ts";
import { resolveReadablePath } from "../../../lib/workspace/scope.ts";
import { readSourceRange } from "../../../lib/workspace/source.ts";

test("allows a file inside a read root and reports canonical and relative paths", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "export const a = 1;\n");
    const workspace = workspaceFor(tree.root);
    const result = await resolveReadablePath(scopeFor([tree.root]), workspace, "src/a.ts");

    assert.equal(result.status, "allowed");
    assert.ok(result.status === "allowed");
    assert.equal(result.realPath, realpathSync(tree.path("src/a.ts")));
    assert.equal(result.relativePath, "src/a.ts");
    assert.equal(result.readRoot, realpathSync(tree.root));
  } finally {
    tree.cleanup();
  }
});

test("allows the read root itself and rejects a path outside it", async () => {
  const tree = makeTempTree();
  const other = makeTempTree();
  try {
    other.write("outside.txt", "secret\n");
    const workspace = workspaceFor(tree.root);
    const scope = scopeFor([tree.root]);

    const rootItself = await resolveReadablePath(scope, workspace, ".");
    assert.equal(rootItself.status, "allowed");
    assert.ok(rootItself.status === "allowed");
    assert.equal(rootItself.relativePath, "");

    const outside = await resolveReadablePath(scope, workspace, other.path("outside.txt"));
    assert.equal(outside.status, "denied");
    assert.ok(outside.status === "denied");
    assert.equal(outside.reason, "outside-scope");

    const relativeOutside = await resolveReadablePath(scope, workspace, "../outside.txt");
    assert.ok(relativeOutside.status === "denied");
    assert.equal(relativeOutside.reason, "path-escape");
  } finally {
    tree.cleanup();
    other.cleanup();
  }
});

test("permits a `..` segment that stays inside the root and a missing file inside it", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "export const a = 1;\n");
    const workspace = workspaceFor(tree.root);
    const scope = scopeFor([tree.root]);

    const inside = await resolveReadablePath(scope, workspace, "src/../src/a.ts");
    assert.equal(inside.status, "allowed");

    const missing = await resolveReadablePath(scope, workspace, "src/missing.ts");
    assert.equal(missing.status, "allowed", "the read, not the guard, reports a missing file");

    const missingOutside = await resolveReadablePath(scope, workspace, "../missing.ts");
    assert.equal(missingOutside.status, "denied");
  } finally {
    tree.cleanup();
  }
});

test("denies symlink traversal out of a read root", async () => {
  const tree = makeTempTree();
  const other = makeTempTree();
  try {
    other.write("secret.txt", "hidden\n");
    mkdirSync(tree.path("src"), { recursive: true });
    symlinkSync(other.path("secret.txt"), tree.path("src/leak.txt"));
    symlinkSync(other.root, tree.path("src/leak-dir"));

    const workspace = workspaceFor(tree.root);
    const scope = scopeFor([tree.root]);

    const fileLeak = await resolveReadablePath(scope, workspace, "src/leak.txt");
    assert.equal(fileLeak.status, "denied");
    assert.ok(fileLeak.status === "denied");
    assert.equal(fileLeak.reason, "symlink-escape");

    const dirLeak = await resolveReadablePath(scope, workspace, "src/leak-dir/secret.txt");
    assert.ok(dirLeak.status === "denied");
    assert.equal(dirLeak.reason, "symlink-escape");
  } finally {
    tree.cleanup();
    other.cleanup();
  }
});

test("a symlinked read root is canonicalized before the check", async () => {
  const tree = makeTempTree();
  const linkParent = makeTempTree();
  try {
    tree.write("src/a.ts", "export const a = 1;\n");
    const link = `${linkParent.root}/root-link`;
    symlinkSync(tree.root, link);

    const result = await resolveReadablePath(scopeFor([link]), workspaceFor(tree.root), "src/a.ts");
    assert.equal(result.status, "allowed");
    assert.ok(result.status === "allowed");
    assert.equal(result.realPath, realpathSync(tree.path("src/a.ts")));
  } finally {
    tree.cleanup();
    linkParent.cleanup();
  }
});

test("unknown scope denies by default", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "export const a = 1;\n");
    const workspace = workspaceFor(tree.root);

    const noScope = await resolveReadablePath(undefined, workspace, "src/a.ts");
    assert.equal(noScope.status, "denied");
    assert.ok(noScope.status === "denied");
    assert.equal(noScope.reason, "unknown-scope");

    const emptyRoots = await resolveReadablePath(scopeFor([]), workspace, "src/a.ts");
    assert.ok(emptyRoots.status === "denied");
    assert.equal(emptyRoots.reason, "unknown-scope");

    const noWorkspace = await resolveReadablePath(scopeFor([tree.root]), undefined, "src/a.ts");
    assert.ok(noWorkspace.status === "denied");
    assert.equal(noWorkspace.reason, "unknown-scope");
  } finally {
    tree.cleanup();
  }
});

test("tool permissions and edit allowlists are never read grants", async () => {
  const tree = makeTempTree();
  const other = makeTempTree();
  try {
    other.write("src/secret.ts", "export const secret = 1;\n");
    const workspace = workspaceFor(tree.root);

    const toolsOnly = await resolveReadablePath(scopeFor([], ["read", "bash", "edit"]), workspace, other.path("src/secret.ts"));
    assert.ok(toolsOnly.status === "denied");
    assert.equal(toolsOnly.reason, "unknown-scope");

    const editAllowlist = {
      task: "rename",
      workspaceId: workspace.id,
      allowedEditPaths: [other.path("src/secret.ts")],
    };
    const result = await resolveReadablePath(scopeFor([tree.root]), workspace, editAllowlist.allowedEditPaths[0] ?? "");
    assert.equal(result.status, "denied");
    assert.ok(result.status === "denied");
    assert.equal(result.reason, "outside-scope");
  } finally {
    tree.cleanup();
    other.cleanup();
  }
});

test("denies a directory read as a non-regular file", async () => {
  const tree = makeTempTree();
  try {
    mkdirSync(tree.path("src"), { recursive: true });
    const result = await resolveReadablePath(scopeFor([tree.root]), workspaceFor(tree.root), "src");
    assert.equal(result.status, "allowed");
    assert.ok(result.status === "allowed");
    // The guard permits the path; the source reader is what rejects a directory.
    const read = await readSourceRange(contextFor(tree.root), { relativePath: "src" });
    assert.equal(read.status, "denied");
    assert.ok(read.status === "denied");
    assert.equal(read.reason, "not-a-regular-file");
  } finally {
    tree.cleanup();
  }
});

test("denies a dangling symlink whose target is outside every read root", async () => {
  const tree = makeTempTree();
  const other = makeTempTree();
  try {
    symlinkSync(other.path("not-created-yet.txt"), tree.path("pending-link"));
    symlinkSync(other.path("not-created-yet-dir/inner.txt"), tree.path("pending-deep-link"));
    const workspace = workspaceFor(tree.root);
    const scope = scopeFor([tree.root]);

    for (const requested of ["pending-link", "pending-deep-link"]) {
      const result = await resolveReadablePath(scope, workspace, requested);
      assert.equal(result.status, "denied", requested);
      assert.ok(result.status === "denied");
      assert.equal(result.reason, "symlink-escape", requested);
    }
  } finally {
    tree.cleanup();
    other.cleanup();
  }
});

test("a dangling symlink whose target stays inside the read root is reported as a missing file, not denied", async () => {
  const tree = makeTempTree();
  try {
    symlinkSync(tree.path("later.txt"), tree.path("inner-link"));
    const result = await resolveReadablePath(scopeFor([tree.root]), workspaceFor(tree.root), "inner-link");
    assert.equal(result.status, "allowed");
  } finally {
    tree.cleanup();
  }
});

test("denies a symlink loop instead of looking for a missing file", async () => {
  const tree = makeTempTree();
  try {
    symlinkSync(tree.path("loop-b"), tree.path("loop-a"));
    symlinkSync(tree.path("loop-a"), tree.path("loop-b"));
    const result = await resolveReadablePath(scopeFor([tree.root]), workspaceFor(tree.root), "loop-a");
    assert.equal(result.status, "denied");
    assert.ok(result.status === "denied");
    assert.equal(result.reason, "symlink-escape");
  } finally {
    tree.cleanup();
  }
});
