import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";

import { createVitestAdapter } from "../../../../lib/autotest/adapters/vitest.ts";
import { makeTempDir, writeFakeRunner, writeWorkspaceFile } from "../support.ts";

describe("fake runner argv execution", () => {
  it("executes adapter argv as an array without a shell and keeps ordering deterministic", (t) => {
    const dir = makeTempDir(t, "autotest-fake-runner-");
    const root = join(dir, "workspace");
    writeWorkspaceFile(root, "package.json", JSON.stringify({ scripts: { test: "vitest run" } }));
    writeWorkspaceFile(root, "tests/space name.test.ts", "export const x = 1;");
    const fake = writeFakeRunner(dir, "vitest");
    const adapter = createVitestAdapter({ env: { PATH: fake.pathEnv } });
    const selection = {
      root,
      files: ["tests/space name.test.ts", "tests/a.test.ts"],
    } as const;

    const first = adapter.argv(selection);
    const second = adapter.argv(selection);
    assert.deepEqual(first, second);
    assert.ok(Array.isArray(first.args));
    assert.equal(first.command, "vitest");
    assert.equal(first.report.format, "vitest-json");

    const result = spawnSync("vitest", [...first.args], {
      cwd: root,
      env: { ...process.env, PATH: fake.pathEnv },
      encoding: "utf8",
      shell: false,
    });
    assert.equal(result.status, 0, result.stderr);
    const logged = JSON.parse(readFileSync(fake.argsLog, "utf8")) as string[];
    assert.deepEqual(logged, [...first.args]);
    assert.ok(logged.includes("tests/space name.test.ts"));
    assert.equal(logged.filter((arg) => arg === "tests/space name.test.ts").length, 1);
  });
});
