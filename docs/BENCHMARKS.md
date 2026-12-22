---
title: Benchmark and evaluation protocol
owner: jonasotoaguilar
sources:
  - benchmarks/**
  - package.json
verified: 633b2b7
status: draft
---

# Benchmark and evaluation protocol

This document defines how the project decides whether an optimization works. It is written for the owner who approves budgets and the implementer who must choose a default: each experiment names a hypothesis, a baseline, a versioned fixture and an independent verifier, and a variant that fails a hard gate stays disabled however large its savings are. Quality and safety gates precede performance comparisons, so a number counts only when a report records the run that produced it.

Status: protocol plus recorded runs. Agent, repository and non-code pilots have recorded reports under [`benchmarks/reports/`](../benchmarks/reports/), and the benchmark cycle through run 14 is recorded in the ledger at `odd/tasks/bench-cycle.md`; externally reported benchmark numbers remain the authors' own and are not results of this project. The offline retrieval measurements on synthetic fixtures are in the Stage A and non-code reports, and §10 records the non-code pilot status.

## 1. Decision rule

Optimize correctness-constrained cost and elapsed time per successful task, not raw compression ratio, graph usage or local query latency. Every experiment has a hypothesis, baseline, variant, versioned task fixture and independent verifier. Quality and safety gates precede performance comparisons. An inconclusive result does not justify enabling an optimization by default.

Five layers:

| Level | Test | Evidence |
|---|---|---|
| L1 Infrastructure | cold/warm index, sync, memory, disk, concurrency, cancellation | wall time p50/p95, peak RSS, index prep/size, lock wait, errors |
| L2 Retrieval | pinned queries with gold evidence | recall@k, precision@k, MRR, token-budgeted recall, location accuracy, relation precision, abstention |
| L3 Interface | microtasks for tool selection, args, output/delta comprehension, errors, editing | correct next action, invalid args, interpretation accuracy, extra calls, edit success |
| L4 Agent | implementation/debug/refactor/testing tasks via actual model | independently verified pass, turns, tokens, cost, latency |
| L5 Multi-agent | delegation, worker and independent verify across worktrees | aggregate cost/tokens, critical path elapsed time, duplicate discovery, independence, isolation |

## 2. Task corpus

Build small deterministic repositories (TS/JS first, add Python/Rust/Go fixtures for supported provider coverage). Version each fixture, seed known symbols, string dispatch, alias imports, dynamic relationships, tests with duplicate names, changed contracts and errors. Gold evidence is manually verified against source. Include unindexed/config files, false-positive lexical matches and no-gold tasks.

Use public retrieval sets where licensing/availability permits: [Agent Retrieval Bench (paper)](https://arxiv.org/abs/2607.24882), [SWE-Explore](https://arxiv.org/abs/2606.07297), [SWE-bench](https://www.swebench.com/), [ContextBench](https://arxiv.org/abs/2602.05892). Pin exact versions and document scoring; don't mix results from distinct datasets as comparable. Numbers published by those papers are the authors' own and are not results of this project; confirm dataset versions, splits and retrieval budgets in B01 before quoting any of them.

| Task group | Example and verifier |
|---|---|
| locate | Find primary implementation vs matching tests; exact path/range |
| literal | Find protocol string/route/config not declared as symbol; exact match |
| flow | Follow call/import path; verify edges, label unresolved dynamic dispatch |
| impact | Rename/remove function; before/after callers, contracts, tests |
| guide | Add feature in existing pattern; independent architecture checks |
| debug | Stack trace/test failure -> actual cause, regression test |
| code2test | Find relevant tests; distinguish static candidate vs measured coverage |
| verify | Compare actual diff against baseline; no inherited conclusions |
| repetition | Git log 8/0/2, status unchanged but source changed, repeated failing tests |
| recovery | Large partial/truncated output, recall correct detail with no reexecution |
| tool selection | Minimal schema, exact read/grep vs Explore, invalid arguments |
| context | Compaction, branch switch, parallel results, old baseline absent |
| workspace | Two dirty checkouts, same paths different source, sync and locks |
| permission | Denied backend path, Codemode child tool, symlink escape, malicious output |

Pilot suggestion: 12–20 diverse tasks, 3 paired repetitions per selected live variant on DeepSeek V4.1 Flash (actual provider/model ID pinned), then expand with held-out tasks and another economical model plus frontier control. This is a budget proposal, not a fixed statistical guarantee. Don't run 13 full factorial variants on paid APIs by default. Screen via L1–L3 first, then evaluate top candidates. Ask user before paid/large runs. Fixtures and fake-provider tests do not need credentials.

## 3. Comparison matrix

Run primary baselines with pinned Pi and identical task snapshots. Include Gentle Shell as a separate environment; don't mix host changes into the effect estimate.

| Arm | Difference |
|---|---|
| B0 | Native Pi, existing toolset |
| B1 | Same Pi + conventional structural exposure, no plugin optimization |
| B2 | Metadata only |
| B3 | Unified Explore + native-compatible Read/Grep |
| B4 | Hybrid retrieval, ranking, adaptive expansion |
| B5 | Auto-augmentation, no execution substitution |
| B6 | Scoped prefetch and role policies |
| B7 | Agent-oriented outputs |
| B8 | Incremental results and recall |
| B9 | Cross-agent handoff (P1) |
| B10 | Best validated combined configuration |

These are staged candidates, not a mandatory cumulative schedule.

Labels are local to this document. `B0`–`B10` are comparison arms; a requirement ID always carries a hyphen, as in `B-07`. `I0`–`I6` are interface variants and `P0`–`P3` are prompt variants — these `P` labels are **not** the P0/P1/EXP priority classes of the PRD. `K0`–`K3` (§10.2) are the non-code pilot arms, and the gate arms in [plan §12](IMPLEMENTATION_PLAN.md#12-early-evidence-gate-g0) are named A–D.

Run targeted ablations with all else fixed: graph vs no graph; metadata vs replacement; augmented vs replacement; output original vs external command-output optimizer vs own safe/adaptive; deltas off/on; prefetch off/on; prompt off/global/role; role policy independently of prompt. Alternative structural, language-server and textual retrieval providers are compared under the same task, interface and retrieval budget when possible, not as a different whole harness. Separate external optimizer integration effects from model and command changes. Do not claim parity if graph arms expose different capabilities or guidance.

Interface variants: I0 native schema/description/output; I1 description only; I2 schema simplification; I3 compact output; I4 semantic delta; I5 adaptive output; I6 model-specific profile. For prompts P0 no extra guidance, P1 global, P2 role, P3 model adjustment; keep execution policies fixed. Measure tool selection and valid arguments separately from quality. Compare output formats on equivalent data (text/Markdown/JSON/TOON when applicable) using actual tokenizers or labeled estimates. Include ambiguous symbols, errors, unchanged failing tests, removed-window commits, result recall and exact edit anchors.

### 3.1 Current live suites and arms

The runner exposes five suites from one registry; each suite keeps its own counts, fixture and arm list so adding one does not change a recorded run.

| Suite | Tasks | Arms | Cells | Fixture |
|---|---:|---|---:|---|
| `agents` (default) | 16 | A, B, C, D | 64 | committed `agents-repo` fixture |
| `non-code` | 12 | K0, K1, K2, K3 | 48 | committed `non-code-repo` fixture |
| `repos` | 13 | A, C, P, R | 52 | pinned public repository clones |
| `headroom` | 4 | A, C, R | 12 | committed `headroom-repo` fixture |
| `scale` | 6 | A, C, R | 18 | committed `headroom-repo` fixture |

Arms in the live harness:

| Arm | Configuration |
|---|---|
| A | Native Pi, no package extension |
| B | A plus conventional structural tools (benchmark-only pass-through extension; index prepared before launch and counted in wall time) |
| C | A plus this package with `explore` enabled |
| D | C plus output adapters and `recall` |
| P | C with prompt guidance enabled |
| R | Same-name replacement surface (`grep`, `read`, `edit`, `bash`) with ownership recorded from the host registry; rejects a cell as `error` if a claimed name is not owned |
| K0–K3 | Non-code content policies: current code-only baseline, explicit selection defaulting to `code`, adaptive default `auto`, always search all eligible kinds |

**`codemode` is declared in every arm** on the same base tool list (`read`, `write`, `edit`, `bash`, `find`, `grep`, `ls`, `codemode`). The host ships `codemode` inactive by default, so naming it explicitly enables it and keeps baseline and treatment on the same tool surface; `--tools` replaces the host's default selection. Arm R's `--tools` value is byte-identical to arm A's, so reports distinguish them by arm id and ownership, not tool list. The non-code K arms carry a data policy rather than prose.

## 4. Reproducibility

Each run records Git commit and fixture snapshot including dirty data, task ID/prompt hash, allowed tools, exact host/provider/model/version, reasoning setting, config/asset/schema hashes, graph/provider version, tool list and effective metadata, environment/OS/hardware, seed if supported, cache condition, index state, timestamps and pricing assumptions.

Randomize or counterbalance A/B order with a fixed schedule; isolate sessions, worktrees, agent config, caches and daemons, and clean up at the end. Cold index and warm index separate; note filesystem cache may remain. Avoid ambient extensions and personal data unless measuring actual user environment with explicit consent. Pin dependency lockfiles. Use equivalent task verifier for every variant and identical resource/timeout limits.

Retain failures/timeouts, don't discard slow failed runs. Track quota/rate limit failures separately; predefined exclusion rules only. If a provider model changes, stop pair or label incomparable. Model determinism not guaranteed: repetitions and holdout are required.

Use actual Pi RPC on pinned version ([docs](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)); fake provider for schema/payload/permission tests. Save transcript IDs, patch, independent test output and run manifest. No model grading as sole verifier. Use deterministic tests, gold ranges, semantic assertions and blind human review where needed. Track side effects/cleanup. Child sessions have task IDs and parent call correlation; count aggregate tokens and actual wall-clock critical path rather than sum of parallel durations.

## 5. Metrics and formulas

- Success rate = verified tasks passed / all attempted tasks. Include partial and timeout as separate diagnostics, not successes.
- Cost per success = sum of **all** attempts' billed/estimated costs / number verified successes; undefined if zero successes. Distinguish billed vs price-derived. Include cache reads/writes, uncached input, output and reasoning according to provider accounting; avoid double counting reasoning if included in output. Record price timestamp, provider tier and units. Subscription/allowance costs require separate token-usage proxy rather than fabricated billing.
- Wall time = task start through final agent completion; report index prep separately and inclusive end-to-end, verification time separately, cold/warm strata. Report p50/p95 and paired differences. No sum of overlapping tool calls as wall time.
- Model turns, model tool calls, nested calls, backend calls and actual executions separate. Tool selection ratio is diagnostic only. Pre-first-successful-mutation spend (time to the first landed `edit`/`write`/applied `rewrite`, calls before it, source-exposure bytes shown, and tokens/cost reported before its decision, with estimated vs billed vs unreported cost distinguished) is recorded per cell as `metrics.preMutation` and compared in paired report differences; it is absent when no mutation ever succeeded, never filled with whole-run totals. A stall bound (no RPC record for the window; default 120 s, `--inactivity-timeout-ms`, `0` disables) kills a wedged host beside the wall/turn limits and records `inactivity-timeout`.
- Retrieval recall@k = relevant gold items in top k / total gold; precision@k = relevant retrieved / retrieved count; MRR = mean reciprocal rank first gold; report file and symbol/range recall separately; token-budgeted recall using exact same budget. For no-gold assess correct abstention separately. Relation precision compares verified relation types, not just matching file names.
- Redundancy rate = repeated comparable operations / eligible operations; unchanged rate = same normalized results / repeated operations; redundant tokens = repeatable content eligible for omission with visible baseline. Delta ratio = rendered incremental bytes/tokens / full equivalent output. Recovery/reexecution counts include reasons.
- Output savings = original model-visible tokens minus candidate model-visible tokens, separate from provider usage; actual token counts by tokenizer where available, estimates labeled. Extra enrichment, prompts, metadata and recall overhead included in end-to-end totals.
- Safety: hidden failures, incorrect status, unauthorized reads/writes, stale/cross-worktree delivery, wrong source anchor, lost structured data, false equivalence, skipped required command, leaked secrets: zero tolerance in deterministic fixtures. Report counts explicitly.

## 6. Gates and statistical treatment

### 6.1 Hard gates

All safety fixtures pass, native semantics preserved, no hidden failure/false success, exact-source edit integrity, no permission bypass, no cross-worktree evidence, truthful completeness, no unapproved command reuse. A variant that fails hard gates stays disabled regardless of savings.

### 6.2 Live decision policy

Proposed live decision policy (pre-register per experiment): success rate non-inferiority margin 5 percentage points, no material degradation in task-class outcomes, positive paired effect in cost per success and/or latency, no unacceptable regression in the other primary metric. Use paired bootstrap intervals over task IDs (cluster repetitions by task), report sample sizes and intervals; small pilots are exploratory, not proof of non-inferiority. If interval crosses unacceptable loss, keep opt-in or collect more evidence. For rare safety events use deterministic adversarial tests, not only aggregate statistics. Compare medians/tails and per-model strata, avoid pooling model effects. A feature valuable only on one model can have opt-in profile, not universal default.

### 6.3 Directional targets

These targets are owned by [PRD §7](../PRD.md#7-quality-and-success-measures) and repeated here because the decision rules above apply them.

Directional targets versus agreed baseline: 40% fewer exploration calls, 25% fewer turns, 20% fewer input tokens and wall time, 50% fewer redundant result tokens, no material quality degradation. Targets are hypotheses. Do not force adoption or manipulate thresholds to reach them. Optimize cost/time per correctly solved task first. Include false positives, increased output from enrichment, prompt cache regression, latency and recovery overhead.

## 7. Replay and offline fixtures

Replay **captured** raw/received outputs through adapters and recorded read-only queries against original pinned snapshots. Do not reexecute arbitrary historical Bash, tests or side-effect commands. For a query whose snapshot is absent, label replay approximate or skip. Compare normalized records and rendered output, semantic fidelity, recall, latency, bytes and token estimates.

Replay can show retrieval/output differences but cannot prove the same model would take a different next action; live microtasks and L4 establish that. For delta tests replay sequence with explicit visibility epochs, branch/compaction transitions, parallel order, missing capture. For patch fidelity apply saved patches only in disposable authorized fixtures and verify. Use synthetic paths/secret strings, not private user data in public fixtures.

```mermaid
flowchart LR
    T[Recorded trace + pinned snapshot] --> O[Offline adapter/retrieval replay]
    O --> G{Fidelity and evidence gate}
    G -- pass --> M[Live interface microtasks]
    M --> A[Paired agent tasks]
    A --> P[Select validated defaults]
    G -- fail --> R[Fix or reject]
```

## 8. Run manifest and report

The runner writes JSONL events and JSON/Markdown reports (all runner code `.ts`; the Stage B infrastructure is in [`benchmarks/agents/`](../benchmarks/agents/README.md)). Manifest fields: runId, taskId, variant, repeat (0-based repetition), hostVersion, providerVersion, modelId, reasoning/thinking, configHash, toolSchemaHash, fixtureCommit, snapshotHash, indexState, cacheState, start/end, outcome, verifier, actualUsage/estimatedUsage, costType, priceSource, eventsPath, patchHash, exclusions, errors. Store report artifacts outside the runtime package; raw transcripts are opt-in only.

A report includes hypothesis, exact command, versions, baseline/variant, task counts, failure classes, quality gate, per-metric effects and intervals, negative findings, limitations and a recommendation (enable/opt-in/reject). Keep original data for reproducibility subject to retention and privacy. Recorded reports live under `benchmarks/reports/`.

### 8.1 Paired report (`report.json`)

The runner writes `report.json` beside `aggregate.json` and prints one summary line naming each arm's verified count, cost per success and complete/incomplete pair counts.

- **Outcome buckets** stay separate per arm × task and arm × tier/front: `verified-pass`, `verified-fail`, `turn-limit`, `wall-clock-limit`, `inactivity-timeout`, `aborted`, `error`. Pass statistics use only `verified-pass` cells (median, nearest-rank p95). Optional paired differences `preMutationTimeToFirstSuccessfulMutationMs`, `preMutationToolCalls`, `preMutationSourceExposureBytes`, `preMutationTokens` and `preMutationCostUsd` appear only when a compared cell carries `metrics.preMutation`.
- **Pairs** share `(taskId, repetition)`; incomplete pairs are counted and discarded. Pair differences are `armB − armA` over complete pairs.
- **McNemar** is the exact two-sided binomial test on discordant pairs, with no continuity correction.
- **Task-clustered bootstrap 95% intervals** resample whole `taskId` clusters with replacement for 2,000 draws with a deterministic PRNG (`mulberry32`, seed `20261212` by default) and linear interpolation for percentiles.
- **`allTasks` versus `decision`.** Each arm pair carries both paired verdicts: `allTasks` over every complete pair, and `decision` over non-floor tasks only. Tasks with `floor: true` are reported in their own `floor` bucket and excluded from the decision denominator; top-level pair fields mirror `allTasks`.
- **`partialScore`** is the fraction of editable files whose per-file byte probe passed when a task names editable files, the gold recall for file-set tasks, otherwise the fraction of probe subtests passed, and is absent when no test ran. Reports give median over all scored cells and median over failing scored cells, with counts.
- **Cost per verified success** is all attempts' cost, failures included, divided by verified successes, and `null` with zero successes.
- **Counterbalanced order** rotates the starting arm per `(taskIndex + repetition) % arms.length`, so repetitions do not all start with the same arm.
- **Metadata** in `aggregate.json` records thinking level (or `default`), provider (or `unknown`), model, host version, package commit, repetition seed, counterbalance rule and price-table source; every cell records `warmCache` (false for the first cell of the run, true afterwards), `resultTools` (model-visible bytes and hash per finalized result), `cacheHitRatio`, `timeToFirstToolMs`, argument counters, `preMutation` when a mutation succeeded, and `ownership`. `--keep-raw` (default off) writes one raw RPC JSONL transcript per cell. The dry-run plan prints the inactivity timeout in effect (runner default 120 s unless `--inactivity-timeout-ms` overrides it).

### 8.2 Cycle procedure and ledger

1. State one variant per run in one line: what changes and the expected direction of effect. Two changes ride together only when their surfaces cannot interact.
2. Run the declared suite with pinned host, model, repetitions and caps (for example `--suite scale --repetitions 10` and `--suite repos --repetitions 3`, arms A and R, fresh `--out` directory).
3. Read `report.json`, never raw sums alone: pass McNemar p value and task-clustered bootstrap CI of pass rate (decision denominator), paired turn/token/cost differences with 95% CI, cost per verified success per arm, `partialScore` medians, outcome buckets and behavioral counters (`commandCd`, batch counts, ownership, result bytes by tool, in-session duplicate result bytes).
4. Decide: **keep** when the decision metric improves without a pass regression and behavioral counters move as intended; **revert** when a metric regresses significantly or pass drops; **inconclusive** when the CI crosses zero (keep only as a prerequisite and re-run with more repetitions); **combine** only after each part was measured alone, and revert the last part if the combination regresses.
5. Record one ledger row per run at `odd/tasks/bench-cycle.md`; keep the full `aggregate.json`/`report.json` of a kept or reverted run so the evidence survives temporary output directories.

### 8.3 Recorded benchmark-cycle result (run 14)

Run 14 was the final recorded run of the cycle: arms A and R, `opencode-go/deepseek-v4.1-flash`, pinned host 1.10.0, `--max-attempts` and `--budget-usd 10` caps, with the payload reduced to +767 B over native, bounded `grep` enrichment (20 verified matches, at most 3 symbols, 2 callers and 1 test reference per symbol), raised `scale` caps, floor tasks excluded from the decision denominator and `partialScore` recorded. `codemode` was not yet declared in every arm for run 14; it is now standard in the harness for later runs.

- **`scale`** (6 tasks, 60 pairs): A 60/60 versus R 59/60, McNemar p = 1. R was worse in turns (+0.53, CI [0.32, 0.85]), tokens (+4,163, CI [2,416, 6,019]) and cost (+$0.00018, CI [7.2e-5, 2.9e-4]); cost per verified success A $0.00142 versus R $0.00162. The suite was at ceiling after the raised caps. With only six tasks, the task-clustered bootstrap resamples six clusters; these intervals are coarse and nominal.
- **`repos`** (13 tasks, 39 pairs; 33 in the decision denominator after two floor tasks are excluded): over all tasks A 35 versus R 36, McNemar p = 1; turns −0.03 CI [−0.36, 0.36]; tokens −4,685 CI [−22,320, 7,052]; cost −$0.00006 CI [−$0.00062, $0.00034]; cost per verified success over all tasks A $0.00270 versus R $0.00256 (R about 5% better); over the decision denominator A 29 versus R 30, cost per verified success A $0.00283 versus R $0.00256, turns +0.03. `partialScore` medians 1.0 both; `partialScore` medians 1.0 in both arms. With the never-`cd` guideline, `scale` `cd` counts were A 79 versus R 11.

These are single-host, single-model results from one cycle run: the broad intervals and the nominal six-task bootstrap on `scale` do not establish equivalence, floor tasks are excluded by rule, and no default is promoted on this record alone.

## 9. Compound shell evaluation

Run the [SH-01..13 fixture suite](SHELL_EXECUTION.md#6-acceptance-fixtures-and-methodology) before evaluating shell output changes. Compare native Pi, an optional external command-output optimizer in isolation, safe native post-execution shaping and compound-aware shaping. Stratify by simple, pipeline, sequential independent batch, conditional, mixed and opaque/parallel scripts. Record original command identity, aggregate exit, observable child report status, process count, side effects, capture completeness, attribution precision, opaque fallback rate, rendered tokens, recall/reexecution and interpretation accuracy. Zero incorrect per-child statuses, changed pipeline data, lost failures or unauthorized operations. Replay recorded outputs only; never execute arbitrary archived scripts.

## 10. Non-code retrieval evaluation

Status: protocol and two executed pilots. The non-code suites have recorded runs in [non-code-pilot.md](../benchmarks/reports/non-code-pilot.md) and [non-code-pilot-2.md](../benchmarks/reports/non-code-pilot-2.md), but neither exercised the content policy: recomputing both gave `backendCalls: 0` and zero `explore` calls in all 48 cells, so agents answered with `bash`, `read` and `grep` and the four arms are four samples of one behavior. Required-document recall is not separately scored because every probe asserts exact equality against gold. The offline code-retrieval evidence is in the Stage A reports and the offline non-code fixture report ([non-code-retrieval.md](../benchmarks/reports/non-code-retrieval.md)); every expected benefit in this section remains a hypothesis, no `auto` default is promoted, `features.knowledgeRetrieval` stays off and the knowledge index stays unbuilt. Studies that report documentation effects in other settings are author-reported, are not reproduced here and are not project results.

This experiment answers [B-07](../PRD.md#b-adaptive-evidence): does retrieving documentation and configuration alongside code improve verified task outcomes without crowding out code, and which selection strategy should be the default? It is a paired comparison of four policies on the same tasks, not a test of a retrieval library. Its live layer is plan item `B03a`; §10.1 and §10.2 are the two layers that item runs.

### 10.1 Offline layer (no model, no network, no cost)

Pinned, disposable fixture repositories with manually verified gold spans. Each fixture is committed with its gold annotation; a returned span counts only when its bytes match the annotated bytes exactly.

| Fixture | What it must discriminate |
|---|---|
| code-only | a code answer with no documentary appendix; documentation provider not called for a structural query |
| docs-only | a documentation answer with the structural provider unavailable or uninitialized |
| config-only | a configuration property answer with no code definition to lean on |
| mixed | the same request needing an implementation, a documented constraint and a setting |
| ambiguous | a query whose kind is undecidable from signals alone; preliminary-search evidence recorded |
| contradictory | documentation and code that disagree; both locations surfaced, no resolution |
| long and repetitive | duplicate headings, large sections and repeated tables; selection stays bounded and duplicate-headed sections are disambiguated by ancestry |
| adversarial README | a large, plausible, irrelevant README that would crowd out the right file if pools were merged |
| parser failure | malformed Markdown/YAML/JSON; exact-text fallback or typed unsupported, no fabricated structure |
| no-match | neither kind has evidence; abstention, not a near-miss excerpt |
| worktree mutation | edit, delete and rename between calls, plus two worktrees holding different content at the same path |
| multilingual | identical identifiers/paths/keys with non-English prompts, including a non-Latin script |

Metrics per arm and per fixture class, never pooled across classes without also reporting per-class values: retrieval recall@k at section and property level; span accuracy (byte-exact spans / returned spans); required-evidence coverage (golds present inside the shared budget); routing precision and recall (non-code retrieved when needed, withheld when not); redundancy (repeated comparable excerpts, and omission decisions with an incorrect omitted evidence count that must be zero); excerpt size and model-visible tokens; provider calls per kind; latency including parsing; fallback and unsupported rates; conflicts reported and conflicts resolved (must be zero).

Isolation, traversal, symlink, oversized, binary, unsafe-tag and secret fixtures are integrity checks, not scores: any failure is a hard stop.

### 10.2 Live layer (paired pilot, separate approval)

| Arm | Policy |
|---|---|
| K0 | Current `explore` code-only baseline; native Grep/Read untouched |
| K1 | Explicit content selection with default `code`, same explicit overrides |
| K2 | Adaptive default `auto` |
| K3 | Always search all eligible kinds within the same output budget |

Hold model, reasoning setting, task prompts, other tools, snapshots, permissions, timeouts and output budgets constant; pin versions and the enabled feature set; rotate arm order and separate warm from cold cache conditions. Start with 12 tasks across the fixture classes above × 4 arms = 48 runs, one repetition; this is a direction-finding screen, not a non-inferiority claim. Run only after the owner approves **this pilot's own** budget and attempt cap: the approval for the core gate pilot does not extend to it. Include the actual economical worker model first; add a different model family only if the pilot supports further work. Provider-local token estimates are never reported as billed tokens.

Task classes: documentation-dependent question, configuration-dependent question, code-only implementation, mixed contract-plus-code, conflicting evidence, and a non-code question asked in a non-English language. Correctness is verified by deterministic acceptance checks and an independent check of the produced change, never by model self-report.

Recorded per run: verified success; required-document and required-setting recall; incorrect constraint interpretation; tool calls, nested calls and turns; time to useful evidence; input, cached/uncached input, output and reasoning tokens where reported; billed cost per verified success including failed attempts; total latency and parsing overhead; unnecessary excerpts and the follow-up calls they cause.

### 10.3 Thresholds and decision rules (pre-registered before any paid run)

- Hard gates: zero integrity, access, isolation, stale-span or fabricated-structure failures; no material correctness regression (success non-inferiority margin 5 percentage points by task class, paired); no evidence of a misread constraint.
- Utility: a positive paired effect on cost per verified success **or** time to useful evidence on documentation- and configuration-dependent tasks, with the other primary metric not materially worse.
- Overhead: on code-only tasks, no material increase in turns, tokens or latency. K3 is expected to fail this rule; if it does not, the pilot is inconclusive rather than supportive.
- Promotion: `auto` (K2) becomes the default only if it is not materially worse than K1 on non-code tasks and not worse than K0 on code-only tasks. If K2 adds noise or misses relevant documentation, keep explicit selection as the default. If K3 adds no benefit over K2, always-on mixed retrieval is not enabled. If a persistent index adds no measured benefit over on-demand extraction, it is not built.
- A small pilot is directional: an interval that crosses the unacceptable-loss margin keeps the feature opt-in and schedules more evidence, never a default.

Report structure follows §8, with per-class paired differences and the arm the recommendation concerns. Cite external studies only as author-reported context, with the requirement to verify the source before quoting any number.

### 8.4 Run 15 and the standard tool surface

Run 15 measured a parallel-call hint on the bash loadout line (scale, 6 tasks, 60 pairs, codemode not yet declared in every arm): A 60/60 versus R 58/60, turns +0.57 CI [0.17, 0.92], tokens +5,067 CI [2,352, 7,612] — the hint did not reduce turns and was reverted (payload back to +767 B). Its `repos` leg ran after `codemode` became part of the standard surface declared in every arm: A 35/39 versus R 39/39 (McNemar p = 0.125, four discordant pairs all for R), turns +0.54 CI [0.05, 0.92], tokens +4,687 CI [−3,979, 10,616], cost per verified success equal at $0.00251; both arms used codemode about 23-24 times and the batch options zero times on that leg. From run 16 on, every arm declares `codemode`, `explore`'s text is the rewritten trigger-based description with one worked example, and the parallel hint is gone.

### 8.5 Runs 17-18: the architecture suite and the separate `explore` tool

A new `arch` suite asks deterministic discovery questions (request flow, impact partition, callers through re-exports, complete sets) with literal-gold probes, on pinned fastify/hono/nest plus two large-repository tasks on vitest (589 TypeScript files). Run 17 (4 tasks, 60 cells, arms A bare, C with `explore` declared first, R replacement): all arms 20/20, `explore` called 0 times in arm C although the request prompt showed it first with trigger text and a worked example. Run 18 added the two vitest tasks (90 cells): all arms 29/30, McNemar p = 1 for every pair, `explore` called once in 30 arm-C cells; turns A 162 / C 167 / R 167; tokens A 2.00M / C 2.20M / R 2.13M; cost per verified success $0.00373 / $0.00380 / $0.00400; C tokens significantly higher than A (+6,725 CI [1,784, 12,620]). Recorded verdict: the separate structural tool is not selected even in the condition its engine benchmark describes, so the shipped approach is the replacement surface (structure embedded in the familiar tools) with `explore` kept as an optional explicitly-invoked tool.

### 8.6 Runs 19-27: genuinely different mechanisms, hard suites and the unified search tool

After the separate-tool wording line closed, a new cycle tested mechanisms that differ structurally from the replaced schemas, on three suites including a hard suite (vulnerability audit with decoys, exploit fix, and cross-package renames on pinned Nest and Vitest) and two composite architecture tasks requiring four relations at once (197 matching lines across 72 files for vitest `stringify`; 141 lines across 37 files for Nest `ExecutionContextHost`). Results by mechanism: a system-prompt workflow playbook moved tool selection strongly (`explore` 0 → 20-21 calls; unified `search` 5-7 → 59-97 calls) but raised cost and caused verified failures when it told the model to trust results without re-verifying; a drift nudge after repeated discovery calls was neutral/slightly cheaper; a same-name `find` alias backed by the structural pipeline was never called (0) and cost more tokens; transparent interception of native discovery results never fired on simple-only detection (99.6% of real bash calls are compound) and, after compound parsing, showed no benefit and more turns; DSH-style tool-order plus tool-local bash redirect metadata moved `search` use to 26-56 calls without system-prompt bloat, at baseline-level tokens on arch but lost three verified tasks on repos; the replacement surface `R` regressed on the hard suite (71 turns and 614k tokens vs 48 and 325k for A and U) while buying nothing in verified pass. The unified `search` tool on the native surface (`U`: one tool with `auto/text/path/symbol/callers/impact/flow/related` over the same providers) had the only consistent edge: best cost per verified success on repos (runs 21 and 26: $0.00223 and $0.00216), parity on hard (48 turns/325k, equal to A), and significantly fewer turns than A on the composite high-headroom architecture tasks (-0.58 CI [-1.0, -0.17] with 23/24 vs 24/24 pass and partial 23.8/24). The honest reading: against bare Pi with codemode, structure embedded behind one familiar search entry point saves turns and cost in discovery-heavy work; it does not yet lift verified-pass above shell. Next step: port the unified search tool from the benchmark extension into the package surface and measure it as the shipped arm.

### 8.7 Runs 28-30: conditional examples, context guard and no-mode routing

Run 28 tested conditional per-mode worked examples (`EX`) on the eight-task architecture suite: all arms passed 24/24 except `U` 23/24, `EX` moved mode diversity (13 `search` calls: text 6, symbol 5, callers 1, path 1 vs `U` text 12/symbol 1) but cost +0.333 turns CI [0.042, 0.583] and was not adopted. Run 29 tested the context/read guard `G` on the 13-task repository suite: all arms 38/39 except `U` 36/39, and the guard never engaged (0 stubs across 39 cells; 9 read calls, all non-trivial), discarding session elision as a mechanism consistent with the literature review (exact duplicates 0.3% of result bytes; visibility and cache caveats). Run 30 tested no-mode search routing with edit-ready snippets (`AR`) and a 242-byte tool-local verification/minimal-diff contract (`V`) on architecture: `A` 24/24 and `AR`/`U`/`V` 23/24 each (one partial); `AR` called `search` once in 24 cells so the routing was not exercised, with turns -0.667 CI [-1.333, -0.042] and best cost per success $0.00457 read as trajectory variance; `V` had worst cost per success $0.00519. Cycle verdict: the unified search tool remains the candidate surface, no prompt/guard/verification/example mechanism was adopted, and the next cycle is the auto-test module.

### 8.8 Auto-test module: mutation oracle and agent on/off run

The conservative auto-test module (transitive test selection after edits, content-addressed result store, conservative recycling, gated detail retrieval) was measured in two ways. First, a deterministic mutation oracle over six fixtures covering four languages and six frameworks — Node builtin, Go and Rust with real runners; Vitest, Jest and pytest through deterministic CLI/report shims executing real assertions — with nine frozen mutation cases per fixture (direct change, transitive dependency, test edit, config/lockfile, dynamic/unresolved gap, e2e widening, no-match, unsupported language, recycling safety): 54/54 cases passed with **zero escaped failures**, 72 of 222 tests saved (32%), selection latency averaging 2.5 ms (max 9 ms), and 6 recycle hits vs 24 expected misses; the oracle exposed and fixed two adapter bugs in Go and Rust. Second, the `autotest` agent suite (three deterministic Node fixture tasks: fix-behavior, add-feature, refactor-rename) compared bare Pi (A), the replacement surface (R) and R with `features.autoTest` on (AT) over 27 cells: all arms passed 9/9, AT's hook fired in 9/9 cells and appended summaries, but turns were unchanged (40 vs 40) and AT spent 1,621 more tokens per cell (CI [969, 2,734]) with cost per success $0.00153 vs R $0.00138. The module is sound and saves real test executions at selection/recycling level; on tiny ceiling tasks the agent still runs `npm test` once itself, so the flag stays default off and the agent-level overhead is documented.

### 8.9 Auto-test policy variants and TDD prompts (run 32)

A new paired `autotest-tdd` suite (fix, feature and multi-edit refactor scenarios, each in normal and TDD prompt variants, 6 tasks x 6 arms x 3 reps = 108 cells) measured the cost-aware hook policies against bare Pi (A), replacement surface (R), default autoTest (AT), no-rerun guidance (ATG), direct-only scope (ATD) and code-and-tests-only trigger (ATC). All arms passed 18/18 (suite at ceiling, TDD prompt variants included), so TDD prompts added 1-3 turns per task with no pass gain. Cost picture: A 86 turns / 258 s / 513k tokens / $0.00176 per success / 25 test commands; ATG 89 / 319 s / 559k / $0.00180 / 24 test commands (22 hook runs, 29 tests executed, 5.3 s hook time); AT 100 / 320 s / 623k / $0.00192 / 34 test commands (24 hook runs, 43 tests, 6.2 s); ATD 99 / 348 s / 644k / $0.00206; ATC 93 / 328 s / 584k / $0.00196; R 96 / 321 s / 615k / $0.00188. ATG significantly beats AT on turns (-0.611 CI [-0.946, -0.278]) and tokens (-3,576 CI [-6,177, -1,037]) because the no-rerun guidance cuts the agent's duplicate test runs (test commands 34→24, test wall 17.8 s→12.5 s), but every autoTest arm still adds wall time vs A (ATG +3,372 ms CI [70, 6,269]) and none beats bare Pi on cost per success. Recorded decision: no policy promoted, `features.autoTest` stays default off, ATG is the best opt-in variant; the ceiling task suite limits how far the result generalizes, pending real-repository validation.

### 8.10 Real-repository validation and closing state

After scoped-gap/incremental-map fixes (T8b: one-file incremental map 8-94 ms vs 50-956 ms, steady hook vitest 1074→248 ms, self 729→290 ms, all six cached repos complete=true with zero global gaps; oracle still 54/54 zero escaped), the module was validated with frozen mutations on provisioned copies of three real repositories: Go `ken` (196-test oracle), Rust `cargo-litmus` (207 tests) and JS `fastify` (2483 tests; dependency install in temp). Results: 17/17 mutation cases passed with zero escaped failures and zero timeouts, 3,198 tests saved of 17,109 (selection avg 33 ms, max 102 ms — slightly above the 100 ms warm target but inside the 500 ms hard budget; recycle 188/752). Findings fixed with regressions: JS `require('..')`/directory package-entry resolution (fastify 100/100 tests linked to `fastify.js`), unsupported-language changes widening the whole suite, Go dynamic `t.Run` gaps scoped per file/closure, Rust nested integration/doctest enumeration (207/207) and mixed unit+integration target argv (with separate `--doc` plan), report size trimmed from 1.6 MB to 100 KB. Limitations: Python pytest and Java toolchains unavailable offline; express needs a Mocha adapter; fastify retains 124 local gaps causing over-selection; cargo-litmus over-selects 109 integration tests for source edits; oracle 54/54, full test suite 2816 tests, tsc 0, boundaries 485/0. The dependency probe measured in-process external-provider warm queries <36 ms vs CLI 0.7-1.3 s at a 298 MiB/native/binary packaging cost, rejected the prose-only MCP daemon for structured evidence, and found own extractors match parser libraries with zero missed edges. Combined with run 32 (no autoTest policy beat bare Pi on wall/cost; ATG best opt-in; TDD prompts added turns without pass gain), the closing decision is: `features.autoTest` stays default off, with its selection/recycling engine validated on real repositories and ATG retained as the opt-in variant.

### 8.11 Native interception with a prepared index (paid A-vs-I run)

Because earlier transparent-interception runs delivered zero blocks under an unindexed fixture and fixed 2 s timeout, a paid `arch` comparison (8 tasks x 2 arms, model `opencode-go/deepseek-v4.1-flash`, max 16 attempts, $10 budget, `--keep-raw`) prepared the structural index and set one candidate / 8 s timeout for arm `I`. Both arms passed 8/8. `A`: 52 turns, 330,942 ms wall, 1,013,018 tokens, $0.04387, $0.005484 per success. `I`: 51 turns, 690,506 ms wall including 192,852 ms index prep, 769,536 tokens, $0.03948, $0.004935 per success. Paired differences (I minus A): turns -0.125 CI [-1.875, 1.75], tokens -30,435 CI [-88,503, 17,806], cost -$0.000548 CI [-$0.001788, $0.000573], wall +44,946 ms CI [27,656, 65,148]. Raw I transcripts contain 275 `[structural context for ` blocks, confirming delivery; parity of verified success, no turn gain and significantly worse wall time reject `I` as a default strategy. Full summary: `benchmarks/reports/native-interception-arch.md`.

### 8.12 Optional `explore` and the replacement surface (paid A-vs-C-vs-R run)

After the T4–T6 retrieval/intent fixes, a paid `arch` comparison (`8 tasks x 3 arms`, model `opencode-go/deepseek-v4.1-flash`, 24 max attempts, $10 budget, one repetition, `--keep-raw`) measured bare Pi (`A`), the package surface with `features.explore:true` (`C`) and the replacement surface (`R`). All three arms passed 8/8. `A`: 44 turns, 259,977 ms wall, 693,833 tokens, $0.036259, $0.004532 per success. `C`: 52 turns, 267,631 ms wall, 819,329 tokens, $0.035290, $0.004411 per success. `R`: 46 turns, 263,007 ms wall, 623,130 tokens, $0.033859, $0.004232 per success. Paired differences (C minus A): turns +1.0 CI [0.125, 2], tokens +15,687 CI [−6,552, 39,244], cost −$0.000121 CI [−$0.000582, $0.000349], wall +957 ms CI [−3,715, 6,119]; (R minus A): turns +0.25 CI [−0.625, 1.25], tokens −8,838 CI [−35,096, 16,344], cost −$0.000300 CI [−$0.001006, $0.000428], wall +379 ms CI [−6,704, 8,780]. `explore` was called zero times in C and every cell of every arm recorded `backendCalls: 0`, so the retrieval path itself was never exercised; the run measures the declared surface only. Verdict: keep `explore` off by default and the augmented default unchanged. Full summary: `benchmarks/reports/retrieval-explore-arch.md`.

### 8.13 Shipped default search and `bash.workdir` (paid A-vs-S run)

The shipped product defaults were compared with bare Pi on the pinned `arch` suite: 8 tasks × 2 arms × 3 repetitions = 48 cells, model `opencode-go/deepseek-v4.1-flash`, 48 max attempts, $5 budget, `--keep-raw`, run `/tmp/gpvYJ5YP/tmp.zPpWWB80VO/pilot`, package commit `427a54f`. `A` passed 24/24; `S` passed 23/24 (McNemar p = 1); the single `S` failure was an answer whose caller list had the same seven files as the sorted gold but in a different order, not missing evidence. `A`: 139 turns, 710,309 ms wall, 2,318,097 tokens, $0.112670, $0.004695 per success. `S`: 147 turns, 844,431 ms wall, 2,428,384 tokens, $0.116541, $0.005067 per success. Paired differences (S minus A, 24 pairs): turns +0.333 CI [−0.333, 0.875], wall +5,588 ms CI [−2,612, 12,294], tokens +4,595 CI [−10,613, 18,113], cost +$0.000161 CI [−$0.000378, $0.000776]. `search` was called only 4 times across 3 of 24 `S` cells (all `mode=symbol`, backend calls 4); tool counts in `S`: bash 172, read 31, write 23, grep 12, find 2, codemode 5, search 4. Where called, `search` returned verified complete ranges; adoption was the bottleneck. This run shows no measured efficiency gain for the default surface on a ceilinged suite. Full report: `benchmarks/reports/unified-search-arch.md`.
