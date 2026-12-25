# Context Engine gateway benchmark matrix: separated and combined gates
Branch `feat/context-gate-benchmark-matrix` from `5dd8356` (main after PR #111 audit fixes).

## Specs

- S1. "bien entonces pasameos a lso benchmarts reales para ir probando separadas y juntas todos los bench de las mejoras que agregamos y todo lo nuevo que estaba apagado por default, haber resultados usandolos separados y combinados algunos y todos"
- S2. Use real provider/model benchmark execution (`opencode-go/deepseek-v4.1-flash`) with the existing owner-approved cap $0.25, no production behaviour/default changes for benchmark arms, and keep raw results for analysis.
- S3. Report real outcomes for: stock control, every default-off new gate alone, selected combinations, and all gates together; include pass rate, cost, turns, tokens, adoption evidence, and honest screening caveats.

## Tasks

- T1 — Add bench-only matrix arms (9 single gates + CPR + CTE + CCE; reuse S/CE/CF), tests, dry-run preflight, and documentation. Risk: benches only.
- T2 — Execute live workflow benchmark matrix (4 tasks x 15 arms = 60 cells, repetition 1, cap $0.25) and preserve raw output.
- T3 — Produce `benchmarks/reports/context-gate-matrix.md`, verify gates, commit and merge PR.

## Log

- L1 — 2026-12-24: Owner requested real separated/combined benchmarks for all new improvement gates and default-off features; plan created.
