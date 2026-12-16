import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createRustAdapter } from "../../../../lib/autotest/adapters/rust.ts";
import { makeTempDir, readFixture, writeFakeRunner, writeWorkspaceFile } from "../support.ts";

describe("rust adapter", () => {
  it("detects Cargo.toml, cargo and nextest listing capability", (t) => {
    const dir = makeTempDir(t);
    const fake = writeFakeRunner(dir, "cargo");
    writeWorkspaceFile(dir, "Cargo.toml", "[package]\nname = \"demo\"\nversion = \"0.1.0\"\n");
    const available = createRustAdapter({ env: { PATH: fake.binDir } }).detect({ root: dir });
    assert.equal(available.status, "available");
    assert.equal(available.manifest, "Cargo.toml");
    const missing = createRustAdapter({ env: { PATH: "" } }).detect({ root: dir });
    assert.equal(missing.status, "unavailable");
    assert.equal(missing.reason, "runner-not-found");

    const badDir = makeTempDir(t);
    writeWorkspaceFile(badDir, "Cargo.toml", "not a manifest");
    const bad = createRustAdapter({ env: { PATH: fake.binDir } }).detect({ root: badDir });
    assert.equal(bad.status, "unavailable");
    assert.equal(bad.reason, "unsupported-syntax");

    const nextestDir = makeTempDir(t);
    writeWorkspaceFile(nextestDir, "Cargo.toml", "[package]\nname = \"demo\"\n");
    writeWorkspaceFile(nextestDir, ".config/nextest.toml", "[profile.default]\n");
    const nextest = createRustAdapter({ env: { PATH: fake.binDir } });
    assert.equal(nextest.capabilities.supportsListing, true);
    assert.ok(nextest.capabilities.supportsRelatedSelection === false);
  });

  it("enumerates same-file cfg(test) modules and integration tests statically", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "Cargo.toml", "[package]\nname = \"demo\"\n");
    writeWorkspaceFile(
      dir,
      "src/lib.rs",
      `pub fn add(a: i32, b: i32) -> i32 { a + b }

#[cfg(test)]
mod tests {
    #[test]
    fn adds() { assert_eq!(super::add(1, 2), 3); }

    #[test]
    fn fails() { panic!(); }

    #[test]
    #[ignore]
    fn skips() {}
}
`,
    );
    writeWorkspaceFile(dir, "tests/integration.rs", "#[test]\nfn it_works() {}\n");

    const result = createRustAdapter().enumerate({ root: dir });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.tests.map((ref) => ({ file: ref.file, name: ref.name, symbol: ref.symbol, kind: ref.kind })),
      [
        { file: "src/lib.rs", name: "tests::adds", symbol: "adds", kind: "unit" },
        { file: "src/lib.rs", name: "tests::fails", symbol: "fails", kind: "unit" },
        { file: "src/lib.rs", name: "tests::skips", symbol: "skips", kind: "unit" },
        { file: "tests/integration.rs", name: "it_works", symbol: "it_works", kind: "integration" },
      ],
    );
    assert.equal(result.tests.find((ref) => ref.file === "tests/integration.rs")?.granularity, "file");
  });

  it("builds cargo test and cargo nextest argv with machine report formats", () => {
    const cargo = createRustAdapter().argv({ root: "/repo", names: ["tests::adds"] });
    assert.equal(cargo.command, "cargo");
    assert.equal(cargo.args[0], "test");
    assert.ok(cargo.args.includes("tests::adds"));
    assert.equal(cargo.report.format, "libtest");
    assert.equal(cargo.report.stdout, true);

    const integration = createRustAdapter().argv({ root: "/repo", files: ["tests/integration.rs"] });
    assert.ok(integration.args.includes("--test"));
    assert.ok(integration.args.includes("integration"));

    const nextest = createRustAdapter({ runner: "nextest" }).argv({
      root: "/repo",
      names: ["tests::adds"],
      packages: ["demo"],
    });
    assert.equal(nextest.command, "cargo");
    assert.ok(nextest.args.includes("nextest"));
    assert.ok(nextest.args.includes("run"));
    assert.ok(nextest.args.includes("--message-format"));
    assert.equal(nextest.report.format, "libtest-json");
  });

  it("parses libtest text and nextest JUnit fixtures with skip/fail/flaky", () => {
    const adapter = createRustAdapter();
    const libtest = adapter.parseReport({ stdout: readFixture("rust-libtest.txt") });
    assert.equal(libtest.recognized, true);
    assert.equal(libtest.complete, true);
    assert.equal(libtest.tests.length, 4);
    assert.deepEqual(
      libtest.tests.map((test) => ({ name: test.name, outcome: test.outcome })),
      [
        { name: "tests::adds", outcome: "pass" },
        { name: "tests::fails", outcome: "fail" },
        { name: "tests::skips", outcome: "skip" },
        { name: "tests::slow", outcome: "pass" },
      ],
    );

    const nextest = createRustAdapter({ runner: "nextest" }).parseReport({
      stdout: "",
      reportText: readFixture("rust-nextest.xml"),
      selection: { root: "/repo", names: ["retries", "missing"] },
    });
    assert.equal(nextest.recognized, true);
    assert.equal(nextest.complete, true);
    assert.equal(nextest.tests.length, 3);
    assert.deepEqual(
      nextest.tests.map((test) => ({ name: test.name, outcome: test.outcome, retries: test.retries })),
      [
        { name: "adds", outcome: "pass", retries: undefined },
        { name: "retries", outcome: "flaky", retries: 1 },
        { name: "skips", outcome: "skip", retries: undefined },
      ],
    );
    assert.ok(nextest.unmatchedFilters.includes("missing"));

    const truncated = adapter.parseReport({
      stdout: readFixture("rust-libtest.txt").replace(/test result:.*$/m, ""),
    });
    assert.equal(truncated.recognized, true);
    assert.equal(truncated.complete, false);
    assert.equal(truncated.completeness, "partial");

    const noTests = adapter.parseReport({
      stdout: "running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n",
    });
    assert.equal(noTests.noTests, true);
    assert.equal(noTests.complete, true);
    assert.equal(adapter.parseReport({ stdout: "" }).recognized, false);
    assert.equal(adapter.parseReport({ stdout: readFixture("rust-libtest.txt"), timedOut: true }).timedOut, true);
  });

  it("fingerprints Cargo manifests, lockfiles, toolchain/config and nextest config", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "Cargo.toml", "[package]\nname = \"demo\"\n");
    writeWorkspaceFile(dir, "Cargo.lock", "");
    writeWorkspaceFile(dir, "rust-toolchain.toml", "[toolchain]\n");
    writeWorkspaceFile(dir, ".cargo/config.toml", "");
    writeWorkspaceFile(dir, ".config/nextest.toml", "");
    const byPath = new Map(createRustAdapter().fingerprintInputs({ root: dir }).map((input) => [input.path, input.role]));
    assert.equal(byPath.get("Cargo.toml"), "manifest");
    assert.equal(byPath.get("Cargo.lock"), "lockfile");
    assert.equal(byPath.get("rust-toolchain.toml"), "config");
    assert.equal(byPath.get(".cargo/config.toml"), "config");
    assert.equal(byPath.get(".config/nextest.toml"), "config");
  });
});
