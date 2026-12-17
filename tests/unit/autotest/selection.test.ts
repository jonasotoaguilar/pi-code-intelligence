import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createNodeTestAdapter } from "../../../lib/autotest/adapters/node.ts";
import type { Adapter } from "../../../lib/autotest/adapters/types.ts";
import {
  ensureTestMap,
  selectTests,
} from "../../../lib/autotest/index.ts";
import { createTestWorkspace, unwrapStore, writeWorkspaceFile } from "./graph-support.ts";

function writeGraphFixture(root: string): void {
  writeWorkspaceFile(root, "package.json", JSON.stringify({ name: "demo", scripts: { test: "node --test" } }));
  writeWorkspaceFile(root, "package-lock.json", "{}");
  writeWorkspaceFile(root, "src/a.ts", "export const a = 1;\n");
  writeWorkspaceFile(root, "src/b.ts", 'import { a } from "./a";\nexport const b = a + 1;\n');
  writeWorkspaceFile(root, "src/c.ts", 'import { b } from "./b";\nexport const c = b + 1;\n');
  writeWorkspaceFile(root, "src/unused.ts", "export const unused = 1;\n");
  writeWorkspaceFile(root, "tests/a.test.ts", 'import { a } from "../src/a";\n');
  writeWorkspaceFile(root, "tests/b.test.ts", 'import { b } from "../src/b";\n');
  writeWorkspaceFile(root, "tests/c.test.ts", 'import { c } from "../src/c";\n');
  writeWorkspaceFile(root, "tests/other.test.ts", "export const other = 1;\n");
}

describe("selection engine and widening rules", () => {
  it("selects direct and transitive tests, handles direct test edits, and builds deterministic file argv targets", (t) => {
    const temp = createTestWorkspace(t, "autotest-selection-");
    writeGraphFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-sel", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store }), "ensure map");

    const changedA = selectTests(workspace, ["src/a.ts"], { store: temp.store, adapters: [adapter] });
    assert.equal(changedA.adapterId, "node-test");
    assert.equal(changedA.wholeSuite, false);
    assert.equal(changedA.filtered, true);
    assert.equal(changedA.completeness, "complete");
    assert.deepEqual(changedA.targets.map((target) => target.file), [
      "tests/a.test.ts",
      "tests/b.test.ts",
      "tests/c.test.ts",
    ]);
    assert.ok(changedA.targets.every((target) => target.kind === "unit"));
    const plan = changedA.argvPlans?.[0];
    assert.equal(plan?.command, "node");
    assert.deepEqual(plan?.selection.files, ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts"]);
    assert.deepEqual(plan?.selection.files, adapter.argv({ root: temp.root, files: ["tests/c.test.ts", "tests/a.test.ts", "tests/b.test.ts"] }).selection.files);

    const changedB = selectTests(workspace, ["src/b.ts"], { store: temp.store, adapters: [adapter] });
    assert.equal(changedB.wholeSuite, false);
    assert.deepEqual(changedB.targets.map((target) => target.file), ["tests/b.test.ts", "tests/c.test.ts"]);

    const changedTest = selectTests(workspace, ["tests/a.test.ts"], { store: temp.store, adapters: [adapter] });
    assert.equal(changedTest.wholeSuite, false);
    assert.equal(changedTest.filtered, true);
    assert.deepEqual(changedTest.targets.map((target) => target.file), ["tests/a.test.ts"]);
  });

  it("bounds selection by scope depth while defaulting to transitive and preserving safety widening", (t) => {
    const temp = createTestWorkspace(t, "autotest-selection-scope-");
    writeGraphFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-scope", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store }), "ensure map");

    const transitive = selectTests(workspace, ["src/a.ts"], { store: temp.store, adapters: [adapter] });
    assert.equal(transitive.scope, "transitive");
    assert.deepEqual(transitive.targets.map((target) => target.file), [
      "tests/a.test.ts",
      "tests/b.test.ts",
      "tests/c.test.ts",
    ]);
    assert.ok(!transitive.reasons.some((reason) => reason.code === "scope-filtered"));

    const direct = selectTests(workspace, ["src/a.ts"], {
      store: temp.store,
      adapters: [adapter],
      scope: "direct",
    });
    assert.equal(direct.scope, "direct");
    assert.equal(direct.wholeSuite, false);
    assert.equal(direct.filtered, true);
    assert.deepEqual(direct.targets.map((target) => target.file), ["tests/a.test.ts"]);
    assert.ok(direct.reasons.some((reason) => reason.code === "scope-filtered"));

    const depth1 = selectTests(workspace, ["src/a.ts"], {
      store: temp.store,
      adapters: [adapter],
      scope: "depth1",
    });
    assert.equal(depth1.scope, "depth1");
    assert.deepEqual(depth1.targets.map((target) => target.file), ["tests/a.test.ts", "tests/b.test.ts"]);

    const depth2 = selectTests(workspace, ["src/a.ts"], {
      store: temp.store,
      adapters: [adapter],
      scope: "depth2",
    });
    assert.equal(depth2.scope, "depth2");
    assert.deepEqual(depth2.targets.map((target) => target.file), [
      "tests/a.test.ts",
      "tests/b.test.ts",
      "tests/c.test.ts",
    ]);

    // Direct scope narrows the matching test side without changing conservative widening.
    const manifest = selectTests(workspace, ["package.json"], {
      store: temp.store,
      adapters: [adapter],
      scope: "direct",
    });
    assert.equal(manifest.wholeSuite, true);
    assert.ok(manifest.reasons.some((reason) => reason.code === "manifest-change"));
  });

  it("always includes uncertain closures under narrowed scope and still widens on e2e", (t) => {
    const uncertainTemp = createTestWorkspace(t, "autotest-selection-scope-uncertain-");
    writeWorkspaceFile(uncertainTemp.root, "package.json", JSON.stringify({ name: "scope-uncertain", scripts: { test: "node --test" } }));
    writeWorkspaceFile(uncertainTemp.root, "src/clean.ts", "export const clean = 1;\n");
    writeWorkspaceFile(uncertainTemp.root, "src/dynamic.ts", "const loaded = import(getName());\nexport const loadedValue = loaded;\n");
    writeWorkspaceFile(uncertainTemp.root, "tests/clean.test.ts", 'import { clean } from "../src/clean";\n');
    writeWorkspaceFile(uncertainTemp.root, "tests/uncertain.test.ts", 'import { loadedValue } from "../src/dynamic";\n');
    const adapter = createNodeTestAdapter();
    const uncertainWorkspace = { id: "ws-scope-uncertain", root: uncertainTemp.root };
    unwrapStore(ensureTestMap(uncertainWorkspace, [adapter], { store: uncertainTemp.store }), "ensure uncertain map");
    const narrowed = selectTests(uncertainWorkspace, ["src/clean.ts"], {
      store: uncertainTemp.store,
      adapters: [adapter],
      scope: "direct",
    });
    assert.equal(narrowed.wholeSuite, false);
    assert.deepEqual(
      narrowed.targets.map((target) => ({ file: target.file, uncertain: target.uncertain })),
      [
        { file: "tests/clean.test.ts", uncertain: false },
        { file: "tests/uncertain.test.ts", uncertain: true },
      ],
    );

    const e2eTemp = createTestWorkspace(t, "autotest-selection-scope-e2e-");
    writeWorkspaceFile(e2eTemp.root, "src/a.ts", "export const a = 1;\n");
    writeWorkspaceFile(e2eTemp.root, "tests/a.test.ts", 'import { a } from "../src/a";\n');
    writeWorkspaceFile(e2eTemp.root, "tests/e2e/checkout.e2e.test.ts", "export const flow = 1;\n");
    const e2eAdapter = createNodeTestAdapter();
    const e2eWorkspace = { id: "ws-scope-e2e", root: e2eTemp.root };
    unwrapStore(ensureTestMap(e2eWorkspace, [e2eAdapter], { store: e2eTemp.store }), "ensure e2e map");
    const e2e = selectTests(e2eWorkspace, ["src/a.ts"], {
      store: e2eTemp.store,
      adapters: [e2eAdapter],
      scope: "direct",
    });
    assert.equal(e2e.wholeSuite, true);
    assert.ok(e2e.reasons.some((reason) => reason.code === "e2e-widening"));
  });

  it("widens to the whole suite on config, lockfile, generated, unsupported, dynamic and no-match changes", (t) => {
    const temp = createTestWorkspace(t, "autotest-selection-widen-");
    writeGraphFixture(temp.root);
    writeWorkspaceFile(temp.root, "scripts/helper.rb", "puts 'x'\n");
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-widen", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store }), "ensure map");

    const allFiles = [
      "tests/a.test.ts",
      "tests/b.test.ts",
      "tests/c.test.ts",
      "tests/other.test.ts",
    ];

    const manifest = selectTests(workspace, ["package.json"], { store: temp.store, adapters: [adapter] });
    assert.equal(manifest.wholeSuite, true);
    assert.equal(manifest.filtered, false);
    assert.ok(manifest.reasons.some((reason) => reason.code === "manifest-change"));
    assert.deepEqual(manifest.targets.map((target) => target.file), allFiles);

    const lockfile = selectTests(workspace, ["package-lock.json"], { store: temp.store, adapters: [adapter] });
    assert.equal(lockfile.wholeSuite, true);
    assert.ok(lockfile.reasons.some((reason) => reason.code === "lockfile-change"));

    const generated = selectTests(workspace, ["src/generated/client.ts"], { store: temp.store, adapters: [adapter] });
    assert.equal(generated.wholeSuite, true);
    assert.ok(generated.reasons.some((reason) => reason.code === "generated-file"));

    const unsupported = selectTests(workspace, ["scripts/helper.rb"], { store: temp.store, adapters: [adapter] });
    assert.equal(unsupported.wholeSuite, true);
    assert.ok(unsupported.reasons.some((reason) => reason.code === "unsupported-language"));
    assert.ok(unsupported.gaps.some((gap) => gap.code === "unsupported-language"));

    const noMatch = selectTests(workspace, ["src/unused.ts"], { store: temp.store, adapters: [adapter] });
    assert.equal(noMatch.wholeSuite, true);
    assert.equal(noMatch.completeness, "unknown");
    assert.ok(noMatch.reasons.some((reason) => reason.code === "no-matched-tests"));
    assert.deepEqual(noMatch.targets.map((target) => target.file), allFiles);
  });

  it("scopes an unrelated dynamic-import file gap without widening or invalidating clean closures", (t) => {
    const temp = createTestWorkspace(t, "autotest-selection-dynamic-");
    writeGraphFixture(temp.root);
    writeWorkspaceFile(temp.root, "src/dynamic.ts", "const loaded = import(getName());\nexport const loadedValue = loaded;\n");
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-dyn", root: temp.root };
    const report = unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store }), "ensure map");
    assert.equal(report.metadata.complete, true);
    assert.ok(report.gaps.some((gap) => gap.code === "dynamic-import"));

    const selection = selectTests(workspace, ["src/a.ts"], { store: temp.store, adapters: [adapter] });
    assert.equal(selection.wholeSuite, false);
    assert.equal(selection.filtered, true);
    assert.equal(selection.completeness, "complete");
    assert.deepEqual(selection.targets.map((target) => target.file), [
      "tests/a.test.ts",
      "tests/b.test.ts",
      "tests/c.test.ts",
    ]);
    assert.ok(selection.targets.every((target) => target.uncertain !== true));
    assert.equal(selection.recycleEligible, true);
    assert.ok(!selection.reasons.some((reason) => reason.code === "map-incomplete"));
  });

  it("selects integration tests by import record and widens conservatively for e2e and unknown kinds", (t) => {
    const integrationTemp = createTestWorkspace(t, "autotest-selection-integration-");
    writeWorkspaceFile(integrationTemp.root, "src/a.ts", "export const a = 1;\n");
    writeWorkspaceFile(integrationTemp.root, "src/b.ts", "export const b = 2;\n");
    writeWorkspaceFile(integrationTemp.root, "tests/a.integration.test.ts", 'import { a } from "../src/a";\n');
    writeWorkspaceFile(integrationTemp.root, "tests/b.integration.test.ts", 'import { b } from "../src/b";\n');
    const integrationAdapter = createNodeTestAdapter();
    const integrationWs = { id: "ws-int", root: integrationTemp.root };
    unwrapStore(ensureTestMap(integrationWs, [integrationAdapter], { store: integrationTemp.store }), "ensure int map");
    const integration = selectTests(integrationWs, ["src/a.ts"], {
      store: integrationTemp.store,
      adapters: [integrationAdapter],
    });
    assert.equal(integration.wholeSuite, false);
    assert.deepEqual(integration.targets.map((target) => target.file), ["tests/a.integration.test.ts"]);
    assert.equal(integration.targets[0]?.kind, "integration");

    const e2eTemp = createTestWorkspace(t, "autotest-selection-e2e-");
    writeWorkspaceFile(e2eTemp.root, "src/a.ts", "export const a = 1;\n");
    writeWorkspaceFile(e2eTemp.root, "tests/a.test.ts", 'import { a } from "../src/a";\n');
    writeWorkspaceFile(e2eTemp.root, "tests/e2e/checkout.e2e.test.ts", "export const flow = 1;\n");
    const e2eAdapter = createNodeTestAdapter();
    const e2eWs = { id: "ws-e2e", root: e2eTemp.root };
    unwrapStore(ensureTestMap(e2eWs, [e2eAdapter], { store: e2eTemp.store }), "ensure e2e map");
    const e2e = selectTests(e2eWs, ["src/a.ts"], { store: e2eTemp.store, adapters: [e2eAdapter] });
    assert.equal(e2e.wholeSuite, true);
    assert.ok(e2e.reasons.some((reason) => reason.code === "e2e-widening"));
    assert.ok(e2e.targets.some((target) => target.kind === "e2e"));

    const unknownTemp = createTestWorkspace(t, "autotest-selection-unknown-");
    writeWorkspaceFile(unknownTemp.root, "src/a.ts", "export const a = 1;\n");
    writeWorkspaceFile(unknownTemp.root, "tests/a.test.ts", 'import { a } from "../src/a";\n');
    writeWorkspaceFile(unknownTemp.root, "scripts/weird.check.ts", "export const weird = 1;\n");
    const unknownAdapter = createNodeTestAdapter({ patterns: [/\.(?:test|check)\.ts$/] });
    const unknownWs = { id: "ws-unknown", root: unknownTemp.root };
    unwrapStore(ensureTestMap(unknownWs, [unknownAdapter], { store: unknownTemp.store }), "ensure unknown map");
    const unknown = selectTests(unknownWs, ["src/a.ts"], { store: unknownTemp.store, adapters: [unknownAdapter] });
    assert.equal(unknown.wholeSuite, true);
    assert.ok(unknown.reasons.some((reason) => reason.code === "unknown-test-kind"));
    assert.ok(unknown.targets.some((target) => target.kind === "unknown"));
  });

  it("returns an unavailable/fallback state when no adapter is detected and bounds max tests", (t) => {
    const temp = createTestWorkspace(t, "autotest-selection-unavailable-");
    writeGraphFixture(temp.root);
    const noAdapter = createNodeTestAdapter({ env: { PATH: "" } });
    const workspace = { id: "ws-none", root: temp.root };
    const unavailable = selectTests(workspace, ["src/a.ts"], { store: temp.store, adapters: [noAdapter] });
    assert.equal(unavailable.status, "unavailable");
    assert.equal(unavailable.adapterId, null);
    assert.equal(unavailable.wholeSuite, true);
    assert.equal(unavailable.filtered, false);
    assert.equal(unavailable.completeness, "unknown");
    assert.deepEqual(unavailable.targets, []);
    assert.ok(unavailable.reasons.some((reason) => reason.code === "no-adapter-detected"));

    const adapter = createNodeTestAdapter();
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store }), "ensure map");
    const bounded = selectTests(workspace, ["src/a.ts"], { store: temp.store, adapters: [adapter], maxTests: 1 });
    assert.equal(bounded.truncated, true);
    assert.ok(bounded.targets.length <= 1);
    assert.equal(bounded.completeness, "partial");
    assert.ok(bounded.reasons.some((reason) => reason.code === "max-tests-bound"));
  });

  it("widens on a global setup fingerprint input change", (t) => {
    const temp = createTestWorkspace(t, "autotest-selection-setup-");
    writeWorkspaceFile(temp.root, "src/a.ts", "export const a = 1;\n");
    writeWorkspaceFile(temp.root, "tests/a.test.ts", 'import { a } from "../src/a";\n');
    writeWorkspaceFile(temp.root, "test-setup.ts", "export const setup = 1;\n");
    const base = createNodeTestAdapter();
    const adapter: Adapter = {
      ...base,
      fingerprintInputs(workspace) {
        return [
          ...base.fingerprintInputs(workspace),
          { path: "test-setup.ts", role: "global-setup" },
        ];
      },
    };
    const workspace = { id: "ws-setup", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store }), "ensure setup map");
    const selection = selectTests(workspace, ["test-setup.ts"], { store: temp.store, adapters: [adapter] });
    assert.equal(selection.wholeSuite, true);
    assert.ok(selection.reasons.some((reason) => reason.code === "global-setup-change"));
  });
});
