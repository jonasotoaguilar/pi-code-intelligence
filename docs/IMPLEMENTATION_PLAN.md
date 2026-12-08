# Implementation plan and requirement traceability

Task status is tracked in section 11; items not listed there are **pending**. The package is scaffolded (SPIKE-01 static part, F01, F02 done); no retrieval, output or storage feature exists yet. Execute against the actual repository and pinned runtimes. Read [PRD](../PRD.md), [Architecture](ARCHITECTURE.md), [Technical spec](TECHNICAL_SPEC.md), [Contracts](../contracts/TOOL_CONTRACTS.md), [Methodology](METHODOLOGY.md), [Benchmarks](BENCHMARKS.md). P0 core, P1 planned expansion, EXP conditional. Never silently remove a requirement. No Rust or external graph implementation in this plan.

## 1. Dependency map

```mermaid
flowchart TD
    S[Technical spikes] --> F[Foundation and fixtures]
    F --> B[Baseline instrumentation / replay]
    F --> W[Workspace + provider]
    W --> A[Explore + read/grep]
    F --> O[Output + recall]
    O --> D[Context visibility + deltas]
    A --> E[Ranking + augmentation]
    D --> E
    E --> P[Profiles + prefetch + failure evidence]
    B --> G[P0 evaluation / release]
    P --> G
    G --> X[P1 change, architecture, handoff, seeding]
    X --> Y[Multi-agent evaluation]
    Y --> Z[Optional experiments]
```

Each slice is a deployable/testable increment. Work in dependency order but parallelize isolated modules once contracts are agreed. Do not wait to instrument until the end. Output normalization and provider retrieval can proceed independently after foundation. Do not activate experimental behavior just because implemented.

## 2. Technical spikes — executable proofs before feature development

| ID | Task and acceptance evidence | Requirements |
|---|---|---|
| SPIKE-01 | Pin Pi, Node, TypeBox, TS and Gentle Shell compatibility; create minimal extension, inspect actual native schemas, `registerTool`, same-name override, `prepareLoadout`, hook types, renderer and settings; package install + RPC smoke. Record exact versions/signatures. | A-01..10, W-07, B-02 |
| SPIKE-02 | Compare CodeGraph private MCP vs programmatic API on same fixture, symbol/relations/explore/impact/status/sync, structured data, cancellation, cwd, concurrency and cold/warm latency. Select transport via ADR. Test missing backend. | E-01..04, W-01..03 |
| SPIKE-03 | Prove native Bash capture limits, exit status, cancellation/streaming; determine whether owned wrapper necessary. Verify native spill metadata and structured output, result hooks and Codemode. Compare AST candidates and actual shell dialect; run SH-01..13 fixture subset for semantic equivalence and capture. See [Shell spec](SHELL_EXECUTION.md). | A-04, A-07, O-01..02, O-06..07 |
| SPIKE-04 | Prove additive system sections with other extensions, forced prompt fallback, task custom message, context visibility after compaction/branch changes/pruning/parallel calls. Inspect provider payload using fake model; if uncertain disable deltas. | P-01..04, E-06, O-05, O-11 |
| SPIKE-05 | Gentle Shell pinned config, quiet-tools collision, approved disable/replace procedure, overlay precedence, child RPC propagation, role identity/task metadata. Test allowed vs denied tools including internal backend. | A-09..11, W-07, P-02 |
| SPIKE-06 | Workspace concurrency and SQLite/storage: two dirty worktrees, same-checkout sessions, lock abort, stale lease, crash, no global daemon stop; investigate documented seeding/snapshot support, record rebuild fallback. | W-01..06 |

Spike output: minimal test/fixture, command output, observed vs expected behavior, limitations, ADR for choices, compatibility matrix. Unsupported optional API => supported fallback; required behavior impossible => stop affected item and document, do not invent an API or fork silently. Confirm licensing and distribution. Spikes can use test doubles for model calls, but must exercise actual host/tool APIs. No paid model runs until requested/authorized.

## 3. Core foundation and baseline

| ID | Work item / definition of done | Depends on | Reqs |
|---|---|---|---|
| F01 | Scaffold one Pi package using documented tree, strict TS, explicit extension manifest, peer deps, lockfile, tests and CI import-boundary checks. Package smoke loads assets and extension. | SPIKE-01 | B-02,W-07 |
| F02 | Define runtime validated contracts, feature/config schemas, effective precedence and startup ownership settings. Unit tests invalid config and no unsafe project override. | F01 | P-05,A-09,A-11 |
| F03 | Composition root + injected host/provider/storage ports, lifecycle, cancellation/deadlines, policy guard. No services in factory, reload/shutdown tests. | F02 | A-11,W-03,W-07 |
| F04 | SQLite migrations + bounded blob store with access checks, opt-in raw retention, atomic writes and GC primitives. Test crash/expiry/denied access. | F03,SPIKE-06 | W-06,O-06,O-12 |
| F05 | Telemetry schema and local metrics, correlation IDs, nested call accounting, opt-out and redaction tests. Capture baseline operation counts and output bytes without optimizing. | F03 | B-01,O-08 |
| F06 | RPC fake provider/test harness, package install smoke and fixture repositories. Replay parser for saved sessions and normalized outputs; no unsafe commands replayed. | F05 | B-02,B-03,B-04 |

Exit: native Pi baseline captured, repeatable fixture runner without network/credentials, all POC decisions recorded. Live baseline tasks pending authorization; do not mark paid results complete without runs.

## 4. Workspace and retrieval vertical slice

| ID | Work item / definition of done | Depends on | Reqs |
|---|---|---|---|
| W01 | Canonical workspace identity for Git/non-Git, distinct dirty worktrees, cwd per invocation. Test symlink escapes and duplicate paths. | F03 | W-01,A-11 |
| W02 | Provider lifecycle/status/sync/leases, freshness check and lazy warm-up. Test external edit, rename, delete, detached HEAD, missing provider and timeouts. | W01,F04,SPIKE-02/06 | W-02,W-03 |
| W03 | CodeGraph adapter chosen transport, exact evidence/provenance and partial results; Git/ripgrep/filesystem ports. Contract fixture verifies symbols and literal fallback. | W02 | E-01,E-02 |
| A01 | Register Explore minimal schema and direct/Codemode calls. Retrieve exact source, rank primary/contract/test/relationship candidates, bounded expansion and no-match/partial fallback. | W03 | A-01,A-07,E-03,E-04 |
| A02 | Implement metadata/loadout, owner-aware mode, effective tool inspection; explicit Read/Grep replacements preserve native contracts and add symbol/outline/batch and grouped contextual modes. Validate valid/invalid native calls. | A01,SPIKE-01/05 | A-02,A-03,A-09,A-10 |
| A03 | Preserve edit/write/find/ls, invalidation hooks after actual mutations, metadata/safe enrichment. Test failed/partial edits and no change to native semantics. | A02 | A-05,A-06,W-02 |
| A04 | Compatibility adapter optional, overlay/child metadata and role mapping. Run native and Gentle Shell augmented and authorized replacement fixtures. | A02,SPIKE-05 | A-07,A-09,A-11,W-07 |

Exit: Explore works and degrades honestly without graph; same-name replacements opt-in and proven; worktree isolation + scope tests pass. Record retrieval replay baseline.

## 5. Output and contextual vertical slice

| ID | Work item / definition of done | Depends on | Reqs |
|---|---|---|---|
| O01 | Classification and semantic adapters: Git log/status, exact search, Vitest/Jest/node test and TypeScript diagnostics initially; common build/log safe normalization. Unknown/compound fallback; implement shell analysis and attribution for reliable mixed reports, never split execution. Preserve counts and exact failures. | F03,F04,SPIKE-03 | A-04,O-01,O-02,O-07,O-12 |
| O02 | Tool result hook + owned Bash wrapper only if full capture required, preserve original execution count/status, streaming, cancellation, cwd/env and structured data. Test malicious/unknown output, no double compaction; SH-01..13 native-equivalence and mixed-output fixtures. | O01 | A-04,A-07,O-06,O-12 |
| O03 | Store available raw/host/normalized/rendered snapshots; register Recall with bounded page/query, access/expiry/partial handling and programmatic support. | O02 | A-08,O-06 |
| O04 | Operation fingerprints and semantic comparison for supported adapters, order/window and modified failures. Exact comparison conservative. Test 8/0/2 Git scenario and unchanged failing tests. | O03 | O-02,O-03,O-04 |
| O05 | Visibility registry (pending vs visible, branch, compaction, pruning, parallel), chain reconstruction and full fallback. Never rewrite old context by default. | O04,SPIKE-04 | O-05,O-11 |
| O06 | Model-facing incremental rendering, independent execution/content/completeness, repetition hints, explicit full recovery, output profile policies. Test no baseline and partial capture. | O05 | O-07,O-08,O-12,P-04 |

Exit: every supported parser fixture preserves current status and relevant errors, exact source untouched; no extra execution; recall honest; deltas opt-in until visibility and comprehension tests pass. If raw retention disabled, unavailable references never shown as recoverable.

## 6. Adaptive intelligence and profiles

| ID | Work item / definition of done | Depends on | Reqs |
|---|---|---|---|
| E01 | Task-aware deterministic ranking/fusion and adaptive expansion; production/test/contract ranking fixtures, strings and ambiguity fallback, budgets/cancellation. | A01 | E-02..04 |
| E02 | Selective auto-augmentation of read/grep/Bash search; avoid duplicate processing, preserve native content and programmatic schema. Replay compare next-action evidence. | E01,O02 | E-05,A-04 |
| P01 | Role resolver, policy resolver independent of prompt, model mapping universal/explicit/concise, private asset loading. | F02,SPIKE-04/05 | P-02..04 |
| P02 | Prompt composition using safe additive sections, flag and config, effective prompt diagnostics. Tests disabled/forced/other extensions and stable cache prefix. | P01 | P-01 |
| E03 | Scoped task prefetch using paths/symbols/role, bounded and once-per-task, no unnecessary prompt injection; test first provider request actually contains evidence. | E02,P01 | E-06 |
| E04 | Failure-aware retrieval from parsed tests/compilers, new/modified failures, authorized exact source and refs, no extra execution. | E02,O06 | E-07 |
| P03 | Admin commands/TUI, doctor, tool ownership, profile mapping, output/cache/index status/metrics, headless config and cleanup confirmations. | P01,O03,W02 | P-05 |

Exit: all P0 features implemented or documented blocked, hard invariants pass, optional behavior gated. Verify full traceability before release.

## 7. P0 evaluation and rollout

| ID | Work item / definition of done | Reqs |
|---|---|---|
| B01 | Infrastructure and retrieval/replay experiments, published fixture report with exact versions, candidate quality and resource measurements. | B-01..03 |
| B02 | Interface microbench (schema, descriptions, output, errors, deltas, prompts) across economical/frontier models when authorized, holdout and ablations. | B-05,A-10,P-04 |
| B03 | Paired agent runs versus vanilla and conventional graph, output versus a separately evaluated external optimizer baseline, compare cost/success/latency, include cache. | B-04 |
| B04 | Run full regression suite, package smoke, security/compatibility tests, docs and changelog, select defaults using gates. Document actual limitations and no measured claim without data. | all P0 |

If live benchmarks cannot be run, ship only a clearly labeled development/experimental build with conservative defaults; don't claim achieved efficiency targets.

## 8. P1 planned product expansion

| ID | Work item / definition of done | Depends on | Reqs |
|---|---|---|---|
| X01 | Change-aware evidence with before/after symbols, staged/unstaged/untracked/deleted/renamed, baseline validation and independent verify context. | W03,E04 | E-08 |
| X02 | Architecture map, declared vs inferred boundaries, example retrieval, approved pattern registry and bounded Git co-change; diff guard optional evidence only. | E01,X01 | E-09,E-10 |
| X03 | Cross-process evidence handoff with permission/revision checks, independent verifier, visibility injection and no hidden reasoning. | O05,E03 | O-09 |
| X04 | Consistent seeding from compatible index, reconcile target; rebuild fallback if unsupported. Test concurrency and corruption. | W02,SPIKE-06 | W-04 |
| X05 | Immutable content-addressed cache, per-checkout relation isolation, safe orphan cleanup and resource limits. | F04,W02 | W-05 |
| X06 | Multi-agent benchmark of parent/children and parallel worktrees, total costs and critical path; integrate results into defaults and docs. | X01..05 | B-06 |

## 9. Experiments (do not enable by default)

| ID | Candidate | Decision gate |
|---|---|---|
| EXP01 | LSP precision escalation, alternate structural engine, ranked/indexed textual or semantic retrieval | Retrieval and full-agent improvement vs added resource cost (E-11). |
| EXP02 | Line-anchored reference editing | Edit integrity and model-specific application success (A-05). |
| EXP03 | Deferred find/ls/recall, Codemode-only variants | No permission/access regression or Bash compensation (A-06,A-07). |
| EXP04 | Aggressive output and specialized formats | Fidelity, comprehension, cost per success (O-07). |
| EXP05 | Immutable execution reuse | Formal dependency identity, negative fixtures, no mutable commands (O-10). |
| EXP06 | Alternative graph engine or service | Only if CodeGraph/provider limits proven; explicit user approval and ADR. No Rust in current plan. |

## 10. Status and traceability

Statuses are recorded in section 11. Update each item with commit, requirement IDs, test command/result, benchmark reference, deviations and next work. Requirement coverage is encoded in tables above. Before P0/P1 release, check every requirement has implementation/test evidence or explicit open/blocking issue. For additional tasks use IDs derived from the parent work item (e.g. O04a), not anonymous TODOs. Use one local `docs/adrs/NNNN-*.md` per accepted change. Do not add a large separate task-management system.

## 11. Progress and review corrections

Evidence per item; a status here is true only with a command result behind it.

| Item | Status | Evidence |
|---|---|---|
| SPIKE-01 (static) | done | [ADR-0003](adrs/0003-pi-1-8-host-contract.md): signatures and matrix read from the installed Pi 1.8.0 |
| SPIKE-01 (runtime) | done for load + command | `npm run smoke:pack` loads the extension in a real `pi --mode rpc` and runs `/code-intelligence doctor` without a model; same-name collision order is still unobserved |
| F01 | done | typecheck, `node --test`, `check:boundaries` and `smoke:pack` pass |
| F02 | done (pure contract) | 28 config tests; file loading and the host trust signal are deferred to P03 |
| SPIKE-03 | done | [ADR-0004](adrs/0004-bash-capture.md): 22 real-host cases against native `/bin/bash`; hook-only observation suffices, no owned bash wrapper in P0 |
| SPIKE-02 | done | [ADR-0005](adrs/0005-codegraph-transport.md): CLI JSON subcommands chosen; MCP rejected (prose only, leaves a daemon); programmatic API is the alternative |
| F04 | done | `node:sqlite` migrations, scoped repositories, bounded blob store: 28 tests, green on Node 26.8.1 and 22.23.4; Node 22.19 itself not observed |
| SPIKE-04..06, F03, F05, F06 and later | pending | none |

Corrections adopted after reviewing this plan against the installed runtime:

1. **A-02/A-03 depend on replacement.** `prepareLoadout` cannot add parameters ([ADR-0003](adrs/0003-pi-1-8-host-contract.md)), so `read` symbol/outline/batch and `grep` `contextMode` exist only when this package registers the same-name tool. Under the default `augmented` mode they are unavailable. Decision: native `read` and `grep` stay untouched through the early gate (section 12); `explore` returns exact source. Same-name replacement is a later, bounded compatibility probe (SPIKE-05) and is adopted only if it earns its place in measurements. Until then do not advertise these capabilities in augmented mode.
2. **Minimum valuable P0 cut.** Superseded by the early gate in section 12. Result deltas and visibility (O04-O06), prefetch (E03) and handoff (X03) stay behind SPIKE-04: if visibility cannot be proven, they remain disabled.
3. **Storage.** Use the built-in `node:sqlite` rather than a native module; F04 must confirm it is available unflagged on the Node floor (22.19) or raise the floor.
4. **Pinned toolchain.** TypeScript 7.0.2, `typebox` 1.3.27 (the host's version), Node `>=22.19.0`. These are recorded in `package.json` and the lockfile.
5. **Benchmark citations** are author-reported results; B01 pins dataset versions and splits before any number is quoted, and model IDs are resolved against the provider rather than assumed.
6. **Bash exit code (resolved by SPIKE-03, [ADR-0004](adrs/0004-bash-capture.md)).** The native structured output includes `exit_code` for completed calls and hooks receive `structuredContent` (ADR-0003), so no wrapper is needed. Timeout and abort reach `tool_result` as errors without structured status; adapters report exit status as unknown whenever the field is absent.

## 12. Early evidence gate (G0)

Purpose: test the value hypothesis before building the rest of P0. Items outside the gate slice stay pending until the gate is passed or the scope is revised; nothing is removed from the plan.

**Gate slice**, each part behind its own flag, native `read`/`grep` untouched, deltas off:

- `explore({query, scope?})`: bounded CodeGraph retrieval, literal fallback, verified current source, explicit partial coverage.
- `recall`: bounded, per-session and per-workspace access; never advertised when storage failed.
- Bash: native observation (hook-only if SPIKE-03 allows), adapters for Git log/status and one test runner, raw fallback, whole-script execution once.
- Config and `doctor` (done), local telemetry.
- Minimal isolation from SPIKE-06, moved ahead of the gate: checkout identity, scoped access, current-source validation, lazy indexing, bounded query timeout, stale or missing provider fallback. Seeding, shared caches and lease/GC machinery stay deferred.

**Order:** SPIKE-03 and SPIKE-02 in parallel, then the isolation subset, then `explore`, then adapters with `recall`, then offline replay, then the live pilot. SPIKE-04 and SPIKE-05 are bounded compatibility probes only. Deferred past the gate: deltas and the visibility engine, prefetch, handoff, index seeding, shared cache, architecture intelligence.

**Stage A, no paid inference.** Fixtures on the pinned host; replay of 30-50 recorded or synthetic outputs with gold assertions for status, counts, failures and recovery; 12-20 structural and literal queries with verified evidence (include config files, protocol strings, unindexed files, no-result cases, cold and warm index); a scripted fake provider for tool exposure, outgoing payload and recall. Replay does not establish end-to-end savings.

**Stage B, live pilot, only after the owner approves a budget and an attempt cap.** Same model, provider and reasoning setting in every arm; fresh worktree and session per run; identical prompts, limits and independent verifier.

| Arm | Configuration |
|---|---|
| A | Native Pi |
| B | A plus conventional CodeGraph tools |
| C | A plus unified `explore` |
| D | C plus Git/test adapters and `recall` |

First screen: 8 tasks x 4 arms = 32 runs, one per cell. This is a screen, not a statistical claim; confirm the strongest and most uncertain arms on held-out tasks. Report success, turns, direct/nested/backend calls, command executions, time to first edit, wall time including index preparation, cache read/write and uncached input, output and reasoning tokens, and cost or a labeled usage proxy.

**Provisional decision rules (owner to approve):** zero optimizer-caused invariant violations; at least 10% better cost per verified success or latency per successful task, without material loss in the other metric and not driven by one outlier. Attribution compares A to B to C to D: keep only the parts that win, and narrow or stop only the affected feature on a no-go. An inconclusive result promotes no default.

**SPIKE-03 pass criteria:** on the pinned host, fixtures prove status and completeness for supported commands (exit 0, 1, 127; no output; large output across the display, structured and spill limits; spill failure; timeout; cancellation; multi-command, pipeline, redirect and parallel scripts; Unicode; concurrent calls; Codemode), execution count and side effects match native Pi, and unknown or partial results are labeled as such.

Corrections from SPIKE-02 and SPIKE-03 (the section 12 gate is unchanged):

7. **CodeGraph transport is the CLI, not MCP.** `explore` and `node` have no JSON mode, so our `explore` composes `query`, `context`, `callers`, `callees` and `impact` plus local reads; prose is never parsed into edges. Readiness comes from `status --json` `initialized` (it exits 0 on an unindexed project). Sync before a query when `status` reports pending changes, a non-complete index or a rebuild in progress, because `query` serves deleted or renamed symbols until then. Every returned range is checked against current bytes before it becomes a `SourceRef`.
8. **Bash facts.** `structuredContent.exit_code` is present and correct for every completed call and absent when the tool throws (timeout, abort); `details.truncation` is display-only and does not mean data loss.
9. **Test runner.** Unit and integration scripts use globs because `node --test <dir>` fails on Node 22.
