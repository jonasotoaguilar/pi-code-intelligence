# Pipeline architecture

The pipeline is split into stages, a plan and a dispatcher.

- `dispatchStages` runs every named stage and reports the skipped ones.
- `estimateCost` charges one abstract unit per stage and per retry.
- The legacy compatibility module used to call `rotateToken` directly and no longer does.
- `backfillPlan` is not implemented; `estimateCost` is the only planner.

The gateway header was `pipe/2.3` before the rename; `config/pipeline.json` is the only place
that declares the current protocol version. Generated event names live outside the structural
index.
