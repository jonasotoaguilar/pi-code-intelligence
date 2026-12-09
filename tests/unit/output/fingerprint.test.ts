import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  FINGERPRINT_ADAPTER_VERSION,
  FINGERPRINT_VERSION,
  operationFingerprint,
  type OperationIdentity,
} from "../../../lib/output/fingerprint.ts";

/**
 * The fingerprint rule (O-03, `contracts/DATA_CONTRACTS.md` §3.1):
 *
 * A fingerprint identifies one operation so two calls of it can be compared. It hashes a
 * canonical descriptor of workspace, branch, session, tool, comparison adapter, actual cwd and
 * the command and never stores or exposes the raw argument text. Arguments are normalized only
 * where the normalization is proven not to change what runs: whitespace and quoting are
 * re-spelled by the existing conservative classifier, and a path that names the same file inside
 * the workspace is written workspace-relative. Everything else — flag spelling, argument order, a
 * command the classifier cannot bound, a path outside the workspace — stays byte-exact, so two
 * calls that cannot be proven equivalent get different fingerprints.
 */

const ROOT = "/repo/worktree";

function identity(overrides: Partial<OperationIdentity> = {}): OperationIdentity {
  return {
    workspaceRoot: ROOT,
    workspaceId: "ws-1",
    sessionId: "s-1",
    branchId: "main",
    toolName: "bash",
    cwd: ROOT,
    command: "git log --oneline -8",
    ...overrides,
  };
}

function hashOf(overrides: Partial<OperationIdentity> = {}): string {
  return operationFingerprint(identity(overrides)).hash;
}

describe("operation fingerprint: equal where the representation is proven equivalent", () => {
  test("the same call has the same fingerprint", () => {
    assert.equal(hashOf(), hashOf());
    assert.equal(
      hashOf({ cwd: `${ROOT}/` }),
      hashOf(),
      "a trailing slash on the reported cwd is the same directory",
    );
  });

  test("whitespace between words is re-spelled", () => {
    assert.equal(hashOf({ command: "git  log\t--oneline     -8" }), hashOf());
  });

  test("quoting style is re-spelled", () => {
    for (const command of ["git log '--oneline' -8", 'git log "--oneline" -8', "git log \\-\\-oneline -8"]) {
      assert.equal(hashOf({ command }), hashOf(), command);
    }
  });

  test("a path inside the workspace is equal absolute, workspace-relative and dot-prefixed", () => {
    const baseline = hashOf({ command: "npx vitest run /repo/worktree/src/a.test.ts" });
    for (const command of [
      "npx vitest run src/a.test.ts",
      "npx vitest run ./src/a.test.ts",
      "npx vitest run /repo/worktree/./src/../src/a.test.ts",
    ]) {
      assert.equal(hashOf({ command }), baseline, command);
    }
  });

  test("a directory argument is equal absolute and relative, and the search root stays itself", () => {
    const baseline = hashOf({ command: "rg -n timeout /repo/worktree/src" });
    assert.equal(hashOf({ command: "rg -n timeout src" }), baseline);
    assert.equal(hashOf({ command: "rg -n timeout ." }), hashOf({ command: `rg -n timeout ${ROOT}` }));
  });
});

describe("operation fingerprint: different where the difference can change the result", () => {
  test("a window change is a different operation", () => {
    assert.notEqual(hashOf({ command: "git log --oneline -9" }), hashOf());
  });

  test("a different tool, subcommand, argument order or flag spelling is a different operation", () => {
    const baseline = hashOf();
    assert.notEqual(hashOf({ command: "git status --short" }), baseline);
    assert.notEqual(hashOf({ command: "git log -8 --oneline" }), baseline);
    assert.notEqual(
      hashOf({ command: "git log --max-count=8 --oneline" }),
      baseline,
      "flag spelling is not rewritten: an unproven equivalence is not invented",
    );
  });

  test("a path in another worktree is a different operation", () => {
    const baseline = hashOf({ command: "npx vitest run /repo/worktree/src/a.test.ts" });
    assert.notEqual(hashOf({ command: "npx vitest run /repo/worktree-b/src/a.test.ts" }), baseline);
    assert.notEqual(hashOf({ command: "npx vitest run /repo/other/src/a.test.ts" }), baseline);
  });

  test("a different cwd is a different operation, even when a relative argument resolves the same", () => {
    assert.notEqual(hashOf({ cwd: `${ROOT}/src` }), hashOf());
    assert.notEqual(
      hashOf({ cwd: `${ROOT}/src`, command: "npx vitest run a.test.ts" }),
      hashOf({ cwd: ROOT, command: "npx vitest run a.test.ts" }),
    );
  });

  test("worktree, branch, session and tool are part of the identity", () => {
    const baseline = hashOf();
    for (const difference of [
      { workspaceId: "ws-2" },
      { branchId: "feature/x" },
      { sessionId: "s-2" },
      { toolName: "recall" },
    ]) {
      assert.notEqual(hashOf(difference), baseline, JSON.stringify(difference));
    }
  });

  test("an unbounded script keeps its exact bytes, so representation differences stay differences", () => {
    const pipeline = operationFingerprint(identity({ command: "rg timeout . | head -3" }));
    assert.equal(pipeline.basis, "exact-command");
    assert.equal(pipeline.adapter, undefined);
    assert.notEqual(
      hashOf({ command: "rg  timeout   . | head -3" }),
      hashOf({ command: "rg timeout . | head -3" }),
    );
    assert.notEqual(
      hashOf({ command: "git log --oneline -8 2>/dev/null" }),
      hashOf(),
      "a redirection is not a simple command, so nothing is normalized",
    );
  });

  test("an unrecognized command keeps its exact bytes too", () => {
    assert.equal(hashOf({ command: "echo hi" }), hashOf({ command: "echo hi" }));
    assert.notEqual(hashOf({ command: "echo  hi" }), hashOf({ command: "echo hi" }));
  });
});

describe("operation fingerprint: reported basis and no stored arguments", () => {
  test("a recognized adapter names the comparison domain and the normalized basis", () => {
    const fingerprint = operationFingerprint(identity());
    assert.equal(fingerprint.adapter, "git-log");
    assert.equal(fingerprint.basis, "normalized-arguments");
    assert.match(fingerprint.hash, /^[0-9a-f]{64}$/);
    assert.equal(FINGERPRINT_VERSION, 1);
    assert.equal(FINGERPRINT_ADAPTER_VERSION, "1");
  });

  test("a command no adapter recognizes reports no comparison domain", () => {
    const fingerprint = operationFingerprint(identity({ command: "echo hi" }));
    assert.equal(fingerprint.adapter, undefined);
    assert.equal(fingerprint.basis, "exact-command");
  });

  test("the raw command and its arguments are never part of what is returned", () => {
    const fingerprint = operationFingerprint(identity({ command: "npx vitest run src/secret-name.test.ts" }));
    const serialized = JSON.stringify(fingerprint);
    assert.ok(!serialized.includes("secret-name"), serialized);
    assert.ok(!serialized.includes("--oneline"), serialized);
    assert.deepEqual(Object.keys(fingerprint).sort(), ["adapter", "basis", "hash"]);
  });
});
