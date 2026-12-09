import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { NATIVE_TOOL_NAMES, resolveConfig } from "../../../../contracts/config.ts";
import {
  ARMS,
  CODEGRAPH_EXTENSION_ENV,
  CONVENTIONAL_CODEGRAPH_TOOLS,
  armById,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";

/**
 * The four gate arms differ only in what the package exposes. These tests pin the matrix from
 * IMPLEMENTATION_PLAN §12 so an arm cannot gain a feature it is not supposed to measure, and it
 * checks the flag layer against the real configuration resolver rather than a private copy.
 */

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const NATIVE = ["read", "write", "edit", "bash", "find", "grep", "ls"];

test("there are exactly four arms in gate order", () => {
  assert.deepEqual(
    ARMS.map((arm) => arm.id),
    ["A", "B", "C", "D"],
  );
  for (const name of NATIVE) {
    assert.ok(NATIVE_TOOL_NAMES.includes(name as (typeof NATIVE_TOOL_NAMES)[number]));
  }
});

test("arm A is native Pi: no extension, no gate feature, native tools only", () => {
  const arm = armById("A");
  assert.deepEqual(arm.features, { explore: false, recall: false, outputShaping: false });
  assert.deepEqual(arm.extensions, []);
  assert.deepEqual([...arm.tools].sort(), [...NATIVE].sort());
  assert.equal(arm.externalProvider, undefined);
  assert.deepEqual(arm.backendTools, []);
});

test("arm B adds only the conventional CodeGraph tools, provided by an external extension", () => {
  const arm = armById("B");
  assert.deepEqual(arm.features, { explore: false, recall: false, outputShaping: false });
  assert.deepEqual(arm.extensions, [], "nothing is installed or bundled for arm B");
  assert.equal(arm.externalProvider?.envVar, CODEGRAPH_EXTENSION_ENV);
  assert.deepEqual([...(arm.externalProvider?.toolNames ?? [])], [...CONVENTIONAL_CODEGRAPH_TOOLS]);
  for (const tool of CONVENTIONAL_CODEGRAPH_TOOLS) {
    assert.ok(tool.startsWith("codegraph"), tool);
    assert.ok(arm.tools.includes(tool), `arm B declares ${tool}`);
  }
  assert.equal(arm.tools.includes("explore"), false);
  assert.equal(arm.tools.includes("recall"), false);
  for (const name of NATIVE) {
    assert.ok(arm.tools.includes(name), name);
  }
  assert.ok((arm.externalProvider?.requirement ?? "").length > 0);
});

test("arm C turns on explore only, through this package's extension", () => {
  const arm = armById("C");
  assert.deepEqual(arm.features, { explore: true, recall: false, outputShaping: false });
  assert.deepEqual(arm.extensions, ["extensions/index.ts"]);
  assert.ok(arm.tools.includes("explore"));
  assert.equal(arm.tools.includes("recall"), false);
  assert.deepEqual(arm.backendTools, ["explore"]);
  for (const name of NATIVE) {
    assert.ok(arm.tools.includes(name), name);
  }
});

test("arm D is arm C plus recall and output shaping", () => {
  const arm = armById("D");
  assert.deepEqual(arm.features, { explore: true, recall: true, outputShaping: true });
  assert.deepEqual(arm.extensions, ["extensions/index.ts"]);
  assert.ok(arm.tools.includes("explore"));
  assert.ok(arm.tools.includes("recall"));
  assert.deepEqual([...arm.backendTools].sort(), ["explore", "recall"]);
});

test("every declared extension path exists and is packaged", () => {
  const manifest = JSON.parse(readFileSync(resolve(PACKAGE_ROOT, "package.json"), "utf8")) as {
    pi: { extensions: string[] };
  };
  for (const arm of ARMS) {
    for (const extension of arm.extensions) {
      assert.ok(existsSync(resolve(PACKAGE_ROOT, extension)), `${extension} exists`);
      assert.ok(
        manifest.pi.extensions.some((entry) => entry.replace(/^\.\//, "") === extension),
        `${extension} is a package extension`,
      );
    }
  }
});

test("the arm layer sets exactly the gate flags and leaves other features at their defaults", () => {
  for (const arm of ARMS) {
    const resolved = resolveConfig({ global: featureLayerForArm(arm), projectTrusted: false });
    assert.deepEqual(resolved.config.features.explore, arm.features.explore, `${arm.id} explore`);
    assert.deepEqual(resolved.config.features.recall, arm.features.recall, `${arm.id} recall`);
    assert.deepEqual(resolved.config.features.outputShaping, arm.features.outputShaping, `${arm.id} shaping`);
    assert.equal(resolved.diagnostics.length, 0, `${arm.id} produced no diagnostics`);
    assert.equal(resolved.config.features.prefetch, false);
    // E02 delivered the arm behind this key, so it now resolves to the shipped `false` too.
    assert.equal(resolved.config.features.augmentation, false);
  }
});

test("arms keep the same tool set except for the tools the arm measures", () => {
  const native = armById("A").tools;
  for (const arm of ARMS) {
    const extra = arm.tools.filter((tool) => !native.includes(tool)).sort();
    const expected = [
      ...(arm.features.explore ? ["explore"] : []),
      ...(arm.features.recall ? ["recall"] : []),
      ...(arm.externalProvider?.toolNames ?? []),
    ].sort();
    assert.deepEqual(extra, expected, arm.id);
  }
});
