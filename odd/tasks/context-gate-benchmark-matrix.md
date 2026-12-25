# Context Engine gateway benchmark matrix: separated and combined gates
Branch `feat/context-gate-benchmark-matrix` from `5dd8356` (main after PR #111 audit fixes).

## Specs

- S1. "bien entonces pasameos a lso benchmarts reales para ir probando separadas y juntas todos los bench de las mejoras que agregamos y todo lo nuevo que estaba apagado por default, haber resultados usandolos separados y combinados algunos y todos"
- S2. Use real provider/model benchmark execution (`opencode-go/deepseek-v4.1-flash`) with the existing owner-approved cap $0.25, no production behaviour/default changes for benchmark arms, and keep raw results for analysis.
- S3. Report real outcomes for: stock control, every default-off new gate alone, selected combinations, and all gates together; include pass rate, cost, turns, tokens, adoption evidence, and honest screening caveats.

## Tasks

- T1 — Add bench-only matrix arms (9 single gates + CPR + CTE + CCE; reuse S/CE/CF), tests, dry-run preflight, and documentation. **Done — `9ed9346`.**
- T2 — Execute live workflow benchmark matrix (4 tasks x 15 arms = 60 cells, repetition 1, cap $0.25) and preserve raw output. **Done — first attempt stopped by budget projection at 1/60 ($0.005105); owner raised total cap to $0.50; full run completed 60/60 verified at $0.241430 (cumulative $0.246536), raw at `/tmp/gp80twTX/pi-context-gate-matrix-full`.**
- T3 — Produce `benchmarks/reports/context-gate-matrix.md`, verify gates, commit and merge PR. In progress.

## Log

- L1 — 2026-12-24: Owner requested real separated/combined benchmarks for all new improvement gates and default-off features; plan created.
- L2 — 2026-12-25: T1 committed `9ed9346` (12 new bench-only matrix arms + tests + README). Dry-run passed (60 cells, max-attempts 60). First live attempt hit existing $0.25 cap projection after 1/60 cells ($0.005105, S express pass); owner authorized total cap $0.50. Full run: 60/60 verified, stopped completed, 0 failures/timeouts/errors, 24m13s, cost $0.241430 (cumulative $0.246536). Results: CF best screening cost $0.010735 (-12.8% vs S), 20 turns, 227,913 tokens; CCE -2.8%/22 turns; GPB -2.7%/24; GSA +102.4%/32, CTE +126.6%/39, GRA +74.5%/30, GPC +56.8%; all arms 4/4, search adoption 0-20%, activity tools 0 calls. T3 report `benchmarks/reports/context-gate-matrix.md` written; gates/PR pending.
