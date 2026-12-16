# Ledger Gateway

Ledger Gateway is a small internal service that records ledger entries, searches them, exports a
report and serves the static assets the console loads. Test data, not package code: it exists so the
benchmark corpus has a tree whose questions cannot be answered by matching one pattern.

## Shape

- `src/contracts/` — the shared contract: the entry type, the store interface and the HTTP shapes.
  Callers import the contract, never a concrete store or a concrete request object.
- `src/domain/` — the behaviour, split by concern, each concern with its own barrel.
- `src/db/` — the storage boundary and the statements the search path builds.
- `src/http/` — the transport: one router, a handler per route, middleware around it.
- `src/observability/` — logging and counters.
- `src/legacy/` — a vendored copy of the first store, kept because one importer still uses it.
- `src/generated/` — generated error catalogue, excluded from the structural index.

## Reading the tree

The tree is deliberately ordinary: a module can reach another through a barrel, through a relative
path that bypasses the barrel, or through the route table at runtime. Those three ways are the
reason a single text search describes this repository badly.
