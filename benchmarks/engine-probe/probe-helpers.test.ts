import assert from "node:assert/strict";
import { test } from "node:test";

import {
  diffKeyedSets,
  formatBytes,
  round,
  sampleEvenly,
  summarizePackageJson,
  summarizeSamples,
} from "./probe-helpers.ts";

test("summarizeSamples returns zeros for empty input and nearest-rank percentiles", () => {
  assert.deepEqual(summarizeSamples([]), { count: 0, min: 0, p50: 0, p95: 0, max: 0, mean: 0 });
  const summary = summarizeSamples([5, 1, 3, 2, 4]);
  assert.equal(summary.count, 5);
  assert.equal(summary.min, 1);
  assert.equal(summary.p50, 3);
  assert.equal(summary.p95, 5);
  assert.equal(summary.max, 5);
  assert.equal(summary.mean, 3);
});

test("summarizeSamples ignores non-finite and negative values", () => {
  const summary = summarizeSamples([Number.NaN, -1, 2, Infinity]);
  assert.equal(summary.count, 1);
  assert.equal(summary.p50, 2);
});

test("diffKeyedSets reports common, left-only and right-only keys deterministically", () => {
  const left = [
    { key: "b", detail: { name: "b" } },
    { key: "a", detail: { name: "a" } },
  ];
  const right = [
    { key: "a" },
    { key: "c", detail: { name: "c" } },
  ];
  const diff = diffKeyedSets(left, right);
  assert.deepEqual(diff.common, ["a"]);
  assert.deepEqual(diff.leftOnly, ["b"]);
  assert.deepEqual(diff.rightOnly, ["c"]);
  assert.equal(diff.commonCount, 1);
  assert.equal(diff.leftCount, 2);
  assert.equal(diff.rightCount, 2);
  assert.deepEqual(diff.leftOnlyDetails, [{ key: "b", name: "b" }]);
  assert.deepEqual(diff.rightOnlyDetails, [{ key: "c", name: "c" }]);
});

test("formatBytes and round are stable for report formatting", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1024), "1.00 KiB");
  assert.equal(formatBytes(312124230), "298 MiB");
  assert.equal(round(1.23456, 2), 1.23);
  assert.equal(round(Number.NaN), 0);
});

test("sampleEvenly spreads samples across the sorted input", () => {
  assert.deepEqual(sampleEvenly([1, 2, 3, 4, 5], 3), [1, 3, 5]);
  assert.deepEqual(sampleEvenly([1, 2], 5), [1, 2]);
  assert.deepEqual(sampleEvenly([1, 2], 0), []);
});

test("summarizePackageJson keeps license, engines, scripts and dependency metadata", () => {
  const summary = summarizePackageJson(
    JSON.stringify({
      name: "@example/pkg",
      version: "1.2.3",
      license: "MIT",
      engines: { node: ">=22" },
      scripts: { postinstall: "echo hi" },
      dependencies: { a: "^1" },
      optionalDependencies: { b: "2" },
      files: ["dist", 3],
    }),
  );
  assert.equal(summary?.name, "@example/pkg");
  assert.equal(summary?.version, "1.2.3");
  assert.equal(summary?.license, "MIT");
  assert.deepEqual(summary?.engines, { node: ">=22" });
  assert.deepEqual(summary?.scripts, { postinstall: "echo hi" });
  assert.deepEqual(summary?.dependencies, { a: "^1" });
  assert.deepEqual(summary?.optionalDependencies, { b: "2" });
  assert.deepEqual(summary?.files, ["dist"]);
  assert.equal(summarizePackageJson("not json"), undefined);
});
