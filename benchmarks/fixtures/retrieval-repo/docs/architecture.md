# Architecture notes

`refreshSession` is called by the middleware on every request. The deprecated path
(`refreshSessionLegacy`) skips token rotation, which is why the audit trail matters.

Configuration keys read at boot: `retryBudget`, `sessionTtlSeconds`.
The session header `x-gw-session` is set by the edge proxy, never by the gateway.
