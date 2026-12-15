# Reference answers for the architecture corpus

Offline test data, never pilot input: nothing here is copied into a cell worktree, shown to a model
or applied by the runner. The probes under `corpus/probes/arch-*.test.ts` carry the same literal gold
and grade a cell's `answer.json` by exact `deepEqual`; no judge model and no prose are read.

- `answers/<task-id>.json` is the reference `answer.json` for each of the six tasks, as file
  contents, not a patch.
- The gold was derived from the cached pinned clones of `fastify/fastify`, `nestjs/nest`,
  `honojs/hono` and `vitest-dev/vitest` at the commits already declared in `corpus/repos/tasks.ts`.
  The derivation used static parsing in `tests/unit/benchmarks/agents/support/arch.ts`: function
  declaration lines and call edges (fastify flow, vitest start flow across `vitest` and
  `@vitest/utils`), import specifier resolution through `@nestjs/core` and local barrels (nest
  impact partition), `new ExecutionContextHost(` construction sites (nest callers), re-export
  resolution from `src/middleware/*/index.ts` to a sibling value declaration (hono complete set),
  and `__vitest_source__` package-export plus local re-export resolution for the callers of
  `stringify` declared in `packages/utils/src/display.ts` (vitest callers, with `flatted` and
  type-only decoys excluded).
- The Vitest task needs its clone cached at
  `~/.cache/pi-code-intelligence/bench-repos/github.com-vitest-dev-vitest` (commit
  `25fee541c9b98a55f5ec622862b87641b4e40d30`) to re-derive the gold; `benchmarks/repos/cache.ts`
  materializes it on the first run. When the clone is absent from the cache, `arch-corpus.test.ts`
  skips that re-derivation with the explicit reason "vitest clone is not cached at the pinned
  commit", while the committed literal answers still pin the probes and the non-vacuity test proves
  every probe accepts its own reference and rejects a plausible wrong answer.
