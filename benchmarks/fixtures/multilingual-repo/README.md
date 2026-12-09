# pi-gateway session service

A synthetic session service used only by the multilingual retrieval fixture. It is test data: not
package code.

The refresh path is `requireSession` -> `refreshSession`. A session that has expired is renewed
instead of rejected, and the refreshed state goes back to the caller.

## Configuration

The gateway reads its settings from `config/settings.json`. The `retryBudget` key bounds how many
refresh attempts are made before a session is rejected, and `sessionTtlSeconds` sets the lifetime
of a renewed session.
