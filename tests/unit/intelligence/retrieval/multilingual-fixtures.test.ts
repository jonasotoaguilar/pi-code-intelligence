import assert from "node:assert/strict";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { before, describe, test } from "node:test";

import type {
  Evidence,
  EvidenceOutcome,
  RelationQuery,
  SymbolQuery,
  TextSearchQuery,
} from "../../../../contracts/evidence.ts";
import { retrieveExploration } from "../../../../lib/intelligence/retrieval/retrieve.ts";
import { contextFor, evidenceResult, fakeStructural, fakeTextual, refTo, sha256 } from "../support.ts";

/**
 * Multilingual retrieval fixtures (plan §6 E01b, §11).
 *
 * `benchmarks/fixtures/multilingual-repo` is a small hand-written session service with English,
 * Spanish, Portuguese and Japanese prose. Every query below asks for one file and the answer must
 * name that file and line, or report an honest no-match with its reason. Two provider doubles
 * complete the picture without a model or a network call: a declared structural index of the
 * fixture's own symbols and call edges, and a literal text search that really reads the fixture
 * bytes, so `explore` verifies every returned range against the file on disk.
 *
 * What these fixtures pin, and nothing more: Latin identifiers, camelCase keys, paths with an
 * extension and the shape punctuation (`?`, `？`) reach the same evidence under Spanish,
 * Portuguese and Japanese prose, and a space-free Japanese run is looked up as one literal string.
 * They do not claim Japanese word segmentation, transliteration or semantic matching.
 */

const FIXTURE_ROOT = realpathSync(
  fileURLToPath(new URL("../../../../benchmarks/fixtures/multilingual-repo", import.meta.url)),
);

interface DeclaredSymbol {
  readonly path: string;
  readonly name: string;
  readonly symbolKind: string;
  readonly startLine: number;
  readonly endLine: number;
}

/** The fixture's symbols, as a structural index would hold them; ranges are checked below. */
const SYMBOLS: readonly DeclaredSymbol[] = [
  { path: "src/session.ts", name: "SessionState", symbolKind: "interface", startLine: 1, endLine: 4 },
  { path: "src/session.ts", name: "validateSession", symbolKind: "function", startLine: 6, endLine: 8 },
  { path: "src/session.ts", name: "refreshSession", symbolKind: "function", startLine: 10, endLine: 12 },
  { path: "src/middleware.ts", name: "requireSession", symbolKind: "function", startLine: 3, endLine: 5 },
  { path: "tests/session.test.ts", name: "testRefresh", symbolKind: "function", startLine: 3, endLine: 5 },
];

/** Call edges of the fixture: `requireSession` and the test call `refreshSession`. */
const CALLERS: ReadonlyArray<{ path: string; from: string; to: string; startLine: number; endLine: number }> = [
  { path: "src/middleware.ts", from: "requireSession", to: "refreshSession", startLine: 3, endLine: 5 },
  { path: "tests/session.test.ts", from: "testRefresh", to: "refreshSession", startLine: 3, endLine: 5 },
];

let contents: Map<string, string>;
let hashes: Map<string, string>;

function contentOf(path: string): string {
  const text = contents.get(path);
  assert.ok(text !== undefined, `no fixture file ${path}`);
  return text;
}

/**
 * The line a query is expected to reach, resolved from the fixture's own bytes so an edit to the
 * fixture cannot silently move the assertion.
 */
function lineOf(path: string, needle: string): number {
  const index = contentOf(path).split("\n").findIndex((line) => line.includes(needle));
  assert.notEqual(index, -1, `${path} has no line containing "${needle}"`);
  return index + 1;
}

function linesOf(path: string): number {
  return contentOf(path).split("\n").length;
}

function hashOf(path: string): string {
  const contentHash = hashes.get(path);
  assert.ok(contentHash !== undefined, `no hash for ${path}`);
  return contentHash;
}

function workspaceId(): string {
  return sha256(`workspace:${FIXTURE_ROOT}`);
}

function refFor(path: string, startLine: number, endLine: number, symbol?: string) {
  return refTo(workspaceId(), hashOf(path), path, startLine, endLine, symbol);
}

function structuralIndex() {
  return fakeStructural({
    search: (query: SymbolQuery): EvidenceOutcome => {
      const term = query.term.toLowerCase();
      const items: Evidence[] = SYMBOLS.filter((symbol) => symbol.name.toLowerCase().includes(term)).map(
        (symbol) => ({
          id: `codegraph:${symbol.path}:${symbol.name}`,
          kind: "symbol",
          provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
          confidence: "verified",
          freshness: "current",
          refs: [refFor(symbol.path, symbol.startLine, symbol.endLine, symbol.name)],
          name: symbol.name,
          symbolKind: symbol.symbolKind,
        }),
      );
      return evidenceResult(items);
    },
    relationships: (query: RelationQuery): EvidenceOutcome => {
      if (query.direction !== "callers") {
        return evidenceResult([]);
      }
      const items: Evidence[] = CALLERS.filter((edge) => edge.to === query.symbol).map((edge) => ({
        id: `codegraph:callers:${edge.path}:${edge.from}`,
        kind: "relation",
        provenance: { provider: "codegraph", operation: "callers --json", revision: "gen-1" },
        confidence: "inferred",
        freshness: "current",
        refs: [refFor(edge.path, edge.startLine, edge.endLine, edge.from)],
        relation: "calls",
        from: edge.from,
        to: edge.to,
      }));
      return evidenceResult(items);
    },
  });
}

/** A literal text search over the real fixture bytes: one match per line that contains the pattern. */
function literalSearch(): ReturnType<typeof fakeTextual> {
  return fakeTextual((query: TextSearchQuery) => {
    const items: Evidence[] = [];
    for (const path of [...contents.keys()].sort()) {
      const lines = contentOf(path).split("\n");
      for (const [index, line] of lines.entries()) {
        if (!line.includes(query.pattern)) {
          continue;
        }
        items.push({
          id: `rg:${path}:${String(index + 1)}`,
          kind: "text-match",
          provenance: { provider: "ripgrep", operation: "rg --json", revision: hashOf(path) },
          confidence: "verified",
          freshness: "current",
          refs: [refFor(path, index + 1, index + 1)],
          mode: "literal",
          line: index + 1,
          preview: line,
        });
      }
    }
    return evidenceResult(items);
  });
}

interface Run {
  readonly result: Awaited<ReturnType<typeof retrieveExploration>>;
  readonly structural: ReturnType<typeof structuralIndex>;
  readonly textual: ReturnType<typeof fakeTextual>;
}

async function explore(query: string): Promise<Run> {
  const structural = structuralIndex();
  const textual = literalSearch();
  const result = await retrieveExploration(
    { query, ctx: contextFor(FIXTURE_ROOT) },
    { structural, textual, now: () => 0 },
  );
  return { result, structural, textual };
}

/** The returned item whose verified range contains `line`, or undefined when nothing covers it. */
function locate(run: Run, path: string, line: number) {
  return run.result.groups
    .flatMap((group) => group.items)
    .find((item) => item.relativePath === path && item.startLine <= line && item.endLine >= line);
}

function locations(run: Run): string[] {
  return run.result.groups.flatMap((group) =>
    group.items.map((item) => `${item.relativePath}:${String(item.startLine)}-${String(item.endLine)}`),
  );
}

function provider(run: Run, role: "structural" | "textual"): string | undefined {
  return run.result.coverage.providers.find((entry) => entry.role === role)?.status;
}

before(() => {
  contents = new Map();
  hashes = new Map();
  const paths = readdirSync(FIXTURE_ROOT, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.split("\\").join("/"))
    .filter((entry) => statSync(join(FIXTURE_ROOT, entry)).isFile())
    .sort();
  assert.ok(paths.length >= 9, `the fixture repository is missing files: ${paths.join(", ")}`);
  for (const path of paths) {
    const text = readFileSync(join(FIXTURE_ROOT, path), "utf8");
    contents.set(path, text);
    hashes.set(path, sha256(text));
  }
  // A declared range is only honest while the file still holds that declaration.
  for (const symbol of SYMBOLS) {
    const line = contentOf(symbol.path).split("\n")[symbol.startLine - 1] ?? "";
    assert.ok(line.includes(symbol.name), `${symbol.path}:${String(symbol.startLine)} does not declare ${symbol.name}`);
    assert.ok(symbol.endLine <= linesOf(symbol.path), `${symbol.path} has no line ${String(symbol.endLine)}`);
  }
});

describe("English", () => {
  test("an identifier-shaped query returns the definition, its caller and the test candidate", async () => {
    const run = await explore("refreshSession");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.result.intent, { shape: "identifier", mode: "structural" });
    const definition = run.result.groups.find((group) => group.group === "primary")?.items[0];
    assert.equal(definition?.relativePath, "src/session.ts");
    assert.equal(definition?.startLine, lineOf("src/session.ts", "export function refreshSession"));
    assert.equal(definition?.symbol, "refreshSession");
    // The graph answered with an exact definition, so no text fan-out was spent.
    assert.equal(provider(run, "textual"), "skipped");
    assert.deepEqual(
      run.result.groups.filter((group) => group.group === "caller").map((group) => group.items[0]?.symbol),
      ["requireSession"],
    );
  });

  test("a key-shaped query the graph does not index is answered by text and published as text evidence", async () => {
    const run = await explore("retryBudget");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.structural.searches.map((search) => search.term), ["retryBudget"]);
    assert.equal(provider(run, "structural"), "no-matches");
    // The shape hint said "identifier"; the graph had no such symbol and the text search did answer.
    assert.deepEqual(run.result.intent, { shape: "identifier", mode: "textual" });
    assert.ok(locate(run, "config/settings.json", lineOf("config/settings.json", '"retryBudget"')));
    assert.ok(locate(run, "src/config.ts", lineOf("src/config.ts", "retryBudget: number")));
  });

  test("a path-shaped query returns the locations that name the path", async () => {
    const run = await explore("src/session.ts");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.result.intent, { shape: "file-path", mode: "textual" });
    // `explore` looks the path up as text, so the answer is every location that mentions it.
    assert.deepEqual(run.textual.searches.map((search) => search.pattern), ["src/session.ts"]);
    assert.ok(locate(run, "docs/guia.md", lineOf("docs/guia.md", "`src/session.ts`")));
    assert.ok(locate(run, "tests/session.test.ts", lineOf("tests/session.test.ts", "../src/session.ts")));
  });

  test("a prose question returns the implementation and its caller", async () => {
    const run = await explore("How does a session refresh reach the middleware?");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.result.intent, { shape: "question", mode: "hybrid" });
    const definition = run.result.groups.find((group) => group.group === "primary")?.items[0];
    assert.equal(definition?.relativePath, "src/session.ts");
    assert.equal(definition?.symbol, "refreshSession");
    assert.equal(definition?.startLine, lineOf("src/session.ts", "export function refreshSession"));
    assert.ok(locate(run, "src/middleware.ts", lineOf("src/middleware.ts", "return refreshSession(state);")));
  });
});

describe("Spanish", () => {
  test("an identifier inside a question is looked up first and reaches its definition", async () => {
    const run = await explore("¿Dónde se define refreshSession?");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    // The Latin identifier is the first structural term even though the question is Spanish.
    assert.deepEqual(run.structural.searches.map((search) => search.term), ["refreshSession"]);
    assert.deepEqual(run.result.intent, { shape: "question", mode: "hybrid" });
    assert.ok(
      locate(run, "src/session.ts", lineOf("src/session.ts", "export function refreshSession")),
      locations(run).join(" | "),
    );
  });

  test("a key named in Spanish prose is still reached textually", async () => {
    const run = await explore("¿Dónde se define retryBudget?");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.structural.searches.map((search) => search.term), ["retryBudget"]);
    assert.deepEqual(run.result.intent, { shape: "question", mode: "textual" });
    assert.ok(locate(run, "config/settings.json", lineOf("config/settings.json", '"retryBudget"')));
  });

  test("a path named in Spanish prose returns the location that reads it", async () => {
    const run = await explore("¿Qué contiene config/settings.json?");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.result.intent, { shape: "question", mode: "textual" });
    assert.ok(locate(run, "src/config.ts", lineOf("src/config.ts", "SETTINGS_PATH =")));
  });

  test("a prose-only question returns the Spanish document that answers it", async () => {
    const run = await explore("¿Cómo se renueva una sesión caducada?");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.result.intent, { shape: "question", mode: "textual" });
    const expected = lineOf("docs/guia.md", "Se renueva la sesión");
    assert.ok(locate(run, "docs/guia.md", expected), locations(run).join(" | "));
    // The accented question word is kept whole, so `nde` can never displace a real term.
    assert.equal(run.textual.searches.some((search) => search.pattern === "nde"), false);
  });
});

describe("Portuguese", () => {
  test("an identifier inside a question reaches its definition as the primary answer", async () => {
    const run = await explore("Onde está refreshSession definida?");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.structural.searches.map((search) => search.term), ["refreshSession"]);
    assert.deepEqual(run.result.intent, { shape: "question", mode: "hybrid" });
    const definition = run.result.groups.find((group) => group.group === "primary")?.items[0];
    assert.equal(definition?.relativePath, "src/session.ts");
    assert.equal(definition?.symbol, "refreshSession");
    assert.equal(definition?.startLine, lineOf("src/session.ts", "export function refreshSession"));
  });

  test("a key named in Portuguese prose is still reached textually", async () => {
    const run = await explore("Onde está definido retryBudget?");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.structural.searches.map((search) => search.term), ["retryBudget"]);
    assert.deepEqual(run.result.intent, { shape: "question", mode: "textual" });
    assert.ok(locate(run, "config/settings.json", lineOf("config/settings.json", '"retryBudget"')));
  });

  test("a path named in Portuguese prose returns the location that reads it", async () => {
    const run = await explore("O que há em config/settings.json?");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.result.intent, { shape: "question", mode: "textual" });
    assert.ok(locate(run, "src/config.ts", lineOf("src/config.ts", "SETTINGS_PATH =")));
  });

  test("a prose-only question returns the Portuguese document that answers it", async () => {
    const run = await explore("Como renovar uma sessão expirada?");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.result.intent, { shape: "question", mode: "textual" });
    assert.ok(locate(run, "docs/guia-pt.md", lineOf("docs/guia-pt.md", "Como renovar")));
  });
});

describe("Japanese", () => {
  test("an identifier inside a Japanese question reaches its definition", async () => {
    const run = await explore("refreshSession の定義はどこですか？");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.structural.searches.map((search) => search.term), ["refreshSession"]);
    assert.deepEqual(run.result.intent, { shape: "question", mode: "hybrid" });
    assert.ok(
      locate(run, "src/session.ts", lineOf("src/session.ts", "export function refreshSession")),
      locations(run).join(" | "),
    );
  });

  test("a key named in Japanese prose is still reached textually", async () => {
    const run = await explore("retryBudget の設定はどこですか？");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.structural.searches.map((search) => search.term), ["retryBudget"]);
    assert.deepEqual(run.result.intent, { shape: "question", mode: "textual" });
    assert.ok(locate(run, "config/settings.json", lineOf("config/settings.json", '"retryBudget"')));
  });

  test("a path named in Japanese prose returns the location that reads it", async () => {
    const run = await explore("config/settings.json の内容は？");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    assert.deepEqual(run.result.intent, { shape: "question", mode: "textual" });
    assert.ok(locate(run, "src/config.ts", lineOf("src/config.ts", "SETTINGS_PATH =")));
  });

  test("a space-free Japanese question is looked up as one literal string", async () => {
    const run = await explore("セッションを更新する方法は？");
    assert.equal(run.result.outcome, "found", JSON.stringify(run.result.coverage));
    // Without word segmentation the whole run is the term; the fixture document contains it.
    assert.deepEqual(run.textual.searches.map((search) => search.pattern), ["セッションを更新する方法は"]);
    assert.deepEqual(run.result.intent, { shape: "question", mode: "textual" });
    assert.ok(locate(run, "docs/guide-ja.md", lineOf("docs/guide-ja.md", "セッションを更新する方法は")));
  });

  test("a question nothing in the fixture answers is an honest empty result", async () => {
    const run = await explore("データベースの移行手順は？");
    assert.equal(run.result.outcome, "empty");
    assert.deepEqual(run.result.groups, []);
    assert.equal(provider(run, "structural"), "no-matches");
    assert.equal(provider(run, "textual"), "no-matches");
    // No evidence at all: the published intent stays the shape hint, and the reason is stated.
    assert.deepEqual(run.result.intent, { shape: "question", mode: "hybrid" });
    assert.match(run.result.message ?? "", /no matching evidence was found/);
    assert.equal(run.result.coverage.completeness, "complete-within-scope");
  });
});
