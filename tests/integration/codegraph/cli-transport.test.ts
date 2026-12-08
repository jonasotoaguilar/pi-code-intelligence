/**
 * CodeGraph CLI transport contract (ADR-0005).
 *
 * Encodes what `explore` may rely on: JSON subcommands with exact line ranges,
 * relationship edges that are real graph records, a structured context command,
 * and the fact that `explore`/`node` prose is never parsed. The fixture is a
 * fresh temp checkout; the real `codegraph` binary is required and the suite
 * skips with a diagnostic otherwise.
 */

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  assertTempPath,
  codegraphAvailable,
  countLines,
  createFixture,
  lineOf,
  parseJson,
  requireFirst,
  runCodegraph,
  SKIP_REASON,
  type ContextPayload,
  type Fixture,
  type ImpactPayload,
  type QueryHit,
  type RelationPayload,
  type StatusPayload,
} from "./support.ts";

const available = await codegraphAvailable();
const skip = available ? false : SKIP_REASON;

let fixture: Fixture | undefined;

function root(): string {
  assert.ok(fixture !== undefined, "fixture was not created");
  return fixture.root;
}

before(async () => {
  if (!available) {
    return;
  }
  fixture = createFixture("cg-transport-");
  const init = await runCodegraph(["init", "-y", fixture.root], { cwd: fixture.root });
  assert.equal(init.code, 0, `codegraph init failed: ${init.stderr}`);
});

after(() => {
  fixture?.cleanup();
});

test("the fixture guard refuses paths outside the OS temp directory", () => {
  assertTempPath(join(tmpdir(), "allowed"));
  assert.throws(() => assertTempPath("/home/somebody/project"), /outside the OS temp directory/);
  assert.throws(() => assertTempPath(join(process.cwd(), "tests", "integration")), /outside the OS temp directory/);
});

test("init builds a complete index that status reports as structured JSON", { skip }, async () => {
  const result = await runCodegraph(["status", "--json", root()], { cwd: root() });
  assert.equal(result.code, 0, result.stderr);
  const status = parseJson<StatusPayload>(result, "status --json");

  assert.equal(status.initialized, true);
  assert.equal(status.fileCount, 3);
  assert.ok((status.nodeCount ?? 0) > 0, "index reports no nodes");
  assert.ok((status.edgeCount ?? 0) > 0, "index reports no edges");
  assert.equal(status.index.state, "complete");
  assert.equal(status.index.filesWithParseErrors, 0);
  assert.deepEqual(status.pendingChanges, { added: 0, modified: 0, removed: 0 });
  assert.equal(status.rebuildInProgress, false);
  assert.deepEqual(status.languages, ["typescript"]);
});

test("query --json returns symbol records with exact file:line ranges", { skip }, async () => {
  const result = await runCodegraph(["query", "report", "-j", "-p", root()], { cwd: root() });
  assert.equal(result.code, 0, result.stderr);
  const hits = parseJson<QueryHit[]>(result, "query report");

  const hit = hits.find((entry) => entry.node.kind === "function" && entry.node.name === "report");
  assert.ok(hit !== undefined, `no function report in ${JSON.stringify(hits.map((entry) => entry.node.name))}`);

  assert.equal(hit.node.filePath, "src/format.ts");
  assert.equal(hit.node.startLine, lineOf(root(), "src/format.ts", "export function report("));
  assert.equal(hit.node.endLine, countLines(root(), "src/format.ts"));
  assert.equal(hit.node.signature, "(cents: number): string");
  assert.equal(hit.node.isExported, true);
  assert.match(hit.node.id, /^function:/);
  assert.equal(typeof hit.node.startColumn, "number");
  assert.equal(typeof hit.node.endColumn, "number");
});

test("a symbol missing from the index answers an empty array, not an error", { skip }, async () => {
  const result = await runCodegraph(["query", "notASymbolInThisFixture", "-j", "-p", root()], { cwd: root() });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(parseJson<QueryHit[]>(result, "query unknown"), []);
});

test("callers/callees --json expose relationship edges with their call sites", { skip }, async () => {
  const callersResult = await runCodegraph(["callers", "Format.Price", "-j", "-p", root()], { cwd: root() });
  assert.equal(callersResult.code, 0, callersResult.stderr);
  const callers = parseJson<RelationPayload>(callersResult, "callers Format.Price");

  assert.equal(callers.ambiguous, false);
  assert.equal(callers.truncated, false);
  const definition = requireFirst(callers.definitions, "callers payload has no definitions");
  const caller = requireFirst(definition.callers ?? [], "callers payload has no callers");
  assert.equal(caller.name, "report");
  assert.equal(caller.filePath, "src/format.ts");
  assert.deepEqual(caller.lines, [lineOf(root(), "src/format.ts", "Format.Price(cents)")]);
  assert.deepEqual(caller.relationships, ["calls"]);

  const edge = requireFirst(definition.edges, "callers payload has no edges");
  assert.equal(edge.kind, "calls");
  assert.equal(edge.source, caller.id);
  assert.equal(edge.metadata?.resolvedBy, "qualified-name");
  assert.equal(edge.metadata?.refName, "Format.Price");
  assert.equal(edge.line, lineOf(root(), "src/format.ts", "Format.Price(cents)"));

  const calleesResult = await runCodegraph(["callees", "report", "-j", "-p", root()], { cwd: root() });
  assert.equal(calleesResult.code, 0, calleesResult.stderr);
  const callees = parseJson<RelationPayload>(calleesResult, "callees report");
  const callee = requireFirst(requireFirst(callees.definitions, "callees payload has no definitions").callees ?? [], "report has no callees");
  assert.equal(callee.name, "Price");
  assert.equal(callee.kind, "method");
  assert.equal(callee.filePath, "src/format.ts");
});

test("aliased imports are resolved to the real callee, not reported as a string match", { skip }, async () => {
  const result = await runCodegraph(["callers", "report", "-j", "-p", root()], { cwd: root() });
  assert.equal(result.code, 0, result.stderr);
  const payload = parseJson<RelationPayload>(result, "callers report");

  const definition = requireFirst(payload.definitions, "callers report has no definitions");
  const callers = definition.callers ?? [];
  const viaAlias = callers.find((entry) => entry.filePath === "src/handlers.ts");
  assert.ok(viaAlias !== undefined, `handlers.ts does not call report through its alias: ${JSON.stringify(callers)}`);
  assert.equal(viaAlias.name, "onUserCreated");
  const edge = (definition.edges ?? []).find((entry) => entry.source === viaAlias.id);
  assert.ok(edge !== undefined, "no edge for the aliased call");
  assert.equal(edge.metadata?.refName, "renderReport");
});

test("impact --json reports coarse affected symbols and honours a depth bound", { skip }, async () => {
  const result = await runCodegraph(["impact", "Format.Price", "-j", "-d", "2", "-p", root()], { cwd: root() });
  assert.equal(result.code, 0, result.stderr);
  const payload = parseJson<ImpactPayload>(result, "impact Format.Price");

  assert.equal(payload.depth, 2);
  assert.ok(payload.affected.some((entry) => entry.name === "report" && entry.filePath === "src/format.ts"), "report is not in the impact radius");
  assert.ok(payload.affected.some((entry) => entry.kind === "file" && entry.filePath === "tests/format.test.ts"), "the test file is not in the impact radius");
  assert.ok(payload.affected.some((entry) => entry.name === "onUserCreated" && entry.filePath === "src/handlers.ts"), "the aliased caller is not in the impact radius");
  assert.ok(payload.edgeCount > 0, "impact returned no edges");
  const definition = requireFirst(payload.definitions, "impact payload has no definitions");
  assert.ok(definition.edges.length > 0, "impact returned no traversed edges");
  assert.equal(definition.nodeCount, payload.nodeCount);
  // Affected records carry only a start line: an impact hit is a symbol-level ref, never a source range.
  const affected = requireFirst(payload.affected, "impact returned no affected symbols");
  assert.equal(typeof affected.startLine, "number");
  assert.equal("endLine" in affected, false);
});

test("context --format json is the structured substitute for the prose explore command", { skip }, async () => {
  const result = await runCodegraph(["context", "price formatting", "--format", "json", "-p", root()], { cwd: root() });
  assert.equal(result.code, 0, result.stderr);
  const payload = parseJson<ContextPayload>(result, "context --format json");

  assert.equal(payload.query, "price formatting");
  assert.ok(payload.summary.length > 0);
  const price = payload.entryPoints.find((entry) => entry.name === "Price");
  assert.ok(price !== undefined, `Price is not an entry point: ${JSON.stringify(payload.entryPoints.map((entry) => entry.name))}`);
  assert.equal(price.filePath, "src/format.ts");
  assert.equal(price.startLine, lineOf(root(), "src/format.ts", "static Price("));
  assert.equal(price.endLine, lineOf(root(), "src/format.ts", "  }"));
});

test("explore stays prose: no JSON mode, so its text is never parsed into edges", { skip }, async () => {
  const prose = await runCodegraph(["explore", "price formatting", "-p", root()], { cwd: root() });
  assert.equal(prose.code, 0, prose.stderr);
  assert.match(prose.stdout, /^\*\*Exploration: price formatting\*\*/);
  assert.match(prose.stdout, /src\/format\.ts/);

  const rejected = await runCodegraph(["explore", "price formatting", "--json", "-p", root()], { cwd: root() });
  assert.equal(rejected.code, 1);
  assert.match(rejected.stderr, /unknown option '--json'/);
  assert.equal(rejected.stdout, "");
});

test("a CLI operation leaves no daemon, socket or background process behind", { skip }, async () => {
  const status = await runCodegraph(["status", "--json", root()], { cwd: root() });
  assert.equal(status.code, 0, status.stderr);

  const artifacts = readdirSync(join(root(), ".codegraph"));
  assert.equal(artifacts.includes("daemon.sock"), false, `unexpected daemon socket: ${artifacts.join(",")}`);
  assert.equal(artifacts.includes("daemon.pid"), false, `unexpected daemon pid file: ${artifacts.join(",")}`);
  assert.ok(artifacts.includes("codegraph.db"), `index database missing: ${artifacts.join(",")}`);
});
