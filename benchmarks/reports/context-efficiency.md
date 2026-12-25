# Context efficiency / payload diet cycle

Date: 2026-12-25. Branch `feat/context-efficiency-payload` from `333b9c2` (after PR #115). Owner-authorized token/context-efficiency cycle under the remaining **$5** budget. Model/provider: `opencode-go/deepseek-v4.1-flash` / `opencode-go`, thinking high, host 1.10.0, 2 repetitions per cell, `--approve-workspaces`, `--keep-raw`.

## What was tried and what worked

1. **Tool payload diet (committed).**
   - `search`: description 1857→1772, guidelines 848→386, parameter descriptions 1193→939; total prompt metadata 3978→3177 bytes (−20%).
   - `rewrite`: schema 1191→801; description/guideline trimmed; tool definition 2696→2085 bytes.
   - `activity_search`/`activity_get`: descriptions 1131→806 / 448→273; schema descriptions 1716→1546; guideline 542→438; combined 3545→2875 bytes.
   - `edit`, `read`, `bash` appended metadata trimmed; total attributed payload deltas 3196 bytes under the 3210 budget.
   - `tool-routing` guidance 1508→911 bytes; activity guidance remains conditional on task intent.
2. **Compact rewrite preview (worked strongly).**
   - `compactPreviewText` now emits `[rewrite preview: N target(s), M occurrence(s); scope …; complete=…]` plus a bounded per-path count list and `planRef`; full before/after previews remain in `details`/`structuredContent`.
   - Tooling suite tool-result bytes for `rewrite` fell **28 KB → 4 KB per arm (−86%)**; average tool-result bytes per tooling cell: `S` 7.7→4.4 KB (−43%), `TG` 6.9→4.5 KB (−35%), `CFQ` 7.5→4.3 KB (−43%). All passes and adoption preserved.
3. **Project/docs prompt diet (worked).**
   - Non-rule docs capped to 384 B per doc; README/docs search hits capped to 3 with 120-char first line; additions block max 768→640 B; generic README/docs removed from the per-turn stable prefix (stable prefix is now project rules/instructions only; docs remain retrievable by task-text search).
   - CFQ `pi_code_intelligence` section per request: Hono 6996→2836 B (−59%), Express 2194→1896 B; tooling git-history 3561→1747 B; ordinary `autotest` 2224→1847 B.
   - Still far above zero: CFQ section remains ~1.8–2.8 KB (ecosystem/changed files/docs hits/context-reuse clause).

## Measurements

### Payload comparison (before project section changes; workflow 32 cells, tooling 24 cells, 2 reps)

| Suite | Arm | Pass | Cost | Tokens | Turns | Δ vs prior native comparison cost |
|---|---|---:|---:|---:|---:|---:|
| workflow | A native (this run) | 7/8 | $0.036223 | 880,720 | 52 | one Hono verified-fail (12 turns, 476k tokens); prior A 8/8 $0.025587 |
| workflow | S | 8/8 | $0.030698 | 772,177 | 52 | +10.6% vs A 8/8 baseline |
| workflow | TG | 8/8 | $0.027637 | 614,012 | 52 | −5.8% vs prior TG $0.029346 |
| workflow | CFQ | 8/8 | $0.029092 | 694,672 | 47 | +1.6% vs prior CFQ $0.028644 |
| tooling | A native | 6/6 | $0.006655 | 130,493 | 25 | baseline |
| tooling | S | 6/6 | $0.009493 | 190,306 | 24 | −5.4% vs prior S $0.010035 |
| tooling | TG | 6/6 | $0.009089 | 207,119 | 27 | −0.7% vs prior TG $0.009155 |
| tooling | CFQ | 6/6 | $0.009762 | 207,171 | 23 | −17.9% vs prior CFQ $0.011888 |

### CFQ project/docs diet (workflow 8 cells, tooling 6 cells per run, 2 reps, all verified)

| Run | Suite | Pass | Cost | Tokens | Turns | Wall sum | vs pre-diet CFQ |
|---|---|---:|---:|---:|---:|---:|---:|
| pre-diet (`pi-payload-compare`) | workflow | 8/8 | $0.029092 | 694,672 | 47 | — | — |
| diet 1 | workflow | 8/8 | $0.024826 | 601,123 | 49 | 188.5 s | −14.7% cost / −13.5% tokens |
| diet 2 (stable prefix rules-only) | workflow | 8/8 | $0.026950 | 684,488 | 51 | 194.5 s | −7.4% cost / −1.5% tokens |
| pre-diet (`pi-payload-compare`) | tooling | 6/6 | $0.009762 | 207,171 | 23 | — | — |
| diet 1 | tooling | 6/6 | $0.008791 | 208,969 | 25 | 67.7 s | −9.9% cost |
| diet 2 (stable prefix rules-only) | tooling | 6/6 | $0.008557 | 192,646 | 24 | 72.3 s | −12.3% cost / −7.0% tokens |

Native `A` baseline (prior comparison, 8/8 workflow): $0.025587, 499,569 tokens, 52 turns. Final CFQ workflow ($0.024826–$0.026950) is therefore at/near native parity; tooling CFQ ($0.008557) remains ~28.6% above native tooling ($0.006655).

## Honest limits

- Small sample (2 reps) on small suites; Hono variance is large (a single 314k-token S cell; one native A Hono failure in the payload run). Differences under ~10% are within run-to-run noise.
- Pass/turns/adoption gains held across all new runs: 8/8 workflow, 6/6 tooling; no search structural denials, no misplaced `replace_all`, rewrite used in rewrite-bulk cells.
- Remaining fixed overhead: tool definitions 16.6 KB vs native 7.5 KB (search 3.86 KB, activity 2.88 KB when gated, rewrite 2.09 KB, edit 2.54 KB), rules 2.2–2.65 KB vs native 0.7 KB. Cutting further means trimming search/edit/read contract text and activity schemas; not attempted in this slice to avoid weakening triggers/contracts without a separate validation.
- All suites remain at ceiling for native A (passes too), so no accuracy separation is measurable here; harder non-ceiling tasks remain the next benchmark need.
