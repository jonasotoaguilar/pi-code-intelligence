import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import type { CommandResult, CommandRunner } from "../../../contracts/ports.ts";
import { createNodeTestAdapter } from "../../../lib/autotest/adapters/node.ts";
import type { Adapter } from "../../../lib/autotest/adapters/types.ts";
import { observeBashTestRun } from "../../../lib/autotest/bash-observe.ts";
import { runAffectedAutoTests } from "../../../lib/autotest/execution.ts";
import { captureEnvFingerprint, digestFile } from "../../../lib/autotest/fingerprints.ts";
import { ensureTestMap, selectTests } from "../../../lib/autotest/index.ts";
import { openAutotestStore, type TestMapSnapshot } from "../../../lib/autotest/index.ts";
import { createTestWorkspace, unwrapStore, writeWorkspaceFile } from "./graph-support.ts";

const ENV_FP = captureEnvFingerprint();
const FIXTURE_ROOT = fileURLToPath(new URL("./fixtures/real-gap-like", import.meta.url));

function writeScopedFixture(root: string): void {
  writeWorkspaceFile(root, "package.json", JSON.stringify({ name: "scoped", scripts: { test: "node --test" } }));
  writeWorkspaceFile(root, "src/a.ts", "export const a = 1;\n");
  writeWorkspaceFile(root, "src/b.ts", "export const b = 2;\n");
  writeWorkspaceFile(root, "src/dynamic.ts", "const loaded = import(getName());\nexport const loadedValue = loaded;\n");
  writeWorkspaceFile(root, "tests/a.test.ts", 'import { a } from "../src/a";\n');
  writeWorkspaceFile(root, "tests/b.test.ts", 'import { b } from "../src/b";\n');
}

function writeUncertainFixture(root: string): void {
  writeWorkspaceFile(root, "package.json", JSON.stringify({ name: "uncertain", scripts: { test: "node --test" } }));
  writeWorkspaceFile(root, "src/clean.ts", "export const clean = 1;\n");
  writeWorkspaceFile(root, "src/dynamic.ts", "const loaded = import(getName());\nexport const loadedValue = loaded;\n");
  writeWorkspaceFile(root, "tests/clean.test.ts", 'import { clean } from "../src/clean";\n');
  writeWorkspaceFile(root, "tests/uncertain.test.ts", 'import { loadedValue } from "../src/dynamic";\n');
}

function tapFor(root: string, entries: Array<{ file: string; name: string; ok?: boolean }>): string {
  const lines = ["TAP version 13"];
  entries.forEach((entry, index) => {
    const ok = entry.ok !== false;
    lines.push(`# Subtest: ${entry.name}`);
    lines.push(`${ok ? "ok" : "not ok"} ${index + 1} - ${entry.name}`);
    lines.push("  ---");
    lines.push("  duration_ms: 1.0");
    lines.push("  type: 'test'");
    lines.push(`  location: '${root}/${entry.file}:1:1'`);
    lines.push("  ...");
  });
  lines.push(`1..${entries.length}`);
  lines.push(`# tests ${entries.length}`);
  lines.push("# suites 0");
  lines.push(`# pass ${entries.filter((entry) => entry.ok !== false).length}`);
  lines.push(`# fail ${entries.filter((entry) => entry.ok === false).length}`);
  lines.push("# cancelled 0");
  lines.push("# skipped 0");
  lines.push("# todo 0");
  return `${lines.join("\n")}\n`;
}

function normalizedSnapshot(snapshot: TestMapSnapshot): unknown {
  return {
    metadata: {
      adapterSet: snapshot.metadata.adapterSet,
      mapFingerprint: snapshot.metadata.mapFingerprint,
      envFingerprint: snapshot.metadata.envFingerprint ?? null,
      complete: snapshot.metadata.complete,
      graphVersion: snapshot.metadata.graphVersion,
      buildGaps: snapshot.metadata.buildGaps,
      fingerprintInputs: snapshot.metadata.fingerprintInputs,
    },
    files: snapshot.files,
    edges: snapshot.edges,
    gaps: snapshot.gaps,
    tests: snapshot.tests,
  };
}

describe("scoped map gaps and incremental updates (T8b)", () => {
  it("scopes local file gaps to their closure and keeps an unrelated edit filtered and incremental", (t) => {
    const temp = createTestWorkspace(t, "autotest-scoped-local-");
    writeScopedFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-scoped-local", root: temp.root };

    const report = unwrapStore(
      ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }),
      "ensure map",
    );
    assert.equal(report.metadata.complete, true);
    assert.ok(report.gaps.some((gap) => gap.code === "dynamic-import" && gap.file === "src/dynamic.ts"));

    writeWorkspaceFile(temp.root, "src/a.ts", "export const a = 2;\n");
    const incremental = unwrapStore(
      ensureTestMap(workspace, [adapter], {
        store: temp.store,
        changedFiles: ["src/a.ts"],
        envFingerprint: ENV_FP,
      }),
      "incremental update",
    );
    assert.equal(incremental.mode, "incremental");
    assert.equal(incremental.reason, "changed-files");
    assert.deepEqual(incremental.extractedFiles, ["src/a.ts"]);
    assert.equal(incremental.rowsTouched?.files, 1);
    assert.equal(incremental.rowsTouched?.tests, 1);

    const selection = selectTests(workspace, ["src/a.ts"], {
      store: temp.store,
      adapters: [adapter],
      envFingerprint: ENV_FP,
    });
    assert.equal(selection.status, "selected");
    assert.equal(selection.wholeSuite, false);
    assert.equal(selection.filtered, true);
    assert.deepEqual(selection.targets.map((target) => target.file), ["tests/a.test.ts"]);
    assert.equal(selection.targets[0]?.uncertain, false);
    assert.equal(selection.recycleEligible, true);
    assert.ok(!selection.reasons.some((reason) => reason.code === "map-incomplete"));
  });

  it("always selects tests with an uncertain closure and never recycles their PASS", async (t) => {
    const temp = createTestWorkspace(t, "autotest-scoped-uncertain-");
    writeUncertainFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-scoped-uncertain", root: temp.root };
    const report = unwrapStore(
      ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }),
      "ensure map",
    );
    assert.equal(report.metadata.complete, true);
    assert.ok(report.gaps.some((gap) => gap.code === "dynamic-import"));

    const snapshot = unwrapStore(temp.store.readTestMapSnapshot({ workspaceId: workspace.id }), "snapshot");
    const uncertain = snapshot.tests.find((test) => test.file === "tests/uncertain.test.ts");
    const clean = snapshot.tests.find((test) => test.file === "tests/clean.test.ts");
    assert.equal(uncertain?.uncertain, true);
    assert.equal(clean?.uncertain, false);

    const selection = selectTests(workspace, ["src/clean.ts"], {
      store: temp.store,
      adapters: [adapter],
      envFingerprint: ENV_FP,
    });
    assert.equal(selection.wholeSuite, false);
    assert.deepEqual(
      selection.targets.map((target) => ({ file: target.file, uncertain: target.uncertain })),
      [
        { file: "tests/clean.test.ts", uncertain: false },
        { file: "tests/uncertain.test.ts", uncertain: true },
      ],
    );

    // Complete unfiltered bash run: the clean target can seed a recyclable PASS; the uncertain
    // target never seeds a recyclable PASS and is rejected by the store's recycle query too.
    const outcome = observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test",
      output: tapFor(temp.root, [
        { file: "tests/clean.test.ts", name: "clean" },
        { file: "tests/uncertain.test.ts", name: "uncertain" },
      ]),
      outputComplete: true,
      exitCode: 0,
      adapters: [adapter],
    });
    assert.equal(outcome.status, "recorded");
    const snapshotAfter = unwrapStore(temp.store.readTestMapSnapshot({ workspaceId: workspace.id }), "snapshot after");
    const recycle = unwrapStore(
      temp.store.queryRecyclablePlan({
        workspaceId: workspace.id,
        envFingerprint: ENV_FP,
        configFingerprint: (await import("../../../lib/autotest/execution.ts")).computeAdapterConfigFingerprint(temp.root, [adapter]),
        runner: { runner: "node-test", adapterVersion: adapter.version, command: "node --test", filter: null },
        tests: snapshotAfter.tests.map((test) => {
          const safe = test.file;
          return {
            testId: test.testId,
            file: safe,
            name: test.name,
            kind: test.kind,
            testFileDigest: digestFile(join(temp.root, safe)),
            dependencyDigest: test.dependencyDigest,
          };
        }),
      }),
      "recycle plan",
    );
    const byFile = new Map(recycle.entries.map((entry) => [entry.file, entry]));
    assert.equal(byFile.get("tests/uncertain.test.ts")?.recyclable, false);
    assert.equal(byFile.get("tests/uncertain.test.ts")?.reason, "uncertain-closure");
    assert.equal(byFile.get("tests/clean.test.ts")?.recyclable, true);

    // Hook on clean source edit: once a complete pass is stored for the new digest, the clean
    // target recycles while the uncertain test still executes fresh.
    writeWorkspaceFile(temp.root, "src/clean.ts", "export const clean = 2;\n");
    unwrapStore(
      ensureTestMap(workspace, [adapter], {
        store: temp.store,
        changedFiles: ["src/clean.ts"],
        envFingerprint: ENV_FP,
      }),
      "re-map clean",
    );
    const reseed = observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test",
      output: tapFor(temp.root, [
        { file: "tests/clean.test.ts", name: "clean" },
        { file: "tests/uncertain.test.ts", name: "uncertain" },
      ]),
      outputComplete: true,
      exitCode: 0,
      adapters: [adapter],
    });
    assert.equal(reseed.status, "recorded");
    const calls: string[][] = [];
    const runner: CommandRunner = {
      async run(command, request): Promise<CommandResult> {
        calls.push([command, ...request.args]);
        const files = request.args.filter((arg) => arg.endsWith(".test.ts"));
        return {
          exitCode: 0,
          signal: null,
          stdout: tapFor(temp.root, files.map((file) => ({ file, name: file }))),
          stderr: "",
          durationMs: 1,
          timedOut: false,
          cancelled: false,
          truncated: false,
        };
      },
    };
    const hook = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/clean.ts"],
      trigger: "edit",
      toolCallId: "uncertain-recycle",
      adapters: [adapter],
      runner,
      timeoutMs: 5_000,
    });
    assert.equal(hook.status, "completed", hook.status === "unchanged" ? hook.reason : "");
    if (hook.status !== "completed") return;
    assert.equal(calls.length, 1);
    assert.ok((calls[0] ?? []).includes("tests/uncertain.test.ts"));
    assert.ok(!(calls[0] ?? []).includes("tests/clean.test.ts"));
    assert.equal(hook.recycled, 1);
    assert.equal(hook.total, 2);

    // Editing the gap file itself stays scoped (dependent uncertain test selected, no whole suite).
    writeWorkspaceFile(temp.root, "src/dynamic.ts", "const loaded = import(getName());\nexport const loadedValue = loaded;\nexport const extra = 1;\n");
    const gapSelection = selectTests(workspace, ["src/dynamic.ts"], {
      store: temp.store,
      adapters: [adapter],
      envFingerprint: ENV_FP,
    });
    assert.equal(gapSelection.wholeSuite, false);
    assert.deepEqual(gapSelection.targets.map((target) => target.file), ["tests/uncertain.test.ts"]);
    assert.equal(gapSelection.targets[0]?.uncertain, true);
  });

  it("widens the whole suite for workspace-level global gaps such as go.mod missing", (t) => {
    const temp = createTestWorkspace(t, "autotest-scoped-global-");
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "global-gap", scripts: { test: "node --test" } }));
    writeWorkspaceFile(temp.root, "src/a.ts", "export const a = 1;\n");
    writeWorkspaceFile(temp.root, "tests/a.test.ts", 'import { a } from "../src/a";\n');
    writeWorkspaceFile(temp.root, "cmd/main.go", "package main\n\nfunc main() {}\n");
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-scoped-global", root: temp.root };
    const report = unwrapStore(
      ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }),
      "ensure global map",
    );
    assert.equal(report.metadata.complete, false);
    assert.ok(report.gaps.some((gap) => gap.code === "go-mod-missing"));

    const selection = selectTests(workspace, ["src/a.ts"], {
      store: temp.store,
      adapters: [adapter],
      envFingerprint: ENV_FP,
    });
    assert.equal(selection.wholeSuite, true);
    assert.equal(selection.filtered, false);
    assert.equal(selection.recycleEligible, false);
    assert.ok(selection.reasons.some((reason) => reason.code === "map-incomplete"));
    assert.ok(selection.gaps.some((gap) => gap.code === "go-mod-missing"));
  });

  it("widens the whole suite when an unsupported-language file changes or is added", (t) => {
    const temp = createTestWorkspace(t, "autotest-scoped-unsupported-");
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "asset-gap", scripts: { test: "node --test" } }));
    writeWorkspaceFile(temp.root, "src/clean.ts", "export const clean = 1;\n");
    writeWorkspaceFile(temp.root, "data/config.rb", "puts 'asset'\n");
    writeWorkspaceFile(temp.root, "tests/asset.test.ts", 'import data from "../data/config.rb";\n');
    writeWorkspaceFile(temp.root, "tests/clean.test.ts", 'import { clean } from "../src/clean";\n');
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-scoped-unsupported", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");

    writeWorkspaceFile(temp.root, "data/config.rb", "puts 'asset 2'\n");
    const incremental = unwrapStore(
      ensureTestMap(workspace, [adapter], {
        store: temp.store,
        changedFiles: ["data/config.rb"],
        envFingerprint: ENV_FP,
      }),
      "incremental asset update",
    );
    assert.equal(incremental.mode, "incremental");

    const selection = selectTests(workspace, ["data/config.rb"], {
      store: temp.store,
      adapters: [adapter],
      envFingerprint: ENV_FP,
    });
    assert.equal(selection.wholeSuite, true);
    assert.equal(selection.filtered, false);
    assert.equal(selection.recycleEligible, false);
    assert.ok(selection.reasons.some((reason) => reason.code === "unsupported-language"));
    assert.ok(selection.gaps.some((gap) => gap.code === "unsupported-language"));
    assert.deepEqual(selection.targets.map((target) => target.file), ["tests/asset.test.ts", "tests/clean.test.ts"]);

    writeWorkspaceFile(temp.root, "scripts/helper.rb", "puts 'unrelated'\n");
    const added = selectTests(workspace, ["scripts/helper.rb"], {
      store: temp.store,
      adapters: [adapter],
      envFingerprint: ENV_FP,
    });
    assert.equal(added.wholeSuite, true);
    assert.equal(added.filtered, false);
    assert.equal(added.recycleEligible, false);
    assert.ok(added.reasons.some((reason) => reason.code === "unsupported-language"));
    assert.ok(added.gaps.some((gap) => gap.code === "unsupported-language"));
    assert.deepEqual(added.targets.map((target) => target.file), ["tests/asset.test.ts", "tests/clean.test.ts"]);
  });

  it("handles incremental edits, additions, deletions, test changes and gap changes matching a full rebuild", async (t) => {
    const temp = createTestWorkspace(t, "autotest-incremental-diff-");
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "diff", scripts: { test: "node --test" } }));
    writeWorkspaceFile(temp.root, "src/dynamic.ts", "const loaded = import(getName());\nexport const loadedValue = loaded;\n");
    for (let index = 0; index < 10; index += 1) {
      writeWorkspaceFile(temp.root, `src/mod_${index}.ts`, `export const value = ${index};\n`);
      writeWorkspaceFile(temp.root, `tests/mod_${index}.test.ts`, `import { value } from "../src/mod_${index}";\n`);
    }
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-incremental-diff", root: temp.root };
    const opened = openAutotestStore({ databasePath: join(temp.dir, "incremental.db") });
    assert.equal(opened.status, "opened");
    if (opened.status !== "opened") return;
    t.after(() => opened.store.close());
    const incrementalStore = opened.store;
    unwrapStore(
      ensureTestMap(workspace, [adapter], { store: incrementalStore, envFingerprint: ENV_FP, now: () => 1_700_000_000_000 }),
      "initial map",
    );

    const compare = (step: string): void => {
      const fresh = openAutotestStore({ databasePath: join(temp.dir, `full-${step}.db`) });
      assert.equal(fresh.status, "opened");
      if (fresh.status !== "opened") return;
      try {
        const fullWorkspace = { id: `ws-full-${step}`, root: temp.root };
        unwrapStore(
          ensureTestMap(fullWorkspace, [adapter], { store: fresh.store, envFingerprint: ENV_FP, now: () => 1_700_000_100_000 }),
          "full map",
        );
        const left = unwrapStore(incrementalStore.readTestMapSnapshot({ workspaceId: workspace.id }), "inc snapshot");
        const right = unwrapStore(fresh.store.readTestMapSnapshot({ workspaceId: fullWorkspace.id }), "full snapshot");
        assert.deepEqual(normalizedSnapshot(left), normalizedSnapshot(right), `snapshot mismatch at ${step}`);
      } finally {
        fresh.store.close();
      }
    };

    let step = 0;
    const runIncremental = (changedFiles: readonly string[]) => {
      step += 1;
      const report = unwrapStore(
        ensureTestMap(workspace, [adapter], {
          store: incrementalStore,
          changedFiles,
          envFingerprint: ENV_FP,
          now: () => 1_700_000_000_000 + step * 50,
        }),
        `incremental ${step}`,
      );
      assert.equal(report.mode, "incremental", `step ${step} mode`);
      compare(`step-${step}`);
      return report;
    };

    // 1. Edit one source file among ten: only one test/file row touched.
    writeWorkspaceFile(temp.root, "src/mod_3.ts", "export const value = 33;\n");
    const editReport = runIncremental(["src/mod_3.ts"]);
    assert.equal(editReport.rowsTouched?.files, 1);
    assert.ok((editReport.rowsTouched?.tests ?? 0) <= 1, JSON.stringify(editReport.rowsTouched));

    // 2. Add a dependency file and change an import to use it.
    writeWorkspaceFile(temp.root, "src/added.ts", "export const added = 1;\n");
    writeWorkspaceFile(temp.root, "src/mod_3.ts", 'import { added } from "./added";\nexport const value = 33 + added;\n');
    runIncremental(["src/added.ts", "src/mod_3.ts"]);

    // 3. Delete a dependency file and update the importer.
    rmSync(join(temp.root, "src/added.ts"));
    writeWorkspaceFile(temp.root, "src/mod_3.ts", "export const value = 34;\n");
    runIncremental(["src/added.ts", "src/mod_3.ts"]);

    // 4. Change a test file (same path, changed content).
    writeWorkspaceFile(temp.root, "tests/mod_3.test.ts", 'import { value } from "../src/mod_3";\nexport const extra = value;\n');
    runIncremental(["tests/mod_3.test.ts"]);

    // 5. Add a new test file.
    writeWorkspaceFile(temp.root, "tests/new.test.ts", 'import { value } from "../src/mod_0";\n');
    runIncremental(["tests/new.test.ts"]);

    // 6. Delete a test file.
    rmSync(join(temp.root, "tests/new.test.ts"));
    runIncremental(["tests/new.test.ts"]);

    // 7. Change gap status: add a dynamic import to an existing file.
    writeWorkspaceFile(temp.root, "src/mod_5.ts", 'const loaded = import(getName());\nexport const value = loaded;\n');
    const gapReport = runIncremental(["src/mod_5.ts"]);
    assert.ok(gapReport.gaps.some((gap) => gap.code === "dynamic-import" && gap.file === "src/mod_5.ts"));
    const gapSnapshot = unwrapStore(incrementalStore.readTestMapSnapshot({ workspaceId: workspace.id }), "gap snapshot");
    assert.equal(gapSnapshot.tests.find((test) => test.file === "tests/mod_5.test.ts")?.uncertain, true);

    // 8. Remove the gap again.
    writeWorkspaceFile(temp.root, "src/mod_5.ts", "export const value = 5;\n");
    runIncremental(["src/mod_5.ts"]);
    const cleanSnapshot = unwrapStore(incrementalStore.readTestMapSnapshot({ workspaceId: workspace.id }), "clean snapshot");
    assert.equal(cleanSnapshot.tests.find((test) => test.file === "tests/mod_5.test.ts")?.uncertain, false);

    // 9. Rename a source file and update its test without naming the old path in changedFiles.
    rmSync(join(temp.root, "src/mod_4.ts"));
    writeWorkspaceFile(temp.root, "src/mod_4_renamed.ts", "export const value = 4;\n");
    writeWorkspaceFile(temp.root, "tests/mod_4.test.ts", 'import { value } from "../src/mod_4_renamed";\n');
    runIncremental(["src/mod_4_renamed.ts", "tests/mod_4.test.ts"]);
    const renamedSnapshot = unwrapStore(incrementalStore.readTestMapSnapshot({ workspaceId: workspace.id }), "renamed snapshot");
    assert.equal(renamedSnapshot.files.some((file) => file.path === "src/mod_4.ts"), false);
    assert.equal(renamedSnapshot.files.some((file) => file.path === "src/mod_4_renamed.ts"), true);
  });

  it("reuses detected adapters, enumeration and config fingerprint within and across edits with safe invalidation", async (t) => {
    const temp = createTestWorkspace(t, "autotest-hook-reuse-");
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "reuse", scripts: { test: "node --test" } }));
    writeWorkspaceFile(temp.root, "src/math.ts", "export const add = (a: number, b: number) => a + b;\n");
    writeWorkspaceFile(temp.root, "tests/math.test.ts", 'import { add } from "../src/math";\n');
    const workspace = { id: "ws-hook-reuse", root: temp.root };
    const base = createNodeTestAdapter();
    const counts = { detect: 0, enumerate: 0, fingerprint: 0 };
    const spy: Adapter = {
      ...base,
      detect(ws) {
        counts.detect += 1;
        return base.detect(ws);
      },
      enumerate(ws) {
        counts.enumerate += 1;
        return base.enumerate(ws);
      },
      fingerprintInputs(ws) {
        counts.fingerprint += 1;
        return base.fingerprintInputs(ws);
      },
    };
    let reusedSnapshots = 0;
    const storeProxy = new Proxy(temp.store, {
      get(target, property): unknown {
        const value = Reflect.get(target, property, target);
        if (typeof value !== "function" || typeof property !== "string") return value;
        return (...args: unknown[]): unknown => {
          if (property === "readTestMapSnapshot") reusedSnapshots += 1;
          return Reflect.apply(value as (...inner: unknown[]) => unknown, target, args);
        };
      },
    });
    const runner: CommandRunner = {
      async run(_command, request): Promise<CommandResult> {
        const files = request.args.filter((arg) => arg.endsWith(".test.ts"));
        return {
          exitCode: 0,
          signal: null,
          stdout: files.length === 0 ? tapFor(temp.root, [{ file: "tests/math.test.ts", name: "math" }]) : tapFor(temp.root, files.map((file) => ({ file, name: file }))),
          stderr: "",
          durationMs: 1,
          timedOut: false,
          cancelled: false,
          truncated: false,
        };
      },
    };
    const run = async (changedFiles: readonly string[], id: string) =>
      await runAffectedAutoTests({
        store: storeProxy,
        workspace,
        changedFiles,
        trigger: "edit",
        toolCallId: id,
        adapters: [spy],
        runner,
        timeoutMs: 5_000,
      });

    writeWorkspaceFile(temp.root, "src/math.ts", "export const add = (a: number, b: number) => a + b + 0;\n");
    const first = await run(["src/math.ts"], "reuse-1");
    assert.equal(first.status, "completed", first.status === "unchanged" ? first.reason : "");
    assert.equal(counts.detect, 1, "detect once inside the hook pass");
    assert.equal(counts.enumerate, 1, "enumerate once inside the hook pass");
    assert.equal(counts.fingerprint, 1, "fingerprint once inside the hook pass");

    counts.detect = 0;
    counts.enumerate = 0;
    counts.fingerprint = 0;
    writeWorkspaceFile(temp.root, "src/math.ts", "export const add = (a: number, b: number) => a + b + 1;\n");
    const second = await run(["src/math.ts"], "reuse-2");
    assert.equal(second.status, "completed", second.status === "unchanged" ? second.reason : "");
    assert.deepEqual(counts, { detect: 0, enumerate: 0, fingerprint: 0 }, "steady source edit reuses cached analysis");
    assert.equal(reusedSnapshots, 0, "hook never reloads a full map snapshot");

    // Test-file content change invalidates enumeration (Go/pytest/Rust parse bodies; safe for Node).
    counts.detect = 0;
    counts.enumerate = 0;
    counts.fingerprint = 0;
    writeWorkspaceFile(temp.root, "tests/math.test.ts", 'import { add } from "../src/math";\nexport const x = add(1, 2);\n');
    const testEdit = await run(["tests/math.test.ts"], "reuse-test-edit");
    assert.equal(testEdit.status, "completed", testEdit.status === "unchanged" ? testEdit.reason : "");
    assert.equal(counts.detect, 0);
    assert.equal(counts.enumerate, 1);
    assert.equal(counts.fingerprint, 0);

    // Config change invalidates detection, enumeration, fingerprint and triggers a full map rebuild.
    counts.detect = 0;
    counts.enumerate = 0;
    counts.fingerprint = 0;
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "reuse", scripts: { test: "node --test" }, version: "1.0.1" }));
    writeWorkspaceFile(temp.root, "src/math.ts", "export const add = (a: number, b: number) => a + b + 2;\n");
    const configEdit = await run(["package.json", "src/math.ts"], "reuse-config");
    assert.equal(configEdit.status, "completed", configEdit.status === "unchanged" ? configEdit.reason : "");
    assert.equal(counts.detect, 1);
    assert.equal(counts.enumerate, 1);
    assert.equal(counts.fingerprint, 1);
    assert.equal(reusedSnapshots, 0);
  });

  it("skips unchanged hashing via mtime+size stamps and detects a rewritten file", (t) => {
    const temp = createTestWorkspace(t, "autotest-hash-stamp-");
    const target = writeWorkspaceFile(temp.root, "config.json", '{"a":1}\n');
    const first = digestFile(target);
    assert.equal(digestFile(target), first);
    writeFileSync(target, '{"a":12345}\n', "utf8");
    const second = digestFile(target);
    assert.notEqual(second, first);
    assert.equal(digestFile(target), second);
  });

  it("keeps zero escaped failures on a real-gap-like fixture with an unrelated dynamic gap", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "autotest-real-gap-fixture-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const root = join(dir, "workspace");
    cpSync(FIXTURE_ROOT, root, { recursive: true });
    const opened = openAutotestStore({ databasePath: join(dir, "autotest.db") });
    assert.equal(opened.status, "opened");
    if (opened.status !== "opened") return;
    t.after(() => opened.store.close());
    const store = opened.store;
    const workspace = { id: "ws-real-gap", root };
    const adapter = createNodeTestAdapter();
    writeFileSync(join(root, "src/clean.mjs"), "export function cleanValue() {\n  return 2;\n}\n", "utf8");
    const report = unwrapStore(
      ensureTestMap(workspace, [adapter], {
        store,
        changedFiles: ["src/clean.mjs"],
        envFingerprint: ENV_FP,
      }),
      "real gap map",
    );
    assert.equal(report.metadata.complete, true);
    assert.ok(report.gaps.some((gap) => gap.code === "dynamic-import"));

    const selection = selectTests(workspace, ["src/clean.mjs"], {
      store,
      adapters: [adapter],
      envFingerprint: ENV_FP,
    });
    assert.equal(selection.wholeSuite, false);
    assert.ok(selection.targets.some((target) => target.file === "tests/clean.test.mjs"));
    assert.ok(selection.targets.some((target) => target.file === "tests/legacy.test.mjs" && target.uncertain === true));
    assert.ok(selection.targets.every((target) => target.file !== "tests/clean-other.test.mjs"));
    // The failing clean test is covered by selection (zero escaped failures) while an unrelated
    // clean test stays filtered out.
    assert.ok(selection.argvPlans.length === 1);
    assert.ok((selection.argvPlans[0]?.selection.files ?? []).includes("tests/clean.test.mjs"));
    assert.ok(!(selection.argvPlans[0]?.selection.files ?? []).includes("tests/clean-other.test.mjs"));
  });
});
