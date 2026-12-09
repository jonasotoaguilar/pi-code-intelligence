# FAQ: pooling and deployments

## Should I change connection pooling during a deployment?

Connection pooling is drained during a deployment. Changing the pool size is a restart, not a
reload, so a deployment that changes it is a deployment that restarts every node.

## Does connection pooling affect rollback?

Rolling back restores the previous configuration, including the previous pooling settings. Nothing
about pooling is persisted across a rollback.

## Can I observe connection pooling?

The gateway reports counts, including pooled connections opened and reused. The counts are
per-process and disappear when the process exits.
