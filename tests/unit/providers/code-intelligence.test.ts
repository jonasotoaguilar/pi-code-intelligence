/**
 * CIE StructuralProvider adapter (T6): real temp JS/TS workspaces through the
 * safe snapshot loader + CIE query layer; exact refs/hashes, honest
 * partial/degraded/degraded states, cancellation, synchronize, close, and
 * fallback delegation only on terminal CIE outcomes.
 */

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

import type { EvidenceOutcome, ProviderOpenResult } from "../../../contracts/evidence.ts";
import type { StructuralProvider } from "../../../contracts/ports.ts";
import { createCodeIntelligenceProvider } from "../../../lib/providers/code-intelligence.ts";
import { createCieIndexManager } from "../../../lib/code-intelligence/indexer.ts";
import { loadWorkspaceSnapshot } from "../../../lib/code-intelligence/snapshot.ts";
import type { SyntaxAstBackend } from "../../../lib/code-intelligence/syntax.ts";
import { loadDefaultMultilangBackend } from "../../../lib/code-intelligence/syntax-multilang.ts";
import { loadDefaultAstGrepBackend } from "../../../lib/pi/tools/rewrite-ast.ts";
import { contextFor, makeTempTree, sha256Hex, workspaceFor, type TempTree } from "../workspace/support.ts";

const DISPLAY = `export function stringify(value: unknown): string {\n  return JSON.stringify(value);\n}\nexport interface DisplayOptions { pretty?: boolean }\n`;
const BARREL = `export { stringify } from "./display";\n`;
const USER = `import { stringify as s } from "./display";\nexport function show(v: unknown) {\n  const a = s(v);\n  const b = JSON.stringify(v);\n  return a + b;\n}\n`;
const BARREL_USER = `import { stringify } from "./barrel";\nexport const viaBarrel = stringify({});\n`;
const IMPORT_ONLY = `import { stringify } from "./display";\nexport const alias = stringify;\n`;
const HOST = `import { stringify } from "./display";\nexport function render(v: unknown) {\n  return stringify(v);\n}\n`;
const SHOW_TEST = `import { stringify as ts } from "./display";\nexport function check(v: unknown) {\n  return ts(v);\n}\n`;

function fixture(): TempTree {
  const tree = makeTempTree();
  tree.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
  tree.write("src/display.ts", DISPLAY);
  tree.write("src/barrel.ts", BARREL);
  tree.write("src/user.ts", USER);
  tree.write("src/barrel-user.ts", BARREL_USER);
  tree.write("src/import-only.ts", IMPORT_ONLY);
  tree.write("src/host.ts", HOST);
  tree.write("src/show.test.ts", SHOW_TEST);
  return tree;
}

function valued(outcome: EvidenceOutcome): Extract<EvidenceOutcome, { value: unknown }> {
  assert.ok("value" in outcome, `expected valued outcome, got ${outcome.status}`);
  return outcome as Extract<EvidenceOutcome, { value: unknown }>;
}

describe("createCodeIntelligenceProvider: capabilities/open/status", () => {
  test("capabilities are honest and snapshot is typed-unsupported", async () => {
    const provider = createCodeIntelligenceProvider();
    const caps = provider.capabilities();
    assert.deepEqual(
      { ...caps, languages: [...caps.languages].sort() },
      {
        search: true,
        inspect: true,
        relationships: true,
        impact: true,
        sync: true,
        consistentSnapshot: false,
        cancellation: true,
        languages: ["javascript", "typescript"],
      },
    );
    const tree = fixture();
    try {
      const snap = await provider.snapshot(contextFor(tree.root));
      assert.deepEqual(snap.status, "unsupported");
      assert.ok(snap.status === "unsupported" && snap.capability === "consistentSnapshot");
    } finally {
      tree.cleanup();
    }
  });

  test("open ready on a clean fixture; status reports observed files/languages", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const opened: ProviderOpenResult = await provider.open(contextFor(tree.root));
      assert.equal(opened.status, "ready");
      assert.ok(opened.status === "ready");
      assert.equal(opened.index.initialized, true);
      assert.equal(opened.index.state, "ready");
      assert.equal(opened.index.counts?.files, 8);
      assert.deepEqual([...opened.index.languages], ["typescript"]);

      const status = await provider.status(contextFor(tree.root));
      assert.equal(status.status, "ok");
      assert.ok(status.status === "ok" && status.value.state === "ready");
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("open degrades (never ready-complete) when the snapshot skipped/truncated content", async () => {
    const tree = fixture();
    try {
      writeFileSync(join(tree.root, "src/binary.ts"), Buffer.from([0x61, 0x00, 0x62]));
      const provider = createCodeIntelligenceProvider();
      const opened = await provider.open(contextFor(tree.root));
      assert.equal(opened.status, "degraded");
      assert.ok(opened.status === "degraded" && opened.detail.includes("snapshot-skipped-binary:src/binary.ts"));

      const search = await provider.search(contextFor(tree.root), { term: "stringify" });
      assert.equal(search.status, "partial");
    } finally {
      tree.cleanup();
    }
  });

  test("open/search deny outside the authorized scope; missing root is missing-index", async () => {
    const tree = fixture();
    const other = makeTempTree();
    try {
      const provider = createCodeIntelligenceProvider();
      const deniedCtx = contextFor(tree.root, { readRoots: [other.root] });
      const opened = await provider.open(deniedCtx);
      assert.equal(opened.status, "failed");
      assert.ok(opened.status === "failed" && opened.detail.includes("denied"));

      const search = await provider.search(deniedCtx, { term: "stringify" });
      assert.equal(search.status, "denied");
      assert.ok(search.status === "denied" && search.reason === "outside-scope");

      const missingCtx = contextFor(join(other.root, "does-not-exist"));
      const missingOpen = await createCodeIntelligenceProvider().open(missingCtx);
      assert.equal(missingOpen.status, "missing");
      const missingSearch = await createCodeIntelligenceProvider().search(missingCtx, { term: "stringify" });
      assert.equal(missingSearch.status, "backend-failure");
      assert.ok(missingSearch.status === "backend-failure" && missingSearch.reason === "missing-index");
    } finally {
      tree.cleanup();
      other.cleanup();
    }
  });
});

describe("createCodeIntelligenceProvider: search", () => {
  test("declaration search returns exact verified symbol evidence (hash, lines, signature)", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const outcome = await provider.search(contextFor(tree.root), { term: "stringify" });
      assert.equal(outcome.status, "ok");
      const value = valued(outcome).value as { items: readonly Record<string, unknown>[] };
      const decl = value.items.find((i) => i["kind"] === "symbol" && i["name"] === "stringify" && i["symbolKind"] === "function");
      assert.ok(decl, "expected a function symbol item for stringify");
      assert.equal(decl["signature"], "function stringify(value: unknown): string");
      const refs = decl["refs"] as readonly Record<string, unknown>[];
      assert.equal(refs[0]?.["relativePath"], "src/display.ts");
      assert.equal(refs[0]?.["startLine"], 1);
      assert.equal(refs[0]?.["endLine"], 3);
      assert.equal(refs[0]?.["contentHash"], sha256Hex(DISPLAY));
      assert.equal(decl["confidence"], "verified");
      assert.equal(decl["freshness"], "current");
      const prov = decl["provenance"] as Record<string, unknown>;
      assert.equal(prov["provider"], "cie");
      assert.equal(provider.providerName, "cie", "the CIE composition reports itself as cie");
    } finally {
      tree.cleanup();
    }
  });

  test("kind filter, limit, and honest no-matches", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const iface = await provider.search(contextFor(tree.root), { term: "DisplayOptions", kind: "interface" });
      assert.equal(iface.status, "ok");
      const ifaceItems = (valued(iface).value as { items: readonly Record<string, unknown>[] }).items;
      assert.ok(ifaceItems.some((i) => i["name"] === "DisplayOptions" && i["symbolKind"] === "interface"));

      const none = await provider.search(contextFor(tree.root), { term: "noSuchSymbolAnywhere" });
      assert.equal(none.status, "no-matches");
      const noneValue = valued(none).value as { items: readonly unknown[]; completeness: string };
      assert.equal(noneValue.items.length, 0);
      assert.equal(noneValue.completeness, "complete-within-scope");

      const limited = await provider.search(contextFor(tree.root), { term: "stringify", limit: 1 });
      const limitedItems = (valued(limited).value as { items: readonly unknown[] }).items;
      assert.equal(limitedItems.length, 1);
    } finally {
      tree.cleanup();
    }
  });

  test("a capped inferred segment search does not claim complete coverage", async () => {
    const tree = makeTempTree();
    const provider = createCodeIntelligenceProvider();
    try {
      tree.write("lib.ts", "export function hydrateSession() {}\nexport function rotateSession() {}\n");
      const { value } = valued(await provider.search(contextFor(tree.root), { term: "session", limit: 1 }));
      assert.equal(value.items[0]?.confidence, "inferred");
      assert.notEqual(value.completeness, "complete-within-scope");
      assert.ok(value.limits.some((l) => /limit|truncat/i.test(l)), JSON.stringify(value.limits));
    } finally {
      await provider.close();
      tree.cleanup();
    }
  });
});

describe("createCodeIntelligenceProvider: relationships and impact", () => {
  test("callers: direct calls, via-re-export calls, and import-only references with exact refs", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const outcome = await provider.relationships(contextFor(tree.root), {
        direction: "callers",
        symbol: "stringify",
        limit: 50,
      });
      assert.equal(outcome.status, "ok");
      const items = (valued(outcome).value as { items: readonly Record<string, unknown>[] }).items;
      const relations = items.filter((i) => i["kind"] === "relation");
      const calls = relations.filter((i) => i["relation"] === "calls");
      const refs = relations.filter((i) => i["relation"] === "references");

      const direct = calls.find((i) => String(i["id"]).includes(":direct:src/user.ts:"));
      assert.ok(direct, "expected direct caller in src/user.ts");
      assert.equal(direct["to"], "stringify");
      const directRefs = direct["refs"] as readonly Record<string, unknown>[];
      assert.equal(directRefs[0]?.["startLine"], 3);
      assert.equal(directRefs[0]?.["contentHash"], sha256Hex(USER));

      const via = calls.find((i) => String(i["id"]).includes(":re-export:src/barrel-user.ts:"));
      assert.ok(via, "expected via-re-export caller in src/barrel-user.ts");

      const testCaller = calls.find((i) => String(i["id"]).includes("src/show.test.ts"));
      assert.ok(testCaller, "expected test caller");

      assert.ok(!calls.some((i) => String(i["id"]).includes("JSON.stringify")), "decoy must never be a caller");
      assert.ok(
        refs.some((i) => String(i["id"]).includes("src/import-only.ts")),
        "import-only file must appear as a references edge, not a call",
      );
    } finally {
      tree.cleanup();
    }
  });

  test("callees are syntactic and always partial; unknown symbol is partial/unresolved", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const callees = await provider.relationships(contextFor(tree.root), {
        direction: "callees",
        symbol: "render",
        limit: 50,
      });
      assert.equal(callees.status, "partial");
      const calleeItems = (valued(callees).value as { items: readonly Record<string, unknown>[] }).items;
      assert.ok(calleeItems.some((i) => i["kind"] === "relation" && i["from"] === "render" && i["to"] === "stringify"));

      const unknown = await provider.relationships(contextFor(tree.root), {
        direction: "callers",
        symbol: "noSuchSymbolAnywhere",
      });
      assert.equal(unknown.status, "partial");
      const unknownValue = valued(unknown).value as { items: readonly unknown[]; unresolved: readonly string[] };
      assert.equal(unknownValue.items.length, 0);
      assert.ok(unknownValue.unresolved.some((u) => u.includes("noSuchSymbolAnywhere")));
    } finally {
      tree.cleanup();
    }
  });

  test("luau: .luaurc alias from disk resolves @Packages requires end-to-end (no missing-file)", async () => {
    const tree = makeTempTree();
    const provider = createCodeIntelligenceProvider();
    try {
      tree.write(".luaurc", JSON.stringify({ aliases: { Packages: "src/packages/" } }) + "\n");
      tree.write("src/packages/foo.luau", "local function foo() return 1 end\nreturn { foo = foo }\n");
      tree.write("src/main.luau", "local M = require(\"@Packages/foo\")\nlocal function main()\n  return M.foo()\nend\n");
      const ctx = contextFor(tree.root);
      const outcome = await provider.relationships(ctx, { direction: "callers", symbol: "foo", limit: 50 });
      const text = JSON.stringify(outcome);
      assert.ok(!text.includes("missing-file"), text.slice(0, 600));
      assert.ok("value" in outcome, text.slice(0, 600));
      const items = (valued(outcome).value as { items: readonly Record<string, unknown>[] }).items;
      const calls = items.filter((i) => i["kind"] === "relation" && i["relation"] === "calls");
      assert.ok(
        calls.some((i) => ((i["refs"] as readonly Record<string, unknown>[])[0]?.["relativePath"]) === "src/main.luau"),
        JSON.stringify(calls),
      );
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("r: DESCRIPTION workspace package binds its callers; library(stats) decoy never becomes a calls relation or ok", async () => {
    const tree = makeTempTree();
    const provider = createCodeIntelligenceProvider();
    try {
      tree.write("DESCRIPTION", "Package: testpackage\nVersion: 0.1.0\n");
      tree.write("R/utils.R", "create_data_frame <- function(n = 100) { n }\nmedian <- function(x) { 1 }\n");
      tree.write("examples/analysis.R", "library(testpackage)\nsample_data <- create_data_frame(n = 50)\n");
      tree.write("decoy.R", "library(stats)\nm <- median(c(1, 2))\n");
      const ctx = contextFor(tree.root);
      const positive = await provider.relationships(ctx, { direction: "callers", symbol: "create_data_frame", limit: 50 });
      assert.equal(positive.status, "ok", JSON.stringify(positive).slice(0, 600));
      const posItems = (valued(positive).value as { items: readonly Record<string, unknown>[] }).items;
      assert.ok(
        posItems.some((i) => i["kind"] === "relation" && i["relation"] === "calls" && ((i["refs"] as readonly Record<string, unknown>[])[0]?.["relativePath"]) === "examples/analysis.R"),
        JSON.stringify(posItems),
      );
      const decoy = await provider.relationships(ctx, { direction: "callers", symbol: "median", limit: 50 });
      assert.notEqual(decoy.status, "ok", JSON.stringify(decoy).slice(0, 600));
      const decoyItems = "value" in decoy ? (valued(decoy).value as { items: readonly Record<string, unknown>[] }).items : [];
      assert.ok(
        !decoyItems.some((i) => i["kind"] === "relation" && i["relation"] === "calls" && ((i["refs"] as readonly Record<string, unknown>[])[0]?.["relativePath"]) === "decoy.R"),
        JSON.stringify(decoyItems),
      );
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("r: multi-package attribution — alphapkg load/qualifier never attribute to betapkg", async () => {
    const tree = makeTempTree();
    const provider = createCodeIntelligenceProvider();
    try {
      tree.write("alphapkg/DESCRIPTION", "Package: alphapkg\n");
      tree.write("alphapkg/R/alpha.R", "alphaOnly <- function() { 1 }\n");
      tree.write("betapkg/DESCRIPTION", "Package: betapkg\n");
      tree.write("betapkg/R/beta.R", "betaOnly <- function() { 2 }\n");
      tree.write("caller.R", [
        "library(alphapkg)",
        "a <- alphaOnly()",
        "b <- betaOnly()",
        "c <- alphapkg::betaOnly()",
        "d <- alphapkg::alphaOnly()",
        "e <- betapkg::betaOnly()",
        "",
      ].join("\n"));
      const ctx = contextFor(tree.root);
      const callLines = (outcome: Awaited<ReturnType<typeof provider.relationships>>): readonly number[] => {
        if (!("value" in outcome)) return [];
        const items = (valued(outcome).value as { items: readonly Record<string, unknown>[] }).items;
        return items
          .filter((i) => i["kind"] === "relation" && i["relation"] === "calls")
          .flatMap((i) => (i["refs"] as readonly Record<string, unknown>[]).map((r) => Number(r["startLine"])))
          .sort();
      };
      const beta = await provider.relationships(ctx, { direction: "callers", symbol: "betaOnly", limit: 50 });
      assert.deepEqual(callLines(beta), [6], `only betapkg::betaOnly (line 6) may attribute: ${JSON.stringify(beta).slice(0, 800)}`);
      assert.equal(beta.status, "partial", `unresolved alphapkg sites must stay honest: ${JSON.stringify(beta).slice(0, 800)}`);
      const alpha = await provider.relationships(ctx, { direction: "callers", symbol: "alphaOnly", limit: 50 });
      assert.deepEqual(callLines(alpha), [2, 5], JSON.stringify(alpha).slice(0, 800));
      assert.equal(alpha.status, "ok", JSON.stringify(alpha).slice(0, 800));
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("impact is always partial with depth limits honored", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const outcome = await provider.impact(contextFor(tree.root), { symbol: "stringify", depth: 3, limit: 50 });
      assert.equal(outcome.status, "partial");
      assert.ok(outcome.status === "partial" && outcome.limits.some((l) => l.includes("impact-transitive-depth-not-traversed:3")));
      const items = (valued(outcome).value as { items: readonly Record<string, unknown>[] }).items;
      assert.ok(items.length > 0);
      assert.ok(items.some((i) => String(i["id"]).includes("src/user.ts")));
      assert.ok(items.some((i) => String(i["id"]).includes("src/barrel-user.ts")));
    } finally {
      tree.cleanup();
    }
  });
});

describe("createCodeIntelligenceProvider: inspect, sync, close, cancellation", () => {
  test("inspect: fresh ok, edited file stale, missing path stale, denied scope denied", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const ctx = contextFor(tree.root);
      const search = await provider.search(ctx, { term: "stringify" });
      const items = (valued(search).value as { items: readonly Record<string, unknown>[] }).items;
      const decl = items.find((i) => i["symbolKind"] === "function") as { refs: readonly Record<string, unknown>[] };
      const ref = {
        workspaceId: "ws-unit",
        relativePath: String(decl.refs[0]?.["relativePath"]),
        contentHash: String(decl.refs[0]?.["contentHash"]),
        startLine: Number(decl.refs[0]?.["startLine"]),
        endLine: Number(decl.refs[0]?.["endLine"]),
        symbol: "stringify",
      };

      const fresh = await provider.inspect(ctx, ref);
      assert.equal(fresh.status, "ok");
      const freshItems = (valued(fresh).value as { items: readonly Record<string, unknown>[] }).items;
      assert.equal(freshItems[0]?.["kind"], "source");
      assert.ok(String(freshItems[0]?.["text"]).includes("export function stringify"));

      tree.write("src/display.ts", DISPLAY.replace("stringify", "renamedStringify"));
      const stale = await provider.inspect(ctx, ref);
      assert.equal(stale.status, "stale");

      const missing = await provider.inspect(ctx, { ...ref, relativePath: "src/gone.ts" });
      assert.equal(missing.status, "stale");

      const denied = await provider.inspect(contextFor(tree.root, { readRoots: [] }), ref);
      assert.equal(denied.status, "denied");
    } finally {
      tree.cleanup();
    }
  });

  test("synchronize reloads the snapshot so edits become searchable; close clears caches", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const ctx = contextFor(tree.root);
      const before = await provider.search(ctx, { term: "brandNewExport" });
      assert.equal(before.status, "no-matches");

      tree.write("src/extra.ts", "export function brandNewExport(): number { return 42; }\n");
      const sync = await provider.synchronize(ctx);
      assert.equal(sync.status, "ok");
      assert.ok(sync.status === "ok" && sync.value.pendingBefore.added === 1);

      const after = await provider.search(ctx, { term: "brandNewExport" });
      assert.equal(after.status, "ok");

      await provider.close();
      const reopened = await provider.open(ctx);
      assert.equal(reopened.status, "ready");
    } finally {
      tree.cleanup();
    }
  });

  test("aborted signal cancels and a spent deadline times out instead of answering", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const controller = new AbortController();
      controller.abort();
      const cancelled = await provider.search(contextFor(tree.root, { signal: controller.signal }), { term: "stringify" });
      assert.deepEqual(cancelled, { status: "cancelled" });

      const timedOut = await provider.search(contextFor(tree.root, { deadlineMs: 1 }), { term: "stringify" });
      assert.deepEqual(timedOut, { status: "timeout", deadlineMs: 1 });
    } finally {
      tree.cleanup();
    }
  });
});

describe("createCodeIntelligenceProvider: index manager integration", () => {
  let shared: Promise<SyntaxAstBackend | null> | undefined;
  async function countingBackend(): Promise<{ backend: SyntaxAstBackend; parses: () => number }> {
    shared ??= loadDefaultAstGrepBackend() as unknown as Promise<SyntaxAstBackend | null>;
    const inner = await shared;
    assert.ok(inner, "optional @ast-grep/napi backend expected in this environment");
    let parses = 0;
    const backend: SyntaxAstBackend = {
      parse(grammar, source) {
        parses += 1;
        return inner.parse(grammar, source);
      },
      pattern: (grammar, source) => inner.pattern(grammar, source),
      ...(inner.ensureLanguage !== undefined ? { ensureLanguage: (g: string) => inner.ensureLanguage!(g) } : {}),
    };
    return { backend, parses: () => parses };
  }

  test("injected index manager: search works, synchronize re-parses only the changed blob, second manager reuses the store", async () => {
    const tree = fixture();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    const first = await countingBackend();
    const manager = createCieIndexManager({ storePath, backend: first.backend, debounceMs: 10 });
    const provider = createCodeIntelligenceProvider({ indexManager: manager });
    try {
      const ctx = contextFor(tree.root);
      const found = await provider.search(ctx, { term: "stringify" });
      assert.equal(found.status, "ok");
      const parsesAfterFirst = first.parses();
      assert.ok(parsesAfterFirst >= 7, "first load parses each distinct source blob");

      tree.write("src/display.ts", `${DISPLAY}export function stringifyV2(value: unknown): string { return String(value); }\n`);
      const sync = await provider.synchronize(ctx);
      assert.equal(sync.status, "ok");
      assert.equal(first.parses() - parsesAfterFirst, 1, "only the edited blob is re-parsed");
      const renamed = await provider.search(ctx, { term: "stringifyV2" });
      assert.equal(renamed.status, "ok");

      // A second provider + manager over the same store reuses committed facts.
      const second = await countingBackend();
      const manager2 = createCieIndexManager({ storePath, backend: second.backend });
      const provider2 = createCodeIntelligenceProvider({ indexManager: manager2 });
      try {
        const again = await provider2.search(ctx, { term: "stringifyV2" });
        assert.equal(again.status, "ok");
        assert.equal(second.parses(), 0, "second session parses nothing: facts come from the shared store");
      } finally {
        await provider2.close();
        assert.equal(manager2.status().closed, false, "provider close does not close the injected manager by default");
        await manager2.close();
      }
    } finally {
      await provider.close();
      await manager.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("warm CIE search does not enumerate manifest entries to read a revision", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const tree = fixture();
    const store = makeTempTree();
    const manager = createCieIndexManager({ storePath: join(store.root, "cie.db") });
    const provider = createCodeIntelligenceProvider({ indexManager: manager });
    const original = DatabaseSync.prototype.prepare;
    let entryQueries = 0;
    try {
      const ctx = contextFor(tree.root);
      assert.equal((await provider.search(ctx, { term: "stringify" })).status, "ok");
      DatabaseSync.prototype.prepare = function (this: InstanceType<typeof DatabaseSync>, sql: string) {
        if (/\bFROM\s+manifest_entries\b/i.test(sql)) entryQueries++;
        return original.call(this, sql);
      };
      assert.equal((await provider.search(ctx, { term: "stringify" })).status, "ok");
      assert.equal(entryQueries, 0);
    } finally {
      DatabaseSync.prototype.prepare = original;
      await provider.close();
      await manager.close();
      tree.cleanup();
      store.cleanup();
    }
  });

  test("closeIndexManager opt-in closes the injected manager with the provider", async () => {
    const tree = fixture();
    const storeTree = makeTempTree();
    const manager = createCieIndexManager({ storePath: join(storeTree.root, "cie.db") });
    const provider = createCodeIntelligenceProvider({ indexManager: manager, closeIndexManager: true });
    try {
      const opened = await provider.open(contextFor(tree.root));
      assert.equal(opened.status, "ready");
      await provider.close();
      assert.equal(manager.status().closed, true);
    } finally {
      await provider.close();
      await manager.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });
});

describe("createCodeIntelligenceProvider: fallback delegation", () => {
  function fakeFallback(tree: TempTree): { provider: StructuralProvider; calls: string[] } {
    const calls: string[] = [];
    const provider: StructuralProvider = {
      providerName: "structural-fallback",
      capabilities: () => ({
        search: true, inspect: true, relationships: true, impact: true,
        sync: true, consistentSnapshot: false, cancellation: true, languages: [],
      }),
      async open(ctx) {
        calls.push("open");
        return { status: "ready", index: {
          initialized: true, state: "ready", pendingChanges: { added: 0, modified: 0, removed: 0 },
          rebuildInProgress: false, reindexRecommended: false, parseErrors: 0, languages: [], root: ctx.workspace.root,
        } };
      },
      async search(ctx, query) {
        calls.push("search");
        const text = readFileSync(join(tree.root, "src/display.ts"), "utf8");
        const outcome: EvidenceOutcome = {
          status: "ok",
          value: {
            items: [{
              id: "fake:display:stringify",
              kind: "symbol",
              provenance: { provider: "fake", operation: "search", revision: "fake-1" },
              confidence: "verified",
              freshness: "current",
              refs: [{
                workspaceId: ctx.workspace.id, relativePath: "src/display.ts",
                contentHash: sha256Hex(text), startLine: 1, endLine: 3, symbol: query.term,
              }],
              name: query.term,
              symbolKind: "function",
            }],
            completeness: "complete-within-scope",
            unresolved: [],
            limits: [],
          },
        };
        return outcome;
      },
      async inspect() { calls.push("inspect"); return { status: "unsupported", capability: "inspect", detail: "fake" }; },
      async relationships() { calls.push("relationships"); return { status: "unsupported", capability: "relationships", detail: "fake" }; },
      async impact() { calls.push("impact"); return { status: "unsupported", capability: "impact", detail: "fake" }; },
      async status(ctx) {
        calls.push("status");
        return { status: "ok", value: {
          initialized: true, state: "ready", pendingChanges: { added: 0, modified: 0, removed: 0 },
          rebuildInProgress: false, reindexRecommended: false, parseErrors: 0, languages: [], root: ctx.workspace.root,
        } };
      },
      async synchronize() {
        calls.push("synchronize");
        return { status: "ok", value: { pendingBefore: { added: 0, modified: 0, removed: 0 }, pendingAfter: { added: 0, modified: 0, removed: 0 } } };
      },
      async snapshot() { calls.push("snapshot"); return { status: "unsupported", capability: "consistentSnapshot", detail: "fake" }; },
      async close() { calls.push("close"); },
    };
    return { provider, calls };
  }

  test("fallback is invoked once on denied CIE results, with a prefixed limit; never on ok/no-matches", async () => {
    const tree = fixture();
    const other = makeTempTree();
    const fake = fakeFallback(tree);
    const provider = createCodeIntelligenceProvider({ fallback: fake.provider });
    try {
      const ok = await provider.search(contextFor(tree.root), { term: "stringify" });
      assert.equal(ok.status, "ok");
      assert.deepEqual(fake.calls, []);

      const none = await provider.search(contextFor(tree.root), { term: "noSuchSymbolAnywhere" });
      assert.equal(none.status, "no-matches");
      assert.deepEqual(fake.calls, []);

      const deniedCtx = contextFor(tree.root, { readRoots: [other.root] });
      const delegated = await provider.search(deniedCtx, { term: "stringify" });
      assert.deepEqual(fake.calls, ["search"]);
      assert.equal(delegated.status, "partial");
      assert.equal(provider.providerName, "cie");
      assert.equal(provider.fallbackProviderName, "structural-fallback", "the injected fallback label travels with the CIE provider");
      assert.ok(delegated.status === "partial" && delegated.limits.some((l) => l.startsWith("fallback:cie-denied:")));
      const delegatedItems = (valued(delegated).value as { items: readonly { provenance: { provider: string } }[] }).items;
      assert.equal(delegatedItems[0]?.provenance.provider, "fake", "delegated evidence keeps the fallback's own provenance");
      const items = (valued(delegated).value as { items: readonly unknown[] }).items;
      assert.equal(items.length, 1);
    } finally {
      tree.cleanup();
      other.cleanup();
    }
  });

  test("a throwing fallback produces a typed backend failure after one attempt", async () => {
    const tree = fixture();
    const other = makeTempTree();
    try {
      const { provider: fallback } = fakeFallback(tree);
      let attempts = 0;
      const provider = createCodeIntelligenceProvider({
        fallback: {
          ...fallback,
          async search() {
            attempts += 1;
            throw new Error("fixture fallback failed");
          },
        },
      });
      const outcome = await provider.search(contextFor(tree.root, { readRoots: [other.root] }), {
        term: "stringify",
      });

      assert.equal(attempts, 1);
      assert.ok(outcome.status === "backend-failure", outcome.status);
      assert.equal(outcome.reason, "internal");
      assert.match(outcome.detail, /fixture fallback failed/);
    } finally {
      tree.cleanup();
      other.cleanup();
    }
  });

  test("open delegates to fallback when CIE reports missing", async () => {
    const tree = fixture();
    const fake = fakeFallback(tree);
    try {
      const provider = createCodeIntelligenceProvider({ fallback: fake.provider });
      const opened = await provider.open(contextFor(join(tree.root, "does-not-exist")));
      assert.equal(opened.status, "ready");
      assert.deepEqual(fake.calls, ["open"]);
    } finally {
      tree.cleanup();
    }
  });

  test("provider source contains no process spawning or external binary wiring", () => {
    const source = readFileSync(new URL("../../../lib/providers/code-intelligence.ts", import.meta.url), "utf8");
    assert.ok(!source.includes("child_process"));
    assert.ok(!source.includes("spawnSync"));
    assert.ok(!/codegraph/i.test(source));
  });
});

describe("createCodeIntelligenceProvider: multi-language search", () => {
  const MULTI: Readonly<Record<string, string>> = {
    "app.py": `from helpers import helper_py\ndef greet_py(name):\n    return name\n`,
    "main.rs": `use std::collections::HashMap;\npub fn greet_rust() -> i32 { 42 }\n`,
    "main.go": `package main\n\nimport "fmt"\n\nfunc GreetGo() string { return fmt.Sprint("hi") }\n`,
    "Main.java": `package demo;\n\npublic class GreeterJava {\n  public String greetJava() { return "hi"; }\n}\n`,
    "main.c": `#include <stdio.h>\n\nint greet_c(void) { return 1; }\n`,
    "main.cpp": `namespace demo_ns {\nint greet_cpp() { return 2; }\n}\n`,
    "Program.cs": `namespace DemoNs {\n  public class GreeterCs {\n    public string GreetCs() { return "hi"; }\n  }\n}\n`,
    "greeter.rb": `require_relative "helper_rb"\n\nclass GreeterRb\n  def greet_rb\n    "hi"\n  end\nend\n`,
    "greeter.lua": `local function greet_lua() return "hi" end\n`,
    "greet.sh": `greet_bash() {\n  echo hi\n}\n`,
    "data.json": `{ "jsonKey": "hello", "count": 3 }\n`,
    "config.yaml": `yamlKey: hello\ncount: 3\n`,
    "package.json": JSON.stringify({ name: "multi" }),
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
  };

  function multiFixture(): TempTree {
    const tree = makeTempTree();
    for (const [path, content] of Object.entries(MULTI)) tree.write(path, content);
    return tree;
  }

  const MULTI_LANGUAGES = ["bash", "c", "cpp", "csharp", "go", "java", "json", "lua", "python", "ruby", "rust", "yaml"];

  test("open/status report observed multilang languages honestly; files counted once", async () => {
    const tree = multiFixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const opened = await provider.open(contextFor(tree.root));
      assert.equal(opened.status, "ready");
      assert.ok(opened.status === "ready");
      assert.deepEqual([...opened.index.languages].sort(), MULTI_LANGUAGES);
      assert.equal(opened.index.counts?.files, 14);
      assert.equal((opened.index.counts?.nodes ?? 0) > 0, true);
      const caps = provider.capabilities();
      assert.ok(caps.languages.includes("python"), "capabilities gain observed languages after a load");
      assert.ok(caps.languages.includes("javascript") && caps.languages.includes("typescript"));
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("search finds exact verified declarations across all multilang grammars plus JSON/YAML keys", async () => {
    const tree = multiFixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const expected: readonly (readonly [string, string, string])[] = [
        ["greet_py", "app.py", "function"],
        ["greet_rust", "main.rs", "function"],
        ["GreetGo", "main.go", "function"],
        ["greetJava", "Main.java", "method"],
        ["greet_c", "main.c", "function"],
        ["greet_cpp", "main.cpp", "function"],
        ["GreetCs", "Program.cs", "method"],
        ["greet_rb", "greeter.rb", "method"],
        ["greet_lua", "greeter.lua", "function"],
        ["greet_bash", "greet.sh", "function"],
        ["jsonKey", "data.json", "property"],
        ["yamlKey", "config.yaml", "property"],
      ];
      for (const [term, file, symbolKind] of expected) {
        const outcome = await provider.search(contextFor(tree.root), { term });
        assert.equal(outcome.status, "ok", `${term}: ${JSON.stringify(outcome)}`);
        const items = (valued(outcome).value as { items: readonly Record<string, unknown>[] }).items;
        const item = items.find((i) => i["name"] === term && i["symbolKind"] === symbolKind);
        assert.ok(item, `${term}: expected symbol item ${symbolKind} in ${file}, got ${JSON.stringify(items)}`);
        const refs = item["refs"] as readonly Record<string, unknown>[];
        assert.equal(refs[0]?.["relativePath"], file);
        assert.equal(refs[0]?.["contentHash"], sha256Hex(MULTI[file] as string));
        assert.equal(item["confidence"], "verified");
        assert.equal(item["freshness"], "current");
        assert.ok(Number(refs[0]?.["startLine"]) >= 1);
      }
      // Import-like statement facts match on binding names, never by guessed resolution.
      const stmt = await provider.search(contextFor(tree.root), { term: "helper_py" });
      assert.equal(stmt.status, "ok");
      const stmtItems = (valued(stmt).value as { items: readonly Record<string, unknown>[] }).items;
      assert.ok(stmtItems.some((i) => i["symbolKind"] === "import" && String(i["signature"] ?? "").includes("helper_py")));
      const rustStmt = await provider.search(contextFor(tree.root), { term: "HashMap" });
      assert.equal(rustStmt.status, "ok");
      const rustItems = (valued(rustStmt).value as { items: readonly Record<string, unknown>[] }).items;
      assert.ok(rustItems.some((i) => i["symbolKind"] === "use"));
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("multilang facts are parsed once per snapshot/open and cached across searches", async () => {
    const tree = multiFixture();
    let parses = 0;
    const provider = createCodeIntelligenceProvider({
      loadMultilangBackend: async () => {
        const inner = await loadDefaultMultilangBackend();
        assert.ok(inner, "optional @ast-grep/napi backend expected in this environment");
        return {
          parse(grammar: string, source: string) {
            parses += 1;
            return inner.parse(grammar, source);
          },
          pattern: (grammar: string, source: string) => inner.pattern(grammar, source),
          ...(inner.ensureLanguage !== undefined
            ? { ensureLanguage: (grammar: string) => inner.ensureLanguage!(grammar) }
            : {}),
        };
      },
    });
    try {
      const first = await provider.search(contextFor(tree.root), { term: "greet_py" });
      assert.equal(first.status, "ok");
      const afterFirst = parses;
      assert.ok(afterFirst >= 12, `expected one parse per multilang file, got ${afterFirst}`);
      const second = await provider.search(contextFor(tree.root), { term: "GreetGo" });
      assert.equal(second.status, "ok");
      assert.equal(parses, afterFirst, "second search must not reparse");
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("inspect verifies a multilang ref fresh, then stale after an edit", async () => {
    const tree = multiFixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const ctx = contextFor(tree.root);
      const found = await provider.search(ctx, { term: "greet_py" });
      const items = (valued(found).value as { items: readonly Record<string, unknown>[] }).items;
      const item = items.find((i) => i["name"] === "greet_py") as { refs: readonly Record<string, unknown>[] };
      const ref = {
        workspaceId: "ws-unit",
        relativePath: String(item.refs[0]?.["relativePath"]),
        contentHash: String(item.refs[0]?.["contentHash"]),
        startLine: Number(item.refs[0]?.["startLine"]),
        endLine: Number(item.refs[0]?.["endLine"]),
        symbol: "greet_py",
      };
      const fresh = await provider.inspect(ctx, ref);
      assert.equal(fresh.status, "ok");
      const freshItems = (valued(fresh).value as { items: readonly Record<string, unknown>[] }).items;
      assert.ok(String(freshItems[0]?.["text"]).includes("greet_py"));
      tree.write("app.py", "def renamed_py(name):\n    return name\n");
      const stale = await provider.inspect(ctx, ref);
      assert.equal(stale.status, "stale");
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  const REL: Readonly<Record<string, string>> = {
    "pkg/__init__.py": "from .core import greet_py\n",
    "pkg/core.py": "def greet_py():\n    return 1\n\ndef py_helper():\n    return greet_py()\n",
    "main.py": "from pkg.core import greet_py as hello\n\ndef main():\n    return hello()\n",
    "via.py": "from pkg import greet_py\n\ndef via():\n    return greet_py()\n",
    "pkg/test_core.py": "from pkg.core import greet_py\n\ndef test_greet():\n    assert greet_py() == 1\n",
    "decoy.py": "def greet_py():\n    return 0\n",
    "src/lib.rs": "pub mod foo;\n",
    "src/foo.rs": "pub fn greet_rust() -> i32 { helper_rust() }\nfn helper_rust() -> i32 { 1 }\n",
    "src/main.rs": "use crate::foo::greet_rust as run;\nfn main() { run(); }\n",
    "go.mod": "module example.com/proj\n\ngo 1.22\n",
    "bar/bar.go": "package bar\n\nfunc GreetGo() int { return helper_go() }\nfunc helper_go() int { return 1 }\n",
    "bar/bar_test.go": "package bar\n\nfunc TestGreetGo() { GreetGo() }\n",
    "main.go": "package main\n\nimport \"example.com/proj/bar\"\n\nfunc main() { bar.GreetGo() }\n",
    "src/com/example/Bar.java": "package com.example;\n\npublic class Bar {\n  public void b() {}\n}\n",
    "src/com/example/Foo.java": "package com.example;\n\npublic class Foo {\n  void make() { Object o = new Bar(); }\n}\n",
    "src/other/Use.java": "package other;\n\nimport com.example.Bar;\n\npublic class Use { void make() { new Bar(); } }\n",
    "include/local.h": "int helper_c(int v);\n",
    "src/main.c": "#include \"local.h\"\nint add_c(int a) { return helper_c(a); }\n",
    "src/decoy.c": "int add_c(int a) { return helper_c(a); }\n",
    "include/app.hpp": "namespace app {\nint free_fn();\n}\n",
    "src/main.cpp": "#include \"app.hpp\"\nint main() { return app::free_fn(); }\n",
    "src/decoy.cpp": "int main() { return app::free_fn(); }\n",
    "App/Foo.cs": "namespace App {\n  public class Foo {\n    public void M() {}\n  }\n}\n",
    "Other/Program.cs": "using App;\nnamespace Other {\n  public class Program { void X() { new Foo(); } }\n}\n",
    "lib/helper.rb": "def helper_rb\n  1\nend\n",
    "app/main.rb": "require_relative \"../lib/helper\"\n\ndef run_app\n  helper_rb()\nend\n",
    "lib/mymod.lua": "local function hidden_local() return 1 end\nfunction exported_fn() return hidden_local() end\nM = {}\nM.run = function() exported_fn() end\n",
    "main.lua": "local M = require(\"lib.mymod\")\nlocal function go() M.run() end\n",
    "lib/lib.sh": "helper_bash() {\n  echo hi\n}\n\nother_fn() {\n  helper_bash\n}\n",
    "scripts/main.sh": "source ../lib/lib.sh\n\nhelper_bash \"x\"\n",
    "scripts/dyn.sh": "source \"$LIB_FILE\"\nhelper_bash \"y\"\n",
    "data.json": "{ \"jsonKey\": \"hello\", \"count\": 3 }\n",
    "config.yaml": "yamlKey: hello\n",
    "package.json": JSON.stringify({ name: "multi" }),
  };

  function relFixture(): TempTree {
    const tree = makeTempTree();
    for (const [path, content] of Object.entries(REL)) tree.write(path, content);
    return tree;
  }

  function relFiles(outcome: EvidenceOutcome): readonly string[] {
    const items = (valued(outcome).value as { items: readonly Record<string, unknown>[] }).items;
    return items.flatMap((i) => ((i["refs"] as readonly Record<string, unknown>[] | undefined) ?? []).map((r) => String(r["relativePath"])));
  }

  test("multilang relationships/impact run the resolver graph per language (callers, decoys excluded, callees, tests)", async () => {
    const tree = relFixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const ctx = contextFor(tree.root);
      const cases: readonly (readonly [string, string[]])[] = [
        ["greet_py", ["main.py", "via.py", "pkg/test_core.py"]],
        ["greet_rust", ["src/main.rs"]],
        ["GreetGo", ["bar/bar_test.go", "main.go"]],
        ["Bar", ["src/com/example/Foo.java", "src/other/Use.java"]],
        ["helper_c", ["src/main.c"]],
        ["free_fn", ["src/main.cpp"]],
        ["Foo", ["Other/Program.cs"]],
        ["helper_rb", ["app/main.rb"]],
        ["run", ["main.lua"]],
        ["helper_bash", ["scripts/main.sh"]],
      ];
      for (const [symbol, expected] of cases) {
        const outcome = await provider.relationships(ctx, { direction: "callers", symbol, limit: 50 });
        assert.ok(outcome.status === "ok" || outcome.status === "partial" || outcome.status === "no-matches", `${symbol}: ${JSON.stringify(outcome).slice(0, 400)}`);
        const files = relFiles(outcome);
        for (const file of expected) assert.ok(files.includes(file), `${symbol}: expected caller/reference in ${file}, got ${files.join(",")} (${outcome.status})`);
        assert.ok(!files.some((f) => f.includes("decoy")), `${symbol}: decoy must be excluded, got ${files.join(",")}`);
      }
      // Callees are syntactic and always partial, now including multilang.
      const rustCallees = await provider.relationships(ctx, { direction: "callees", symbol: "greet_rust", limit: 50 });
      assert.equal(rustCallees.status, "partial");
      const calleeItems = (valued(rustCallees).value as { items: readonly Record<string, unknown>[] }).items;
      assert.ok(calleeItems.some((i) => i["from"] === "greet_rust" && i["to"] === "helper_rust"), JSON.stringify(calleeItems));
      // Python impact covers callers + tests; Go impact covers the _test.go caller.
      const pyImpact = await provider.impact(ctx, { symbol: "greet_py", depth: 1, limit: 50 });
      assert.equal(pyImpact.status, "partial");
      const pyFiles = relFiles(pyImpact);
      assert.ok(pyFiles.includes("main.py") && pyFiles.includes("pkg/test_core.py"), pyFiles.join(","));
      const goImpact = await provider.impact(ctx, { symbol: "GreetGo", depth: 1, limit: 50 });
      assert.ok(relFiles(goImpact).includes("bar/bar_test.go"), relFiles(goImpact).join(","));
      // Bash dynamic sourcing stays honest: verified literal-source caller shown, outcome partial.
      const bashRel = await provider.relationships(ctx, { direction: "callers", symbol: "helper_bash", limit: 50 });
      assert.equal(bashRel.status, "partial", JSON.stringify(bashRel).slice(0, 600));
      const bashText = JSON.stringify(bashRel);
      assert.ok(bashText.includes("dynamic") || bashText.includes("textual-candidate"), bashText.slice(0, 600));
      // Unknown symbol stays partial, never unsupported.
      const unknown = await provider.relationships(ctx, { direction: "callers", symbol: "noSuchSymbolAnywhere" });
      assert.equal(unknown.status, "partial");
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("JSON/YAML relationships/impact stay terminal unsupported and delegate to the injected fallback once; supported multilang never delegates", async () => {
    const tree = relFixture();
    const calls: string[] = [];
    const fallbackProvider: StructuralProvider = {
      capabilities: () => ({ search: true, inspect: true, relationships: true, impact: true, sync: true, consistentSnapshot: false, cancellation: true, languages: [] }),
      async open(ctx) { calls.push("open"); return { status: "ready", index: { initialized: true, state: "ready", pendingChanges: { added: 0, modified: 0, removed: 0 }, rebuildInProgress: false, reindexRecommended: false, parseErrors: 0, languages: [], root: ctx.workspace.root } }; },
      async search() { calls.push("search"); return { status: "no-matches", value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] } }; },
      async inspect() { calls.push("inspect"); return { status: "unsupported", capability: "inspect", detail: "fake" }; },
      async relationships(_ctx, query) {
        calls.push("relationships");
        return { status: "ok", value: { items: [{ id: "fake:rel", kind: "relation", provenance: { provider: "fake", operation: "relationships", revision: "fake-1" }, confidence: "inferred", freshness: "current", refs: [], relation: "calls", from: "caller", to: query.symbol }], completeness: "complete-within-scope", unresolved: [], limits: [] } };
      },
      async impact() { calls.push("impact"); return { status: "unsupported", capability: "impact", detail: "fake" }; },
      async status(ctx) { calls.push("status"); return { status: "ok", value: { initialized: true, state: "ready", pendingChanges: { added: 0, modified: 0, removed: 0 }, rebuildInProgress: false, reindexRecommended: false, parseErrors: 0, languages: [], root: ctx.workspace.root } }; },
      async synchronize() { calls.push("synchronize"); return { status: "ok", value: { pendingBefore: { added: 0, modified: 0, removed: 0 }, pendingAfter: { added: 0, modified: 0, removed: 0 } } }; },
      async snapshot() { calls.push("snapshot"); return { status: "unsupported", capability: "consistentSnapshot", detail: "fake" }; },
      async close() { calls.push("close"); },
    };
    const provider = createCodeIntelligenceProvider({ fallback: fallbackProvider });
    try {
      const ctx = contextFor(tree.root);
      // Supported language: CIE answers itself, fallback untouched.
      const py = await provider.relationships(ctx, { direction: "callers", symbol: "greet_py", limit: 50 });
      assert.ok(py.status === "ok" || py.status === "partial", JSON.stringify(py).slice(0, 400));
      assert.deepEqual(calls, []);
      // JSON/YAML: no code relationships in CIE -> terminal unsupported -> fallback once.
      const jsonRel = await provider.relationships(ctx, { direction: "callers", symbol: "jsonKey", limit: 50 });
      assert.deepEqual(calls, ["relationships"]);
      assert.equal(jsonRel.status, "partial");
      assert.ok(jsonRel.status === "partial" && jsonRel.limits.some((l) => l.startsWith("fallback:cie-unsupported:relationships:multilang-relationships-unsupported")));
      const yamlRel = await createCodeIntelligenceProvider().relationships(ctx, { direction: "callers", symbol: "yamlKey" });
      assert.equal(yamlRel.status, "unsupported");
      assert.ok(yamlRel.status === "unsupported" && yamlRel.capability === "relationships" && yamlRel.detail.includes("multilang-relationships-unsupported"));
      const jsonImpact = await createCodeIntelligenceProvider().impact(ctx, { symbol: "jsonKey", depth: 1 });
      assert.equal(jsonImpact.status, "unsupported");
      assert.ok(jsonImpact.status === "unsupported" && jsonImpact.capability === "impact" && jsonImpact.detail.includes("multilang-relationships-unsupported"));
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("a multilang parser failure degrades honestly (degraded open, partial search with the file named)", async () => {
    const tree = multiFixture();
    tree.write("broken.py", "x = (\n");
    const provider = createCodeIntelligenceProvider();
    try {
      const opened = await provider.open(contextFor(tree.root));
      assert.equal(opened.status, "degraded");
      const found = await provider.search(contextFor(tree.root), { term: "greet_py" });
      assert.equal(found.status, "partial");
      const value = valued(found).value as { items: readonly Record<string, unknown>[]; limits: readonly string[] };
      assert.ok(value.items.some((i) => i["name"] === "greet_py"));
      assert.ok(value.limits.some((l) => l.includes("multilang-parser-failure:broken.py")));
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("grammar-unavailable multilang backend never crashes: partial search with named limits", async () => {
    const tree = multiFixture();
    const provider = createCodeIntelligenceProvider({ loadMultilangBackend: async () => null });
    try {
      const opened = await provider.open(contextFor(tree.root));
      assert.equal(opened.status, "degraded");
      const found = await provider.search(contextFor(tree.root), { term: "greet_py" });
      assert.equal(found.status, "partial");
      const value = valued(found).value as { items: readonly unknown[]; limits: readonly string[] };
      assert.equal(value.items.length, 0);
      assert.ok(value.limits.some((l) => l.includes("multilang-grammar-unavailable")));
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });
});

describe("createCodeIntelligenceProvider: informational limits stay out of honest coverage", () => {
  test("unsupported/excluded snapshot noise, tsconfig slice note and an unrelated dynamic import do not degrade search/callers", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider();
    try {
      tree.write("README.md", "# demo\n");
      tree.write("docs/notes.txt", "plain notes\n");
      tree.write("node_modules/pkg/index.ts", "export const ignoredPkg = 1;\n");
      tree.write("tsconfig.json", JSON.stringify({ compilerOptions: { strict: true } }));
      tree.write("src/lazy.ts", 'export async function lazyHost(): Promise<unknown> { return import("./host.ts"); }\n');
      const ctx = contextFor(tree.root);
      const opened = await provider.open(ctx);
      assert.equal(opened.status, "ready", JSON.stringify(opened));

      const found = await provider.search(ctx, { term: "stringify" });
      assert.equal(found.status, "ok", JSON.stringify(found));
      const foundValue = valued(found).value as { completeness: string; limits: readonly string[] };
      assert.equal(foundValue.completeness, "complete-within-scope");
      assert.deepEqual(foundValue.limits, [], "informational slice/snapshot notes must not ride on a complete result");

      const callers = await provider.relationships(ctx, { direction: "callers", symbol: "stringify", limit: 50 });
      assert.equal(callers.status, "ok", JSON.stringify(callers));
      const callerValue = valued(callers).value as { completeness: string; limits: readonly string[] };
      assert.equal(callerValue.completeness, "complete-within-scope");
      assert.deepEqual(callerValue.limits, []);

      const none = await provider.search(ctx, { term: "noSuchSymbolAnywhere" });
      assert.equal(none.status, "no-matches");
      assert.equal((valued(none).value as { completeness: string }).completeness, "complete-within-scope");
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("a dynamic import that targets the queried file is a real caller gap (partial, named)", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider();
    try {
      tree.write("src/lazy.ts", 'export async function lazyDisplay(): Promise<unknown> { return import("./display.ts"); }\n');
      const ctx = contextFor(tree.root);
      const callers = await provider.relationships(ctx, { direction: "callers", symbol: "stringify", limit: 50 });
      assert.equal(callers.status, "partial", JSON.stringify(callers));
      const value = valued(callers).value as { limits: readonly string[] };
      assert.ok(
        value.limits.some((l) => l.includes("dynamic import() call facts present")),
        `targeted dynamic import must be reported, got ${JSON.stringify(value.limits)}`,
      );
      // The declaration itself is unaffected by dynamic imports: definition search stays complete.
      const found = await provider.search(ctx, { term: "stringify" });
      assert.equal(found.status, "ok", JSON.stringify(found));
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });
});

describe("createCodeIntelligenceProvider: SFC + custom file-level languages (T22)", () => {
  test("open/search report vue/xml languages and find script declarations", async () => {
    const tree = makeTempTree();
    tree.write("package.json", JSON.stringify({ name: "sfc-demo", type: "module" }));
    tree.write("src/Comp.vue", [
      `<script setup lang="ts">`,
      `function formatVueLabel() { return 'x' }`,
      `export const vueMarker = 1`,
      `</script>`,
      `<template><p>{{ formatVueLabel() }}</p></template>`,
      ``,
    ].join("\n"));
    tree.write("conf/mapper.xml", `<mapper namespace="com.example.UserMapper"><select id="findUserProp"/></mapper>\n`);
    tree.write("conf/app.properties", `propKeyAlpha=1\n`);
    const provider = createCodeIntelligenceProvider();
    try {
      const opened = await provider.open(contextFor(tree.root));
      assert.equal(opened.status, "ready");
      assert.ok(opened.status === "ready");
      for (const lang of ["vue", "xml", "properties"]) {
        assert.ok(opened.index.languages.includes(lang), `status languages include ${lang}: ${opened.index.languages.join(",")}`);
      }
      const caps = provider.capabilities();
      assert.ok(caps.languages.includes("vue") && caps.languages.includes("xml"));
      const found = await provider.search(contextFor(tree.root), { term: "formatVueLabel" });
      assert.equal(found.status, "ok", JSON.stringify(found));
      const items = (valued(found).value as { items: readonly Record<string, unknown>[] }).items;
      assert.ok(items.some((i) => i["name"] === "formatVueLabel"), JSON.stringify(items));
      const xmlFound = await provider.search(contextFor(tree.root), { term: "findUserProp" });
      assert.equal(xmlFound.status, "ok", JSON.stringify(xmlFound));
      const xmlItems = (valued(xmlFound).value as { items: readonly Record<string, unknown>[] }).items;
      assert.ok(xmlItems.some((i) => i["name"] === "findUserProp"), JSON.stringify(xmlItems));
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });
});

describe("createCodeIntelligenceProvider: T22 remaining-19 languages (T22b)", () => {
  test("open/search report arkts/razor/swift and find declarations; WASM search is verified, not inferred", async () => {
    const tree = makeTempTree();
    tree.write("package.json", JSON.stringify({ name: "t22b-demo", type: "module" }));
    tree.write("src/Greeter.swift", `import Foundation\nfunc swiftGreetMarkerT22b() { print("hi") }\n`);
    tree.write("src/View.cshtml", `@code {\n  public string razorMarkerT22b() { return "x"; }\n}\n`);
    tree.write("src/Ark.ets", `export function arktsMarkerT22b() { return 1 }\n`);
    const provider = createCodeIntelligenceProvider();
    try {
      const opened = await provider.open(contextFor(tree.root));
      assert.equal(opened.status, "ready");
      assert.ok(opened.status === "ready");
      for (const lang of ["arkts", "razor", "swift"]) {
        assert.ok(opened.index.languages.includes(lang), `status languages include ${lang}: ${opened.index.languages.join(",")}`);
      }
      const caps = provider.capabilities();
      assert.ok(caps.languages.includes("swift") && caps.languages.includes("razor") && caps.languages.includes("arkts"));
      for (const term of ["swiftGreetMarkerT22b", "razorMarkerT22b", "arktsMarkerT22b"]) {
        const found = await provider.search(contextFor(tree.root), { term });
        assert.equal(found.status, "ok", `${term}: ${JSON.stringify(found)}`);
        const items = (valued(found).value as { items: readonly Record<string, unknown>[] }).items;
        const hit = items.find((i) => i["name"] === term);
        assert.ok(hit, `${term}: ${JSON.stringify(items)}`);
      }
      const swiftFound = await provider.search(contextFor(tree.root), { term: "swiftGreetMarkerT22b" });
      const swiftItems = (valued(swiftFound).value as { items: readonly Record<string, unknown>[] }).items;
      const swiftHit = swiftItems.find((i) => i["name"] === "swiftGreetMarkerT22b");
      assert.ok(swiftHit);
      assert.notEqual(swiftHit["confidence"], "inferred", `swift WASM search must not be inferred: ${JSON.stringify(swiftHit)}`);
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });
});

describe("createCodeIntelligenceProvider: worktree/branch isolation (T22)", () => {
  test("different roots never share provider entries", async () => {
    const a = makeTempTree();
    const b = makeTempTree();
    a.write("package.json", JSON.stringify({ name: "wt-a", type: "module" }));
    b.write("package.json", JSON.stringify({ name: "wt-b", type: "module" }));
    a.write("src/a.ts", `export function alphaOnlyInA() { return 1 }\n`);
    b.write("src/b.ts", `export function betaOnlyInB() { return 2 }\n`);
    const provider = createCodeIntelligenceProvider();
    try {
      const ra = await provider.search(contextFor(a.root), { term: "alphaOnlyInA" });
      assert.equal(ra.status, "ok", JSON.stringify(ra));
      const rbSame = await provider.search(contextFor(b.root), { term: "alphaOnlyInA" });
      assert.equal(rbSame.status, "no-matches", JSON.stringify(rbSame));
      const rb = await provider.search(contextFor(b.root), { term: "betaOnlyInB" });
      assert.equal(rb.status, "ok", JSON.stringify(rb));
    } finally {
      a.cleanup(); b.cleanup(); await provider.close();
    }
  });

  test("HEAD/branch change in ctx refreshes the cached entry; same token cache-hits", async () => {
    const tree = fixture();
    let loads = 0;
    const provider = createCodeIntelligenceProvider({
      snapshotLoader: async (req) => { loads += 1; return loadWorkspaceSnapshot(req); },
    });
    const ctxMain = contextFor(tree.root, { workspace: workspaceFor(tree.root, { head: "aaaa1111", branch: "main" }) });
    const ctxFeature = contextFor(tree.root, { workspace: workspaceFor(tree.root, { head: "bbbb2222", branch: "feature" }) });
    try {
      const before = await provider.search(ctxMain, { term: "stringify" });
      assert.equal(before.status, "ok", JSON.stringify(before));
      assert.equal(loads, 1);
      // Same HEAD token: warm cache hit, no rescan.
      const warm = await provider.search(ctxMain, { term: "stringify" });
      assert.equal(warm.status, "ok", JSON.stringify(warm));
      assert.equal(loads, 1, "same-token warm hit must not reload the snapshot");
      tree.write("src/display.ts", `export function betaReplaced() { return 1 }\n`);
      // Branch/HEAD switch: stale entry must not be served.
      const switched = await provider.search(ctxFeature, { term: "betaReplaced" });
      assert.equal(switched.status, "ok", JSON.stringify(switched));
      const gone = await provider.search(ctxFeature, { term: "stringify" });
      assert.notEqual(gone.status, "ok", JSON.stringify(gone));
    } finally {
      tree.cleanup(); await provider.close();
    }
  });

  test("HEAD change during snapshot build retries and serves the fresh snapshot, never stale no-matches", async () => {
    const tree = fixture();
    tree.write(".git/HEAD", `ref: refs/heads/main\n`);
    tree.write(".git/refs/heads/main", `aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111\n`);
    let loads = 0;
    const provider = createCodeIntelligenceProvider({
      snapshotLoader: async (req) => {
        loads += 1;
        const outcome = await loadWorkspaceSnapshot(req);
        if (loads === 1) {
          // Simulate a branch switch landing mid-build: new content + new HEAD
          // sha appear while the first snapshot (old content) is in flight.
          tree.write("src/display.ts", `export function gammaMidBuild() { return 1 }\n`);
          tree.write(".git/refs/heads/main", `bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222\n`);
        }
        return outcome;
      },
    });
    try {
      const found = await provider.search(contextFor(tree.root), { term: "gammaMidBuild" });
      assert.equal(found.status, "ok", JSON.stringify(found));
      assert.equal(loads, 2, "mid-build HEAD change must retry the whole build once");
      const gone = await provider.search(contextFor(tree.root), { term: "stringify" });
      assert.notEqual(gone.status, "ok", "the fresh snapshot replaced display.ts; stale stringify must not be served");
      assert.equal(loads, 2, "same-HEAD warm hit after the retry must not reload");
    } finally {
      tree.cleanup(); await provider.close();
    }
  });

  test("HEAD changing on every build attempt yields an honest backend-failure and caches nothing", async () => {
    const tree = fixture();
    tree.write(".git/HEAD", `ref: refs/heads/main\n`);
    tree.write(".git/refs/heads/main", `aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111\n`);
    let loads = 0;
    const provider = createCodeIntelligenceProvider({
      snapshotLoader: async (req) => {
        loads += 1;
        const outcome = await loadWorkspaceSnapshot(req);
        tree.write(".git/refs/heads/main", `${"0".repeat(38)}${String(loads).padStart(2, "0")}\n`);
        return outcome;
      },
    });
    try {
      const first = await provider.search(contextFor(tree.root), { term: "stringify" });
      assert.equal(first.status, "backend-failure", JSON.stringify(first));
      assert.ok(first.status === "backend-failure" && /HEAD changed during/.test(first.detail), JSON.stringify(first));
      assert.equal(loads, 3, "bounded to 3 build attempts");
      const second = await provider.search(contextFor(tree.root), { term: "stringify" });
      assert.equal(second.status, "backend-failure", "nothing was cached under a mismatched token; the next query retries honestly");
      assert.equal(loads, 6, "second query makes its own bounded attempts (no poisoned cache hit)");
    } finally {
      tree.cleanup(); await provider.close();
    }
  });

  test("on-disk .git HEAD change refreshes even when ctx identity is stale", async () => {
    const tree = fixture();
    tree.write(".git/HEAD", `ref: refs/heads/main\n`);
    tree.write(".git/refs/heads/main", `aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111\n`);
    const provider = createCodeIntelligenceProvider();
    try {
      const before = await provider.search(contextFor(tree.root), { term: "stringify" });
      assert.equal(before.status, "ok", JSON.stringify(before));
      tree.write("src/display.ts", `export function gammaOnDisk() { return 1 }\n`);
      tree.write(".git/refs/heads/main", `bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222\n`);
      const after = await provider.search(contextFor(tree.root), { term: "gammaOnDisk" });
      assert.equal(after.status, "ok", JSON.stringify(after));
    } finally {
      tree.cleanup(); await provider.close();
    }
  });

  test("T2: manager notePathChanged makes the next search see new bytes without synchronize (no stale definition)", async () => {
    const tree = fixture();
    const storeTree = makeTempTree();
    const manager = createCieIndexManager({ storePath: join(storeTree.root, "cie.db"), debounceMs: 10 });
    const provider = createCodeIntelligenceProvider({ indexManager: manager });
    try {
      const ctx = contextFor(tree.root);
      const before = await provider.search(ctx, { term: "stringify" });
      assert.equal(before.status, "ok", JSON.stringify(before));

      const edited = DISPLAY.replace("stringify", "renamedThing");
      tree.write("src/display.ts", edited);
      assert.equal(manager.notePathChanged(tree.root, "src/display.ts"), true);
      // No synchronize and no waiting for the debounce: the pending manager
      // change alone must miss the provider warm cache.
      const after = await provider.search(ctx, { term: "renamedThing" });
      assert.equal(after.status, "ok", JSON.stringify(after));
      const items = (valued(after).value as { items: readonly Record<string, unknown>[] }).items;
      const decl = items.find((i) => i["name"] === "renamedThing" && i["symbolKind"] === "function");
      assert.ok(decl, JSON.stringify(items));
      const refs = decl["refs"] as readonly Record<string, unknown>[];
      assert.equal(refs[0]?.["contentHash"], sha256Hex(edited), "second search serves the new bytes, never the stale hash");
      const gone = await provider.search(ctx, { term: "stringify" });
      const goneItems = "value" in gone ? (valued(gone).value as { items: readonly Record<string, unknown>[] }).items : [];
      assert.ok(
        !goneItems.some((i) => i["name"] === "stringify" && i["symbolKind"] === "function" && String(i["id"]).includes("display")),
        `stale stringify definition from src/display.ts must not be served: ${JSON.stringify(goneItems)}`,
      );
    } finally {
      await provider.close().catch(() => undefined);
      await manager.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("T2/T3: on-disk branch switch (same ctx, .git/HEAD ref change) invalidates a manager-backed entry", async () => {
    const tree = fixture();
    tree.write(".git/HEAD", "ref: refs/heads/main\n");
    tree.write(".git/refs/heads/main", `${"a".repeat(40)}\n`);
    const storeTree = makeTempTree();
    const manager = createCieIndexManager({ storePath: join(storeTree.root, "cie.db"), debounceMs: 10 });
    const provider = createCodeIntelligenceProvider({ indexManager: manager });
    try {
      const ctx = contextFor(tree.root);
      assert.equal((await provider.search(ctx, { term: "stringify" })).status, "ok");
      tree.write("src/display.ts", "export function gammaBranch() { return 1 }\n");
      tree.write(".git/refs/heads/feature", `${"b".repeat(40)}\n`);
      tree.write(".git/HEAD", "ref: refs/heads/feature\n");
      const after = await provider.search(ctx, { term: "gammaBranch" });
      assert.equal(after.status, "ok", JSON.stringify(after));
    } finally {
      await provider.close().catch(() => undefined);
      await manager.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("blocker 3: real branch switch with UPDATED host ctx scans and serves the new branch (no held reuse on key miss)", async () => {
    const tree = fixture();
    tree.write(".git/HEAD", "ref: refs/heads/main\n");
    tree.write(".git/refs/heads/main", `${"a".repeat(40)}\n`);
    const storeTree = makeTempTree();
    const manager = createCieIndexManager({ storePath: join(storeTree.root, "cie.db"), debounceMs: 10 });
    const provider = createCodeIntelligenceProvider({ indexManager: manager });
    try {
      const ctxMain = contextFor(tree.root, { workspace: workspaceFor(tree.root, { head: "aaaa1111", branch: "main" }) });
      assert.equal((await provider.search(ctxMain, { term: "stringify" })).status, "ok");
      // Real switch: on-disk HEAD/content change AND updated host ctx tokens.
      const switched = `export function deltaSwitched() { return 1 }\n`;
      tree.write("src/display.ts", switched);
      tree.write(".git/refs/heads/feature", `${"b".repeat(40)}\n`);
      tree.write(".git/HEAD", "ref: refs/heads/feature\n");
      const ctxFeature = contextFor(tree.root, { workspace: workspaceFor(tree.root, { head: "bbbb2222", branch: "feature" }) });
      const found = await provider.search(ctxFeature, { term: "deltaSwitched" });
      assert.equal(found.status, "ok", JSON.stringify(found));
      const items = (valued(found).value as { items: readonly Record<string, unknown>[] }).items;
      const decl = items.find((i) => i["name"] === "deltaSwitched" && i["symbolKind"] === "function");
      assert.ok(decl, JSON.stringify(items));
      const refs = decl["refs"] as readonly Record<string, unknown>[];
      assert.equal(refs[0]?.["contentHash"], sha256Hex(switched), "new-branch search serves exact new content");
    } finally {
      await provider.close().catch(() => undefined);
      await manager.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("blocker 4: cold provider sharing a manager after the primed root was removed answers missing-index", async () => {
    const tree = fixture();
    const storeTree = makeTempTree();
    const manager = createCieIndexManager({ storePath: join(storeTree.root, "cie.db"), debounceMs: 10 });
    const primed = createCodeIntelligenceProvider({ indexManager: manager });
    const cold = createCodeIntelligenceProvider({ indexManager: manager });
    try {
      const ctx = contextFor(tree.root);
      assert.equal((await primed.search(ctx, { term: "stringify" })).status, "ok");
      tree.cleanup();
      const gone = await cold.search(ctx, { term: "stringify" });
      assert.equal(gone.status, "backend-failure", JSON.stringify(gone));
      assert.ok(gone.status === "backend-failure" && gone.reason === "missing-index", JSON.stringify(gone));
    } finally {
      await primed.close().catch(() => undefined);
      await cold.close().catch(() => undefined);
      await manager.close().catch(() => undefined);
      storeTree.cleanup();
    }
  });

  test("T3: a removed workspace root answers missing-index, never a fabricated ok from cache", async () => {
    const tree = fixture();
    const storeTree = makeTempTree();
    const manager = createCieIndexManager({ storePath: join(storeTree.root, "cie.db"), debounceMs: 10 });
    const provider = createCodeIntelligenceProvider({ indexManager: manager });
    try {
      const ctx = contextFor(tree.root);
      assert.equal((await provider.search(ctx, { term: "stringify" })).status, "ok");
      tree.cleanup();
      const gone = await provider.search(ctx, { term: "stringify" });
      assert.equal(gone.status, "backend-failure", JSON.stringify(gone));
      assert.ok(gone.status === "backend-failure" && gone.reason === "missing-index", JSON.stringify(gone));
    } finally {
      await provider.close().catch(() => undefined);
      await manager.close().catch(() => undefined);
      storeTree.cleanup();
    }
  });

  test("search: a natural-language segment term finds the camelCase declaration as inferred", async () => {
    const tree = fixture();
    tree.write("src/session.ts", `export function refreshSession(state: string): string { return state }\n`);
    const provider = createCodeIntelligenceProvider();
    try {
      const ctx = contextFor(tree.root);
      const segment = await provider.search(ctx, { term: "refresh" });
      assert.equal(segment.status, "ok", JSON.stringify(segment));
      const items = (valued(segment).value as { items: readonly Record<string, unknown>[] }).items;
      const hit = items.find((i) => i["name"] === "refreshSession");
      assert.ok(hit, JSON.stringify(items));
      assert.equal(hit["confidence"], "inferred");
      const exact = await provider.search(ctx, { term: "refreshSession" });
      const exactItems = (valued(exact).value as { items: readonly Record<string, unknown>[] }).items;
      assert.equal(exactItems.find((i) => i["name"] === "refreshSession")?.["confidence"], "verified");
    } finally {
      tree.cleanup(); await provider.close();
    }
  });
});

describe("createCodeIntelligenceProvider: T4 two providers over one store", () => {
  test("after the other provider refreshes, this provider rebuilds instead of silently serving its stale cache", async () => {
    const tree = fixture();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    const manager1 = createCieIndexManager({ storePath, debounceMs: 10 });
    const manager2 = createCieIndexManager({ storePath, debounceMs: 10 });
    const provider1 = createCodeIntelligenceProvider({ indexManager: manager1 });
    const provider2 = createCodeIntelligenceProvider({ indexManager: manager2 });
    try {
      const ctx = contextFor(tree.root);
      assert.equal((await provider1.search(ctx, { term: "stringify" })).status, "ok");
      assert.equal((await provider2.search(ctx, { term: "stringify" })).status, "ok");

      tree.write("src/display.ts", `${DISPLAY}export function stringifyV2(value: unknown): string { return String(value); }\n`);
      assert.equal((await provider2.synchronize(ctx)).status, "ok");
      assert.equal((await provider2.search(ctx, { term: "stringifyV2" })).status, "ok");

      // provider1 never synchronized: the manager store revision moved under
      // it, so its warm entry must miss and rebuild to the new snapshot.
      const seen = await provider1.search(ctx, { term: "stringifyV2" });
      assert.equal(seen.status, "ok", JSON.stringify(seen));
    } finally {
      await provider1.close().catch(() => undefined);
      await provider2.close().catch(() => undefined);
      await manager1.close().catch(() => undefined);
      await manager2.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("alternating searches on two warm providers with unchanged files keep a stable store revision (no miss churn)", async () => {
    const tree = fixture();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    const manager1 = createCieIndexManager({ storePath, debounceMs: 10 });
    const manager2 = createCieIndexManager({ storePath, debounceMs: 10 });
    const provider1 = createCodeIntelligenceProvider({ indexManager: manager1 });
    const provider2 = createCodeIntelligenceProvider({ indexManager: manager2 });
    try {
      const ctx = contextFor(tree.root);
      assert.equal((await provider1.search(ctx, { term: "stringify" })).status, "ok");
      assert.equal((await provider2.search(ctx, { term: "stringify" })).status, "ok");
      const revAfterWarm = manager1.status().workspaces[0]?.storeManifestRevision;
      assert.ok(revAfterWarm !== null && revAfterWarm !== undefined);
      for (let i = 0; i < 3; i += 1) {
        assert.equal((await provider1.search(ctx, { term: "stringify" })).status, "ok");
        assert.equal((await provider2.search(ctx, { term: "stringify" })).status, "ok");
      }
      assert.equal(manager1.status().workspaces[0]?.storeManifestRevision, revAfterWarm, "manager1 store revision must stay stable");
      assert.equal(manager2.status().workspaces[0]?.storeManifestRevision, revAfterWarm, "manager2 store revision must stay stable");
    } finally {
      await provider1.close().catch(() => undefined);
      await provider2.close().catch(() => undefined);
      await manager1.close().catch(() => undefined);
      await manager2.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("cache miss against an already-refreshed manager reuses its held snapshot (no second scan); synchronize still forces a refresh", async () => {
    const tree = fixture();
    const storeTree = makeTempTree();
    const manager = createCieIndexManager({ storePath: join(storeTree.root, "cie.db"), debounceMs: 10 });
    const provider = createCodeIntelligenceProvider({ indexManager: manager });
    try {
      const ctx = contextFor(tree.root);
      assert.equal((await provider.search(ctx, { term: "stringify" })).status, "ok");
      tree.write("src/display.ts", `${DISPLAY}export function heldReuseFn(): number { return 7; }\n`);
      assert.equal(manager.notePathChanged(tree.root, "src/display.ts"), true);
      await manager.whenIdle(tree.root);
      let refreshCalls = 0;
      const original = manager.refreshWorkspace.bind(manager);
      (manager as unknown as Record<string, unknown>)["refreshWorkspace"] = async (ws: unknown, opts?: unknown) => { refreshCalls += 1; return original(ws as never, opts as never); };
      const seen = await provider.search(ctx, { term: "heldReuseFn" });
      assert.equal(seen.status, "ok", JSON.stringify(seen));
      assert.equal(refreshCalls, 0, "provider must reuse the manager held snapshot instead of a second refreshWorkspace scan");
      refreshCalls = 0;
      assert.equal((await provider.synchronize(ctx)).status, "ok");
      assert.ok(refreshCalls >= 1, "synchronize must still force a fresh refreshWorkspace scan");
    } finally {
      await provider.close().catch(() => undefined);
      await manager.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("HEAD change during held-reuse build disables held reuse on retry and scans the new branch", async () => {
    const tree = fixture();
    tree.write(".git/HEAD", "ref: refs/heads/main\n");
    tree.write(".git/refs/heads/main", `${"a".repeat(40)}\n`);
    const storeTree = makeTempTree();
    const manager = createCieIndexManager({ storePath: join(storeTree.root, "cie.db"), debounceMs: 10 });
    const provider = createCodeIntelligenceProvider({ indexManager: manager });
    try {
      const ctx = contextFor(tree.root);
      assert.equal((await provider.search(ctx, { term: "stringify" })).status, "ok");
      // Manager refreshes and holds a pre-switch snapshot (heldReuseFn).
      tree.write("src/display.ts", `${DISPLAY}export function heldReuseFn(): number { return 7; }\n`);
      assert.equal(manager.notePathChanged(tree.root, "src/display.ts"), true);
      await manager.whenIdle(tree.root);
      let refreshCalls = 0;
      const originalRefresh = manager.refreshWorkspace.bind(manager);
      (manager as unknown as Record<string, unknown>)["refreshWorkspace"] = async (ws: unknown, opts?: unknown) => { refreshCalls += 1; return originalRefresh(ws as never, opts as never); };
      // A branch switch lands while the held snapshot is being reused on
      // attempt 1: new content + new HEAD appear, the held snapshot returned
      // for that attempt is still the pre-switch one.
      const switched = "export function gammaAfterSwitch() { return 1 }\n";
      let switchedMidBuild = false;
      const originalHeld = manager.heldWorkspaceSnapshot.bind(manager);
      (manager as unknown as Record<string, unknown>)["heldWorkspaceSnapshot"] = (ws: unknown) => {
        const held = originalHeld(ws as never);
        if (!switchedMidBuild) {
          switchedMidBuild = true;
          tree.write("src/display.ts", switched);
          tree.write(".git/refs/heads/main", `${"b".repeat(40)}\n`);
        }
        return held;
      };
      const found = await provider.search(ctx, { term: "gammaAfterSwitch" });
      assert.equal(found.status, "ok", JSON.stringify(found));
      const items = (valued(found).value as { items: readonly Record<string, unknown>[] }).items;
      const decl = items.find((i) => i["name"] === "gammaAfterSwitch" && i["symbolKind"] === "function");
      assert.ok(decl, JSON.stringify(items));
      const refs = decl["refs"] as readonly Record<string, unknown>[];
      assert.equal(refs[0]?.["contentHash"], sha256Hex(switched), "retry must serve exact new-branch content, not the pre-switch held snapshot");
      assert.ok(refreshCalls >= 1, "retry after a HEAD-token mismatch must force a manager refreshWorkspace scan, not reuse the held snapshot");
    } finally {
      await provider.close().catch(() => undefined);
      await manager.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("HEAD switch after the warm check but before the build token read does not reuse the pre-switch held snapshot", async () => {
    const tree = fixture();
    tree.write(".git/HEAD", "ref: refs/heads/main\n");
    tree.write(".git/refs/heads/main", `${"a".repeat(40)}\n`);
    const storeTree = makeTempTree();
    const manager = createCieIndexManager({ storePath: join(storeTree.root, "cie.db"), debounceMs: 10 });
    const provider = createCodeIntelligenceProvider({ indexManager: manager });
    try {
      const ctx = contextFor(tree.root);
      assert.equal((await provider.search(ctx, { term: "stringify" })).status, "ok");
      // Manager refreshes and holds a pre-switch snapshot (heldReuseFn).
      tree.write("src/display.ts", `${DISPLAY}export function heldReuseFn(): number { return 7; }\n`);
      assert.equal(manager.notePathChanged(tree.root, "src/display.ts"), true);
      await manager.whenIdle(tree.root);
      let refreshCalls = 0;
      const originalRefresh = manager.refreshWorkspace.bind(manager);
      (manager as unknown as Record<string, unknown>)["refreshWorkspace"] = async (ws: unknown, opts?: unknown) => { refreshCalls += 1; return originalRefresh(ws as never, opts as never); };
      // The switch lands after the provider's warm hit check read the old
      // HEAD token (and during its manager-status gate, which runs before
      // the build's beforeToken read): new content + new HEAD sha appear,
      // while the manager still holds the pre-switch snapshot.
      const switched = "export function gammaBeforeBuildSwitch() { return 1 }\n";
      let switchedBeforeBuild = false;
      const originalStatus = manager.status.bind(manager);
      (manager as unknown as Record<string, unknown>)["status"] = (ws?: unknown) => {
        if (!switchedBeforeBuild) {
          switchedBeforeBuild = true;
          tree.write("src/display.ts", switched);
          tree.write(".git/refs/heads/main", `${"b".repeat(40)}\n`);
        }
        return originalStatus(ws as never);
      };
      const found = await provider.search(ctx, { term: "gammaBeforeBuildSwitch" });
      assert.equal(found.status, "ok", JSON.stringify(found));
      const items = (valued(found).value as { items: readonly Record<string, unknown>[] }).items;
      const decl = items.find((i) => i["name"] === "gammaBeforeBuildSwitch" && i["symbolKind"] === "function");
      assert.ok(decl, JSON.stringify(items));
      const refs = decl["refs"] as readonly Record<string, unknown>[];
      assert.equal(refs[0]?.["contentHash"], sha256Hex(switched), "must serve exact new-branch content, not the pre-switch held snapshot stamped with the new token");
      assert.ok(refreshCalls >= 1, "a HEAD-token change before the build must force a manager refreshWorkspace scan, not held reuse");
    } finally {
      await provider.close().catch(() => undefined);
      await manager.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });
});
