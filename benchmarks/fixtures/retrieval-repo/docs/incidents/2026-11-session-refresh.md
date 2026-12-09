# Incident: expired session slipped through

A client kept a session past its expiry. The captured stack follows.

    Error: session expired before refresh
        at validateSession (src/session/validate.ts:9:9)
        at refreshSession (src/session/refresh.ts:12:9)

The deprecated `refreshSessionLegacy` path does not rotate the token, so the incident could not
be reproduced through the legacy handler.
