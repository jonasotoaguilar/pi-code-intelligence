import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { confineWorkspacePath } from "../../../lib/autotest/paths.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe("confineWorkspacePath", () => {
  it("accepts workspace-relative and in-workspace absolute paths, normalized to POSIX", (t) => {
    const root = tempDir("autotest-root-");
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "tests"), { recursive: true });
    writeFileSync(join(root, "tests", "a.test.ts"), "x");

    const relative = confineWorkspacePath(root, "tests/./a.test.ts");
    assert.equal(relative.status, "accepted");
    if (relative.status === "accepted") {
      assert.equal(relative.relativePath, "tests/a.test.ts");
      assert.equal(relative.absolutePath, join(root, "tests", "a.test.ts"));
    }

    const absolute = confineWorkspacePath(root, join(root, "tests", "a.test.ts"));
    assert.equal(absolute.status, "accepted");
    if (absolute.status === "accepted") assert.equal(absolute.relativePath, "tests/a.test.ts");

    const missingTail = confineWorkspacePath(root, "tests/new/child.test.ts");
    assert.equal(missingTail.status, "accepted");
    if (missingTail.status === "accepted") assert.equal(missingTail.relativePath, "tests/new/child.test.ts");
  });

  it("rejects paths outside the workspace, traversal and invalid input", (t) => {
    const root = tempDir("autotest-root-");
    const outside = tempDir("autotest-outside-");
    t.after(() => rmSync(root, { recursive: true, force: true }));
    t.after(() => rmSync(outside, { recursive: true, force: true }));
    const outsideFile = join(outside, "foreign.test.ts");
    writeFileSync(outsideFile, "x");

    for (const candidate of [
      outsideFile,
      "../escape.test.ts",
      "tests/../../escape.test.ts",
      `tests/a\u0000.test.ts`,
      "",
    ]) {
      const result = confineWorkspacePath(root, candidate);
      assert.equal(result.status, "rejected", JSON.stringify(candidate));
    }
  });

  it("rejects a symlink that escapes the workspace", (t) => {
    const root = tempDir("autotest-root-");
    const outside = tempDir("autotest-outside-");
    t.after(() => rmSync(root, { recursive: true, force: true }));
    t.after(() => rmSync(outside, { recursive: true, force: true }));
    writeFileSync(join(outside, "secret.test.ts"), "x");
    symlinkSync(outside, join(root, "linked"));

    const result = confineWorkspacePath(root, "linked/secret.test.ts");
    assert.equal(result.status, "rejected");
    if (result.status === "rejected") assert.match(result.reason, /symlink|escape|outside/);
  });
});
