# Response limits

The gateway bounds what it will buffer for one response. The bound is a deployment decision, so it
is stated here and enforced in the response stage.

## Response size limit

The response size limit is 4 MiB for every gateway route.

## Streaming responses

A streamed response is never buffered in full, so the limit applies to the buffer and not to the
total bytes the client receives.
