# Context Engine gate matrix: real separated and combined benchmark

Date: 2026-12-25 (run generatedAt `2026-12-25T00:42:24Z`)
Scope: real provider/model run of the default-off Context Engine gates, separated and combined, on the `workflow` suite (4 tasks). This is a one-repetition screening run, **not a promotion verdict**.

## Method

- Package commit: `9ed93463aa3677108f220e624204cf326b2e5ec0a67b4492c58e048f500e50a9` (on top of `main` `5dd8356`; bench-only matrix arms, no production default changes).
- Suite: `workflow` — 4 tasks (1 feature implementation, 1 refactor, 1 fix, 1 evidence inventory).
- Arms: 15 = stock control `S`, 9 single-gate arms, 4 combined arms (`CE`, `CPR`, `CTE`, `CCE`), and all-nine `CF`.
- Model/provider: `opencode-go/deepseek-v4.1-flash` / `opencode-go`, thinking `high`, host version `1.10.0`.
- Repetitions: 1 (counterbalanced order `(taskIndex + repetition) % arms.length`), seed `20261212`; 60 cells (attempts used 60/60).
- Workspace trust: `--approve-workspaces` aligned across all arms; `--keep-raw` enabled.
- Caps: `--max-attempts 60`, `--budget-usd 0.494` (remaining under the owner-authorized $0.50 total cap after the first aborted attempt spent $0.005105328).
- `memoryContext` and `handoffContext` stay explicitly `false` in every matrix arm: the runner has no host memory-client or handoff-bundle seam, so turning them on would measure an empty path. `repositoryActivity` arms also select `activity_search`/`activity_get` in `tools` and `backendTools`; activity uses local git history only (no structured issue/PR provider, no network).

### Result status

- **60/60 cells verified pass**, stopped `completed`; 0 turn-limit, 0 wall-clock-limit, 0 inactivity-timeout, 0 aborted, 0 error; no retries.
- Full matrix cost: **$0.241430316** (provider/session-reported usage, no local price table or independent billing cross-check).
- Cumulative paid cost including the first aborted single-cell attempt: **$0.246535644** (well under $0.50).
- First attempt (stopped by budget projection at 1/60) is preserved separately at `/tmp/gp80twTX/pi-context-gate-matrix-attempt1`; it measured `S` on `repo-express-impl-timeout` as verified pass, $0.005105328, 6 turns.
- Full raw artifacts: `/tmp/gp80twTX/pi-context-gate-matrix-full/` (`aggregate.json`, `report.json`, `attempts.json`, `cells/`, `run.log`). These session-local artifacts are not committed.

### Arm matrix

| Arm | Gates enabled (besides stock defaults) | Role |
|---|---|---|
| `S` | none | Control (HEAD shipped defaults) |
| `GPB` | `plannerBudgets` | Single |
| `GPC` | `projectContext` | Single |
| `GSA` | `staticAnalysis` | Single |
| `GCR` | `contextReuse` | Single |
| `GFL` | `fieldedLexical` | Single |
| `GRA` | `repositoryActivity` (+ activity tools) | Single |
| `GTI` | `testIntelligence` | Single |
| `GVC` | `verificationContext` | Single |
| `GSI` | `semanticIntelligence` | Single |
| `CPR` | `contextReuse` + `fieldedLexical` | Combined |
| `CTE` | `testIntelligence` + `verificationContext` + `semanticIntelligence` | Combined |
| `CCE` | `plannerBudgets` + `projectContext` + `staticAnalysis` + `contextReuse` + `fieldedLexical` | Combined |
| `CE` | `plannerBudgets` + `projectContext` + `staticAnalysis` | Combined |
| `CF` | all 9 above | Combined (ceiling) |

All arms keep stock `explore`/`recall`/`outputShaping` off and `memoryContext`/`handoffContext` explicitly off.

## Results (4 cells per arm; all 4/4 verified)

| Arm | Pass | Cost (USD) | Δ cost vs S | Turns | Total tokens | Search share | Activity calls | Pre-mutation tokens | Test cmds |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `S` | 4/4 | 0.012310 | — | 24 | 262,620 | 9.1% | 0/0 | 98,435 | 2 |
| `GPB` | 4/4 | 0.011973 | −2.7% | 24 | 254,348 | 20.0% | 0/0 | 100,560 | 3 |
| `GPC` | 4/4 | 0.019306 | +56.8% | 24 | 426,404 | 0.0% | 0/0 | 265,081 | 3 |
| `GSA` | 4/4 | 0.024915 | +102.4% | 32 | 656,069 | 13.6% | 0/0 | 504,206 | 3 |
| `GCR` | 4/4 | 0.016834 | +36.7% | 30 | 455,365 | 0.0% | 0/0 | 355,998 | 3 |
| `GFL` | 4/4 | 0.014461 | +17.5% | 24 | 261,864 | 0.0% | 0/0 | 100,105 | 4 |
| `GRA` | 4/4 | 0.021482 | +74.5% | 30 | 530,467 | 0.0% | 0/0 | 371,516 | 4 |
| `GTI` | 4/4 | 0.014271 | +15.9% | 22 | 290,785 | 0.0% | 0/0 | 35,090 | 2 |
| `GVC` | 4/4 | 0.012682 | +3.0% | 24 | 298,895 | 9.1% | 0/0 | 177,625 | 3 |
| `GSI` | 4/4 | 0.016424 | +33.4% | 30 | 413,125 | 7.1% | 0/0 | 248,473 | 3 |
| `CPR` | 4/4 | 0.013223 | +7.4% | 21 | 269,528 | 0.0% | 0/0 | 127,125 | 4 |
| `CTE` | 4/4 | 0.027898 | +126.6% | 39 | 835,804 | 3.3% | 0/0 | 627,798 | 4 |
| `CCE` | 4/4 | 0.011961 | −2.8% | 22 | 241,365 | 16.7% | 0/0 | 111,759 | 4 |
| `CE` | 4/4 | 0.012955 | +5.2% | 22 | 273,674 | 0.0% | 0/0 | 115,481 | 3 |
| `CF` | 4/4 | 0.010735 | **−12.8%** | **20** | **227,913** | 14.3% | 0/0 | **84,033** | 4 |

Total tokens = input + output + cacheRead (cacheWrite is 0 throughout). Cost/usage is per-arm sum of 4 cells; all costs are ledger values recorded by the benchmark runner.

### Task-level shape (S vs CF)

| Task | S cost / turns | CF cost / turns | Observation |
|---|---:|---:|---|
| `autotest-tdd-fix-normal` | $0.00172 / 5 | $0.00189 / 4 | CF fewer turns, slightly higher cost |
| `autotest-tdd-refactor-normal` | $0.00237 / 6 | $0.00198 / 5 | CF lower cost and turns |
| `repo-express-impl-timeout` | $0.00593 / 7 | $0.00327 / 5 | CF lower cost and turns |
| `workflow-hono-middleware-split` | $0.00229 / 6 | $0.00360 / 6 | CF higher cost, same turns |

The largest cost spikes across arms occurred on `workflow-hono-middleware-split`: `GSA` 14 turns/$0.01294, `CTE` 17/$0.01638, `GCR` 13/$0.00882, `GPC` 9/$0.01077, versus `S` 6/$0.00229, `CCE` 7/$0.00395, `CF` 6/$0.00360.

## Findings

1. **No pass-rate separation exists in this run.** Every arm passed every task (60/60). This 4-task suite is saturated for this model; the screen measures efficiency/trajectory, not which gates make failing tasks pass. It cannot justify promotion alone.

2. **All gates together (`CF`) was the nominal efficiency leader on this screen.** It passed 4/4 with the lowest cost ($0.010735, −12.8% vs S), fewest turns (20 vs 24) and fewest tokens (227,913 vs 262,620, −13.2%), with pre-mutation tokens down 14.6% (84,033 vs 98,435). `CCE` (−2.8%, 22 turns) and `GPB` (−2.7%, 24 turns) were close to stock; `CPR` had fewer turns (21) but slightly higher cost (+7.4%).

3. **Several separated gates/combinations cost materially more in this single repetition.** `CTE` (+126.6%, 39 turns), `GSA` (+102.4%, 32 turns), `GRA` (+74.5%, 30 turns), `GPC` (+56.8%, 24 turns), `GCR` (+36.7%, 30 turns) and `GSI` (+33.4%, 30 turns) are the notable spend-ups. Most excess sits in the Hono evidence task and shell-heavy exploration; with n=1 this is screening evidence, not proof that the gates are intrinsically harmful or helpful. `GTI` had a mixed shape: fewer pre-mutation tokens (35,090) and 22 turns, but +15.9% cost.

4. **Search adoption was low; activity tools were never called.** Unified `search` accounted for 0–20% of discovery events (0–3 calls per arm); most exploration was Bash/native. `GRA` and `CF` recorded 0 `activity_search` and 0 `activity_get` calls. This run does not test whether activity tools help when used, and the CF result is not evidence of activity-tool adoption; it likely reflects prompt/context changes and/or model trajectory noise. A dedicated history task or adoption guidance would be needed before drawing conclusions about `repositoryActivity`.

5. **Test/verification/semantic gates behaved as observation/label gates.** There was no automatic lint/test/typecheck execution and no new tool call for them; test command counts were 2–4 per arm (Bash-driven). `CTE` being expensive in isolation while `CF` is cheapest overall illustrates interaction and single-sample variance: one repetition cannot attribute cause.

6. **Cost accounting and caveats.** Costs are provider/session-reported ledger values from the runner (no independent billing cross-check); all cells used the same model/provider/thinking and the same task prompts; order was counterbalanced. The matrix did not include `S0` (the pre-evolution package baseline at `4f48aec`), because this run isolates default-off gates against HEAD's stock `S`; a separate baseline-root run is still needed for package-evolution claims. `memoryContext` and `handoffContext` are outside this benchmark's measured scope for lack of runner seams.

## Recommended next steps

1. **Do not promote gates from this run.** Run a confirmatory matrix with at least 3 repetitions (same model, `--keep-raw`), adding the prepared `S0` baseline if package-evolution isolation is wanted. Prioritize `S`, `CE`, `CPR`, `CCE`, `CF`, and the gates that showed the largest deviations (`GSA`, `GPC`, `CTE`, `GRA`, `GTI`) to see whether the ordering holds outside one trajectory per cell.
2. **Investigate Hono task tails** for `GSA`/`GPC`/`GCR`/`CTE`: check whether extra prompts/context changed exploration choices or just lengthened shell search. Keep production defaults unchanged until repeated evidence exists.
3. **Add a history/adoption benchmark** or otherwise measure `activity_search`/`activity_get` usage; currently they are unexercised. Likewise, unified search adoption is low enough that this matrix does not validate its discovery value.
4. **Keep the final promotion decision with the owner**, per the standing constraint; treat `CF`'s −12.8% cost / 20 turns as a positive screening signal requiring confirmation, not a release gate.

## Reproduce

```sh
# dry-run preflight (no model call)
node benchmarks/agents/runner.ts --dry-run --suite workflow \
  --arms S,GPB,GPC,GSA,GCR,GFL,GRA,GTI,GVC,GSI,CPR,CTE,CCE,CE,CF \
  --model opencode-go/deepseek-v4.1-flash --provider opencode-go --thinking high \
  --repetitions 1 --max-attempts 60 --budget-usd 0.50 --approve-workspaces

# live run (requires PI_CI_PILOT_APPROVED=1 and owner cap; use a temp dir under $TMPDIR)
PI_CI_PILOT_APPROVED=1 node benchmarks/agents/runner.ts --suite workflow \
  --arms S,GPB,GPC,GSA,GCR,GFL,GRA,GTI,GVC,GSI,CPR,CTE,CCE,CE,CF \
  --model opencode-go/deepseek-v4.1-flash --provider opencode-go --thinking high \
  --repetitions 1 --max-attempts 60 --budget-usd 0.50 --approve-workspaces \
  --keep-raw --out "$(mktemp -d)/context-gate-matrix"
```
