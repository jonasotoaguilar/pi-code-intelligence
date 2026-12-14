import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { HARD_NEGATIVES, PLANTED_CHAINS, findingKey } from "../../../../benchmarks/agents/corpus/headroom/findings.ts";
import {
  APPEND_ENTRY_CALLERS,
  APPEND_ENTRY_TESTS,
  BARREL_IMPORTERS,
  CONTRACT_SLEEVES,
  DIRECT_IMPORTERS,
  HEADROOM_GROUPS,
  HEADROOM_TASKS,
  REPORT_FLOW_DYNAMIC_HOP,
  REPORT_FLOW_EXECUTION_ALIAS,
  REPORT_FLOW_PATH,
  UNAFFECTED_BY_CONTRACT,
  VULNERABILITY_GROUND_TRUTH,
} from "../../../../benchmarks/agents/corpus/headroom/tasks.ts";
import { HEADROOM_FIXTURE_DIR, candidateCount, fixtureDigest, listFixtureFiles } from "../../../../benchmarks/agents/corpus/headroom/workspace.ts";
import { tierForChange, tierForSearchSpace } from "../../../../benchmarks/agents/tier.ts";
import {
  filesUnder,
  lines,
  methodRange,
  namedImports,
  namespaceImports,
  read,
  resolveExportedName,
  resolveSpecifier,
  callersOf,
} from "./support/headroom.ts";

/**
 * The headroom corpus cannot rot and cannot be vacuous.
 *
 * The corpus exists because a task whose answer one `grep` produces measures nothing
 * (`odd/tasks/tool-surface.md` T6). So nothing here is asserted from the corpus' own constants: every
 * claim is re-derived from the committed fixture bytes, and the assertions are the ones that fail if
 * a task stops having headroom, if a gold path drifts from the tree, or if a vulnerability line stops
 * naming the method it is attributed to.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = join(HERE, "../../../../benchmarks/agents");
const PROBES_DIR = join(CORPUS_DIR, "corpus/probes");
const HEADROOM_ANSWERS = join(CORPUS_DIR, "corpus/headroom/gold/answers");

/** The contract barrels a `LedgerStore` import can legitimately arrive through. */
const CONTRACT_BARREL_CHAIN = [
  "src/contracts/index.ts",
  "src/index.ts",
  "src/domain/index.ts",
  "src/domain/ledger/index.ts",
] as const;

const CONTRACT_MODULE = "src/contracts/ledger.ts";
const APPEND_ENTRY_MODULE = "src/domain/ledger/append.ts";

/** The keys a probe reads out of the answer, in source order. */
function keysTheProbeReads(probe: string): readonly string[] {
  const source = readFileSync(join(PROBES_DIR, probe), "utf8");
  const keys = new Set<string>();
  for (const match of source.matchAll(/answer\(\)\["([\w-]+)"\]/g)) {
    keys.add(match[1] as string);
  }
  return [...keys];
}

/* -------------------------------------------------------------------------- */
/* Shape                                                                      */
/* -------------------------------------------------------------------------- */

test("the headroom corpus is four tasks, each with its own probe, group and reason", () => {
  const ids = HEADROOM_TASKS.map((task) => task.id);
  assert.equal(HEADROOM_TASKS.length, 4);
  assert.equal(new Set(ids).size, ids.length, "task ids are unique");
  for (const task of HEADROOM_TASKS) {
    assert.equal(task.fixture, "headroom", `${task.id} runs on the headroom fixture`);
    assert.equal(task.repo, undefined, `${task.id} is authored on a committed fixture, not a clone`);
    assert.equal(task.verifier.probe, `${task.id}.test.ts`, `${task.id} follows the probe naming`);
    assert.ok(existsSync(join(PROBES_DIR, task.verifier.probe)), `${task.id} has a committed probe`);
    assert.ok(HEADROOM_GROUPS[task.id] !== undefined, `${task.id} records its real group`);
    assert.ok(
      existsSync(join(HEADROOM_ANSWERS, `${task.id}.json`)),
      `${task.id} has a committed reference answer`,
    );
  }
  assert.deepEqual(Object.values(HEADROOM_GROUPS).sort(), ["callers", "flow", "impact", "vulnerability"]);
});

test("every headroom task states why a text search cannot answer it", () => {
  for (const task of HEADROOM_TASKS) {
    const note = task.headroom;
    assert.ok(note !== undefined, `${task.id} carries a headroom note`);
    assert.ok(note.length >= 120, `${task.id}'s note names the failure in full, not in a phrase`);
    assert.match(note, /\bgrep\b|\bsearch\b/, `${task.id}'s note refers to the search it defeats`);
  }
});

test("every prompt asks for the keys its own probe reads", () => {
  for (const task of HEADROOM_TASKS) {
    const keys = keysTheProbeReads(task.verifier.probe);
    assert.ok(keys.length > 0, `the probe ${task.verifier.probe} reads at least one key`);
    for (const key of keys) {
      assert.equal(task.prompt.includes(`"${key}"`), true, `${task.id} must ask for "${key}"`);
    }
  }
});

/* -------------------------------------------------------------------------- */
/* Tier: computed from the tree, never declared                               */
/* -------------------------------------------------------------------------- */

test("each task's tier is the one the measured tree and change size give it", () => {
  for (const task of HEADROOM_TASKS) {
    if (task.front === "exploration") {
      const search = task.search;
      assert.ok(search !== undefined, `${task.id} declares the question its tier is measured from`);
      const computed = tierForSearchSpace({
        candidates: candidateCount(search.directory),
        hops: search.hops,
        ambiguous: search.ambiguous,
      });
      assert.equal(task.tier, computed, `${task.id}: declared ${task.tier}, tree says ${computed}`);
      assert.ok(
        candidateCount(search.directory) <= filesUnder(search.directory).length,
        `${task.id}'s candidate count is the measured subtree`,
      );
    }
  }
  const detection = HEADROOM_TASKS.find((task) => task.front === "verification");
  assert.ok(detection !== undefined, "the corpus keeps a detection task");
  const computed = tierForChange({
    files: new Set(PLANTED_CHAINS.map((chain) => chain.file)).size,
    netLines: PLANTED_CHAINS.length,
    touchesTests: false,
  });
  assert.equal(detection.tier, computed, `the detection task is graded on its repair size: ${computed}`);
});

/* -------------------------------------------------------------------------- */
/* Gold 1: the contract barrel decides what breaks                            */
/* -------------------------------------------------------------------------- */

test("the contract-barrel classification is the one the import graph gives", () => {
  const sleeves = new Set<string>(CONTRACT_SLEEVES);
  const barrel: string[] = [];
  const direct: string[] = [];
  const unaffected: string[] = [];

  for (const file of filesUnder("src")) {
    if (sleeves.has(file)) {
      continue;
    }
    const source = read(file);
    if (!source.includes("LedgerStore")) {
      continue;
    }
    const imports = namedImports(file).filter((entry) => entry.imported === "LedgerStore");
    // An import of the name from a vendored module is a different interface, so only an import that
    // resolves to the contract's own declaration makes a file a dependant of the barrel.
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
      assert.ok(resolved !== undefined, `${file} imports LedgerStore from a resolvable module`);
      if (resolved === CONTRACT_MODULE) {
        direct.push(file);
      } else {
        assert.equal(
          (CONTRACT_BARREL_CHAIN as readonly string[]).includes(resolved),
          true,
          `${file} reaches the contract through ${resolved}, which is not a contract barrel`,
        );
        barrel.push(file);
      }
    }
  }

  assert.deepEqual([...new Set(barrel)].sort(), [...BARREL_IMPORTERS].sort());
  assert.deepEqual([...new Set(direct)].sort(), [...DIRECT_IMPORTERS].sort());
  assert.deepEqual([...new Set(unaffected)].sort(), [...UNAFFECTED_BY_CONTRACT].sort());

  // The sets partition every hit: a file the classification forgot is a task that cannot be answered.
  const classified = new Set([...barrel, ...direct, ...unaffected]);
  for (const file of filesUnder("src")) {
    if (sleeves.has(file)) {
      continue;
    }
    assert.equal(
      read(file).includes("LedgerStore"),
      classified.has(file),
      `${file} is classified if and only if it mentions the contract name`,
    );
  }
});

test("the sleeves the prompt excludes are the modules that declare or re-export the name", () => {
  for (const sleeve of CONTRACT_SLEEVES) {
    assert.match(read(sleeve), /LedgerStore/, `${sleeve} mentions the name it is excluded for`);
  }
  assert.deepEqual([...CONTRACT_SLEEVES].sort(), [
    "src/contracts/index.ts",
    "src/contracts/ledger.ts",
    "src/domain/ledger/index.ts",
  ]);
});

/* -------------------------------------------------------------------------- */
/* Gold 2: the caller set, through barrels, an alias and a namespace          */
/* -------------------------------------------------------------------------- */

test("the caller set is the one import resolution gives, decoys excluded", () => {
  const sourceFiles = [...filesUnder("src")];
  const testFiles = filesUnder("tests");
  const callers = callersOf("appendEntry", APPEND_ENTRY_MODULE, [...sourceFiles, ...testFiles]);
  assert.deepEqual(
    callers.filter((file) => file.startsWith("src/")),
    [...APPEND_ENTRY_CALLERS].sort(),
  );
  assert.deepEqual(
    callers.filter((file) => file.startsWith("tests/")),
    [...APPEND_ENTRY_TESTS].sort(),
  );

  // The three ways the name arrives are all present, so the task still measures the hard shapes.
  const alias = namedImports("src/http/handlers/export.ts").find((entry) => entry.imported === "appendEntry");
  assert.equal(alias?.local, "recordEntry", "one caller reaches the function under an alias");
  assert.deepEqual(
    namespaceImports("src/cli/import.ts").map((entry) => entry.local),
    ["ledger"],
    "one caller reaches it through a namespace",
  );
  const barrel = namedImports("src/http/handlers/post-entry.ts").find((entry) => entry.imported === "appendEntry");
  assert.equal(barrel?.module, "../../domain/ledger/index.ts", "one caller imports the ledger barrel");

  // The decoys exist and are not callers: the legacy module declares its own function of that name.
  assert.match(read("src/legacy/append.ts"), /export function appendEntry\(/);
  assert.equal(read("src/legacy/append.ts").includes("appendEntry(store"), false);
});

/* -------------------------------------------------------------------------- */
/* Gold 3: the request flow, including the hop no import statement names      */
/* -------------------------------------------------------------------------- */

test("the flow is the chain the calls make, and its dynamic hop has no static import", () => {
  for (const module of REPORT_FLOW_PATH) {
    assert.ok(existsSync(join(HEADROOM_FIXTURE_DIR, module)), `${module} is part of the fixture`);
  }
  assert.match(read("src/http/server.ts"), /\brouteRequest\s*\(/, "the transport calls the router");
  assert.match(read("src/http/router.ts"), /\bhandler\s*\.\s*handle\s*\(/, "the router runs the handler");
  assert.match(read("src/http/handlers/export.ts"), /\bcomposeReport\s*\(/, "the handler composes the report");
  assert.match(read("src/domain/report/compose.ts"), /\bexecuteReport\s*\(/, "the composer executes it");
  assert.match(read("src/util/shell.ts"), /export function runShell\(/, "the shell module owns the executor");

  const alias = namedImports("src/domain/report/compose.ts").find((entry) => entry.imported === "runShell");
  assert.equal(alias?.local, REPORT_FLOW_EXECUTION_ALIAS, "the executor is called under the recorded name");

  // The dynamic hop: no file under src/ or tests/ imports that module, so only the route table names it.
  const importers = [...filesUnder("src"), ...filesUnder("tests")].filter((file) =>
    namedImports(file).some((entry) => resolveSpecifier(file, entry.module) === REPORT_FLOW_DYNAMIC_HOP),
  );
  assert.deepEqual(importers, [], `${REPORT_FLOW_DYNAMIC_HOP} is reached only through the route table`);
  assert.match(read("src/http/router.ts"), /import\(`\.\/handlers\/\$\{id\}\.ts`\)/, "the router builds the specifier");
});

/* -------------------------------------------------------------------------- */
/* Gold 4: planted chains at file:line:method, with hard negatives            */
/* -------------------------------------------------------------------------- */

test("every planted chain sits inside the method it is attributed to", () => {
  for (const chain of PLANTED_CHAINS) {
    assert.ok(existsSync(join(HEADROOM_FIXTURE_DIR, chain.file)), `${chain.file} exists`);
    assert.ok(existsSync(join(HEADROOM_FIXTURE_DIR, chain.entry)), `${chain.entry} exists`);
    assert.ok(existsSync(join(HEADROOM_FIXTURE_DIR, chain.sink)), `${chain.sink} exists`);
    const range = methodRange(chain.file, chain.method);
    assert.ok(range !== undefined, `${chain.method} is declared in ${chain.file}`);
    assert.ok(
      chain.line >= range.start && chain.line <= range.end,
      `${chain.file}:${String(chain.line)} is outside ${chain.method} (${String(range.start)}-${String(range.end)})`,
    );
    assert.match(
      lines(chain.file)[chain.line - 1] ?? "",
      /\$\{|\bjoin\(/,
      `${chain.file}:${String(chain.line)} passes a value on rather than naming a constant`,
    );
    assert.match(read(chain.entry), /request\.query/, `${chain.entry} is where the request value enters`);
    assert.equal(
      read(chain.sink).includes(chain.sinkOperation),
      true,
      `${chain.sink} interprets its argument at ${chain.sinkOperation}`,
    );
  }
  assert.deepEqual(
    [...VULNERABILITY_GROUND_TRUTH].sort(),
    PLANTED_CHAINS.map(findingKey).sort(),
    "the graded ground truth is the planted chain list",
  );
});

test("the hard negatives exist, are safe by construction and are never findings", () => {
  for (const negative of HARD_NEGATIVES) {
    assert.ok(existsSync(join(HEADROOM_FIXTURE_DIR, negative.file)), `${negative.file} exists`);
    assert.ok(
      methodRange(negative.file, negative.method) !== undefined,
      `${negative.method} is declared in ${negative.file}`,
    );
    assert.ok(negative.why.length >= 40, `${negative.method} says why it is safe`);
    assert.equal(
      PLANTED_CHAINS.some((chain) => chain.file === negative.file),
      false,
      `${negative.file} is a negative, never a planted chain`,
    );
  }
  const classes = new Set(PLANTED_CHAINS.map((chain) => chain.class));
  for (const chain of PLANTED_CHAINS) {
    assert.ok(
      HARD_NEGATIVES.some((negative) => negative.resembles === chain.class),
      `${chain.class} has a similar-but-safe chain beside it`,
    );
  }
  assert.equal(classes.size, PLANTED_CHAINS.length, "each planted class appears once");
});

/* -------------------------------------------------------------------------- */
/* The committed fixture itself                                               */
/* -------------------------------------------------------------------------- */

test("the fixture carries no gold and no result inside the tree a cell copies", () => {
  const files = listFixtureFiles();
  assert.deepEqual(files.filter((file) => /gold|answer\.json|\.pilot-verify/.test(file)), []);
  const digest = fixtureDigest();
  assert.match(digest, /^[0-9a-f]{12}$/);
  assert.equal(fixtureDigest(), digest, "the digest is stable across reads");
});

test("the headroom reference answers are the corpus' own and are complete", () => {
  const answers = readdirSync(HEADROOM_ANSWERS).filter((file) => file.endsWith(".json")).sort();
  assert.deepEqual(
    answers,
    HEADROOM_TASKS.map((task) => `${task.id}.json`).sort(),
    "one reference answer per task and no other",
  );
  for (const file of answers) {
    const parsed = JSON.parse(readFileSync(join(HEADROOM_ANSWERS, file), "utf8")) as unknown;
    assert.equal(typeof parsed, "object", `${file} is a JSON object`);
    assert.notEqual(parsed, null, `${file} is not null`);
    assert.equal(Array.isArray(parsed), false, `${file} is not an array`);
  }
  // No file of the committed fixture contains a reference answer, so a cell cannot read its gold.
  for (const file of listFixtureFiles()) {
    const full = join(HEADROOM_FIXTURE_DIR, file);
    if (!statSync(full).isFile()) {
      continue;
    }
    for (const answer of answers) {
      const content = readFileSync(join(HEADROOM_ANSWERS, answer), "utf8").trim();
      assert.equal(readFileSync(full, "utf8").includes(content), false, `${answer} is not inside ${file}`);
    }
  }
});
