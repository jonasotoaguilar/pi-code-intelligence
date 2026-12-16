# Session test behavior analysis

Generated: 2026-12-16T19:44:39.444Z

Read-only aggregate analysis of real coding-agent session logs. No prompts, raw commands, tool output, credentials or personal paths are included; only numeric aggregates, normalized runner patterns and sanitized labels.

## Sources and coverage

| Source root | Kind | Files analyzed | Path |
| --- | --- | --- | --- |
| pi | primary | 45 | ~/.pi/agent/sessions |
| pi-gentle-agents | subagent | 291 | ~/.pi/agent/gentle-agents/sessions |
| gentle-shell | primary | 27 | ~/.gentle-shell/agent/sessions |
| gentle-shell-gentle-agents | subagent | 185 | ~/.gentle-shell/agent/gentle-agents/sessions |

- Discovered JSONL files: 548; analyzed: 548; malformed lines skipped: 0; sampling: none (all).
- Session time span: 2026-10-09T20:48:03.145Z → 2026-12-16T19:44:28.837Z (97,856.4 min); summed per-session wall time: 34,776.8 min.
- Sessions parsed: 548; with tests: 308; with edits: 302; with usage fields: 548; missing timestamps: 0.

## Key findings

| Metric | Value |
| --- | --- |
| Sessions with test commands | 308 / 548 (56.2%) |
| Executed test commands | 3,595 (full 682 / filtered 2,864 / unknown 49) |
| Test commands per session (with tests) | median 8, p90 25.3, max 116 |
| Test command duration | median 5.44 s, p90 42.24 s, max 20 min; focused median 4.31 s |
| Test commands before any edit / after edit same turn / later turn / after last edit | 297 / 46 / 3,252 / 773 (21.5% after last edit) |
| Edit→test cycles | total 1,403; sessions with ≥1 246; edits with following test 1,403 / 5,100 |
| Consecutive test commands without intervening edit | 2,073; max streak 63 |
| Turns containing test commands | 3,568 / 29,478 (12.1%) |
| Token share in test-command turns (input / output / total) | 5.8% / 6.1% / 13.9% |
| Bash share of session wall time; test share of session wall time | 6.8%; 3.4% |
| Background test commands (timing excluded) | 173 |
| Hook model: modeled runs / median focused duration / added wall time | 3,694 runs / 4.31 s / 265.3 min |
| Hook model: replaceable filtered tests / code edits without following test | 2,623 tests / 2,666 edits |
| Hook model: net wall if filtered tests replaced | -378.6 min |

## Test command mix and patterns

| Category | Commands | Share of executed test commands |
| --- | --- | --- |
| full | 682 | 19% |
| filtered | 2,864 | 79.7% |
| unknown | 49 | 1.4% |
| watch (not run count) | 69 | n/a |
| collect-only (not run count) | 15 | n/a |
| build-only (not run count) | 7 | n/a |

Sessions: full used=191, filtered used=286, both=173, only-full=18, only-filtered=92, unknown-only=4.

| Normalized pattern | Commands | Sessions | Categories |
| --- | --- | --- | --- |
| `node --test <selection>` | 1,679 | 142 | filtered:1679 |
| `jest <selection>` | 524 | 60 | filtered:524 |
| `npm test` | 370 | 103 | full:370 |
| `pytest <selection>` | 338 | 39 | filtered:338 |
| `cargo test <selection>` | 226 | 39 | filtered:226 |
| `cargo test` | 176 | 48 | full:176 |
| `npm run test:ci` | 100 | 31 | full:100 |
| `vitest run <selection>` | 55 | 10 | filtered:55 |
| `script <test-script>` | 49 | 29 | unknown:49 |
| `npm test -- <selection>` | 18 | 8 | filtered:18 |
| `vitest run` | 18 | 7 | full:18 |
| `npm run test:integration` | 15 | 5 | filtered:15 |
| `jest` | 11 | 4 | full:11 |
| `npm run test:shell-api` | 8 | 4 | filtered:8 |
| `pytest` | 6 | 1 | full:6 |
| `npm run test:ci <selection>` | 1 | 1 | filtered:1 |
| `pnpm test` | 1 | 1 | full:1 |

Repeated identical test commands: 78 sessions, 114 repeated command groups, 152 extra invocations (7.4% of test commands).

| Repeated normalized pattern | Occurrences | Sessions |
| --- | --- | --- |
| `node --test <selection>` | 1,669 | 132 |
| `jest <selection>` | 519 | 55 |
| `npm test` | 342 | 75 |
| `pytest <selection>` | 332 | 33 |
| `cargo test <selection>` | 224 | 37 |
| `cargo test` | 164 | 36 |
| `npm run test:ci` | 88 | 19 |
| `vitest run <selection>` | 52 | 7 |
| `script <test-script>` | 30 | 10 |
| `vitest run` | 15 | 4 |
| `npm run test:integration` | 14 | 4 |
| `npm test -- <selection>` | 14 | 4 |
| `jest` | 10 | 3 |
| `npm run test:shell-api` | 6 | 2 |
| `pytest` | 6 | 1 |

## When tests run relative to edits

| Timing category | Test commands | % of test commands |
| --- | --- | --- |
| before any edit | 297 | 8.3% |
| after edit, same assistant turn | 46 | 1.3% |
| after edit, later assistant turn (same user turn) | 3,049 | 84.8% |
| after edit, later user turn | 203 | 5.6% |
| after edit, any later assistant turn | 3,252 | 90.5% |
| after last edit (final verification) | 773 | 21.5% |

| Behavior label | Sessions | Share of all sessions |
| --- | --- | --- |
| no-tests | 240 | 43.8% |
| tests-without-edits | 62 | 11.3% |
| final-suite-only | 13 | 2.4% |
| test-early-and-iterative | 50 | 9.1% |
| test-early | 7 | 1.3% |
| iterative | 172 | 31.4% |
| single-edit-test-cycle | 4 | 0.7% |
| other | 0 | 0% |

Edit→test cycles per session: median 0, p90 7, max 47. Tests per edit distribution: 0=3697, 1=649, 2+=754. Time from last edit to test: median 16.75 s, p90 8 min, max 2,343.7 min (n=3,298).
Per-session test commands (sessions with tests): median 8, p90 25.3, max 116; per user turn with tests: median 6, p90 16, max 43.

Definitions: assistant turn = one assistant response message; user turn = messages between actual user prompts. Test commands before any edit include sessions with no edits; after-last-edit requires at least one edit.

## Cost, tokens and time

| Metric | Total | Test-command turns | Share |
| --- | --- | --- | --- |
| Assistant turns | 29,478 | 3,568 | 12.1% |
| Input tokens | 131,202,789 | 7,666,491 | 5.8% |
| Output tokens | 26,887,186 | 1,630,528 | 6.1% |
| Cache read tokens | 3,745,458,997 | 533,509,955 | 14.2% |
| Total tokens | 3,904,505,809 | 542,817,961 | 13.9% |
| Cost (USD, provider-recorded) | 143.4983 | 9.038 | 6.3% |
| Wall time (union) | 34,776.8 min | 1,177.7 min | 3.4% |

Bash turns: 17,568 (59.6% of assistant turns), token share 61.8%, bash wall union 2,376.7 min (6.8% of session wall); test share of bash wall 49.6%. Test command time sum 1,182.1 min, overlap/co-run 4.4 min.
Per test command: median duration 5.44 s, mean 20.74 s, total tokens 1,086,093.4, test-turn tokens 150,992.5, recorded cost $0.03992, test-turn cost $0.00251.

## Hook comparison modeling

| Modeled metric | Value |
| --- | --- |
| Sessions with code edits / with tests after code edits | 260 / 240 |
| Code edits / test-file code edits | 3,900 / 1,547 |
| Estimated hook runs (raw / capped) | 3,900 / 3,694 (cap 50/session, 10 capped sessions) |
| Observed median focused test duration | 4.31 s (n=2,789) |
| Observed median full test duration | 20.49 s (n=583) |
| Estimated added wall time (hook runs × median focused) | 265.3 min (22.5% of observed test wall, 0.8% of session wall) |
| Potentially replaceable filtered test commands | 2,623 (observed duration 643.9 min) |
| Net wall time if filtered tests replaced | -378.6 min |
| Full tests after code edits likely still needed | 600 |
| Code edits with no following test before next edit | 2,666 |
| Sessions where modeled hook runs exceed observed tests | 138 |

Assumptions:

- one hook run per code edit/write tool call (edit/write whose path has a source-code-like extension, including test files)
- hook runs capped at 50 per session
- each hook run takes the observed median filtered (focused) test-command duration from this dataset; no selection/cache savings, overlap or map-build overhead is included
- only edit/write-style tools are treated as edits; code embedded in codemode scripts or shell commands is not counted
- background bash test launches are counted as commands but have no measured execution duration
- a filtered test command after a code edit is treated as potentially replaceable by the edit-time hook; full-suite tests after edits are treated as likely still needed

### Hook overhead measured elsewhere

Source: `benchmarks/autotest/reports/perf-baseline.json` (mode full, iterations {"incremental":5,"warmQuery":7,"hookSteady":3}). Measured hook timings include the benchmark's own map/runner/parse/store phases on temp fixture repos.

| Repo | Steady edit hook p50 | Test-file edit hook p50 | Cold first edit |
| --- | --- | --- | --- |
| fastify | 273.3 ms | 127 ms | 289.2 ms |
| hono | 371.5 ms | 210.7 ms | 384.2 ms |
| vitest | 1.07 s | 254.9 ms | 1.11 s |
| self | 728.9 ms | 184.7 ms | 816.9 ms |

Median measured steady hook p50: 550.2 ms; median test-file hook p50: 197.7 ms. Sensitivity (applied to every modeled run): 33.9 min.

## Per-project breakdown

| Project | Harness | Sessions | With tests | Edits | Tests | Full | Filtered | Unknown | Test wall | Session wall | Test wall share | Tokens | Test-turn token share |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pi-code-intelligence | gentle-shell-gentle-agents | 117 | 56 | 1,071 | 731 | 118 | 609 | 4 | 353.8 min | 1,752.6 min | 20.2% | 728,399,742 | 18.4% |
| tengo | pi-gentle-agents | 85 | 44 | 545 | 385 | 104 | 280 | 1 | 59.2 min | 782.3 min | 7.6% | 235,414,317 | 15.4% |
| pi-code-intelligence | gentle-shell | 11 | 4 | 157 | 281 | 65 | 215 | 1 | 93.8 min | 10,996.2 min | 0.9% | 760,317,835 | 10.1% |
| pi-gentle-shell-api | gentle-shell-gentle-agents | 16 | 15 | 154 | 204 | 1 | 201 | 2 | 61.9 min | 302.7 min | 20.4% | 131,613,997 | 24.4% |
| feat-sentinel-rules-engine | pi-gentle-agents | 21 | 19 | 202 | 116 | 49 | 67 | 0 | 19.4 min | 134.1 min | 14.5% | 51,921,637 | 17.2% |
| product-v2 | pi-gentle-agents | 9 | 8 | 171 | 108 | 8 | 100 | 0 | 13.6 min | 82 min | 16.6% | 50,386,471 | 20.2% |
| sentinel | pi | 5 | 3 | 138 | 90 | 63 | 24 | 3 | 17.6 min | 1,791.5 min | 1% | 222,708,429 | 9.3% |
| tengo | pi | 7 | 4 | 240 | 87 | 38 | 48 | 1 | 17.2 min | 3,680.6 min | 0.5% | 316,896,871 | 6.2% |
| raguard | gentle-shell-gentle-agents | 12 | 7 | 139 | 80 | 0 | 80 | 0 | 30.5 min | 189.2 min | 16.1% | 45,320,910 | 16.4% |
| feat-audit-remediation | pi-gentle-agents | 13 | 12 | 153 | 79 | 21 | 58 | 0 | 19.3 min | 99.7 min | 19.4% | 58,145,674 | 12.3% |
| herdr-gentle-agents | pi | 2 | 1 | 138 | 79 | 0 | 74 | 5 | 17 min | 2,817.1 min | 0.6% | 175,873,332 | 10.2% |
| feat-worktree-hardening | pi-gentle-agents | 10 | 10 | 91 | 69 | 0 | 62 | 7 | 18 min | 125.1 min | 14.4% | 38,938,237 | 17.6% |
| raguard | pi-gentle-agents | 22 | 14 | 193 | 65 | 7 | 58 | 0 | 16.8 min | 72.9 min | 23.1% | 27,507,154 | 12.8% |
| feat-product-p1-adoptable | pi-gentle-agents | 7 | 7 | 183 | 57 | 18 | 39 | 0 | 8.6 min | 43.6 min | 19.7% | 36,164,662 | 13.4% |
| feat-operator-console | pi-gentle-agents | 12 | 11 | 81 | 53 | 3 | 50 | 0 | 26.1 min | 68.4 min | 38.1% | 13,919,408 | 16.9% |
| sentinel | pi-gentle-agents | 17 | 6 | 52 | 49 | 16 | 31 | 2 | 3.5 min | 61.6 min | 5.6% | 24,434,609 | 14.7% |
| chore-security-hardening | pi-gentle-agents | 10 | 6 | 75 | 45 | 4 | 41 | 0 | 61.4 min | 94.1 min | 65.2% | 15,993,096 | 17.7% |
| eventcommerce | pi | 1 | 1 | 45 | 45 | 15 | 30 | 0 | 10.4 min | 1,269.3 min | 0.8% | 124,216,392 | 7.5% |
| optimizations | pi-gentle-agents | 13 | 6 | 98 | 45 | 0 | 45 | 0 | 4.9 min | 115.7 min | 4.2% | 23,147,512 | 12.3% |
| herdr-gentle-agents | pi-gentle-agents | 16 | 13 | 44 | 44 | 0 | 39 | 5 | 20.4 min | 199 min | 10.2% | 50,653,478 | 10% |
| product-readiness | pi-gentle-agents | 2 | 2 | 49 | 44 | 5 | 39 | 0 | 9.8 min | 76.3 min | 12.8% | 35,221,446 | 22.8% |
| pi-workspaces | gentle-shell | 2 | 1 | 30 | 41 | 10 | 31 | 0 | 15.8 min | 677.5 min | 2.3% | 58,146,387 | 13.6% |
| eventcommerce | gentle-shell | 1 | 1 | 42 | 40 | 2 | 38 | 0 | 24.8 min | 63.6 min | 39% | 24,597,352 | 22.9% |
| feat-worktree-tools | pi-gentle-agents | 8 | 5 | 33 | 40 | 0 | 32 | 8 | 4.5 min | 46.2 min | 9.9% | 14,764,364 | 24.9% |
| e03 | gentle-shell-gentle-agents | 1 | 1 | 38 | 38 | 7 | 31 | 0 | 3 min | 24.6 min | 12.1% | 28,841,236 | 29.4% |
| eventcommerce | gentle-shell-gentle-agents | 6 | 3 | 72 | 38 | 4 | 34 | 0 | 6.3 min | 40.1 min | 15.7% | 15,483,438 | 15.6% |
| raguard | pi | 2 | 1 | 20 | 36 | 4 | 32 | 0 | 25.7 min | 946.2 min | 2.7% | 78,559,570 | 8% |
| e02 | gentle-shell-gentle-agents | 1 | 1 | 39 | 35 | 5 | 30 | 0 | 2.5 min | 28.8 min | 8.7% | 32,553,992 | 24.7% |
| e01 | gentle-shell-gentle-agents | 1 | 1 | 17 | 33 | 7 | 26 | 0 | 2.6 min | 24 min | 11% | 13,725,230 | 39.7% |
| feat-worktree-list-principal | pi-gentle-agents | 4 | 4 | 32 | 32 | 0 | 30 | 2 | 11.2 min | 36.2 min | 31% | 12,944,072 | 23.2% |
| fix-worktree-close-guards | pi-gentle-agents | 6 | 6 | 54 | 32 | 0 | 28 | 4 | 3.9 min | 71.5 min | 5.5% | 19,748,509 | 15.7% |
| o01 | gentle-shell-gentle-agents | 1 | 1 | 48 | 32 | 4 | 28 | 0 | 11.5 min | 44.5 min | 25.8% | 21,487,908 | 25.9% |
| a04 | gentle-shell-gentle-agents | 1 | 1 | 27 | 29 | 5 | 24 | 0 | 2.6 min | 37.5 min | 6.8% | 19,762,503 | 23.1% |
| odd-worktree | gentle-shell-gentle-agents | 10 | 4 | 24 | 25 | 0 | 25 | 0 | 38.8 min | 140.1 min | 27.7% | 20,256,826 | 8.9% |
| e04 | gentle-shell-gentle-agents | 1 | 1 | 32 | 23 | 8 | 15 | 0 | 2.8 min | 29.1 min | 9.5% | 19,657,119 | 21.3% |
| w02 | gentle-shell-gentle-agents | 1 | 1 | 31 | 23 | 8 | 15 | 0 | 16.2 min | 496.3 min | 3.3% | 14,471,536 | 22.1% |
| a01 | gentle-shell-gentle-agents | 1 | 1 | 28 | 22 | 5 | 17 | 0 | 1.9 min | 19.6 min | 9.8% | 18,371,524 | 24.4% |
| o06 | gentle-shell-gentle-agents | 1 | 1 | 16 | 22 | 4 | 18 | 0 | 3.1 min | 27.5 min | 11.3% | 16,211,123 | 27.4% |
| a02 | gentle-shell-gentle-agents | 1 | 1 | 7 | 21 | 3 | 18 | 0 | 2.3 min | 29.7 min | 7.8% | 17,670,550 | 23.3% |
| f06 | gentle-shell-gentle-agents | 1 | 1 | 17 | 21 | 6 | 15 | 0 | 60.5 min | 83.9 min | 72.1% | 8,392,342 | 29.7% |
| o05 | gentle-shell-gentle-agents | 1 | 1 | 14 | 21 | 6 | 15 | 0 | 2.4 min | 24.3 min | 9.8% | 9,343,893 | 32% |
| product-readiness-02-identity | pi-gentle-agents | 2 | 2 | 35 | 20 | 9 | 11 | 0 | 9.6 min | 21.9 min | 44% | 8,407,454 | 19.5% |
| w03 | gentle-shell-gentle-agents | 1 | 1 | 20 | 18 | 4 | 14 | 0 | 1.3 min | 24.3 min | 5.3% | 13,827,182 | 26.1% |
| e01b | gentle-shell-gentle-agents | 1 | 1 | 19 | 17 | 3 | 14 | 0 | 1.1 min | 13.7 min | 8.4% | 5,533,700 | 37.4% |
| o03 | gentle-shell-gentle-agents | 1 | 1 | 16 | 17 | 7 | 10 | 0 | 2.1 min | 21.4 min | 9.6% | 10,616,397 | 22.8% |
| b01 | gentle-shell-gentle-agents | 1 | 1 | 84 | 16 | 4 | 12 | 0 | 1.5 min | 38.7 min | 3.9% | 24,926,290 | 16.1% |
| o04 | gentle-shell-gentle-agents | 1 | 1 | 26 | 16 | 6 | 10 | 0 | 1.6 min | 15.5 min | 10.3% | 9,995,523 | 23.6% |
| raguard | gentle-shell | 1 | 1 | 19 | 16 | 1 | 15 | 0 | 6.5 min | 150.9 min | 4.3% | 21,740,413 | 9.5% |
| routing-fix | gentle-shell-gentle-agents | 1 | 1 | 14 | 15 | 2 | 13 | 0 | 1.4 min | 16.6 min | 8.4% | 9,278,390 | 20.7% |
| b04 | gentle-shell-gentle-agents | 1 | 1 | 10 | 14 | 2 | 12 | 0 | 4.3 min | 14 min | 30.3% | 3,900,147 | 24.6% |
| feat-packaging-split | pi-gentle-agents | 4 | 2 | 28 | 14 | 0 | 11 | 3 | 3.1 min | 20.5 min | 15.3% | 5,143,455 | 22.2% |
| spike05b | gentle-shell-gentle-agents | 1 | 1 | 26 | 13 | 2 | 11 | 0 | 2.8 min | 19.3 min | 14.7% | 13,473,910 | 13.5% |
| p03 | gentle-shell-gentle-agents | 1 | 1 | 15 | 12 | 2 | 10 | 0 | 47.44 s | 12.7 min | 6.2% | 6,482,245 | 25.5% |
| pi-gentle-shell-api | gentle-shell | 1 | 1 | 17 | 11 | 3 | 8 | 0 | 5.8 min | 661.8 min | 0.9% | 22,134,798 | 7.3% |
| a03 | gentle-shell-gentle-agents | 1 | 1 | 12 | 9 | 2 | 7 | 0 | 4.4 min | 15.3 min | 28.4% | 4,257,439 | 20.6% |
| feat-product-p3-integrable | pi-gentle-agents | 3 | 2 | 29 | 9 | 2 | 6 | 1 | 1.5 min | 15.7 min | 9.7% | 6,082,720 | 10% |
| feat-product-p0-installable | pi-gentle-agents | 3 | 2 | 16 | 8 | 7 | 1 | 0 | 1.4 min | 8.1 min | 16.7% | 1,730,795 | 13.7% |
| product-readiness-03-distribution | pi-gentle-agents | 1 | 1 | 8 | 6 | 3 | 3 | 0 | 2.6 min | 4.5 min | 57.3% | 824,001 | 31.4% |
| odd-worktree | gentle-shell | 1 | 1 | 9 | 4 | 0 | 4 | 0 | 7.71 s | 263.5 min | 0% | 8,538,836 | 15.7% |
| <other> | pi | 27 | 0 | 48 | 0 | 0 | 0 | 0 | 0 ms | 5,650.1 min | 0% | 75,699,377 | 0% |
| <other> | pi-gentle-agents | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 0 ms | 38.7 min | 0% | 6,147,564 | 0% |
| <other> | gentle-shell | 8 | 0 | 8 | 0 | 0 | 0 | 0 | 0 ms | 88.8 min | 0% | 11,210,811 | 0% |
| <other> | gentle-shell-gentle-agents | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 ms | 5.7 min | 0% | 434,279 | 0% |
| <tmp> | gentle-shell | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 ms | 1.74 s | 0% | 10,090 | 0% |
| eventcommerce | pi-gentle-agents | 5 | 0 | 0 | 0 | 0 | 0 | 0 | 0 ms | 3.2 min | 0% | 1,608,795 | 0% |
| feat-product-p2-trustworthy | pi-gentle-agents | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 ms | 1.7 min | 0% | 275,692 | 0% |
| pi-code-intelligence | pi | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 ms | 4.3 min | 0% | 0 | n/a |
| upstream | gentle-shell | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 ms | 39.98 s | 0% | 40,823 | 0% |

## Per-session breakdown (sessions with tests)

Session ids are anonymized short hashes; full per-session metrics are in the JSON report.

| Session | Harness | Project | Wall | Turns | Tool calls | Bash | Edits | Tests | Full | Filtered | Unknown | Test wall | Behavior | Hook runs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 5967b864c5 | gentle-shell | pi-code-intelligence | 4,586 min | 1,004 | 934 | 641 | 86 | 116 | 11 | 104 | 1 | 50.6 min | iterative | 47 |
| 77b7db7030 | gentle-shell | pi-code-intelligence | 4,306.4 min | 876 | 777 | 560 | 18 | 104 | 28 | 76 | 0 | 26.3 min | test-early-and-iterative | 12 |
| a9d8ebb6a9 | pi | herdr-gentle-agents | 2,800.9 min | 731 | 889 | 421 | 137 | 79 | 0 | 74 | 5 | 17 min | iterative | 50 |
| 10e376945a | gentle-shell-gentle-agents | pi-code-intelligence | 75.3 min | 279 | 307 | 268 | 24 | 71 | 8 | 63 | 0 | 21.6 min | iterative | 22 |
| 00b466169b | pi | sentinel | 1,654 min | 722 | 934 | 404 | 100 | 69 | 51 | 18 | 0 | 17.3 min | iterative | 12 |
| 1c55bf94c8 | gentle-shell-gentle-agents | pi-code-intelligence | 67.7 min | 261 | 287 | 229 | 36 | 54 | 9 | 44 | 1 | 8.2 min | iterative | 32 |
| fc6f41e74a | pi | tengo | 2,480.8 min | 715 | 1,025 | 328 | 165 | 51 | 20 | 30 | 1 | 10.8 min | iterative | 31 |
| 586c2d2d37 | gentle-shell-gentle-agents | pi-code-intelligence | 53 min | 241 | 260 | 210 | 38 | 48 | 10 | 38 | 0 | 13.5 min | iterative | 31 |
| b3242302f1 | pi | eventcommerce | 1,269.3 min | 575 | 648 | 292 | 45 | 45 | 15 | 30 | 0 | 10.4 min | iterative | 16 |
| 8020c24ced | pi-gentle-agents | tengo | 93.5 min | 153 | 151 | 66 | 65 | 43 | 14 | 29 | 0 | 9.7 min | iterative | 50 |
| 3638eeb385 | pi-gentle-agents | tengo | 58.4 min | 132 | 160 | 83 | 33 | 43 | 4 | 39 | 0 | 4.5 min | iterative | 27 |
| 85cd46f9de | gentle-shell-gentle-agents | pi-code-intelligence | 37.4 min | 190 | 211 | 179 | 25 | 43 | 6 | 37 | 0 | 12.1 min | iterative | 24 |
| 6c7e311f0a | gentle-shell-gentle-agents | pi-code-intelligence | 22.5 min | 175 | 202 | 130 | 30 | 43 | 5 | 38 | 0 | 6.1 min | iterative | 27 |
| d522367a16 | gentle-shell | pi-workspaces | 676.6 min | 321 | 332 | 237 | 30 | 41 | 10 | 31 | 0 | 15.8 min | iterative | 29 |
| ea20eb270a | gentle-shell | pi-code-intelligence | 1,196.1 min | 475 | 423 | 291 | 5 | 40 | 23 | 17 | 0 | 15.2 min | test-early-and-iterative | 1 |
| 68b3a70fe8 | gentle-shell | eventcommerce | 63.6 min | 170 | 211 | 120 | 42 | 40 | 2 | 38 | 0 | 24.8 min | iterative | 36 |
| 7db397b5f1 | pi-gentle-agents | product-v2 | 19.9 min | 102 | 110 | 76 | 19 | 40 | 0 | 40 | 0 | 3.5 min | iterative | 18 |
| 0eaf929822 | pi-gentle-agents | product-readiness | 58.4 min | 181 | 194 | 124 | 49 | 39 | 4 | 35 | 0 | 7.6 min | iterative | 45 |
| b00fbda75b | gentle-shell-gentle-agents | e03 | 24.6 min | 164 | 195 | 115 | 38 | 38 | 7 | 31 | 0 | 3 min | iterative | 38 |
| ee3b2e316b | pi-gentle-agents | tengo | 16 min | 131 | 148 | 55 | 63 | 37 | 0 | 37 | 0 | 2.2 min | iterative | 50 |
| e53ed82422 | pi | raguard | 945.6 min | 424 | 413 | 288 | 20 | 36 | 4 | 32 | 0 | 25.7 min | iterative | 9 |
| 68155379f4 | gentle-shell-gentle-agents | e02 | 28.8 min | 180 | 189 | 137 | 39 | 35 | 5 | 30 | 0 | 2.5 min | iterative | 39 |
| ae84c904a5 | gentle-shell-gentle-agents | e01 | 24 min | 103 | 119 | 79 | 17 | 33 | 7 | 26 | 0 | 2.6 min | test-early-and-iterative | 17 |
| 6808a97ce8 | gentle-shell-gentle-agents | o01 | 44.5 min | 140 | 175 | 104 | 48 | 32 | 4 | 28 | 0 | 11.5 min | test-early-and-iterative | 44 |
| 01d1323be5 | pi-gentle-agents | tengo | 26.5 min | 96 | 106 | 56 | 24 | 30 | 4 | 26 | 0 | 3.8 min | test-early-and-iterative | 24 |
| 4edb1b443d | gentle-shell-gentle-agents | a04 | 37.5 min | 146 | 173 | 136 | 27 | 29 | 5 | 24 | 0 | 2.6 min | iterative | 27 |
| 882e7bef7a | gentle-shell-gentle-agents | pi-code-intelligence | 38.8 min | 146 | 168 | 132 | 28 | 28 | 4 | 24 | 0 | 17.1 min | test-early-and-iterative | 28 |
| f9f32a32c9 | gentle-shell-gentle-agents | pi-gentle-shell-api | 22 min | 80 | 88 | 49 | 16 | 28 | 0 | 28 | 0 | 6 min | test-early-and-iterative | 16 |
| f27d015a0c | gentle-shell-gentle-agents | pi-code-intelligence | 45.4 min | 76 | 92 | 82 | 5 | 26 | 0 | 25 | 1 | 23.8 min | test-early-and-iterative | 5 |
| ee5c86d911 | gentle-shell-gentle-agents | pi-code-intelligence | 41.1 min | 109 | 124 | 88 | 25 | 26 | 5 | 21 | 0 | 22 min | iterative | 22 |
| 73ebd46d8f | gentle-shell-gentle-agents | pi-gentle-shell-api | 25 min | 109 | 123 | 113 | 5 | 26 | 0 | 26 | 0 | 3.6 min | test-early-and-iterative | 5 |
| 1ab757e817 | gentle-shell-gentle-agents | pi-code-intelligence | 30.1 min | 104 | 122 | 83 | 26 | 25 | 3 | 22 | 0 | 14.9 min | iterative | 19 |
| 5be22c9ea9 | gentle-shell-gentle-agents | w02 | 496.3 min | 122 | 142 | 91 | 31 | 23 | 8 | 15 | 0 | 16.2 min | iterative | 28 |
| 71626f7cd1 | gentle-shell-gentle-agents | e04 | 29.1 min | 130 | 159 | 121 | 32 | 23 | 8 | 15 | 0 | 2.8 min | test-early-and-iterative | 32 |
| 15ecac0f71 | gentle-shell-gentle-agents | o06 | 27.5 min | 107 | 126 | 82 | 16 | 22 | 4 | 18 | 0 | 3.1 min | iterative | 15 |
| 43ebbc4ac9 | gentle-shell-gentle-agents | a01 | 19.6 min | 122 | 136 | 74 | 28 | 22 | 5 | 17 | 0 | 1.9 min | iterative | 28 |
| 4d66b034c5 | gentle-shell | pi-code-intelligence | 815.1 min | 369 | 441 | 158 | 48 | 21 | 3 | 18 | 0 | 1.8 min | iterative | 12 |
| 9d9eb10083 | gentle-shell-gentle-agents | f06 | 83.9 min | 84 | 97 | 78 | 17 | 21 | 6 | 15 | 0 | 60.5 min | iterative | 17 |
| 7000c8a141 | gentle-shell-gentle-agents | pi-code-intelligence | 42.3 min | 96 | 184 | 87 | 87 | 21 | 5 | 16 | 0 | 22.7 min | test-early-and-iterative | 50 |
| 2c97a2405f | gentle-shell-gentle-agents | a02 | 29.7 min | 112 | 132 | 99 | 7 | 21 | 3 | 18 | 0 | 2.3 min | iterative | 7 |
| 1fa3ecbe9e | gentle-shell-gentle-agents | o05 | 24.3 min | 78 | 76 | 43 | 14 | 21 | 6 | 15 | 0 | 2.4 min | iterative | 14 |
| db027c5858 | pi-gentle-agents | chore-security-hardening | 26.6 min | 118 | 148 | 58 | 57 | 20 | 0 | 20 | 0 | 14.4 min | iterative | 50 |
| 6890851a82 | pi-gentle-agents | tengo | 9.6 min | 48 | 56 | 29 | 11 | 20 | 4 | 16 | 0 | 2.4 min | test-early-and-iterative | 11 |
| ae59fdcf12 | gentle-shell-gentle-agents | pi-gentle-shell-api | 30.9 min | 91 | 119 | 76 | 15 | 19 | 0 | 19 | 0 | 11.5 min | iterative | 15 |
| 4c93585c7b | gentle-shell-gentle-agents | pi-gentle-shell-api | 22.8 min | 80 | 94 | 65 | 16 | 19 | 0 | 19 | 0 | 1.6 min | iterative | 16 |
| fcf7b1e9f0 | pi | sentinel | 92 min | 228 | 259 | 137 | 26 | 18 | 12 | 6 | 0 | 16.71 s | iterative | 11 |
| 5a9621affd | gentle-shell-gentle-agents | pi-gentle-shell-api | 30.9 min | 92 | 115 | 79 | 10 | 18 | 0 | 16 | 2 | 3.3 min | iterative | 10 |
| 31740e40bf | gentle-shell-gentle-agents | w03 | 24.3 min | 91 | 106 | 83 | 20 | 18 | 4 | 14 | 0 | 1.3 min | iterative | 20 |
| 6958d39d74 | pi-gentle-agents | feat-sentinel-rules-engine | 9.7 min | 81 | 107 | 46 | 28 | 18 | 4 | 14 | 0 | 1.8 min | iterative | 25 |
| 7e506813c2 | gentle-shell-gentle-agents | pi-code-intelligence | 24.2 min | 179 | 185 | 125 | 34 | 17 | 4 | 13 | 0 | 3.1 min | test-early-and-iterative | 32 |
| e4376e593b | gentle-shell-gentle-agents | o03 | 21.4 min | 86 | 95 | 72 | 16 | 17 | 7 | 10 | 0 | 2.1 min | iterative | 16 |
| 9acb5542cb | gentle-shell-gentle-agents | raguard | 19.4 min | 78 | 100 | 75 | 20 | 17 | 0 | 17 | 0 | 6 min | iterative | 16 |
| 110919bcc3 | gentle-shell-gentle-agents | raguard | 17.5 min | 92 | 122 | 52 | 31 | 17 | 0 | 17 | 0 | 4.6 min | test-early-and-iterative | 31 |
| 4d2f584561 | gentle-shell-gentle-agents | e01b | 13.7 min | 59 | 89 | 58 | 19 | 17 | 3 | 14 | 0 | 1.1 min | iterative | 14 |
| fd5a1fd01a | gentle-shell-gentle-agents | eventcommerce | 9.8 min | 65 | 75 | 57 | 16 | 17 | 4 | 13 | 0 | 1.3 min | iterative | 14 |
| 724e900ac0 | pi-gentle-agents | product-v2 | 9.4 min | 64 | 74 | 40 | 16 | 17 | 0 | 17 | 0 | 1.6 min | iterative | 15 |
| 633f6a577e | pi-gentle-agents | feat-product-p1-adoptable | 6.7 min | 63 | 72 | 32 | 24 | 17 | 4 | 13 | 0 | 1 min | iterative | 23 |
| d54a000d32 | gentle-shell | raguard | 150.9 min | 170 | 177 | 101 | 19 | 16 | 1 | 15 | 0 | 6.5 min | iterative | 11 |
| f68c85732a | gentle-shell-gentle-agents | b01 | 38.7 min | 144 | 202 | 96 | 84 | 16 | 4 | 12 | 0 | 1.5 min | iterative | 50 |
| 18d797b3f2 | gentle-shell-gentle-agents | o04 | 15.5 min | 81 | 103 | 74 | 26 | 16 | 6 | 10 | 0 | 1.6 min | iterative | 25 |
| 59482a4851 | gentle-shell-gentle-agents | pi-code-intelligence | 13.7 min | 118 | 117 | 88 | 17 | 16 | 3 | 13 | 0 | 3 min | iterative | 17 |
| 33d1be31cf | pi-gentle-agents | feat-worktree-hardening | 11.1 min | 70 | 75 | 40 | 17 | 16 | 0 | 11 | 5 | 2.2 min | test-early-and-iterative | 11 |
| 97ac55cbd0 | pi-gentle-agents | feat-worktree-hardening | 8.3 min | 63 | 71 | 28 | 26 | 16 | 0 | 16 | 0 | 2.3 min | test-early-and-iterative | 18 |
| dfefd509ac | gentle-shell-gentle-agents | pi-code-intelligence | 45.1 min | 106 | 100 | 62 | 26 | 15 | 1 | 14 | 0 | 20.9 min | iterative | 19 |
| d8ceb62cd8 | gentle-shell-gentle-agents | pi-gentle-shell-api | 25.7 min | 88 | 96 | 70 | 12 | 15 | 0 | 15 | 0 | 8.5 min | iterative | 12 |
| b3b5f6907f | gentle-shell-gentle-agents | pi-gentle-shell-api | 25.1 min | 97 | 121 | 114 | 5 | 15 | 0 | 15 | 0 | 4.2 min | iterative | 5 |
| 17be418731 | gentle-shell-gentle-agents | routing-fix | 16.6 min | 89 | 109 | 68 | 14 | 15 | 2 | 13 | 0 | 1.4 min | iterative | 13 |
| d02fd29c84 | pi-gentle-agents | herdr-gentle-agents | 15.7 min | 77 | 81 | 47 | 25 | 15 | 0 | 13 | 2 | 3.6 min | test-early-and-iterative | 19 |
| 5b863a5c74 | gentle-shell-gentle-agents | pi-code-intelligence | 15.2 min | 65 | 97 | 47 | 28 | 15 | 2 | 13 | 0 | 1.7 min | iterative | 27 |
| a5e5889409 | pi-gentle-agents | tengo | 10 min | 53 | 66 | 28 | 21 | 15 | 2 | 13 | 0 | 1.9 min | iterative | 21 |
| 1b9fb1c217 | pi-gentle-agents | feat-sentinel-rules-engine | 8 min | 66 | 90 | 29 | 41 | 15 | 8 | 7 | 0 | 1.7 min | iterative | 41 |
| 261299c5bf | pi-gentle-agents | feat-sentinel-rules-engine | 6.8 min | 63 | 71 | 49 | 9 | 15 | 5 | 10 | 0 | 2.1 min | iterative | 9 |
| a48f1aecd5 | pi | tengo | 76.7 min | 228 | 251 | 99 | 22 | 14 | 7 | 7 | 0 | 2.6 min | test-early-and-iterative | 4 |
| b882802a7d | gentle-shell-gentle-agents | pi-code-intelligence | 20.4 min | 81 | 98 | 69 | 17 | 14 | 3 | 11 | 0 | 7.8 min | iterative | 14 |
| d1786ef9f1 | gentle-shell-gentle-agents | pi-gentle-shell-api | 19.1 min | 61 | 104 | 66 | 22 | 14 | 0 | 14 | 0 | 5 min | test-early-and-iterative | 12 |
| b5fdccbe9c | gentle-shell-gentle-agents | b04 | 14 min | 59 | 77 | 56 | 10 | 14 | 2 | 12 | 0 | 4.3 min | test-early-and-iterative | 3 |
| c9704a58fc | pi-gentle-agents | sentinel | 9.3 min | 58 | 60 | 33 | 19 | 14 | 3 | 11 | 0 | 25.12 s | test-early-and-iterative | 19 |
| f1d676daf2 | pi-gentle-agents | sentinel | 7.7 min | 75 | 78 | 40 | 20 | 14 | 3 | 11 | 0 | 33.15 s | test-early-and-iterative | 20 |
| 52df919450 | pi-gentle-agents | feat-audit-remediation | 7.4 min | 79 | 90 | 48 | 20 | 14 | 2 | 12 | 0 | 1.2 min | iterative | 19 |
| f8555ba66e | pi-gentle-agents | tengo | 7.2 min | 62 | 70 | 43 | 17 | 14 | 4 | 10 | 0 | 1.6 min | iterative | 16 |
| 4f9be126a4 | gentle-shell-gentle-agents | pi-code-intelligence | 26.7 min | 51 | 61 | 44 | 12 | 13 | 1 | 11 | 1 | 1.2 min | test-early-and-iterative | 12 |
| d7ee2624c5 | gentle-shell-gentle-agents | spike05b | 19.3 min | 118 | 147 | 119 | 26 | 13 | 2 | 11 | 0 | 2.8 min | iterative | 24 |
| 224a69bcff | pi-gentle-agents | optimizations | 12 min | 41 | 42 | 34 | 5 | 13 | 0 | 13 | 0 | 2.2 min | test-early-and-iterative | 5 |
| 8fa801dd8f | pi-gentle-agents | feat-worktree-list-principal | 9.9 min | 48 | 56 | 20 | 15 | 13 | 0 | 12 | 1 | 5.5 min | test-early-and-iterative | 11 |
| ae9b670025 | pi-gentle-agents | optimizations | 9.7 min | 50 | 54 | 24 | 15 | 13 | 0 | 13 | 0 | 1.6 min | test-early-and-iterative | 15 |
| e2d776903a | pi | tengo | 995.8 min | 290 | 267 | 121 | 27 | 12 | 4 | 8 | 0 | 3 min | iterative | 6 |
| dc92454e83 | pi-gentle-agents | chore-security-hardening | 36.7 min | 44 | 48 | 26 | 12 | 12 | 0 | 12 | 0 | 33.8 min | iterative | 12 |
| 59001fb185 | gentle-shell-gentle-agents | p03 | 12.7 min | 61 | 81 | 51 | 15 | 12 | 2 | 10 | 0 | 47.44 s | iterative | 15 |
| 5975e87753 | pi-gentle-agents | feat-worktree-tools | 9.8 min | 40 | 45 | 27 | 6 | 12 | 0 | 11 | 1 | 1.3 min | iterative | 6 |
| 170c8c1592 | gentle-shell-gentle-agents | pi-code-intelligence | 9.7 min | 61 | 76 | 54 | 12 | 12 | 3 | 9 | 0 | 1.9 min | iterative | 11 |
| 4f51ea8f98 | gentle-shell-gentle-agents | raguard | 9.2 min | 64 | 84 | 45 | 27 | 12 | 0 | 12 | 0 | 2.8 min | iterative | 27 |
| 44c8dfbc53 | gentle-shell-gentle-agents | eventcommerce | 8.1 min | 42 | 60 | 48 | 12 | 12 | 0 | 12 | 0 | 2.3 min | test-early-and-iterative | 12 |
| 15f013145b | pi-gentle-agents | tengo | 6 min | 37 | 45 | 26 | 7 | 12 | 6 | 6 | 0 | 2.5 min | iterative | 7 |
| 43e6371261 | pi-gentle-agents | product-v2 | 5.5 min | 26 | 29 | 16 | 3 | 12 | 7 | 5 | 0 | 3.6 min | test-early | 3 |
| d9c13e20f4 | pi-gentle-agents | feat-worktree-tools | 5 min | 33 | 37 | 15 | 7 | 12 | 0 | 8 | 4 | 2 min | iterative | 7 |
| 14873be60f | gentle-shell | pi-gentle-shell-api | 661.8 min | 145 | 161 | 81 | 17 | 11 | 3 | 8 | 0 | 5.8 min | test-early-and-iterative | 11 |
| 77fbb3475c | gentle-shell-gentle-agents | pi-code-intelligence | 48.4 min | 71 | 242 | 64 | 135 | 11 | 2 | 9 | 0 | 2.9 min | iterative | 50 |
| 1e39462c90 | gentle-shell-gentle-agents | pi-code-intelligence | 45.1 min | 78 | 86 | 50 | 21 | 11 | 3 | 8 | 0 | 20.6 min | test-early-and-iterative | 21 |
| 730faafd57 | gentle-shell-gentle-agents | pi-gentle-shell-api | 26 min | 82 | 105 | 85 | 5 | 11 | 0 | 11 | 0 | 6 min | iterative | 5 |
| 6a50810522 | gentle-shell-gentle-agents | pi-code-intelligence | 24.2 min | 58 | 132 | 70 | 47 | 11 | 2 | 9 | 0 | 2.9 min | iterative | 38 |
| c03d042b2c | pi-gentle-agents | tengo | 20.4 min | 166 | 178 | 66 | 67 | 11 | 2 | 9 | 0 | 1.8 min | iterative | 50 |
| dbc686059f | gentle-shell-gentle-agents | pi-gentle-shell-api | 17.6 min | 64 | 90 | 75 | 8 | 11 | 0 | 11 | 0 | 2.7 min | iterative | 8 |
| babc4eb1cb | gentle-shell-gentle-agents | pi-code-intelligence | 16.4 min | 36 | 82 | 40 | 13 | 11 | 1 | 10 | 0 | 3.5 min | iterative | 12 |
| b45c48c9d8 | gentle-shell-gentle-agents | pi-code-intelligence | 12.3 min | 46 | 56 | 35 | 8 | 11 | 0 | 11 | 0 | 3.5 min | iterative | 8 |
| 317dfcba79 | pi-gentle-agents | product-readiness-02-identity | 12.2 min | 70 | 90 | 31 | 26 | 11 | 5 | 6 | 0 | 4.3 min | iterative | 21 |
| a2483252e6 | gentle-shell-gentle-agents | raguard | 11.8 min | 41 | 50 | 38 | 2 | 11 | 0 | 11 | 0 | 7.7 min | test-early-and-iterative | 2 |
| 45abaef09f | gentle-shell-gentle-agents | pi-code-intelligence | 11.4 min | 45 | 83 | 68 | 0 | 11 | 1 | 10 | 0 | 1.5 min | tests-without-edits | 0 |
| bb11b10219 | pi-gentle-agents | fix-worktree-close-guards | 7.4 min | 56 | 57 | 19 | 22 | 11 | 0 | 9 | 2 | 1.7 min | test-early-and-iterative | 18 |
| aa5a30e900 | pi-gentle-agents | tengo | 6.9 min | 47 | 49 | 23 | 10 | 11 | 3 | 8 | 0 | 2.4 min | iterative | 10 |
| 97a1afe166 | pi-gentle-agents | feat-worktree-list-principal | 6.9 min | 34 | 41 | 11 | 8 | 11 | 0 | 10 | 1 | 3 min | test-early-and-iterative | 6 |
| 85440b274d | pi-gentle-agents | raguard | 3.5 min | 55 | 59 | 32 | 19 | 11 | 0 | 11 | 0 | 1.3 min | iterative | 15 |
| fbb90a7199 | pi | tengo | 102.7 min | 215 | 247 | 140 | 21 | 10 | 7 | 3 | 0 | 49.64 s | iterative | 11 |
| 4b39376fa7 | gentle-shell-gentle-agents | pi-code-intelligence | 24 min | 57 | 138 | 83 | 10 | 10 | 2 | 8 | 0 | 2 min | iterative | 10 |
| 6cee6c1b2d | gentle-shell-gentle-agents | pi-code-intelligence | 23.3 min | 71 | 85 | 61 | 19 | 10 | 1 | 9 | 0 | 6.8 min | iterative | 18 |
| 087d705cde | pi-gentle-agents | product-v2 | 9.7 min | 74 | 83 | 26 | 26 | 10 | 0 | 10 | 0 | 1.2 min | test-early-and-iterative | 26 |
| 356d29ffb6 | pi-gentle-agents | sentinel | 8.1 min | 43 | 55 | 25 | 10 | 10 | 6 | 4 | 0 | 1.4 min | test-early-and-iterative | 5 |
| c9113e581f | pi-gentle-agents | feat-audit-remediation | 7.7 min | 60 | 63 | 29 | 16 | 10 | 2 | 8 | 0 | 1.5 min | test-early-and-iterative | 16 |
| a3b74479ef | pi-gentle-agents | tengo | 4.9 min | 29 | 36 | 19 | 5 | 10 | 6 | 4 | 0 | 1.6 min | test-early | 5 |
| 2f5653bd83 | pi-gentle-agents | feat-audit-remediation | 4.8 min | 57 | 59 | 42 | 10 | 10 | 1 | 9 | 0 | 28.58 s | test-early-and-iterative | 9 |
| fdcfec7093 | pi-gentle-agents | feat-operator-console | 4.2 min | 32 | 37 | 17 | 7 | 10 | 0 | 10 | 0 | 2.7 min | iterative | 7 |

Showing top 120 of 308 sessions with tests by test-command count; complete list in JSON.

## Limitations

- Sample coverage: 548 of 548 discovered JSONL session files analyzed across pi(primary,45), pi-gentle-agents(subagent,291), gentle-shell(primary,27), gentle-shell-gentle-agents(subagent,185); sampling=none (all discovered files).
- Roots scanned are limited to explicit local session directories (Pi sessions, Pi gentle-agents sessions, gentle-shell agent sessions, gentle-shell gentle-agents sessions). Desktop/credential/unrelated locations are not read; SQLite/other-format stores and ~/.gentle-shell/tower/*.json sessions are not included. Logs may be live and change during the snapshot.
- Primary and subagent transcripts are analyzed as independent session files. Orchestrator sessions record subagent_run calls rather than the worker's bash commands, so subagent files add the worker activity; aggregate totals combine both layers and per-harness breakdown separates them.
- No session prompts, tool output, raw commands or user paths are emitted; only aggregate numbers, normalized runner patterns and sanitized project/session labels. Repeated-command detection uses in-memory hashes.
- Test-command detection is heuristic and conservative: direct runner classification reuses lib/autotest/bash-command.ts; shell chains are split on operators and common wrappers (env/timeout/cd/npx/pnpm/yarn/npm exec) are unwrapped; package scripts, Make targets and custom scripts are classified as full/filtered/unknown by naming conventions. Tests invoked inside codemode JavaScript or non-bash tools are not inspected; watch/collect-only/build-only commands are reported separately and excluded from executed test-run counts.
- Timing: tool duration uses toolResult durationMs, explicit tool_execution_* events when present, or call-to-result timestamp deltas; session wall time is first-to-last valid event timestamp per session. Parallel/co-running test commands are unioned for wall time and summed separately for command time (overlap reported). Missing timestamps or durations are excluded from those aggregates.
- Data gaps in this snapshot: 0 sessions missing first/last timestamps, 0 assistant messages without usage/token fields, 175 test commands without measured duration, 173 background test commands counted without true execution time, 1281 codemode calls not inspected, 0 malformed JSONL lines skipped.
- Token/cost shares use recorded assistant-message usage fields only (input/output/cacheRead/cacheWrite/totalTokens and provider cost if present); turns are assistant response messages. Test-command turns are messages that issue at least one executed test command, so their tokens include all tool calls and reasoning in that message; messages missing usage are excluded from sums.
- Time between last edit and test is wall-clock delta between the edit tool-call timestamp and the test tool-call timestamp, so it includes model latency, user think time and any intervening non-edit tools, not just active editing time.
- Hook model is an estimate, not a measurement: one hook run per edit/write to a source-code-like extension (including test files), capped at 50 runs per session, each costing the observed median filtered test-command duration, with no hook selection/caching/map overhead. It does not model whether a hook result would have changed the agent's next action or replaced an agent command; replaceable counts treat filtered tests after code edits as potentially covered and full-suite trailing tests as still needed. Perf baseline hook timings, when present, come from a separate benchmark on temp fixture repos and are shown only as an external reference.
- Project labels are derived from session cwd basenames (worktree directories grouped to their parent repo); generic home/dev/worktree roots become <other>, missing cwd becomes <unknown>, and session ids are short hashes. Sessions with missing cwd still contribute to totals.
