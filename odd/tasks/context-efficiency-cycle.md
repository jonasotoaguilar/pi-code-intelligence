# Context efficiency / payload diet cycle
Branch `feat/context-efficiency-payload` from `333b9c2` (main after PR #115). Budget: remaining owner cycle budget (~$4.4 of $5).

## Specs

- S1. "Realiza ciclo de corrección y mejoras probando, investigando diferentes soluciones y enfoques hasta dar con el resultado... Aun queda arto presupuesto."
- S2. "Quizás falten mejoras o cambios s search u otros, o prompting, conexión entre tools... analizar detalle y encontrar los defectos y puntos de mejora. Ya mejoramos turnos y tiempos, faltan los tokens como dices."
- S3. Analyze where costs live, what each benchmark task needs, design fronts; use harder/complex tasks if needed; keep existing gains (turns/wall, adoption, passes).
- S4. Preserve contracts/honesty; reduce unnecessary context/tokens; tests/docs updated.

## Findings driving this cycle (native comparison data)

- Standing prefix dominates cost: system payload per request A 13.5 KB vs S 24.8 KB (+11.4), CFQ 30.8 KB (+17.3); tool schemas A 7.5 KB vs S 16.7 / CFQ 18.4; repeating over 24–52 turns explains almost all cacheRead delta (+130k workflow S).
- Largest tool schemas: `search` 4.2 KB, `activity_search` 2.4 KB, `rewrite` 2.7 KB, `edit` 2.7 KB (+1.4 vs native), `read` 1.45 KB (+0.6), `activity_get` 1.14 KB; `rules` section +2.0–2.6 KB (prompt guidelines); CFQ `pi_code_intelligence` section 2.2 KB.
- Search outputs are small (~0.8 KB/cell); bloat is full `read` ranges (21 calls/123 KB in TG workflow), bash dumps, and `rewrite` previews (~7.3 KB/call, 29 KB/arm tooling).
- All benchmark tasks at ceiling (A passes too); tool-result bytes vs needed facts overfetch 5–100× on Hono/Express/refactor/rewrite.

## Tasks

- T1 [done 7b61f35] — Payload diet: shorten search/rewrite/edit/activity tool descriptions, schema field descriptions and prompt guidelines while preserving triggers/contracts; keep `search` primary guidance, rewrite/edit/preview/activity conditional triggers, read selectors; update tests/contract docs/payload budgets. Target: reduce toolsAdded+system prefix by ≥30–40%.
- T2 [done 7b61f35] — Output shaping: compact rewrite preview summary (keep full details/opt-in); reduce unnecessary read/search/rewrite output bytes without hiding needed facts; tests/contract.
- T3 [done, report `benchmarks/reports/context-efficiency.md`] — Benchmark cycle: rerun native-vs-system comparison (`A,S,TG,CFQ`) on workflow + tooling with 2 reps; verify tokens/cost improve vs baseline comparison (A .025587/.007512, S +8.5%/+33.6%, CFQ +12%/+58.3%) while preserving passes/turns/wall/adoption; add/harder scenario if feasible.
- T4 [done] — Iterate on findings, verification, gates, report/PR/merge.

## Log

- L1 — 2026-12-25: Owner authorized cycle focused on token/context efficiency, prompt/tool shaping, harder tasks, preserving turn/time/adoption gains. Baseline native comparison and payload diagnostics recorded above; branch created.
- L2 — Implemented payload diet: search description 1857→1772, guidelines 848→386, parameter descriptions 1193→939 (search total 3978→3177); rewrite schema 1191→801, description/guideline trimmed; activity search description 1131→806, get 448→273, schemas 1716→1546, guideline 542→438; edit description shortened; rewrite preview model text now compact target/occurrence summary while structured details keep before/after; tool-routing guidance 1508→911 (+activity 472). Targeted 372 tests + rewrite 45 pass, typecheck 0; tests/docs updated (search exact budget 3177, tool-payload deltas 3196). Benchmark rerun pending.

- L3 — Live payload compare (workflow 32 + tooling 24 cells): all system arms 8/8 and 6/6; rewrite tooling output 28 KB→4 KB per arm (−86%); tooling tool bytes −35–43%; system prefix S 24.8→23.3 KB, CFQ 30.8→27.0 KB; native A failed one Hono cell in this run.
- L4 — CFQ project/docs diet validation: workflow 8/8 $0.024826 (diet1) / $0.02695 (diet2) vs $0.029092 pre-diet; tooling 6/6 $0.008791 / $0.008557 vs $0.009762; Hono pic section 6996→5192→2836 bytes; stable prefix now rules-only (commit a8dd575), generic docs remain retrievable via search. Report: benchmarks/reports/context-efficiency.md.
