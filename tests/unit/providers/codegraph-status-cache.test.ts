/**
 * Request-local status reuse (T3/S4).
 *
 * A warm, validated, ready and version-bearing status is reused across the
 * operations of one logical tool request (open -> search -> relationships ->
 * impact) without crossing requests, signals or call identities. Live binding
 * and current-source verification stay in the path, mutations publish only
 * fresh status, and non-ready/versionless statuses are never cached as ready.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";

import type { RequestContext } from "../../../contracts/workspace.ts";
import { createCodegraphProvider } from "../../../lib/providers/codegraph.ts";
import { CODEGRAPH_STORE_ENV } from "../../../lib/workspace/codegraph-store.ts";
import {
  commandResult,
  contextFor as unitContextFor,
  makeTempTree,
  scriptedRunner,
  sha256Hex,
  type ScriptedRunner,
} from "../workspace/support.ts";

const storeRoot = mkdtempSync(join(tmpdir(), "pi-cg-status-cache-store-"));
const previousStore = process.env[CODEGRAPH_STORE_ENV];
process.env[CODEGRAPH_STORE_ENV] = storeRoot;
after(() => {
  if (previousStore === undefined) {
    delete process.env[CODEGRAPH_STORE_ENV];
  } else {
    process.env[CODEGRAPH_STORE_ENV] = previousStore;
  }
  rmSync(storeRoot, { recursive: true, force: true });
});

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

interface StatusOptions {
  initialized?: boolean;
  version?: string | null;
  projectPath?: string | null;
  builtWithVersion?: string;
  lastIndexed?: string;
  pending?: { added: number; modified: number; removed: number };
  state?: string;
  rebuildInProgress?: boolean;
}

function statusPayload(root: string, options: StatusOptions = {}): string {
  const initialized = options.initialized ?? true;
  const version = options.version === undefined ? "1.6.5" : options.version;
  const projectPath = options.projectPath === undefined ? root : options.projectPath;
  const payload: Record<string, unknown> = {
    initialized,
    ...(version === null ? {} : { version }),
    ...(projectPath === null ? {} : { projectPath }),
    lastIndexed: initialized ? (options.lastIndexed ?? "gen-1") : null,
  };
  if (initialized) {
    payload["fileCount"] = 1;
    payload["nodeCount"] = 2;
    payload["edgeCount"] = 1;
    payload["languages"] = ["typescript"];
    payload["pendingChanges"] = options.pending ?? { added: 0, modified: 0, removed: 0 };
    payload["rebuildInProgress"] = options.rebuildInProgress ?? false;
    payload["index"] = {
      builtWithVersion: options.builtWithVersion ?? "1.6.5",
      state: options.state ?? "complete",
      reindexRecommended: false,
      filesWithParseErrors: 0,
      filesNeedingReindex: 0,
    };
  }
  return JSON.stringify(payload);
}

function queryPayload(): string {
  return JSON.stringify([{ node: REPORT_NODE, score: 1 }]);
}

function relationPayload(): string {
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
        callers: [entry],
        edges: [
          {
            source: "function:report",
            target: "method:Format.Price",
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
  const affected = [
    { id: "function:report", name: "report", kind: "function", filePath: "src/format.ts", startLine: 7 },
  ];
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
        affected,
        edges: [{ source: "method:Format.Price", target: "function:report", kind: "calls", line: 8, column: 20 }],
      },
    ],
    nodeCount: 2,
    edgeCount: 1,
    affected,
    truncated: false,
  });
}

function verbs(runner: ScriptedRunner): Array<string | undefined> {
  return runner.calls.map((call) => call.request.args[0]);
}

function countVerb(runner: ScriptedRunner, verb: string): number {
  return verbs(runner).filter((entry) => entry === verb).length;
}

function readyTree() {
  const tree = makeTempTree();
  tree.write("src/format.ts", FORMAT);
  mkdirSync(join(tree.root, ".codegraph"), { recursive: true });
  return tree;
}

function contextFor(root: string, extra: Partial<RequestContext> = {}): RequestContext {
  return { ...unitContextFor(root), ...extra };
}

function readyRunner(root: string, statusFor: () => string = () => statusPayload(root)): ScriptedRunner {
  return scriptedRunner((_command, request) => {
    switch (request.args[0]) {
      case "status":
        return commandResult({ stdout: statusFor() });
      case "query":
        return commandResult({ stdout: queryPayload() });
      case "callers":
        return commandResult({ stdout: relationPayload() });
      case "impact":
        return commandResult({ stdout: impactPayload() });
      default:
        throw new Error(`unexpected codegraph call: ${request.args.join(" ")}`);
    }
  });
}

test("one logical request reuses one ready version-bearing status across open, search, relationships and impact", async (t) => {
  const tree = readyTree();
  t.after(() => tree.cleanup());
  const runner = readyRunner(tree.root);
  const provider = createCodegraphProvider({ runner });
  const ctx = contextFor(tree.root);

  const opened = await provider.open(ctx);
  assert.equal(opened.status, "ready", JSON.stringify(opened));
  assert.ok(opened.status === "ready");
  assert.equal(opened.cliVersion, "1.6.5");
  assert.equal(opened.index.state, "ready");
  assert.equal(opened.index.lastIndexed, "gen-1");

  const search = await provider.search({ ...ctx, deadlineMs: 4000 }, { term: "report", limit: 5 });
  assert.equal(search.status, "ok", JSON.stringify(search));
  assert.ok(search.status === "ok");
  const searchItem = search.value.items[0];
  assert.ok(searchItem?.kind === "symbol");
  assert.equal(searchItem.name, "report");
  assert.equal(searchItem.provenance.revision, "gen-1");

  const relationships = await provider.relationships(
    { ...ctx, deadlineMs: 3500 },
    { direction: "callers", symbol: "Format.Price", limit: 5 },
  );
  assert.equal(relationships.status, "ok", JSON.stringify(relationships));
  assert.ok(relationships.status === "ok");
  const relationItem = relationships.value.items[0];
  assert.ok(relationItem?.kind === "relation");
  assert.equal(relationItem.relation, "calls");

  const impact = await provider.impact({ ...ctx, deadlineMs: 3000 }, { symbol: "Format.Price", depth: 2 });
  assert.equal(impact.status, "partial", JSON.stringify(impact));
  assert.ok(impact.status === "partial");
  const impactItem = impact.value.items[0];
  assert.ok(impactItem?.kind === "symbol");
  assert.equal(impactItem.name, "report");

  assert.deepEqual(verbs(runner), ["status", "query", "callers", "impact"]);
  assert.equal(countVerb(runner, "status"), 1);
  assert.equal(countVerb(runner, "init"), 0);
  assert.equal(countVerb(runner, "sync"), 0);
});

test("fresh call IDs with the same signal and fresh signals with the same call ID probe independently", async (t) => {
  const tree = readyTree();
  t.after(() => tree.cleanup());
  let statusCalls = 0;
  const runner = scriptedRunner((_command, request) => {
    switch (request.args[0]) {
      case "status": {
        statusCalls += 1;
        return commandResult({ stdout: statusPayload(tree.root, { lastIndexed: `gen-${String(statusCalls)}` }) });
      }
      case "query":
        return commandResult({ stdout: queryPayload() });
      default:
        throw new Error(`unexpected codegraph call: ${request.args.join(" ")}`);
    }
  });
  const provider = createCodegraphProvider({ runner });
  const ctx = contextFor(tree.root);

  const firstOpen = await provider.open(ctx);
  assert.equal(firstOpen.status, "ready");
  const firstSearch = await provider.search(ctx, { term: "report" });
  assert.ok(firstSearch.status === "ok");
  assert.equal(firstSearch.value.items[0]?.provenance.revision, "gen-1");
  assert.equal(countVerb(runner, "status"), 1);

  const freshCall = { ...ctx, callId: "call-fresh-same-signal" };
  assert.equal((await provider.open(freshCall)).status, "ready");
  const secondSearch = await provider.search(freshCall, { term: "report" });
  assert.ok(secondSearch.status === "ok");
  assert.equal(secondSearch.value.items[0]?.provenance.revision, "gen-2");
  assert.equal(countVerb(runner, "status"), 2);

  const freshSignal = { ...ctx, signal: new AbortController().signal };
  assert.equal((await provider.open(freshSignal)).status, "ready");
  const thirdSearch = await provider.search(freshSignal, { term: "report" });
  assert.ok(thirdSearch.status === "ok");
  assert.equal(thirdSearch.value.items[0]?.provenance.revision, "gen-3");
  assert.equal(countVerb(runner, "status"), 3);
});

test("concurrent logical requests each probe status and keep their own snapshot", async (t) => {
  const tree = readyTree();
  t.after(() => tree.cleanup());
  let statusCalls = 0;
  let releaseSecond = (): void => undefined;
  const secondStarted = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  let resolveFirst: ((value: ReturnType<typeof commandResult>) => void) | undefined;
  let resolveSecond: ((value: ReturnType<typeof commandResult>) => void) | undefined;
  const runner = scriptedRunner((_command, request) => {
    switch (request.args[0]) {
      case "status": {
        statusCalls += 1;
        if (statusCalls === 1) {
          return new Promise<ReturnType<typeof commandResult>>((resolve) => {
            resolveFirst = resolve;
          });
        }
        if (statusCalls === 2) {
          releaseSecond();
          return new Promise<ReturnType<typeof commandResult>>((resolve) => {
            resolveSecond = resolve;
          });
        }
        return commandResult({ stdout: statusPayload(tree.root, { lastIndexed: "unexpected-extra-probe" }) });
      }
      case "query":
        return commandResult({ stdout: queryPayload() });
      default:
        throw new Error(`unexpected codegraph call: ${request.args.join(" ")}`);
    }
  });
  const provider = createCodegraphProvider({ runner });
  const ctxA = contextFor(tree.root, { callId: "call-a" });
  const ctxB = contextFor(tree.root, { callId: "call-b", signal: new AbortController().signal });

  const openA = provider.open(ctxA);
  const openB = provider.open(ctxB);
  await secondStarted;
  assert.equal(countVerb(runner, "status"), 2, "both concurrent requests spawned their own probe");
  resolveFirst?.(commandResult({ stdout: statusPayload(tree.root, { lastIndexed: "gen-a" }) }));
  resolveSecond?.(commandResult({ stdout: statusPayload(tree.root, { lastIndexed: "gen-b" }) }));

  const [openedA, openedB] = await Promise.all([openA, openB]);
  assert.ok(openedA.status === "ready" && openedA.index.lastIndexed === "gen-a");
  assert.ok(openedB.status === "ready" && openedB.index.lastIndexed === "gen-b");

  const [searchA, searchB] = await Promise.all([
    provider.search(ctxA, { term: "report" }),
    provider.search(ctxB, { term: "report" }),
  ]);
  assert.ok(searchA.status === "ok" && searchA.value.items[0]?.provenance.revision === "gen-a");
  assert.ok(searchB.status === "ok" && searchB.value.items[0]?.provenance.revision === "gen-b");
  assert.equal(countVerb(runner, "status"), 2, "subsequent operations reuse their own request snapshot");
  assert.equal(countVerb(runner, "query"), 2);
});

test("a late status from another call with the same signal does not overwrite the newer call", async (t) => {
  const tree = readyTree();
  t.after(() => tree.cleanup());
  let statusCalls = 0;
  let releaseOld = (): void => undefined;
  const oldStarted = new Promise<void>((resolve) => {
    releaseOld = resolve;
  });
  let resolveOld: ((value: ReturnType<typeof commandResult>) => void) | undefined;
  const runner = scriptedRunner((_command, request) => {
    switch (request.args[0]) {
      case "status": {
        statusCalls += 1;
        if (statusCalls === 1) {
          releaseOld();
          return new Promise<ReturnType<typeof commandResult>>((resolve) => {
            resolveOld = resolve;
          });
        }
        if (statusCalls === 2) {
          return commandResult({ stdout: statusPayload(tree.root, { lastIndexed: "new" }) });
        }
        return commandResult({ stdout: statusPayload(tree.root, { lastIndexed: "later" }) });
      }
      case "query":
        return commandResult({ stdout: queryPayload() });
      default:
        throw new Error(`unexpected codegraph call: ${request.args.join(" ")}`);
    }
  });
  const provider = createCodegraphProvider({ runner });
  const signal = new AbortController().signal;
  const oldCtx = contextFor(tree.root, { callId: "call-old", signal });
  const newCtx = contextFor(tree.root, { callId: "call-new", signal });

  const oldOpen = provider.open(oldCtx);
  await oldStarted;
  assert.equal(countVerb(runner, "status"), 1);
  assert.equal((await provider.open(newCtx)).status, "ready");
  const firstNew = await provider.search(newCtx, { term: "report" });
  assert.ok(firstNew.status === "ok");
  assert.equal(firstNew.value.items[0]?.provenance.revision, "new");
  assert.equal(countVerb(runner, "status"), 2);

  resolveOld?.(commandResult({ stdout: statusPayload(tree.root, { lastIndexed: "old" }) }));
  const openedOld = await oldOpen;
  assert.ok(openedOld.status === "ready" && openedOld.index.lastIndexed === "old");

  const secondNew = await provider.search(newCtx, { term: "report" });
  assert.ok(secondNew.status === "ok");
  assert.equal(secondNew.value.items[0]?.provenance.revision, "new", "the late old status did not replace the new snapshot");
  assert.equal(countVerb(runner, "status"), 2);
  assert.equal(countVerb(runner, "query"), 2);
});

test("mutations invalidate the snapshot and publish the post-mutation ready status", async (t) => {
  const tree = readyTree();
  t.after(() => tree.cleanup());
  let phase: "pre" | "post" = "pre";
  const runner = scriptedRunner((_command, request) => {
    switch (request.args[0]) {
      case "status":
        return commandResult({
          stdout: statusPayload(tree.root, { lastIndexed: phase === "pre" ? "old" : "new" }),
        });
      case "sync":
        phase = "post";
        return commandResult();
      case "query":
        return commandResult({ stdout: queryPayload() });
      default:
        throw new Error(`unexpected codegraph call: ${request.args.join(" ")}`);
    }
  });
  const provider = createCodegraphProvider({ runner });
  const ctx = contextFor(tree.root);

  const opened = await provider.open(ctx);
  assert.ok(opened.status === "ready" && opened.index.lastIndexed === "old");
  const synced = await provider.synchronize(ctx);
  assert.equal(synced.status, "ok", JSON.stringify(synced));
  const searched = await provider.search(ctx, { term: "report" });
  assert.equal(searched.status, "ok", JSON.stringify(searched));
  assert.ok(searched.status === "ok");
  assert.equal(searched.value.items[0]?.provenance.revision, "new");

  assert.deepEqual(verbs(runner), ["status", "sync", "status", "query"]);
  assert.equal(countVerb(runner, "sync"), 1);
});

test("failed or cancelled sync invalidates the snapshot before the next operation", async (t) => {
  const scenarios: readonly {
    readonly label: string;
    readonly sync: () => ReturnType<typeof commandResult>;
    readonly expected: string;
  }[] = [
    { label: "cancelled", sync: () => commandResult({ cancelled: true }), expected: "cancelled" },
    { label: "timeout", sync: () => commandResult({ timedOut: true }), expected: "timeout" },
    { label: "exit failure", sync: () => commandResult({ exitCode: 1, stderr: "sync failed" }), expected: "backend-failure" },
    { label: "spawn failure", sync: () => commandResult({ exitCode: null, spawnErrorCode: "ENOENT" }), expected: "backend-failure" },
  ];
  for (const scenario of scenarios) {
    const tree = readyTree();
    t.after(() => tree.cleanup());
    let postSync = false;
    const runner = scriptedRunner((_command, request) => {
      switch (request.args[0]) {
        case "status":
          return commandResult({
            stdout: statusPayload(tree.root, { lastIndexed: postSync ? "after" : "old" }),
          });
        case "sync":
          postSync = true;
          return scenario.sync();
        case "query":
          return commandResult({ stdout: queryPayload() });
        default:
          throw new Error(`unexpected codegraph call: ${request.args.join(" ")}`);
      }
    });
    const provider = createCodegraphProvider({ runner });
    const ctx = contextFor(tree.root);

    assert.equal((await provider.open(ctx)).status, "ready", `${scenario.label}: open`);
    const synced = await provider.synchronize(ctx);
    assert.equal(synced.status, scenario.expected, `${scenario.label}: sync outcome`);
    const searched = await provider.search(ctx, { term: "report" });
    assert.equal(searched.status, "ok", `${scenario.label}: search`);
    assert.ok(searched.status === "ok");
    assert.equal(searched.value.items[0]?.provenance.revision, "after", `${scenario.label}: fresh post-sync status`);
    assert.deepEqual(verbs(runner), ["status", "sync", "status", "query"], `${scenario.label}: verbs`);
  }
});

test("lazy init publishes its post-init ready status and later operations reuse it", async (t) => {
  const tree = makeTempTree();
  t.after(() => tree.cleanup());
  tree.write("src/format.ts", FORMAT);
  let initialized = false;
  const runner = scriptedRunner((_command, request) => {
    switch (request.args[0]) {
      case "status":
        return commandResult({
          stdout: statusPayload(tree.root, {
            initialized,
            ...(initialized ? { lastIndexed: "built" } : {}),
          }),
        });
      case "init":
        initialized = true;
        return commandResult();
      case "query":
        return commandResult({ stdout: queryPayload() });
      default:
        throw new Error(`unexpected codegraph call: ${request.args.join(" ")}`);
    }
  });
  const provider = createCodegraphProvider({ runner, allowLazyIndex: true });
  const ctx = contextFor(tree.root);

  const opened = await provider.open(ctx);
  assert.equal(opened.status, "ready", JSON.stringify(opened));
  const searched = await provider.search(ctx, { term: "report" });
  assert.equal(searched.status, "ok", JSON.stringify(searched));
  assert.ok(searched.status === "ok");
  assert.equal(searched.value.items[0]?.provenance.revision, "built");
  assert.deepEqual(verbs(runner), ["status", "init", "status", "query"]);
  assert.equal(countVerb(runner, "status"), 2);
});

test("dirty, rebuilding, failed, uninitialized and unparseable statuses are not cached as ready", async (t) => {
  const cases: readonly {
    readonly label: string;
    readonly status: (root: string) => ReturnType<typeof commandResult>;
    readonly open: string;
    readonly search: string;
    readonly query: boolean;
  }[] = [
    {
      label: "dirty",
      status: (root) => commandResult({ stdout: statusPayload(root, { pending: { added: 0, modified: 1, removed: 0 } }) }),
      open: "dirty",
      search: "partial",
      query: true,
    },
    {
      label: "rebuilding",
      status: (root) =>
        commandResult({ stdout: statusPayload(root, { state: "indexing", rebuildInProgress: true }) }),
      open: "degraded",
      search: "partial",
      query: true,
    },
    {
      label: "failed",
      status: (root) => commandResult({ stdout: statusPayload(root, { state: "failed" }) }),
      open: "failed",
      search: "partial",
      query: true,
    },
    {
      label: "uninitialized",
      status: (root) => commandResult({ stdout: statusPayload(root, { initialized: false }) }),
      open: "missing",
      search: "backend-failure",
      query: false,
    },
    {
      label: "unparseable",
      status: () => commandResult({ stdout: "not json" }),
      open: "failed",
      search: "backend-failure",
      query: false,
    },
  ];
  for (const scenario of cases) {
    const tree = readyTree();
    t.after(() => tree.cleanup());
    const calls: string[] = [];
    const runner = scriptedRunner((_command, request) => {
      const verb = request.args[0] ?? "";
      calls.push(verb);
      if (verb === "status") return scenario.status(tree.root);
      if (verb === "query") return commandResult({ stdout: queryPayload() });
      throw new Error(`${scenario.label}: unexpected codegraph call: ${request.args.join(" ")}`);
    });
    const provider = createCodegraphProvider({ runner, syncBeforeQuery: false });
    const ctx = contextFor(tree.root);
    const opened = await provider.open(ctx);
    assert.equal(opened.status, scenario.open, `${scenario.label}: open`);
    const searched = await provider.search(ctx, { term: "report" });
    assert.equal(searched.status, scenario.search, `${scenario.label}: search`);
    assert.equal(calls.filter((verb) => verb === "status").length, 2, `${scenario.label}: fresh probe on search`);
    assert.equal(calls.includes("init"), false, `${scenario.label}: no init`);
    assert.equal(calls.includes("sync"), false, `${scenario.label}: no sync`);
    assert.equal(calls.includes("query"), scenario.query, `${scenario.label}: query only when index is usable`);
  }
});

test("cached ready status still refuses a foreign binding replacement without querying or mutating", async (t) => {
  const tree = readyTree();
  const foreign = makeTempTree("pi-cg-status-foreign-");
  t.after(() => {
    tree.cleanup();
    foreign.cleanup();
  });
  const sentinel = foreign.write("kept/sentinel", "keep");
  const sentinelHash = sha256Hex(readFileSync(sentinel));
  const runner = scriptedRunner((_command, request) => {
    switch (request.args[0]) {
      case "status":
        return commandResult({ stdout: statusPayload(tree.root) });
      case "query":
      case "callers":
      case "init":
      case "sync":
        throw new Error(`foreign binding must never run ${request.args[0] ?? ""}`);
      default:
        throw new Error(`unexpected codegraph call: ${request.args.join(" ")}`);
    }
  });
  const provider = createCodegraphProvider({ runner, allowLazyIndex: true });
  const ctx = contextFor(tree.root);
  assert.equal((await provider.open(ctx)).status, "ready");

  rmSync(join(tree.root, ".codegraph"), { recursive: true, force: true });
  symlinkSync(foreign.root, join(tree.root, ".codegraph"), "dir");

  const searched = await provider.search(ctx, { term: "report" });
  assert.equal(searched.status, "denied", JSON.stringify(searched));
  assert.ok(searched.status === "denied");
  assert.equal(searched.reason, "unresolvable");
  assert.match(searched.detail, /refus/i);
  const related = await provider.relationships(ctx, { direction: "callers", symbol: "Format.Price" });
  assert.equal(related.status, "denied", JSON.stringify(related));

  assert.equal(verbs(runner).every((verb) => verb === "status"), true, JSON.stringify(verbs(runner)));
  assert.equal(readlinkSync(join(tree.root, ".codegraph")), foreign.root);
  assert.equal(sha256Hex(readFileSync(sentinel)), sentinelHash);
});

test("cached ready status never bypasses current-source range verification", async (t) => {
  const tree = readyTree();
  t.after(() => tree.cleanup());
  const runner = readyRunner(tree.root);
  const provider = createCodegraphProvider({ runner });
  const ctx = contextFor(tree.root);
  assert.equal((await provider.open(ctx)).status, "ready");

  writeFileSync(join(tree.root, "src/format.ts"), "export function shrunk(): void {}\n");
  const searched = await provider.search(ctx, { term: "report" });
  assert.equal(searched.status, "stale", JSON.stringify(searched));
  assert.ok(searched.status === "stale");
  assert.deepEqual(searched.value.items, []);
  assert.equal(searched.stale[0]?.relativePath, "src/format.ts");
  assert.equal(searched.stale[0]?.reason, "range-out-of-bounds");
  assert.deepEqual(verbs(runner), ["status", "status", "query"]);
});

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function verifierSetup(t: TestContext) {
  const tree = makeTempTree();
  t.after(() => tree.cleanup());
  mkdirSync(tree.path(".codegraph"));
  tree.write("src/format.ts", "export function report() { return 1; }\n");
  const status = (rev: string | null, version: string | null = "1.6.7", initialized = true) =>
    commandResult({
      stdout: JSON.stringify({
        initialized,
        projectPath: tree.root,
        ...(version === null ? {} : { version }),
        lastIndexed: initialized ? rev : null,
        fileCount: 1,
        nodeCount: 1,
        edgeCount: 0,
        languages: ["typescript"],
        pendingChanges: { added: 0, modified: 0, removed: 0 },
        rebuildInProgress: false,
        index: { state: "complete", builtWithVersion: "1.6.7", reindexRecommended: false },
      }),
    });
  return { tree, ctx: contextFor(tree.root), status };
}

function marker(outcome: unknown): string | undefined {
  if (typeof outcome !== "object" || outcome === null) return undefined;
  const value = (outcome as { value?: unknown }).value;
  if (typeof value !== "object" || value === null) return undefined;
  const last = (value as { lastIndexed?: unknown }).lastIndexed;
  return typeof last === "string" ? last : undefined;
}

for (const cross of [false, true]) {
  test(`late ready probe after ${cross ? "concurrent request sync" : "newer same-request read"} cannot republish old status`, async (t) => {
    const { ctx, status } = verifierSetup(t);
    const started = gate<void>();
    const finish = gate<ReturnType<typeof commandResult>>();
    let n = 0;
    let rev = "old";
    const runner = scriptedRunner((_command, request) => {
      if (request.args[0] === "sync") {
        rev = "new";
        return commandResult();
      }
      assert.equal(request.args[0], "status");
      if (++n === 1) {
        started.resolve();
        return finish.promise;
      }
      return status(rev);
    });
    const p = createCodegraphProvider({ runner });
    const late = p.status(ctx);
    await started.promise;
    if (cross) {
      assert.equal(
        (await p.synchronize({ ...ctx, callId: "sync", signal: new AbortController().signal })).status,
        "ok",
      );
    } else {
      rev = "new";
      assert.equal(marker(await p.status({ ...ctx, deadlineMs: 4000 })), "new");
    }
    finish.resolve(status("old"));
    await late;
    const next = await p.status(ctx);
    assert.equal(marker(next), "new");
  });
}

test("same-path local directory replacement invalidates ready status", async (t) => {
  const { tree, ctx, status } = verifierSetup(t);
  let old = true;
  const runner = scriptedRunner(() => (old ? status("old") : status(null, "1.6.7", false)));
  const p = createCodegraphProvider({ runner });
  assert.equal((await p.open(ctx)).status, "ready");
  renameSync(tree.path(".codegraph"), tree.path("saved-index"));
  mkdirSync(tree.path(".codegraph"));
  old = false;
  const next = await p.open(ctx);
  assert.equal(next.status, "missing");
});

test("an aborted or exhausted context never receives a cached ready status", async (t) => {
  const tree = readyTree();
  t.after(() => tree.cleanup());
  const runner = scriptedRunner((_command, request) => {
    if (request.args[0] !== "status") throw new Error(`unexpected codegraph call: ${request.args.join(" ")}`);
    if (request.signal?.aborted === true) return commandResult({ cancelled: true });
    if (request.timeoutMs !== undefined && request.timeoutMs <= 1) return commandResult({ timedOut: true });
    return commandResult({ stdout: statusPayload(tree.root) });
  });
  const provider = createCodegraphProvider({ runner });
  const controller = new AbortController();
  const ctx = contextFor(tree.root, { signal: controller.signal });
  assert.equal((await provider.open(ctx)).status, "ready");

  const exhausted = await provider.status({ ...ctx, deadlineMs: 1 });
  assert.equal(exhausted.status, "timeout", JSON.stringify(exhausted));

  controller.abort();
  const aborted = await provider.status(ctx);
  assert.equal(aborted.status, "cancelled", JSON.stringify(aborted));
});
