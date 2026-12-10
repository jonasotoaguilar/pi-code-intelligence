# Agent pilot evidence (B03 follow-up)

Owner: jonasotoaguilar. Branch: `phase/pilot-evidence`, off `main` at `6fdef2c`.
Reply language to the owner: Spanish. All repository artifacts: English.

## Specs

S1. The owner authorized unattended continuation to the end of what is pending:
"sigue nomas, yo me ire a dormir, no te detengas hasta terminar todo lo pendiente".

S2. The named and accepted scope of this slice is the one the owner approved in one line:
"Para que el piloto diga algo de verdad hace falta un corpus con tareas que native falle, 3
repeticiones pareadas y holdout. Costo estimado: ~$0.09 por repetición de 64 celdas (16 tareas × 4
armas), ~$0.27 las tres." Therefore: a corpus that can discriminate, three paired repetitions, and a
held-out set, within a paid budget that stays inside the earlier 5 USD pilot envelope.

S3. The recorded first run stands as it is: `benchmarks/reports/agent-pilot.md` reports 32/32
`verified-pass`, a saturated corpus, and no arm separation. It must keep describing that run
truthfully; a second report covers this slice and neither overwrites nor reinterprets the first.

S4. No product default changes. Every `features.*` and `prompts.*` default keeps its current value
and its defaults-ledger entry; arm features are cell configuration, never shipped defaults.

S5. Nothing is claimed that a record does not support: single-run numbers stay labelled
exploratory, and a saturated or partly-saturated corpus is reported as such instead of summarized
into a winner.

## Tasks

| ID | Task | Spec | Route | Commit |
|---|---|---|---|---|
| T1 | Grow `benchmarks/agents/fixtures/agents-repo` to a realistic size with decoys and cross-file structure, keeping the eight existing tasks and their probes green | S2 | worker | `edf1320` |
| T2 | Add eight tasks (four measured, four held out) across the BENCHMARKS §2 groups, each with a non-vacuous probe | S2 | worker | `edf1320` |
| T3 | Unit evidence: every probe fails on the untouched fixture and passes on the reference answer or patch | S2,S5 | worker | `edf1320` |
| T4 | Three paired repetitions of the wider corpus under explicit caps; aggregate without pooling model effects | S2,S5 | parent | |
| T5 | Report the slice, record the plan §11 row, correct any stale status sentence | S3,S5 | parent | |
| T6 | Commit review-sized slices on the branch and prepare the pull request | S1 | parent | |

## Log

L1 (owner, verbatim): "sigue nomas, yo me ire a dormir, no te detengas hasta terminar todo lo
pendiente"

L2 (agent, accepted by L1): the scope line quoted in S2, with its cost estimate and its
`16 tareas × 4 armas` cell count.

L3 (agent, decision): the fixture grows in place rather than a second fixture being added, because
every existing task, probe and scripted git history already targets it and a second fixture would
duplicate the workspace pipeline for no measured benefit.

L4 (agent, decision): slice boundaries on `phase/pilot-evidence`. Slice 1 `f1c3989` is the first
run's report and the plan row; slice 2 `2f5d18b` is documentation consistency and stale-claim
correction; slice 3 `edf1320` is the widened fixture, the eight new tasks and the non-vacuity
suite. Slice 3 is 1,835 authored lines, past the ~400-line review slice, because a believable
fixture is mostly small files and cannot be compressed without weakening the decoys. Delivery
shape chosen for that reason: chained slices rather than one pull request, and the second run's
report becomes its own slice so the measurement is reviewable apart from the fixture it measures.

L5 (agent, evidence): the second run found a real defect in the widened corpus. `caller-impact`
failed twelve of twelve cells because the added `tests/session/token.test.ts` calls `rotateToken`
while the gold answer still listed one test file, so a correct answer failed and the probe agreed
with the wrong gold. Twelve void cells were re-measured after the fix ($0.01919) rather than the
whole run repeated, and `tests/unit/benchmarks/agents/gold-truth.test.ts` now derives the caller
sets and the named paths from the fixture bytes so this class of defect cannot pass silently again.

L6 (agent, result): with the gold corrected, 189 of 192 cells are `verified-pass` (A and C and D
47/48, B 48/48) and every paired cost and turn interval crosses zero. The first run's ordering does
not replicate: D was the cheapest arm there and the most expensive here. Neither run promotes a
default, and that is the recorded outcome rather than a finding in either direction.
