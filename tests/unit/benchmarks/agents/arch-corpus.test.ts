import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ARCH_GROUPS,
  ARCH_TASKS,
  FASTIFY_REQUEST_FLOW,
  HONO_SPLIT_MIDDLEWARE,
  NEST_EXECUTION_CONTEXT_DEFINITION,
  NEST_EXECUTION_CONTEXT_DIRECT_IMPORTERS,
  NEST_EXECUTION_CONTEXT_HOST_CALLERS,
  NEST_EXECUTION_CONTEXT_TEST_CONSUMERS,
  NEST_EXECUTION_CONTEXT_VIA_REEXPORT_IMPORTERS,
  NEST_HELPERS_AFFECTED,
  NEST_HELPERS_UNAFFECTED,
  VITEST_FLOW,
  VITEST_STRINGIFY_CALLERS,
  VITEST_STRINGIFY_DEFINITION,
  VITEST_STRINGIFY_FLOW,
  VITEST_STRINGIFY_TESTS,
} from "../../../../benchmarks/agents/corpus/arch/tasks.ts";
import {
  cachedRepo,
  deriveFastifyFlow,
  deriveHonoReexportedMiddleware,
  deriveNestExecutionContextHostCallers,
  deriveNestExecutionContextRelations,
  deriveNestHelpersImpact,
  deriveVitestFlow,
  deriveVitestStringifyCallers,
  deriveVitestStringifyRelations,
  fastifyFlowCallEdges,
  importModulesFor,
  readRepo,
  vitestFlowCallEdges,
  vitestStringifyFlowCallEdges,
} from "./support/arch.ts";

/**
 * The architecture corpus is pinned to real repositories and its gold is not trusted on its own.
 *
 * Every answer is compared against the committed reference answer always, and against the pinned
 * clone's bytes when the cache is warm: the flow's function lines and call edges, the impact
 * partition's module resolution across the `@nestjs/core` barrel, the caller set's construction
 * sites, and the middleware set's re-export resolution. A cold cache skips the derivation with its
 * reason instead of quietly passing.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = join(HERE, "../../../../benchmarks/agents");
const PROBES_DIR = join(CORPUS_DIR, "corpus/probes");
const ARCH_ANSWERS = join(CORPUS_DIR, "corpus/arch/gold/answers");

function referenceAnswer(taskId: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(ARCH_ANSWERS, `${taskId}.json`), "utf8")) as Record<string, unknown>;
}

function keysTheProbeReads(probe: string): readonly string[] {
  const source = readFileSync(join(PROBES_DIR, probe), "utf8");
  const keys = new Set<string>();
  for (const match of source.matchAll(/answer\(\)\["([\w-]+)"\]/g)) {
    keys.add(match[1] as string);
  }
  return [...keys];
}

test("the arch corpus is eight tasks covering the five shapes on pinned repositories", () => {
  const ids = ARCH_TASKS.map((task) => task.id);
  assert.equal(ARCH_TASKS.length, 8);
  assert.equal(new Set(ids).size, ids.length, "task ids are unique");
  assert.deepEqual(
    [...new Set(Object.values(ARCH_GROUPS))].sort(),
    ["callers", "complete", "composite", "flow", "impact"],
    "every shape is represented",
  );
  for (const task of ARCH_TASKS) {
    assert.ok(task.repo, `${task.id} names a repository`);
    assert.equal(task.fixture, undefined, `${task.id} names exactly one source`);
    assert.match(task.repo?.commit ?? "", /^[0-9a-f]{40}$/, `${task.id} pins a full commit`);
    assert.equal(task.verifier.probe, `${task.id}.test.ts`, `${task.id} follows probe naming`);
    assert.ok(existsSync(join(PROBES_DIR, task.verifier.probe)), `${task.id} has a committed probe`);
    assert.deepEqual([...task.verifier.protectedPaths], ["."], `${task.id} protects the whole tree`);
    assert.equal(task.front, "exploration", `${task.id} measures the exploration front`);
    assert.ok(["small", "medium", "large"].includes(task.tier ?? ""), `${task.id} declares a valid tier`);
    assert.ok(existsSync(join(ARCH_ANSWERS, `${task.id}.json`)), `${task.id} has a committed reference answer`);
  }
});

test("arch task ids all declare a shape", () => {
  const ids = Object.keys(ARCH_GROUPS).sort();
  assert.deepEqual(ids, ARCH_TASKS.map((task) => task.id).sort());
  assert.equal(new Set(Object.values(ARCH_GROUPS)).size, 5);
});

test("every arch task states why a text search cannot answer it", () => {
  for (const task of ARCH_TASKS) {
    const note = task.headroom;
    assert.ok(note !== undefined, `${task.id} carries a headroom note`);
    assert.ok(note.length >= 120, `${task.id}'s note names the failure in full`);
    assert.match(note, /\bgrep\b|\bsearch\b|\bread\b/i, `${task.id}'s note names the strategy it defeats`);
  }
});

test("every arch prompt asks for the keys its own probe reads", () => {
  for (const task of ARCH_TASKS) {
    const keys = keysTheProbeReads(task.verifier.probe);
    assert.ok(keys.length > 0, `${task.verifier.probe} reads at least one key`);
    for (const key of keys) {
      assert.equal(task.prompt.includes(`"${key}"`), true, `${task.id} must ask for "${key}"`);
    }
  }
});

test("the reference answers are the corpus' own and are complete", () => {
  const answers = readdirSync(ARCH_ANSWERS).filter((file) => file.endsWith(".json")).sort();
  assert.deepEqual(answers, ARCH_TASKS.map((task) => `${task.id}.json`).sort());
  assert.deepEqual(referenceAnswer("arch-fastify-request-flow"), { flow: [...FASTIFY_REQUEST_FLOW] });
  assert.deepEqual(referenceAnswer("arch-nest-helpers-impact"), {
    affected: [...NEST_HELPERS_AFFECTED],
    unaffected: [...NEST_HELPERS_UNAFFECTED],
  });
  assert.deepEqual(referenceAnswer("arch-nest-execution-context-callers"), {
    callers: [...NEST_EXECUTION_CONTEXT_HOST_CALLERS],
  });
  assert.deepEqual(referenceAnswer("arch-hono-middleware-reexports"), {
    middleware: [...HONO_SPLIT_MIDDLEWARE],
  });
  assert.deepEqual(referenceAnswer("arch-vitest-start-flow"), { flow: [...VITEST_FLOW] });
  assert.deepEqual(referenceAnswer("arch-vitest-stringify-callers"), {
    callers: [...VITEST_STRINGIFY_CALLERS],
  });
  assert.deepEqual(referenceAnswer("arch-vitest-stringify-relations"), {
    definition: VITEST_STRINGIFY_DEFINITION,
    callers: [...VITEST_STRINGIFY_CALLERS],
    flow: [...VITEST_STRINGIFY_FLOW],
    tests: [...VITEST_STRINGIFY_TESTS],
  });
  assert.deepEqual(referenceAnswer("arch-nest-execution-context-relations"), {
    definition: NEST_EXECUTION_CONTEXT_DEFINITION,
    callers: [...NEST_EXECUTION_CONTEXT_HOST_CALLERS],
    impact: {
      via_reexport: [...NEST_EXECUTION_CONTEXT_VIA_REEXPORT_IMPORTERS],
      direct: [...NEST_EXECUTION_CONTEXT_DIRECT_IMPORTERS],
    },
    test_consumers: [...NEST_EXECUTION_CONTEXT_TEST_CONSUMERS],
  });
});

test("the fastify request flow gold matches the pinned clone's declarations and calls", (t) => {
  const repo = ARCH_TASKS.find((task) => task.id === "arch-fastify-request-flow")?.repo;
  assert.ok(repo);
  const clone = cachedRepo(repo);
  if (clone === undefined) {
    t.skip("fastify clone is not cached at the pinned commit; the reference answer still pins the flow");
    return;
  }
  const derived = deriveFastifyFlow(clone);
  assert.deepEqual(derived, [...FASTIFY_REQUEST_FLOW]);
  assert.equal(derived.length, 9, "the route-to-response chain has nine steps");
  const edges = fastifyFlowCallEdges(clone);
  assert.equal(edges.length, 8);
  for (const edge of edges) {
    assert.equal(edge.calls, true, `${edge.from} calls ${edge.to}`);
  }
});

test("the nest helpers impact partition matches the pinned clone's import resolution", (t) => {
  const repo = ARCH_TASKS.find((task) => task.id === "arch-nest-helpers-impact")?.repo;
  assert.ok(repo);
  const clone = cachedRepo(repo);
  if (clone === undefined) {
    t.skip("nest clone is not cached at the pinned commit; the reference answer still pins the partition");
    return;
  }
  const derived = deriveNestHelpersImpact(clone);
  assert.deepEqual(derived, {
    affected: [...NEST_HELPERS_AFFECTED],
    unaffected: [...NEST_HELPERS_UNAFFECTED],
  });
  assert.equal(derived.affected.length, 3, "three files import through the @nestjs/core barrel");
  assert.equal(derived.unaffected.length, 6, "six files import the declaration modules directly");
  const overlap = derived.affected.filter((file) => (derived.unaffected as readonly string[]).includes(file));
  assert.deepEqual(overlap, [], "the partition lists do not overlap");
  for (const file of NEST_HELPERS_AFFECTED) {
    const modules = ["ContextIdFactory", "HttpAdapterHost"].flatMap((symbol) => importModulesFor(clone, file, symbol));
    assert.ok(modules.includes("@nestjs/core"), `${file} imports through the public barrel`);
  }
  for (const file of NEST_HELPERS_UNAFFECTED) {
    const modules = ["ContextIdFactory", "HttpAdapterHost"].flatMap((symbol) => importModulesFor(clone, file, symbol));
    assert.ok(modules.some((module) => module.startsWith(".")), `${file} imports a declaration module directly`);
  }
});

test("the nest caller gold is the pinned clone's construction sites, re-exports included", (t) => {
  const repo = ARCH_TASKS.find((task) => task.id === "arch-nest-execution-context-callers")?.repo;
  assert.ok(repo);
  const clone = cachedRepo(repo);
  if (clone === undefined) {
    t.skip("nest clone is not cached at the pinned commit; the reference answer still pins the callers");
    return;
  }
  const derived = deriveNestExecutionContextHostCallers(clone);
  assert.deepEqual(derived, [...NEST_EXECUTION_CONTEXT_HOST_CALLERS]);
  assert.equal(derived.length, 11);
  const modules = derived.flatMap((file) => importModulesFor(clone, file, "ExecutionContextHost"));
  assert.ok(modules.includes("@nestjs/core/internal"), "at least one caller imports the re-export");
  assert.ok(modules.some((module) => module.startsWith(".")), "at least one caller imports the declaration directly");
  const typeOnly = ["packages/microservices/context/rpc-context-creator.ts", "packages/websockets/context/ws-context-creator.ts"];
  for (const file of typeOnly) {
    assert.equal((derived as readonly string[]).includes(file), false, `${file} only uses the type, it does not construct it`);
  }
});

test("the hono complete set is the pinned clone's re-exported middleware factories", (t) => {
  const repo = ARCH_TASKS.find((task) => task.id === "arch-hono-middleware-reexports")?.repo;
  assert.ok(repo);
  const clone = cachedRepo(repo);
  if (clone === undefined) {
    t.skip("hono clone is not cached at the pinned commit; the reference answer still pins the set");
    return;
  }
  const derived = deriveHonoReexportedMiddleware(clone);
  assert.deepEqual(derived, [...HONO_SPLIT_MIDDLEWARE]);
  assert.equal(derived.length, 6);
  for (const negative of ["src/middleware/compress", "src/middleware/etag", "src/middleware/serve-static"]) {
    assert.equal(
      (derived as readonly string[]).includes(negative),
      false,
      `${negative} does not re-export its factory from a sibling`,
    );
  }
});


test("the vitest start flow gold matches the pinned clone's declarations and calls", (t) => {
  const repo = ARCH_TASKS.find((task) => task.id === "arch-vitest-start-flow")?.repo;
  assert.ok(repo);
  const clone = cachedRepo(repo);
  if (clone === undefined) {
    t.skip("vitest clone is not cached at the pinned commit; the reference answer still pins the flow");
    return;
  }
  const derived = deriveVitestFlow(clone);
  assert.deepEqual(derived, [...VITEST_FLOW]);
  assert.equal(derived.length, 5, "the public API to shared-helper chain has five declarations");
  const edges = vitestFlowCallEdges(clone);
  assert.equal(edges.length, 4);
  for (const edge of edges) {
    assert.equal(edge.calls, true, `${edge.from} calls ${edge.to}`);
  }
});

test("the vitest stringify caller gold resolves re-exports and excludes decoys", (t) => {
  const repo = ARCH_TASKS.find((task) => task.id === "arch-vitest-stringify-callers")?.repo;
  assert.ok(repo);
  const clone = cachedRepo(repo);
  if (clone === undefined) {
    t.skip("vitest clone is not cached at the pinned commit; the reference answer still pins the callers");
    return;
  }
  const derived = deriveVitestStringifyCallers(clone);
  assert.deepEqual(derived, [...VITEST_STRINGIFY_CALLERS]);
  assert.equal(derived.length, 7);
  assert.ok(
    importModulesFor(clone, "packages/browser/src/client/tester/context.ts", "stringify").includes(
      "vitest/internal/browser",
    ),
    "one caller reaches stringify through the vitest/internal/browser re-export",
  );
  assert.ok(
    importModulesFor(clone, "packages/expect/src/jest-expect.ts", "stringify").includes("./jest-matcher-utils"),
    "one caller reaches stringify through the local expect re-export",
  );
  for (const decoy of [
    "packages/expect/src/types.ts",
    "packages/vitest/src/public/browser.ts",
    "packages/vitest/src/node/pools/browser.ts",
  ]) {
    assert.equal(
      (derived as readonly string[]).includes(decoy),
      false,
      `${decoy} is not a direct caller of the @vitest/utils stringify binding`,
    );
  }
});

test("the vitest stringify composite gold matches the pinned clone's definition, callers, flow and tests", (t) => {
  const repo = ARCH_TASKS.find((task) => task.id === "arch-vitest-stringify-relations")?.repo;
  assert.ok(repo);
  const clone = cachedRepo(repo);
  if (clone === undefined) {
    t.skip("vitest clone is not cached at the pinned commit; the reference answer still pins the composite");
    return;
  }
  const derived = deriveVitestStringifyRelations(clone);
  assert.deepEqual(derived, {
    definition: VITEST_STRINGIFY_DEFINITION,
    callers: [...VITEST_STRINGIFY_CALLERS],
    flow: [...VITEST_STRINGIFY_FLOW],
    tests: [...VITEST_STRINGIFY_TESTS],
  });
  assert.equal(derived.callers.length, 7, "seven non-test callers resolve to display stringify");
  assert.equal(derived.flow.length, 4, "the public error entry to stringify chain has four declarations");
  const edges = vitestStringifyFlowCallEdges(clone);
  assert.equal(edges.length, 3);
  for (const edge of edges) {
    assert.equal(edge.calls, true, `${edge.from} calls ${edge.to}`);
  }
  assert.ok(
    readRepo(clone, "packages/vitest/src/public/browser.ts").includes(
      "export { processError } from '@vitest/utils/error'",
    ),
    "the flow starts at the public processError re-export",
  );
});

test("the nest execution-context composite gold matches the pinned clone's definition, callers, partition and spec consumers", (t) => {
  const repo = ARCH_TASKS.find((task) => task.id === "arch-nest-execution-context-relations")?.repo;
  assert.ok(repo);
  const clone = cachedRepo(repo);
  if (clone === undefined) {
    t.skip("nest clone is not cached at the pinned commit; the reference answer still pins the composite");
    return;
  }
  const derived = deriveNestExecutionContextRelations(clone);
  assert.deepEqual(derived, {
    definition: NEST_EXECUTION_CONTEXT_DEFINITION,
    callers: [...NEST_EXECUTION_CONTEXT_HOST_CALLERS],
    impact: {
      via_reexport: [...NEST_EXECUTION_CONTEXT_VIA_REEXPORT_IMPORTERS],
      direct: [...NEST_EXECUTION_CONTEXT_DIRECT_IMPORTERS],
    },
    test_consumers: [...NEST_EXECUTION_CONTEXT_TEST_CONSUMERS],
  });
  assert.equal(derived.callers.length, 11);
  assert.equal(derived.impact.via_reexport.length, 6);
  assert.equal(derived.impact.direct.length, 8);
  assert.equal(derived.test_consumers.length, 19);
  const overlap = derived.impact.via_reexport.filter((file) =>
    (derived.impact.direct as readonly string[]).includes(file),
  );
  assert.deepEqual(overlap, [], "the import partition lists do not overlap");
  for (const file of NEST_EXECUTION_CONTEXT_VIA_REEXPORT_IMPORTERS) {
    assert.ok(
      importModulesFor(clone, file, "ExecutionContextHost").includes("@nestjs/core/internal"),
      `${file} reaches the class through the internal re-export`,
    );
  }
  for (const file of NEST_EXECUTION_CONTEXT_DIRECT_IMPORTERS) {
    assert.ok(
      importModulesFor(clone, file, "ExecutionContextHost").some((module) => module.startsWith(".")),
      `${file} imports the declaring module directly`,
    );
  }
  const notTestConsumer = "packages/platform-fastify/test/multipart/fake-request.ts";
  assert.equal(
    (derived.test_consumers as readonly string[]).includes(notTestConsumer),
    false,
    `${notTestConsumer} is a test helper, not a *.spec.ts consumer`,
  );
});
