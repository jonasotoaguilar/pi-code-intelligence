import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { SCALE_TASKS } from "../../../../benchmarks/agents/corpus/scale/tasks.ts";
import { candidateCount } from "../../../../benchmarks/agents/corpus/headroom/workspace.ts";
import { tierForChange, tierForSearchSpace } from "../../../../benchmarks/agents/tier.ts";
import {
  callersOf,
  filesUnder,
  namedImports,
  read,
  resolveExportedName,
  resolveSpecifier,
} from "./support/headroom.ts";

/**
 * The scale corpus is re-derived from the committed fixture bytes, like the headroom corpus.
 * Its tiers are recomputed from the measured tree or the declared change, never read from a label,
 * and every answer task has a committed reference answer that the fixture agrees with.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = join(HERE, "../../../../benchmarks/agents");
const PROBES_DIR = join(CORPUS_DIR, "corpus/probes");
const SCALE_ANSWERS = join(CORPUS_DIR, "corpus/scale/gold/answers");

const CONTRACT_SLEEVES = [
  "src/contracts/index.ts",
  "src/contracts/ledger.ts",
  "src/domain/ledger/index.ts",
] as const;

const CONTRACT_MODULE = "src/contracts/ledger.ts";

interface RouteRow {
  readonly method: string;
  readonly path: string;
  readonly handlerFile: string;
  readonly queryKeys: readonly string[];
  readonly operation: string;
}

function routeTable(): RouteRow[] {
  const router = read("src/http/router.ts");
  const rows: RouteRow[] = [];
  for (const match of router.matchAll(
    /\{\s*method:\s*"([A-Z]+)",\s*path:\s*"([^"]+)",\s*handler:\s*"([^"]+)"\s*\}/g,
  )) {
    const method = match[1] as string;
    const path = match[2] as string;
    const handler = match[3] as string;
    const handlerFile = `src/http/handlers/${handler}.ts`;
    const source = read(handlerFile);
    const queryKeys = [...source.matchAll(/request\.query\["([^"]+)"\]/g)]
      .map((hit) => hit[1] as string)
      .filter((key, index, all) => all.indexOf(key) === index)
      .sort();
    const imports = namedImports(handlerFile).filter((entry) => {
      const resolved = resolveSpecifier(handlerFile, entry.module);
      return resolved !== undefined && (resolved.startsWith("src/domain/") || resolved.startsWith("src/db/"));
    });
    const body = source.slice(source.indexOf("export async function handle"));
    let operation = "";
    for (const call of body.matchAll(/\b([A-Za-z0-9_$]+)\s*\(/g)) {
      const local = call[1] as string;
      const imported = imports.find((entry) => entry.local === local && entry.imported !== "createStore");
      if (imported !== undefined) {
        operation = imported.imported;
        break;
      }
    }
    assert.notEqual(operation, "", `${handlerFile} calls a domain or db function`);
    rows.push({ method, path, handlerFile, queryKeys, operation });
  }
  return rows.sort((left, right) =>
    left.method === right.method
      ? left.path.localeCompare(right.path)
      : left.method.localeCompare(right.method),
  );
}

function contractClassification(): {
  barrelImporters: string[];
  directImporters: string[];
  unaffected: string[];
} {
  const sleeves = new Set<string>(CONTRACT_SLEEVES);
  const barrelImporters: string[] = [];
  const directImporters: string[] = [];
  const unaffected: string[] = [];
  for (const file of filesUnder("src")) {
    if (sleeves.has(file)) {
      continue;
    }
    if (!read(file).includes("LedgerStore")) {
      continue;
    }
    const imports = namedImports(file).filter((entry) => entry.imported === "LedgerStore");
    const fromContract = imports.filter((entry) => {
      const resolved = resolveSpecifier(file, entry.module);
      return resolved !== undefined && resolveExportedName(resolved, "LedgerStore") === CONTRACT_MODULE;
    });
    if (fromContract.length === 0) {
      unaffected.push(file);
      continue;
    }
    for (const entry of fromContract) {
      const resolved = resolveSpecifier(file, entry.module);
      if (resolved === CONTRACT_MODULE) {
        directImporters.push(file);
      } else {
        barrelImporters.push(file);
      }
    }
  }
  return {
    barrelImporters: [...new Set(barrelImporters)].sort(),
    directImporters: [...new Set(directImporters)].sort(),
    unaffected: [...new Set(unaffected)].sort(),
  };
}

function referenceAnswer(taskId: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(SCALE_ANSWERS, `${taskId}.json`), "utf8")) as Record<string, unknown>;
}

test("the scale corpus holds at least six tasks over all three measured tiers", () => {
  assert.ok(SCALE_TASKS.length >= 6, `expected at least six tasks, got ${SCALE_TASKS.length}`);
  const ids = SCALE_TASKS.map((task) => task.id);
  assert.equal(new Set(ids).size, ids.length, "task ids are unique");
  assert.deepEqual(
    [...new Set(SCALE_TASKS.map((task) => task.tier))].sort(),
    ["large", "medium", "small"],
    "the corpus covers small, medium and large",
  );
  for (const task of SCALE_TASKS) {
    assert.equal(task.fixture, "headroom", `${task.id} runs on the committed headroom fixture`);
    assert.equal(task.repo, undefined, `${task.id} is authored on a committed fixture, not a clone`);
    assert.equal(task.verifier.probe, `${task.id}.test.ts`, `${task.id} follows the probe naming`);
    assert.ok(existsSync(join(PROBES_DIR, task.verifier.probe)), `${task.id} has a committed probe`);
    assert.ok(task.limits.maxTurns > 0, `${task.id} has a turn cap`);
    assert.ok(task.limits.wallTimeMs > 0, `${task.id} has a wall-clock cap`);
  }
});

test("every scale task carries a headroom note that names the turn cap", () => {
  for (const task of SCALE_TASKS) {
    const note = task.headroom;
    assert.ok(note !== undefined, `${task.id} carries a headroom note`);
    assert.ok(note.length >= 120, `${task.id}'s note explains the failure in full`);
    assert.match(note, /\bturn/i, `${task.id}'s note names the turn budget it defeats`);
    assert.match(note, /\b(grep|search|read|edit)\b/i, `${task.id}'s note names the strategy it defeats or control`);
  }
});

test("each scale task's tier is the one tier.ts computes", () => {
  for (const task of SCALE_TASKS) {
    if (task.front === "exploration") {
      const search = task.search;
      assert.ok(search !== undefined, `${task.id} declares its measured search space`);
      const computed = tierForSearchSpace({
        candidates: candidateCount(search.directory),
        hops: search.hops,
        ambiguous: search.ambiguous,
      });
      assert.equal(task.tier, computed, `${task.id}: declared ${task.tier}, tree says ${computed}`);
      continue;
    }
    const change = task.change;
    assert.ok(change !== undefined, `${task.id} declares its measured change size`);
    const touchesTests = (task.verifier.editable ?? []).some((path) => path.startsWith("tests/"));
    const computed = tierForChange({
      files: change.files,
      netLines: change.netLines,
      touchesTests,
    });
    assert.equal(task.tier, computed, `${task.id}: declared ${task.tier}, change says ${computed}`);
  }
});

test("the route query-key answer is what the router and handler bytes give", () => {
  const expected = routeTable().map((row) => ({
    method: row.method,
    path: row.path,
    handlerFile: row.handlerFile,
    queryKeys: row.queryKeys,
  }));
  assert.deepEqual(referenceAnswer("scale-handler-routes-read")["routes"], expected);
  assert.equal(expected.length, 6, "every route in the table is answered");
  assert.ok(
    expected.some((row) => row.queryKeys.length === 0),
    "one route reads no query key, so a blanket assumption fails",
  );
});

test("the route operation answer is the first domain or db call in each handler", () => {
  const expected = routeTable().map((row) => ({
    method: row.method,
    path: row.path,
    handlerFile: row.handlerFile,
    operation: row.operation,
  }));
  assert.deepEqual(referenceAnswer("scale-handler-operations-read")["routes"], expected);
  const unique = new Set(expected.map((row) => row.operation));
  assert.equal(unique.size, expected.length, "the six routes have six distinct operations");
});

test("the contract impact answer is the import graph's classification", () => {
  const expected = contractClassification();
  assert.deepEqual(referenceAnswer("scale-contract-impact-edit"), expected);
  const edited = [...expected.barrelImporters, ...expected.directImporters].sort();
  assert.equal(edited.length, 8, "eight files import the contract through its barrel or module");
  assert.equal(callersOf("appendEntry", "src/domain/ledger/append.ts", filesUnder("src")).includes("src/http/handlers/export.ts"), true);
  assert.ok(
    edited.every((file) => read(file).endsWith("\n")),
    "every edited contract dependant ends with a newline before the marker",
  );
});

test("the small control answer is the literal the contract declares", () => {
  const match = /export const STORE_VERSION = "([^"]+)";/.exec(read("src/contracts/ledger.ts"));
  assert.ok(match !== null, "STORE_VERSION is declared in the contract module");
  assert.deepEqual(referenceAnswer("scale-single-constant-control"), {
    file: "src/contracts/ledger.ts",
    value: match[1],
  });
});

test("the scale reference answers are complete and never inside the fixture", () => {
  const answerTasks = SCALE_TASKS.filter((task) => task.prompt.includes("answer.json"));
  for (const task of answerTasks) {
    assert.ok(
      existsSync(join(SCALE_ANSWERS, `${task.id}.json`)),
      `${task.id} has a committed reference answer`,
    );
  }
  for (const task of SCALE_TASKS.filter((candidate) => !candidate.prompt.includes("answer.json"))) {
    assert.equal(
      existsSync(join(SCALE_ANSWERS, `${task.id}.json`)),
      false,
      `${task.id} writes no answer file, so it has no answer gold`,
    );
  }
});

test("the edit tasks touch four to eight committed files and their probes read the resulting bytes", () => {
  const editTasks = SCALE_TASKS.filter((task) => task.front === "implementation");
  const sizeCounts = editTasks.map((task) => ({
    id: task.id,
    files: task.change?.files ?? 0,
    editable: task.verifier.editable?.length ?? 0,
    probe: readFileSync(join(PROBES_DIR, task.verifier.probe), "utf8"),
  }));
  assert.ok(editTasks.length >= 2, "the corpus has at least two multi-edit tasks");
  for (const entry of sizeCounts) {
    assert.ok(entry.files >= 4 && entry.files <= 8, `${entry.id} changes 4-8 files`);
    assert.equal(entry.editable, entry.files, `${entry.id}'s editable list matches its change size`);
    assert.match(entry.probe, /readFileSync/, `${entry.id}'s probe reads the resulting file bytes`);
  }
});

test("scale turn caps are decoupled from the verdict while wall time stays unchanged", () => {
  const expected: Readonly<Record<string, { readonly turns: number; readonly wallTimeMs: number }>> = {
    "scale-handler-routes-read": { turns: 10, wallTimeMs: 240_000 },
    "scale-handler-operations-read": { turns: 10, wallTimeMs: 240_000 },
    "scale-handler-imports-edit": { turns: 8, wallTimeMs: 180_000 },
    "scale-contract-revision-edit": { turns: 6, wallTimeMs: 180_000 },
    "scale-contract-impact-edit": { turns: 10, wallTimeMs: 480_000 },
    "scale-single-constant-control": { turns: 8, wallTimeMs: 120_000 },
  };
  for (const task of SCALE_TASKS) {
    const cap = expected[task.id];
    assert.ok(cap !== undefined, `${task.id} has a pinned cap`);
    assert.equal(task.limits.maxTurns, cap.turns, `${task.id} doubles its turn cap without a cliff`);
    assert.equal(task.limits.wallTimeMs, cap.wallTimeMs, `${task.id} keeps its wall-clock cap`);
    assert.ok(task.prompt.includes(`Turn limit: ${cap.turns} turns.`), `${task.id}'s prompt states its turn cap`);
    const note = task.headroom ?? "";
    assert.match(note, /cap no longer decides pass alone/i, `${task.id}'s headroom note states the new intent`);
    assert.match(note, /fewer turns/i, `${task.id}'s headroom note states that batching saves turns`);
  }
});
