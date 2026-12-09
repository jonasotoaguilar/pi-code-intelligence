# Edge Gateway

Edge Gateway is a small, focused service for teams that need a predictable HTTP edge without
running a platform team to keep it alive. It terminates connections, applies a policy, and hands
the request to the upstream you already run.

This README is written for people evaluating the project. It describes the design and the
trade-offs, not the operational contract. The operational contract already lives in code, so a
reader who needs a number should read the implementation rather than repeat a sentence from here.

## Why another gateway

Most gateways grow into a platform: a control plane, an operator, a certificate manager, a plugin
runtime and a dashboard. Edge Gateway deliberately does less. It owns one process, one
configuration file and one observable behaviour: it forwards a request and reports what happened.

The design choices below are the ones that come up in review most often.

### One process

The gateway is one process with one event loop. There is no sidecar and no daemon. Starting it is
the same operation as starting any other service in the fleet, and stopping it is a signal.

### One policy

There is exactly one place where a request may be rejected, and that place is a pure function. A
rejection is a decision with a reason string, not a log line an operator has to interpret later.

### One report

The process reports counts, not history. A count is cheap to keep, cheap to read and impossible to
misread as an audit log.

## Connection pooling

Connection pooling is the part of the gateway most people ask about, so it is worth describing in
full.

The gateway keeps a pool of upstream connections and reuses them. Pooling exists because opening a
connection costs a handshake, and a handshake costs milliseconds that a request handler should not
pay. A pooled connection carries one request at a time; the pool is what allows concurrency.

### Pool sizing

The pool is sized from configuration at start-up. A pool that is too small queues, and a queue is
latency with extra steps. A pool that is too large holds kernel buffers and file descriptors it
never uses, and the failure mode is a mysterious limit far away from the gateway.

### Pool health

A pooled connection can be closed by the upstream at any time. On reuse the gateway detects a
closed socket and opens a replacement instead of failing the request. A connection that fails
mid-response is never reused, because a partially written response is not a connection state that
can be repaired.

### Pool fairness

Requests are served in arrival order. There is no priority class, no per-tenant reservation and no
weighted scheduling. A gateway that is fair is a gateway whose latency an operator can predict from
one number.

### Pool draining

Draining is the operation that matters during a deployment. A draining gateway stops taking new
pooled work, finishes the in-flight request and then exits. Draining is bounded: a request that
does not finish inside the bound is closed, because a deployment cannot wait forever.

### Pooling is not caching

Pooling reuses a transport. It never reuses a response. Two identical requests produce two upstream
calls, and a response is never served from another request. If a reader assumed pooling implied
caching, this paragraph is the correction.

## What the gateway does not do

- It does not terminate TLS on behalf of the upstream.
- It does not rewrite response bodies.
- It does not retry a request body it has already read.
- It does not keep a request log beyond the current process.
- It does not resolve service names; it connects to an address it was given.

Each of these is deliberate. A gateway that does one thing is a gateway an operator can reason
about at three in the morning.

## Configuration philosophy

Configuration is read once and validated as a whole. There is no partial reload, no watcher and no
hot path that reads a file while another process writes it. A configuration that is invalid stops
the process at start-up with a message that names the offending property.

Defaults are documented next to the value that reads them, not in a table that drifts. If a
default matters to an operator, the default is visible in the code that consumes it.

## Observability philosophy

Counts are kept per decision outcome. Latency is measured per stage, and a stage that dominates the
total is the stage an operator should look at first. Nothing in the process waits on a collector: a
measurement that cannot be written is dropped, and a dropped measurement never stalls a request.

## Compatibility

The public surface is deliberately narrow so that it can stay compatible. New behaviour arrives
behind its own switch, and a switch that is off means no new code runs, no new file is read and no
new output appears. A reader who disables a capability should be able to diff the output and see
nothing.

## Status

The project is a working prototype with a small surface and a small operator guide. It is used in
one deployment, which is the honest way to say that it is not battle tested. Numbers quoted in a
review should come from the deployment they were measured on, not from this page.

## Reading order

1. The implementation, for authoritative numbers and behaviour.
2. The tests, for the cases the implementation promises to keep.
3. This README, for the design intent behind both.
