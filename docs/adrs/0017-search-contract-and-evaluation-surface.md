---
title: 0017 — Search contract and evaluation surface
owner: TBD
sources:
  - docs/CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md
  - lib/pi/tools/search.ts
  - lib/intelligence/retrieval/**
verified: c596bb3
status: current
---

# 0017. Search contract and evaluation surface

- **Status:** accepted — implemented behind default-off gates
- **Date:** 2026-12-24
- **Deciders:** TBD (owner approval required for bench-only exposures and any default change)
- **Affects:** `search` tool contract; module 5 (Selection & Routing); evaluation harness arms

## Context

`search` is the single model-facing discovery tool. It routes by query shape, preserves
multi-intent union with per-type coverage honesty, reserved slots, named limits, and a Stop
line; budgets are byte-exact and test-pinned (proposal §1, §4). The audited contract defects
are narrow and specific (proposal G3): the schema caps `limit` at 500 while the path route's
default is 1000, so an explicit above-500 path limit is unreachable; `limit` units differ per
route without saying so; `workdir`/`scope`/`include`/`exclude` compose by folklore; `context`
has two roles under one name; route/profile internals are implicit (visible only via header
and result details). Separately, the measured problem with `search` is adoption (4 calls in
3/24 live cells, proposal §6/G8), not route quality where called — so contract experiments
must be able to distinguish "routing is wrong" from "routing is right but unused", and must
not be confounded with backend changes.

## Decision

1. **Keep one query-first `search`; do not ship activity or split discovery tools.** No
   `activity_search`/`activity_get` until measured, repeated unserved intents exist
   (proposal §5; ADR-0019 gates the activity front). No relation-specific modes: intents
   already compose in one multi-intent query.
2. **Optional `mode` and content selector are benchmark arms only.** `mode?: "auto" |
   "text" | "paths" | "structural"` and a docs/config `content` selector are evaluated in
   harness arms (proposal §12.1, arms D and the D7 test); production exposure only if an arm
   beats auto-routing on its claimed strata without raising argument errors. A parameter
   published while its gate is off must not exist in schema or prompt text (proposal §9).
3. **Fix the `limit` contradiction.** Raise schema maximum 500 → 1000; state units per route
   in the description (text: matches, default 100; path: files/entries, default 1000;
   structural: presentation items). Hard byte/item ceilings unchanged; truncation still
   named; contract tests pinned at 500/501/1000/>1000 per route.
4. **Publish one filter precedence:** `workdir` resolves workspace → `scope` restricts
   inside it → `include`/`exclude` intersect. No renames (breaking). `context` keeps both
   documented roles (text: lines around matches; structural: bounded excerpts around
   non-primary items; omitted/`0` byte-identical); wording evaluated as an arm before any
   semantic change.
5. **Preserve honesty machinery byte-for-byte:** multi-intent union, per-type coverage,
   reserved groups, RRF over comparable ranks only, Stop line, `total`/`nextOffset`, named
   limits/unresolved, abstention. Empty/partial is never proof of absence.
6. **Evaluation surface:** interface arms A–F on a fixed backend, one variable at a time
   (proposal §12.1): A native-only; B current defaults; C presentation/guidance; D +`mode`;
   E split tools vs combined; F best-of + adoption policies. Single-factor backend ablation
   (CIE → +lexical/comment → +Project → +Change → +Activity → +hooks) runs only over the
   A–F winner. Acceptance per proposal §12.4 (no stratum regression, gains in claimed
   strata, no forced-adoption claims, cache-split cost reporting, ships-off byte-identical).
7. **No embeddings/reranking by default** in any arm that promotes; a dense arm needs its
   own named measured gap and single-factor ablation (proposal §7.5).

## Alternatives considered

| Option | Why not |
|---|---|
| Mandatory `mode` | Forces solving routing before asking; auto-routing is the product claim (proposal D1) |
| Relation-specific modes (callers/impact/flow as modes) | Intents compose in one query today; modes would fragment the union contract |
| Split text + structural tools as production default | Testable as arm E; shipping unmeasured multiplies surface against an adoption problem |
| Ship `activity_*` behind a default-off gate now | A gate nobody can measure is still surface; promotion needs unserved-intent evidence (ADR-0019) |
| Profile/planner parameters on `search` | Opacity is a diagnostics problem first; resolved route is already observable via header/details (proposal D9) |
| Rename/replace `workdir`/`scope`/`include` | Breaking for a composition problem that published precedence fixes |

## Consequences

- **Good:** the unreachable-limit defect closes with a one-line schema change plus pinned
  tests; every later contract question has a bench arm instead of an opinion; backend and
  interface effects stay separable.
- **Bad:** bench-only parameters must be kept out of schema/prompt text while their gates
  are off (enforcement cost in contract tests); per-route `limit` units require description
  discipline on every future route.
- **Follow-ups:** P0 contract tests (500/501/1000/>1000); arms C/D/E wiring (proposal §15
  P0–P1); docs/config routing-error corpus for the `content` selector test (D7).

## Features affected

`search` contract and descriptions; module 5 routing/rendering (unchanged internals);
benchmarks (arms A–F, sufficiency/adoption records). No change to `explore`/`recall` gated
status under this ADR.

## Implementation notes (2026-12-24)

Implemented in part behind default-off gates; the search-contract fix itself is
unconditional. Commit `7b28bf5`: decision 3 landed — `search` limit maximum
raised 500 → 1000 with per-route units published (text matches default 100,
path files/entries default 1000, structural presentation items), decision 4
landed — filter precedence published as `workdir` → `scope` →
`include`/`exclude` intersect (never widening `scope`) and `context`'s two
roles documented (text lines vs structural bounded excerpts; omitted/`0`
byte-identical). Contract text: `contracts/TOOL_CONTRACTS.md` §2 (`search`);
tests: `tests/unit/pi/tools/search.test.ts` and
`tests/unit/contracts/tool-descriptions.test.ts`. Decisions 2 and 6 remain
bench-only/unimplemented: no production `mode` or docs/config `content`
parameter was added to `search`, and the A–F interface arms stay an evaluation
plan, not shipped surface. Decision 1 holds for `search`; activity tools exist
only as the separately gated experimental surface of ADR-0019 (default off,
measurement/promotion pending), not as a split of discovery. No default changed
beyond the limit/precedence publication above.

## Open questions

- Bench-only exposure of `mode` (D2) and `content` (D7): owner decision (proposal §16.3).
- When a docs/config intent is misrouted today, is the fix the `content` selector or
  better auto-routing? Answered by the D7 corpus, not by preference.
- Should resolved-route diagnostics (`details.mode`/`intents`) gain a stable public shape
  before any knob is considered? TBD; diagnostics first (proposal D9).
