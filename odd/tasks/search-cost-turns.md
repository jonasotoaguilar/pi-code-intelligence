# Search cost and turn efficiency under strict adoption

Branch: `feat/search-adoption-arms`; production search must stay verified (Risk item 3). Strict rule arm SB stays as the adoption baseline; optimize search cost/turns without promoting `command`/rename/guard.

## Specs

- S1. “la regla estricta parece funcionar, es algo que se queda, pero search sigue siendo mas costoso en turnos y costo total lal parecer no? asi que el enfoque de estricto ya soluciono la adopcion, ahora hay que solucionar que search sea mas costoso, que ocupe mas turno”

## Tasks

- T1 — S1. Done (read-only diagnosis): recorded SB cost/turn bottlenecks and completed a software-development task-context review of all 8 arch tasks in `docs/SEARCH_BENCH_OPTIMAL_USAGE.md`. Key observed causes: explicit broad `limit:500` clamped to 200 and distrusted, structural references without bodies causing reads, per-anchor/per-package split and Codemode loops, and lacking import-statement/re-export-origin resolution.
- T2 — S1. Implemented and locally test-verified (commits `cd9ce64`, `c28f3d5`); live benchmark pending. Production `ripgrep` now honors explicit maxMatches up to 10,000 with truthful footer; structural `context` adds bounded excerpts around non-primary references without changing omitted defaults; SB strict rule now guides combined regex, `files_with_matches`/count, `context:2`, no per-package loops, and scope-complete trust. Focused tests/typecheck/boundaries reported clean by writers; full gates/independent verification/benchmark still needed after review.
- T3 — S1. Pending. Test the analyzed improvements and re-benchmark SB/S against A/S with explicit cap; prioritize statement-aware import/export evidence and re-export/import-origin resolution from the review; analyze turns/cost/tokens/adoption; no promotion claim without data.

## Log

- L1 — User request quoted verbatim in S1. Prior screening evidence: 48/48 verified, all arms 8/8; SB $0.049593 / 54 turns / 1,076,859 tokens / search 105 calls across 8 cells / Bash 10 calls; A $0.035899 / 49 turns / 777,738 tokens; S $0.039529 / 51 turns / 1,005,153 tokens. Diagnosis on `/tmp/gpHphEHw/bench-arch-2ff00a4.iqTpAC`: SB prompt overhead negligible; stringify-callers 65 search calls (57 nested in Codemode loops), broad `limit:500` truncated to match-limit 200, 49 reads/122KB after reference-only structural results, per-anchor search splitting and residual grep duplication.
- 2026-12-20 — Manual optimal-use review documented in `docs/SEARCH_BENCH_OPTIMAL_USAGE.md`: 8 tasks reviewed against required gold/verifier facts, software-dev context classes, actual A/S/SB/SI/SX trajectories, and ideal search-only plans. Measured: no search arm consistently beats native A (all 8/8, n=1); ideal search plans can beat A for flow/partition/callers with statement-aware output and precise options, but `vitest-stringify-callers/relations` expose a capability defect (no import-origin/re-export closure resolution, multiline import specifier hidden, routing/codemode amplification). Prioritized improvements: statement-aware import/export evidence, re-export origin resolution, compact task-shaped facts with truthful scope-complete/next-offset, routing robustness, verify new SB guidance + limit/context fixes before adding new modes; no command/rename/guard promotion.
