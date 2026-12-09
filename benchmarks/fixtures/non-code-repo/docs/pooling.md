# Connection pooling

The gateway reuses upstream connections. This page states the budget a deployment is planned
against.

## Connection pooling budget

Each node holds at most 64 pooled connections, and the pool is drained before the process exits.

## Pool accounting

A pooled connection is counted from the moment it is opened, not from the moment it carries a
request, so the budget is a bound on sockets rather than on concurrency.
