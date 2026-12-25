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
- T3 [done] — Run S5 screens 2 reps and analyze tokens/cost/turns/codemode calls/read-vs-bash; record report.
- T4 [done] — Full gates, report/feature log, PR/CI/merge.

## Log

- L1 — Owner request received; explorer audit produced concrete trim/budget/discoverability map; created cycle plan.

- L2 — T1+T2 complete in working tree on branch `feat/prompt-surface-codemode-guidance`: search desc 1783→1442 (total 3199→2858); edit delta 1152→948; read param 312→160 + guideline multi-file guidance total 581B≤600, delta 871→781; bash delta 460→435; rewrite guideline 176→79; payload total 2537→2218 budget 2234; new conditional codemode-guidance extension + SCG/COG arms/tests; combined focused 300/300, typecheck 0, boundaries 651/0. Next: 2-rep screens workflow/tooling arms S,CN,CO,SCG,COG.

- L3 — 2-rep screen (`$TMPDIR/cm-trim`, 70 cells: workflow 39/40 verified CN one turn-limit; tooling 30/30). Native fixed 2-rep totals comparable: workflow 499,569/$0.025587/52t/212.8s; tooling 144,065/$0.007512/27t/66.3s. Workflow: S 772,535/$0.032366/57t; CN 812,364/$0.031064/68t (7/8); CO 611,893/$0.028477/48t; SCG 1,091,751/$0.035405/63t; COG 498,170/$0.022731/44t. Tooling: S 197,315/$0.008996/26t; CN 183,721/$0.009089/26t; CO 170,234/$0.008285/26t; SCG 232,239/$0.009771/29t; COG 226,275/$0.010666/30t. COG vs CO workflow −18.6% tokens/−20.2% cost/−8.3% turns/−17.5% wall; tooling +32.9% tokens/+28.7% cost/+15.4% turns/+14.9% wall; SCG vs S worse both suites (workflow outlier Hono 406,338 tok rep1). No guidance product promotion; arms stay bench-only. Trims/read guidance retained (semantically safe, surface bytes down, tooling-read-large improved vs prior 1-rep but no matched 2-rep pre-trim baseline). Report updated.

- L4 — Full gates on f3be13f: typecheck 0, boundaries 651/0, unit 4529/4529, integration 301/301, smoke:pack ok. Slice boundary: cycle code+tests+docs is 3 commits (e12d661 implementation 374 lines, 32c2da0 report, f3be13f metadata test fix), total ~409 authored lines past advisory ~400; kept together as one reviewable prompt-surface/codemode-guidance cycle because schema/prompt contract + tests + report are one unit.
