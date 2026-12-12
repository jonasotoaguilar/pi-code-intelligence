# Pipeline architecture

The pipeline is split into stages, a plan and a dispatcher.

- `dispatchStages` runs every named stage and reports the skipped ones.
- `estimateCost` charges one abstract unit per stage and per retry.
- The legacy compatibility module used to call `rotateToken` directly and no longer does.
- `backfillPlan` is not implemented; `estimateCost` is the only planner.

## Module map

- `src/gateway/router.ts` routes a named request; `src/gateway/handlers/index.ts` loads the
  handler module by name, so the registry edge is not a static import.
- `src/pipeline/runner.ts` normalizes names, plans stages, dispatches them through
  `dispatchStages` (imported there under a local alias) and resolves stage handlers through
  `src/pipeline/registry.ts`.
- Two normalizers export `normalizeStageName`, one under `src/text/` and one under `src/legacy/`;
  they disagree on case.
- Two refresh helpers export `refreshToken`, one under `src/session/` and one under
  `src/legacy/`.
- `src/config/load.ts` reads the config document through `config/schema.ts`.
- `src/telemetry/trace.ts` builds its trace lines from the public barrel `src/index.ts`.

The gateway header was `pipe/2.3` before the rename; `config/pipeline.json` is the only place
that declares the current protocol version. Generated event names live outside the structural
index.
