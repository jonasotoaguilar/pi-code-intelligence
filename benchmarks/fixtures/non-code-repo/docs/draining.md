# Draining

Draining is the window between a deployment and a stop. The gateway stops taking new work, finishes
the request it is serving and then exits.

## Drain bound

The drain bound is 5 seconds. A request that has not finished inside the bound is closed, because a
deployment cannot wait for a client that never finishes.

## Draining and pooling

Draining applies to pooled work. A draining gateway does not hand a pooled connection to a new
request, and the connection is closed when the process exits.

## Draining and workers

Each worker drains its own queue. A worker that is draining rejects a new request instead of
queueing it, so the process can exit once the in-flight request is done.
