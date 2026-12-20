/**
 * CodeGraph CLI provider (ADR-0005).
 *
 * The provider speaks JSON subcommands only, syncs before a query when
 * `status --json` reports work, treats "rebuild in progress" as staleness
 * rather than an error, validates every payload before use, and verifies every
 * returned range against current bytes before publishing a SourceRef.
 */

import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  commandResult,
  contextFor as unitContextFor,
  makeTempTree,
  record,
  scriptedRunner,
  sha256Hex,
  type ContextOptions,
  type ScriptedRunner,
} from "../workspace/support.ts";
import type { WorkspaceLeaseRepository } from "../../../contracts/ports.ts";
import { createCodegraphProvider } from "../../../lib/providers/codegraph.ts";
import {
  CODEGRAPH_STORE_ENV,
  acquireCodegraphIndexLock,
  bindManagedCodegraphIndex,
  garbageCollectCodegraphIndexes,
  readCodegraphIndexMetadata,
  writeCodegraphIndexMetadata,
} from "../../../lib/workspace/codegraph-store.ts";

const providerStoreRoot = mkdtempSync(join(tmpdir(), "pi-cg-provider-store-"));
const previousProviderStore = process.env[CODEGRAPH_STORE_ENV];
process.env[CODEGRAPH_STORE_ENV] = providerStoreRoot;
after(() => {
  if (previousProviderStore === undefined) {
    delete process.env[CODEGRAPH_STORE_ENV];
  } else {
    process.env[CODEGRAPH_STORE_ENV] = previousProviderStore;
  }
  rmSync(providerStoreRoot, { recursive: true, force: true });
});

let statusProjectPath = "/tmp/project";
function contextFor(root: string, options: ContextOptions = {}) {
  statusProjectPath = root;
  const indexPath = join(root, ".codegraph");
  let entry;
  try {
    entry = lstatSync(indexPath);
  } catch {
    entry = undefined;
  }
  if (entry === undefined) {
    mkdirSync(indexPath, { recursive: true });
  }
  return unitContextFor(root, options);
}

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

const REPORT_NODE = {
  id: "function:report",
  kind: "function",
  name: "report",
  qualifiedName: "report",
  filePath: "src/format.ts",
  language: "typescript",
  startLine: 7,
  endLine: 10,
  startColumn: 1,
  endColumn: 2,
  signature: "(cents: number): string",
  isExported: true,
};

const PRICE_DEFINITION = {
  id: "method:Format.Price",
  name: "Price",
  kind: "method",
  filePath: "src/format.ts",
  startLine: 2,
  qualifiedName: "Format.Price",
  language: "typescript",
};

interface StatusInit {
  initialized?: boolean;
  pending?: { added: number; modified: number; removed: number };
  rebuildInProgress?: boolean;
  state?: string;
  languages?: string[];
  reindexRecommended?: boolean;
  parseErrors?: number;
}

function statusPayload(init: StatusInit = {}, projectPath: string | null = statusProjectPath): string {
  return JSON.stringify({
    initialized: init.initialized ?? true,
    version: "1.6.5",
    ...(projectPath === null ? {} : { projectPath }),
    lastIndexed: "2026-01-01T00:00:00.000Z",
    fileCount: 1,
    nodeCount: 2,
    edgeCount: 1,
    languages: init.languages ?? ["typescript"],
    pendingChanges: init.pending ?? { added: 0, modified: 0, removed: 0 },
    rebuildInProgress: init.rebuildInProgress ?? false,
    index: {
      builtWithVersion: "1.6.5",
      state: init.state ?? "complete",
      reindexRecommended: init.reindexRecommended ?? false,
      filesWithParseErrors: init.parseErrors ?? 0,
      filesNeedingReindex: 0,
    },
  });
}

function queryPayload(nodes: readonly Record<string, unknown>[]): string {
  return JSON.stringify(nodes.map((node) => ({ node, score: 1 })));
}

function relationPayload(direction: "callers" | "callees"): string {
  const entry = {
    id: "function:report",
    name: "report",
    kind: "function",
    filePath: "src/format.ts",
    startLine: 7,
    relationships: ["calls"],
    lines: [8],
    recursive: false,
  };
  return JSON.stringify({
    symbol: "Format.Price",
    targets: [PRICE_DEFINITION],
    ambiguous: false,
    aggregation: "definition",
    filteredOut: false,
    definitions: [
      {
        definition: PRICE_DEFINITION,
        roots: ["method:Format.Price"],
        [direction]: [entry],
        edges: [
          {
            source: direction === "callers" ? "function:report" : "method:Format.Price",
            target: direction === "callers" ? "method:Format.Price" : "function:report",
            kind: "calls",
            metadata: { confidence: 1, resolvedBy: "qualified-name", refName: "Format.Price" },
            line: 8,
            column: 20,
          },
        ],
        total: 1,
        limit: 10,
        truncated: false,
      },
    ],
    total: 1,
    limit: 10,
    truncated: false,
  });
}

function impactPayload(): string {
  return JSON.stringify({
    symbol: "Format.Price",
    depth: 2,
    targets: [PRICE_DEFINITION],
    ambiguous: false,
    definitions: [
      {
        definition: PRICE_DEFINITION,
        roots: ["method:Format.Price"],
        nodeCount: 2,
        edgeCount: 1,
        affected: [{ id: "function:report", name: "report", kind: "function", filePath: "src/format.ts", startLine: 7 }],
        edges: [{ source: "method:Format.Price", target: "function:report", kind: "calls", line: 8, column: 20 }],
      },
    ],
    nodeCount: 2,
    edgeCount: 1,
    affected: [{ id: "function:report", name: "report", kind: "function", filePath: "src/format.ts", startLine: 7 }],
    truncated: false,
  });
}

type Verb = "status" | "query" | "callers" | "callees" | "impact" | "sync" | "init" | "index";

/** Answers each CLI verb from a mutable table and records the exact calls. */
function cliRunner(answers: Partial<Record<Verb, () => ReturnType<typeof commandResult>>>): ScriptedRunner {
  return scriptedRunner((_command, request) => {
    const [verb] = request.args;
    const answer = verb === undefined ? undefined : answers[verb as Verb];
    if (answer === undefined) {
      throw new Error(`unexpected codegraph call: ${request.args.join(" ")}`);
    }
    return answer();
  });
}

function verbOf(runner: ScriptedRunner, index: number): string | undefined {
  return runner.calls[index]?.request.args[0];
}

test("capabilities are honest about the transport", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const provider = createCodegraphProvider({
      runner: cliRunner({ status: () => commandResult({ stdout: statusPayload() }) }),
    });

    assert.deepEqual(provider.capabilities(), {
      search: true,
      inspect: true,
      relationships: true,
      impact: true,
      sync: true,
      consistentSnapshot: false,
      cancellation: true,
      languages: [],
    });

    await provider.open(contextFor(tree.root));
    assert.deepEqual(provider.capabilities().languages, ["typescript"]);
  } finally {
    tree.cleanup();
  }
});

test("open classifies a ready index with one status call and never initializes", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const runner = cliRunner({ status: () => commandResult({ stdout: statusPayload() }) });
    const provider = createCodegraphProvider({ runner });
    const opened = await provider.open(contextFor(tree.root));

    assert.equal(opened.status, "ready");
    assert.ok(opened.status === "ready");
    assert.equal(opened.index.state, "ready");
    assert.equal(opened.index.counts?.files, 1);
    assert.deepEqual(opened.index.languages, ["typescript"]);
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status"]);
    assert.deepEqual(runner.calls[0]?.request.args, ["status", "--json", tree.root]);
    assert.equal(runner.calls[0]?.request.cwd, tree.root);
    assert.equal(runner.calls[0]?.command, "codegraph");
  } finally {
    tree.cleanup();
  }
});

test("open reports dirty, degraded and missing indexes distinctly", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const dirty = createCodegraphProvider({
      runner: cliRunner({ status: () => commandResult({ stdout: statusPayload({ pending: { added: 0, modified: 1, removed: 0 } }) }) }),
    });
    assert.equal((await dirty.open(contextFor(tree.root))).status, "dirty");

    const rebuilding = createCodegraphProvider({
      runner: cliRunner({ status: () => commandResult({ stdout: statusPayload({ rebuildInProgress: true, state: "indexing" }) }) }),
    });
    const degraded = await rebuilding.open(contextFor(tree.root));
    assert.equal(degraded.status, "degraded");
    assert.ok(degraded.status === "degraded");
    assert.match(degraded.detail, /rebuild|indexing/);

    const missingRunner = cliRunner({ status: () => commandResult({ stdout: statusPayload({ initialized: false }) }) });
    const missing = createCodegraphProvider({ runner: missingRunner });
    const missingOpen = await missing.open(contextFor(tree.root));
    assert.equal(missingOpen.status, "missing");
    assert.deepEqual(missingRunner.calls.map((call) => call.request.args[0]), ["status"], "open must never index on its own");
  } finally {
    tree.cleanup();
  }
});

test("an absent binary is unavailable and an unparseable status is failed", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const absent = createCodegraphProvider({
      runner: cliRunner({ status: () => commandResult({ exitCode: null, spawnErrorCode: "ENOENT" }) }),
    });
    const unavailable = await absent.open(contextFor(tree.root));
    assert.equal(unavailable.status, "unavailable");
    assert.ok(unavailable.status === "unavailable");
    assert.match(unavailable.detail, /codegraph/);

    const garbage = createCodegraphProvider({
      runner: cliRunner({ status: () => commandResult({ stdout: "not json at all" }) }),
    });
    const failed = await garbage.open(contextFor(tree.root));
    assert.equal(failed.status, "failed");
    assert.ok(failed.status === "failed");
    assert.match(failed.detail, /invalid/i);
  } finally {
    tree.cleanup();
  }
});

test("lazy indexing only happens when the option allows it", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    let initialized = false;
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized }) }),
      init: () => {
        initialized = true;
        return commandResult({ stdout: "" });
      },
    });
    const provider = createCodegraphProvider({ runner, allowLazyIndex: true });
    const opened = await provider.open(contextFor(tree.root));

    assert.equal(opened.status, "ready");
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status", "init", "status"]);
    assert.deepEqual(runner.calls[1]?.request.args, ["init", "-y", tree.root]);
  } finally {
    tree.cleanup();
  }
});

test("search verifies every returned range against current bytes", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload() }),
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({ runner });
    const outcome = await provider.search(contextFor(tree.root), { term: "report", limit: 5 });

    assert.equal(outcome.status, "ok");
    assert.ok(outcome.status === "ok");
    assert.equal(outcome.value.items.length, 1);
    const item = record(outcome.value.items[0]);
    assert.equal(item["kind"], "symbol");
    assert.equal(item["name"], "report");
    assert.equal(item["symbolKind"], "function");
    assert.equal(item["freshness"], "current");
    const refs = item["refs"] as Array<Record<string, unknown>>;
    assert.equal(refs[0]?.["relativePath"], "src/format.ts");
    assert.equal(refs[0]?.["startLine"], 7);
    assert.equal(refs[0]?.["endLine"], 10);
    assert.equal(refs[0]?.["contentHash"], sha256Hex(FORMAT));
    assert.equal(outcome.value.completeness, "complete-within-scope");

    assert.deepEqual(runner.calls[1]?.request.args, ["query", "report", "-j", "-l", "5", "-p", tree.root]);
    assert.equal(runner.calls[1]?.request.cwd, tree.root);
  } finally {
    tree.cleanup();
  }
});

test("a file node ending one line past the last line is verified as the whole file, nothing looser", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const lines = FORMAT.split("\n").length - 1;
    const fileNode = (endLine: number, kind = "file") => ({
      id: `${kind}:format`,
      kind,
      name: "format.ts",
      qualifiedName: "format.ts",
      filePath: "src/format.ts",
      language: "typescript",
      startLine: 1,
      endLine,
      startColumn: 1,
      endColumn: 1,
      isExported: false,
    });
    const search = async (node: Record<string, unknown>) =>
      createCodegraphProvider({
        runner: cliRunner({
          status: () => commandResult({ stdout: statusPayload() }),
          query: () => commandResult({ stdout: queryPayload([node]) }),
        }),
      }).search(contextFor(tree.root), { term: "format", limit: 5 });

    // Codegraph 1.6.5 counts the empty line after the final newline for file nodes.
    const quirk = await search(fileNode(lines + 1));
    assert.equal(quirk.status, "ok");
    assert.ok(quirk.status === "ok");
    const refs = record(quirk.value.items[0])["refs"] as Array<Record<string, unknown>>;
    assert.equal(refs[0]?.["startLine"], 1);
    assert.equal(refs[0]?.["endLine"], lines);

    const further = await search(fileNode(lines + 2));
    assert.equal(further.status, "stale", "two lines past the end is a real mismatch");

    const symbol = await search(fileNode(lines + 1, "function"));
    assert.equal(symbol.status, "stale", "only file nodes get the one-line allowance");
  } finally {
    tree.cleanup();
  }
});

test("a symbol whose file changed is stale and never serves the old range", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", "export function shrink(): void {}\n");
    const provider = createCodegraphProvider({
      runner: cliRunner({
        status: () => commandResult({ stdout: statusPayload() }),
        query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
      }),
    });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });

    assert.equal(outcome.status, "stale");
    assert.ok(outcome.status === "stale");
    assert.deepEqual(outcome.value.items, []);
    assert.equal(outcome.stale.length, 1);
    assert.equal(outcome.stale[0]?.relativePath, "src/format.ts");
    assert.equal(outcome.stale[0]?.reason, "range-out-of-bounds");
  } finally {
    tree.cleanup();
  }
});

test("an empty answer is no-matches, not an error", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const provider = createCodegraphProvider({
      runner: cliRunner({
        status: () => commandResult({ stdout: statusPayload() }),
        query: () => commandResult({ stdout: "[]" }),
      }),
    });
    const outcome = await provider.search(contextFor(tree.root), { term: "absent" });
    assert.equal(outcome.status, "no-matches");
    assert.ok(outcome.status === "no-matches");
    assert.deepEqual(outcome.value.items, []);
  } finally {
    tree.cleanup();
  }
});

test("an uninitialized index is a typed missing-index, not an empty result", async () => {
  const tree = makeTempTree();
  try {
    const runner = cliRunner({ status: () => commandResult({ stdout: statusPayload({ initialized: false }) }) });
    const provider = createCodegraphProvider({ runner });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });

    assert.equal(outcome.status, "backend-failure");
    assert.ok(outcome.status === "backend-failure");
    assert.equal(outcome.reason, "missing-index");
    assert.match(outcome.detail, /not initialized/);
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status"]);
  } finally {
    tree.cleanup();
  }
});

test("a reindex-recommended index is rebuilt before the query without leaving a backup", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    contextFor(tree.root);
    writeFileSync(join(tree.root, ".codegraph", "codegraph.db"), "old-index");
    let statusCalls = 0;
    const runner = cliRunner({
      status: () => {
        statusCalls += 1;
        return commandResult({ stdout: statusPayload({ reindexRecommended: statusCalls === 1 }) });
      },
      index: () => commandResult({ stdout: "" }),
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({ runner });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });

    assert.equal(outcome.status, "ok");
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status", "index", "status", "query"]);
    assert.deepEqual(runner.calls[1]?.request.args, ["index", "-q"]);
    assert.equal(
      readdirSync(join(tree.root, ".codegraph")).some((name) => name.startsWith("rebuild-backup-")),
      false,
      "a successful rebuild removes its backup",
    );
  } finally {
    tree.cleanup();
  }
});

test("a read-only provider serves a reindex-recommended index as partial without acquiring the workspace lease", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const root = contextFor(tree.root).workspace.root;
    const dbPath = join(root, ".codegraph", "codegraph.db");
    writeFileSync(dbPath, "old-index");
    let acquires = 0;
    const leaseValue = (request: { workspaceId: string; owner: { sessionId: string; processId: string } }) => ({
      workspaceId: request.workspaceId,
      owner: request.owner,
      acquiredAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:02:00.000Z",
    });
    const leases: WorkspaceLeaseRepository = {
      acquire: (_scope, request) => {
        acquires += 1;
        return { status: "found", value: leaseValue(request) };
      },
      renew: (_scope, request) => ({ status: "found", value: leaseValue(request) }),
      release: (_scope, request) => ({ status: "found", value: leaseValue(request) }),
      byWorkspace: () => ({ status: "not-found" }),
      sweep: () => ({ status: "found", value: { deletedLeases: 0 } }),
    };
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ reindexRecommended: true }) }),
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({
      runner,
      allowLazyIndex: false,
      syncBeforeQuery: false,
      lease: { repository: leases, processId: "pid-test" },
    });
    const outcome = await provider.search(contextFor(root), { term: "report" });

    assert.equal(outcome.status, "partial", JSON.stringify(outcome));
    assert.ok(outcome.status === "partial");
    assert.equal(outcome.value.items.length, 1);
    assert.ok(outcome.limits.includes("reindex-recommended"));
    assert.equal(acquires, 0, "a read-only query never acquires the write lease");
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status", "query"]);
    assert.equal(readFileSync(dbPath, "utf8"), "old-index");
    assert.equal(
      readdirSync(join(root, ".codegraph")).some((name) => name.startsWith("rebuild-backup-")),
      false,
    );
  } finally {
    tree.cleanup();
  }
});

test("a failed reindex restores the previous database and reports the failure", async () => {
  const tree = makeTempTree();
  try {
    contextFor(tree.root);
    const dbPath = join(tree.root, ".codegraph", "codegraph.db");
    writeFileSync(dbPath, "old-index");
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ reindexRecommended: true }) }),
      index: () => {
        writeFileSync(dbPath, "corrupted-index");
        writeFileSync(`${dbPath}-wal`, "failed-wal");
        return commandResult({ exitCode: 1, stderr: "disk full" });
      },
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({ runner });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });

    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.ok(outcome.limits.some((limit) => limit.startsWith("reindex-failed:")));
    assert.ok(outcome.limits.includes("reindex-recommended"));
    assert.equal(readFileSync(dbPath, "utf8"), "old-index");
    assert.equal(existsSync(`${dbPath}-wal`), false);
    assert.equal(
      readdirSync(join(tree.root, ".codegraph")).some((name) => name.startsWith("rebuild-backup-")),
      false,
      "a restored failed rebuild removes its backup",
    );
  } finally {
    tree.cleanup();
  }
});

test("explicit synchronize rebuilds a stale extraction instead of syncing it", async () => {
  const tree = makeTempTree();
  try {
    contextFor(tree.root);
    writeFileSync(join(tree.root, ".codegraph", "codegraph.db"), "old-index");
    let statusCalls = 0;
    const runner = cliRunner({
      status: () => {
        statusCalls += 1;
        return commandResult({ stdout: statusPayload({ reindexRecommended: statusCalls === 1 }) });
      },
      index: () => commandResult({ stdout: "" }),
      sync: () => commandResult({ stdout: "" }),
    });
    const provider = createCodegraphProvider({ runner });
    const result = await provider.synchronize(contextFor(tree.root));

    assert.equal(result.status, "ok");
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status", "index", "status"]);
  } finally {
    tree.cleanup();
  }
});

test("a failed reindex restores db/wal/shm and reports the typed limit", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const root = contextFor(tree.root).workspace.root;
    const dir = join(root, ".codegraph");
    for (const [name, value] of [
      ["codegraph.db", "OLD-DB"],
      ["codegraph.db-wal", "OLD-WAL"],
      ["codegraph.db-shm", "OLD-SHM"],
    ] as const) {
      writeFileSync(join(dir, name), value);
    }
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ reindexRecommended: true }) }),
      index: () => {
        for (const name of ["codegraph.db", "codegraph.db-wal", "codegraph.db-shm"]) {
          writeFileSync(join(dir, name), "CORRUPT");
        }
        return commandResult({ exitCode: 1, stderr: "disk full\nmore" });
      },
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const outcome = await createCodegraphProvider({ runner }).search(contextFor(root), { term: "report" });

    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.ok(outcome.limits.includes("reindex-failed:disk full"));
    assert.deepEqual(
      ["codegraph.db", "codegraph.db-wal", "codegraph.db-shm"].map((name) => readFileSync(join(dir, name), "utf8")),
      ["OLD-DB", "OLD-WAL", "OLD-SHM"],
    );
    assert.equal(readdirSync(dir).some((name) => name.startsWith("rebuild-backup-")), false);
  } finally {
    tree.cleanup();
  }
});


test("a backup-copy failure refuses reindex without changing the original database", async () => {
  const tree = makeTempTree();
  try {
    const ctx = contextFor(tree.root);
    const dir = join(ctx.workspace.root, ".codegraph");
    const db = join(dir, "codegraph.db");
    writeFileSync(db, "original database");
    const before = readFileSync(db);
    mkdirSync(join(dir, "codegraph.db-wal"));
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ reindexRecommended: true }) }),
    });
    const outcome = await createCodegraphProvider({ runner }).synchronize(ctx);
    assert.equal(outcome.status, "backend-failure");
    assert.ok(outcome.status === "backend-failure");
    assert.equal(outcome.reason, "exit-failure");
    assert.match(outcome.detail, /^reindex-failed:could not back up the existing index: EISDIR:/);
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status"]);
    assert.deepEqual(readFileSync(db), before);
    assert.deepEqual(readdirSync(dir).sort(), ["codegraph.db", "codegraph.db-wal"]);
  } finally {
    tree.cleanup();
  }
});

test("a successful rebuild keeps the original files in place with a backup copy during index", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const root = contextFor(tree.root).workspace.root;
    const dir = join(root, ".codegraph");
    for (const name of ["codegraph.db", "codegraph.db-wal", "codegraph.db-shm"]) {
      writeFileSync(join(dir, name), "OLD");
    }
    let statusCalls = 0;
    let liveDuringIndex: string[] = [];
    let backupDuringIndex: string[] = [];
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ reindexRecommended: ++statusCalls === 1 }) }),
      index: () => {
        // codegraph index updates the database in place and refuses when it has been moved out.
        liveDuringIndex = readdirSync(dir).filter((name) => name.startsWith("codegraph.db")).sort();
        const backupDir = readdirSync(dir).find((name) => name.startsWith("rebuild-backup-"));
        backupDuringIndex = backupDir === undefined ? [] : readdirSync(join(dir, backupDir)).sort();
        return commandResult();
      },
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const outcome = await createCodegraphProvider({ runner }).search(contextFor(root), { term: "report" });

    assert.equal(outcome.status, "ok");
    assert.ok(outcome.status === "ok");
    assert.deepEqual(liveDuringIndex, ["codegraph.db", "codegraph.db-shm", "codegraph.db-wal"], "originals stay in place for in-place index");
    assert.deepEqual(backupDuringIndex, ["codegraph.db", "codegraph.db-shm", "codegraph.db-wal"], "the backup holds copies during index");
    assert.equal(readdirSync(dir).some((name) => name.startsWith("rebuild-backup-")), false, "success discards the backup");
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status", "index", "status", "query"]);
  } finally {
    tree.cleanup();
  }
});

test("reindex refuses while rebuildInProgress in auto and explicit paths", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const root = contextFor(tree.root).workspace.root;
    writeFileSync(join(root, ".codegraph", "codegraph.db"), "OLD-DB");
    const make = (): ScriptedRunner =>
      cliRunner({
        status: () =>
          commandResult({
            stdout: statusPayload({ reindexRecommended: true, rebuildInProgress: true, state: "indexing" }),
          }),
        query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
      });
    const autoRunner = make();
    const auto = await createCodegraphProvider({ runner: autoRunner }).search(contextFor(root), { term: "report" });
    assert.equal(auto.status, "partial");
    assert.ok(auto.status === "partial");
    assert.ok(auto.limits.includes("reindex-skipped:rebuild-in-progress"));
    assert.equal(autoRunner.calls.some((call) => ["index", "sync"].includes(call.request.args[0] ?? "")), false);

    const syncRunner = make();
    const sync = await createCodegraphProvider({ runner: syncRunner }).synchronize(contextFor(root));
    assert.equal(sync.status, "backend-failure");
    assert.equal(syncRunner.calls.some((call) => ["index", "sync"].includes(call.request.args[0] ?? "")), false);
    assert.equal(readFileSync(join(root, ".codegraph", "codegraph.db"), "utf8"), "OLD-DB");
  } finally {
    tree.cleanup();
  }
});

test("an explicit synchronize failure reports the typed reindex limit and restores", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const root = contextFor(tree.root).workspace.root;
    const dir = join(root, ".codegraph");
    writeFileSync(join(dir, "codegraph.db"), "OLD-DB");
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ reindexRecommended: true }) }),
      index: () => {
        writeFileSync(join(dir, "codegraph.db"), "BAD");
        return commandResult({ exitCode: 1, stderr: "boom" });
      },
    });
    const outcome = await createCodegraphProvider({ runner }).synchronize(contextFor(root));

    assert.equal(outcome.status, "backend-failure");
    assert.ok(outcome.status === "backend-failure");
    assert.ok(outcome.detail.startsWith("reindex-failed:boom"));
    assert.equal(readFileSync(join(dir, "codegraph.db"), "utf8"), "OLD-DB");
    assert.equal(readdirSync(dir).some((name) => name.startsWith("rebuild-backup-")), false);
  } finally {
    tree.cleanup();
  }
});

test("a dirty index is synced before the query and the second status decides", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    let statusCalls = 0;
    const runner = cliRunner({
      status: () => {
        statusCalls += 1;
        return commandResult({
          stdout: statusPayload({ pending: statusCalls === 1 ? { added: 0, modified: 1, removed: 0 } : { added: 0, modified: 0, removed: 0 } }),
        });
      },
      sync: () => commandResult({ stdout: "" }),
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({ runner });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });

    assert.equal(outcome.status, "ok");
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status", "sync", "status", "query"]);
    assert.deepEqual(runner.calls[1]?.request.args, ["sync", tree.root]);
  } finally {
    tree.cleanup();
  }
});

test("a failed sync is a limit on the evidence, never a blocked answer", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ pending: { added: 0, modified: 1, removed: 0 } }) }),
      sync: () => commandResult({ exitCode: 1, stderr: "sync failed" }),
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({ runner });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });

    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.equal(outcome.value.items.length, 1);
    assert.ok(outcome.limits.some((limit) => limit.startsWith("sync-failed")));
    assert.ok(outcome.limits.some((limit) => limit.startsWith("index-dirty")));
  } finally {
    tree.cleanup();
  }
});

test("a rebuild in progress is staleness, not an error", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ rebuildInProgress: true, state: "indexing" }) }),
      sync: () => commandResult({ exitCode: 1, stderr: "rebuild running" }),
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({ runner });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });

    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.equal(outcome.value.items.length, 1);
    assert.ok(outcome.limits.some((limit) => limit.startsWith("rebuild-in-progress")));
  } finally {
    tree.cleanup();
  }
});

test("relationships map to verified call edges", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const provider = createCodegraphProvider({
      runner: cliRunner({
        status: () => commandResult({ stdout: statusPayload() }),
        callers: () => commandResult({ stdout: relationPayload("callers") }),
        callees: () => commandResult({ stdout: relationPayload("callees") }),
      }),
    });

    const callers = await provider.relationships(contextFor(tree.root), { direction: "callers", symbol: "Format.Price" });
    assert.equal(callers.status, "ok");
    assert.ok(callers.status === "ok");
    const relation = record(callers.value.items[0]);
    assert.equal(relation["kind"], "relation");
    assert.equal(relation["relation"], "calls");
    assert.equal(relation["from"], "report");
    assert.equal(relation["to"], "Format.Price");
    const refs = relation["refs"] as Array<Record<string, unknown>>;
    assert.equal(refs[0]?.["startLine"], 8);
    assert.equal(refs[0]?.["contentHash"], sha256Hex(FORMAT));
  } finally {
    tree.cleanup();
  }
});

test("top-level relation entries without an id are accepted and keep their own relation kind", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    // Shape observed from codegraph 1.6.5: the top-level `callers` array has no `id` and may
    // contain a file entry that only imports the symbol.
    const topLevel = JSON.stringify({
      symbol: "Format.Price",
      targets: [PRICE_DEFINITION],
      ambiguous: false,
      aggregation: "definition",
      filteredOut: false,
      definitions: [{ definition: PRICE_DEFINITION, roots: ["method:Format.Price"], total: 2, limit: 10, truncated: false }],
      callers: [
        { name: "report", kind: "function", filePath: "src/format.ts", startLine: 7, relationships: ["calls"], lines: [8], recursive: false },
        { name: "format.ts", kind: "file", filePath: "src/format.ts", startLine: 1, relationships: ["imports"], lines: [1], recursive: false },
      ],
      total: 2,
      limit: 10,
      truncated: false,
    });
    const provider = createCodegraphProvider({
      runner: cliRunner({
        status: () => commandResult({ stdout: statusPayload() }),
        callers: () => commandResult({ stdout: topLevel }),
      }),
    });

    const callers = await provider.relationships(contextFor(tree.root), { direction: "callers", symbol: "Format.Price" });
    assert.equal(callers.status, "ok");
    assert.ok(callers.status === "ok");
    assert.equal(callers.value.items.length, 2);
    const [call, imported] = callers.value.items.map(record);
    assert.equal(call?.["relation"], "calls");
    assert.equal(call?.["from"], "report");
    assert.equal(imported?.["relation"], "references");
    assert.equal(imported?.["from"], "format.ts");
    const ids = callers.value.items.map((item) => item.id);
    assert.equal(new Set(ids).size, 2, "evidence ids stay unique without a node id");
  } finally {
    tree.cleanup();
  }
});

test("impact is coarse, symbol-level and labeled as such", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload() }),
      impact: () => commandResult({ stdout: impactPayload() }),
    });
    const provider = createCodegraphProvider({ runner });
    const outcome = await provider.impact(contextFor(tree.root), { symbol: "Format.Price", depth: 2 });

    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.equal(outcome.value.items.length, 1);
    assert.ok(outcome.value.limits.includes("impact-symbol-level"));
    assert.ok(outcome.value.limits.includes("impact-depth:2"));
    const item = record(outcome.value.items[0]);
    const refs = item["refs"] as Array<Record<string, unknown>>;
    assert.equal(refs[0]?.["startLine"], refs[0]?.["endLine"]);
    assert.equal(refs[0]?.["contentHash"], sha256Hex(FORMAT));
    assert.deepEqual(runner.calls[1]?.request.args, ["impact", "Format.Price", "-j", "-d", "2", "-p", tree.root]);
  } finally {
    tree.cleanup();
  }
});

test("impact accepts codegraph 1.6.5 top-level affected entries without id", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    // Shape observed from codegraph 1.6.5: top-level `affected` entries omit `id`; the
    // nested definitions carry it. The provider must accept and validate both shapes.
    const cliPayload = JSON.stringify({
      symbol: "Format.Price",
      depth: 2,
      ambiguous: false,
      definitions: [
        {
          definition: PRICE_DEFINITION,
          roots: ["method:Format.Price"],
          nodeCount: 1,
          edgeCount: 0,
          affected: [
            { id: "function:report", name: "report", kind: "function", filePath: "src/format.ts", startLine: 7 },
          ],
          edges: [],
        },
      ],
      nodeCount: 1,
      edgeCount: 0,
      affected: [{ name: "report", kind: "function", filePath: "src/format.ts", startLine: 7 }],
      truncated: false,
    });
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload() }),
      impact: () => commandResult({ stdout: cliPayload }),
    });
    const provider = createCodegraphProvider({ runner });
    const outcome = await provider.impact(contextFor(tree.root), { symbol: "Format.Price", depth: 2 });

    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.equal(outcome.value.items.length, 1);
    assert.equal(record(outcome.value.items[0])["name"], "report");
    assert.equal(outcome.value.items[0]?.id, "codegraph:impact:function:report");
    assert.deepEqual(runner.calls[1]?.request.args, ["impact", "Format.Price", "-j", "-d", "2", "-p", tree.root]);
  } finally {
    tree.cleanup();
  }
});

test("impact accepts a payload with no affected entries as an empty partial result", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const payload = JSON.stringify({
      symbol: "Format.Price",
      depth: 1,
      affected: [],
      definitions: [{ definition: PRICE_DEFINITION, affected: [] }],
      truncated: false,
    });
    const provider = createCodegraphProvider({
      runner: cliRunner({
        status: () => commandResult({ stdout: statusPayload() }),
        impact: () => commandResult({ stdout: payload }),
      }),
    });
    const outcome = await provider.impact(contextFor(tree.root), { symbol: "Format.Price", depth: 1 });

    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.deepEqual(outcome.value.items, []);
    assert.ok(outcome.value.limits.includes("impact-symbol-level"));
    assert.ok(outcome.value.limits.includes("impact-depth:1"));
  } finally {
    tree.cleanup();
  }
});

test("impact applies the limit locally instead of passing unsupported -l to the CLI", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const payload = JSON.stringify({
      symbol: "Format.Price",
      depth: 2,
      definitions: [],
      affected: [
        { name: "report", kind: "function", filePath: "src/format.ts", startLine: 7 },
        { name: "Format", kind: "class", filePath: "src/format.ts", startLine: 1 },
      ],
      truncated: false,
    });
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload() }),
      impact: () => commandResult({ stdout: payload }),
    });
    const provider = createCodegraphProvider({ runner });
    const outcome = await provider.impact(contextFor(tree.root), { symbol: "Format.Price", depth: 2, limit: 1 });

    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.equal(outcome.value.items.length, 1);
    assert.equal(record(outcome.value.items[0])["name"], "report");
    assert.ok(outcome.value.limits.includes("impact-truncated"));
    assert.deepEqual(runner.calls[1]?.request.args, ["impact", "Format.Price", "-j", "-d", "2", "-p", tree.root]);
  } finally {
    tree.cleanup();
  }
});

test("impact still rejects malformed payload shapes", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const malformedPayloads = [
      // Missing required name/kind/filePath fields even when id is synthesized.
      JSON.stringify({ symbol: "Format.Price", depth: 2, affected: [{ id: "x" }] }),
      // Present but wrong-typed id is never normalized away.
      JSON.stringify({
        symbol: "Format.Price",
        depth: 2,
        affected: [{ id: 5, name: "report", kind: "function", filePath: "src/format.ts", startLine: 7 }],
      }),
      // Invalid line number.
      JSON.stringify({
        symbol: "Format.Price",
        depth: 2,
        affected: [{ name: "report", kind: "function", filePath: "src/format.ts", startLine: 0 }],
      }),
    ];
    for (const stdout of malformedPayloads) {
      const provider = createCodegraphProvider({
        runner: cliRunner({
          status: () => commandResult({ stdout: statusPayload() }),
          impact: () => commandResult({ stdout }),
        }),
      });
      const outcome = await provider.impact(contextFor(tree.root), { symbol: "Format.Price", depth: 2 });
      assert.equal(outcome.status, "backend-failure");
      assert.ok(outcome.status === "backend-failure");
      assert.equal(outcome.reason, "invalid-response");
    }
  } finally {
    tree.cleanup();
  }
});

test("invalid payload shapes are backend failures", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const provider = createCodegraphProvider({
      runner: cliRunner({
        status: () => commandResult({ stdout: statusPayload() }),
        query: () => commandResult({ stdout: JSON.stringify([{ node: { name: "report" } }]) }),
      }),
    });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(outcome.status, "backend-failure");
    assert.ok(outcome.status === "backend-failure");
    assert.equal(outcome.reason, "invalid-response");
  } finally {
    tree.cleanup();
  }
});

test("an absent backend, an aborted call and an impossible snapshot keep their own status", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const absent = createCodegraphProvider({
      runner: cliRunner({ status: () => commandResult({ exitCode: null, spawnErrorCode: "ENOENT" }) }),
    });
    const missing = await absent.search(contextFor(tree.root), { term: "report" });
    assert.ok(missing.status === "backend-failure");
    assert.equal(missing.reason, "missing-backend");

    const aborted = createCodegraphProvider({
      runner: cliRunner({ status: () => commandResult({ exitCode: null, cancelled: true }) }),
    });
    const cancelled = await aborted.search(contextFor(tree.root), { term: "report" });
    assert.equal(cancelled.status, "cancelled");

    const provider = createCodegraphProvider({
      runner: cliRunner({ status: () => commandResult({ stdout: statusPayload() }) }),
    });
    const snapshot = await provider.snapshot(contextFor(tree.root));
    assert.equal(snapshot.status, "unsupported");
    assert.equal(snapshot.capability, "consistentSnapshot");
    await provider.close();
  } finally {
    tree.cleanup();
  }
});

test("a timed-out status call reports the deadline it hit", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const runner = scriptedRunner((_command, request) => {
      assert.ok(request.timeoutMs <= 400);
      return commandResult({ exitCode: null, timedOut: true });
    });
    const provider = createCodegraphProvider({ runner, statusTimeoutMs: 300 });
    const outcome = await provider.status(contextFor(tree.root, { deadlineMs: 400 }));

    assert.equal(outcome.status, "timeout");
    assert.ok(outcome.status === "timeout");
    assert.equal(outcome.deadlineMs, 400);
    assert.ok(verbOf(runner, 0) === "status");
  } finally {
    tree.cleanup();
  }
});

test("an ancestor projectPath is rejected as uninitialized at this root and never queries", async () => {
  const parent = makeTempTree();
  try {
    const child = join(parent.root, "nested-worktree");
    mkdirSync(join(child, "src"), { recursive: true });
    writeFileSync(join(child, "src/format.ts"), FORMAT);
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized: true }, parent.root) }),
      query: () => {
        throw new Error("a mismatched ancestor index must never be queried");
      },
    });
    const provider = createCodegraphProvider({ runner });
    const outcome = await provider.search(contextFor(child), { term: "report" });
    assert.equal(outcome.status, "backend-failure");
    assert.ok(outcome.status === "backend-failure");
    assert.equal(outcome.reason, "missing-index");
    assert.match(outcome.detail, /not initialized|workspace root|ancestor/i);
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status"]);

    const status = await provider.status(contextFor(child));
    assert.equal(status.status, "ok");
    assert.ok(status.status === "ok");
    assert.equal(status.value.initialized, false);
    assert.equal(status.value.state, "missing");
    assert.equal(status.value.root, realpathSync(child));

    const opened = await provider.open(contextFor(child));
    assert.equal(opened.status, "missing");
    assert.match(opened.detail, /not initialized|workspace root|ancestor/i);
  } finally {
    parent.cleanup();
  }
});

test("a status payload without projectPath is rejected instead of trusted", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", FORMAT);
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized: true }, null) }),
      query: () => {
        throw new Error("an unverified index must never be queried");
      },
    });
    const provider = createCodegraphProvider({ runner });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(outcome.status, "backend-failure");
    assert.ok(outcome.status === "backend-failure");
    assert.equal(outcome.reason, "missing-index");
    assert.match(outcome.detail, /projectPath|workspace root|unverified/i);
  } finally {
    tree.cleanup();
  }
});

test("lazy initialization rejects ancestor status, initializes the exact root and uses the managed store", async () => {
  const parent = makeTempTree();
  try {
    const child = join(parent.root, "nested-worktree");
    mkdirSync(join(child, "src"), { recursive: true });
    writeFileSync(join(child, "src/format.ts"), FORMAT);
    let initialized = false;
    let projectPath = parent.root;
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized }, projectPath) }),
      init: () => {
        initialized = true;
        projectPath = child;
        return commandResult({ stdout: "" });
      },
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({ runner, allowLazyIndex: true });
    const outcome = await provider.search(unitContextFor(child), { term: "report" });

    assert.equal(outcome.status, "ok", JSON.stringify(outcome));
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status", "init", "status", "query"]);
    assert.deepEqual(runner.calls[1]?.request.args, ["init", "-y", child]);
    const link = join(child, ".codegraph");
    assert.equal(lstatSync(link).isSymbolicLink(), true, "the nested worktree index is a managed symlink");
    assert.ok(readlinkSync(link).startsWith(providerStoreRoot), "the symlink targets the temp managed store");
    assert.equal(existsSync(join(child, ".codegraph")), true);
  } finally {
    parent.cleanup();
  }
});

test("a refused foreign .codegraph symlink is reported without initializing or replacing it", async () => {
  const tree = makeTempTree();
  const foreign = makeTempTree("pi-cg-foreign-provider-");
  try {
    tree.write("src/format.ts", FORMAT);
    mkdirSync(join(foreign.root, "kept"), { recursive: true });
    writeFileSync(join(foreign.root, "kept", "sentinel"), "keep");
    symlinkSync(foreign.root, join(tree.root, ".codegraph"), "dir");
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized: false }) }),
    });
    const provider = createCodegraphProvider({ runner, allowLazyIndex: true });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(outcome.status, "denied");
    assert.ok(outcome.status === "denied");
    assert.match(outcome.detail, /refus|symlink/i);
    assert.equal(readlinkSync(join(tree.root, ".codegraph")), foreign.root);
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status"]);
  } finally {
    tree.cleanup();
    foreign.cleanup();
  }
});

test("an unavailable managed store falls back to a local index and reports the limit", async () => {
  const parent = makeTempTree();
  const previous = process.env[CODEGRAPH_STORE_ENV];
  try {
    const child = join(parent.root, "workspace");
    mkdirSync(join(child, "src"), { recursive: true });
    writeFileSync(join(child, "src/format.ts"), FORMAT);
    const blockedStore = join(parent.root, "store-is-a-file");
    writeFileSync(blockedStore, "not a directory");
    process.env[CODEGRAPH_STORE_ENV] = blockedStore;
    let initialized = false;
    let projectPath = child;
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized }, projectPath) }),
      init: () => {
        initialized = true;
        mkdirSync(join(child, ".codegraph"), { recursive: true });
        writeFileSync(join(child, ".codegraph", "codegraph.db"), "");
        return commandResult({ stdout: "" });
      },
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({ runner, allowLazyIndex: true });
    const outcome = await provider.search(contextFor(child), { term: "report" });

    assert.equal(outcome.status, "partial", JSON.stringify(outcome));
    assert.ok(outcome.status === "partial");
    assert.ok(outcome.limits.some((limit) => limit.startsWith("managed-store-unavailable:")));
    assert.equal(lstatSync(join(child, ".codegraph")).isDirectory(), true, "fallback keeps a local .codegraph directory");
    assert.equal(lstatSync(join(child, ".codegraph")).isSymbolicLink(), false);
    assert.equal(projectPath, child);
  } finally {
    if (previous === undefined) {
      delete process.env[CODEGRAPH_STORE_ENV];
    } else {
      process.env[CODEGRAPH_STORE_ENV] = previous;
    }
    parent.cleanup();
  }
});

test("exact projectPath cannot hide a foreign managed index binding on read or synchronize", async () => {
  const parent = makeTempTree("pi-cg-exact-foreign-");
  try {
    const a = join(parent.root, "a");
    const b = join(parent.root, "b");
    mkdirSync(join(a, "src"), { recursive: true });
    mkdirSync(join(b, "src"), { recursive: true });
    writeFileSync(join(a, "src/format.ts"), FORMAT);
    writeFileSync(join(b, "src/format.ts"), FORMAT.replace("report", "localOnly"));
    const bound = await bindManagedCodegraphIndex({ root: a }, { storeRoot: providerStoreRoot });
    assert.equal(bound.status, "managed");
    symlinkSync(join(a, ".codegraph"), join(b, ".codegraph"), "dir");
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized: true }, b) }),
      query: () => {
        throw new Error("a foreign index binding must never be queried");
      },
      sync: () => {
        throw new Error("a foreign index binding must never be synced");
      },
      init: () => {
        throw new Error("a foreign index binding must never be initialized");
      },
    });
    const provider = createCodegraphProvider({ runner, allowLazyIndex: true, syncBeforeQuery: false });
    const read = await provider.search(contextFor(b), { term: "report" });
    assert.ok(!["ok", "partial", "stale"].includes(read.status), JSON.stringify(read));
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status"]);

    const sync = await provider.synchronize(contextFor(b));
    assert.notEqual(sync.status, "ok");
    assert.deepEqual(runner.calls.map((call) => call.request.args[0]), ["status", "status"]);
  } finally {
    parent.cleanup();
  }
});

test("an unavailable store refuses a dangling .codegraph link before any local fallback init", async () => {
  const parent = makeTempTree("pi-cg-dangling-fallback-");
  const previous = process.env[CODEGRAPH_STORE_ENV];
  try {
    const root = join(parent.root, "workspace");
    const blocked = join(parent.root, "blocked");
    const destination = join(parent.root, "missing-target");
    mkdirSync(root, { recursive: true });
    writeFileSync(blocked, "not a directory");
    symlinkSync(destination, join(root, ".codegraph"), "dir");
    process.env[CODEGRAPH_STORE_ENV] = blocked;
    const calls: string[] = [];
    const runner = scriptedRunner((_command, request) => {
      const verb = request.args[0] ?? "";
      calls.push(verb);
      return commandResult({ stdout: statusPayload({ initialized: false }, root) });
    });
    const blockedBefore = readFileSync(blocked, "utf8");
    const outcome = await createCodegraphProvider({ runner, allowLazyIndex: true }).open(unitContextFor(root));
    assert.equal(outcome.status, "failed", JSON.stringify(outcome));
    assert.deepEqual(calls, ["status"]);
    assert.equal(readlinkSync(join(root, ".codegraph")), destination);
    assert.equal(readFileSync(blocked, "utf8"), blockedBefore);
  } finally {
    if (previous === undefined) {
      delete process.env[CODEGRAPH_STORE_ENV];
    } else {
      process.env[CODEGRAPH_STORE_ENV] = previous;
    }
    parent.cleanup();
  }
});

test("synchronize refuses to run while the per-key managed store lock is held", async () => {
  const tree = makeTempTree("pi-cg-sync-lock-");
  try {
    tree.write("src/format.ts", FORMAT);
    const context = unitContextFor(tree.root);
    const bound = await bindManagedCodegraphIndex(context.workspace, { storeRoot: providerStoreRoot });
    assert.equal(bound.status, "managed");
    const lock = await acquireCodegraphIndexLock(context.workspace, { storeRoot: providerStoreRoot });
    assert.equal(lock.status, "acquired");
    try {
      const calls: string[] = [];
      const runner = scriptedRunner((_command, request) => {
        const verb = request.args[0] ?? "";
        calls.push(verb);
        return commandResult({ stdout: statusPayload({ initialized: true }, tree.root) });
      });
      const outcome = await createCodegraphProvider({ runner }).synchronize(context);
      assert.notEqual(outcome.status, "ok");
      assert.deepEqual(calls, ["status"]);
    } finally {
      if (lock.status === "acquired") await lock.release();
    }
  } finally {
    tree.cleanup();
  }
});

test("auto-sync skips the sync mutation while the per-key managed store lock is held", async () => {
  const tree = makeTempTree("pi-cg-auto-sync-lock-");
  try {
    tree.write("src/format.ts", FORMAT);
    mkdirSync(join(tree.root, ".codegraph"), { recursive: true });
    const context = contextFor(tree.root);
    const lock = await acquireCodegraphIndexLock(context.workspace, { storeRoot: providerStoreRoot });
    assert.equal(lock.status, "acquired");
    try {
      const calls: string[] = [];
      const runner = scriptedRunner((_command, request) => {
        const verb = request.args[0] ?? "";
        calls.push(verb);
        if (verb === "status") {
          return commandResult({
            stdout: statusPayload(
              { initialized: true, pending: { added: 0, modified: 1, removed: 0 } },
              tree.root,
            ),
          });
        }
        if (verb === "query") return commandResult({ stdout: "[]" });
        throw new Error(`unexpected mutation while lock is held: ${verb}`);
      });
      const outcome = await createCodegraphProvider({ runner }).search(context, { term: "report" });
      assert.equal(calls.includes("sync"), false, "no sync process may run under a held key lock");
      assert.ok(
        outcome.status === "partial" && outcome.limits.some((limit) => limit.startsWith("sync-skipped:")),
        JSON.stringify(outcome),
      );
    } finally {
      if (lock.status === "acquired") await lock.release();
    }
  } finally {
    tree.cleanup();
  }
});

// --- Freshness keeper/backstop (T1 S1-S4) ---------------------------------
// The fake proxy transport stands in for `codegraph serve --mcp`: it answers
// the initialize handshake and records spawns/closes, so keeper-visible
// behavior (attach, respawn after reindex, own-child-only close) is asserted
// without a real daemon. The real-daemon acceptance lives in
// tests/integration/compat/codegraph-freshness.test.ts.

import type { CodegraphProxyTransport } from "../../../lib/providers/codegraph-mcp-client.ts";
import { CodegraphKeeperRegistry } from "../../../lib/providers/codegraph-keeper.ts";

class ProviderFakeTransport implements CodegraphProxyTransport {
  static nextPid = 50_000;
  readonly pid = ProviderFakeTransport.nextPid++;
  readonly lines: string[] = [];
  closeCalls = 0;
  exited = false;
  failHandshake = false;
  #lineCallbacks: Array<(line: string) => void> = [];
  #exitCallbacks: Array<(code: number | null) => void> = [];
  write(line: string): void {
    this.lines.push(line);
    const message = JSON.parse(line) as { id?: number; method?: string };
    if (message.method === "ping") {
      queueMicrotask(() => {
        const reply = JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} });
        for (const cb of this.#lineCallbacks) cb(reply);
      });
    }
    if (message.method === "initialize" && !this.failHandshake) {
      queueMicrotask(() => {
        const reply = JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "codegraph", version: "1.6.7" } },
        });
        for (const cb of this.#lineCallbacks) cb(reply);
      });
    }
  }
  onLine(cb: (line: string) => void): void { this.#lineCallbacks.push(cb); }
  onExit(cb: (code: number | null) => void): void { this.#exitCallbacks.push(cb); }
  async close(_graceMs: number): Promise<void> {
    this.closeCalls += 1;
    this.exited = true;
    for (const cb of this.#exitCallbacks) cb(0);
  }
}

function fakeKeeper(failHandshake = false, sessionWorkspace?: import("../../../contracts/workspace.ts").WorkspaceIdentity) {
  const transports: ProviderFakeTransport[] = [];
  const registry = new CodegraphKeeperRegistry({
    handshakeTimeoutMs: 60,
    retryAfterMs: 0,
    spawner: () => {
      const t = new ProviderFakeTransport();
      t.failHandshake = failHandshake;
      transports.push(t);
      return t;
    },
  });
  if (sessionWorkspace !== undefined) registry.setSessionWorkspace(sessionWorkspace);
  return { registry, transports };
}

test("freshness backstop: a dirty index drains via the watcher without a CLI sync", async () => {
  const tree = makeTempTree();
  const { registry, transports } = fakeKeeper(false, contextFor(tree.root).workspace);
  try {
    tree.write("src/format.ts", FORMAT);
    let statusCalls = 0;
    const runner = cliRunner({
      status: () => {
        statusCalls += 1;
        const dirty = statusCalls <= 2;
        return commandResult({ stdout: statusPayload({ pending: dirty ? { added: 1, modified: 0, removed: 0 } : { added: 0, modified: 0, removed: 0 } }) });
      },
      sync: () => { throw new Error("the watcher drained it; no CLI sync may run"); },
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    // Attach the keeper first, as session start would for an initialized root.
    await registry.touch({ workspace: contextFor(tree.root).workspace, initialized: true });
    assert.equal(transports.length, 1);
    const provider = createCodegraphProvider({
      runner, allowLazyIndex: false, syncBeforeQuery: false, freshnessBackstop: true,
      keeper: registry, freshnessPollWindowMs: 400, freshnessPollIntervalMs: 20,
    });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(outcome.status, "ok", JSON.stringify(outcome));
    assert.equal(transports.length, 1, "the attached proxy is reused, not respawned");
    assert.deepEqual(runner.calls.map((c) => c.request.args[0]), ["status", "status", "status", "query"]);
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("freshness backstop: a still-dirty index after drain+sync is an explicit limit, never silent stale", async () => {
  const tree = makeTempTree();
  const { registry } = fakeKeeper(false, contextFor(tree.root).workspace);
  try {
    tree.write("src/format.ts", FORMAT);
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ pending: { added: 0, modified: 1, removed: 0 } }) }),
      sync: () => commandResult({ stdout: "" }),
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    await registry.touch({ workspace: contextFor(tree.root).workspace, initialized: true });
    const provider = createCodegraphProvider({
      runner, allowLazyIndex: false, syncBeforeQuery: false, freshnessBackstop: true,
      keeper: registry, freshnessPollWindowMs: 60, freshnessPollIntervalMs: 20, freshnessSyncAttempts: 1,
    });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.equal(outcome.value.items.length, 1);
    assert.ok(outcome.limits.some((l) => l.startsWith("index-dirty:")), JSON.stringify(outcome.limits));
    assert.equal(runner.calls.filter((c) => c.request.args[0] === "sync").length, 1, "one bounded sync fallback ran");
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("freshness backstop initializes a missing index on a safe session root, then attaches the keeper (init-before-keep)", async () => {
  const tree = makeTempTree();
  const { registry, transports } = fakeKeeper(false, contextFor(tree.root).workspace);
  try {
    tree.write("src/format.ts", FORMAT);
    let initialized = false;
    let transportsDuringInit = -1;
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized }) }),
      init: () => {
        transportsDuringInit = transports.length;
        initialized = true;
        return commandResult({ stdout: "" });
      },
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({
      runner, allowLazyIndex: false, syncBeforeQuery: false, freshnessBackstop: true, keeper: registry,
    });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(outcome.status, "ok", JSON.stringify(outcome));
    assert.deepEqual(runner.calls.map((c) => c.request.args[0]), ["status", "init", "status", "query"]);
    assert.equal(transportsDuringInit, 0, "no keeper proxy exists before init lands (daemon requires an initialized index)");
    assert.equal(transports.length, 1, "the keeper attaches right after init");
    assert.equal(registry.isAttached(contextFor(tree.root).workspace.root), true);
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("freshness backstop never initializes an unrelated untrusted root and spawns no keeper for it", async () => {
  const tree = makeTempTree();
  const { registry, transports } = fakeKeeper(false, contextFor(tree.root).workspace);
  try {
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized: false }) }),
      init: () => { throw new Error("an unrelated untrusted root must never be auto-initialized"); },
    });
    const provider = createCodegraphProvider({
      runner, allowLazyIndex: false, syncBeforeQuery: false, freshnessBackstop: true, keeper: registry,
      keeperSessionWorkspace: { id: "elsewhere-main", root: "/elsewhere/main", gitCommonDir: "/elsewhere/main/.git" },
    });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(outcome.status, "backend-failure");
    assert.ok(outcome.status === "backend-failure");
    assert.equal(outcome.reason, "missing-index");
    assert.equal(transports.length, 0, "no keeper attaches to an untrusted unrelated root");
    assert.equal(existsSync(join(tree.root, ".codegraph", "codegraph.db")), false);
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("freshness backstop initializes an unrelated root only when that exact root is trusted", async () => {
  const tree = makeTempTree();
  const { registry, transports } = fakeKeeper(false, contextFor(tree.root).workspace);
  try {
    tree.write("src/format.ts", FORMAT);
    let initialized = false;
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized }) }),
      init: () => { initialized = true; return commandResult({ stdout: "" }); },
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({
      runner, allowLazyIndex: false, syncBeforeQuery: false, freshnessBackstop: true, keeper: registry,
      keeperTrusted: true,
      keeperSessionWorkspace: { id: "elsewhere-main", root: "/elsewhere/main", gitCommonDir: "/elsewhere/main/.git" },
    });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(outcome.status, "ok", JSON.stringify(outcome));
    assert.equal(transports.length, 1);
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("unknown session workspace fails closed: no init, no keeper spawn (unrelated workdir window)", async () => {
  const tree = makeTempTree();
  const { registry, transports } = fakeKeeper();
  try {
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized: false }) }),
      init: () => { throw new Error("init must never run before the session workspace is resolved"); },
    });
    const provider = createCodegraphProvider({
      runner, allowLazyIndex: false, syncBeforeQuery: false, freshnessBackstop: true, keeper: registry,
    });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(outcome.status, "backend-failure");
    assert.ok(outcome.status === "backend-failure");
    assert.equal(outcome.reason, "missing-index");
    assert.equal(transports.length, 0);
    assert.equal(registry.snapshot()[0]?.status, "refused");
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("a too-old CLI spawns no keeper and initializes nothing", async () => {
  const tree = makeTempTree();
  const { registry, transports } = fakeKeeper(false, contextFor(tree.root).workspace);
  try {
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized: false }).replace('"1.6.5"', '"1.0.0"') }),
      init: () => { throw new Error("an unsupported version must never init"); },
    });
    const provider = createCodegraphProvider({ runner, allowLazyIndex: true, keeper: registry });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(outcome.status, "unsupported", JSON.stringify(outcome));
    assert.equal(transports.length, 0);
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("reindex respawns this session's keeper proxy only (daemon fallback), after the rebuild", async () => {
  const tree = makeTempTree();
  const { registry, transports } = fakeKeeper(false, contextFor(tree.root).workspace);
  try {
    tree.write("src/format.ts", FORMAT);
    contextFor(tree.root);
    writeFileSync(join(tree.root, ".codegraph", "codegraph.db"), "old");
    const order: string[] = [];
    let statusCalls = 0;
    const runner = cliRunner({
      status: () => {
        statusCalls += 1;
        return commandResult({ stdout: statusPayload({ reindexRecommended: statusCalls === 1 }) });
      },
      index: () => { order.push(`index:transports=${transports.length}`); return commandResult({ stdout: "" }); },
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    await registry.touch({ workspace: contextFor(tree.root).workspace, initialized: true });
    assert.equal(transports.length, 1);
    const provider = createCodegraphProvider({ runner, keeper: registry });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(outcome.status, "ok", JSON.stringify(outcome));
    assert.deepEqual(order, ["index:transports=1"], "the old proxy is still the one alive during the rebuild");
    assert.equal(transports[0]?.closeCalls, 1, "our pre-reindex proxy is closed afterwards");
    assert.equal(transports.length, 2, "a fresh proxy attaches after the rebuild");
    assert.equal(registry.isAttached(contextFor(tree.root).workspace.root), true);
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("keeper failure falls back: queries still answer (degraded is a limit, never a failure)", async () => {
  const tree = makeTempTree();
  const { registry } = fakeKeeper(true, contextFor(tree.root).workspace);
  try {
    tree.write("src/format.ts", FORMAT);
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload() }),
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({ runner, keeper: registry });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.ok(outcome.status === "ok" || outcome.status === "partial", JSON.stringify(outcome));
    assert.ok("value" in outcome && outcome.value.items.length === 1);
    const snap = registry.snapshot();
    assert.equal(snap[0]?.status, "degraded", "the failure is recorded for doctor, not hidden");
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("two provider instances sharing one registry attach one proxy for the root (parallel sessions in one process share the keeper only via the registry)", async () => {
  const tree = makeTempTree();
  const { registry, transports } = fakeKeeper(false, contextFor(tree.root).workspace);
  try {
    tree.write("src/format.ts", FORMAT);
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload() }),
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const a = createCodegraphProvider({ runner, keeper: registry });
    const b = createCodegraphProvider({ runner, keeper: registry });
    assert.equal((await a.search(contextFor(tree.root), { term: "report" })).status, "ok");
    assert.equal((await b.search(contextFor(tree.root), { term: "report" })).status, "ok");
    assert.equal(transports.length, 1);
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("store GC preserves a managed index whose official daemon is still live", async () => {
  const tree = makeTempTree("pi-cg-gc-daemon-");
  try {
    tree.write("src/format.ts", FORMAT);
    const ctx = unitContextFor(tree.root);
    const binding = await bindManagedCodegraphIndex(ctx.workspace, { storeRoot: providerStoreRoot });
    assert.ok(binding.status === "managed" || binding.status === "local");
    const managedDir = binding.status === "managed" ? binding.indexPath : join(tree.root, ".codegraph");
    if (binding.status === "managed") {
      const metadata = await readCodegraphIndexMetadata(managedDir);
      assert.ok(metadata !== undefined);
      await writeCodegraphIndexMetadata(managedDir, { ...metadata, updatedAt: "2020-01-01T00:00:00.000Z" });
    }
    writeFileSync(join(managedDir, "daemon.pid"), JSON.stringify({ pid: process.pid, version: "1.6.7" }));
    writeFileSync(join(managedDir, "codegraph.db"), "live-index");
    rmSync(tree.root, { recursive: true, force: true }); // worktree gone => otherwise GC-stale

    const live = await garbageCollectCodegraphIndexes({ storeRoot: providerStoreRoot, minAgeMs: 0 });
    assert.ok(live.skipped.some((s) => s.path === managedDir && s.reason === "daemon-live"), JSON.stringify(live));
    assert.equal(existsSync(join(managedDir, "codegraph.db")), true, "the live daemon's index survives GC");

    writeFileSync(join(managedDir, "daemon.pid"), JSON.stringify({ pid: 999_999_999, version: "1.6.7" }));
    const dead = await garbageCollectCodegraphIndexes({ storeRoot: providerStoreRoot, minAgeMs: 0 });
    assert.ok(dead.removed.includes(managedDir), JSON.stringify(dead));
  } finally {
    tree.cleanup();
  }
});

test("release race: closeAll while status is paused seals the registry — in-flight search fails closed and spawns nothing", async () => {
  const tree = makeTempTree();
  const { registry, transports } = fakeKeeper(false, contextFor(tree.root).workspace);
  try {
    tree.write("src/format.ts", FORMAT);
    let releaseStatus: (() => void) | undefined;
    let statusEntered = false;
    const runner = scriptedRunner(async (_command, request) => {
      const verb = request.args[0];
      if (verb === "status") {
        statusEntered = true;
        await new Promise<void>((resolvePromise) => {
          releaseStatus = resolvePromise;
        });
        return commandResult({ stdout: statusPayload() });
      }
      if (verb === "query") return commandResult({ stdout: queryPayload([REPORT_NODE]) });
      throw new Error(`unexpected call after seal: ${request.args.join(" ")}`);
    });
    const provider = createCodegraphProvider({
      runner, allowLazyIndex: false, syncBeforeQuery: false, freshnessBackstop: true, keeper: registry,
    });
    const searching = provider.search(contextFor(tree.root), { term: "report" });
    // Wait until the call is genuinely paused inside status, then release the session.
    while (!statusEntered) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 1));
    }
    await registry.closeAll();
    assert.equal(registry.sealed, true);
    releaseStatus?.();
    const outcome = await searching;
    assert.equal(outcome.status, "backend-failure", JSON.stringify(outcome));
    assert.ok(outcome.status === "backend-failure");
    assert.match(outcome.detail, /closed|released/);
    assert.equal(transports.length, 0, "no proxy spawned after seal, even from the in-flight call");
    assert.deepEqual(registry.snapshot(), [], "the sealed registry shows no attached root");
    assert.equal(registry.isAttached(contextFor(tree.root).workspace.root), false);
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("keeper-gate safety refusal (home root) blocks backstop sync: DB untouched, pending preserved, partial only", async () => {
  const tree = makeTempTree();
  const { registry, transports } = fakeKeeper(false, contextFor(tree.root).workspace);
  try {
    tree.write("src/format.ts", FORMAT);
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ pending: { added: 1, modified: 0, removed: 0 } }) }),
      sync: () => { throw new Error("sync must never run on a safety-refused root"); },
      query: () => commandResult({ stdout: "[]" }),
    });
    const provider = createCodegraphProvider({
      runner, allowLazyIndex: false, syncBeforeQuery: false, freshnessBackstop: true, keeper: registry,
      keeperHomeDir: tree.root,
    });
    const outcome = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(outcome.status, "partial", JSON.stringify(outcome));
    assert.ok(outcome.status === "partial");
    assert.deepEqual(outcome.value.items, []);
    assert.ok(outcome.limits.some((l) => l.startsWith("keeper-refused:")), JSON.stringify(outcome.limits));
    assert.ok(outcome.limits.includes("index-dirty:1"), "pending work is preserved and named, not synced away");
    assert.equal(transports.length, 0, "no keeper attaches to a safety-refused root");
    assert.equal(runner.calls.some((c) => c.request.args[0] === "sync"), false);
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("keeper-gate safety refusal blocks maintain sync/reindex and explicit synchronize mutations", async () => {
  const tree = makeTempTree();
  const { registry } = fakeKeeper(false, contextFor(tree.root).workspace);
  try {
    tree.write("src/format.ts", FORMAT);
    const noMutation = (): never => { throw new Error("no CLI mutation may run on a safety-refused root"); };
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ pending: { added: 0, modified: 1, removed: 0 } }) }),
      sync: noMutation,
      index: noMutation,
      query: () => commandResult({ stdout: queryPayload([REPORT_NODE]) }),
    });
    const provider = createCodegraphProvider({ runner, keeper: registry, keeperHomeDir: tree.root });
    const searched = await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(searched.status, "partial", JSON.stringify(searched));
    assert.ok(searched.status === "partial");
    assert.ok(searched.limits.some((l) => l.startsWith("sync-skipped:keeper-refused:")), JSON.stringify(searched.limits));
    const synced = await provider.synchronize(contextFor(tree.root));
    assert.equal(synced.status, "denied", JSON.stringify(synced));
    assert.ok(synced.status === "denied");
    assert.match(synced.detail, /refusing to sync/);
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("keeper-gate safety refusal blocks lazy init in open (explore posture) without touching the root", async () => {
  const tree = makeTempTree();
  const { registry, transports } = fakeKeeper(false, contextFor(tree.root).workspace);
  try {
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ initialized: false }) }),
      init: () => { throw new Error("init must never run on a safety-refused root"); },
    });
    const provider = createCodegraphProvider({
      runner, allowLazyIndex: true, keeper: registry, keeperHomeDir: tree.root,
    });
    const opened = await provider.open(contextFor(tree.root));
    assert.equal(opened.status, "missing", JSON.stringify(opened));
    assert.match(opened.detail, /refusing to initialize/);
    assert.equal(transports.length, 0);
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("durable: releasing the session prevents late attach (paused status, then closeAll)", async () => {
  const tree = makeTempTree();
  const ctx = contextFor(tree.root);
  const { registry, transports } = fakeKeeper(false, ctx.workspace);
  try {
    tree.write("src/format.ts", FORMAT);
    let entered = false;
    let release: (() => void) | undefined;
    const runner = scriptedRunner(async (_command, request) => {
      const verb = request.args[0];
      if (verb === "status") {
        entered = true;
        await new Promise<void>((resolvePromise) => {
          release = resolvePromise;
        });
        return commandResult({ stdout: statusPayload() });
      }
      if (verb === "query") return commandResult({ stdout: queryPayload([REPORT_NODE]) });
      throw new Error(`unexpected call after seal: ${request.args.join(" ")}`);
    });
    const provider = createCodegraphProvider({
      runner, allowLazyIndex: false, syncBeforeQuery: false, freshnessBackstop: true, keeper: registry,
    });
    const pending = provider.search(contextFor(tree.root), { term: "report" });
    while (!entered) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 1));
    }
    await registry.closeAll();
    release?.();
    await pending;
    assert.equal(transports.length, 0);
    assert.deepEqual(registry.snapshot(), []);
  } finally {
    await registry.closeAll();
    tree.cleanup();
  }
});

test("durable: freshness search does not sync a keeper-refused synthetic home root", async () => {
  const tree = makeTempTree();
  const ctx = contextFor(tree.root);
  const { registry, transports } = fakeKeeper(false, ctx.workspace);
  const previousHome = process.env["HOME"];
  process.env["HOME"] = tree.root;
  try {
    tree.write("src/format.ts", FORMAT);
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload({ pending: { added: 1, modified: 0, removed: 0 } }) }),
      sync: () => commandResult({ stdout: "" }),
      query: () => commandResult({ stdout: "[]" }),
    });
    const provider = createCodegraphProvider({
      runner, keeper: registry, allowLazyIndex: false, syncBeforeQuery: false, freshnessBackstop: true, freshnessPollWindowMs: 0,
    });
    await provider.search(contextFor(tree.root), { term: "report" });
    assert.equal(transports.length, 0);
    assert.equal(runner.calls.some((c) => c.request.args[0] === "sync"), false);
  } finally {
    if (previousHome === undefined) delete process.env["HOME"];
    else process.env["HOME"] = previousHome;
    await registry.closeAll();
    tree.cleanup();
  }
});
