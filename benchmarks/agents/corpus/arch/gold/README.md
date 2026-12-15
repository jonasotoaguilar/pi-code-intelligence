# Reference answers for the architecture corpus

Offline test data, never pilot input: nothing here is copied into a cell worktree, shown to a model
or applied by the runner. The probes under `corpus/probes/arch-*.test.ts` carry the same literal gold
and grade a cell's `answer.json` by exact `deepEqual`; no judge model and no prose are read.

- `answers/<task-id>.json` is the reference `answer.json` for each of the four tasks, as file
  contents, not a patch.
- The gold was derived from the cached pinned clones of `fastify/fastify`, `nestjs/nest` and
  `honojs/hono` at the commits already declared in `corpus/repos/tasks.ts`. The derivation used
  static parsing in `tests/unit/benchmarks/agents/support/arch.ts`: function declaration lines and
  call edges (fastify flow), import specifier resolution through `@nestjs/core` and local barrels
  (nest impact partition), `new ExecutionContextHost(` construction sites (nest callers), and
  re-export resolution from `src/middleware/*/index.ts` to a sibling value declaration (hono
  complete set).
- When a clone is absent from the cache, `arch-corpus.test.ts` skips that re-derivation with its
  reason; the committed answers still pin the exact literals and the non-vacuity test proves every
  probe accepts its own reference and rejects a plausible wrong answer.
