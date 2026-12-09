/**
 * CodeGraph CLI freshness and failure contract (ADR-0005).
 *
 * The index is a cache: edits, deletions and renames are invisible to `query`
 * until `sync`, and only `status --json` reports them. These tests pin that
 * behaviour because the provider decides when to sync from `status`, never from
 * a query result. They also pin the honest missing-index failure (exit 1, empty
 * stdout, message on stderr) that a capability check depends on.
 */

import assert from "node:assert/strict";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  appendFixtureFile,
  codegraphAvailable,
  countLines,
  createFixture,
  lineOf,
  moveOutOfProject,
  parseJson,
  requireFirst,
  runCodegraph,
  SKIP_REASON,
  writeFixtureFile,
  type Fixture,
  type QueryHit,
  type RelationPayload,
  type StatusPayload,
} from "./support.ts";

const available = await codegraphAvailable();
const skip = available ? false : SKIP_REASON;

let fixture: Fixture | undefined;
let trash: string | undefined;
let unindexed: string | undefined;

function root(): string {
  assert.ok(fixture !== undefined, "fixture was not created");
  return fixture.root;
}

function unindexedRoot(): string {
  assert.ok(unindexed !== undefined, "unindexed directory was not created");
  return unindexed;
}

before(async () => {
  if (!available) {
    return;
  }
  fixture = createFixture("cg-fresh-");
  trash = mkdtempSync(join(tmpdir(), "cg-fresh-trash-"));
  unindexed = mkdtempSync(join(tmpdir(), "cg-unindexed-"));
  writeFixtureFile(unindexed, "src/a.ts", "export function lonely(): number {\n  return 1;\n}\n");
  const init = await runCodegraph(["init", "-y", fixture.root], { cwd: fixture.root });
  assert.equal(init.code, 0, `codegraph init failed: ${init.stderr}`);
});

after(() => {
  fixture?.cleanup();
  if (trash !== undefined) {
    rmSync(trash, { recursive: true, force: true });
  }
  if (unindexed !== undefined) {
    rmSync(unindexed, { recursive: true, force: true });
  }
});

test("an edit is invisible to query until sync, while status already reports it", { skip }, async () => {
  appendFixtureFile(root(), "src/format.ts", `\nexport function freshnessProbe(): string {\n  return report(7);\n}\n`);

  const query = await runCodegraph(["query", "freshnessProbe", "-j", "-p", root()], { cwd: root() });
  assert.equal(query.code, 0, query.stderr);
  assert.deepEqual(parseJson<QueryHit[]>(query, "query freshnessProbe before sync"), []);

  const status = await runCodegraph(["status", "--json", root()], { cwd: root() });
  assert.equal(status.code, 0, status.stderr);
  const payload = parseJson<StatusPayload>(status, "status after edit");
  assert.deepEqual(payload.pendingChanges, { added: 0, modified: 1, removed: 0 });
});

test("a changed file produces a stderr warning without breaking JSON stdout", { skip }, async () => {
  const result = await runCodegraph(["callers", "report", "-j", "-p", root()], { cwd: root() });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /changed on disk after it was last indexed/);

  const payload = parseJson<RelationPayload>(result, "callers report on a changed file");
  assert.ok(payload.definitions.length > 0, "callers payload lost its definitions");
});

test("sync applies the edit, clears pending changes and yields the exact new range", { skip }, async () => {
  const sync = await runCodegraph(["sync", root()], { cwd: root() });
  assert.equal(sync.code, 0, sync.stderr);

  const status = await runCodegraph(["status", "--json", root()], { cwd: root() });
  const payload = parseJson<StatusPayload>(status, "status after sync");
  assert.deepEqual(payload.pendingChanges, { added: 0, modified: 0, removed: 0 });

  const query = await runCodegraph(["query", "freshnessProbe", "-j", "-p", root()], { cwd: root() });
  const hits = parseJson<QueryHit[]>(query, "query freshnessProbe after sync");
  const hit = hits.find((entry) => entry.node.kind === "function");
  assert.ok(hit !== undefined, "the new symbol is still missing after sync");
  assert.equal(hit.node.startLine, lineOf(root(), "src/format.ts", "export function freshnessProbe("));
  assert.equal(hit.node.endLine, countLines(root(), "src/format.ts"));
});

test("a deleted file is served stale by query, and only status reports the removal", { skip }, async () => {
  assert.ok(trash !== undefined, "trash directory was not created");
  moveOutOfProject(root(), "src/handlers.ts", trash);

  const query = await runCodegraph(["query", "dispatch", "-j", "-p", root()], { cwd: root() });
  assert.equal(query.code, 0, query.stderr);
  const stale = parseJson<QueryHit[]>(query, "query dispatch after delete");
  assert.ok(
    stale.some((entry) => entry.node.filePath === "src/handlers.ts"),
    "expected the stale node: a deletion is not visible to query before sync",
  );
  assert.equal(query.stderr, "", "query is not expected to warn about a deleted file");

  const status = await runCodegraph(["status", "--json", root()], { cwd: root() });
  const payload = parseJson<StatusPayload>(status, "status after delete");
  assert.deepEqual(payload.pendingChanges, { added: 0, modified: 0, removed: 1 });

  const sync = await runCodegraph(["sync", root()], { cwd: root() });
  assert.equal(sync.code, 0, sync.stderr);

  const after = await runCodegraph(["query", "dispatch", "-j", "-p", root()], { cwd: root() });
  const hits = parseJson<QueryHit[]>(after, "query dispatch after sync");
  assert.equal(
    hits.some((entry) => entry.node.filePath === "src/handlers.ts"),
    false,
    "the deleted file is still indexed after sync",
  );
});

test("a renamed file keeps its old path until sync", { skip }, async () => {
  renameSync(join(root(), "src/format.ts"), join(root(), "src/fmt.ts"));

  const beforeSync = await runCodegraph(["query", "report", "-j", "-p", root()], { cwd: root() });
  const staleHits = parseJson<QueryHit[]>(beforeSync, "query report after rename");
  const stale = staleHits.find((entry) => entry.node.kind === "function" && entry.node.name === "report");
  assert.ok(stale !== undefined, "report vanished from the index");
  assert.equal(stale.node.filePath, "src/format.ts", "a rename is not visible to query before sync");

  const status = await runCodegraph(["status", "--json", root()], { cwd: root() });
  const payload = parseJson<StatusPayload>(status, "status after rename");
  assert.ok(
    payload.pendingChanges.removed + payload.pendingChanges.added > 0,
    `a rename left no pending change: ${JSON.stringify(payload.pendingChanges)}`,
  );

  const sync = await runCodegraph(["sync", root()], { cwd: root() });
  assert.equal(sync.code, 0, sync.stderr);

  const after = await runCodegraph(["query", "report", "-j", "-p", root()], { cwd: root() });
  const fresh = requireFirst(
    parseJson<QueryHit[]>(after, "query report after sync").filter((entry) => entry.node.kind === "function"),
    "report is missing after the rename and sync",
  );
  assert.equal(fresh.node.filePath, "src/fmt.ts");
});

test("an unindexed project fails honestly: exit 1, empty stdout, message on stderr", { skip }, async () => {
  const query = await runCodegraph(["query", "lonely", "-j", "-p", unindexedRoot()], { cwd: unindexedRoot() });
  assert.equal(query.code, 1);
  assert.equal(query.stdout, "");
  assert.match(query.stderr, /not initialized/);

  const callers = await runCodegraph(["callers", "lonely", "-j", "-p", unindexedRoot()], { cwd: unindexedRoot() });
  assert.equal(callers.code, 1);
  assert.equal(callers.stdout, "");
  assert.match(callers.stderr, /not initialized/);

  const status = await runCodegraph(["status", "--json", unindexedRoot()], { cwd: unindexedRoot() });
  assert.equal(status.code, 0);
  const payload = parseJson<StatusPayload>(status, "status of an unindexed project");
  assert.equal(payload.initialized, false);
  assert.equal(payload.lastIndexed, null);
});
