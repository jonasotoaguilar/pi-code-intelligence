import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { describe, it } from "node:test";

import { createNodeTestAdapter } from "../../../lib/autotest/adapters/node.ts";
import {
  ensureTestMap,
  queryAffectedTests,
} from "../../../lib/autotest/index.ts";
import { openAutotestStore } from "../../../lib/autotest/store.ts";
import { createTestWorkspace, unwrapStore, writeWorkspaceFile } from "./graph-support.ts";

const NOW = 1_700_000_000_000;

function writeMapFixture(root: string): void {
  writeWorkspaceFile(root, "package.json", JSON.stringify({ name: "map-demo", scripts: { test: "node --test" } }));
  writeWorkspaceFile(root, "src/a.ts", "export const a = 1;\n");
  writeWorkspaceFile(root, "src/b.ts", "export const b = 2;\n");
  writeWorkspaceFile(root, "src/c.ts", "export const c = 3;\n");
  writeWorkspaceFile(root, "tests/a.test.ts", 'import { a } from "../src/a";\n');
  writeWorkspaceFile(root, "tests/b.test.ts", 'import { b } from "../src/b";\n');
}

describe("precomputed test map store", () => {
  it("persists map metadata and affected-test lookups across store reopen", (t) => {
    const temp = createTestWorkspace(t, "autotest-map-", { now: () => NOW });
    writeMapFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-map", root: temp.root };

    const report = unwrapStore(
      ensureTestMap(workspace, [adapter], { store: temp.store, now: () => NOW }),
      "ensure map",
    );
    assert.equal(report.mode, "full");
    assert.equal(report.metadata.workspaceId, "ws-map");
    assert.equal(report.metadata.adapterSet, "node-test@1.0.0");
    assert.equal(report.metadata.builtAt, NOW);
    assert.equal(report.metadata.complete, true);
    assert.equal(report.metadata.mapFingerprint.length, 64);
    assert.ok(report.metadata.fingerprintInputs.some((input) => input.path === "package.json" && input.role === "manifest"));

    const before = unwrapStore(queryAffectedTests(workspace, ["src/a.ts"], { store: temp.store }), "query before reopen");
    assert.deepEqual(before.tests.map((test) => test.file), ["tests/a.test.ts"]);
    assert.deepEqual(before.metadata?.fingerprintInputs, report.metadata.fingerprintInputs);

    temp.store.close();
    const reopened = openAutotestStore({ databasePath: temp.databasePath, now: () => NOW + 1_000 });
    assert.equal(reopened.status, "opened");
    if (reopened.status !== "opened") return;
    t.after(() => reopened.store.close());
    assert.equal(reopened.report.rebuilt, "none");

    const after = unwrapStore(queryAffectedTests(workspace, ["src/a.ts"], { store: reopened.store }), "query after reopen");
    assert.equal(after.wholeSuite, false);
    assert.deepEqual(after.tests.map((test) => test.file), ["tests/a.test.ts"]);
    assert.equal(after.totalTests, 2);
  });

  it("updates incrementally for changed files and fully rebuilds on config/lockfile/env changes", (t) => {
    const temp = createTestWorkspace(t, "autotest-map-incremental-", { now: () => NOW });
    writeMapFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-inc", root: temp.root };

    const initial = unwrapStore(
      ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: "env-1" }),
      "initial map",
    );
    const beforeC = unwrapStore(queryAffectedTests(workspace, ["src/c.ts"], { store: temp.store }), "query c before");
    assert.equal(beforeC.wholeSuite, true);
    assert.ok(beforeC.reasons.some((reason) => reason.code === "no-matched-tests"));

    writeWorkspaceFile(temp.root, "src/a.ts", 'import { c } from "./c";\nexport const a = c + 1;\n');
    const incremental = unwrapStore(
      ensureTestMap(workspace, [adapter], {
        store: temp.store,
        changedFiles: ["src/a.ts"],
        envFingerprint: "env-1",
        now: () => NOW + 50,
      }),
      "incremental map",
    );
    assert.equal(incremental.mode, "incremental");
    assert.deepEqual(incremental.extractedFiles, ["src/a.ts"]);
    assert.ok(incremental.reusedFiles >= 1);
    assert.equal(incremental.metadata.builtAt, initial.metadata.builtAt);
    assert.equal(incremental.metadata.updatedAt, NOW + 50);

    const afterC = unwrapStore(queryAffectedTests(workspace, ["src/c.ts"], { store: temp.store }), "query c after");
    assert.equal(afterC.wholeSuite, false);
    assert.deepEqual(afterC.tests.map((test) => test.file), ["tests/a.test.ts"]);

    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "changed", scripts: { test: "node --test" } }));
    const configRebuild = unwrapStore(
      ensureTestMap(workspace, [adapter], {
        store: temp.store,
        changedFiles: ["package.json"],
        envFingerprint: "env-1",
        now: () => NOW + 100,
      }),
      "config rebuild",
    );
    assert.equal(configRebuild.mode, "full");
    assert.equal(configRebuild.metadata.builtAt, NOW + 100);

    const envRebuild = unwrapStore(
      ensureTestMap(workspace, [adapter], {
        store: temp.store,
        changedFiles: ["src/a.ts"],
        envFingerprint: "env-2",
        now: () => NOW + 150,
      }),
      "env rebuild",
    );
    assert.equal(envRebuild.mode, "full");
    assert.equal(envRebuild.metadata.builtAt, NOW + 150);
  });

  it("keeps maps isolated per workspace in the same store", (t) => {
    const temp = createTestWorkspace(t, "autotest-map-isolation-");
    writeWorkspaceFile(temp.root, "src/a.ts", "export const a = 1;\n");
    writeWorkspaceFile(temp.root, "tests/one.test.ts", 'import { a } from "../src/a";\n');
    // Keep both roots inside the temp directory so the existing teardown removes them.
    const secondRoot = `${temp.root}/../workspace-two`;
    writeWorkspaceFile(secondRoot, "src/a.ts", "export const a = 2;\n");
    writeWorkspaceFile(secondRoot, "tests/two.test.ts", 'import { a } from "../src/a";\n');

    const adapter = createNodeTestAdapter();
    const wsOne = { id: "ws-one", root: temp.root };
    const wsTwo = { id: "ws-two", root: secondRoot };
    unwrapStore(ensureTestMap(wsOne, [adapter], { store: temp.store }), "map one");
    unwrapStore(ensureTestMap(wsTwo, [adapter], { store: temp.store }), "map two");

    const one = unwrapStore(queryAffectedTests(wsOne, ["src/a.ts"], { store: temp.store }), "query one");
    const two = unwrapStore(queryAffectedTests(wsTwo, ["src/a.ts"], { store: temp.store }), "query two");
    assert.deepEqual(one.tests.map((test) => test.file), ["tests/one.test.ts"]);
    assert.deepEqual(two.tests.map((test) => test.file), ["tests/two.test.ts"]);
    assert.equal(one.totalTests, 1);
    assert.equal(two.totalTests, 1);
  });

  it("rebuilds a corrupt store and remains usable for map queries", (t) => {
    const temp = createTestWorkspace(t, "autotest-map-corrupt-");
    writeMapFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-corrupt", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store }), "map before corrupt");
    temp.store.close();
    writeFileSync(temp.databasePath, "this is not a sqlite database");

    const reopened = openAutotestStore({ databasePath: temp.databasePath });
    assert.equal(reopened.status, "opened");
    if (reopened.status !== "opened") return;
    t.after(() => reopened.store.close());
    assert.equal(reopened.report.rebuilt, "corrupt");

    const rebuilt = unwrapStore(ensureTestMap(workspace, [adapter], { store: reopened.store }), "map after corrupt");
    assert.equal(rebuilt.mode, "full");
    const query = unwrapStore(queryAffectedTests(workspace, ["src/a.ts"], { store: reopened.store }), "query after corrupt");
    assert.deepEqual(query.tests.map((test) => test.file), ["tests/a.test.ts"]);
  });

  it("bounds closure depth as a scoped local gap that marks the test closure uncertain", (t) => {
    const temp = createTestWorkspace(t, "autotest-map-bounds-");
    writeWorkspaceFile(temp.root, "src/a.ts", "export const a = 1;\n");
    writeWorkspaceFile(temp.root, "src/b.ts", 'import { a } from "./a";\nexport const b = a + 1;\n');
    writeWorkspaceFile(temp.root, "src/c.ts", 'import { b } from "./b";\nexport const c = b + 1;\n');
    writeWorkspaceFile(temp.root, "tests/c.test.ts", 'import { c } from "../src/c";\n');
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-bounds", root: temp.root };
    const report = unwrapStore(
      ensureTestMap(workspace, [adapter], { store: temp.store, maxDepth: 1 }),
      "bounded map",
    );
    assert.equal(report.metadata.complete, true);
    assert.ok(report.gaps.some((gap) => gap.code === "max-depth-exceeded"));

    const query = unwrapStore(queryAffectedTests(workspace, ["src/c.ts"], { store: temp.store }), "bounded query");
    assert.equal(query.wholeSuite, false);
    assert.deepEqual(query.tests.map((test) => test.file), ["tests/c.test.ts"]);
    assert.equal(query.tests[0]?.uncertain, true);
    assert.equal(query.completeness, "partial");
    assert.ok(query.reasons.some((reason) => reason.code === "uncertain-closure"));
    assert.ok(query.gaps.some((gap) => gap.code === "max-depth-exceeded"));
  });
});
