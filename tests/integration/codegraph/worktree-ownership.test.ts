/**
 * Linked-worktree index ownership (S1/S2) against the real CodeGraph CLI.
 *
 * A sibling or nested linked worktree must never inherit the main checkout's
 * ancestor `.codegraph`. Before initialization it reports uninitialized at its
 * own root; lazy initialization creates its own managed index under the central
 * store and serves only that worktree's symbols and file bytes.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { after, test } from "node:test";

import type { RequestContext } from "../../../contracts/workspace.ts";
import { createCodegraphProvider } from "../../../lib/providers/codegraph.ts";
import { createCommandRunner } from "../../../lib/providers/exec.ts";
import {
  CODEGRAPH_STORE_ENV,
  readCodegraphIndexMetadata,
} from "../../../lib/workspace/codegraph-store.ts";
import { resolveWorkspaceIdentity } from "../../../lib/workspace/identity.ts";
import {
  assertTempPath,
  codegraphAvailable,
  parseJson,
  SKIP_REASON,
  type StatusPayload,
} from "./support.ts";

const available = await codegraphAvailable();
const skip = available ? false : SKIP_REASON;

const isolatedStoreRoot = mkdtempSync(join(tmpdir(), "pi-cg-worktree-store-"));
const previousStore = process.env[CODEGRAPH_STORE_ENV];
process.env[CODEGRAPH_STORE_ENV] = isolatedStoreRoot;

const MAIN_SOURCE = `export function mainOnlyA(): string {
  return "main";
}
`;

const WORKTREE_SOURCE = `export function worktreeOnlyB(): string {
  return "worktree";
}
`;

interface CommandOutcome {
  readonly code: number;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

async function run(command: string, args: readonly string[], cwd: string): Promise<CommandOutcome> {
  assertTempPath(cwd);
  return await new Promise<CommandOutcome>((resolvePromise) => {
    const started = Date.now();
    execFile(command, [...args], { cwd, encoding: "utf8", timeout: 120_000 }, (error, stdout, stderr) => {
      resolvePromise({
        code: error === null ? 0 : typeof error.code === "number" ? error.code : -1,
        signal: error === null ? null : null,
        stdout,
        stderr,
        durationMs: Date.now() - started,
      });
    });
  });
}

async function git(args: readonly string[], cwd: string): Promise<void> {
  const outcome = await run("git", args, cwd);
  assert.equal(outcome.code, 0, `git ${args.join(" ")} failed: ${outcome.stderr}`);
}

async function createMainRepo(prefix: string): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/feature.ts"), MAIN_SOURCE);
  writeFileSync(join(root, ".gitignore"), ".worktrees/\n");
  writeFileSync(join(root, "package.json"), `{ "name": "${prefix.replace(/[^a-z0-9-]/gi, "")}", "private": true, "type": "module" }\n`);
  await git(["init", "-q"], root);
  await git(["add", "-A"], root);
  await git(
    ["-c", "user.email=fixture@example.test", "-c", "user.name=Fixture", "commit", "-q", "-m", "initial"],
    root,
  );
  return root;
}

async function contextFor(root: string): Promise<RequestContext> {
  const resolution = await resolveWorkspaceIdentity({ cwd: root, runner: createCommandRunner() });
  assert.equal(resolution.status, "resolved", JSON.stringify(resolution));
  assert.ok(resolution.status === "resolved");
  const workspace = resolution.workspace;
  return {
    workspace,
    sessionId: "session-worktree",
    branchId: "branch-worktree",
    callId: "call-worktree",
    role: "worker",
    modelProfile: "universal",
    authorizedScope: { readRoots: [workspace.root], allowedTools: ["read"], policyVersion: "it-worktree" },
    deadlineMs: 60_000,
    signal: new AbortController().signal,
  };
}

function indexTreeHash(indexDir: string): string {
  const entries = readdirSync(indexDir)
    .sort()
    .filter((entry) => lstatSync(join(indexDir, entry)).isFile())
    .map((entry) => [entry, createHash("sha256").update(readFileSync(join(indexDir, entry))).digest("hex")]);
  return JSON.stringify(entries);
}

function itemNames(outcome: { status: string; value?: unknown }): string[] {
  const value = outcome.value as { items?: readonly Record<string, unknown>[] } | undefined;
  return (value?.items ?? []).map((item) => (typeof item["name"] === "string" ? item["name"] : ""));
}

after(() => {
  if (previousStore === undefined) {
    delete process.env[CODEGRAPH_STORE_ENV];
  } else {
    process.env[CODEGRAPH_STORE_ENV] = previousStore;
  }
  rmSync(isolatedStoreRoot, { recursive: true, force: true });
});

test("a nested worktree never serves the main checkout's ancestor index before initialization", { skip }, async () => {
  const repoRoot = await createMainRepo("pi-cg-nested-repo-");
  try {
    const indexed = await run("codegraph", ["init", "-y", repoRoot], repoRoot);
    assert.equal(indexed.code, 0, indexed.stderr);

    const nestedParent = join(repoRoot, ".worktrees");
    mkdirSync(nestedParent, { recursive: true });
    const nested = join(nestedParent, "nested");
    await git(["worktree", "add", "-q", "-b", "nested-feature", nested], repoRoot);
    writeFileSync(join(nested, "src/feature.ts"), WORKTREE_SOURCE);

    // Precondition: the CLI's own upward walk would resolve the main index for this nested path.
    const rawStatus = await run("codegraph", ["status", "--json", nested], nested);
    assert.equal(rawStatus.code, 0, rawStatus.stderr);
    assert.equal(parseJson<StatusPayload>(rawStatus, "raw nested status").projectPath, repoRoot);

    const nestedContext = await contextFor(nested);
    const nonLazy = createCodegraphProvider({ syncBeforeQuery: false });
    const openedMissing = await nonLazy.open(nestedContext);
    assert.equal(openedMissing.status, "missing", JSON.stringify(openedMissing));
    assert.match(openedMissing.detail, /not initialized|workspace root|ancestor/i);

    const statusMissing = await nonLazy.status(nestedContext);
    assert.equal(statusMissing.status, "ok");
    assert.ok(statusMissing.status === "ok");
    assert.equal(statusMissing.value.initialized, false, "the main index is not this worktree's index");
    assert.equal(statusMissing.value.root, realpathSync(nested));

    const beforeInit = await nonLazy.search(nestedContext, { term: "mainOnlyA" });
    assert.equal(beforeInit.status, "backend-failure");
    assert.ok(beforeInit.status === "backend-failure");
    assert.equal(beforeInit.reason, "missing-index");
    assert.equal(existsSync(join(nested, ".codegraph")), false, "a read must not create the index");

    const lazy = createCodegraphProvider({ allowLazyIndex: true });
    const opened = await lazy.open(nestedContext);
    assert.equal(opened.status, "ready", JSON.stringify(opened));
    if (opened.status === "ready") {
      assert.equal(opened.index.root, realpathSync(nested));
    }

    const link = join(nested, ".codegraph");
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    const target = realpathSync(link);
    assert.ok(target.startsWith(realpathSync(isolatedStoreRoot)), `expected managed target, got ${target}`);
    assert.notEqual(target, realpathSync(join(repoRoot, ".codegraph")));
    assert.equal(lstatSync(join(repoRoot, ".codegraph")).isDirectory(), true, "the main index stays local");
    const metadata = await readCodegraphIndexMetadata(target);
    assert.ok(metadata);
    assert.equal(metadata.worktreeRoot, realpathSync(nested));
    assert.equal(metadata.gitCommonDir, realpathSync(join(repoRoot, ".git")));

    const mainQuery = await lazy.search(nestedContext, { term: "mainOnlyA" });
    assert.ok(mainQuery.status === "no-matches" || mainQuery.status === "ok", JSON.stringify(mainQuery));
    assert.deepEqual(itemNames(mainQuery), [], "the main checkout's symbol is never served here");

    const own = await lazy.search(nestedContext, { term: "worktreeOnlyB" });
    assert.equal(own.status, "ok", JSON.stringify(own));
    assert.ok(own.status === "ok");
    assert.equal(own.value.items.length, 1);
    assert.equal(own.value.items[0]?.refs[0]?.relativePath, "src/feature.ts");
    assert.equal(own.value.items[0]?.refs[0]?.workspaceId, nestedContext.workspace.id);

    const mainContext = await contextFor(repoRoot);
    const main = await lazy.search(mainContext, { term: "mainOnlyA" });
    assert.equal(main.status, "ok", JSON.stringify(main));
    assert.ok(main.status === "ok");
    assert.equal(itemNames(main)[0], "mainOnlyA");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("a sibling worktree gets its own managed index and never reads main's symbols", { skip }, async () => {
  const repoRoot = await createMainRepo("pi-cg-sibling-repo-");
  const siblingParent = mkdtempSync(join(tmpdir(), "pi-cg-sibling-parent-"));
  try {
    const sibling = join(siblingParent, basename(repoRoot));
    await git(["worktree", "add", "-q", "-b", "sibling-feature", sibling], repoRoot);
    writeFileSync(join(sibling, "src/feature.ts"), WORKTREE_SOURCE);

    const mainContext = await contextFor(repoRoot);
    const siblingContext = await contextFor(sibling);
    const lazy = createCodegraphProvider({ allowLazyIndex: true });
    assert.equal((await lazy.open(mainContext)).status, "ready");

    const nonLazy = createCodegraphProvider({ syncBeforeQuery: false });
    const before = await nonLazy.search(siblingContext, { term: "mainOnlyA" });
    assert.equal(before.status, "backend-failure");
    assert.ok(before.status === "backend-failure");
    assert.equal(before.reason, "missing-index");
    assert.equal(existsSync(join(sibling, ".codegraph")), false);

    assert.equal((await lazy.open(siblingContext)).status, "ready");
    const mainTarget = realpathSync(join(repoRoot, ".codegraph"));
    const siblingTarget = realpathSync(join(sibling, ".codegraph"));
    assert.notEqual(mainTarget, siblingTarget, "divergent worktrees never share one managed DB");
    assert.ok(lstatSync(join(repoRoot, ".codegraph")).isSymbolicLink());
    assert.ok(lstatSync(join(sibling, ".codegraph")).isSymbolicLink());
    assert.ok(readlinkSync(join(sibling, ".codegraph")).startsWith(realpathSync(isolatedStoreRoot)));

    const cross = await lazy.search(siblingContext, { term: "mainOnlyA" });
    assert.ok(cross.status === "no-matches" || cross.status === "ok", JSON.stringify(cross));
    assert.deepEqual(itemNames(cross), []);

    const own = await lazy.search(siblingContext, { term: "worktreeOnlyB" });
    assert.equal(own.status, "ok", JSON.stringify(own));
    assert.ok(own.status === "ok");
    assert.equal(own.value.items.length, 1);
    assert.equal(own.value.items[0]?.refs[0]?.relativePath, "src/feature.ts");
    const source = readFileSync(join(sibling, "src/feature.ts"), "utf8");
    assert.match(source, /worktreeOnlyB/);
    assert.equal(
      own.value.items[0]?.refs[0]?.contentHash,
      createHash("sha256").update(source).digest("hex"),
    );
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
    rmSync(siblingParent, { recursive: true, force: true });
  }
});

for (const kind of ["local", "managed"] as const) {
  test(`real CLI provider refuses a foreign ${kind} index linked under the requested root`, { skip }, async () => {
    const base = mkdtempSync(join(tmpdir(), `pi-cg-foreign-${kind}-`));
    try {
      const a = join(base, "a");
      const b = join(base, "b");
      for (const root of [a, b]) {
        mkdirSync(join(root, "src"), { recursive: true });
        await git(["init", "-q"], root);
      }
      writeFileSync(join(a, "src/x.ts"), "export function foreignOnly(): number {\n  return 1;\n}\n");
      writeFileSync(join(b, "src/x.ts"), "export function localOnly(): number {\n  return 2;\n}\n");
      if (kind === "local") {
        const init = await run("codegraph", ["init", "-y", a], a);
        assert.equal(init.code, 0, init.stderr);
      } else {
        const provider = createCodegraphProvider({ allowLazyIndex: true, syncBeforeQuery: false });
        const opened = await provider.open(await contextFor(a));
        assert.equal(opened.status, "ready", JSON.stringify(opened));
        assert.equal(lstatSync(join(a, ".codegraph")).isSymbolicLink(), true);
      }
      symlinkSync(join(a, ".codegraph"), join(b, ".codegraph"), "dir");
      const raw = await run("codegraph", ["status", "--json", b], b);
      assert.equal(raw.code, 0, raw.stderr);
      const rawStatus = parseJson<StatusPayload>(raw, "foreign exact-root status");
      assert.equal(rawStatus.projectPath, b, "the CLI claims the requested root even with a foreign DB");
      assert.equal(rawStatus.initialized, true);

      const indexDir = realpathSync(join(a, ".codegraph"));
      const before = indexTreeHash(indexDir);
      const linkBefore = readlinkSync(join(b, ".codegraph"));
      const provider = createCodegraphProvider({ allowLazyIndex: true, syncBeforeQuery: false });
      const context = await contextFor(b);
      const read = await provider.search(context, { term: "foreignOnly" });
      assert.ok(!["ok", "partial", "stale"].includes(read.status), JSON.stringify(read));
      const sync = await provider.synchronize(context);
      assert.notEqual(sync.status, "ok", JSON.stringify(sync));
      assert.equal(indexTreeHash(indexDir), before, "the foreign index bytes stay unchanged");
      assert.equal(readlinkSync(join(b, ".codegraph")), linkBefore, "no init/sync replaces the foreign link");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
}
