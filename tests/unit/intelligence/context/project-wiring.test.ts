import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { CommandResult } from "../../../../contracts/ports.ts";
import {
  changedSymbolDiff,
  createProjectContextCache,
  discoverEcosystems,
  discoverNestedManifestPaths,
  detectedCommand,
  gitFingerprint,
  gitFingerprintDetailed,
  orderStablePrefixDocs,
  parseGitStatusPorcelainZ,
  projectFingerprint,
  renderStablePrefixRules,
  withProjectContextCache,
} from "../../../../lib/intelligence/context/project-wiring.ts";
import type { ProjectContextProvider } from "../../../../lib/intelligence/context/project.ts";

function fakeRunner(handler: (command: string, args: readonly string[]) => Partial<CommandResult>): {
  calls: Array<{ command: string; args: readonly string[] }>;
  run(command: string, request: { args: readonly string[] }): Promise<CommandResult>;
} {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  return {
    calls,
    async run(command, request) {
      calls.push({ command, args: request.args });
      const partial = handler(command, request.args);
      return {
        exitCode: 0,
        signal: null,
        stdout: "",
        stderr: "",
        durationMs: 1,
        timedOut: false,
        cancelled: false,
        truncated: false,
        ...partial,
      };
    },
  };
}

describe("language-neutral ecosystem discovery (slice 2)", () => {
  it("detects Rust, Go, Python, JVM, .NET, Elixir and JS manifests without assuming one toolchain", () => {
    const rust = discoverEcosystems(["crates/app/Cargo.toml", "Cargo.lock", "src/main.rs"]);
    assert.equal(rust.status, "detected");
    assert.ok(rust.ecosystems.some((e) => e.id === "rust"));
    assert.deepEqual(detectedCommand(rust, "test").argv, ["cargo", "test"]);

    const go = discoverEcosystems(["go.mod", "go.sum", "cmd/main.go"]);
    assert.deepEqual(detectedCommand(go, "build").argv, ["go", "build", "./..."]);
    assert.deepEqual(detectedCommand(go, "test").argv, ["go", "test", "./..."]);

    const python = discoverEcosystems(["pyproject.toml", "src/app.py", "tests/test_app.py"]);
    assert.equal(python.status, "detected");
    assert.ok(python.ecosystems.some((e) => e.id === "python"));
    // A Python manifest alone does not name a test runner: honest unknown, never assumed pytest.
    assert.equal(detectedCommand(python, "test").status, "unknown");
    assert.equal(detectedCommand(python, "test").argv, null);

    const maven = discoverEcosystems(["pom.xml", "src/main/java/App.java"]);
    assert.deepEqual(detectedCommand(maven, "test").argv, ["mvn", "-B", "test"]);

    const dotnet = discoverEcosystems(["app/App.csproj", "Program.cs"]);
    assert.deepEqual(detectedCommand(dotnet, "test").argv, ["dotnet", "test"]);

    const elixir = discoverEcosystems(["mix.exs", "lib/app.ex"]);
    assert.deepEqual(detectedCommand(elixir, "test").argv, ["mix", "test"]);

    const jsPnpm = discoverEcosystems(["package.json", "pnpm-lock.yaml", "tsconfig.json"], {
      packageJsonScripts: { "package.json": ["build", "test", "lint"] },
    });
    assert.equal(detectedCommand(jsPnpm, "build").argv?.[0], "pnpm");
    assert.equal(detectedCommand(jsPnpm, "lint").argv?.join(" "), "pnpm run lint");
    const jsBare = discoverEcosystems(["package.json"], { packageJsonScripts: { "package.json": ["build"] } });
    // No lockfile: the package manager is undetected, not assumed to be npm.
    assert.equal(detectedCommand(jsBare, "build").status, "unknown");
  });

  it("reports unknown (never an assumed toolchain) when no known manifest is present", () => {
    const found = discoverEcosystems(["README.md", "notes/todo.txt", "src/main.unknownlang"]);
    assert.equal(found.status, "unknown");
    assert.deepEqual(found.ecosystems, []);
    for (const kind of ["build", "test", "lint"] as const) {
      assert.equal(detectedCommand(found, kind).status, "unknown");
      assert.equal(detectedCommand(found, kind).argv, null);
    }
    assert.ok(found.unresolved.some((u) => u.includes("unknown")));
  });

  it("does not inherit another package's cwd or package manager", () => {
    const scripts = { "package.json": ["lint"], "a/package.json": ["test"] };
    const roots = ["package.json", "package-lock.json", "a/package.json"];
    for (const paths of [roots, [...roots, "z/package.json", "z/pnpm-lock.yaml"]]) {
      const lint = detectedCommand(discoverEcosystems(paths, { packageJsonScripts: scripts }), "lint");
      assert.equal(lint.provenance, "package.json");
      assert.equal(lint.cwd, undefined);
      assert.deepEqual(lint.argv, ["npm", "run", "lint"]);
    }
  });

  it("does not bind a root Gradle wrapper to a nested directory", () => {
    const discovery = discoverEcosystems(["a/build.gradle", "build.gradle", "gradlew"]);
    for (const kind of ["build", "test"] as const) {
      const command = detectedCommand(discovery, kind);
      assert.notDeepEqual([command.argv, command.cwd], [["./gradlew", kind], "a"]);
    }
  });

  it("classifies lockfiles and build/test/lint configs across ecosystems", () => {
    const found = discoverEcosystems([
      "Gemfile",
      "Gemfile.lock",
      "composer.json",
      "composer.lock",
      "phpunit.xml",
      "eslint.config.js",
      "CMakeLists.txt",
      "Makefile",
    ]);
    assert.ok(found.lockfiles.includes("Gemfile.lock"));
    assert.ok(found.lockfiles.includes("composer.lock"));
    assert.ok(found.configs.test.includes("phpunit.xml"));
    assert.ok(found.configs.lint.includes("eslint.config.js"));
    assert.ok(found.configs.build.includes("CMakeLists.txt"));
    assert.ok(found.configs.build.includes("Makefile"));
    const phpOnly = discoverEcosystems(["composer.json", "composer.lock", "phpunit.xml"]);
    assert.equal(detectedCommand(phpOnly, "test").argv?.[0], "vendor/bin/phpunit");
  });
});

describe("project fingerprint + in-memory session cache (slice 2)", () => {
  it("fingerprints are deterministic, key-order independent and change with any part", () => {
    const a = projectFingerprint({ head: "abc", indexFingerprint: "i1", workspaceFingerprint: "w1", manifestFingerprint: "m1" });
    const b = projectFingerprint({ manifestFingerprint: "m1", workspaceFingerprint: "w1", indexFingerprint: "i1", head: "abc" });
    assert.equal(a, b);
    assert.notEqual(a, projectFingerprint({ head: "def", indexFingerprint: "i1", workspaceFingerprint: "w1", manifestFingerprint: "m1" }));
    assert.notEqual(a, projectFingerprint({ head: "abc", indexFingerprint: "i1", workspaceFingerprint: "w2", manifestFingerprint: "m1" }));
  });

  it("cache serves only under the same fingerprint and evicts oldest-first at the bound", async () => {
    const cache = createProjectContextCache(2);
    let loads = 0;
    const load = async () => ({ n: ++loads });
    assert.deepEqual(await cache.getOrLoad("k", "fp1", load), { n: 1 });
    assert.deepEqual(await cache.getOrLoad("k", "fp1", load), { n: 1 }, "same fingerprint hits");
    assert.deepEqual(await cache.getOrLoad("k", "fp2", load), { n: 2 }, "changed fingerprint reloads");
    await cache.getOrLoad("k2", "fp1", load);
    await cache.getOrLoad("k3", "fp1", load);
    assert.equal(cache.size, 2, "bounded");
    assert.equal(cache.get("k", "fp1"), undefined, "oldest evicted");
    assert.deepEqual(cache.get("k3", "fp1"), { n: 4 });
  });

  it("cached provider never caches without a fingerprint and reloads when it changes", async () => {
    let rulesCalls = 0;
    let fingerprint: string | undefined = "fp1";
    const base: ProjectContextProvider = {
      async recentCommits() { throw new Error("unused"); },
      async diffSummary() { throw new Error("unused"); },
      async blame() { throw new Error("unused"); },
      async coChange() { throw new Error("unused"); },
      async discoverProjectRules() {
        rulesCalls += 1;
        return { status: "ok", value: { items: [], unresolved: [] } };
      },
    };
    const cached = withProjectContextCache(base, createProjectContextCache(), async () => fingerprint);
    const ctx = {} as never;
    await cached.discoverProjectRules(ctx);
    await cached.discoverProjectRules(ctx);
    assert.equal(rulesCalls, 1);
    fingerprint = "fp2";
    await cached.discoverProjectRules(ctx);
    assert.equal(rulesCalls, 2);
    fingerprint = undefined;
    await cached.discoverProjectRules(ctx);
    await cached.discoverProjectRules(ctx);
    assert.equal(rulesCalls, 4, "no fingerprint means no caching (never stale)");
  });

  it("gitFingerprint hashes HEAD + status via the injected runner only", async () => {
    const runner = fakeRunner((_cmd, args) => {
      if (args.includes("rev-parse")) return { stdout: "abc123\n" };
      return { stdout: " M src/a.ts\u0000?? new.py\u0000" };
    });
    const fp = await gitFingerprint(runner, { workspaceRoot: "/repo" });
    assert.ok(fp && fp.length >= 32);
    assert.ok(runner.calls.every((c) => c.command === "git"));
    assert.ok(runner.calls.some((c) => c.args.includes("status")));

    const failing = fakeRunner(() => ({ exitCode: 128, stderr: "fatal: not a git repository" }));
    assert.equal(await gitFingerprint(failing, { workspaceRoot: "/repo" }), undefined);
  });

  it("gitFingerprint changes when a dirty file's content changes under identical HEAD/status", async () => {
    const root = await mkdtemp(join(tmpdir(), "pci-fp-"));
    const other = await mkdtemp(join(tmpdir(), "pci-fp-other-"));
    try {
      await writeFile(join(root, "AGENTS.md"), "rule v1\n", "utf8");
      await writeFile(join(other, "AGENTS.md"), "rule v1\n", "utf8");
      const runner = fakeRunner((_cmd, args) =>
        args.includes("rev-parse") ? { stdout: "abc123\n" } : { stdout: " M AGENTS.md\u0000" },
      );
      const fp1 = await gitFingerprint(runner, { workspaceRoot: root });
      const fpOther = await gitFingerprint(runner, { workspaceRoot: other });
      assert.ok(fp1 && fpOther);
      assert.notEqual(fp1, fpOther, "distinct roots with identical HEAD/status/content never share a fingerprint");
      await writeFile(join(root, "AGENTS.md"), "rule v2 different\n", "utf8");
      const fp2 = await gitFingerprint(runner, { workspaceRoot: root });
      assert.notEqual(fp1, fp2, "second dirty edit changes the fingerprint even though status is unchanged");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(other, { recursive: true, force: true });
    }
  });

  it("a lockfile alone never implies a JS command: scripts in package.json are required", () => {
    // package.json present but with no build/test/lint scripts + a lockfile:
    // every JS command stays unknown — a lockfile never makes a command runnable.
    const noScripts = discoverEcosystems(["package.json", "package-lock.json"], {
      packageJsonScripts: { "package.json": ["dev"] },
    });
    for (const kind of ["build", "test", "lint"] as const) {
      const cmd = detectedCommand(noScripts, kind);
      assert.equal(cmd.status, "unknown", `${kind} must stay unknown without its script`);
      assert.equal(cmd.argv, null);
      assert.match(cmd.reason ?? "", /script/);
    }
    // Path-list-only callers supply no script evidence at all: still unknown.
    const pathOnly = discoverEcosystems(["package.json", "package-lock.json"]);
    assert.equal(detectedCommand(pathOnly, "lint").status, "unknown");
    assert.equal(detectedCommand(pathOnly, "lint").argv, null);
    // A lint script without a lockfile names no package manager: still unknown.
    const noLock = discoverEcosystems(["package.json"], { packageJsonScripts: { "package.json": ["lint"] } });
    assert.equal(detectedCommand(noLock, "lint").status, "unknown");
    // With the script AND the lockfile the command is detected via the script.
    const withScript = discoverEcosystems(["package.json", "package-lock.json"], {
      packageJsonScripts: { "package.json": ["lint"] },
    });
    const lint = detectedCommand(withScript, "lint");
    assert.equal(lint.status, "detected");
    assert.deepEqual(lint.argv, ["npm", "run", "lint"]);
    assert.equal(lint.provenance, "package.json");
    assert.equal(detectedCommand(withScript, "build").status, "unknown", "build has no script");
  });

  it("gitFingerprint expands a collapsed untracked directory: second edit invalidates the cache", async () => {
    const root = await mkdtemp(join(tmpdir(), "pci-fp-untracked-"));
    try {
      await mkdir(join(root, "new"), { recursive: true });
      await writeFile(join(root, "new", "AGENTS.md"), "rule v1\n", "utf8");
      // Git collapses a fully-untracked directory to `?? new/` in normal mode.
      const runner = fakeRunner((_cmd, args) =>
        args.includes("rev-parse") ? { stdout: "abc123\n" } : { stdout: "?? new/\u0000" },
      );
      const first = await gitFingerprintDetailed(runner, { workspaceRoot: root });
      assert.ok(first.fingerprint, `collapsed untracked dir must still fingerprint completely: ${first.limits.join("; ")}`);
      assert.deepEqual(first.limits, []);
      assert.ok(runner.calls.some((c) => c.args.includes("status") && c.args.some((a) => a.includes("untracked-files=all"))), "status probe expands untracked dirs");
      await writeFile(join(root, "new", "AGENTS.md"), "rule v2 different\n", "utf8");
      const second = await gitFingerprintDetailed(runner, { workspaceRoot: root });
      assert.ok(second.fingerprint);
      assert.notEqual(second.fingerprint, first.fingerprint, "second edit under an untracked dir moves the fingerprint");
      // Cache invalidation end-to-end: fresh fingerprint reloads, same one hits.
      let calls = 0;
      const base: ProjectContextProvider = {
        async recentCommits() { throw new Error("unused"); },
        async diffSummary() { throw new Error("unused"); },
        async blame() { throw new Error("unused"); },
        async coChange() { throw new Error("unused"); },
        async discoverProjectRules() { calls += 1; return { status: "ok", value: { items: [], unresolved: [] } }; },
      };
      const cached = withProjectContextCache(base, createProjectContextCache(), async () => second.fingerprint);
      const ctx = { workspace: { id: "ws-u", root } } as never;
      await cached.discoverProjectRules(ctx);
      await cached.discoverProjectRules(ctx);
      assert.equal(calls, 1, "same fingerprint hits the cache");
      const cached2 = withProjectContextCache(base, createProjectContextCache(), async () => first.fingerprint);
      await cached2.discoverProjectRules(ctx);
      assert.equal(calls, 2, "the pre-edit fingerprint must not serve stale rules");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("gitFingerprint over an expanded untracked dir is incomplete past the file cap and never cached", async () => {
    const root = await mkdtemp(join(tmpdir(), "pci-fp-overcap-"));
    try {
      await mkdir(join(root, "new"), { recursive: true });
      for (let i = 0; i < 257; i += 1) await writeFile(join(root, "new", `f${i}.txt`), "x\n", "utf8");
      const runner = fakeRunner((_cmd, args) =>
        args.includes("rev-parse") ? { stdout: "abc123\n" } : { stdout: "?? new/\u0000" },
      );
      const detailed = await gitFingerprintDetailed(runner, { workspaceRoot: root });
      assert.equal(detailed.fingerprint, undefined, "over-cap expansion must not produce a complete fingerprint");
      assert.ok(detailed.limits.some((l) => l.includes("max-files")), detailed.limits.join("; "));
      // Uncacheable: the provider passes through every time (never stale-served).
      let calls = 0;
      const base: ProjectContextProvider = {
        async recentCommits() { throw new Error("unused"); },
        async diffSummary() { throw new Error("unused"); },
        async blame() { throw new Error("unused"); },
        async coChange() { throw new Error("unused"); },
        async discoverProjectRules() { calls += 1; return { status: "ok", value: { items: [], unresolved: [] } }; },
      };
      const cached = withProjectContextCache(base, createProjectContextCache(), async () => detailed.fingerprint);
      const ctx = { workspace: { id: "ws-u", root } } as never;
      await cached.discoverProjectRules(ctx);
      await cached.discoverProjectRules(ctx);
      assert.equal(calls, 2, "incomplete fingerprint is never cached");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("gitFingerprint refuses to fingerprint a truncated status (uncacheable, never complete)", async () => {
    const runner = fakeRunner((_cmd, args) =>
      args.includes("rev-parse") ? { stdout: "abc123\n" } : { stdout: " M a.ts\u0000", truncated: true },
    );
    assert.equal(await gitFingerprint(runner, { workspaceRoot: "/repo" }), undefined);
  });

  it("cached provider keys entries by workspace root and never caches truncated outcomes", async () => {
    let calls = 0;
    const base: ProjectContextProvider = {
      async recentCommits() { throw new Error("unused"); },
      async diffSummary() { throw new Error("unused"); },
      async blame() { throw new Error("unused"); },
      async coChange() { throw new Error("unused"); },
      async discoverProjectRules() { calls += 1; return { status: "ok", value: { items: [], unresolved: [] } }; },
    };
    const cached = withProjectContextCache(base, createProjectContextCache(), async () => "same-fp");
    const ctxA = { workspace: { id: "ws-a", root: "/repo-a" } } as never;
    const ctxB = { workspace: { id: "ws-b", root: "/repo-b" } } as never;
    await cached.discoverProjectRules(ctxA);
    await cached.discoverProjectRules(ctxB);
    assert.equal(calls, 2, "identical fingerprint in distinct roots must not share cached text");
    await cached.discoverProjectRules(ctxA);
    assert.equal(calls, 2, "same root + fingerprint hits");

    let truncatedCalls = 0;
    const truncating: ProjectContextProvider = {
      ...base,
      async discoverProjectRules() { truncatedCalls += 1; return { status: "truncated", value: { items: [], unresolved: [] }, limits: ["truncated:x"] }; },
    };
    const cached2 = withProjectContextCache(truncating, createProjectContextCache(), async () => "fp-t");
    await cached2.discoverProjectRules(ctxA);
    await cached2.discoverProjectRules(ctxA);
    assert.equal(truncatedCalls, 2, "truncated outcomes are never cached");
  });

  it("rejects malformed porcelain v1 XY codes: named limit, no cacheable fingerprint", async () => {
    // `ZZ` is not a porcelain v1 status pair (X/Y ∈ {space,M,T,A,D,R,C,U,?!, paired});
    // the record must be counted malformed, never guessed into a fingerprint.
    const parsed = parseGitStatusPorcelainZ("ZZ new/AGENTS.md\u0000");
    assert.equal(parsed.malformed, 1);
    assert.equal(parsed.entries.length, 0);
    const runner = fakeRunner((_cmd, args) =>
      args.includes("rev-parse") ? { stdout: "abc123\n" } : { stdout: "ZZ new/AGENTS.md\u0000" },
    );
    const detailed = await gitFingerprintDetailed(runner, { workspaceRoot: "/repo" });
    assert.equal(detailed.fingerprint, undefined, "malformed status must not yield a cacheable fingerprint");
    assert.deepEqual(detailed.limits, ["malformed-records:1"]);
    // Unpaired ?/! and an empty path are malformed shapes too; valid pairs still parse.
    assert.equal(parseGitStatusPorcelainZ("?M x\u0000").malformed, 1);
    assert.equal(parseGitStatusPorcelainZ(" M \u0000").malformed, 1);
    assert.equal(parseGitStatusPorcelainZ("?? new/x\u0000!! ignored.log\u0000").malformed, 0);
  });

  it("parses a tracked file modified in both the index and worktree", () => {
    assert.deepEqual(parseGitStatusPorcelainZ("MM tracked.ts\u0000"), {
      malformed: 0,
      entries: [{ path: "tracked.ts", indexCode: "M", worktreeCode: "M", untracked: false }],
    });
  });

  it("parses other valid porcelain XY combos (staged/worktree/rename/untracked/unmerged) without regressing malformed rejection", () => {
    const valid: Array<[string, string, string]> = [
      ["M  staged.ts\u0000", "M", " "],
      [" M worktree.ts\u0000", " ", "M"],
      ["AM added.ts\u0000", "A", "M"],
      ["MD deleted-after-stage.ts\u0000", "M", "D"],
      ["D  staged-deleted.ts\u0000", "D", " "],
      ["UU conflicted.ts\u0000", "U", "U"],
      ["AA both-added.ts\u0000", "A", "A"],
    ];
    for (const [record, indexCode, worktreeCode] of valid) {
      const parsed = parseGitStatusPorcelainZ(record);
      assert.equal(parsed.malformed, 0, `valid record must parse: ${JSON.stringify(record)}`);
      assert.equal(parsed.entries[0]?.indexCode, indexCode, record);
      assert.equal(parsed.entries[0]?.worktreeCode, worktreeCode, record);
      assert.equal(parsed.entries[0]?.untracked, false, record);
    }
    // Rename/copy keep their NUL-framed source path, including a worktree edit after staging the rename.
    const rename = parseGitStatusPorcelainZ("RM new.ts\u0000old.ts\u0000");
    assert.equal(rename.malformed, 0);
    assert.deepEqual(rename.entries, [{ path: "new.ts", indexCode: "R", worktreeCode: "M", untracked: false, previousPath: "old.ts" }]);
    const copy = parseGitStatusPorcelainZ("C  copied.ts\u0000source.ts\u0000");
    assert.equal(copy.malformed, 0);
    assert.equal(copy.entries[0]?.previousPath, "source.ts");
    const untracked = parseGitStatusPorcelainZ("?? notes.txt\u0000");
    assert.equal(untracked.malformed, 0);
    assert.equal(untracked.entries[0]?.untracked, true);
    // Invalid shapes stay malformed: R/C never in Y, ?/! only paired, invented codes rejected.
    assert.equal(parseGitStatusPorcelainZ("MR x.ts\u0000").malformed, 1);
    assert.equal(parseGitStatusPorcelainZ("MC x.ts\u0000").malformed, 1);
    assert.equal(parseGitStatusPorcelainZ("M? x.ts\u0000").malformed, 1);
    assert.equal(parseGitStatusPorcelainZ("?M x.ts\u0000").malformed, 1);
    assert.equal(parseGitStatusPorcelainZ("ZZ x.ts\u0000").malformed, 1);
  });

  it("detects a nested package lint script bound to its package directory (never the root)", () => {
    // Only packages/ui/package.json carries the lint script; the root has just a
    // lockfile (which alone never implies a runnable command).
    const nested = discoverEcosystems(["packages/ui/package.json", "package-lock.json"], {
      packageJsonScripts: { "packages/ui/package.json": ["lint"] },
    });
    const lint = detectedCommand(nested, "lint");
    assert.equal(lint.status, "detected");
    assert.equal(lint.provenance, "packages/ui/package.json");
    assert.equal(lint.cwd, "packages/ui", "the nested script must run in its own package directory, not the repo root");
    assert.deepEqual(lint.argv, ["npm", "run", "lint"]);
    // Root lockfile-only: no package.json anywhere, so still unknown.
    const lockOnly = discoverEcosystems(["package-lock.json"]);
    assert.equal(detectedCommand(lockOnly, "lint").status, "unknown");
    assert.equal(detectedCommand(lockOnly, "lint").argv, null);
    // Root package.json script keeps its root-cwd behaviour (no cwd override).
    const root = discoverEcosystems(["package.json", "package-lock.json"], {
      packageJsonScripts: { "package.json": ["lint"] },
    });
    assert.equal(detectedCommand(root, "lint").status, "detected");
    assert.equal(detectedCommand(root, "lint").cwd, undefined);
  });

  it("discovers clean nested manifests (JS and generic) without descending ignored, hidden, sensitive or symlinked dirs", async () => {
    const root = await mkdtemp(join(tmpdir(), "pci-nested-manifests-"));
    try {
      await mkdir(join(root, "packages", "ui"), { recursive: true });
      await writeFile(join(root, "packages", "ui", "package.json"), '{"scripts":{"lint":"check"}}', "utf8");
      await writeFile(join(root, "package-lock.json"), "{}", "utf8");
      await mkdir(join(root, "crates", "app"), { recursive: true });
      await writeFile(join(root, "crates", "app", "Cargo.toml"), "[package]\n", "utf8");
      await mkdir(join(root, "node_modules", "evil"), { recursive: true });
      await writeFile(join(root, "node_modules", "evil", "package.json"), "{}", "utf8");
      await mkdir(join(root, ".hidden"), { recursive: true });
      await writeFile(join(root, ".hidden", "package.json"), "{}", "utf8");
      await mkdir(join(root, "secrets.key"), { recursive: true });
      await writeFile(join(root, "secrets.key", "package.json"), "{}", "utf8");
      await symlink(join(root, "packages"), join(root, "link"));
      const found = await discoverNestedManifestPaths(root);
      assert.ok(found.paths.includes("packages/ui/package.json"), found.paths.join(","));
      assert.ok(found.paths.includes("package-lock.json"), found.paths.join(","));
      assert.ok(found.paths.includes("crates/app/Cargo.toml"), found.paths.join(","));
      assert.ok(!found.paths.some((p) => p.startsWith("node_modules/")), "ignored dirs are never descended");
      assert.ok(!found.paths.some((p) => p.startsWith(".hidden/")), "hidden dirs are never descended");
      assert.ok(!found.paths.some((p) => p.startsWith("secrets.key/")), "sensitive dirs are never descended");
      assert.ok(!found.paths.some((p) => p.startsWith("link/")), "symlinked dirs are never followed");
      assert.ok(found.limits.some((l) => l === "symlink-skipped:link"), found.limits.join("; "));
      // Feed the walked paths to ecosystem discovery exactly as production does.
      const js = discoverEcosystems(found.paths, { packageJsonScripts: { "packages/ui/package.json": ["lint"] } });
      const lint = detectedCommand(js, "lint");
      assert.equal(lint.status, "detected");
      assert.deepEqual(lint.argv, ["npm", "run", "lint"]);
      assert.equal(lint.provenance, "packages/ui/package.json");
      assert.equal(lint.cwd, "packages/ui", "nested JS lint stays bound to its package dir");
      const rust = detectedCommand(js, "lint");
      assert.ok(rust.cwd !== undefined || rust.provenance !== "packages/ui/package.json");
      const rustOnly = discoverEcosystems(found.paths);
      assert.equal(detectedCommand(rustOnly, "lint").argv?.join(" "), "cargo clippy");
      assert.equal(detectedCommand(rustOnly, "lint").cwd, "crates/app", "generic nested lint is bound to its manifest dir");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("names the violated cap when nested manifest discovery is bounded", async () => {
    const root = await mkdtemp(join(tmpdir(), "pci-nested-manifest-caps-"));
    try {
      for (const name of ["a-pkg", "b-pkg", "c-pkg"]) {
        await mkdir(join(root, "packages", name), { recursive: true });
        await writeFile(join(root, "packages", name, "package.json"), "{}", "utf8");
      }
      const capped = await discoverNestedManifestPaths(root, { maxManifests: 2 });
      assert.equal(capped.paths.length, 2, capped.paths.join(","));
      assert.ok(capped.limits.some((l) => l === "max-nested-manifests:2"), capped.limits.join("; "));
      const scanned = await discoverNestedManifestPaths(root, { maxScanEntries: 3 });
      assert.ok(scanned.limits.some((l) => l === "max-manifest-scan-entries:3"), scanned.limits.join("; "));
      await mkdir(join(root, "deep", "a", "b"), { recursive: true });
      await writeFile(join(root, "deep", "a", "b", "package.json"), "{}", "utf8");
      const shallow = await discoverNestedManifestPaths(root, { maxDepth: 1 });
      assert.ok(!shallow.paths.includes("deep/a/b/package.json"), shallow.paths.join(","));
      assert.ok(shallow.limits.some((l) => l === "max-nested-manifest-depth:1"), shallow.limits.join("; "));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("incomplete manifest discovery never claims a lint script is absent (blocker 1)", () => {
    const discovery = discoverEcosystems(["package.json", "package-lock.json"], {
      packageJsonScripts: { "package.json": [] },
      manifestDiscoveryLimits: ["max-nested-manifest-depth:6"],
    });
    const lint = detectedCommand(discovery, "lint");
    assert.equal(lint.status, "unknown");
    assert.equal(lint.argv, null);
    assert.doesNotMatch(lint.reason ?? "", /no lint script in package\.json/);
    assert.match(lint.reason ?? "", /incomplete/);
    assert.match(lint.reason ?? "", /max-nested-manifest-depth:6/);
  });

  it("complete manifest discovery still reports a genuinely absent lint script (preserve)", () => {
    const discovery = discoverEcosystems(["package.json", "package-lock.json"], {
      packageJsonScripts: { "package.json": [] },
    });
    assert.match(detectedCommand(discovery, "lint").reason ?? "", /no lint script in package\.json/);
  });

  it("clean nested Gradle wrapper is discovered and binds ./gradlew in its own directory (blocker 2)", async () => {
    const root = await mkdtemp(join(tmpdir(), "pci-nested-gradle-"));
    try {
      await mkdir(join(root, "a"), { recursive: true });
      await writeFile(join(root, "a", "build.gradle"), "plugins {}\n", "utf8");
      await writeFile(join(root, "a", "gradlew"), "#!/bin/sh\n", "utf8");
      const found = await discoverNestedManifestPaths(root);
      assert.ok(found.paths.includes("a/build.gradle"), found.paths.join(","));
      assert.ok(found.paths.includes("a/gradlew"), `nested wrapper must be in the bounded walk: ${found.paths.join(",")}`);
      const discovery = discoverEcosystems(found.paths);
      for (const kind of ["build", "test"] as const) {
        const command = detectedCommand(discovery, kind);
        assert.equal(command.status, "detected", `${kind}: ${command.reason}`);
        assert.deepEqual(command.argv, ["./gradlew", kind]);
        assert.equal(command.cwd, "a");
        assert.equal(command.provenance, "a/gradlew");
      }
      // A root wrapper alone is never bound to a nested build with no wrapper.
      const rootOnly = discoverEcosystems(["a/build.gradle", "gradlew"]);
      assert.deepEqual(detectedCommand(rootOnly, "build").argv, ["gradle", "build"]);
      assert.equal(detectedCommand(rootOnly, "build").cwd, "a");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("unterminated porcelain -z record is malformed and uncacheable (blocker 3)", async () => {
    const parsed = parseGitStatusPorcelainZ(" M example.txt");
    assert.equal(parsed.malformed, 1);
    assert.equal(parsed.entries.length, 0);
    // Unterminated rename source path is likewise one malformed record.
    const rename = parseGitStatusPorcelainZ("R  new.py\u0000old.py");
    assert.equal(rename.malformed, 1);
    assert.equal(rename.entries.length, 0);
    const runner = fakeRunner((_cmd, args) =>
      args.includes("rev-parse") ? { stdout: "abc123\n" } : { stdout: " M example.txt" },
    );
    const detailed = await gitFingerprintDetailed(runner, { workspaceRoot: "/repo" });
    assert.equal(detailed.fingerprint, undefined);
    assert.deepEqual(detailed.limits, ["malformed-records:1"]);
    // Empty output stays well-framed (preserve).
    assert.equal(parseGitStatusPorcelainZ("").malformed, 0);
  });

  it("parses porcelain -z status including renames and malformed records", () => {
    const parsed = parseGitStatusPorcelainZ(" M src/a.ts\u0000R  new.py\u0000old.py\u0000?? notes.txt\u0000");
    assert.equal(parsed.entries.length, 3);
    assert.equal(parsed.entries[0]?.path, "src/a.ts");
    assert.equal(parsed.entries[1]?.path, "new.py");
    assert.equal(parsed.entries[1]?.previousPath, "old.py");
    assert.equal(parsed.entries[2]?.untracked, true);
  });
});

describe("stable-prefix rules ordering and rendering (slice 2)", () => {
  const docs = [
    { relativePath: "docs/guide.md", kind: "docs" as const, sizeBytes: 10, contentHash: "f".repeat(64), excerpt: "# Guide", excerptTruncated: false },
    { relativePath: "README.md", kind: "readme" as const, sizeBytes: 10, contentHash: "e".repeat(64), excerpt: "# Readme", excerptTruncated: false },
    { relativePath: "AGENTS.md", kind: "project-rules" as const, sizeBytes: 10, contentHash: "a".repeat(64), excerpt: "# Agents", excerptTruncated: false },
    { relativePath: "docs/adrs/0001-x.md", kind: "adr" as const, sizeBytes: 10, contentHash: "d".repeat(64), excerpt: "# ADR", excerptTruncated: false },
    { relativePath: "CLAUDE.md", kind: "project-rules" as const, sizeBytes: 10, contentHash: "b".repeat(64), excerpt: "# Claude", excerptTruncated: false },
  ];

  it("orders durable rules first deterministically regardless of input order", () => {
    const ordered = orderStablePrefixDocs(docs).map((d) => d.relativePath);
    assert.deepEqual(ordered, ["AGENTS.md", "CLAUDE.md", "README.md", "docs/adrs/0001-x.md", "docs/guide.md"]);
    const reversed = orderStablePrefixDocs([...docs].reverse()).map((d) => d.relativePath);
    assert.deepEqual(reversed, ordered);
  });

  it("renders provenance (path, kind, hash, bytes, freshness) with a byte cap", () => {
    const text = renderStablePrefixRules(docs, { maxBytes: 200 });
    assert.ok(Buffer.byteLength(text, "utf8") <= 200);
    assert.match(text, /AGENTS\.md/);
    assert.match(text, /sha256:/);
    assert.match(text, /stable prefix/i);
    const empty = renderStablePrefixRules([]);
    assert.match(empty, /unknown/);
  });

  it("caps non-rule documentation excerpts while keeping project-rule text intact", () => {
    const big = "x".repeat(2000);
    const text = renderStablePrefixRules(
      [
        { relativePath: "AGENTS.md", kind: "project-rules", sizeBytes: 2000, contentHash: "a".repeat(64), excerpt: "RULE-START\n" + "r".repeat(2000), excerptTruncated: false },
        { relativePath: "README.md", kind: "readme", sizeBytes: 2000, contentHash: "b".repeat(64), excerpt: big, excerptTruncated: false },
      ],
      { maxBytes: 4096 },
    );
    assert.ok(text.includes("RULE-START"), "project rules keep their excerpt");
    assert.match(text, /excerpt truncated/);
    assert.ok(Buffer.byteLength(text, "utf8") < 4096, "long non-rule excerpts are capped below the full budget");
    assert.equal(text.includes("x".repeat(1000)), false, "README excerpt is capped at the per-doc byte limit");
  });
});

describe("semantic changed-symbol diff with honest textual fallback (slice 2)", () => {
  it("textual-partial and fact-less files never claim symbol identity", () => {
    const result = changedSymbolDiff(
      [
        { path: "src/app.py", status: "modified", rawStatus: "M" },
        { path: "src/main.go", status: "modified", rawStatus: "M" },
      ],
      { tierForPath: (p) => (p.endsWith(".py") ? "textual-partial" : "unknown") },
    );
    for (const file of result.files) {
      assert.equal(file.mode, "textual-fallback");
      assert.deepEqual(file.addedDeclarations, []);
      assert.deepEqual(file.removedDeclarations, []);
      assert.deepEqual(file.keptDeclarations, []);
    }
    assert.equal(result.files[0]?.languageTier, "textual-partial");
    assert.ok(result.files[0]?.limits.some((l) => l.includes("textual")));
  });

  it("verified facts produce a semantic diff with language/tier labels", () => {
    const decl = (name: string) => ({ name, kind: "function" }) as never;
    const facts = (names: string[]) => ({
      declarations: names.map(decl),
      imports: [],
    }) as never;
    const result = changedSymbolDiff(
      [{ path: "src/main.go", status: "modified", rawStatus: "M" }],
      {
        tierForPath: () => "verified-syntax",
        beforeByPath: new Map([["src/main.go", facts(["oldFn", "keptFn"])]]),
        afterByPath: new Map([["src/main.go", facts(["keptFn", "newFn"])]]),
      },
    );
    const file = result.files[0];
    assert.equal(file?.mode, "semantic");
    assert.equal(file?.languageTier, "verified-syntax");
    assert.equal(file?.language, "go");
    assert.deepEqual(file?.addedDeclarations, ["function:newFn"]);
    assert.deepEqual(file?.removedDeclarations, ["function:oldFn"]);
    assert.deepEqual(file?.keptDeclarations, ["function:keptFn"]);
  });

  it("a textual-partial tier label overrides supplied facts (no upgraded identity)", () => {
    const facts = { declarations: [{ name: "x", kind: "function" }], imports: [] } as never;
    const result = changedSymbolDiff([{ path: "src/a.py", status: "modified", rawStatus: "M" }], {
      tierForPath: () => "textual-partial",
      afterByPath: new Map([["src/a.py", facts]]),
    });
    assert.equal(result.files[0]?.mode, "textual-fallback");
    assert.deepEqual(result.files[0]?.addedDeclarations, []);
  });
});

// T4: prompt-addition rendering composes rules + structural change under one budget.
import {
  compareStructuralChanges,
  renderProjectAndChangeAdditions,
} from "../../../../lib/intelligence/context/project-wiring.ts";
describe("T4 project/change prompt additions", () => {
  it("renders bounded labelled additions and honest empty state", () => {
    const value = compareStructuralChanges([{ path: "src/a.ts", status: "modified", rawStatus: "M" }], {});
    const text = renderProjectAndChangeAdditions({ change: value }, { maxBytes: 1024 });
    assert.ok(text.includes("textual-fallback"));
    assert.ok(Buffer.byteLength(text, "utf8") <= 1024 + 40);
    const empty = renderProjectAndChangeAdditions({}, { maxBytes: 512 });
    assert.ok(empty.includes("unknown"));
  });
});
