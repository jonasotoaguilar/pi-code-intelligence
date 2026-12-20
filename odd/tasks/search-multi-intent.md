# Multi-intent search queries

Branch: `feat/read-outline-search-intents`; baseline `7d3c0e1` (main). No benchmarks/model calls/private material; deterministic offline tests.

## Specs

- S1. “en search diria que admita bien las busquedas. Por si el query preguntas por test y calles juntos, deberia mandar ambos, no cambiar el prompt de la tool, pero si contemplar esos casos que preguntes varias cosas distintas en una sola query.”
- S2. “Es un jemplo, nose que otras combinaciones posibles habria”
- S3. “por el momento no hagas mas bench”

## Tasks

- T1 — S1–S3. Done (pending parent review/PR). Add generic multi-intent detection and retrieval for one `search` query (e.g. tests+callers, tests+impact, callers+flow/related) and update the search description/prompt guidance to clearly advertise the new strong capability of asking several distinct things in one query, grounded in `docs/research` and current contract tests; preserve existing single-intent routing/precedence and fallback/coverage honesty, expose combined evidence (hits/groups + optional intents metadata/header suffix) and keep `search_many` sharing the same routing/requested evidence. Add false-positive/negation/edge and starvation tests; caller direct-only/tests-static caveats preserved.
- T2 — S1–S3. Pending. Verify docs/contracts, focused/pinned tests, full gates, PR and merge to `main`; no benchmarks.

## Log

L1 — Parent design direction: general intent-combination mechanism, not a tests+callers special case; existing retrieval already fetches callers for structural modes; add requested-evidence detection, group priority/reservation and coverage unresolved entries so requested groups are not starved; preserve single-intent byte-identical headers where only one intent.

L2 — Owner correction:
> en search diria que admita bien las busquedas. Por si el query preguntas por test y calles juntos, deberia mandar ambos, no cambiar el prompt de la tool, pero si contemplar esos casos que preguntes varias cosas distintas en una sola query.
> igual cambiaria la descrip, es una nueva feacture fuerte, poder perdir varias cosas con una sola query, pero ve bien la descrio, recuerda neustras docs e investigacion del tema

Decision: this is a strong new capability, so update `SEARCH_TOOL_DESCRIPTION`/guidelines (and related contract docs/tests after code) to advertise combining multiple explicit evidence intents in one query, grounded in our research/docs and existing prompt-budget/description conventions; do not merely keep the old description unchanged.

L3 — Implemented (T1): shared `detectEvidenceIntents` in `lib/intelligence/intent/requested.ts` (canonical order tests+callers+impact+flow+related; strict cues independent, broad `calls/callers/…` joins only beside a strict intent, negation-guarded, bare tests/`find spec`/quoted/literal/path shapes name none); group union tests→test, callers/impact/related→caller (once), flow→dependency+caller. Retrieval: optional `requestedEvidence`, expansion direction union (callees only when flow requested), `priorityGroups` (primary, then requested groups, then existing order; `testsFirst` preserved when no multi request), 2-slot item/token reservation per present requested group, and per-group `requested <intents> evidence unresolved: no <group> evidence found within scope/coverage` (partial, merged once per caller group). `search`: precedence-winning `mode` unchanged, header appends `intents=tests+callers` and `details.intents` only when multi (single-intent byte-identical); `search_many`: same requested evidence, mode enum/schema unchanged, text `intents=` suffix only when multi. Description advertises same-anchor combined asks, split-when (different anchors / result guides next query / shared budget truncates), direct-edges-only callers and static tests; never names `search_many` from direct search and promises no savings. Exact prompt bytes (UTF-8): description 1451 (cap 1600), snippet 108 (cap 160), guidelines 364 (cap 512), parameters 427 (cap 700), total 2350 (cap 2400 unchanged; fitted by trimming). Combination matrix verified: all 31 non-empty subsets, both mention orders for all 10 pairs, 5 singles, 10 pairs, triples and mega query (union-of-singles equivalence modulo ordering, definition once, no duplicate candidate across groups, callees only with flow, missing-group partial coverage); focused unit 257/257, explore+intent 44/44, typecheck and boundaries clean, pinned-host search-many/search-baseline 7/7 and descriptions-request 7/7. No benchmarks/model calls; T2 (PR/merge) pending.
