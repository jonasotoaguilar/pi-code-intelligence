---
title: Implementation plan and requirement traceability
owner: jonasotoaguilar
sources:
  - package.json
  - lib/**
  - contracts/*.ts
  - extensions/**
  - tests/**
  - scripts/**
verified: 633b2b7
status: current
---

# Implementation plan and requirement traceability

This plan turns the [PRD](../PRD.md) requirements into dependency-ordered work items. Each item carries an ID, a definition of done, its dependencies and the requirement IDs it satisfies, so a reader can pick the next worthwhile piece of work and prove with a command result that a finished piece is done.

Status comes first: items are **pending** unless [section 11](#11-progress-and-review-corrections) records them with command evidence. The package is scaffolded, and section 11 covers the spikes and foundation items that have evidence; the parts of retrieval, output and storage that the gate slice still needs are not complete.

## Quick path

1. Read [section 12](#12-early-evidence-gate-g0) for **G0**, the early evidence gate, and for the **gate slice**, the work allowed inside it.
2. Check [section 11](#11-progress-and-review-corrections) for what already has command evidence.
3. Take the first pending item in dependency order from the slice tables in sections 3-9.
4. Execute against the actual repository and pinned runtimes, then record commit, requirement IDs and the command result in section 11.

Priority labels follow the [PRD release policy](../PRD.md#4-release-policy): **P0** core, **P1** planned expansion, **EXP** conditional. Every `Requirements` cell cites requirement IDs from [PRD section 5](../PRD.md#5-functional-requirements).

## Where each section answers what

| Section | Answers |
|---|---|
| 1 | Which slices depend on which |
| 2 | Technical spikes: what must be proven before feature work |
| 3-9 | Work items by slice, with dependencies and requirement IDs |
| 10 | Traceability and status rules |
| 11 | Per-item status and its command evidence |
| 12 | Early evidence gate (G0), its stages and decision rules |

## Before you change an item, read

| Document | For |
|---|---|
| [PRD](../PRD.md) | Requirements, acceptance criteria and priority |
| [Architecture](ARCHITECTURE.md) | Module boundaries and where new code belongs |
| [Technical spec](TECHNICAL_SPEC.md) | Normative runtime and algorithm behavior |
| [Contracts](../contracts/TOOL_CONTRACTS.md) | Model-facing and internal data contracts |
| [Methodology](METHODOLOGY.md) | The work cycle every item follows |
| [Benchmarks](BENCHMARKS.md) | Metrics, decision rules and reports |

Two rules bind every item: never silently remove a requirement, and no Rust or external graph implementation in this plan.

## 1. Dependency map

```mermaid
flowchart TD
    S[Technical spikes] --> F[Foundation and fixtures]
    F --> B[Baseline instrumentation / replay]
    F --> W[Workspace + provider]
    W --> A[Explore + read/grep]
    W --> K[Knowledge provider: docs and config]
    K --> A
    F --> O[Output + recall]
    O --> D[Context visibility + deltas]
    A --> E[Ranking + augmentation]
    K --> E
    D --> E
    E --> P[Profiles + prefetch + failure evidence]
    B --> G[P0 evaluation / release]
    P --> G
    G --> X[P1 change, architecture, handoff, seeding]
    X --> Y[Multi-agent evaluation]
    Y --> Z[Optional experiments]
```

Each slice is a deployable/testable increment:

- Work in dependency order, but parallelize isolated modules once contracts are agreed.
- Do not wait to instrument until the end.
- Output normalization and provider retrieval can proceed independently after foundation.
- Do not activate experimental behavior just because it is implemented.

The non-code capability (documentation and configuration retrieval, E-12..E-15) follows the same edges instead of forming a tail phase:

| Attachment | Item |
|---|---|
| Workspace identity and scope guard | `W01` |
| A provider beside the existing adapters | `W03` |
| A selector in `explore` | `A01` |
| Selectors in the owned `read` | `A02` |
| Routing, fusion and annotation | `E01`, `E02` |
| Evaluation: the `B01` fixture and replay infrastructure, plus a separately budgeted paired pilot | `B03a` |

No item in that chain is authorized by this amendment alone: each stays behind the core gate (section 12) or is delivered as an independently disabled increment after the core result is positive.

## 2. Technical spikes — executable proofs before feature development

A spike is an executable probe, not a design note: before feature work on the affected items starts, it produces the fixture, the command and the observed output listed under "Spike output" below.

| ID | Task and acceptance evidence | Requirements |
|---|---|---|
| SPIKE-01 | Pin Pi, Node, TypeBox, TS and Gentle Shell compatibility; create minimal extension, inspect actual native schemas, `registerTool`, same-name override, `prepareLoadout`, hook types, renderer and settings; package install + RPC smoke. Record exact versions/signatures. | A-01..10, W-07, B-02 |
| SPIKE-02 | Compare CodeGraph private MCP vs programmatic API on same fixture, symbol/relations/explore/impact/status/sync, structured data, cancellation, cwd, concurrency and cold/warm latency. Select transport via ADR. Test missing backend. | E-01..04, W-01..03 |
| SPIKE-03 | Prove native Bash capture limits, exit status, cancellation/streaming; determine whether owned wrapper necessary. Verify native spill metadata and structured output, result hooks and Codemode. Compare AST candidates and actual shell dialect; run SH-01..13 fixture subset for semantic equivalence and capture. See [Shell spec](SHELL_EXECUTION.md). | A-04, A-07, O-01..02, O-06..07 |
| SPIKE-04 | Prove additive system sections with other extensions, forced prompt fallback, task custom message, context visibility after compaction/branch changes/pruning/parallel calls. Inspect provider payload using fake model; if uncertain disable deltas. | P-01..04, E-06, O-05, O-11 |
| SPIKE-05 | Gentle Shell pinned config, quiet-tools collision, approved disable/replace procedure, overlay precedence, child RPC propagation, role identity/task metadata. Test allowed vs denied tools including internal backend. | A-09..11, W-07, P-02 |
| SPIKE-06 | Workspace concurrency and SQLite/storage: two dirty worktrees, same-checkout sessions, lock abort, stale lease, crash, no global daemon stop; investigate documented seeding/snapshot support, record rebuild fallback. | W-01..06 |
| SPIKE-07 | Non-code retrieval capability validation: run beside provider capability validation, small, no paid runs, no network. Exact questions: (a) which non-code files does the installed CodeGraph 1.6.5 index or report — `files`, `status` and `query` against Markdown, JSON, YAML and TOML fixtures — and with which node kinds, so coverage is measured instead of assumed; (b) is a bounded on-demand Markdown parser feasible in TypeScript for ATX and Setext headings, fences, frontmatter, CRLF, duplicate headings and heading-free files, and does JSON parsing plus source slicing yield verified ranges for escaped pointers, arrays and duplicate keys; (c) which YAML/TOML option exists without a new heavy dependency (an existing dependency, a small parser, or line-aware key extraction), and how does it behave with duplicate keys, anchors, aliases and unsafe tags; (d) is SQLite FTS5 available in `node:sqlite` on Node 22.19, 22.23.4 and 26.8.1 — create and query an FTS5 table, record compile options and the observed result; (e) how does the current English-only intent resolver behave on non-English fixtures, and does script-agnostic identifier/path/extension/key extraction recover the same terms as the English equivalent. Evidence: fixture files, commands, observed output, recorded gaps and the chosen fallback per format; no document may assert an FTS5 or parser capability this spike did not observe. | E-12..E-15, A-02, A-03, E-11, B-07 |

**Spike output:** minimal test/fixture, command output, observed vs expected behavior, limitations, ADR for choices, compatibility matrix. Unsupported optional API => supported fallback; required behavior impossible => stop affected item and document, do not invent an API or fork silently. Confirm licensing and distribution. Spikes can use test doubles for model calls, but must exercise actual host/tool APIs. No paid model runs until requested/authorized.

Ordering justification for the non-code amendment:

- **Provider before selector.** The provider cannot be built before checkout identity, scope and source verification exist (`W01`), so it sits in the provider slice rather than in a new phase.
- **Selector after provider.** The selector cannot be published before the provider can answer, and `explore` metadata must not change while the feature is disabled, so it follows the provider inside `A01`.
- **One ranker.** Routing and fusion must stay one mechanism, so resource pools are added to the existing `E01` ranking work instead of a second ranker.
- **Evaluation where the fixtures are.** The evaluation needs the offline fixture and replay infrastructure from `B01`, which is why it is scheduled there with its own pilot ID, and why its live part needs a separately approved budget: the core pilot's approval does not cover it.
- **Small spike, no model call.** SPIKE-07 is small on purpose: each of its five questions can invalidate a design choice (CodeGraph coverage, parser feasibility, a dependency, FTS5 availability, multilingual routing), and it costs no model call.

## 3. Core foundation and baseline

| ID | Work item / definition of done | Depends on | Requirements |
|---|---|---|---|
| F01 | Scaffold one Pi package using documented tree, strict TS, explicit extension manifest, peer deps, lockfile, tests and CI import-boundary checks. Package smoke loads assets and extension. | SPIKE-01 | B-02,W-07 |
| F02 | Define runtime validated contracts, feature/config schemas, effective precedence and startup ownership settings. Unit tests invalid config and no unsafe project override. | F01 | P-05,A-09,A-11 |
| F03 | Composition root + injected host/provider/storage ports, lifecycle, cancellation/deadlines, policy guard. No services in factory, reload/shutdown tests. | F02 | A-11,W-03,W-07 |
| F04 | SQLite migrations + bounded blob store with access checks, opt-in raw retention, atomic writes and GC primitives. Test crash/expiry/denied access. | F03,SPIKE-06 | W-06,O-06,O-12 |
| F05 | Telemetry schema and local metrics, correlation IDs, nested call accounting, opt-out and redaction tests. Capture baseline operation counts and output bytes without optimizing. When non-code retrieval runs, the same events also count calls and extracted units per provider and content kind, structured-versus-fallback extraction, annotation and omission decisions with their reason, conflicts reported and (if it exists) index hits and misses; these counters are added to the existing schema, not to a second metrics path. | F03 | B-01,O-08,E-12 |
| F06 | RPC fake provider/test harness, package install smoke and fixture repositories. Replay parser for saved sessions and normalized outputs; no unsafe commands replayed. | F05 | B-02,B-03,B-04 |

**Exit criteria:** native Pi baseline captured, repeatable fixture runner without network/credentials, all POC decisions recorded. Live baseline tasks pending authorization; do not mark paid results complete without runs.

## 4. Workspace and retrieval vertical slice

| ID | Work item / definition of done | Depends on | Requirements |
|---|---|---|---|
| W01 | Canonical workspace identity for Git/non-Git, distinct dirty worktrees, cwd per invocation. Test symlink escapes and duplicate paths. | F03 | W-01,A-11 |
| W02 | Provider lifecycle/status/sync/leases, freshness check and lazy warm-up. Test external edit, rename, delete, detached HEAD, missing provider and timeouts. | W01,F04,SPIKE-02/06 | W-02,W-03 |
| W03 | CodeGraph adapter chosen transport, exact evidence/provenance and partial results; Git/ripgrep/filesystem ports. Contract fixture verifies symbols and literal fallback. Also, after the core gate: the knowledge provider of `lib/providers/knowledge/**` — bounded discovery over the existing ignore policy, on-demand extraction of Markdown, JSON, YAML and TOML units with verified spans and line fallback, typed `unsupported`/`partial`/`stale` states and no execution or fetch (E-12, E-15). | W02, SPIKE-07 | E-01,E-02,E-12,E-15 |
| A01 | Register Explore minimal schema and direct/Codemode calls. Retrieve exact source, rank primary/contract/test/relationship candidates, bounded expansion and no-match/partial fallback. After the core gate and once the knowledge provider answers: declare the optional `content` selector only when `features.knowledgeRetrieval` is enabled, let an explicit kind restrict primary evidence and provider calls, and keep the shipped schema, description and results byte-identical while the flag is off (A-01 extension, E-13). | W03 | A-01,A-07,E-03,E-04,E-12,E-13 |
| A02 | Implement metadata/loadout, owner-aware mode, effective tool inspection; explicit Read/Grep replacements preserve native contracts and add symbol/outline/batch and grouped contextual modes. Validate valid/invalid native calls. After the core gate, in the same owned replacement: `read` `section` (Markdown, duplicate headings by ancestry) and `key` (JSON Pointer for JSON, documented path for YAML/TOML) return exact current bytes and reject ambiguous combinations, and an augmented-mode result only names a precise location (A-02 extension, E-12); `grep` annotations follow the A-03 extension. | A01,SPIKE-01/05 | A-02,A-03,A-09,A-10,E-12 |
| A03 | Preserve edit/write/find/ls, invalidation hooks after actual mutations, metadata/safe enrichment. Test failed/partial edits and no change to native semantics. | A02 | A-05,A-06,W-02 |
| A04 | Compatibility adapter optional, overlay/child metadata and role mapping. Run native and Gentle Shell augmented and authorized replacement fixtures. | A02,SPIKE-05 | A-07,A-09,A-11,W-07 |

**Exit criteria:** Explore works and degrades honestly without graph; same-name replacements opt-in and proven; worktree isolation + scope tests pass. Record retrieval replay baseline.

## 5. Output and contextual vertical slice

| ID | Work item / definition of done | Depends on | Requirements |
|---|---|---|---|
| O01 | Classification and semantic adapters: Git log/status, exact search, Vitest/Jest/node test and TypeScript diagnostics initially; common build/log safe normalization. Unknown/compound fallback; implement shell analysis and attribution for reliable mixed reports, never split execution. Preserve counts and exact failures. | F03,F04,SPIKE-03 | A-04,O-01,O-02,O-07,O-12 |
| O02 | Tool result hook + owned Bash wrapper only if full capture required, preserve original execution count/status, streaming, cancellation, cwd/env and structured data. Test malicious/unknown output, no double compaction; SH-01..13 native-equivalence and mixed-output fixtures. | O01 | A-04,A-07,O-06,O-12 |
| O03 | Store available raw/host/normalized/rendered snapshots; register Recall with bounded page/query, access/expiry/partial handling and programmatic support. | O02 | A-08,O-06 |
| O04 | Operation fingerprints and semantic comparison for supported adapters, order/window and modified failures. Exact comparison conservative. Test 8/0/2 Git scenario and unchanged failing tests. | O03 | O-02,O-03,O-04 |
| O05 | Visibility registry (pending vs visible, branch, compaction, pruning, parallel), chain reconstruction and full fallback. Never rewrite old context by default. | O04,SPIKE-04 | O-05,O-11 |
| O06 | Model-facing incremental rendering, independent execution/content/completeness, repetition hints, explicit full recovery, output profile policies. Test no baseline and partial capture. | O05 | O-07,O-08,O-12,P-04 |

**Exit criteria:** every supported parser fixture preserves current status and relevant errors, exact source untouched; no extra execution; recall honest; deltas opt-in until visibility and comprehension tests pass. If raw retention disabled, unavailable references never shown as recoverable.

## 6. Adaptive intelligence and profiles

| ID | Work item / definition of done | Depends on | Requirements |
|---|---|---|---|
| E01 | Task-aware deterministic ranking/fusion and adaptive expansion; production/test/contract ranking fixtures, strings and ambiguity fallback, budgets/cancellation. After the core gate, the same ranking extends to resource kinds: a separate candidate pool per content kind fused by rank only with per-kind reserved slots, the four-step routing (explicit selection, deterministic signals, bounded preliminary searches, observable-signal expansion) and novelty signals (E-02/E-03 extensions, E-13). Derived item `E01b`: multilingual routing — extract script-agnostic identifiers, paths, extensions, file names and keys first, demote the English stopword and question-word tables to an optional refinement of Latin-script prose, keep any language detection as a reporting hint, and validate on multilingual fixtures before claiming support. Status: `E01b` is done — term extraction, question shape, evidence-based selection and multilingual fixtures all have command evidence (see section 11); the residual limitation is retrieval quality, which stays unmeasured until B-07 runs. | A01 | E-02..04,E-12,E-13,E-14 |
| E02 | Selective auto-augmentation of read/grep/Bash search; avoid duplicate processing, preserve native content and programmatic schema. Replay compare next-action evidence. After the core gate: annotate document matches with heading ancestry and configuration matches with verified key paths, add at most one short related constraint when it carries a documented requirement the code does not, never hide a match and reuse the existing conservative command classification for Bash (E-02/E-05 extensions, A-03 extension). | E01,O02 | E-05,A-03,A-04,E-12,E-14 |
| P01 | Role resolver, policy resolver independent of prompt, model mapping universal/explicit/concise, private asset loading. | F02,SPIKE-04/05 | P-02..04 |
| P02 | Prompt composition using safe additive sections, flag and config, effective prompt diagnostics. Tests disabled/forced/other extensions and stable cache prefix. | P01 | P-01 |
| E03 | Scoped task prefetch using paths/symbols/role, bounded and once-per-task, no unnecessary prompt injection; test first provider request actually contains evidence. | E02,P01 | E-06 |
| E04 | Failure-aware retrieval from parsed tests/compilers, new/modified failures, authorized exact source and refs, no extra execution. | E02,O06 | E-07 |
| P03 | Admin commands/TUI, doctor, tool ownership, profile mapping, output/cache/index status/metrics, headless config and cleanup confirmations. | P01,O03,W02 | P-05 |

**Exit criteria:** all P0 features implemented, or documented as blocked; hard invariants pass; optional behavior gated. Verify full traceability before release.

## 7. P0 evaluation and rollout

| ID | Work item / definition of done | Requirements |
|---|---|---|
| B01 | Infrastructure and retrieval/replay experiments, published fixture report with exact versions, candidate quality and resource measurements. After the core gate the same infrastructure carries the non-code fixtures (code-only, docs-only, config-only, mixed, ambiguous, contradictory, long and repetitive, adversarially irrelevant README crowding, parser failure, no-match, worktree mutation, multilingual) and reports retrieval recall@k, span accuracy, required-evidence coverage, routing precision, redundancy, provider calls and latency per content kind (B-07). | B-01..03,E-12..E-14 |
| B02 | Interface microbench (schema, descriptions, output, errors, deltas, prompts) across economical/frontier models when authorized, holdout and ablations. | B-05,A-10,P-04 |
| B03 | Paired agent runs versus vanilla and conventional graph, output versus a separately evaluated external optimizer baseline, compare cost/success/latency, include cache. | B-04 |
| B03a | Paired non-code retrieval pilot (B-07) with arms K0 (code-only Explore baseline), K1 (explicit selection, default `code`), K2 (adaptive `auto`) and K3 (always `all`), same model, prompts, limits and independent verifier, with arm order rotated. Depends on B01, E01, E02, A01 and A02. Runs only after the owner approves this pilot's own budget and attempt cap; the core pilot approval does not cover it. Predefined thresholds and decision rules are in [Benchmarks §10](BENCHMARKS.md#10-non-code-retrieval-evaluation). No paid run, no promotion of `auto`, and no index enablement without it. | B-07,B-01,B-03,B-04 |
| B04 | Run full regression suite, package smoke, security/compatibility tests, docs, select defaults using gates. Document actual limitations and no measured claim without data. | all P0 |

If live benchmarks cannot be run, ship only a clearly labeled development/experimental build with conservative defaults; don't claim achieved efficiency targets.

## 8. P1 planned product expansion

| ID | Work item / definition of done | Depends on | Requirements |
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

Statuses are recorded in section 11. Closing an item means recording all of:

- [ ] commit reference
- [ ] requirement IDs
- [ ] test command and result
- [ ] benchmark reference
- [ ] deviations and next work

Rules for every item:

- Requirement coverage is encoded in the tables above; before a P0/P1 release, check every requirement has implementation and test evidence or an explicit open or blocking issue.
- For additional tasks, use IDs derived from the parent work item (for example `O04a`), not anonymous TODOs.
- Use one local `docs/adrs/NNNN-*.md` per accepted change.
- Do not add a large separate task-management system.

Traceability for the non-code amendment: E-12 is carried by SPIKE-07, W03, A01 and A02; E-13 by E01 and E01b; E-14 by E01 and E02; E-15 by W03 and SPIKE-07; the A-01/A-02/A-03 extensions by A01, A02 and E02; E-11's index only by SPIKE-07 question (d) and by nothing else until B03a reports; B-07 by B01 and B03a. No requirement in this amendment is satisfied by documentation alone, and no status in section 11 changes because of it.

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
| W01, W02, W03 (gate subset, minimal SPIKE-06 isolation) | done for the gate slice | workspace identity, scoped current-source verification, ripgrep and CodeGraph CLI providers (`c64f005`, hardened by `0b9f259` and `e00b98e` for dangling-symlink and symlink-loop escapes); workspace leases shipped in `d05a7d7` (evidence in the W02 row below); index seeding and shared caches stay deferred |
| O01 (gate subset), bash hook, `recall`, A-08 | done behind flags | classifier, Git log/status and Vitest adapters (`175176a`); hook, scoped recall and owner-only session store (`d02621a`, `349f009`, [ADR-0006](adrs/0006-session-recall-store.md)); flags `features.explore\|recall\|outputShaping` default off, tighten-only for projects (`b3705c7`) |
| `explore` (A01/E01 gate subset) | done behind flag | intent resolver, hybrid retrieval, RRF, verified source, honest fallback (`682d801`, `d45ab63`, [ADR-0007](adrs/0007-explore-retrieval.md)); two provider defects fixed (`12ce1a0`) |
| Stage A (offline, no paid inference) | done | [stage-a.md](../benchmarks/reports/stage-a.md) and [stage-a-rerun.md](../benchmarks/reports/stage-a-rerun.md): synthetic single-repo, single-language fixture, bytes/4 token estimate, no model evidence; fixes `1e1ccbd`; residual losses q14 and q08 recorded |
| Stage A polish (q14/F7) | done | [stage-a-polish.md](../benchmarks/reports/stage-a-polish.md) (`a73659f`): text search now runs when the graph holds no exact definition of the queried name (q14 range R@10 0.50 -> 1.00, precision 1.00 -> 0.63 on that query), expansion is bounded by amount instead of a 1,500 ms window and text candidates are ordered before any limit, so warm repetitions are item-identical (8/20 -> 0/20); latency rose (warm p95 within host load). Parent rerun confirms arm C range R@10 0.94, file R@10 0.94, MRR 0.86, ~107 estimated tokens/call, q14 1.00 recall, and no cold/warm or repetition difference in any graph arm (the textual baseline arm still orders differently and is scored as a mean) |
| SPIKE-05 | done as a bounded probe | [ADR-0009](adrs/0009-gentle-shell-compatibility.md): 23 real-host fixtures against the pinned Gentle Shell checkout; same-name `read`/`grep` replacement is unsafe to adopt on Gentle Shell today (load-time collision is fatal); the full 33-extension stack, interactive TUI and a model-driven child spawn were not observed |
| Stage B infrastructure (`benchmarks/agents`) | done, never run live | runner, four arms, 8-task corpus with independent verifiers, attempt and budget guards; validated offline against a real Pi 1.8.0 `--mode rpc` host with a scripted provider (`cdffe33`): launch, metrics, turn/wall-clock aborts, arms A, C and D end to end; Pi silently drops a `--tools` name no extension registers, so cells whose arm tools are not declared are aborted as errors; provider-billed usage, reasoning splits and arm B's real external extension are unverified; arm B now has an in-repo CodeGraph CLI pass-through extension and its cells are indexed by the runner before launch, counted in wall time (`fddd387`); owner caps recorded for a future run (about 40 attempts or 5 USD), pilot off for now |
| SPIKE-04 | done as a bounded probe | [ADR-0010](adrs/0010-context-visibility.md): 11 real-host cases (`83a5337`); a visibility registry is safe only as a bounded "present in Pi's pre-request transcript" claim, delta omission is unsafe (a later handler, a forced prompt or a payload rewrite removes evidence unobservably and summarization bypasses the events), so omission stays disabled with full redelivery; provider caching and automatic compaction not observed |
| Load-sensitive integration cases | resolved | the wall-clock case asserts both legitimate outcomes (clean abort with its full contract, escalated kill with the documented notice), the parallel-batch case asserts the batch as a set with per-call markers, and the interrupted index is interrupted when the CLI reports it is working (`1fd8668`); 16 consecutive full integration runs green before parent verification, 3 more after |
| E01b (term extraction part) | done | `lib/intelligence/intent/resolve.ts` tokenizes on Unicode boundaries, ranks code-shaped terms first in every script, gates the English tables to whole Latin words and recognizes `?`, `？`, `؟`; `¿Dónde se define retries?` now looks up `retries` first (was `nde`, `se`); 743 unit tests on Node 26 and Node 22.23.4, 179 integration on both; arm C pinned retrieval unchanged at the polished baseline per the worker's run |
| E01b (evidence-based selection and multilingual fixtures) | done | `lib/intelligence/retrieval/selection.ts` decides which backend is authoritative from observed answers: one answering backend wins, a no-match never discards the other's positive evidence, both-or-neither keeps the shape hint so published output is unchanged without evidence, and the choice is published in `intent.mode` without a second ranker, an extra provider call or a new flag. `benchmarks/fixtures/multilingual-repo` pins 16 realistic queries in English, Spanish, Portuguese and Japanese across identifier-, key-, path- and prose-question shapes plus an honest no-match, every returned range verified against the fixture bytes. 23 new unit cases (6 selection, 17 fixture) and 1021/1021 unit green, boundaries 217/0. Not claimed: a preliminary-search round (a second provider call no requirement names), CJK segmentation, semantics, or retrieval quality, which stays unmeasured until B-07. |
| Node 22 runner tests | fixed | the pilot runner awaited an unref'd timer, so 12 `runner.test.ts` cases were cancelled on Node 22.23.4; the wait is now cancellable and ref'd; unit 743/743 and integration 179/179 on Node 22.23.4 |
| SPIKE-07 | done as a bounded probe | [ADR-0011](adrs/0011-knowledge-retrieval-feasibility.md) (`fcfc34f`), 42 cases: CodeGraph 1.6.5 does not cover Markdown, JSON, TOML, txt, mdx, ini or extensionless files (YAML is a file record without ranges), so the knowledge provider cannot rely on it; Markdown sections and JSON Pointer spans are feasible with current dependencies, YAML and TOML only partially (anchors, aliases, merge keys, unsafe tags and duplicates are reported, not guessed); FTS5 and `bm25()` work unflagged on Node 22.23.4 and 26.8.1 and are unverified on 22.19.0; the current resolver is ASCII-tokenized and English-shaped, and with two terms accented or non-Latin prose can displace a real configuration key, so E01b must tokenize on Unicode boundaries and gate the English tables to whole Latin words |
| F05 local telemetry | done | `2c63e1a`, `0befcd0`: versioned event schema in `contracts/telemetry.ts`; `lib/telemetry/` recorder with redaction, bounded queue and sink-failure isolation; per-run summary; wired into `explore`, `recall` and the bash hook with byte-identical output on and off (8 flag combinations). Opens a session store when telemetry is on and any of `explore`, `recall`, `outputShaping` is on; stored tool results still need `features.recall`. Non-code counters exist as optional schema fields only. Known limits: a telemetry-only store also writes provenance rows, and `doctor` still labels any opened store "recall store". |
| E-12 interface preparation | done (interfaces only) | `37afcef`: `features.knowledgeRetrieval` and `features.knowledgeIndex` (default off, tighten-only), the gated `content` selector via `exploreToolSurface()`, content-kind, unit, evidence, routing, conflict and counter types, and the `KnowledgeProvider` port. The published `explore` schema and description are byte-identical to the previous release with the flags off. The provider and extraction now exist (W03 knowledge provider row below); no index exists, `features.knowledgeIndex` stays unimplemented and unadvertised, and the `explore`/`read`/`grep` wiring remains pending. |
| W03 knowledge provider (E-12, E-15) — not wired | done behind the disabled flag | `lib/providers/knowledge/**` with 55 unit cases in `tests/unit/providers/knowledge/**` built from `mkdtemp` fixtures: bounded discovery over the authorized read roots only (candidate locations, deterministic codepoint order, deadline and cancellation, no symlink followed, `..` and symlink escapes denied) and on-demand extraction of spans sliced from the hash-verified current bytes. Outcome states: Markdown gives `ok` sections addressed by heading ancestry (ATX and Setext, fences and indented code opaque, frontmatter leading, CRLF identical) and `partial` for a duplicate heading path, an unterminated fence or a bound cut; JSON gives `ok` RFC 6901 value slices (escaped `~0`/`~1`, empty key, arrays, root), `partial` for a duplicate member or a parse-degraded line fallback, and `unsupported` for an invalid pointer or a `section` selector; YAML gives `ok` key paths with verified line blocks (nested mappings, sequence items, block scalars, flow collections, anchors reported) and `partial` for an alias value, an unsafe or unknown tag, a duplicate key or a parse problem, and `unsupported` for a merge key that would need the anchor graph; TOML gives `ok` tables, dotted keys, multi-line arrays and strings and arrays of tables, `partial` for a duplicate key or a parse problem, and `unsupported` for a sub-table below an array of tables; every format reports `stale` for a hash mismatch, a missing file or out-of-range lines, `denied` for scope, symlink and `..` escapes, `cancelled` on abort, and `unsupported` for a code or binary shape, an oversized file or more than one selector. Malformed documents never throw and fall back to exact lines with the parse failure named; nothing executes repository content, fetches, starts a daemon or adds a dependency. `contracts/ports.ts` now declares `discover` as `Outcome<EvidenceResult<ResourceCandidate>>`, matching `contracts/DATA_CONTRACTS.md`, so the provider needs no narrowing cast. Evidence: `npm run typecheck` exit 0; `npm test` 1072 tests, 1072 pass, 0 fail; `npm run check:boundaries` 236 files, 0 violations. Deviations: discovery uses an explicit local ignore policy and does not parse nested `.gitignore` files; no symlink is followed during discovery; YAML/TOML key paths escape `\ . [ ]`, so a key containing a dot is addressable instead of colliding (the ADR-0011 addressing defect is removed rather than reported); `capabilities().index` is `false`, so `features.knowledgeIndex` stays unimplemented and unadvertised; nothing is wired into `lib/pi/` or `explore`, and the integration suite is run by the parent. |
| F03 | done | `5c24373` (merge of `1753807`, `0fca9d5`): one validated authorization snapshot per `explore` call (tools, providers, defaults frozen from the session that authorized it, unknown means denied), one serialized session lifecycle so overlapping starts cannot interleave their stores, and inert released sinks so a call outliving its session writes no measurement into a closed store. 333 new `pi/index` and `pi/tools/explore` cases plus 59 `pi/host/capabilities` cases; typecheck, boundaries, 892 unit and 150/179 integration green locally (the 6 integration failures were the installed CodeGraph CLI 1.6.2 instead of the pinned 1.6.5; 22/22 codegraph cases pass with 1.6.5). |
| A03 mutation invalidation | done | `phase/a03`: one `tool_result` observer for the native `edit` and `write` tools records a single pending invalidation mark only for a real change, and the next `explore` call re-resolves its workspace and re-checks provider status, so cached evidence cannot outlive a mutation. Failed, cancelled and reported no-change results invalidate nothing, the result handed back to the host is byte-identical, and nothing re-indexes while idle. `find` and `ls` need no change and are not observed. 24 new cases (`pi/hooks/mutation-result`, `pi/workspace-cache`) plus wiring cases; 917/917 unit, boundaries 203/0. |
| F06 | done | `9a6906b`: one shared real-host harness (`tests/integration/support/host-harness.ts`) replaces five duplicated drivers (`compat`, `explore`, `recall`, `shell`, `visibility`); it owns one bounded process runner with process-group kill on timeout and abort, environment sanitizing, `mkdtemp` scratch roots that are removed, the pinned-host resolution order, the `--mode text` probe launcher and the `--mode rpc` session with a bounded wait for every command. Its own self-test proves the protocol round trip, exactly one scripted provider request, the abort kill, the timeout kill and scratch removal. Every remaining F06 deliverable already existed (replay parser and corpus, package smoke, fixture repositories, the benchmark runner's own faux-provider launcher, which stays separate because folding it in would change pilot semantics). Full integration after the rebase: 184 tests, 161 pass, 0 fail, 23 skipped (Gentle Shell checkout absent). |
| O01 adapters (full) | done | `4fdc79c`: three new conservative adapters beside the original three — exact `path:line:column` search, the Jest plus `node:test` TAP family, and TypeScript diagnostics — each self-validating against its own summary and falling back to raw when anything is unrecognized. Mixed and list captures are attributed per block (bounded, completeness-gated, remainder raw) while the captured text stays byte-identical and the execution is never split or re-run; the host exit status remains the only status source. Integrity rejects any summary that contradicts parsed detail. 948 unit cases at the time of the commit (998 after the rebase onto the F03/A03 base), 22/22 shell integration, boundaries 211/0. Deviances recorded in the PR: the new record kinds live in `lib/output/adapters/records.ts` rather than `contracts/results.ts`, Jest evidence is a documented-format sample rather than a capture, and `node --test` is now a recognized command word. |
| W02 leases and crash recovery | done | `d05a7d7` plus this phase's wiring: the `WorkspaceLeaseRepository` port sits beside `StoragePort` and reports `denied`, `expired`, `conflict` and `unavailable` instead of throwing; migration 2 `workspace-leases` holds one row per workspace, so two live owners are impossible, acquisition is one atomic upsert (a live foreign lease is `conflict`, an expired one is taken over by exactly one owner, a crashed owner stops blocking at its expiry), renewal extends without a second row and never resurrects a lapsed lease, release is owner-scoped so a late release cannot delete a newer owner's row, the sweep deletes expired rows only, and a workspace outside the caller's scope is `denied` without returning the row. The structural provider takes the lease for `synchronize` and the lazy warm-up, renews between bounded steps (no timer, no sweeper) and releases it in `finally` including on timeout, cancellation and spawn failure; the composition root passes the session store's `leases` repository and a session+`process.pid` owner to `explore`'s per-call provider and to the `doctor` probe, and a session without an open store stays unleased, exactly as before. A held lease is a `backend-failure` with reason `lease-held` carrying the observed index state, a read path reports `sync-skipped:lease-held` instead of writing, and the refused warm-up never initializes the index. 15 new lease cases (8 repository and migration, 7 provider) plus 4 composition-root wiring cases; `npm run typecheck` clean, `npm test` 936/936, `npm run check:boundaries` 207 files/0 violations. Index seeding, shared caches, a daemon and a background sweeper stay deferred, and integration was not run by the worker. |
| O03 stored snapshot levels | done | `7cee4c1`: the output pipeline exposes the normalized record and the delivered rendering, the Bash hook stores exactly those two payloads through the same blob store with the raw capture's scope, retention deadline and byte budget, and links them on the stored record; recall serves the best level it still holds (raw, then normalized, then rendered), states which level answered and keeps its bounded page/query plus its expired/denied/partial/unavailable states. A payload the store did not keep is never linked, a partial capture still answers `partial`, and the text delivered to the host is byte-identical whether or not any snapshot was stored. 13 service cases, 5 hook cases and 2 tool cases (20 new); 1036/1036 unit after the merge with O01, boundaries 219/0. Deviation: the served level travels as a service field stripped before the host payload and is stated in the recall text, because the recall result schema is strict and contracts were owned by a sibling phase. |
| A01 `content` selector (knowledge wiring) | done behind the flag | `lib/intelligence/retrieval/{routing,knowledge}.ts` add the first routing step and a knowledge candidate pool inside the existing RRF/select pipeline: `content` (`auto|code|docs|config|all`) decides which providers a call may reach and which kind leads, `code` never calls the knowledge provider, `docs` and `config` never call the structural or textual code providers, `all` calls every provider with per-kind reserved slots, and `auto` decides from recorded signals (resource extensions, key-path shapes, documented vocabulary) with the decision reported in the provider detail. With the flag off no provider is composed, no discovery runs, `content` is ignored, and name, description, input schema, output schema, results and rendered text stay byte-identical — proven by a differential over 8 queries against the base commit. Every knowledge state stays typed: `partial`, `stale`, `unsupported`, `denied`, `timeout`, `failure` and `candidate-limit` are reported as coverage limits, never as evidence. 24 new cases (17 routing and pipeline, 7 tool boundary); 1172/1172 unit, boundaries 247/0, explore integration 8/8. Precise `read section`/`key` addressing stays open as A02 and needs the replacement decision ADR-0009 has not granted. |
| O04 fingerprints and semantic deltas | done | one SHA-256 operation fingerprint over a canonical descriptor that is hashed and discarded (so no stored value carries the command), with only proven equivalences normalized: dequoted and whitespace-collapsed words for a simple command, workspace-relative paths that resolve inside the root, and everything else exact. Per-adapter comparison for Git log, Git status, search, TypeScript diagnostics, Vitest and the JavaScript-test family reports twelve reachable change kinds with multiset matching, order only when the item multiset is identical, window departures reported as `outsideWindow` rather than removals, and conservative `unknown` with named reasons when the comparison cannot be proven. Migration 3 stores scoped delta rows (counters, kinds, completeness only — the current normalized record already lives with the tool result) and reads stay bounded to one row per operation. Both readings of the plan's 8/0/2 scenario are pinned: an identical rerun is 8 unchanged with nothing added or removed, and a two-commit roll is 8 total with 2 added, 6 unchanged and 2 outside the window. 44 new cases (15 fingerprint, 23 comparison, 6 storage); 1112/1112 unit, boundaries 231/0. Not wired into delivery: no delta is emitted, `maxDeltaChain` is still unused and the incremental flags stay off — that is O05/O06. |
| A04 compatibility adapter | done (safe half) | `lib/pi/compat/` reads the host's own tool inventory and reports the integration mode actually in effect: `replacement` is claimed only from observed ownership of a native name by this package's path, so a configured `replacement` with no same-name registration is reported as `augmented` with the refusal reason, and a host that cannot answer is `unknown`. Session provenance (Gentle Shell launcher marker, delegated-child marker, overlay sources under the host-resolved agent home, with markers recorded by name only) is stored at session start and rendered by `doctor` as one bounded `compat:` line; role and model-profile mapping come from `lib/policy/{roles,models}.ts` through one adapter entry point instead of duplicated logic. The existing compatibility probe was extended, not paralleled: on the real host the native `read`, `grep`, `write`, `edit`, `find` and `ls` stay host-owned, no same-name replacement is registered, and the reported mode matches the observed registry (5 real-host cases). 20 new unit cases plus 12 doctor cases; 1214/1214 unit, boundaries 255/0. Replacement itself stays unauthorized by ADR-0009, and the Gentle Shell overlay/quiet-tools half still skips without the pinned checkout. |
| O05 visibility registry | done (unit-only evidence) | `phase/o05`: `lib/context/visibility/` answers one question per captured result and refuses to answer the rest. A claim is only ever "this host call id was in Pi's **pre-request transcript** at request N, on branch B, observed before any later handler ran" — the closed state set is `present` (that claim, carrying `boundary: pre-request-transcript`), `pending` (delivered, no later request observed), `absent` (a later request on this branch did not carry it, cause unobserved), `invalidated` (`compaction`, `pruning`, `branch-switch`, `session-restart`) and `unknown` (`not-recorded`, `other-branch`, `parallel-unattributed`); there is no `visible` state and no state is guessed. Pruning is observable only through the package's own `context` versus `context_with_system` observation of the same request; a parallel batch that straddled an observation makes absence unattributable while a transcript that names the call id stays positive evidence. Chain reconstruction lists the requests that provably carried a result in order, bounded to `MAX_CHAIN_ENTRIES = 8`, with `stoppedBy` naming the boundary (`absent`, `pruning`, the three session invalidations, `parallel-unattributed`, `other-branch`, `entry-bound`, `no-later-request`) and two `unreconstructable` reasons; evidence retention is bounded (`MAX_TRACKED_RESULTS = 512`, `MAX_REQUEST_OBSERVATIONS = 256`) so a dropped result reads `unknown`/`not-recorded` instead of a stale claim. `createFullFallback().redeliver(id)` returns the complete stored form — raw bytes, else the complete normalized, else the complete rendered snapshot, hash-verified — takes no registry argument, pages nothing, omits nothing and rewrites nothing. The observer (`lib/pi/hooks/visibility.ts`) is registered in the composition root for `tool_result`, `context`, `context_with_system`, `session_compact` and `session_start`, returns `undefined` from every handler (the host keeps its content, details, structured content, `isError` and usage), skips nested call results, maps `session_start` reason `fork` to `branch-switch` and every other replacement to `session-restart`, and counts a rejected recording step instead of raising it into the host. `doctor` prints one ungated line: `visibility: registry on (<n> delivered, <n> observations[, <n> recorder errors]; newest claim: <clause>)`. Evidence is **unit-only**: `npm run typecheck` exit 0; `npm test` 1295 tests, 1295 pass, 0 fail, 141 suites; `npm run check:boundaries` 269 files, 0 violations. What it still does not prove: anything about what the model received — [ADR-0010](adrs/0010-context-visibility.md) keeps **omission disabled**, so every result is delivered in full and no delta is emitted or derived from a visibility answer; `features.incrementalResults` and `features.deduplication` stay off; a later handler, a forced prompt, a payload rewrite or compaction's own summarization requests can still remove evidence unobservably. Deviations: the registry is in memory (no `context_visibility` table, no migration) because a claim is scoped to one runtime and ADR-0010 makes a session replacement a full invalidation, so a persisted claim could only be read by a runtime that never observed it; the producer records the host call id because a `tool_result` observer cannot see the recall row, and leaves the leaf unstated because Pi's leaf advances with every message; `full.ts` repeats `recall`'s raw→normalized→rendered preference order because `lib/context/recall/` was outside this phase's delegated surfaces; the real-host behaviour of the observer itself is inherited from the SPIKE-04 probe and was not re-driven, and the integration suite is run by the parent. Next work: O06 owns incremental rendering with explicit full recovery, and it may rely only on the full-redelivery rule. |
| E01 routing steps 3-4 and novelty | done | `lib/intelligence/retrieval/routing.ts` now plans all four steps as pure functions and `retrieve.ts` executes them through one shared knowledge-round collector: one bounded preliminary round only when the leading side answered nothing and the `auto` decision was already ambiguous, and at most one expansion round on exactly the four observable signals the plan names (`code-missing-documented-identifier`, `key-without-code-definition`, `document-references-contract`, `selected-kind-no-matches`), each counted inside the existing budget and deadline and every skipped round reported as a limit. Novelty stays inside the existing ranker: a unit that merely restates evidence the code already answers is ordered behind units that add something, and reserved slots count only novel units. No new flag, config key, budget field or second ranker. 17 new cases (13 adaptive routing, 4 ranking fixtures for primary/contract/test roles and the ambiguity fallback); 1262/1262 unit, boundaries 262/0, and the flag-off differential over 10 queries is byte-identical to the base commit. Deliberately absent: signals the plan does not name, expansion under an explicit selector (unchanged limits), and a second expansion round (`expansion-skipped:<signal>:rounds:1`). |
| B01 non-code fixtures (offline half) | done (offline, no model) | `benchmarks/non-code/**` measures one real `explore` call per pinned query against `benchmarks/fixtures/non-code-repo` (24 files, 16 queries, all twelve BENCHMARKS §10.1 classes) and reports recall@k, byte-exact span accuracy, required-evidence coverage, routing, redundancy, provider calls per content kind and latency per class, with four worktree-mutation hard checks and two parser-failure checks. Reuses the existing retrieval metrics helpers instead of a second metrics path; 43 unit cases prove the arithmetic and that the gold is not vacuous (moving one sentence fails one case by name). Committed run: [non-code-retrieval.md](../benchmarks/reports/non-code-retrieval.md) — per-kind R@10 code 0.83 / docs 0.71 / config 1.00, required coverage 1.00 / 0.71 / 1.00, expected-kind lead 14/14, determinism 16/16 item-identical over three repetitions, fabricated spans 0, mutation checks 4/4. Measured misses recorded rather than hidden: an adversarial README decoy leads one query, a Japanese prose query false-abstains, and a dotted camelCase key path is not recognised as a key-path signal. Latency includes the provider's index check per call and is not comparable across index modes; tokens are byte estimates, never bills. 1288/1288 unit at commit time, boundaries 262/0. Still open: the live half (B03a) needs the owner's budget and attempt cap. |
| SPIKE-06 (full) and later items | pending | none |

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

**Where the non-code amendment sits relative to this gate.** Nothing above changes. Documentation and configuration retrieval (E-12..E-15) is a P1 capability that does not enter the gate slice and cannot justify expanding it: the gate slice, its arms, its budgets and its decision rules stay exactly as written. During the gate only compatible interfaces may be prepared — the provider port shape, the pool-separation and reserved-slot parameters of the existing ranker, and the config keys — and none of them is enabled or advertised. Implementation begins after the gate is positive, as an independently disabled increment (`features.knowledgeRetrieval` off), or stops with the gate. If the core gate fails, a separately measured documentation benefit is evidence for a scope decision by the owner, never a substitute for fixing or stopping the core. The SPIKE-07 questions may be answered before or during the gate because they cost no model call, but a negative answer (no FTS5, unusable parser ranges) only removes a design option; it does not change the gate.

Corrections from SPIKE-02 and SPIKE-03 (the section 12 gate is unchanged):

7. **CodeGraph transport is the CLI, not MCP.** `explore` and `node` have no JSON mode, so our `explore` composes `query`, `context`, `callers`, `callees` and `impact` plus local reads; prose is never parsed into edges. Readiness comes from `status --json` `initialized` (it exits 0 on an unindexed project). Sync before a query when `status` reports pending changes, a non-complete index or a rebuild in progress, because `query` serves deleted or renamed symbols until then. Every returned range is checked against current bytes before it becomes a `SourceRef`.
8. **Bash facts.** `structuredContent.exit_code` is present and correct for every completed call and absent when the tool throws (timeout, abort); `details.truncation` is display-only and does not mean data loss.
9. **Test runner.** Unit and integration scripts use globs because `node --test <dir>` fails on Node 22.
