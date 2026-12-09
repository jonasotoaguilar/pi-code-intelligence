# Worker model

The gateway runs one worker per CPU core. A worker owns one pool of upstream connections and
serves requests until it is drained.

## Worker concurrency limits

The concurrency limit is not fixed in code. It is read from `config/workers.yaml` at start-up, and
a change requires a restart. The documentation here describes the mechanism, not the number.

## Queues

Each worker keeps a bounded queue of pending requests. When the queue is full the request is
rejected immediately with a retryable status instead of waiting for a slot.
