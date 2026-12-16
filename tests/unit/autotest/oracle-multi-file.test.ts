import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  applyPatch,
  createFixtureAdapters,
  createRecordingRunner,
  createSanitizedEnvironment,
  runSelectionPlans,
} from "../../../benchmarks/autotest/harness.ts";
import { activeFixtureAdapter } from "../../../benchmarks/autotest/harness.ts";
import { computeAdapterConfigFingerprint } from "../../../lib/autotest/execution.ts";
import { captureEnvFingerprint } from "../../../lib/autotest/fingerprints.ts";
import { ensureTestMap } from "../../../lib/autotest/graph/map.ts";
import { canonicalWorkspaceRoot } from "../../../lib/autotest/paths.ts";
import { selectTests } from "../../../lib/autotest/selection.ts";
import { openAutotestStore, type StoreResult } from "../../../lib/autotest/store.ts";

function unwrap<T>(result: StoreResult<T>, label: string): T {
  if (result.status !== "found") throw new Error(`${label}: ${result.status}: ${result.reason}`);
  return result.value;
}

describe("oracle harness selected multi-file runs", () => {
  it("runs a filtered plan spanning two files with complete attribute results", async (t) => {
    const tempDir = mkdtempSync(join(tmpdir(), "autotest-oracle-multifile-"));
    const root = join(tempDir, "workspace");
    cpSync(join(import.meta.dirname, "../../../benchmarks/autotest/fixtures/node"), root, { recursive: true });
    t.after(() => rmSync(tempDir, { recursive: true, force: true }));
    applyPatch(root, [
      { op: "write", file: "src/shared.mjs", content: "export const shared = 1;\n" },
      {
        op: "write",
        file: "tests/unit/one.test.mjs",
        content:
          'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { shared } from "../../src/shared.mjs";\ntest("one uses shared", () => { assert.equal(shared, 1); });\n',
      },
      {
        op: "write",
        file: "tests/unit/two.test.mjs",
        content:
          'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { shared } from "../../src/shared.mjs";\ntest("two uses shared", () => { assert.equal(shared, 1); });\n',
      },
    ]);
    const canonicalRoot = canonicalWorkspaceRoot(root) ?? root;
    const env = createSanitizedEnvironment();
    const runner = createRecordingRunner(env.baseEnv);
    const adapters = createFixtureAdapters(env.pathEnv);
    const adapter = activeFixtureAdapter(canonicalRoot, adapters);
    assert.equal(adapter.id, "node-test");
    const envFingerprint = captureEnvFingerprint({ env: {} });
    const configFingerprint = computeAdapterConfigFingerprint(canonicalRoot, [adapter]);
    const opened = openAutotestStore({ databasePath: join(tempDir, "autotest.db") });
    assert.equal(opened.status, "opened");
    if (opened.status !== "opened") return;
    t.after(() => opened.store.close());
    const workspace = { id: "oracle-multifile", root: canonicalRoot };
    unwrap(
      ensureTestMap(workspace, [adapter], {
        store: opened.store,
        envFingerprint,
      }) as StoreResult<unknown>,
      "map",
    );
    const selection = selectTests(workspace, ["src/shared.mjs"], {
      store: opened.store,
      adapters: [adapter],
      envFingerprint,
      timeoutMs: 500,
    });
    assert.equal(selection.wholeSuite, false);
    assert.equal(selection.filtered, true);
    assert.deepEqual(selection.targets.map((target) => target.file), [
      "tests/unit/one.test.mjs",
      "tests/unit/two.test.mjs",
    ]);
    assert.ok(configFingerprint.length > 0);
    const selectedRun = await runSelectionPlans(root, adapter, runner.runner, selection.argvPlans);
    assert.equal(selectedRun.executions.length, 1);
    const parsed = selectedRun.executions[0]?.parsed;
    assert.ok(parsed);
    assert.equal(parsed.recognized, true);
    assert.equal(parsed.complete, true, parsed.errors.join("; "));
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.unmatchedFilters, []);
    const filesByName = new Map(parsed.tests.map((test) => [test.name, test.file]));
    assert.equal(filesByName.get("one uses shared"), "tests/unit/one.test.mjs");
    assert.equal(filesByName.get("two uses shared"), "tests/unit/two.test.mjs");
  });
});
