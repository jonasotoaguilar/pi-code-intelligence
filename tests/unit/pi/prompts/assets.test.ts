import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { readPromptAsset } from "../../../../lib/pi/prompts/assets.ts";

const roots: string[] = [];

after(async () => {
  for (const root of roots) {
    await rm(root, { recursive: true, force: true });
  }
});

const asset = (path: string): string =>
  readFileSync(new URL(`../../../../assets/prompts/${path}`, import.meta.url), "utf8");

test("reads the global guidance from the package's own assets", () => {
  const result = readPromptAsset("global", "global");
  assert.equal(result.status, "loaded");
  if (result.status === "loaded") {
    assert.equal(result.text, asset("global.md"));
  }
});

test("reads every role asset by its role name", () => {
  for (const role of ["default", "orchestrator", "explorer", "worker", "verify"]) {
    const result = readPromptAsset("role", role);
    assert.equal(result.status, "loaded", role);
    if (result.status === "loaded") {
      assert.equal(result.text, asset(`roles/${role}.md`), role);
    }
  }
});

test("reads the explicit and concise model assets", () => {
  for (const profile of ["explicit", "concise"]) {
    const result = readPromptAsset("model", profile);
    assert.equal(result.status, "loaded", profile);
    if (result.status === "loaded") {
      assert.equal(result.text, asset(`models/${profile}.md`), profile);
    }
  }
});

test("an unknown role degrades to a reported missing asset", () => {
  assert.deepEqual(readPromptAsset("role", "house-style"), {
    status: "missing",
    reason: 'no asset for role "house-style"',
  });
});

test("the universal model profile has no model-specific asset", () => {
  assert.deepEqual(readPromptAsset("model", "universal"), {
    status: "missing",
    reason: 'no asset for model "universal"',
  });
});

test("a name that could escape the asset directory is rejected before reading", () => {
  assert.deepEqual(readPromptAsset("role", "../../package"), {
    status: "missing",
    reason: "invalid role name",
  });
});

test("a missing asset root degrades to a reported missing asset", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-ci-assets-"));
  roots.push(root);
  const result = readPromptAsset("global", "global", join(root, "absent"));
  assert.equal(result.status, "missing");
  assert.match(result.reason ?? "", /^asset not found: /);
});
