# pi-gateway fixture

A synthetic gateway used only by the Stage A retrieval benchmark. It is test data: not package code.

The request path is `handleRequest` -> `requireSession` -> `refreshSession` -> `rotateToken`.
The wire protocol `x-gw/2.3` is generated into `src/generated/protocol.generated.ts`.
Deprecated: `refreshSessionLegacy` remains for gateways pinned before the rotation change.

`codegraph.json` excludes `src/generated/` from the CodeGraph index while keeping the file in the
checkout, so the structural provider cannot see it and a text search still can.
