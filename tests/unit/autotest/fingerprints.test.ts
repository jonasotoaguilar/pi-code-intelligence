import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  computeConfigFingerprint,
  computeEnvFingerprint,
  computeRunnerFingerprint,
  DEFAULT_ENV_KEYS,
  digestContent,
  digestFile,
  digestFileSet,
} from "../../../lib/autotest/fingerprints.ts";

describe("content digests", () => {
  it("computes deterministic SHA-256 content digests", () => {
    assert.equal(digestContent(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert.equal(digestContent("hello"), "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
    assert.equal(digestContent("hello"), digestContent(new TextEncoder().encode("hello")));
    assert.match(digestContent("x"), /^[0-9a-f]{64}$/);
  });

  it("digests file bytes from disk", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "autotest-fingerprint-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "a.bin");
    writeFileSync(file, new Uint8Array([0, 1, 2, 255]));
    assert.equal(digestFile(file), digestContent(new Uint8Array([0, 1, 2, 255])));
  });

  it("digests a file set deterministically regardless of entry order", () => {
    const a = { path: "src/a.ts", contentHash: digestContent("a") };
    const b = { path: "src/b.ts", contentHash: digestContent("b") };
    const first = digestFileSet([a, b]);
    const second = digestFileSet([{ ...b, path: "./src/b.ts" }, a]);
    assert.equal(first, second);
    assert.match(first, /^[0-9a-f]{64}$/);
    assert.notEqual(first, digestFileSet([a, { ...b, contentHash: digestContent("changed") }]));
    assert.equal(computeConfigFingerprint([a, b]), first);
    assert.notEqual(first, digestFileSet([a]));
  });

  it("rejects invalid or conflicting file set entries", () => {
    assert.throws(() => digestFileSet([{ path: "a.ts", contentHash: "not-a-hash" }]), /hash/i);
    assert.throws(
      () =>
        digestFileSet([
          { path: "a.ts", contentHash: digestContent("one") },
          { path: "a.ts", contentHash: digestContent("two") },
        ]),
      /duplicate/i,
    );
    assert.throws(() => digestFileSet([{ path: "", contentHash: digestContent("x") }]), /path/i);
  });
});

describe("environment fingerprint", () => {
  const base = {
    platform: "linux",
    arch: "x64",
    nodeVersion: "22.23.3",
    toolchainVersion: "go1.27.5",
    env: {
      CI: "1",
      NODE_ENV: "test",
      TZ: "UTC",
      SECRET_TOKEN: "ignored-by-default",
    },
  };

  it("is deterministic and ignores irrelevant environment keys", () => {
    const first = computeEnvFingerprint(base);
    const second = computeEnvFingerprint({
      ...base,
      env: { TZ: "UTC", NODE_ENV: "test", CI: "1", OTHER_IRRELEVANT: "x" },
    });
    assert.equal(first, second);
    assert.match(first, /^[0-9a-f]{64}$/);
    assert.ok(DEFAULT_ENV_KEYS.includes("TZ"));
  });

  it("changes with platform, arch, toolchain, relevant env, seed or randomization", () => {
    const baseline = computeEnvFingerprint(base);
    const cases = [
      { ...base, platform: "darwin" },
      { ...base, arch: "arm64" },
      { ...base, nodeVersion: "24.0.0" },
      { ...base, toolchainVersion: "go1.28.0" },
      { ...base, env: { ...base.env, NODE_ENV: "production" } },
      { ...base, env: { ...base.env, VITEST_SEED: "42" } },
      { ...base, seed: 42 },
      { ...base, randomization: true },
    ];
    for (const input of cases) {
      assert.notEqual(computeEnvFingerprint(input), baseline, JSON.stringify(input));
    }
  });

  it("honours an explicit relevant-key list", () => {
    const input = { ...base, envKeys: ["CUSTOM_MODE"] as const, env: { CUSTOM_MODE: "a" } };
    const other = { ...base, envKeys: ["CUSTOM_MODE"] as const, env: { CUSTOM_MODE: "b" } };
    assert.notEqual(computeEnvFingerprint(input), computeEnvFingerprint(other));
    assert.equal(computeEnvFingerprint(input), computeEnvFingerprint({ ...input, env: { CUSTOM_MODE: "a", X: "1" } }));
  });
});

describe("runner fingerprint", () => {
  const base = { runner: "node-test", adapterVersion: "1.0.0", command: "node --test", filter: null };

  it("is deterministic and sensitive to every runner/command/filter input", () => {
    const baseline = computeRunnerFingerprint(base);
    assert.equal(baseline, computeRunnerFingerprint({ ...base }));
    for (const variant of [
      { ...base, runner: "vitest" },
      { ...base, adapterVersion: "1.0.1" },
      { ...base, command: "node --test --test-reporter=tap" },
      { ...base, filter: "a.test.ts" },
    ]) {
      assert.notEqual(computeRunnerFingerprint(variant), baseline, JSON.stringify(variant));
    }
    assert.equal(computeRunnerFingerprint({ ...base, filter: undefined }), baseline);
  });
});
