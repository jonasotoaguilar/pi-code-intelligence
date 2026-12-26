# Bench V3 — discriminating suites: hard / arch / repos, three phases

Live comparison of the surface/ablation arms (`A`, `S`, `SMIN`, `SED`, `SRD`) on the suites that can discriminate, after the ceiling-bound screen in `bench-v3-replacement-ablation.md` (101/105 verified there). This run asks that report's open question on harder, larger tasks — and splits every cell into three development phases: **exploration** (before the first mutation), **implementation** (mutation work), **verification** (tests after editing). Pre-set margins (S34): success non-inferiority within 5 pp, cost-per-verified-success regression limit +10%. Task limits: 3 repetitions, one attempt per planned cell, `--budget-usd 1.00` per suite, total cap $1.20, no reruns on abort.

## Run configuration and outcome

| Field | Value |
|---|---|
| Date (UTC) | 2026-12-26 |
| Model / provider / thinking | `opencode-go/deepseek-v4.1-flash` / `opencode-go` / `high` (S17, S18) |
| Pi version (`hostVersion`) | 1.10.0 |
| Package commit | `hard`: `626ea765…` (PR #128 merge); `arch`/`repos`: `d67a86d4…` (HEAD moved between suites; each suite's cells loaded the code at its start) |
| Arms | `A` native-pi; `S` shipped plugin; `SMIN` S minus search+rewrite; `SED` edit replacement only; `SRD` read replacement only |
| Repetitions / seed | 3 per task × arm, paired, counterbalanced, seed 20261212 |
| Planned cells | `hard` 4×5×3 = 60; `arch` 8×5×3 = 120; `repos` 13×5×3 = 195 |
| Executed cells | `hard` 60/60 `completed`; `arch` 78/120; `repos` 110/195 |
| Spend (provider `costUsd`) | `hard` $0.147657 + `arch` $0.275036 + `repos` $0.205143 = **$0.627836** of the $1.20 cap |
| Abort cause | `arch` and `repos` each hit the mandated single-call 1500 s wall limit mid-suite. Partials kept as written; **no reruns** (task limit). `repos` ran because spend after `arch` ($0.422693) left $0.777 in cap (≥ $0.35 gate) |

Dry runs confirmed 60 / 120 / 195 cells before any spend. Every live run used `PI_CI_PILOT_APPROVED=1`, `--approve-workspaces`, `--keep-raw`, `--out` under `$TMPDIR`, one attempt per cell. Dollar figures are provider-reported cost-equivalents (`quota.provenance: "reported"`), not subscription quota (S19); failed cells' cost stays in every numerator (S34).

**Partial-suite shape (read before the tables).** `arch`: five tasks complete at 3 reps × 5 arms (75 cells), plus 1 rep each of `A`/`S`/`SMIN` on `arch-vitest-stringify-callers`; `SED`/`SRD` have no cell there, and `arch-nest-execution-context-relations` + `arch-vitest-stringify-relations` (2 of 8 tasks) never started. `repos`: seven tasks complete (105 cells) plus rep 0 of all five arms on `repo-nest-helpers-importers` = 22 cells/arm, balanced; 5 of 13 tasks never started. Per-arm rates use each arm's executed denominator; paired signs use only complete task×rep pairs. Treat `arch`/`repos` as **partial evidence**, not completed suites — each aggregate says `stopped: completed` because the runner snapshots on termination, which the cell counts above override.

## Per-arm results (medians over repetitions)

### hard (12 cells per arm, complete)

| Metric | A | S | SMIN | SED | SRD |
|---|---|---|---|---|---|
| Verified | 12/12 | 10/12 | 12/12 | 12/12 | 12/12 |
| Spend | $0.027752 | $0.033828 | $0.037422 | $0.024943 | $0.023712 |
| Cost / verified | $0.002313 | $0.003383 | $0.003118 | $0.002079 | $0.001976 |
| Turns (median) | 5 | 5 | 4 | 4 | 4 |
| Tokens (median; range) | 28,289 (13,618–105,672) | 38,488 (6,070–161,479) | 31,379 (22,510–222,101) | 29,633 (13,681–45,100) | 26,426 (15,999–87,957) |
| Wall ms (median) | 14,544 | 20,384 | 13,850 | 11,003 | 12,737 |
| First-prompt tok (median) | 3,972 | 5,923 | 4,548 | 4,253 | 4,148 |

### arch (partial: A/S/SMIN 16 cells, SED/SRD 15)

| Metric | A | S | SMIN | SED | SRD |
|---|---|---|---|---|---|
| Verified | 15/16 | 16/16 | 15/16 | 15/15 | 15/15 |
| Spend | $0.056315 | $0.062549 | $0.057754 | $0.047465 | $0.050954 |
| Cost / verified | $0.003754 | $0.003909 | $0.003850 | $0.003164 | $0.003397 |
| Turns (median) | 5 | 5 | 5.5 | 5 | 5 |
| Tokens (median; range) | 56,349 (20,179–267,297) | 69,996 (34,083–153,357) | 61,431 (20,428–194,221) | 60,001 (32,007–129,383) | 57,372 (30,102–108,141) |
| Wall ms (median) | 16,976 | 15,478 | 14,131 | 14,619 | 15,245 |
| First-prompt tok (median) | 3,921 | 5,869 | 4,488 | 4,177 | 4,080 |

### repos (partial: 22 cells per arm, 8 of 13 tasks started)

| Metric | A | S | SMIN | SED | SRD |
|---|---|---|---|---|---|
| Verified | 20/22 | 19/22 | 21/22 | 21/22 | 19/22 |
| Spend | $0.036512 | $0.048112 | $0.041813 | $0.037315 | $0.041392 |
| Cost / verified | $0.001826 | $0.002532 | $0.001991 | $0.001777 | $0.002179 |
| Turns (median) | 4 | 5 | 4 | 4 | 5 |
| Tokens (median; range) | 22,703 (12,526–115,868) | 33,238 (18,224–137,388) | 24,249 (14,272–87,792) | 22,576 (15,096–113,947) | 23,858 (12,983–141,459) |
| Wall ms (median) | 8,769 | 10,865 | 9,315 | 9,845 | 9,834 |
| First-prompt tok (median) | 3,842 | 5,785 | 4,413 | 4,117 | 4,022 |

First-prompt gaps replicate the ablation pricing exactly: `SRD` ≈ +180, `SED` ≈ +280, `SMIN` ≈ +570, `S` ≈ +1,950 tokens over `A`, in every suite.

## Phase breakdown

Exploration metrics are runner `preMutation` fields (medians). Implementation mutation calls = `toolCallsByName` over `MUTATION_TOOL_NAMES` (`edit`/`write`/`rewrite`, `benchmarks/agents/metrics.ts`) plus `shellCommands.mutationCalls`. The first-mutation→first-test and after-first-test wall spans are **derived from the `--keep-raw` transcripts**: first `tool_execution_start` with a mutation tool, and the first `bash` event whose command matches `benchmarks/agents/test-commands.ts` (direct-runner or package-test pattern); where no test command exists the span is reported absent, not zero.

### Exploration (before first mutation)

| Suite · arm | Calls before mut. (med) | ms to first mut. (med) | Pre-mut. tokens (med) | search / discovery / bash-discovery (sum) |
|---|---:|---:|---:|---|
| hard · A | 3 | 9,791 | 16,887 | 0 / 23 / 20 |
| hard · S | 7 | 13,530 | 23,241 | 0 / 24 / 17 |
| hard · SMIN | 3 | 10,093 | 17,693 | 0 / 28 / 19 |
| hard · SED | 4 | 9,864 | 18,297 | 0 / 26 / 24 |
| hard · SRD | 2 | 10,384 | 17,380 | 0 / 25 / 21 |
| arch · A | 6 | 13,998 | 37,708 | 0 / 98 / 94 |
| arch · S | 6 | 14,102 | 52,677 | 0 / 92 / 61 |
| arch · SMIN | 5.5 | 12,865 | 46,856 | 0 / 76 / 71 |
| arch · SED | 6 | 12,766 | 45,323 | 0 / 88 / 87 |
| arch · SRD | 6 | 13,209 | 45,717 | 0 / 71 / 69 |
| repos · A | 3 | 6,978 | 15,169 | 0 / 55 / 48 |
| repos · S | 3.5 | 9,299 | 23,014 | 2 / 68 / 38 |
| repos · SMIN | 4 | 7,411 | 17,245 | 0 / 64 / 48 |
| repos · SED | 3 | 7,533 | 16,147 | 0 / 55 / 47 |
| repos · SRD | 3 | 8,439 | 18,475 | 0 / 63 / 49 |

Top shell programs are `grep`/`git`/`find`/`cd`/`sed`/`echo` in every arm — discovery is Bash (`bashDiscoveryCalls` ≈ all discovery calls). **Structural `search` adoption is 0 in 247 of 248 opportunities** (the exception: 2 calls in `S` on `repos`); no arm improved exploration adoption, and every plugin arm's pre-mutation token median is *above* native (+3% to +52%), tracking its first-prompt prefix. `SMIN`/`SRD` cut arch discovery *calls* (76/71 vs A's 98) but not pre-mutation tokens (46.9k/45.7k vs 37.7k): fewer, more expensive turns.

### Implementation (mutation work)

| Suite · arm | Mutation calls (med) | First mut. → first test (raw-derived) |
|---|---:|---|
| hard · A / S / SED / SRD | 1 / 6 / 1 / 1 | no test command in any cell |
| hard · SMIN | 4.5 | 1 cell only: 1,606 ms |
| arch · all arms | 1 | 1 raw-derived cell each for A/S/SMIN; runner test classification = 0 |
| repos · all arms | 1 | no test command in any cell |

Most `arch`/`repos` tasks are evidence questions whose only mutation is writing `answer.json` (1 call, median, every arm) — implementation barely exists there. On `hard`'s real renames/fixes, `S` (6) and `SMIN` (4.5) spend several mutation calls where native/`SED`/`SRD` spend 1 (median); that is the hard-suite cost story for `S`/`SMIN`, not exploration.

### Verification (tests after editing)

Runner fields summed over the arm's cells; `testCommandWallMs` median is 0 for every arm in every suite except the single raw-derived `hard` SMIN cell above.

| Suite · arm | testCommandsTotal | afterEdit | sameTurnAfterEdit | repeated |
|---|---:|---:|---:|---:|
| hard · A/S/SMIN/SED/SRD | 0 / 0 / 1 / 0 / 0 | 0/0/1/0/0 | 0 all | 0 all |
| arch · all arms | 0 | 0 | 0 | 0 |
| repos · all arms | 0 | 0 | 0 | 0 |

**Verification is simply absent on these suites**: agents almost never run a test command after editing (1 of 248 cells), so no arm can improve — or worsen — a verification phase that does not occur. Wall-after-first-test is therefore unmeasurable beyond single anecdotal cells (arch raw-derived n = 1 per arm: A 32,446 ms, S 25,316 ms, SMIN 9,132 ms — reported for completeness, evidence for nothing). Any verification verdict must come from suites whose tasks demand running tests (`autotest*`, workflow), which this run did not include.

## Paired comparison vs A and vs S (complete task×rep pairs)

Cost-per-verified deltas are aggregate point values; sign counts are rep-level paired signs (arm costlier than reference). Discordant = pairs where exactly one arm verified.

| Suite | Arm | Δsuccess vs A | Δcost/verified vs A | signs vs A | Δcost/verified vs S | signs vs S |
|---|---|---:|---:|---:|---:|---:|
| hard | S | −16.7 pp | +46.3% | 9/12 costlier | — | — |
| hard | SMIN | 0 pp | +34.8% | 8/12 | −7.8% | 6/12 |
| hard | SED | 0 pp | −10.1% | 7/12 | −38.6% | 3/12 |
| hard | SRD | 0 pp | −14.6% | 5/12 | −41.6% | 1/12 |
| arch† | S | +7.5 pp | +4.1% | 12/16 | — | — |
| arch† | SMIN | −1.3 pp | +2.6% | 11/16 | −1.5% | 8/16 |
| arch† | SED | +6.3 pp | −15.7% | 8/15 | −19.1% | 4/15 |
| arch† | SRD | +6.3 pp | −9.5% | 7/15 | −13.1% | 4/15 |
| repos† | S | −4.5 pp | +38.6% | 16/22 | — | — |
| repos† | SMIN | +4.5 pp | +9.0% | 14/22 | −21.4% | 10/22 |
| repos† | SED | +4.5 pp | −2.7% | 11/22 | −29.8% | 1/22 |
| repos† | SRD | −4.5 pp | +19.3% | 13/22 | −13.9% | 8/22 |

† partial suite; denominators differ per arm (see config). Discordant success pairs: hard — S vs A 2 (both S timeouts), all other pairs 0; arch — 1–2 pairs per comparison; repos — 1–2. No comparison has the discordant count to establish 5 pp non-inferiority at these n (S34: point values, inconclusive).

Pattern: `SED` and `SRD` are cheaper than `S` in paired signs almost everywhere (1–4 of 15–22 costlier), and `SMIN`-vs-`S` is a coin flip. Against `A`, *every* plugin arm is costlier in a majority of rep pairs in every suite — the prefix is charged per request — while aggregate cost-per-verified for `SED` still lands below `A`: `A`'s advantage is eroded by a few very expensive outlier cells (below), not by typical cells.

## Between-repetition spread

- Tokens span 6–30× within an arm×suite (e.g. hard SMIN 22,510–222,101; arch A 20,179–267,297). Medians move ±20–40% on noise alone.
- Turns ranges: hard 2–12, arch 3–9, repos 3–9 per arm; wall ranges span 3–10× (hard S to 152,056 ms on its timeout cells).
- Success differences are ≤2 discordant pairs everywhere (except hard S, 2 timeout discords). Nothing here establishes superiority; the cost margins below are point verdicts.

## Failure causes (every non-verified cell classified)

| Cause | hard | arch† | repos† |
|---|---|---|---|
| verifier fail | 0 | 2 (A 1, SMIN 1) | 10 (A 2, S 3, SMIN 1, SED 1, SRD 3) |
| turn limit | 0 | 0 | 0 |
| inactivity timeout | 2 (S) | 0 | 0 |
| provider error | 0 | 0 | 0 |
| runner error | 0 | 0 | 0 |
| verified-pass | 58 | 76 | 100 |

`hard` S failures: `hard-vulnerability-fix` rep 1 and `hard-vitest-deep-merge-rename` rep 0, both 120 s inactivity stalls (host killed). `arch`: A on `arch-nest-helpers-impact` rep 1; SMIN on `arch-fastify-request-flow` rep 2 — both wrong answer content. `repos`: all 10 are `repo-hono-middleware-upward` (every arm fails there in ≥1 rep; SED/SMIN fail least) — one discriminating task carrying the suite's whole success signal, which is exactly what this suite was for.

## Verdict per arm (margins: 5 pp success, +10% cost — point values)

- **S — reject on this evidence.** Breaches cost vs A in hard (+46%) and repos (+39%); success point breaches in hard (−16.7 pp, two stalls); only arch is inside margins. Exploration tokens +38–52% over A with zero search adoption; implementation on hard costs 6 mutation calls vs A's 1.
- **SMIN — suspect.** Equal-or-better success than A everywhere except two single-cell arch/repos points, but cost/verified breaches vs A on hard (+35%) and sits at the margin on repos (+9.0%, 14/22 pairs costlier). Removing search+rewrite did not repay the remaining ~570-tok prefix on tasks where its replacements are not the short path.
- **SED — strongest candidate, still unproven.** Inside both margins vs A in all three suites (cost −10% / −16% / −3%) and cheapest vs S by signs (1–4 costlier of 15–22). But paired signs vs A are majority-positive in every suite: its aggregate edge rides A's outlier cells. Consistent with edit earning its ~280 tok; not separated from noise.
- **SRD — suspect, mixed.** Inside margins on hard (−15%) and arch (−10%), breaches vs A on repos (+19%, 13/22 costlier, 3 hono-upward fails). The ~180-tok read prefix is repaid on hard renames, not on archive questions — which is where `reads[]` should have paid. It did not.

**Phase verdict.** No variant improves exploration versus native where success discriminates: search adoption is 0–2 calls in 248 cells, discovery stays Bash, and pre-mutation tokens rise with each prefix. Implementation: `SED`/`SRD` match native's 1 median mutation call on hard while `S`/`SMIN` spend 4.5–6 — the only phase with a measurable (negative for S/SMIN) treatment effect. Verification: the phase does not occur on these suites (1/248 cells runs a test), so it cannot discriminate anything; claiming a verification win from this data would be fabrication. The one suite-level success signal, `repo-hono-middleware-upward`, fails every arm — no surface in this set solves the hardest exploration question either.

## Next single-variable hypothesis

Test **arm `SH`** (stock `S` plus `integration.hideTools: ["grep","find","ls"]`, already selectable, default-off) against `S` and `A` on `arch` + `repos` only, 3 reps, same budget discipline. Rationale, one variable: every arm above left discovery 94–100% in Bash and `search` adoption at 0 because the native path remained available and adequate; hiding the discovery tools is the catalogue-consolidation change already built for exactly this, and it prices whether forced substitution converts Bash discovery into structural search at lower pre-mutation tokens, or merely reroutes the same Bash work through `cd`/compound commands. Primary metric: pre-mutation tokens and `searchAdoption.searchCalls / discoveryCalls`; guardrails: verified success (5 pp) and cost/verified (+10%) vs `S`. If adoption stays ~0 with tools hidden, the next variable is the search surface itself, not tool exposure — and the shipped `S` prefix (~1,950 tok/request) should be cut toward the `SED`-only shape that this and the ablation run both point at. Quota truth (S19), retrieval quality, and a verification-bearing suite remain unmeasured.

Raw aggregates and transcripts live under the run `--out` directories in `$TMPDIR` (`bench-v3-hard.*`, `bench-v3-arch.*`, `bench-v3-repos.*`); no product code was touched and nothing was committed.
