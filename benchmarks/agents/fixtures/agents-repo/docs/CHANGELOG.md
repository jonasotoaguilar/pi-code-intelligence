# Changelog

## Unreleased

- Gateway: the header moved to `x-pipe-dispatch`; clients on the old header are still accepted.
- Gateway: handlers are loaded by name instead of imported eagerly (see the ADR).
- Pipeline: the retry cap was raised to 5 when the retry loop learned to back off.
- Pipeline: a skipped stage emits a generated event name.

## 2.3

- Protocol `pipe/2.3` served on the `x-pipe-gateway` header.
