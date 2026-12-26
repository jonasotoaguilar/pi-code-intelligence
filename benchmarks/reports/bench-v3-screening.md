# Bench V3 — first live screening (stage B): A vs S

Screening only. Numbers are **1 repetition per arm per task** and are not a
promotion result, a confirmation result, or a non-inferiority verdict (S32/S34:
confirmation needs ≥3 repetitions; inconclusive is mandatory below that).

## Run configuration

| Field | Value |
|---|---|
| Date/time (UTC) | 2026-12-26, workflow aggregate 14:35:04Z, tooling aggregate 14:36:07Z |
| Model | `opencode-go/deepseek-v4.1-flash` |
| Provider / thinking | `opencode-go` / `high` (historical control, S18) |
| Pi version (`hostVersion` in aggregates) | 1.10.0 |
| Package commit | `b5ca55cc355df56482164c7273ae1554c15669bc92bc0d41680feba95f494908` |
| Arms | `A` = vanilla Pi (native-pi); `S` = current plugin, HEAD shipped defaults (product-search) |
| Repetitions | 1 (paired, counterbalanced order, seed 20261212) |
| Suites / cells | `workflow` 4 tasks × 2 arms = 8 cells; `tooling` 3 tasks × 2 arms = 6 cells; total 14 cells |
| Caps per suite run | `--max-attempts 21`, `--budget-usd 0.50` |
| Spend (provider-reported `costUsd`, summed over all cells) | **$0.037223** of the $1.00 task cap (workflow $0.027975, tooling $0.009247) |
| Outcome | Both suites `stopped: completed`, exit 0; no budget stop, no provider error, no inactivity timeout |

Dry-run cell counts were confirmed before spending: workflow printed
`4 tasks x 2 arms = 8 cells`, tooling printed `3 tasks x 2 arms = 6 cells`
(7 tasks × 2 arms × 1 rep = 14). Raw output was kept (`--keep-raw`) under
`$TMPDIR/bench-v3-screening/{workflow,tooling}`; this report is built from the
cell JSONs (excluding raw) and each suite's `report.json`/`aggregate.json`.

## Per-arm results (7 cells per arm, both suites combined)

| Metric | A (vanilla Pi) | S (current plugin) |
|---|---:|---:|
| Verified passes / cells | 7 / 7 | 7 / 7 |
| Turns (total) | 38 | 36 |
| Input tokens (uncached) | 76,933 | 85,906 |
| Cache-read tokens | 292,864 | 309,760 |
| Cache-write tokens | 0 (reported) | 0 (reported) |
| Output tokens | 8,388 | 9,927 |
| Reasoning tokens (reported) | 2,796 | 4,439 |
| Total tokens (input+cacheR+cacheW+output) | 378,185 | 405,593 |
| Cost (`costUsd`, session-total) | $0.017451 | $0.019771 |
| Cost per verified success | $0.002493 | $0.002824 |
| Wall time (sum, ms) | 103,943 | 135,541 |
| `contextGrowth` first→last prompt tokens | ~3.79k–3.89k → per-task below | ~6.33k–6.44k → per-task below |
| `repeatedResultCount` | 0 (all cells) | 0 (all cells) |
| Search calls / discovery calls / bash-discovery calls | 0 / 25 / 25 | 1 / 21 / 19 |
| Search share of discovery | 0 | 0.048 (1 of 21; only `workflow-hono-middleware-split`) |
| Shell segments | 244 | 193 |
| Shell mutation calls | 1 | 3 |
| Shell opaque calls | 4 | 5 |
| `preMutation` present | 6 of 7 cells | 7 of 7 cells |

Notes on the table:

- First-prompt context is systematically ~2.5k tokens larger under S
  (6.3k–6.4k vs 3.8k–3.9k in every pair) — the standing prefix is visible in
  `contextGrowth.firstPromptTokens` before any tool runs.
- `cacheWrite` is reported as 0 by the host in all 14 cells; that is a
  reported value, not an imputed unknown.
- Reasoning is reported separately from output in `usage.reasoning` and is
  not double-counted (totals above exclude it; e.g. workflow A reasoning
  2,563 + tooling A 233 = 2,796).
- `shellCommands.programs` is noisy for the python3-heredoc cells (script
  tokens such as `p.write_text`, `needle` appear as "programs"); segment,
  mutation and opaque counts are usable, the raw program map is not clean
  evidence (see S33/S34 gaps below).
- Dominant shell programs are ordinary discovery/build tools in both arms
  (`grep`, `find`, `ls`, `cat`, `head`/`tail`, `sed`, `git`, `npm`/`node`);
  no other arm or model was run.

Per-suite arm rollups (from `report.json`):

| Suite | Arm | Pass | Turns | Tokens (in/out/cacheR/cacheW) | Cost/success | Quota/success (reported) |
|---|---|---:|---:|---|---:|---:|
| workflow | A | 4/4 | 26 | 57,499 / 7,109 / 248,064 / 0 | $0.003409 | $0.003409 (reported) |
| workflow | S | 4/4 | 22 | 59,071 / 8,047 / 217,344 / 0 | $0.003585 | $0.003585 (reported) |
| tooling | A | 3/3 | 12 | 19,434 / 1,279 / 44,800 / 0 | $0.001272 | $0.001272 (reported) |
| tooling | S | 3/3 | 14 | 26,835 / 1,880 / 92,416 / 0 | $0.001810 | $0.001810 (reported) |

## Paired comparison per task (S − A; 1 repetition each)

| Task (suite) | Pass A/S | Δturns | Δtotal tokens | Δcost USD | Δwall ms | ΔcontextGrowth (delta tokens) |
|---|---|---:|---:|---:|---:|---:|
| `repo-express-impl-timeout` (workflow) | pass/pass | −2 | +25,621 | +$0.001777 | +15,372 | +4,941 |
| `autotest-tdd-refactor-normal` (workflow) | pass/pass | +1 | +15,905 | −$0.000098 | −621 | −238 |
| `autotest-tdd-fix-normal` (workflow) | pass/pass | 0 | +10,078 | +$0.000252 | +1,135 | −1,251 |
| `workflow-hono-middleware-split` (workflow) | pass/pass | −3 | −79,814 | −$0.001224 | +7,847 | −9,320 |
| `git-history` (tooling) | pass/pass | 0 | +10,053 | +$0.000501 | −288 | −88 |
| `tooling-rewrite-bulk` (tooling) | pass/pass | +2 | +37,360 | +$0.000809 | +5,998 | +2,182 |
| `tooling-read-large` (tooling) | pass/pass | 0 | +8,205 | +$0.000304 | +2,155 | −644 |

Reading this table honestly:

- Every task passes under both arms at 1 repetition, so this screening has
  **no discriminating power on success** (a ceiling effect on these suites).
  The paired bootstrap intervals in `report.json` cross zero for workflow
  turns/tokens/cost and are too wide to support any verdict (S34:
  inconclusive).
- S is not uniformly worse: it wins big on `workflow-hono-middleware-split`
  tokens (the one cell where S called `search` once) and ties/wins
  `autotest-tdd-refactor-normal` on cost/wall via `rewrite`; it loses most
  clearly on `tooling-rewrite-bulk` (+2 turns, +$0.000809) and
  `repo-express-impl-timeout` (fewer turns but +$0.001777, +15.4 s).
- `preMutation` (time/tool-calls/bytes before first successful mutation) is
  present in 13 of 14 cells; the exception is `tooling-rewrite-bulk` arm A,
  whose mutation went through bash (`perl`/`sed`), so `timeToFirstSuccessfulMutationMs`
  is absent there — recorded as absent, not zero.

## Failure causes

No cell failed. Every failed-cause bucket is empty; this is recorded, not
assumed:

| Cause | A cells | S cells |
|---|---:|---:|
| verifier fail | 0 | 0 |
| turn limit | 0 | 0 |
| inactivity timeout | 0 | 0 |
| provider error | 0 | 0 |
| runner error | 0 | 0 |
| verified-pass | 7 | 7 |

All 14 cell `outcome` fields are `verified-pass` with `errors: []` and
verifier `passed: true`; each suite's `report.json` shows
`verified-fail/turn-limit/wall-clock-limit/inactivity-timeout/aborted/error`
all zero per arm, and pairs `4 complete, 0 incomplete` (workflow) /
`3 complete, 0 incomplete` (tooling).

## S33/S34 metrics: measurable now vs still unmeasurable

**Measurable from this run** (present in cell JSONs):

- Verified task success and partial score; cost per verified success
  (failed attempts would stay in the numerator; there were none).
- Turns, direct tool calls and `toolCallsByName`; token split
  (input / cacheRead / cacheWrite / output / reasoning where reported).
- Wall time and active wall time (equal in all 14 cells); `timeToFirstToolMs`.
- `contextGrowth` (first/last/delta prompt tokens per cell).
- `repeatedResultCount` (0 everywhere — not a regression signal at this size).
- `searchAdoption` (searchCalls 1 total under S; discovery and bash-discovery
  counts; search share of discovery).
- `shellCommands` segments / mutationCalls / opaqueCalls;
  `preMutation` time-to-first-mutation, tool calls and source-exposure bytes
  (13 of 14 cells).
- Quota in the narrow sense the host reported: each cell carries
  `quota: {provenance: "reported", field: "cost", quotaUsd = costUsd, totalTokens}`.

**Still unmeasurable / unknown** (never rendered as 0):

- **True OpenCode Go quota consumption**: no `opencode.allowance`,
  `opencode.tokens` or `list_cost` fields appear in any cell; `quotaUsd`
  here is exactly the reported monetary `costUsd`. Subscription-quota per
  verified success (S19/S33 primary metric) remains **unknown** — the
  reported-cost proxy is labelled as such above.
- Retrieval quality (precision/recall/MRR, relevant-evidence-before-edit,
  retrieved-but-unused context): these suites verify final artefacts, not
  gold evidence ranges, so S11/S33 retrieval metrics are not produced here.
- Time to first *sufficient* evidence, TTFT/model-generation/tool-execution
  decomposition, and CPU/RAM/storage: not emitted by the cell records.
- Effective model-visible context vs internal/structured result (S8): only
  prompt-token growth is recorded; provenance-level delivered evidence is not.
- Statistical verdicts: with 1 repetition, n=1 per task, there is no
  meaningful median/p95 or confidence claim; the bootstrap CIs in
  `report.json` are reported by the runner but must be read as inconclusive.
- `shellCommands.programs` classification is contaminated by heredoc tokens
  (see notes), so per-program adoption claims from that map alone would be
  unsupported.
- Cache state: a fresh session does not guarantee a cold cache (S20); the
  per-cell cache-hit ratios (0.66–0.84) show warm-cache reuse but no
  controlled cold/warm stratum was run.

## Verdict

This is a valid contemporary baseline to build E-series on: both arms ran
live, paired on the same snapshots/model/thinking, under budget, with
complete pairs, full token/cost/wall/context-growth instrumentation and zero
unclassified failures — but it is a ceiling-limited baseline (7/7 pass on
both arms at 1 repetition), so it can anchor cost/turn comparisons while
saying nothing yet about success-rate differences. The single most important
signal to investigate next is the standing-prefix cost: S starts every cell
~2.5k prompt tokens above A and, despite near-zero `search` adoption (1 call
in 14 cells), still costs +13% overall and +52% on the tooling suite, so E16
(standing-prefix reduction) and the search-adoption question must be measured
before any surface variant can show a net win. These numbers are
**1 repetition, screening only — not promotion evidence**.
