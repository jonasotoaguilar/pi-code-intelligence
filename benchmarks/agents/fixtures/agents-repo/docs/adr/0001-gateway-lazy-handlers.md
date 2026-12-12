# ADR 0001: load gateway handlers by name

Status: accepted.

## Context

The gateway serves two request names, `refresh` and `status`. A request name arrives as data, so
the router cannot know at compile time which handler module serves it. Importing every handler
statically would also load the legacy compatibility path for callers that never ask for it.

## Decision

`src/gateway/handlers/index.ts` keeps the handler module paths as strings and loads the selected
module at request time. `routeRequest` calls `resolveHandler`, and `resolveHandler` returns the
exported handler function. The export name each module must provide is listed beside the path.

## Consequences

- A static import graph has an edge from `routeRequest` to `resolveHandler`, and none from the
  registry to the module that finally runs. Tools that index static imports under-report this.
- `handleRefresh` and `handleStatus` are the only two exports the registry accepts.
- The legacy directory is deleted together with the migration; the status handler is its last
  caller.
