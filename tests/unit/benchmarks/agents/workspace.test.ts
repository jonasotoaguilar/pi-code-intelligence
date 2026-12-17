import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { HISTORY } from "../../../../benchmarks/agents/corpus/history.ts";
import {
  FIXTURE_DIR,
  assertTempPath,
  materializeFixture,
  prepareCodegraphIndex,
} from "../../../../benchmarks/agents/workspace.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";

/**
 * The pilot fixture must be deterministic history plus the committed tree, created in a
 * disposable copy. These tests pin the history subjects the git-history task asks about and
 * prove that HEAD is byte-identical to the committed fixture.
 */

function walk(directory: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const next = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...walk(join(directory, entry.name), next));
      continue;
    }
    if (entry.isFile()) {
      files.push(next);
    }
  }
  return files.sort();
}

function git(root: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

test("the fixture tree is committed exactly and the history is scripted", async () => {
  const fixture = await materializeFixture();
  try {
    const subjects = git(fixture.root, ["log", "--reverse", "--format=%s"])
      .trim()
      .split("\n");
    assert.deepEqual(
      subjects,
      HISTORY.map((commit) => commit.subject),
    );
    assert.match(fixture.fixtureCommit, /^[0-9a-f]{40}$/);
    assert.equal(git(fixture.root, ["status", "--porcelain"]).trim(), "");
  } finally {
    fixture.cleanup();
  }
});

test("the materialized worktree equals the committed fixture byte for byte", async () => {
  const fixture = await materializeFixture();
  try {
    const expected = walk(FIXTURE_DIR);
    const actual = walk(fixture.root).filter((path) => !path.startsWith(".git/"));
    assert.deepEqual(actual, expected);
    for (const path of expected) {
      assert.deepEqual(
        readFileSync(join(fixture.root, path)),
        readFileSync(join(FIXTURE_DIR, path)),
        path,
      );
    }
  } finally {
    fixture.cleanup();
  }
});

test("the fixture holds the structure the corpus tasks address", async () => {
  const fixture = await materializeFixture();
  try {
    for (const path of [
      "src/pipeline/dispatch.ts",
      "src/pipeline/retry.ts",
      "src/pipeline/plan.ts",
      "src/session/token.ts",
      "src/generated/events.generated.ts",
      "config/pipeline.json",
      "codegraph.json",
      "tests/pipeline/retry.test.ts",
    ]) {
      assert.ok(statSync(join(fixture.root, path)).isFile(), path);
    }
    const excluded = JSON.parse(readFileSync(join(fixture.root, "codegraph.json"), "utf8")) as {
      exclude: string[];
    };
    assert.deepEqual(excluded.exclude, ["src/generated/"]);
  } finally {
    fixture.cleanup();
  }
});

test("cleanup removes the copy it created", async () => {
  const fixture = await materializeFixture();
  assert.ok(existsSync(fixture.root));
  fixture.cleanup();
  assert.equal(existsSync(fixture.root), false);
  fixture.cleanup();
});

test("the temp guard refuses any path outside the OS temp directory", async () => {
  assert.throws(() => assertTempPath(FIXTURE_DIR), /outside the OS temp directory/);
  const fixture = await materializeFixture();
  try {
    assert.doesNotThrow(() => assertTempPath(fixture.root));
  } finally {
    fixture.cleanup();
  }
});

test("the committed fixture has no answer file and every task id is unique", () => {
  const ids = TASKS.map((task) => task.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(existsSync(join(FIXTURE_DIR, "answer.json")), false);
});

interface CliStub {
  /** Directory that holds the stub binary; prepend it to `PATH`. */
  readonly bin: string;
  /** Absolute path of the file the stub writes its latest argument vector to. */
  readonly argv: string;
  /** Every invocation argument vector, one per line. */
  readonly calls: string;
  /** Absolute path of the file the stub writes its working directory to. */
  readonly cwdFile: string;
  /** Absolute path of the file the stub writes its `HOME` to. */
  readonly homeFile: string;
}

interface StubOptions {
  /** Shell body for `status --json`; defaults to an uninitialized-then-ready status at `$PWD`. */
  readonly status?: string;
  /** Shell body for `--version`; defaults to `1.6.5`. */
  readonly version?: string;
  /** Shell body for `init`; defaults to creating `.codegraph`. */
  readonly init?: string;
}

const DEFAULT_STATUS_BODY = `if [ -d .codegraph ]; then
  printf '{"initialized":true,"version":"1.6.5","projectPath":"%s","lastIndexed":"2026-01-01T00:00:00.000Z","fileCount":1,"nodeCount":1,"edgeCount":0,"languages":["typescript"],"pendingChanges":{"added":0,"modified":0,"removed":0},"rebuildInProgress":false,"index":{"builtWithVersion":"1.6.5","state":"complete","reindexRecommended":false,"filesWithParseErrors":0,"filesNeedingReindex":0}}\\n' "$PWD"
else
  printf '{"initialized":false,"version":"1.6.5","projectPath":"%s","lastIndexed":null}\\n' "$PWD"
fi`;

/** A `codegraph` shell stub that records each invocation, cwd and `HOME`, then runs its verb body. */
function makeStub(t: TestContext, options: StubOptions = {}): CliStub {
  const root = mkdtempSync(join(tmpdir(), "cg-init-stub-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  assertTempPath(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const argv = join(root, "argv.txt");
  const calls = join(root, "calls.txt");
  const cwdFile = join(root, "cwd.txt");
  const homeFile = join(root, "home.txt");
  const script = [
    "#!/bin/sh",
    'verb="$1"',
    `printf '%s\\n' "$@" > '${argv}'`,
    `pwd > '${cwdFile}'`,
    `printf '%s\\n' "$HOME" > '${homeFile}'`,
    `printf '%s\\n' "$*" >> '${calls}'`,
    'case "$verb" in',
    `  status) ${options.status ?? DEFAULT_STATUS_BODY} ;;`,
    `  --version) ${options.version ?? "printf '1.6.5\\n'"} ;;`,
    `  init) ${options.init ?? "mkdir -p .codegraph"} ;;`,
    '  *) echo "unexpected verb: $verb" >&2; exit 2 ;;',
    "esac",
    "",
  ].join("\n");
  writeFileSync(join(bin, "codegraph"), script);
  chmodSync(join(bin, "codegraph"), 0o755);
  return { bin, argv, calls, cwdFile, homeFile };
}

/** A fresh cell worktree: a temp directory, as the fixture copy is. */
function tempWorktree(t: TestContext): string {
  const worktree = mkdtempSync(join(tmpdir(), "cg-init-worktree-"));
  t.after(() => {
    rmSync(worktree, { recursive: true, force: true });
  });
  assertTempPath(worktree);
  return worktree;
}

async function withPath<T>(bin: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env["PATH"];
  process.env["PATH"] = `${bin}:${previous ?? ""}`;
  try {
    return await run();
  } finally {
    restorePath(previous);
  }
}

/** A `PATH` that only holds this directory, for the missing-binary case. */
async function withPathOnly<T>(directory: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env["PATH"];
  process.env["PATH"] = directory;
  try {
    return await run();
  } finally {
    restorePath(previous);
  }
}

function restorePath(previous: string | undefined): void {
  if (previous === undefined) {
    delete process.env["PATH"];
  } else {
    process.env["PATH"] = previous;
  }
}

function readFileOrEmpty(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8").trim() : "";
}

function callsOf(stub: CliStub): string[] {
  return readFileOrEmpty(stub.calls).split("\n").filter((line) => line.length > 0);
}

test("the index preparation checks status, then runs one bounded `codegraph init -y` in the cell worktree", async (t) => {
  const stub = makeStub(t);
  const worktree = tempWorktree(t);
  const preparation = await withPath(stub.bin, () => prepareCodegraphIndex(worktree));

  assert.equal(preparation.failure, undefined);
  assert.ok(typeof preparation.ms === "number" && preparation.ms >= 0);
  assert.deepEqual(callsOf(stub), [
    `status --json ${worktree}`,
    "init -y .",
    `status --json ${worktree}`,
  ]);
  assert.equal(callsOf(stub).some((call) => call.includes("--version")), false);
  assert.equal(realpathSync(readFileOrEmpty(stub.cwdFile)), realpathSync(worktree));
  assert.equal(preparation.cliVersion, "1.6.5");
  assert.equal(preparation.minimumVersion, "1.6.5");
  assert.equal(preparation.testedVersion, "1.6.7");
  assert.equal(preparation.builtWithVersion, "1.6.5");
  assert.equal(preparation.reindexRecommended, false);
});

test("the index preparation uses an isolated HOME and removes it afterwards", async (t) => {
  const stub = makeStub(t);
  const worktree = tempWorktree(t);
  await withPath(stub.bin, () => prepareCodegraphIndex(worktree));

  const home = readFileOrEmpty(stub.homeFile);
  assert.ok(home.length > 0, "the CLI received a HOME");
  assert.notEqual(home, process.env["HOME"], "the user's real home is never the CLI's home");
  assertTempPath(home);
  assert.equal(existsSync(home), false, "the isolated home is removed after the call");
});

test("a CLI failure is reported as a preparation failure with its reason", async (t) => {
  const stub = makeStub(t, { init: "echo 'cannot index this' >&2; exit 1" });
  const worktree = tempWorktree(t);
  const preparation = await withPath(stub.bin, () => prepareCodegraphIndex(worktree));

  assert.ok(preparation.failure !== undefined);
  assert.match(preparation.failure, /exited with 1/);
  assert.match(preparation.failure, /cannot index this/);
  assert.ok(preparation.ms >= 0);
});

test("a CLI that fails to start is a preparation failure naming the binary", async (t) => {
  const empty = mkdtempSync(join(tmpdir(), "cg-init-empty-bin-"));
  t.after(() => {
    rmSync(empty, { recursive: true, force: true });
  });
  const worktree = tempWorktree(t);
  const preparation = await withPathOnly(empty, () => prepareCodegraphIndex(worktree));
  assert.ok(preparation.failure !== undefined);
  assert.match(preparation.failure, /not installed or not on PATH/);
  assert.equal(preparation.minimumVersion, "1.6.5");
  assert.equal(preparation.testedVersion, "1.6.7");
  assert.equal(preparation.cliVersion, undefined);
});

test("a CLI that never answers is stopped at the preparation timeout", async (t) => {
  const stub = makeStub(t, { init: "exec sleep 30" });
  const worktree = tempWorktree(t);
  const preparation = await withPath(stub.bin, () => prepareCodegraphIndex(worktree, { timeoutMs: 100 }));
  assert.ok(preparation.failure !== undefined);
  assert.match(preparation.failure, /did not finish within 100 ms and was stopped/);
});

test("a CLI that reports success without an index is a preparation failure", async (t) => {
  const stub = makeStub(t, { init: "exit 0" });
  const worktree = tempWorktree(t);
  const preparation = await withPath(stub.bin, () => prepareCodegraphIndex(worktree));
  assert.ok(preparation.failure !== undefined);
  assert.match(preparation.failure, /created no \.codegraph directory/);
});

test("an old running CLI is rejected before init with found, minimum and upgrade diagnostics", async (t) => {
  const status = `printf '{"initialized":false,"version":"1.6.4","projectPath":"%s","lastIndexed":null}\\n' "$PWD"`;
  const stub = makeStub(t, { status });
  const worktree = tempWorktree(t);
  const preparation = await withPath(stub.bin, () => prepareCodegraphIndex(worktree));

  assert.ok(preparation.failure !== undefined);
  assert.match(preparation.failure, /1\.6\.4/);
  assert.match(preparation.failure, /1\.6\.5/);
  assert.match(preparation.failure, /codegraph upgrade/);
  assert.equal(preparation.cliVersion, "1.6.4");
  assert.equal(preparation.minimumVersion, "1.6.5");
  assert.equal(preparation.testedVersion, "1.6.7");
  const calls = callsOf(stub);
  assert.equal(calls.some((call) => call.startsWith("init")), false);
  assert.equal(calls.some((call) => call.includes("--version")), false);
  assert.equal(existsSync(join(worktree, ".codegraph")), false);
});

test("missing and unparseable running CLI versions are rejected before init without a version probe", async (t) => {
  for (const [status, pattern] of [
    [
      `printf '{"initialized":false,"projectPath":"%s","lastIndexed":null}\\n' "$PWD"`,
      /unknown/i,
    ],
    [
      `printf '{"initialized":false,"version":"banana","projectPath":"%s","lastIndexed":null}\\n' "$PWD"`,
      /unparseable|invalid/i,
    ],
  ] as const) {
    const stub = makeStub(t, { status });
    const worktree = tempWorktree(t);
    const preparation = await withPath(stub.bin, () => prepareCodegraphIndex(worktree));
    assert.ok(preparation.failure !== undefined);
    assert.match(preparation.failure, pattern);
    assert.match(preparation.failure, /1\.6\.5/);
    assert.match(preparation.failure, /codegraph upgrade/);
    const calls = callsOf(stub);
    assert.equal(calls.some((call) => call.startsWith("init")), false);
    assert.equal(calls.some((call) => call.includes("--version")), false);
    assert.equal(existsSync(join(worktree, ".codegraph")), false);
  }
});

test("an ancestor status projectPath is refused before init instead of reused", async (t) => {
  const status = `printf '{"initialized":true,"version":"1.6.5","projectPath":"%s","lastIndexed":null}\\n' "/tmp/ancestor-index"`;
  const stub = makeStub(t, { status });
  const worktree = tempWorktree(t);
  const preparation = await withPath(stub.bin, () => prepareCodegraphIndex(worktree));

  assert.ok(preparation.failure !== undefined);
  assert.match(preparation.failure, /ancestor|exact|projectPath|workspace root/i);
  const calls = callsOf(stub);
  assert.equal(calls.some((call) => call.startsWith("init")), false);
  assert.equal(existsSync(join(worktree, ".codegraph")), false);
});

test("a successful preparation reports index builtWithVersion and reindexRecommended", async (t) => {
  const status = `if [ -d .codegraph ]; then
    printf '{"initialized":true,"version":"1.6.5","projectPath":"%s","lastIndexed":"2026-01-01T00:00:00.000Z","fileCount":1,"nodeCount":1,"edgeCount":0,"languages":["typescript"],"pendingChanges":{"added":0,"modified":0,"removed":0},"rebuildInProgress":false,"index":{"builtWithVersion":"1.6.5","state":"complete","reindexRecommended":true,"filesWithParseErrors":0,"filesNeedingReindex":0}}\\n' "$PWD"
  else
    printf '{"initialized":false,"version":"1.6.5","projectPath":"%s","lastIndexed":null}\\n' "$PWD"
  fi`;
  const stub = makeStub(t, { status });
  const worktree = tempWorktree(t);
  const preparation = await withPath(stub.bin, () => prepareCodegraphIndex(worktree));

  assert.equal(preparation.failure, undefined);
  assert.equal(preparation.cliVersion, "1.6.5");
  assert.equal(preparation.builtWithVersion, "1.6.5");
  assert.equal(preparation.reindexRecommended, true);
  assert.deepEqual(callsOf(stub), [
    `status --json ${worktree}`,
    "init -y .",
    `status --json ${worktree}`,
  ]);
});

test("the index preparation refuses a worktree outside the OS temp directory", async () => {
  await assert.rejects(
    prepareCodegraphIndex(FIXTURE_DIR),
    /refusing to touch a path outside the OS temp directory/,
  );
});
