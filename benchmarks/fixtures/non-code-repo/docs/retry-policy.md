# Retry policy

The gateway retries a failed upstream call instead of returning the failure to the client. This
page documents the policy a client may rely on.

## Retry attempts

The gateway retries a failed upstream call with a total of three attempts, including the first one.

## Backoff

The delay between attempts doubles, starting at 100 ms. The total backoff is bounded, and the
bound is documented in the gateway reference next to the other per-stage bounds.
