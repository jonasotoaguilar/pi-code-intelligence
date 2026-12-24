# Context Engine live benchmark: preflight / run plan (no paid run yet)

Purpose: a minimal paired live comparison of whether the Context Engine evolution changes
tokens, turns and search adoption, ready to execute immediately after the owner approves a cap.
This note and the arms behind it are benchmark-only: no production `lib/` or `contracts/`
behaviour changes, no default suite plan changes, and **no paid, network or model call was made
while preparing it** (dry runs only; see below).

## Arms (`--arms S0,S,CE,CF`, suite `workflow`, 4 tasks)

| Arm | Package | Configuration layer (isolated per arm) | Deviation |
|---|---|---|---|
| `S0` | Baseline checkout at `4f48aec221d2df4c568a6f599248420064c87cd918bdeba81a072d2bf333c39b`, via `--baseline-package-root` | `{}` (that checkout's shipped defaults; its schema knows none of the new gate keys) | Baseline-vs-HEAD package evolution only; never falls back to HEAD |
| `S` | HEAD | `{}` (stock arm, unmodified) | HEAD shipped defaults |
| `CE` | HEAD | `{features:{plannerBudgets:true,projectContext:true,staticAnalysis:true,memoryContext:false,handoffContext:false}}` | Gates on; memory/handoff explicitly off (see blockers) |
| `CF` | HEAD | `{features:{plannerBudgets:true,projectContext:true,staticAnalysis:true,contextReuse:true,fieldedLexical:true,repositoryActivity:true,testIntelligence:true,verificationContext:true,semanticIntelligence:true,memoryContext:false,handoffContext:false}}` | CE plus the post-CE gates (including testIntelligence/verificationContext/semanticIntelligence, bench-layer only: labels/capture/hints, no execution, no new tool); memory/handoff explicitly off (same blockers); `activity_search`/`activity_get` added to its tool surface (below) |

`S0`, `S` and `CE` share arm `S`'s exact tool surface (`search` selected), `bash` replacement
integration and quiet-tools environment. `CF` keeps that surface and adds the experimental
`activity_search`/`activity_get` names to `--tools`/`backendTools`: the package registers those
tools at `session_start` only while `features.repositoryActivity` is on, listing them in the
allowlist is what makes them selectable, and the runner's declared-tools guard fails a cell
closed if the host does not declare them. No structured issue/PR provider is injected, so
activity answers from local git history only — no network and no extra credentials. `CF` is
workflow-selectable only and appears in no default/recorded arm list; the default `workflow`
plan stays `A,S` (8 cells). Every cell records `packageSource`, `packageRoot` and `configHash`;
the aggregate carries an `armManifest` per planned arm (package path, effective/pinned commit,
config layer + SHA-256, deviation note, effective trust), so a result stays auditable against the
exact checkout and layer that produced it.

`--approve-workspaces` aligns workspace trust across all four arms (`--approve` to every host)
without changing any arm definition. Without it, CE's configured-lint execution path stays inert.

## Adoption diagnostics in the run record

Per cell (`metrics.searchAdoption`, from the RPC stream only): `searchCalls`; resolved mode from
result details/`[search: mode=...]` header (`searchByResolvedMode`, unreported counted, never
guessed); explicit `mode`/`command` arguments (`searchByArgMode`/`searchByCommand`); multi-intent
calls (resolved intents > 1, or an explicit multi-valued `command`); `discoveryCalls` (named
discovery tools plus bash calls whose first token is `cat`/`grep`/`rg`/`find`/`ls`/`sed`/`awk`,
the latter also in `bashDiscoveryCalls`); and `searchShareOfDiscovery`. The paired report adds a
per-arm `adoption` summary: those totals plus turns, input/output/cacheRead/cacheWrite/total
tokens, cost, verified passes, and pre-mutation cells/tokens/cost. `CF`'s activity use is
counted from the same transcript: `activitySearchCalls`/`activityGetCalls` in the adoption
summary (summed from `toolCallsByName`, zero on arms that never select the tools) and in
per-cell `toolCallsByName`/`backendCalls`. Activity calls are **not** folded into
`discoveryCalls`/`searchShareOfDiscovery`, so the search-share denominator keeps its meaning
across all four arms. Retries are not reported
because the runner never retries (attempts pre-increment; budget/attempt stop is on the
aggregate). `--keep-raw` keeps raw JSONL beside each cell for re-analysis.

## Dry-run preflight (executed at preparation, exit 0, nothing launched)

Command (no baseline root — blocker is named, HEAD is not substituted; the unit tests cover
this form):

```sh
node benchmarks/agents/runner.ts --dry-run --suite workflow --arms S0,S,CE,CF \
  --model opencode-go/deepseek-v4.1-flash --provider opencode-go --thinking high \
  --repetitions 1 --max-attempts 16 --budget-usd 0.25
```

Observed (with a throwaway fake baseline root under the system temp directory — a directory
containing only `extensions/index.ts`, outside the worktree; the unit tests use the same fake
and clean up after themselves): `Workflow pilot plan: 4 tasks x 4 arms = 16 cells`, caps
`attempts 16, budget $0.25`, 16 rotated cells (each task × `S0,S,CE,CF`, counterbalanced
order), `workspace trust: --approve-workspaces on`, context-gate lines for CE and CF (CF's
gate line names `contextReuse`/`fieldedLexical`/`repositoryActivity`/`testIntelligence`/
`verificationContext`/`semanticIntelligence on` and the selected
activity tools), baseline root printed, ends `dry run: no process was started`, exit 0.
Warnings name CE/CF's memory/handoff-off reasons and CF's local-history-only activity.

For the live run the baseline root must be a real git checkout/worktree at `4f48aec` outside
this repository (not a checkout the runner created or modified). Note: a non-git snapshot has no `.git`, so the runner
records its commit as `unknown`; for the live run use a real git checkout/worktree at `4f48aec`
outside this repository so the exact-commit check applies (a git root at any other commit is
refused).

Cells listed (rotation `(taskIndex + repetition) % 4`): `repo-express-impl-timeout`,
`autotest-tdd-refactor-normal`, `autotest-tdd-fix-normal`, `workflow-hono-middleware-split` —
each with `S0`, `S`, `CE`, `CF` in rotated order, repetition 0.

## Prerequisites / blockers

1. **Owner approval and cap (hard blocker for any live run).** Live form needs
   `PI_CI_PILOT_APPROVED=1`, `--max-attempts 16` and `--budget-usd 0.25` (the runner refuses
   before launch otherwise, and also refuses plan > cap). Not granted by this preparation.
2. **Baseline checkout (hard blocker for `S0`).** Operator supplies a checkout at `4f48aec`
   outside this worktree; missing/invalid/wrong-commit roots fail closed (live refusal; dry run
   warns only when the flag is absent, refuses when a supplied root is invalid).
3. **CE/CF handoff: not measurable in this harness.** The shipped entry registers no host handoff
   bundle and the runner has no injection seam, so `handoffContext` is written `off`. A future
   handoff arm needs a bench-only registration wrapper around the production registrar — out of
   scope here, recorded as a deviation rather than faked.
4. **CE/CF memory: not measurable either.** No host memory client can be injected by the runner, so
   `memoryContext` is written `off` on both.
4b. **CF activity: local history only.** No structured issue/PR provider is injected by the
   runner, so `activity_search`/`activity_get` serve local commits; issue/PR types answer
   unavailable rather than being fabricated, and no network/credentials are involved. Activity
   items after a task's base revision are excluded by the production cutoff guard when a cutoff
   is supplied; the harness supplies none, so treat any post-base activity a model cites in a
   live cell as contamination to check in `--keep-raw`, not as a measured leak-proof guarantee.
5. **CE static lint: partially met by the workflow fixture.** Configured-lint execution needs
   trust (`--approve-workspaces`, aligned) **and** a detected `lint` script: present in the
   pinned Express and Hono clones, absent in the committed `autotest-tdd` fixture (scripts:
   `test` only), where captured-bash static diagnostics still run but no lint command executes.
   Hono's task does not install dependencies, so a detected lint there may fail labelled — that
   failure is evidence, costed inside the cell's bounded producer, not hidden.
6. **Fixture materialization.** Express/Hono run on pinned clones (cache reuse when warm —
   warm in the preparation environment; a cold cache fetches once) and the Express task installs
   its pinned dependencies in the cache. The two `autotest-tdd` cases are committed fixtures.
7. **Model/provider credentials** for the live cells are the operator's existing host setup
   (none created here); `--model`/`--provider`/`--thinking` above are the brief's, unchanged
   across arms.

## Cost ballpark (estimate, not a quote)

Prior small-task pilots billed roughly $0.0013–$0.0021 per cell on their model
(`benchmarks/reports/agent-pilot.md`, `agent-pilot-2.md`). The workflow cases are larger
(12–28-turn caps, two pinned-repository tasks), so budget roughly $0.002–$0.01 per cell:
**~$0.03–$0.16 for the 16 cells (estimate)**. The proposed `$0.25` cap has headroom over that
ballpark and hard-stops the run if crossed; provider-reported cost only (no local price table),
and a run whose provider reports no cost stops under the dollar cap by the runner's existing rule.

## Recommended live command (only after approval; not executed here)

```sh
PI_CI_PILOT_APPROVED=1 node benchmarks/agents/runner.ts --suite workflow --arms S0,S,CE,CF \
  --baseline-package-root <git checkout at 4f48aec221d2df4c568a6f599248420064c87cd918bdeba81a072d2bf333c39b> \
  --approve-workspaces --keep-raw \
  --model opencode-go/deepseek-v4.1-flash --provider opencode-go --thinking high \
  --repetitions 1 --max-attempts 16 --budget-usd 0.25 \
  --out "$(mktemp -d)/context-live"
```

One repetition is a screening read, not a verdict: report per-arm `adoption` (search share,
resolved modes, multi-intent, `activitySearchCalls`/`activityGetCalls` for CF),
turns/tokens/cache/cost per verified pass, pre-mutation spend, and pass counts with their
sample sizes, and treat intervals crossing zero as no measured effect. Add repetitions only
under a fresh, larger cap.

**Measured vs unmeasured for the new gates.** Measured indirectly through the existing
per-cell record: turns, input/output/cacheRead/cacheWrite tokens, cost, verified pass,
`toolCallsByName`/`toolSequence` (incl. activity calls), `searchAdoption`, `filesRead` and
`argumentCounts` read counts — a reuse/sufficiency effect shows up there as fewer turns/tokens
or fewer repeated reads/searches. **Not** measured: there are no dedicated reuse-counter or
sufficiency-bucket metrics in this harness and no read-reuse marker is invented for the
screen; CF's `contextReuse` effect is therefore only readable indirectly, and a sufficiency
verdict needs the P1b instrumentation (§17) before any promotion claim.
