/**
 * CodeGraph provider integration: the real CLI on disposable fixtures only.
 *
 * Pins what ADR-0005 decided for `explore`: JSON subcommands, an explicit
 * project path, status-driven freshness with sync before a query, staleness
 * instead of error for a rebuild, verification of every range against current
 * bytes, honest missing-index/missing-backend results, and no leftover process.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";

import type { EvidenceOutcome } from "../../../contracts/evidence.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import { createCommandRunner, inheritedEnv } from "../../../lib/providers/exec.ts";
import { createCodegraphProvider } from "../../../lib/providers/codegraph.ts";
import { CODEGRAPH_STORE_ENV } from "../../../lib/workspace/codegraph-store.ts";
import { createGitFixture } from "../explore/fixture.ts";
import {
  addWorktree,
  commandAvailable,
  createGitRepo,
  makeEmptyPathDir,
  makeTempDir,
  noProcessesWithin,
  removePath,
  SKIP_CODEGRAPH,
  sha256Text,
  workspaceFor,
  type GitFixture,
  type TempDir,
} from "./support.ts";

const available = await commandAvailable("codegraph");
const skip = available ? false : SKIP_CODEGRAPH;
const isolatedCodegraphStore = mkdtempSync(join(tmpdir(), "pi-ci-cg-store-"));
const previousCodegraphStore = process.env[CODEGRAPH_STORE_ENV];
process.env[CODEGRAPH_STORE_ENV] = isolatedCodegraphStore;

const FORMAT = `export class Format {
  static Price(cents: number): string {
    return (cents / 100).toFixed(2);
  }
}

export function report(cents: number): string {
  const rendered = Format.Price(cents);
  return \`Total: \${rendered}\`;
}
`;

let fixture: TempDir | undefined;
let unindexed: TempDir | undefined;
let repo: GitFixture | undefined;
let worktree: string | undefined;

function contextFor(root: string, readRoots?: readonly string[], deadlineMs = 30_000): RequestContext {
  return {
    workspace: workspaceFor(root),
    sessionId: "session-cg",
    branchId: "branch-cg",
    callId: "call-cg",
    role: "worker",
    modelProfile: "universal",
    authorizedScope: { readRoots: [...(readRoots ?? [root])], allowedTools: ["read"], policyVersion: "it-1" },
    deadlineMs,
    signal: new AbortController().signal,
  };
}

function fixtureRoot(): string {
  assert.ok(fixture !== undefined, "fixture was not created");
  return fixture.root;
}

function itemsOf(outcome: EvidenceOutcome) {
  assert.ok("value" in outcome, JSON.stringify(outcome));
  return outcome.value.items;
}

before(async () => {
  if (!available) {
    return;
  }
  fixture = makeTempDir("pi-ci-cg-");
  fixture.write("src/format.ts", FORMAT);
  fixture.write("src/handlers.ts", `import { report } from "./format";\n\nexport function run(): string {\n  return report(100);\n}\n`);
  unindexed = makeTempDir("pi-ci-cg-unindexed-");
  unindexed.write("src/lonely.ts", "export function lonely(): number {\n  return 1;\n}\n");
});

after(() => {
  if (previousCodegraphStore === undefined) {
    delete process.env[CODEGRAPH_STORE_ENV];
  } else {
    process.env[CODEGRAPH_STORE_ENV] = previousCodegraphStore;
  }
  rmSync(isolatedCodegraphStore, { recursive: true, force: true });
  fixture?.cleanup();
  unindexed?.cleanup();
  repo?.cleanup();
  if (worktree !== undefined) {
    removePath(worktree);
  }
});

test("an unindexed project is reported and never indexed implicitly", { skip }, async () => {
  assert.ok(unindexed !== undefined);
  const provider = createCodegraphProvider();
  const opened = await provider.open(contextFor(unindexed.root));
  assert.equal(opened.status, "missing");

  const outcome = await provider.search(contextFor(unindexed.root), { term: "lonely" });
  assert.equal(outcome.status, "backend-failure");
  assert.ok(outcome.status === "backend-failure");
  assert.equal(outcome.reason, "missing-index");
  assert.equal(existsSync(join(unindexed.root, ".codegraph")), false, "a query must not create an index");
});

test("lazy indexing is explicit and then evidence is verified against current bytes", { skip }, async () => {
  const provider = createCodegraphProvider({ allowLazyIndex: true });
  const opened = await provider.open(contextFor(fixtureRoot()));
  assert.equal(opened.status, "ready");

  const outcome = await provider.search(contextFor(fixtureRoot()), { term: "report" });
  assert.equal(outcome.status, "ok", JSON.stringify(outcome));
  const item = itemsOf(outcome)[0];
  assert.ok(item !== undefined);
  assert.equal(item.kind, "symbol");
  assert.equal(item.refs[0]?.relativePath, "src/format.ts");
  assert.equal(item.refs[0]?.contentHash, sha256Text(FORMAT));
  assert.equal(existsSync(join(fixtureRoot(), ".codegraph")), true);
});

test("a version-bearing status is compatible without a --version spawn", { skip }, async (t) => {
  const fixtureDir = makeTempDir("pi-ci-cg-version-");
  const sandbox = makeTempDir("pi-ci-cg-version-env-");
  t.after(() => {
    fixtureDir.cleanup();
    sandbox.cleanup();
  });
  const root = fixtureDir.root;
  fixtureDir.write("src/format.ts", FORMAT);
  const home = join(sandbox.root, "home");
  const temp = join(sandbox.root, "tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(temp, { recursive: true });
  const base = createCommandRunner({
    baseEnv: {
      ...inheritedEnv(),
      HOME: home,
      TMPDIR: temp,
      DO_NOT_TRACK: "1",
      NO_COLOR: "1",
      LC_ALL: "C",
    },
  });
  const init = await base.run("codegraph", {
    args: ["init", "-y", root],
    cwd: root,
    timeoutMs: 120_000,
  });
  assert.equal(init.exitCode, 0, init.stderr);

  const calls: Array<readonly string[]> = [];
  const runner = {
    run(command: string, request: Parameters<typeof base.run>[1]) {
      calls.push([...request.args]);
      return base.run(command, request);
    },
  };
  const opened = await createCodegraphProvider({ runner }).open(contextFor(root));
  assert.equal(opened.status, "ready", JSON.stringify(opened));
  assert.match(opened.cliVersion ?? "", /^\d+\.\d+\.\d+$/);
  assert.equal(opened.minimumVersion, "1.6.5");
  assert.equal(opened.testedVersion, "1.6.7");
  assert.deepEqual(calls, [["status", "--json", root]]);
});

test("capabilities keep the honest limits of the CLI transport", { skip }, async () => {
  const provider = createCodegraphProvider({ allowLazyIndex: true });
  await provider.open(contextFor(fixtureRoot()));
  const capabilities = provider.capabilities();
  assert.equal(capabilities.consistentSnapshot, false);
  assert.equal(capabilities.cancellation, true);
  assert.ok(capabilities.languages.includes("typescript"));
});

test("an external edit is stale without sync and re-resolved after a sync", { skip }, async () => {
  const root = fixtureRoot();
  const stable = createCodegraphProvider({ allowLazyIndex: true });
  await stable.open(contextFor(root));

  writeFileSync(join(root, "src/format.ts"), "export function shrunk(): void {}\n");
  try {
    const noSync = createCodegraphProvider({ syncBeforeQuery: false });
    const stale = await noSync.search(contextFor(root), { term: "report" });
    assert.equal(stale.status, "stale", JSON.stringify(stale));
    assert.ok(stale.status === "stale");
    assert.equal(stale.stale[0]?.relativePath, "src/format.ts");
    const movedRanges = stale.value.items.filter((item) =>
      item.refs.some((ref) => ref.relativePath === "src/format.ts" && ref.startLine > 1),
    );
    assert.deepEqual(movedRanges, [], "an indexed range that moved is never served");

    const syncing = createCodegraphProvider({ syncBeforeQuery: true });
    const fresh = await syncing.search(contextFor(root), { term: "report" });
    assert.ok(fresh.status === "ok" || fresh.status === "no-matches", JSON.stringify(fresh));
    const stillIndexed = itemsOf(fresh).filter((item) => item.kind === "symbol" && item.name === "report");
    assert.deepEqual(stillIndexed, [], "the synced index no longer contains the removed symbol");
  } finally {
    writeFileSync(join(root, "src/format.ts"), FORMAT);
  }
});

test("a renamed file is flagged stale until the index catches up", { skip }, async () => {
  const root = fixtureRoot();
  const provider = createCodegraphProvider({ allowLazyIndex: true, syncBeforeQuery: false });
  await provider.open(contextFor(root));

  renameSync(join(root, "src/format.ts"), join(root, "src/fmt.ts"));
  try {
    const outcome = await provider.search(contextFor(root), { term: "report" });
    assert.ok(outcome.status === "stale" || outcome.status === "partial", JSON.stringify(outcome));
    const vanished = itemsOf(outcome).filter((item) => item.refs.some((ref) => ref.relativePath === "src/format.ts"));
    assert.deepEqual(vanished, [], "a stale path is not evidence");
  } finally {
    renameSync(join(root, "src/fmt.ts"), join(root, "src/format.ts"));
  }
});

test("two worktrees with the same relative path return only their own symbols", { skip }, async () => {
  repo = await createGitRepo("pi-ci-cg-repo-");
  worktree = await addWorktree(repo, "cg-alpha");
  const primary = repo.root;
  const secondary = worktree;

  for (const [root, source] of [
    [primary, `export function primaryOnly(): number {\n  return 1;\n}\n`],
    [secondary, `export function secondaryOnly(): number {\n  return 2;\n}\n`],
  ] as const) {
    mkdirSync(dirname(join(root, "src/format.ts")), { recursive: true });
    writeFileSync(join(root, "src/format.ts"), source);
  }

  const primaryProvider = createCodegraphProvider({ allowLazyIndex: true });
  const secondaryProvider = createCodegraphProvider({ allowLazyIndex: true });
  assert.equal((await primaryProvider.open(contextFor(primary))).status, "ready");
  assert.equal((await secondaryProvider.open(contextFor(secondary))).status, "ready");

  const [primaryOutcome, secondaryOutcome] = await Promise.all([
    primaryProvider.search(contextFor(primary), { term: "primaryOnly" }),
    secondaryProvider.search(contextFor(secondary), { term: "secondaryOnly" }),
  ]);

  const primaryItems = itemsOf(primaryOutcome);
  const secondaryItems = itemsOf(secondaryOutcome);
  assert.equal(primaryItems.length, 1);
  assert.equal(secondaryItems.length, 1);
  assert.equal(primaryItems[0]?.refs[0]?.contentHash, sha256Text(readFileSync(join(primary, "src/format.ts"), "utf8")));
  assert.equal(secondaryItems[0]?.refs[0]?.contentHash, sha256Text(readFileSync(join(secondary, "src/format.ts"), "utf8")));
  assert.notEqual(primaryItems[0]?.refs[0]?.contentHash, secondaryItems[0]?.refs[0]?.contentHash);

  const crossPrimary = await primaryProvider.search(contextFor(primary), { term: "secondaryOnly" });
  const crossSecondary = await secondaryProvider.search(contextFor(secondary), { term: "primaryOnly" });
  assert.deepEqual(itemsOf(crossPrimary), []);
  assert.deepEqual(itemsOf(crossSecondary), []);
});

test("results outside the authorized read roots are refused, not fabricated", { skip }, async () => {
  const root = fixtureRoot();
  const provider = createCodegraphProvider({ allowLazyIndex: true });
  await provider.open(contextFor(root, [join(root, "docs")]));

  const outcome = await provider.search(contextFor(root, [join(root, "docs")]), { term: "report" });
  assert.ok(outcome.status === "partial" || outcome.status === "no-matches", JSON.stringify(outcome));
  assert.deepEqual(itemsOf(outcome), []);
});

test("an absent backend is unavailable through an empty PATH", { skip }, async () => {
  const emptyPath = makeEmptyPathDir();
  try {
    const provider = createCodegraphProvider({
      runner: createCommandRunner({ baseEnv: { PATH: emptyPath.root } }),
    });
    const opened = await provider.open(contextFor(fixtureRoot()));
    assert.equal(opened.status, "unavailable");

    const outcome = await provider.search(contextFor(fixtureRoot()), { term: "report" });
    assert.equal(outcome.status, "backend-failure");
    assert.ok(outcome.status === "backend-failure");
    assert.equal(outcome.reason, "missing-backend");
  } finally {
    emptyPath.cleanup();
  }
});

test("one logical request reuses one warm status probe across the real CLI provider chain", { skip }, async (t) => {
  const fixtureDir = makeTempDir("pi-ci-cg-chain-");
  const sandbox = makeTempDir("pi-ci-cg-chain-env-");
  t.after(() => {
    fixtureDir.cleanup();
    sandbox.cleanup();
  });
  const root = fixtureDir.root;
  fixtureDir.write("src/format.ts", FORMAT);
  fixtureDir.write("src/handlers.ts", `import { report } from "./format";\n\nexport function run(): string {\n  return report(100);\n}\n`);
  const home = join(sandbox.root, "home");
  const temp = join(sandbox.root, "tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(temp, { recursive: true });
  const base = createCommandRunner({
    baseEnv: {
      ...inheritedEnv(),
      HOME: home,
      TMPDIR: temp,
      DO_NOT_TRACK: "1",
      NO_COLOR: "1",
      LC_ALL: "C",
    },
  });
  const init = await base.run("codegraph", {
    args: ["init", "-y", root],
    cwd: root,
    timeoutMs: 120_000,
  });
  assert.equal(init.exitCode, 0, init.stderr);

  const calls: Array<string | undefined> = [];
  const runner = {
    run(command: string, request: Parameters<typeof base.run>[1]) {
      calls.push(request.args[0]);
      return base.run(command, request);
    },
  };
  const provider = createCodegraphProvider({ runner });
  const context = contextFor(root);
  const opened = await provider.open(context);
  assert.equal(opened.status, "ready", JSON.stringify(opened));
  const search = await provider.search(context, { term: "report", limit: 5 });
  assert.equal(search.status, "ok", JSON.stringify(search));
  assert.ok(itemsOf(search).some((item) => item.kind === "symbol" && item.name === "report"));
  const relationships = await provider.relationships(context, { direction: "callers", symbol: "report" });
  assert.ok(
    relationships.status === "ok" || relationships.status === "partial",
    JSON.stringify(relationships),
  );
  const impact = await provider.impact(context, { symbol: "report", depth: 2 });
  assert.equal(impact.status, "partial", JSON.stringify(impact));

  assert.deepEqual(calls, ["status", "query", "callers", "impact"]);
  assert.equal(calls.filter((verb) => verb === "status").length, 1);
});

function exactRefreshHit(outcome: EvidenceOutcome): boolean {
  if (!("value" in outcome)) return false;
  return outcome.value.items.some(
    (item) =>
      item.kind === "symbol" &&
      item.name === "refreshSession" &&
      item.refs[0]?.relativePath === "src/session.ts",
  );
}

test("real same-line symbol rename between open and search is not verified as the old symbol", { skip }, async (t) => {
  const fx = await createGitFixture();
  t.after(() => fx.cleanup());
  await fx.index();
  const a = createCodegraphProvider();
  const b = createCodegraphProvider();
  const c = contextFor(fx.root, undefined, 30_000);
  assert.equal((await a.open(c)).status, "ready");
  assert.equal((await b.open(c)).status, "ready");
  const before = fx.read("src/session.ts");
  const after = before.replace("function refreshSession", "function alteredSession");
  assert.notEqual(before, after);
  assert.equal(before.length, after.length);
  fx.write("src/session.ts", after);
  const candidate = await b.search(c, { term: "refreshSession", limit: 5 });
  const baseline = await a.search(c, { term: "refreshSession", limit: 5 });
  assert.equal(exactRefreshHit(baseline), false);
  assert.equal(exactRefreshHit(candidate), false);
});

test("real replacement of local .codegraph directory cannot reuse ready", { skip }, async (t) => {
  const fx = await createGitFixture();
  t.after(() => fx.cleanup());
  await fx.index();
  const a = createCodegraphProvider();
  const b = createCodegraphProvider();
  const c = contextFor(fx.root, undefined, 30_000);
  assert.equal((await a.open(c)).status, "ready");
  assert.equal((await b.open(c)).status, "ready");
  renameSync(join(fx.root, ".codegraph"), join(fx.root, "saved-index"));
  mkdirSync(join(fx.root, ".codegraph"));
  const [actual, expected] = await Promise.all([b.open(c), a.open(c)]);
  assert.notEqual(expected.status, "ready");
  assert.equal(actual.status, expected.status);
});

test("a deadline kills the child and leaves no process", { skip }, async () => {
  const provider = createCodegraphProvider({ allowLazyIndex: true });
  const outcome = await provider.status(contextFor(fixtureRoot(), undefined, 1));
  assert.equal(outcome.status, "timeout");

  const leftovers = await noProcessesWithin(fixtureRoot(), 2_000);
  assert.deepEqual(leftovers, [], `timeout left processes behind: ${leftovers.join(" | ")}`);
});

test("an aborted call cancels and leaves no process", { skip }, async () => {
  const provider = createCodegraphProvider({ allowLazyIndex: true });
  const controller = new AbortController();
  controller.abort();
  const base = contextFor(fixtureRoot());
  const outcome = await provider.search({ ...base, signal: controller.signal }, { term: "report" });
  assert.equal(outcome.status, "cancelled");

  const leftovers = await noProcessesWithin(fixtureRoot(), 2_000);
  assert.deepEqual(leftovers, [], `cancellation left processes behind: ${leftovers.join(" | ")}`);
});

test("two concurrent queries against one checkout both answer correctly", { skip }, async () => {
  const provider = createCodegraphProvider({ allowLazyIndex: true });
  await provider.open(contextFor(fixtureRoot()));

  const [report, run] = await Promise.all([
    provider.search(contextFor(fixtureRoot()), { term: "report" }),
    provider.search(contextFor(fixtureRoot()), { term: "run" }),
  ]);
  assert.equal(report.status, "ok");
  assert.equal(run.status, "ok");
  assert.notEqual(itemsOf(report)[0]?.refs[0]?.relativePath, undefined);
  assert.notEqual(itemsOf(run)[0]?.refs[0]?.relativePath, undefined);
});
