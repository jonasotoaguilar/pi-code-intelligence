# Prompt surface diet and conditional Codemode guidance cycle

Branch from `main` `21fcb69` (after PR #123). Owner request: continue improving with more benchmark/research/adjustment cycles (prompts, descriptions, guidelines, outputs, tools, Code Mode, new approaches). Dossier for external analysis written to gitignored `docs/research/CONTEXT_ENGINE_CURRENT_DESIGN_AND_BENCHMARKS.md` because `/home/jona/Descargas` is not writable in this environment (permission denied; user informed).

## Specs

- S1: "vamos mejorando pero aun veo margen de mejora, realiza mas ciclos de bench, investigacion, ajustes (modificar promots, descripd, guidelines, output, tools, codemode, entre otros, probar enfoques/ajustes/cambios o nuevas feactrues)." Continue evidence-driven improvements; no benchmark-only patches; no forcing Code Mode; preserve contracts/refusals/triggers/honesty invariants; no new deps/runtime.
- S2: Trim duplicated prompt/description/guideline bytes on default product tools without losing required semantics, triggers, examples or refusal guidance: search description vs guideline duplication, edit description append vs guideline/schema, bash guideline purpose duplication, read parameter description vs guideline duplication, rewrite guideline vs description. Update contracts and exact payload/byte pins downward deliberately.
- S3: Fix read discoverability/adoption after same-file `reads[]` redesign: shorten `READ_READS_PARAMETER_DESCRIPTION`, keep operation forms/examples in guideline, add concise multi-file guidance (parallel separate `read({path,...})` calls or one codemode script; no cross-file `reads[]`), retain <=600-byte guideline cap; update snippet only if useful and within cap; update contracts/tests.
- S4: Benchmark-only experiment: add a conditional Codemode guidance extension (fixed short section only when codemode is selected; does not duplicate Gentle-Shell orchestration rules; examples for parallel independent read/search, filtering fields before return, dependent search→read→edit chain) and selectable arms `S+CG`/`CO+CG` (or equivalent IDs) kept separate from existing `CN`/`CO` pin; no product promotion until observed benefit.
- S5: Run controlled screens (2 reps, workflow+tooling; normalized native per-rep comparison; per-task tool counts including read vs bash and tooling-read-large) for trim verification and guidance arms; record results and no policy promotion without evidence.
- S6: Gates/report/PR/merge.

## Tasks

- T1 [done] — Implement S2/S3 product prompt/description/guideline trims and read multi-file guidance; update contracts/tests/payload budgets; run focused tests/typecheck.
- T2 [done] — Implement S4 benchmark-only codemode guidance extension/arms/tests (no product promotion).
- T3 [pending] — Run S5 screens 2 reps and analyze tokens/cost/turns/codemode calls/read-vs-bash; record report.
- T4 [pending] — Full gates, report/feature log, PR/CI/merge.

## Log

- L1 — Owner request received; explorer audit produced concrete trim/budget/discoverability map; created cycle plan.

- L2 — T1+T2 complete in working tree on branch `feat/prompt-surface-codemode-guidance`: search desc 1783→1442 (total 3199→2858); edit delta 1152→948; read param 312→160 + guideline multi-file guidance total 581B≤600, delta 871→781; bash delta 460→435; rewrite guideline 176→79; payload total 2537→2218 budget 2234; new conditional codemode-guidance extension + SCG/COG arms/tests; combined focused 300/300, typecheck 0, boundaries 651/0. Next: 2-rep screens workflow/tooling arms S,CN,CO,SCG,COG.
