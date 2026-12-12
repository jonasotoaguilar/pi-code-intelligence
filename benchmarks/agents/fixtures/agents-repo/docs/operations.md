# Operations runbook

The service reads `config/pipeline.json` through `loadConfig()` at startup.

## Requests

- A request is named (`refresh`, `status`) and routed by `routeRequest`. Handler modules are
  loaded by name at request time; see `docs/adr/0001-gateway-lazy-handlers.md`.
- The rate limiter allows 60 requests per window and resets after one minute.
- A rotated token lives one minute; the session module owns that number.

## Pipelines

- `runPipeline` normalizes the requested stage names, plans them and dispatches them through
  `dispatchStages`. A skipped stage emits `pipeline.stage.skipped`.
- The stage cap is 16 stages per request.
- The legacy gateway build keeps a vendored `normalizeStageName` and a vendored refresh helper.
  Both are deleted with the legacy directory.

## Telemetry

Sinks are `stdout` and `file`; a sink buffers 256 lines before it flushes.
