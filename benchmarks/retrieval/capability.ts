/**
 * Capability probe: what `explore` returns, with no model in the loop.
 *
 * Spec: odd/tasks/explore-capability.md, S1-S4. The instruction levers are falsified, so the open
 * question is whether the tool is worth choosing: does one call return the gold set, and how long does
 * it take cold (index build included) and warm?
 *
 * Usage: node benchmarks/retrieval/capability.ts [--reps 2]
 */
import { performance } from "node:perf_hooks";

import {
  EXPRESS,
  EXPRESS_LIB_REQUIRERS,
  FASTIFY,
  FASTIFY_SCHEMA_CONSUMERS,
  HONO,
  HONO_CONTEXT_IMPORTERS,
  HONO_MIDDLEWARE_UPWARD_IMPORTS,
  NEST,
  NEST_HELPERS_IMPORTERS,
} from "../agents/corpus/repos/tasks.ts";
import { ensureRepository } from "../repos/cache.ts";
import { createArmC } from "./arms.ts";

interface Probe {
  readonly id: string;
  readonly repo: { readonly url: string; readonly commit: string };
  readonly query: string;
  /** The subtree the shipped question points at, passed as the tool's own `scope`. */
  readonly scope: string;
  readonly gold: readonly string[];
}

/** The corpus questions, worded as a caller would ask them, with the benchmark's own gold. */
const PROBES: readonly Probe[] = [
  {
    id: "express-lib-requires",
    scope: "lib",
    repo: EXPRESS,
    query: "which lib files require the express module",
    gold: EXPRESS_LIB_REQUIRERS,
  },
  {
    id: "fastify-schema-consumers",
    scope: "lib",
    repo: FASTIFY,
    query: "which files consume the JSON schema compiler and where is it applied",
    gold: FASTIFY_SCHEMA_CONSUMERS,
  },
  {
    id: "hono-middleware-upward",
    scope: "src/middleware",
    repo: HONO,
    query: "which middleware import from two or more directories up",
    gold: HONO_MIDDLEWARE_UPWARD_IMPORTS,
  },
  {
    id: "hono-context-importers",
    scope: "src/middleware",
    repo: HONO,
    query: "which middleware files import the Context type",
    gold: HONO_CONTEXT_IMPORTERS,
  },
  {
    id: "nest-helpers-importers",
    scope: "packages/core/injector",
    repo: NEST,
    query: "which core injector files import the helpers module",
    gold: NEST_HELPERS_IMPORTERS,
  },
];

function score(gold: readonly string[], returned: readonly string[]): string {
  const wanted = new Set(gold);
  const got = new Set(returned);
  const hits = [...wanted].filter((path) => got.has(path)).length;
  const extra = [...got].filter((path) => !wanted.has(path)).length;
  const recall = wanted.size === 0 ? 0 : hits / wanted.size;
  const precision = got.size === 0 ? 0 : hits / got.size;
  return `recall ${hits}/${wanted.size} (${(recall * 100).toFixed(0)}%)  precision ${(precision * 100).toFixed(0)}%  extra ${extra}`;
}

async function main(): Promise<void> {
  const reps = (() => {
    const index = process.argv.indexOf("--reps");
    return index === -1 ? 2 : Number(process.argv[index + 1]);
  })();

  console.log(`capability probe: ${PROBES.length} questions, ${reps} calls each\n`);

  for (const probe of PROBES) {
    const clone = ensureRepository({ url: probe.repo.url, commit: probe.repo.commit });
    const arm = await createArmC(clone.path);
    try {
      const latencies: number[] = [];
      let last: readonly string[] = [];
      for (let rep = 0; rep < reps; rep += 1) {
        const started = performance.now();
        const output = await arm.run(probe.query, `${probe.id}-${rep}`, { scope: probe.scope });
        latencies.push(performance.now() - started);
        last = [...new Set(output.items.map((item) => item.file))];
      }
      const cold = latencies[0] ?? 0;
      const warm = latencies.slice(1);
      const warmLabel =
        warm.length === 0 ? "-" : `${(warm.reduce((a, b) => a + b, 0) / warm.length / 1000).toFixed(2)}s`;
      console.log(
        `${probe.id.padEnd(28)} [scope ${probe.scope}] cold ${(cold / 1000).toFixed(2)}s  warm ${warmLabel}  ` +
          `files ${last.length}  ${score(probe.gold, last)}`,
      );
    } finally {
      await arm.close();
    }
  }
}

await main();
