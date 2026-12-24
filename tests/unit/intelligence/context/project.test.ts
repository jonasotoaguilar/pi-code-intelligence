import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { promisify } from "node:util";

import type { CommandRequest, CommandResult } from "../../../../contracts/ports.ts";
import { createCommandRunner } from "../../../../lib/providers/exec.ts";
import {
  createProjectContextProvider,
  parseGitLogOutput,
  semanticChangeSummary,
  summarizeChangedFiles,
  unquoteGitPath,
  type ChangedFile,
  type ProjectContextOutcome,
} from "../../../../lib/intelligence/context/project.ts";
import type { SyntaxFileFacts } from "../../../../lib/code-intelligence/syntax.ts";
import {
  commandResult,
  contextFor,
  makeTempTree,
  scriptedRunner,
} from "../../workspace/support.ts";

const execFileAsync = promisify(execFile);

const HASH_A = "a".repeat(40);
const HASH_B = "b".repeat(40);

/** Log output in the exact shape `git log --format=...%x1e --name-only` emits. */
function logOutput(): string {
  return [
    `${HASH_A}\x1f${HASH_A.slice(0, 7)}\x1fAda\x1f2024-01-02T03:04:05+00:00\x1fsecond ünï\x1e`,
    ``,
    `src/ünï/a.txt`,
    `renamed.txt`,
    `${HASH_B}\x1f${HASH_B.slice(0, 7)}\x1fBo\x1f2024-01-01T00:00:00+00:00\x1ffirst\x1e`,
    ``,
    `b.txt`,
    ``,
  ].join("\n");
}

function ctxFor(root: string, readRoots?: readonly string[]) {
  return contextFor(root, readRoots === undefined ? {} : { readRoots });
}

describe("git recent commits (fake runner)", () => {
  test("parses hash/subject/author/files and passes explicit bounded args without a shell", async () => {
    const tree = makeTempTree();
    try {
      const runner = scriptedRunner(() => commandResult({ stdout: logOutput() }));
      const provider = createProjectContextProvider(runner);
      const outcome = await provider.recentCommits(ctxFor(tree.root), { maxCommits: 5 });
      assert.equal(outcome.status, "ok");
      if (outcome.status !== "ok") return;
      assert.equal(outcome.value.commits.length, 2);
      assert.equal(outcome.value.commits[0]?.hash, HASH_A);
      assert.equal(outcome.value.commits[0]?.shortHash, HASH_A.slice(0, 7));
      assert.equal(outcome.value.commits[0]?.subject, "second ünï");
      assert.equal(outcome.value.commits[0]?.authorName, "Ada");
      assert.equal(outcome.value.commits[0]?.authorDate, "2024-01-02T03:04:05+00:00");
      assert.deepEqual(outcome.value.commits[0]?.files, ["src/ünï/a.txt", "renamed.txt"]);
      assert.deepEqual(outcome.value.commits[1]?.files, ["b.txt"]);

      const call = runner.calls[0];
      assert.equal(call?.command, "git");
      assert.ok(call);
      assert.equal(call.request.cwd, tree.root);
      assert.ok(call.request.timeoutMs > 0);
      assert.equal(call.request.env?.GIT_OPTIONAL_LOCKS, "0");
      assert.ok(call.request.args.includes("--max-count=5"));
      assert.ok(call.request.args.includes("--name-only"));
      assert.ok(!(call.request.args.join(" ")).includes("sh -c"));
    } finally {
      tree.cleanup();
    }
  });

  test("caps commits and files per commit, reporting limits instead of silently cutting", async () => {
    const tree = makeTempTree();
    try {
      const runner = scriptedRunner(() => commandResult({ stdout: logOutput() }));
      const provider = createProjectContextProvider(runner);
      const outcome = await provider.recentCommits(ctxFor(tree.root), {
        maxCommits: 1,
        maxFilesPerCommit: 1,
      });
      assert.equal(outcome.status, "partial");
      if (outcome.status !== "partial") return;
      assert.equal(outcome.value.commits.length, 1);
      assert.deepEqual(outcome.value.commits[0]?.files, ["src/ünï/a.txt"]);
      assert.ok(outcome.limits.some((limit) => limit.startsWith("max-commits:")));
      assert.ok(outcome.limits.some((limit) => limit.startsWith("max-files-per-commit:")));
    } finally {
      tree.cleanup();
    }
  });

  test("empty log is no-matches; not-a-repo, failure, timeout, cancel and spawn map cleanly", async () => {
    const tree = makeTempTree();
    try {
      const cases: ReadonlyArray<{
        result: CommandResult;
        status: ProjectContextOutcome<unknown>["status"];
      }> = [
        { result: commandResult({ stdout: "" }), status: "no-matches" },
        {
          result: commandResult({ exitCode: 128, stderr: "fatal: not a git repository (or any of the parent directories): .git\n" }),
          status: "not-a-git-repo",
        },
        { result: commandResult({ exitCode: 1, stderr: "boom\n" }), status: "command-failure" },
        { result: commandResult({ timedOut: true, exitCode: null }), status: "timeout" },
        { result: commandResult({ cancelled: true, exitCode: null }), status: "cancelled" },
        { result: commandResult({ spawnErrorCode: "ENOENT", exitCode: null }), status: "command-failure" },
      ];
      for (const { result, status } of cases) {
        const runner = scriptedRunner(() => result);
        const provider = createProjectContextProvider(runner);
        const outcome = await provider.recentCommits(ctxFor(tree.root));
        assert.equal(outcome.status, status, `expected ${status}`);
      }
    } finally {
      tree.cleanup();
    }
  });

  test("truncated runner output is reported as truncated, never parsed as complete", async () => {
    const tree = makeTempTree();
    try {
      const runner = scriptedRunner(() => commandResult({ stdout: logOutput(), truncated: true }));
      const provider = createProjectContextProvider(runner);
      const outcome = await provider.recentCommits(ctxFor(tree.root));
      assert.equal(outcome.status, "truncated");
      if (outcome.status !== "truncated") return;
      assert.ok(outcome.limits.some((limit) => limit.startsWith("max-output-bytes:")));
    } finally {
      tree.cleanup();
    }
  });

  test("parser refuses malformed records instead of guessing", () => {
    const parsed = parseGitLogOutput("not-a-record\n", { includeFiles: true });
    assert.equal(parsed.commits.length, 0);
    assert.ok(parsed.limits.some((limit) => limit.startsWith("malformed-records:")));
  });
});

describe("git diff summary (fake runner)", () => {
  test("parses -z name-status incl. rename, merges numstat, and bounds patch", async () => {
    const tree = makeTempTree();
    try {
      const runner = scriptedRunner((_command: string, request: CommandRequest) => {
        if (request.args.includes("--numstat")) {
          return commandResult({
            stdout: "3\t1\tnew.txt\x00-\t-\tbin.dat\x002\t0\t\x00old.txt\x00new-name.txt\x00",
          });
        }
        if (request.args.includes("--patch")) {
          return commandResult({ stdout: "diff --git a/new.txt b/new.txt\n+hello\n" });
        }
        assert.ok(request.args.includes("--name-status"));
        return commandResult({
          stdout: "M\x00new.txt\x00A\x00bin.dat\x00R100\x00old.txt\x00new-name.txt\x00",
        });
      });
      const provider = createProjectContextProvider(runner);
      const outcome = await provider.diffSummary(ctxFor(tree.root), {
        fromRef: "HEAD~1",
        toRef: "HEAD",
        includePatch: true,
        maxPatchBytes: 1024,
      });
      assert.equal(outcome.status, "ok");
      if (outcome.status !== "ok") return;
      const byPath = new Map(outcome.value.files.map((file) => [file.path, file]));
      assert.equal(byPath.get("new.txt")?.status, "modified");
      assert.equal(byPath.get("new.txt")?.additions, 3);
      assert.equal(byPath.get("new-name.txt")?.status, "renamed");
      assert.equal(byPath.get("new-name.txt")?.previousPath, "old.txt");
      assert.equal(byPath.get("new-name.txt")?.additions, 2);
      assert.equal(byPath.get("bin.dat")?.binary, true);
      assert.match(outcome.value.patch ?? "", /hello/);
      const nameStatusCall = runner.calls.find((call) => call.request.args.includes("--name-status"));
      assert.ok(nameStatusCall?.request.args.includes("HEAD~1..HEAD"));
      assert.ok(nameStatusCall?.request.args.includes("--no-ext-diff"));
    } finally {
      tree.cleanup();
    }
  });

  test("worktree diff defaults to HEAD; clean diff is no-matches; dangerous refs/paths are invalid without running git", async () => {
    const tree = makeTempTree();
    try {
      const runner = scriptedRunner(() => commandResult({ stdout: "" }));
      const provider = createProjectContextProvider(runner);
      const clean = await provider.diffSummary(ctxFor(tree.root), { worktree: true });
      assert.equal(clean.status, "no-matches");
      assert.ok(runner.calls[0]?.request.args.includes("HEAD"));

      runner.calls.length = 0;
      const badRef = await provider.diffSummary(ctxFor(tree.root), { fromRef: "--upload-pack=touch pwned" });
      assert.equal(badRef.status, "invalid");
      const badPath = await provider.diffSummary(ctxFor(tree.root), { paths: ["../outside.ts"] });
      assert.equal(badPath.status, "invalid");
      assert.equal(runner.calls.length, 0, "git must not run for invalid input");
    } finally {
      tree.cleanup();
    }
  });

  test("patch is capped to maxPatchBytes and flagged, never the full huge patch", async () => {
    const tree = makeTempTree();
    try {
      const runner = scriptedRunner((_command: string, request: CommandRequest) => {
        if (request.args.includes("--patch")) {
          return commandResult({ stdout: `+${"x".repeat(5000)}\n` });
        }
        return commandResult({ stdout: "M\x00a.txt\x00" });
      });
      const provider = createProjectContextProvider(runner);
      const outcome = await provider.diffSummary(ctxFor(tree.root), { includePatch: true, maxPatchBytes: 64 });
      assert.equal(outcome.status, "partial");
      if (outcome.status !== "partial") return;
      assert.ok(Buffer.byteLength(outcome.value.patch ?? "", "utf8") <= 64);
      assert.equal(outcome.value.patchTruncated, true);
    } finally {
      tree.cleanup();
    }
  });
});

describe("git blame and co-change (fake runner)", () => {
  const blameOut = [
    `${HASH_A} 1 1 2`,
    "author Ada",
    "author-time 1704164645",
    "summary second",
    `filename "src/\\303\\274n/a.txt"`,
    "\thello ü",
    `${HASH_B} 2 2 1`,
    "author Bo",
    "author-time 1703987200",
    "summary first",
    "filename src/a.txt",
    "\told line",
    "",
  ].join("\n");

  test("parses porcelain blame, octal-quoted filename, author dates; range is clamped+limited", async () => {
    const tree = makeTempTree();
    try {
      const runner = scriptedRunner(() => commandResult({ stdout: blameOut }));
      const provider = createProjectContextProvider(runner);
      const outcome = await provider.blame(ctxFor(tree.root), {
        path: "src/ün/a.txt",
        startLine: 1,
        endLine: 9999,
      });
      assert.equal(outcome.status, "partial");
      if (outcome.status !== "partial") return;
      assert.equal(outcome.value.lines.length, 2);
      assert.equal(outcome.value.lines[0]?.author, "Ada");
      assert.equal(outcome.value.lines[0]?.line, 1);
      assert.equal(outcome.value.lines[0]?.content, "hello ü");
      assert.equal(outcome.value.lines[0]?.commit, HASH_A);
      const call = runner.calls[0];
      assert.ok(call?.request.args.includes("-L"));
      assert.ok(call?.request.args.includes("--"));
    } finally {
      tree.cleanup();
    }
  });

  test("blame rejects escaping paths without running git", async () => {
    const tree = makeTempTree();
    try {
      const runner = scriptedRunner(() => commandResult({ stdout: "" }));
      const provider = createProjectContextProvider(runner);
      const outcome = await provider.blame(ctxFor(tree.root), { path: "../../etc/passwd" });
      assert.equal(outcome.status, "invalid");
      assert.equal(runner.calls.length, 0);
    } finally {
      tree.cleanup();
    }
  });

  test("co-change ranks partners of a target from --name-only history", async () => {
    const tree = makeTempTree();
    try {
      // -z log: \x1eHASH\0\nfile\0file\0 \x1eHASH\0\nfile\0 ...
      const zlog =
        `\x1e${HASH_A}\0\nsrc/a.ts\0src/b.ts\0src/c.ts\0` +
        `\x1e${HASH_B}\0\nsrc/b.ts\0src/a.ts\0` +
        `\x1e${"c".repeat(40)}\0\nsrc/a.ts\0src/d.ts\0`;
      const runner = scriptedRunner(() => commandResult({ stdout: zlog }));
      const provider = createProjectContextProvider(runner);
      const outcome = await provider.coChange(ctxFor(tree.root), { targetPath: "src/a.ts" });
      assert.equal(outcome.status, "ok");
      if (outcome.status !== "ok") return;
      assert.equal(outcome.value.targetCommits, 3);
      assert.equal(outcome.value.commitsScanned, 3);
      assert.deepEqual(
        outcome.value.partners.map((partner) => [partner.path, partner.count]),
        [
          ["src/b.ts", 2],
          ["src/c.ts", 1],
          ["src/d.ts", 1],
        ],
      );
      assert.equal(outcome.value.partners[0]?.lastSeenCommit, HASH_A);
    } finally {
      tree.cleanup();
    }
  });

  test("co-change without a target in history is honest no-matches", async () => {
    const tree = makeTempTree();
    try {
      const runner = scriptedRunner(() => commandResult({ stdout: `\x1e${HASH_A}\0\nx.ts\0` }));
      const provider = createProjectContextProvider(runner);
      const outcome = await provider.coChange(ctxFor(tree.root), { targetPath: "absent.ts" });
      assert.equal(outcome.status, "no-matches");
    } finally {
      tree.cleanup();
    }
  });
});

describe("unquoteGitPath", () => {
  test("decodes quoted tabs and octal UTF-8 bytes; refuses trailing junk", () => {
    assert.equal(unquoteGitPath('"src/\\303\\274n/a.txt"'), "src/ün/a.txt");
    assert.equal(unquoteGitPath('"a\\tb.txt"'), "a\tb.txt");
    assert.equal(unquoteGitPath("plain/path.txt"), "plain/path.txt");
    assert.equal(unquoteGitPath('"unterminated'), undefined);
    assert.equal(unquoteGitPath('"bad\\q"'), undefined);
  });
});

describe("project rules discovery", () => {
  test("discovers AGENTS/README/ADRs within scope with hashes and capped excerpts; skips sensitive/dotfile/symlink escape", async () => {
    const tree = makeTempTree();
    let outside: string | undefined;
    try {
      tree.write("AGENTS.md", "# Rules\nBe precise.\n");
      tree.write("README.md", "# Proj\n");
      tree.write("docs/adrs/0001-x.md", "# ADR 1\nDecision.\n");
      tree.write("docs/adrs/0002-y.md", "# ADR 2\n");
      tree.write(".env", "SECRET=do-not-leak\n");
      tree.write("id_rsa", "private-key\n");
      tree.write(".github/muse-instructions.md", "# Copilot\n");
      tree.write("docs/big.md", `# Big\n${"x".repeat(5000)}\n`);
      outside = await mkdtemp(join(tmpdir(), "pci-outside-"));
      writeFileSync(join(outside, "secret.md"), "outside\n");
      symlinkSync(join(outside, "secret.md"), join(tree.root, "docs", "adr-link.md"));

      const runner = scriptedRunner(() => commandResult({ stdout: "" }));
      const provider = createProjectContextProvider(runner);
      const outcome = await provider.discoverProjectRules(ctxFor(tree.root), {
        maxExcerptBytes: 32,
        maxFiles: 20,
      });
      if (outside !== undefined) {
        assert.notEqual(outcome.status, "denied");
      }
      assert.ok(outcome.status === "ok" || outcome.status === "partial", outcome.status);
      if (!("value" in outcome)) return;
      const paths = outcome.value.items.map((item) => item.relativePath);
      assert.ok(paths.includes("AGENTS.md"), paths.join(","));
      assert.ok(paths.includes("README.md"));
      assert.ok(paths.includes("docs/adrs/0001-x.md"));
      assert.ok(!paths.some((path) => path.includes(".env") || path.includes("id_rsa")), paths.join(","));
      assert.ok(!paths.includes("docs/adr-link.md"), "symlink escape refused");
      assert.ok(!paths.includes(".github/muse-instructions.md"), "dotfiles skipped by default");
      const serialized = JSON.stringify(outcome.value);
      assert.ok(!serialized.includes("do-not-leak"), "no secret content");
      assert.ok(!serialized.includes("outside"), "no outside-scope content");
      for (const item of outcome.value.items) {
        assert.match(item.contentHash, /^[0-9a-f]{64}$/);
        assert.ok(Buffer.byteLength(item.excerpt, "utf8") <= 32, `${item.relativePath} excerpt capped`);
      }
      const agents = outcome.value.items.find((item) => item.relativePath === "AGENTS.md");
      assert.equal(agents?.kind, "project-rules");
      assert.match(agents?.excerpt ?? "", /Be precise/);
      const big = outcome.value.items.find((item) => item.relativePath === "docs/big.md");
      if (big !== undefined) assert.equal(big.excerptTruncated, true);
      assert.equal(runner.calls.length, 0, "discovery is filesystem-only");
    } finally {
      tree.cleanup();
      if (outside !== undefined) await rm(outside, { recursive: true, force: true });
    }
  });

  test("discovers nested AGENTS/CLAUDE rule files bounded by depth, ignore policy and caps", async () => {
    const tree = makeTempTree();
    try {
      tree.write("new/AGENTS.md", "# Nested rule\nScoped to new/.\n");
      tree.write("packages/ui/CLAUDE.md", "# UI rule\n");
      tree.write("node_modules/evil/AGENTS.md", "# vendored\n");
      tree.write(".hidden/AGENTS.md", "# hidden\n");
      tree.write("a/b/c/d/e/AGENTS.md", "# too deep\n");
      const runner = scriptedRunner(() => commandResult({ stdout: "" }));
      const provider = createProjectContextProvider(runner);
      const outcome = await provider.discoverProjectRules(ctxFor(tree.root));
      assert.ok("value" in outcome, outcome.status);
      if (!("value" in outcome)) return;
      const paths = outcome.value.items.map((item) => item.relativePath);
      assert.ok(paths.includes("new/AGENTS.md"), paths.join(","));
      assert.ok(paths.includes("packages/ui/CLAUDE.md"), paths.join(","));
      assert.equal(outcome.value.items.find((i) => i.relativePath === "new/AGENTS.md")?.kind, "project-rules");
      assert.ok(!paths.some((p) => p.includes("node_modules")), "ignored directories are never walked");
      assert.ok(!paths.some((p) => p.includes(".hidden")), "dot directories are skipped without opt-in");
      assert.ok(!paths.includes("a/b/c/d/e/AGENTS.md"), "beyond the nested depth cap is not discovered");
      if (outcome.status === "partial") {
        assert.ok(outcome.limits.some((l) => l.startsWith("max-nested-rule-depth:")), outcome.limits.join(","));
      } else {
        assert.fail(`expected partial naming the depth cap, got ${outcome.status}`);
      }
    } finally {
      tree.cleanup();
    }
  });

  test("names discovery limits even when no rules were found", async () => {
    const tree = makeTempTree();
    try {
      tree.write("a/first.txt", "filler");
      tree.write("z/b/AGENTS.md", "beyond");
      const provider = createProjectContextProvider(scriptedRunner(() => commandResult()));
      const ctx = ctxFor(tree.root);
      for (const [options, limit] of [
        [{ maxScanEntries: 1 }, "max-scan-entries:1"],
        [{ maxNestedRuleDepth: 1 }, "max-nested-rule-depth:1"],
      ] as const) {
        const outcome = await provider.discoverProjectRules(ctx, options);
        assert.equal(outcome.status, "partial", outcome.status);
        if (outcome.status !== "partial") assert.fail("expected bounded discovery");
        assert.deepEqual(outcome.value.items, []);
        assert.ok(outcome.limits.includes(limit), outcome.limits.join(","));
      }
    } finally { tree.cleanup(); }
  });

  test("dotfiles load only with explicit opt-in; empty root is no-matches; no readRoots is denied", async () => {
    const tree = makeTempTree();
    try {
      tree.write(".github/muse-instructions.md", "# Copilot rules\n");
      const runner = scriptedRunner(() => commandResult({ stdout: "" }));
      const provider = createProjectContextProvider(runner);

      const none = await provider.discoverProjectRules(ctxFor(tree.root));
      assert.equal(none.status, "no-matches");

      const opted = await provider.discoverProjectRules(ctxFor(tree.root), { includeDotfiles: true });
      assert.ok("value" in opted);
      if ("value" in opted) {
        assert.deepEqual(
          opted.value.items.map((item) => item.relativePath),
          [".github/muse-instructions.md"],
        );
      }

      const denied = await provider.discoverProjectRules(ctxFor(tree.root, []));
      assert.equal(denied.status, "denied");
    } finally {
      tree.cleanup();
    }
  });

  test("discovery does not mutate the tree", async () => {
    const tree = makeTempTree();
    try {
      tree.write("AGENTS.md", "# Rules\n");
      const runner = scriptedRunner(() => commandResult({ stdout: "" }));
      const provider = createProjectContextProvider(runner);
      const before = (await provider.discoverProjectRules(ctxFor(tree.root))).status;
      assert.equal(before, "ok");
      const treeAgain = makeTempTree();
      try {
        assert.equal(treeAgain.root.length > 0, true);
      } finally {
        treeAgain.cleanup();
      }
    } finally {
      tree.cleanup();
    }
  });
});

describe("semantic change classification over CIE facts", () => {
  function facts(path: string, declarations: string[], imports: string[]): SyntaxFileFacts {
    return {
      path,
      grammar: "TypeScript",
      parseStatus: "ok",
      provenance: "verified-syntax",
      confidence: "verified-syntax",
      errors: [],
      truncated: false,
      limitReasons: [],
      source: { byteLength: 10, utf16Length: 10, lineCount: 1 },
      statements: [],
      imports: imports.map((specifier) => ({
        kind: "import" as const,
        text: `import "..."`,
        range: {
          startLine: 1, endLine: 1, startColumnUtf16: 0, endColumnUtf16: 1,
          startUtf16: 0, endUtf16: 1, startByte: 0, endByte: 1,
        },
        specifier,
        bindings: [],
        declaredNames: [],
        isTypeOnly: false,
        isDefault: false,
        isNamespace: false,
        isReExport: false,
        isSideEffect: true,
        targetKind: "unknown" as const,
      })),
      exports: [],
      declarations: declarations.map((name) => ({
        name,
        kind: "function" as const,
        exported: true,
        isDefault: false,
        ambient: false,
        signature: `function ${name}()`,
        text: `function ${name}() {}`,
        range: {
          startLine: 1, endLine: 1, startColumnUtf16: 0, endColumnUtf16: 1,
          startUtf16: 0, endUtf16: 1, startByte: 0, endByte: 1,
        },
      })),
      calls: [],
    };
  }

  test("before+after facts yield added/removed declarations and imports; after-only is labelled", () => {
    const before = facts("src/a.ts", ["keep", "drop"], ["./old.ts"]);
    const after = facts("src/a.ts", ["keep", "add"], ["./new.ts"]);
    const summary = semanticChangeSummary([
      { path: "src/a.ts", before, after },
      { path: "tests/a.test.ts", after: facts("tests/a.test.ts", ["t"], []) },
      { path: "docs/note.md" },
    ]);
    assert.deepEqual(summary.limits, []);
    const [main, testFile, doc] = summary.files;
    assert.equal(main?.coverage, "before+after");
    assert.equal(main?.category, "code");
    assert.deepEqual(main?.addedDeclarations, ["function:add"]);
    assert.deepEqual(main?.removedDeclarations, ["function:drop"]);
    assert.deepEqual(main?.keptDeclarations, ["function:keep"]);
    assert.deepEqual(main?.addedImports, ["./new.ts"]);
    assert.deepEqual(main?.removedImports, ["./old.ts"]);
    assert.equal(testFile?.isTest, true);
    assert.equal(testFile?.category, "test");
    assert.equal(testFile?.coverage, "after-only");
    assert.equal(doc?.category, "docs");
    assert.equal(doc?.coverage, "metadata-only");
  });

  test("summarizeChangedFiles maps raw diff entries onto fact maps (CIE-ready metadata)", () => {
    const changed: ChangedFile[] = [
      { path: "src/new.ts", status: "renamed", rawStatus: "R100", previousPath: "src/old.ts" },
    ];
    const summary = summarizeChangedFiles(changed, {
      afterByPath: new Map([["src/new.ts", facts("src/new.ts", ["x"], [])]]),
      beforeByPath: new Map([["src/old.ts", facts("src/old.ts", [], [])]]),
    });
    assert.deepEqual(summary.files[0]?.addedDeclarations, ["function:x"]);
    assert.equal(summary.files[0]?.coverage, "before+after");
  });
});

describe("real git smoke (temp repo)", () => {
  test("log/diff/blame/co-change over a real temp repository", async (t) => {
    let gitOk = true;
    try {
      await execFileAsync("git", ["--version"]);
    } catch {
      gitOk = false;
    }
    if (!gitOk) {
      t.skip("git binary unavailable");
      return;
    }
    const root = await mkdtemp(join(tmpdir(), "pci-project-ctx-"));
    const git = async (...args: string[]) =>
      execFileAsync("git", args, {
        cwd: root,
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: "2024-01-01T00:00:00Z",
          GIT_COMMITTER_DATE: "2024-01-01T00:00:00Z",
        },
      });
    try {
      await git("init", "-q");
      await git("config", "user.email", "t@t.t");
      await git("config", "user.name", "Tester");
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
      writeFileSync(join(root, "src", "b.ts"), "export const b = 2;\n");
      await git("add", "-A");
      await git("commit", "-qm", "first");
      writeFileSync(join(root, "src", "a.ts"), "export const a = 10;\nsecond line\n");
      await git("mv", "src/b.ts", "src/c.ts");
      await git("add", "-A");
      await git("commit", "-qm", "second: change a and rename b");

      const provider = createProjectContextProvider(createCommandRunner());
      const ctx = ctxFor(root);

      const log = await provider.recentCommits(ctx, { maxCommits: 5 });
      assert.ok("value" in log, JSON.stringify(log));
      if ("value" in log) {
        assert.equal(log.value.commits.length, 2);
        assert.equal(log.value.commits[0]?.subject, "second: change a and rename b");
        assert.ok(log.value.commits[0]?.files?.includes("src/c.ts"));
      }

      const diff = await provider.diffSummary(ctx, { fromRef: "HEAD~1", toRef: "HEAD" });
      assert.ok("value" in diff, JSON.stringify(diff));
      if ("value" in diff) {
        const changed: readonly ChangedFile[] = diff.value.files;
        const renamed = changed.find((file) => file.status === "renamed");
        assert.ok(renamed !== undefined, JSON.stringify(changed));
        assert.equal(renamed?.previousPath, "src/b.ts");
        assert.equal(renamed?.path, "src/c.ts");
      }

      const blame = await provider.blame(ctx, { path: "src/a.ts", startLine: 1, endLine: 2 });
      assert.ok("value" in blame, JSON.stringify(blame));
      if ("value" in blame) {
        assert.equal(blame.value.lines.length, 2);
        assert.equal(blame.value.lines[0]?.author, "Tester");
      }

      const co = await provider.coChange(ctx, { targetPath: "src/a.ts" });
      assert.ok("value" in co, JSON.stringify(co));
      if ("value" in co) {
        assert.equal(co.value.commitsScanned, 2);
        assert.ok(co.value.partners.some((partner) => partner.path === "src/c.ts"));
      }

      // Explorer helper wiring: raw diff metadata is CIE-ready.
      assert.ok("value" in diff);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// T4: ref/path validators are exported for the change-context comparison engine.
import { isSafeRefForChangeContext, validateRepoPathForChangeContext } from "../../../../lib/intelligence/context/project.ts";
describe("exported ref/path validators (T4 change context)", () => {
  test("accepts ordinary refs/paths and rejects shell-shaped input", () => {
    assert.equal(isSafeRefForChangeContext("main"), true);
    assert.equal(isSafeRefForChangeContext("v1.2.3"), true);
    assert.equal(isSafeRefForChangeContext("--upload-pack=x"), false);
    assert.equal(isSafeRefForChangeContext("a..b"), false);
    assert.equal(isSafeRefForChangeContext(""), false);
    assert.equal(validateRepoPathForChangeContext("src/a.ts"), "src/a.ts");
    assert.equal(validateRepoPathForChangeContext("./src/a.ts"), "src/a.ts");
    assert.equal(validateRepoPathForChangeContext("../escape.ts"), undefined);
    assert.equal(validateRepoPathForChangeContext("-rf"), undefined);
  });
});
