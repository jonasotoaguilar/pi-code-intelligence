# FAQ: pooling compared with alternatives

## Why connection pooling instead of a connection per request?

Connection pooling avoids a handshake per request. A connection per request is simpler to reason
about and slower to run, and the trade-off is described on the front page.

## Is connection pooling the same as keep-alive?

Connection pooling uses keep-alive as one of its mechanisms, but pooling also decides how many
connections exist at once. The two are related and not identical.

## Does connection pooling interact with request cancellation?

A cancelled request returns its pooled connection to the pool only when the upstream has finished
writing. A connection in an unknown state is discarded instead.
