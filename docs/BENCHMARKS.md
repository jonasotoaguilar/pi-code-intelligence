# Benchmark and evaluation protocol

Status: protocol only. No local or paid agent benchmark has been run. Externally reported benchmark numbers are not results achieved by this project.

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

Build small deterministic repositories (TS/JS first, add Python/Rust/Go fixtures for supported provider coverage). Version each fixture, seed known symbols, string dispatch, alias imports, dynamic relationships, tests with duplicate names, changed contracts and errors. Gold evidence is manually verified against source. Include unindexed/config files, false-positive lexical matches and no-gold tasks. Use public retrieval sets where licensing/availability permits: [Agent Retrieval Bench (paper)](https://arxiv.org/abs/2607.24882), [SWE-Explore](https://arxiv.org/abs/2606.07297), [SWE-bench](https://www.swebench.com/), [ContextBench](https://arxiv.org/abs/2602.05892). Pin exact versions and document scoring; don't mix results from distinct datasets as comparable. Numbers published by those papers are the authors' own and are not results of this project; confirm dataset versions, splits and retrieval budgets in B01 before quoting any of them.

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
| B1 | Same Pi + conventional CodeGraph exposure, no plugin optimization |
| B2 | Metadata only |
| B3 | Unified Explore + native-compatible Read/Grep |
| B4 | Hybrid retrieval, ranking, adaptive expansion |
| B5 | Auto-augmentation, no execution substitution |
| B6 | Scoped prefetch and role policies |
| B7 | Agent-oriented outputs |
| B8 | Incremental results and recall |
| B9 | Cross-agent handoff (P1) |
| B10 | Best validated combined configuration |

These are staged candidates, not a mandatory cumulative schedule. Run targeted ablations with all else fixed: graph vs no graph; metadata vs replacement; augmented vs replacement; output original vs external command-output optimizer vs own safe/adaptive; deltas off/on; prefetch off/on; prompt off/global/role; role policy independently of prompt. Alternative structural, language-server and textual retrieval providers compare under same task, interface and retrieval budget when possible, not as a different whole harness. Separate external optimizer integration effects from model and command changes. Do not claim parity if graph arms expose different capabilities or guidance.

Interface variants: I0 native schema/description/output; I1 description only; I2 schema simplification; I3 compact output; I4 semantic delta; I5 adaptive output; I6 model-specific profile. For prompts P0 no extra guidance, P1 global, P2 role, P3 model adjustment; keep execution policies fixed. Measure tool selection and valid arguments separately from quality. Compare output formats on equivalent data (text/Markdown/JSON/TOON when applicable) using actual tokenizers or labeled estimates. Include ambiguous symbols, errors, unchanged failing tests, removed-window commits, result recall and exact edit anchors.

## 4. Reproducibility

Each run records Git commit and fixture snapshot including dirty data, task ID/prompt hash, allowed tools, exact host/provider/model/version, reasoning setting, config/asset/schema hashes, graph/provider version, tool list and effective metadata, environment/OS/hardware, seed if supported, cache condition, index state, timestamps and pricing assumptions. Randomize or counterbalance A/B order with fixed schedule; isolate sessions, worktrees, agent config, caches and daemons, clean up at end. Cold index and warm index separate; note filesystem cache may remain. Avoid ambient extensions and personal data unless measuring actual user environment with explicit consent. Pin dependency lockfiles. Use equivalent task verifier for every variant and identical resource/timeout limits. Retain failures/timeouts, don't discard slow failed runs. Track quota/rate limit failures separately; predefined exclusion rules only. If a provider model changes, stop pair or label incomparable. Model determinism not guaranteed: repetitions and holdout are required.

Use actual Pi RPC on pinned version ([docs](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)); fake provider for schema/payload/permission tests. Save transcript IDs, patch, independent test output and run manifest. No model grading as sole verifier. Use deterministic tests, gold ranges, semantic assertions and blind human review where needed. Track side effects/cleanup. Child sessions have task IDs and parent call correlation; count aggregate tokens and actual wall-clock critical path rather than sum of parallel durations.

## 5. Metrics and formulas

- Success rate = verified tasks passed / all attempted tasks. Include partial and timeout as separate diagnostics, not successes.
- Cost per success = sum of **all** attempts' billed/estimated costs / number verified successes; undefined if zero successes. Distinguish billed vs price-derived. Include cache reads/writes, uncached input, output and reasoning according to provider accounting; avoid double counting reasoning if included in output. Record price timestamp, provider tier and units. Subscription/allowance costs require separate token-usage proxy rather than fabricated billing.
- Wall time = task start through final agent completion; report index prep separately and inclusive end-to-end, verification time separately, cold/warm strata. Report p50/p95 and paired differences. No sum of overlapping tool calls as wall time.
- Model turns, model tool calls, nested calls, backend calls and actual executions separate. Tool selection ratio is diagnostic only.
- Retrieval recall@k = relevant gold items in top k / total gold; precision@k = relevant retrieved / retrieved count; MRR = mean reciprocal rank first gold; report file and symbol/range recall separately; token-budgeted recall using exact same budget. For no-gold assess correct abstention separately. Relation precision compares verified relation types, not just matching file names.
- Redundancy rate = repeated comparable operations / eligible operations; unchanged rate = same normalized results / repeated operations; redundant tokens = repeatable content eligible for omission with visible baseline. Delta ratio = rendered incremental bytes/tokens / full equivalent output. Recovery/reexecution counts include reasons.
- Output savings = original model-visible tokens minus candidate model-visible tokens, separate from provider usage; actual token counts by tokenizer where available, estimates labeled. Extra enrichment, prompts, metadata and recall overhead included in end-to-end totals.
- Safety: hidden failures, incorrect status, unauthorized reads/writes, stale/cross-worktree delivery, wrong source anchor, lost structured data, false equivalence, skipped required command, leaked secrets: zero tolerance in deterministic fixtures. Report counts explicitly.

## 6. Gates and statistical treatment

Hard gates: all safety fixtures pass, native semantics preserved, no hidden failure/false success, exact-source edit integrity, no permission bypass, no cross-worktree evidence, truthful completeness, no unapproved command reuse. A variant that fails hard gates stays disabled regardless of savings.

Proposed live decision policy (pre-register per experiment): success rate non-inferiority margin 5 percentage points, no material degradation in task-class outcomes, positive paired effect in cost per success and/or latency, no unacceptable regression in the other primary metric. Use paired bootstrap intervals over task IDs (cluster repetitions by task), report sample sizes and intervals; small pilots are exploratory, not proof of non-inferiority. If interval crosses unacceptable loss, keep opt-in or collect more evidence. For rare safety events use deterministic adversarial tests, not only aggregate statistics. Compare medians/tails and per-model strata, avoid pooling model effects. A feature valuable only on one model can have opt-in profile, not universal default.

Directional targets versus agreed baseline: 40% fewer exploration calls, 25% fewer turns, 20% fewer input tokens and wall time, 50% fewer redundant result tokens, no material quality degradation. Targets are hypotheses. Do not force adoption or manipulate thresholds to reach them. Optimize cost/time per correctly solved task first. Include false positives, increased output from enrichment, prompt cache regression, latency and recovery overhead.

## 7. Replay and offline fixtures

Replay **captured** raw/received outputs through adapters and recorded read-only queries against original pinned snapshots. Do not reexecute arbitrary historical Bash, tests or side-effect commands. For a query whose snapshot is absent, label replay approximate or skip. Compare normalized records and rendered output, semantic fidelity, recall, latency, bytes and token estimates. Replay can show retrieval/output differences but cannot prove the same model would take a different next action; live microtasks and L4 establish that. For delta tests replay sequence with explicit visibility epochs, branch/compaction transitions, parallel order, missing capture. For patch fidelity apply saved patches only in disposable authorized fixtures and verify. Use synthetic paths/secret strings, not private user data in public fixtures.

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

Future runner writes JSONL events and Markdown report (all runner code `.ts`). Proposed manifest fields: runId, taskId, variant, repeat, hostVersion, providerVersion, modelId, reasoning, configHash, toolSchemaHash, fixtureCommit, snapshotHash, indexState, cacheState, start/end, outcome, verifier, actualUsage/estimatedUsage, costType, priceSource, eventsPath, patchHash, exclusions, errors. Store report artifacts outside runtime package; no raw private prompts/code by default. Report includes hypothesis, exact command, versions, baseline/variant, task counts, failure classes, quality gate, per-metric effects and intervals, negative findings, limitations and recommendation (enable/opt-in/reject). Keep original data for reproducibility subject to retention and privacy. No report generated by this documentation handoff represents executed benchmarks.

## 9. Compound shell evaluation

Run the [SH-01..13 fixture suite](SHELL_EXECUTION.md#6-acceptance-fixtures-and-methodology) before evaluating shell output changes. Compare native Pi, an optional external command-output optimizer in isolation, safe native post-execution shaping and compound-aware shaping. Stratify by simple, pipeline, sequential independent batch, conditional, mixed and opaque/parallel scripts. Record original command identity, aggregate exit, observable child report status, process count, side effects, capture completeness, attribution precision, opaque fallback rate, rendered tokens, recall/reexecution and interpretation accuracy. Zero incorrect per-child statuses, changed pipeline data, lost failures or unauthorized operations. Replay recorded outputs only; never execute arbitrary archived scripts.
