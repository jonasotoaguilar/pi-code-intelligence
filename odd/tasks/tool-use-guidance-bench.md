# Tool-use guidance and rewrite benchmark iteration
Branch `feat/bench-rewrite-surface` from `6e3744d` (main after PR #112).

## Specs

- S1. "Hay que hacer algunos bench mas probando otros ajustes y ir analizando cada detalle de turno y sus thinking, comprender que hace y que piensa que lo lleva a hacerlo para encontrar la forma de guiarlo al camino óptimo. No parche para esto proyectos sino general, el camino o uso correcto de csds tool para el desarrollo de software exploración/implementación/verificacion"
- S2. "rewrite tiene que estar, si estamos probando y mejorar para su uso" — rewrite must be selected in the product package benchmark surface (alongside read/edit/search/native/bash), and evaluated.
- S3. "Entenedien que exploración es context engine, el contexto necesario para desarrollar cada tarea de ma mejor forma" — guidance frames exploration as Context Engine gathering the necessary context per task, not tool promotion.
- S4. General guidance only (no project-specific patch): exploration -> search/read context engine; implementation -> edit/rewrite; verification -> focused/full test commands; bash reserved for builds/tests/git scripts; cost/context economy and Stop/coverage honesty.

## Tasks

- T1 — Expose `rewrite` on the package benchmark surface (S and derived/gate/comparison arms), add bench-only guidance arms (`QB`, `TG`, `CFB`, `CFQ`, `CFTG`) and general `tool-routing` extension + tests/dry-run preflight.
- T2 — Run focused live workflow matrix (9 arms × 4 tasks = 36 cells, remaining cap <$0.253, 1 rep), preserve raw; analyze turn-by-turn thinking and adoption quality (search/read/edit/rewrite/activity usage, bash exploration/edit fallback, stops/loops, tokens/cost).
- T3 — Write report `benchmarks/reports/tool-guidance-matrix.md` and general guidance findings; gates, PR/merge.

## Log

- L1 — Initial request/spec captured; rewrite surface and new guidance arms implemented; preflight pending.
