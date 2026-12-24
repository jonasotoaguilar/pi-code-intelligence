---
title: 0016 — Context reuse and sufficiency as a cross-cutting capability
owner: TBD
sources:
  - docs/CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md
  - docs/adrs/0010-context-visibility.md
  - lib/context/**
  - lib/pi/hooks/**
  - lib/pi/index.ts
  - lib/pi/tools/read.ts
  - lib/pi/tools/search.ts
verified: c596bb3
status: current
---

# 0016. Context reuse and sufficiency as a cross-cutting capability

- **Status:** accepted — implemented behind default-off gates
- **Date:** 2026-12-24
- **Deciders:** TBD (owner approval required before any default changes)
- **Affects:** Execution context (module 2), Selection & Routing (module 5), Verification &
  Agents (module 6); prompt assembly; evaluation harness (benchmarks)

## Context

Evidence already delivered in a session is re-fetched repeatedly: the measured live defect
is duplicate `read`s of ranges `search` had already shown in full, and redundant shell
discovery (proposal §6, G8). Research gathered in the local research dossier
(`docs/research/CONTEXT_REUSE_SUFFICIENCY_RESEARCH.md`, the only place external names and
sources appear) establishes three constraints any local design must respect:

1. **Prompting alone trades over-use for under-use.** Constant prompt additions that
   suppress tool calls recover accuracy in some models while suppressing necessary calls
   in others; effects are per-model. Deliberation-forcing prompts hurt. Hidden-state
   probing/steering (the strongest reported results) has no host API and is not available
   to an extension.
2. **Cheap deterministic tracking beats summarisation.** Lexical/structural reuse tracking
   over complete delivered results, and simple observation masking, match or beat periodic
   summary-based pruning at a fraction of the cost — but only under freshness discipline,
   and range-level overlap (not exact-duplicate text) is where the measured overlap lives.
3. **Visibility is not freshness, freshness is not retention.** ADR-0010 proved presence in
   the pre-request transcript is not proof of presence in the model payload, and omission
   based on visibility is unsafe. Byte-currentness is separately checkable (hash), and
   shell/dynamic results go stale without any byte changing.

Local state (proposal §17 audit): delivered-block registry, read snapshots, visibility
registry, and recall exist as separate stores with different keys and invalidation;
elision today covers only the direct search→read single-file whole-block path; there is no
cross-tool evidence registry, no reuse/sufficiency metric, and `session_tree` (branch
navigation) does not clear our registries. The prompt carries one reuse sentence and no
sufficiency or shell-discovery clause; prompt budgets are pinned and small.

## Decision

We will implement reuse & sufficiency as a **cross-cutting capability**, not a tool, in four
capabilities, gated and measured before any default changes:

- **A — Awareness.** A constant, cache-stable prompt clause (candidate text in proposal
  §17) teaching: answer from evidence already visible when it is current and sufficient;
  call a tool only for a specific missing/stale/unverified fact; prefer one scoped
  `search` over shell discovery for locating code; use `bash` to execute and inspect
  dynamic state, not to re-derive already-delivered facts. Experimental: measured per
  model/role/task before promotion; necessary-call rate reported alongside any over-use
  reduction.
- **B — Evidence tracking.** One evidence registry extending the existing delivered-block,
  read-snapshot, visibility, and recall keys — never a parallel store. Key: workspace,
  session, branch/worktree, revision, path, range, content hash. Fields: source tool,
  delivered-complete vs cropped, observed-in-transcript claim (ADR-0010 bounded wording),
  byte-currentness (re-hash on use), source freshness class (below).
- **C — Cross-tool dedup.** Conservative, deterministic, whole-range only: a later delivery
  of a range already recorded complete-and-current is annotated/elided by the shipped
  append-only pattern (original preserved; elision only where the existing hash-verified
  path already allows it during the measured phase). Shell output is never rewritten;
  dedup claims for `bash`/dynamic sources are guidance + counters only.
- **D — Sufficiency/retrieval policy.** Deterministic rules over B's claims: *reuse* when
  evidence is complete, byte-current, transcript-observed, and in a stable freshness
  class; *retrieve selectively* (missing ranges, delta, re-verify) otherwise. Sufficiency
  buckets (moved-on / explore-again / read-returned / read-not-returned / shell fallback)
  labelled by rule classifier first.

**Evidence-availability/freshness model** (conservative; `unknown` is a first-class state,
never upgraded):

| Source | Reusable when | Invalidated by |
|---|---|---|
| Verified file range (complete, hash recorded) | Bytes re-hash equal; observed in transcript; branch/session current | File change (hash mismatch), compaction, branch navigation, session restart |
| Cropped/partial structural result | Only the actually-shown sub-range, same checks | Same as above; never implies the unshown remainder |
| Textual/lexical match | As a locator only; content re-verified before reuse as fact | Same as above, plus tier rules (never satisfies structural coverage) |
| Recall-restored output | Original delivery's keys and freshness class carry over | Original command's class; re-derivation is not proof of freshness |
| Shell/dynamic output (tests, status, process state) | Within the same turn for narration only; never as durable evidence | Any possible mutation, time passage, turn boundary — treat as stale by default |
| Handoff bundle evidence | Same-worktree, revision-matched, re-verified per slice 7 | Worktree/revision mismatch (rejected without retriever consult, as shipped) |

**Non-negotiable constraints:** no extra always-on tools; no added LLM call in the reuse
path; hooks fail-open (failure returns the original result unchanged) and prompt-cache-safe
(no per-turn-varying injected sections; originals never replaced); no hidden-state probes;
required verification still runs (reuse never satisfies a verification claim by itself);
ADR-0010's no-omission rule stands — during the measured phase C annotates/elides only via
the existing hash-verified whole-block path, and any wider omission needs its own ADR
superseding the relevant part of ADR-0010.

## Alternatives considered

| Option | Why not |
|---|---|
| Blocking `tool_call` guards (refuse redundant calls) | Rejected by default (proposal §2.6/§10): false positives block necessary work; suggestion counters measure first. A narrow guard is P6 evidence-triggered only. |
| Per-turn LLM summaries of session evidence | Cost per turn, cache-prefix destruction, drift; deterministic tracking matches it in reported comparisons (dossier §2.2) |
| New tools (`reuse_check`, `evidence_get`-style surface) | Surface growth against measured adoption bottleneck; registry is internal, recall already recovers omitted output |
| Hidden-state necessity probes / activation steering | No host API exists; not implementable by an extension (dossier §4.2) |
| Prompt forcing alone (strong "always/never call" wording) | Trades over-use for under-use per model (dossier §1); awareness clause is measured, constant, and paired with B–D instrumentation, never shipped as force |
| Duplicate persistent memory of session evidence | Violates the injected-only memory boundary (proposal §7.6); evidence registry is session-scoped and dies with the session |

## Consequences

- **Good:** one keyed view over four existing stores; duplicate-fetch becomes countable and
  then reducible; sufficiency becomes a measured quantity per model instead of an opinion;
  `session_tree` invalidation hole closes as part of B.
- **Bad / risks:**
  - *Branch navigation:* until B lands, `session_tree` leaves delivered/read/visibility
    claims alive across branches (byte-hash safety holds; visibility claims can be wrong).
    B must clear or re-key on `session_tree` before any C behaviour ships.
  - *Visibility ≠ retention:* transcript-observed evidence may still not be retained or
    used by the model; the registry records the bounded ADR-0010 claim only, and D treats
    it as necessary-not-sufficient for reuse confidence.
  - *Cache stability:* any dynamic reuse hint injected per turn breaks prefix caching;
    hints live in append-only tool-result enrichment or not at all.
  - *Cross-tool dedup conservatism:* `bash` and other dynamic sources can never safely
    dedup by content alone; C's wins are bounded to stable, hash-verifiable ranges.
  - *Under-use regression:* a working awareness clause can suppress necessary calls;
    promotion requires the joint over-use/under-use report (proposal §12.4).
- **Follow-ups:** harness counters + sufficiency labelling (P0/P1b, proposal §17);
  evidence registry after measurement (proposal §15 sequencing); per-model prompt-policy
  arms before any pinned-budget change.

## Features affected

Module 2 execution context (delivered blocks, read snapshots, recall, visibility registry);
module 5 render/assembly (append-only reuse annotation); module 6 verification (reuse
never substitutes for verification); prompt assets under a pinned budget; benchmarks
(adoption/sufficiency records).

## Implementation notes (2026-12-24)

Implemented behind the default-off, tighten-only gate `features.contextReuse`
(config default in `contracts/config.ts`; gate-off behaviour is byte-identical to
the shipped surface). Commits: `006fa60` (evidence registry, gated `read` reuse,
constant prompt clause, `session_tree` clearing) and `c596bb3` (composition-root
wiring). What landed: A — the constant cache-stable clause
(`CONTEXT_REUSE_PROMPT_CLAUSE` in `lib/pi/prompts/index.ts`), present only while
the gate is on; B — the session evidence registry
(`lib/context/evidence/registry.ts`, ≤512 entries FIFO, keyed by
workspace/session/branch/worktree/revision/path/range/content hash, with the
freshness classes below); C — conservative hash-verified whole-block cross-tool
`read` reuse only (complete, byte-current, transcript-observed, stable class);
D — deterministic sufficiency feedback over those claims. The `session_tree`
hole is closed: branch navigation clears the evidence registry together with
delivered blocks, read snapshots and visibility claims. Shipped search→read
delivered-block reuse is unchanged and does not depend on this gate. Tests:
`tests/unit/context/evidence/registry.test.ts`,
`tests/unit/pi/tools/read-reuse.test.ts`,
`tests/unit/pi/prompts/context-reuse.test.ts`, wiring cases in
`tests/unit/pi/index.test.ts` and `tests/unit/pi/context-engine-wiring.test.ts`.
Still open: live per-model measurement of over-use vs necessary-call rate
(P1b arms) before any promotion or wider omission; expiry/TTL beyond byte-hash
and handoff-evidence class questions above remain open. No default changed.

## Open questions

- Candidate prompt clause wording and placement: stable section vs tool-description text,
  and its byte budget inside the pinned total (TBD, owner; measure in P1b arms).
- Does transcript-observed (`context_with_system`) tracking belong in B's hot path, or is
  delivered+hash sufficient given ADR-0010's later-handler blind spot? Decide on P1b data.
- Expiry for stable-class evidence beyond byte-hash (e.g. turn-counted demotion)? TBD —
  no TTL numbers exist locally; do not invent one before measurement.
- Handoff-delivered evidence: same registry after re-verification, or a separate
  provenance class forever? (Proposal §17; slice-7 keying is the starting point.)
