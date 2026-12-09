# Roadmap continuation (owner-directed, one PR per phase)

Goal: continue docs/IMPLEMENTATION_PLAN.md in dependency order, one phase per pull request, each merged into `main` before the next starts. Branch per phase off `main`; no phase stacks on another.

Scope: every work item in sections 3-9 of the plan that can be closed without a paid model run and without a new owner budget decision. Items whose definition of done requires billed inference (B02, B03, B03a) stay pending with their blocker recorded, because the owner recorded "pilot off for now" and no budget cap for this work.

## Specs

S1. "Haz pull aca main, luego continua implemento el roadmap."
S2. "Por cada fase sacar pr y merge y actualizas main y pasas a la siguiente, usa single-pr."
S3. "Para decisiones toma la que consideres recomendada."
S4. "Yo me iré a dormir, para que trabajes sin detenerte hasta terminar el roadmap."
S5. Every phase closes only with observed evidence in the plan's section 11 format: commit reference, requirement IDs, test command and result, deviations and next work.
S6. A phase that cannot be closed honestly is reported as pending with the exact blocker; no phase is marked done without a green check behind it.

## Tasks

| ID | Task | Specs | Route | Commit |
|---|---|---|---|---|
Reconciled against the real tree before phase one (statuses per `docs/IMPLEMENTATION_PLAN.md` section 11 and a read-only map of `lib/**`, `tests/**`, `benchmarks/**`). One phase = one pull request = one merged commit on `main`.

| ID | Task | Specs | Route | Commit |
|---|---|---|---|---|
| T1 | Merge the open gate (PRs #7, #8, #9 and the rebased #10 as #11) into `main` | S1,S2 | parent inline | — |
| T2 | F06 gap: one shared real-host RPC harness for the integration suites, fixture-repository builder, replay parser already present; close with evidence | S2,S5 | worker | — |
| T3 | F01 gap: CI workflow running typecheck, unit, integration and import boundaries | S2,S5 | worker | — |
| T4 | W02 gap: provider leases, stale-lease and crash recovery beside the existing status/sync/lazy warm-up | S2,S5 | worker | — |
| T5 | A03: preserve edit/write/find/ls, invalidate cached evidence after real mutations | S2,S5 | worker | — |
| T6 | O01 gap: exact-search, Jest/node-test and TypeScript-diagnostic adapters plus mixed-report attribution | S2,S5 | worker | — |
| T7 | O03/O04 gap: store normalized and rendered snapshots, operation fingerprints and semantic deltas | S2,S5 | worker | — |
| T8 | O05/O06 gap: bounded visibility registry and additive incremental rendering with explicit full recovery | S2,S5 | worker | — |
| T9 | E01/E01b gap: per-content-kind pools with reserved slots, evidence-based selection and multilingual fixtures | S2,S5 | worker | — |
| T10 | E02: selective annotation of read/grep/search matches behind the augmentation arm | S2,S5 | worker | — |
| T11 | E03/E04: scoped task prefetch and failure-aware retrieval behind their flags | S2,S5 | worker | — |
| T12 | W03 gap: the knowledge provider (Markdown, JSON, YAML, TOML extraction with verified spans) | S2,S5 | worker | — |
| T13 | A01/A02 gap: knowledge selector and section/key read behind `features.knowledgeRetrieval` | S2,S5 | worker | — |
| T14 | A04: compatibility overlay, child metadata and role mapping without replacing native tools | S2,S5 | worker | — |
| T15 | P03 gap: metrics, ownership, cleanup and status surfaces on the existing command pattern | S2,S5 | worker | —
| T16 | B01/B04: non-code fixtures and report, full regression, docs and conservative defaults | S2,S5 | worker | —
| T17 | X01-X06: change-aware evidence, architecture map, handoff, seeding and cache | S2,S5 | worker | —
| T18 | Report B02/B03/B03a as pending with their budget blocker | S6 | parent inline | — |

## Progress

Phases merged into `main`, each through its own pull request with its evidence row in `docs/IMPLEMENTATION_PLAN.md` section 11:

| Phase | PR | Evidence |
|---|---|---|
| Gate of already-open work: #7, #8, #9 merged and #10 rebased into #11 | #11 | F03 row |
| CI: typecheck, boundaries, unit and integration on Node 22 | #12 | workflow `.github/workflows/ci.yml` |
| A03 mutation invalidation | #13 | A03 row |
| O01 adapters and block attribution | #14 | O01 row |
| F06 shared real-host harness | #15 | F06 row |
| W02 workspace leases and wiring | #16 | W02 row |
| E01b evidence-based selection and multilingual fixtures | #17 | E01b rows |
| P03 doctor surfaces and gated cleanup | #18 | planned row |
| O03 stored snapshot levels | #19 | O03 row |
| W03 knowledge provider | #20 | W03 row |
| O04 operation fingerprints and semantic deltas | #21 | O04 row |
| A04 compatibility adapter and session provenance | #22 | A04 row |
| A01 `content` selector over the knowledge provider | #23 | A01 row |
| E01 routing steps 3-4 and novelty signals | #24 | E01 rows |
| O05 visibility registry wired to the host events | #25 | O05 row |
| B01 non-code fixtures and offline report | #26 | B01 row |
| O06 incremental rendering behind its flag | #27 | O06 row |
| B04 regression, defaults audit and release documentation | #28 | B04 row |
| SPIKE-05b same-name replacement probe + ADR-0012 | #30 | ADR-0012 |
| Routing defects measured by B01 (camelCase key paths, decoy slots) | #29 | plan row |
| A02 opt-in `read` replacement with `section`/`key` | #31 | A02 row |
| E02 annotation behind the augmentation arm | #32 | E02 row |
| E04 failure-aware retrieval behind its flag | #33 | E04 row |
| E03 scoped task prefetch behind its flag | #34 | E03 row |

Still open, in dependency order, with why they are not closed here:

| Phase | Why open |
|---|---|
| *(closed)* O05/O06 | Delivered as #25 and #27 inside the ADR-0010 claim: the registry proves only "present in the pre-request transcript", omission stays disabled, and deltas are rendered behind `features.incrementalResults` with an explicit full-recovery path. |
| *(closed)* E02 | Delivered behind `features.augmentation` (shipped `false`): verified section/key annotations on owned reads, at most one related constraint, and one observation for Bash searches the classifier already recognises. `grep` in `augmented` mode stays untouched. |
| *(closed)* E03/E04 | Both delivered behind their own flags (shipped `false`) with the plan's own evidence: E03 shows the prefetched block inside the first provider request on a real host; E04 derives only new and modified failures from the stored comparison and reads their verified source without executing anything. |
| *(closed)* A02 | Delivered opt-in: `read` with `section`/`key`, behind `integration.mode: replacement`, the name in `integration.replaceTools`, and the ADR-0012 pre-registration gate that fails closed. `grep` stayed native on purpose. |
| *(closed)* E01 | Delivered as #24 (steps 3-4 and novelty) on top of #23's per-kind pools and reserved slots. |
| B02/B03/B03a paid pilots | Need a fresh owner budget and attempt cap: the recorded decision is `pilot off for now`, so no paid inference ran. The offline halves of B01 and B04 are delivered (#26, #28) and no default was promoted without measurement. |
| X01-X06 (P1) | Depend on the P0 evaluation outcome above. |

Slice boundaries: O01, F06, W02, E01b, P03, O03 and W03 each exceed the ~400-line work-unit guidance for a single commit. They are delivered as one pull request per phase by the owner's instruction (S2), and each PR body names the review map so the reviewer is not asked to read them blind. W03 (the knowledge provider) is the largest: the module does not stand as smaller independent units, so its PR carries a file-by-file map instead of being split.

## Log

L1: "Haz pull aca main, luego continua implemento el roadmap. Por cada fase sacar pr y merge y actualizas main y pasas a la siguiente, usa single-pr. Para decisiones toma la que consideres recomendada. Yo me iré a dormir, para que trabajes sin detenerte hasta terminar el roadmap."
