# Tool-use guidance and rewrite benchmark iteration
Branch `feat/bench-rewrite-surface` from `6e3744d` (main after PR #112).

## Specs

- S1. "Hay que hacer algunos bench mas probando otros ajustes y ir analizando cada detalle de turno y sus thinking, comprender que hace y que piensa que lo lleva a hacerlo para encontrar la forma de guiarlo al camino óptimo. No parche para esto proyectos sino general, el camino o uso correcto de csds tool para el desarrollo de software exploración/implementación/verificacion"
- S2. "rewrite tiene que estar, si estamos probando y mejorar para su uso" — rewrite must be selected in the product package benchmark surface (alongside read/edit/search/native/bash), and evaluated.
- S3. "Entenedien que exploración es context engine, el contexto necesario para desarrollar cada tarea de ma mejor forma" — guidance frames exploration as Context Engine gathering the necessary context per task, not tool promotion.
- S4. General guidance only (no project-specific patch): exploration -> search/read context engine; implementation -> edit/rewrite; verification -> focused/full test commands; bash reserved for builds/tests/git scripts; cost/context economy and Stop/coverage honesty.

## Tasks

- T1 — Expose `rewrite` on the package benchmark surface (S and derived/gate/comparison arms), add bench-only guidance arms (`QB`, `TG`, `CFB`, `CFQ`, `CFTG`) and general `tool-routing` extension + tests/dry-run preflight. **Done — `1fffc21`.**
- T2 — Run focused live workflow matrix (9 arms × 4 tasks = 36 cells, remaining cap <$0.253, 1 rep), preserve raw; analyze turn-by-turn thinking and adoption quality (search/read/edit/rewrite/activity usage, bash exploration/edit fallback, stops/loops, tokens/cost). **Done — 36 per-arm cells (plus 7-cell partial stopped by budget projection); all pass except CFQ Hono verified-fail; cumulative benchmark spend $0.453458 of $0.50 cap.**
- T3 — Write report `benchmarks/reports/tool-guidance-matrix.md` and general guidance findings; gates, PR/merge. **Report written; gates/PR pending.**

## Log

- L1 — Initial request/spec captured; rewrite surface and new guidance arms implemented; preflight pending.
- L2 — 2026-12-25: T1 `1fffc21` commits rewrite on product surface + 5 guidance arms + general tool-routing extension; dry-run 36 cells exit 0; targeted 72/72 tests + typecheck 0. Single run stopped by budget projection after 7/36 Express cells ($0.039537, 7/7 pass); remaining cells run per arm (36 cells total, $0.167386). Results: CF best (4/4, 21 turns, $0.013074); CFB similar (4/4, 21 turns, $0.013172); CFQ failed Hono (3/4, $0.033633; over-included ssg/validator after 18 turns/7 searches); guidance arms CFTG/TG passed 4/4 with search share 71%/43%; SB/QB search 67%/76%; rewrite declared in all cells but 0 calls (model considers it and prefers edit batch for simple rename); read outline/symbol/section/key 0 uses; 5 arms misplaced `replace_all` inside edits[] causing refusals/retries; one partial TG express cell explicitly violated guidance via python edit. Report `benchmarks/reports/tool-guidance-matrix.md` written; next experiment needs new cap approval ($0.046542 remains).
