---
title: 0022 — Semantic intelligence
owner: TBD
sources:
  - docs/features/context-engine/README.md
  - lib/code-intelligence/semantic-intelligence.ts
  - lib/intelligence/context/semantic-providers.ts
verified: 4e95439
status: current
---

# 0022. Semantic intelligence

- **Status:** accepted — implemented behind a default-off gate
- **Date:** 2026-12-24
- **Deciders:** TBD
- **Affects:** module 1 (CIE fact reuse) and module 5 (evidence enrichment); benchmarks
  (bench-only CF arm)

## Context

Agents routinely need "what does this symbol promise" — signature shape, parameter and
return types, generics, heritage, members — and "who might depend on it". The shipped
pipeline answers from CIE structural facts only, labelled verified/inferred/ambiguous,
with no contract-level summary. The obvious upgrade (a resident language server) is the
one this package has repeatedly refused: process cost, warm-up, and a second source of
truth. The question is how much honest semantics is derivable from facts already paid for.

## Decision

1. **Internal analysis over existing facts.** Semantic Intelligence derives symbol
   contracts (parameters, return/variable types, generics and constraints, extends/
   implements, members), resolution hints over supplied imports/exports/re-exports, and
   a bounded textual control/data-flow summary from plain CIE facts (`SyntaxFileFacts`,
   multilang facts) — adapters only, no new parser and no compiler at runtime.
2. **Confidence honesty is the contract.** Every type label is `parsed-annotation`
   (written in the supplied signature), `inferred` (injected hint or literal shape), or
   `verified-type` **only** for an injected verified fact for that exact symbol/role.
   Unresolved/ambiguous resolution is labelled, never guessed; flow output abstains
   without supplied source text and names its textual-scan limits.
3. **Provider registry is a seam, not a fleet.** Providers (internal, compiler-API,
   native analyzer, language server, CLI, captured evidence) are described with
   language/capability requirements, scope, incremental support, cost class, availability
   and execution mode. Routing reuses existing evidence first and only then may select an
   injected/opt-in provider whose cost is justified — nothing auto-starts, ever.
4. **No new mandatory anything.** No dependencies, models, servers or tools; inputs are
   never mutated, ordering is deterministic, all outputs are capped.
5. **Gate:** `features.semanticIntelligence`, default off, tighten-only in project
   layers. Gate off: shipped behaviour is byte-identical.

## Alternatives considered

| Option | Why not |
|---|---|
| Resident language server by default | Process/memory/warm-up cost on every session; second source of truth beside CIE facts |
| One tool per analyzer/provider | Tool-count explosion; routing belongs behind the existing `search` surface |
| Compiler-API type checking per edit | Full-check cost per keystroke-scale event; facts already cover the cheap contract questions |
| Fabricate types from naming heuristics | `verified-type` inflation; hints must stay parsed/inferred-labelled |

## Consequences

- **Good:** contract-shaped answers (return types, generics, heritage) become available
  at fact-derivation cost, with ambiguity named; a future opt-in provider has a governed seam.
- **Bad / risks:** syntactic derivation misses computed/dynamic shapes — abstentions and
  `unknown` confidences are the mitigation, and they will be common on dynamic code;
  the registry's external providers are descriptors only until a host injects one.
- **Follow-ups:** CF-arm measurement of hint usefulness; provider injection only behind
  the existing budgets/circuit-breaker policy constants.

## Features affected

Module 1 fact reuse (read-only); module 5 gated enrichment; benchmarks (CF layer only).

## Implementation notes (2026-12-24)

Landed in `4e95439` (analysis, CIE adapters, flow summary in
`lib/code-intelligence/semantic-intelligence.ts`; provider registry/routing/LSP policy
in `lib/intelligence/context/semantic-providers.ts`) and wired in T4: the composition
(`lib/pi/index.ts`) reads `features.semanticIntelligence` and carries it on the
structural provider seam into retrieval, which appends bounded syntactic-inferred
contract hints for shown symbol signatures to the provider report detail only — never
a verified type, no process started. Semantic TS errors from the T3 landing were fixed
in the same T4 change. Tests: T3 suites plus
`tests/unit/intelligence/retrieval/intelligence-gates.test.ts` and
`tests/unit/pi/intelligence-gates-wiring.test.ts`.

## Open questions

- Which injected provider (compiler API vs native analyzer vs language server) earns a
  first opt-in implementation, measured how? Owner decision; registry first.
- Promotion criteria for the internal hints (CF-arm token/turn evidence).
