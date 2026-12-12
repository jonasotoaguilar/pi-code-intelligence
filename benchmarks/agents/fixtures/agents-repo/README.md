# pipeline-fixture

A small synthetic TypeScript repository used as the task fixture for the Stage B pilot.

The service routes named gateway requests, dispatches named pipeline stages, plans their cost,
retries failures with a backoff, and rotates session tokens. Some behaviour is deliberately wrong;
the pilot tasks ask an agent to find, change or describe it.

## Layout

- `src/gateway/` — request types, the route function and the handler registry that loads a handler
  module by name at request time.
- `src/pipeline/` — stage planning, the dispatcher, the retry helper, the stage registry and the
  runner that ties them together.
- `src/session/` — token rotation, the refresh step and the in-memory token store.
- `src/config/` — the config document shape and the loader.
- `src/text/` — the canonical stage-name normalizer.
- `src/legacy/` — the pre-2.4 gateway build: a compatibility module plus vendored copies of the
  normalizer and the refresh helper.
- `src/telemetry/` — planned-cost recording, trace lines and log sinks.
- `src/generated/` — generated event names, outside the structural index.
- `config/` — the config the service reads, plus a stale per-gateway copy.
- `docs/` — architecture notes, an ADR about the handler registry and the operations runbook.

Run the suite with:

```bash
node --test 'tests/**/*.test.ts'
```
