import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { describe, it } from "node:test";

import { createNodeTestAdapter } from "../../../lib/autotest/adapters/node.ts";
import {
  ensureTestMap,
  queryAffectedTests,
  selectTests,
} from "../../../lib/autotest/index.ts";
import type { AutotestStore } from "../../../lib/autotest/store.ts";
import { createTestWorkspace, unwrapStore, writeWorkspaceFile } from "./graph-support.ts";

describe("selection latency budget and timeout fallback", () => {
  it("keeps warm query and selection latency comfortably under the 100ms budget on a 1000+ file fixture", (t) => {
    const temp = createTestWorkspace(t, "autotest-latency-", { now: () => Date.now() });
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "bench", scripts: { test: "node --test" } }));
    for (let index = 0; index < 120; index += 1) {
      writeWorkspaceFile(temp.root, `src/mod_${index}.ts`, `export const value = ${index};\n`);
      writeWorkspaceFile(
        temp.root,
        `tests/t_${index}.test.ts`,
        `import { value } from "../src/mod_${index}";\n`,
      );
    }
    for (let index = 120; index < 1_000; index += 1) {
      writeWorkspaceFile(temp.root, `src/extra_${index}.ts`, `export const extra = ${index};\n`);
    }

    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-latency", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, maxFiles: 2_000 }), "ensure bench map");

    const warm = unwrapStore(
      queryAffectedTests(workspace, ["src/mod_50.ts"], { store: temp.store, now: () => Date.now() }),
      "warm query",
    );
    assert.equal(warm.wholeSuite, false);
    assert.deepEqual(warm.tests.map((test) => test.file), ["tests/t_50.test.ts"]);

    const querySamples: number[] = [];
    for (let index = 0; index < 20; index += 1) {
      const start = performance.now();
      const result = unwrapStore(
        queryAffectedTests(workspace, ["src/mod_50.ts"], { store: temp.store }),
        "warm query sample",
      );
      querySamples.push(performance.now() - start);
      assert.equal(result.tests.length, 1);
    }
    const queryAverage = querySamples.reduce((sum, value) => sum + value, 0) / querySamples.length;
    const queryMedian = [...querySamples].sort((left, right) => left - right)[Math.floor(querySamples.length / 2)] as number;
    t.diagnostic(`warm query avg=${queryAverage.toFixed(2)}ms median=${queryMedian.toFixed(2)}ms max=${Math.max(...querySamples).toFixed(2)}ms`);
    assert.ok(queryAverage < 100, `warm query avg ${queryAverage}ms >= 100ms`);
    assert.ok(queryMedian < 100, `warm query median ${queryMedian}ms >= 100ms`);

    const selectionSamples: number[] = [];
    for (let index = 0; index < 5; index += 1) {
      const start = performance.now();
      const result = selectTests(workspace, ["src/mod_50.ts"], { store: temp.store, adapters: [adapter] });
      selectionSamples.push(performance.now() - start);
      assert.equal(result.wholeSuite, false);
      assert.deepEqual(result.targets.map((target) => target.file), ["tests/t_50.test.ts"]);
    }
    const selectionAverage = selectionSamples.reduce((sum, value) => sum + value, 0) / selectionSamples.length;
    t.diagnostic(
      `warm selection avg=${selectionAverage.toFixed(2)}ms max=${Math.max(...selectionSamples).toFixed(2)}ms`,
    );
    assert.ok(selectionAverage < 100, `warm selection avg ${selectionAverage}ms >= 100ms`);
  });

  it("falls back to the edited file's test targets and marks degraded/partial on a hard timeout or map error", (t) => {
    const temp = createTestWorkspace(t, "autotest-latency-timeout-");
    writeWorkspaceFile(temp.root, "src/a.ts", "export const a = 1;\n");
    writeWorkspaceFile(temp.root, "tests/a.test.ts", 'import { a } from "../src/a";\n');
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-timeout", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store }), "ensure timeout map");

    let clock = 10_000;
    const now = () => clock;
    const slowStore: AutotestStore = {
      ...temp.store,
      queryTestMapAffected(query) {
        clock += 600;
        return temp.store.queryTestMapAffected(query);
      },
    };

    const timedOutQuery = queryAffectedTests(workspace, ["src/a.ts"], {
      store: slowStore,
      now,
      timeoutMs: 500,
    });
    assert.equal(timedOutQuery.status, "unavailable");
    if (timedOutQuery.status === "unavailable") assert.equal(timedOutQuery.reason, "query-timeout");

    clock = 10_000;
    const fallback = selectTests(workspace, ["tests/a.test.ts"], {
      store: slowStore,
      adapters: [adapter],
      now,
      timeoutMs: 500,
    });
    assert.equal(fallback.status, "degraded");
    assert.equal(fallback.completeness, "partial");
    assert.equal(fallback.wholeSuite, false);
    assert.equal(fallback.filtered, true);
    assert.deepEqual(fallback.targets.map((target) => target.file), ["tests/a.test.ts"]);
    assert.ok(fallback.reasons.some((reason) => reason.code.includes("timeout")));
    assert.ok(fallback.gaps.some((gap) => gap.code.includes("timeout")));

    const throwingStore: AutotestStore = {
      ...temp.store,
      queryTestMapAffected() {
        throw new Error("injected map failure");
      },
    };
    const errorFallback = selectTests(workspace, ["tests/a.test.ts"], {
      store: throwingStore,
      adapters: [adapter],
    });
    assert.equal(errorFallback.status, "degraded");
    assert.equal(errorFallback.completeness, "partial");
    assert.deepEqual(errorFallback.targets.map((target) => target.file), ["tests/a.test.ts"]);
    assert.ok(errorFallback.reasons.some((reason) => reason.code.includes("error")));

    const sourceFallback = selectTests(workspace, ["src/a.ts"], {
      store: throwingStore,
      adapters: [adapter],
    });
    assert.equal(sourceFallback.status, "degraded");
    assert.equal(sourceFallback.wholeSuite, true);
    assert.deepEqual(sourceFallback.targets.map((target) => target.file), ["tests/a.test.ts"]);
  });
});
