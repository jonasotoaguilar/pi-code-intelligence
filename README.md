# Pi Code Intelligence

A native Pi extension for code discovery and evidence. The default surface adds `search`: pass a literal such as `application/json`, a glob such as `src/**/*.ts`, a symbol, or a question such as `who calls refreshSession?`. It chooses the route from the query (a literal, a path/glob, a symbol, a relationship question or a free-form question). An optional `workdir` targets another path or linked worktree (resolved against the call cwd, like `bash`), while `scope` restricts within the resolved workspace. Use `read` for a known range; source lines `search` already showed in full count as read, and a partial `search` result is not proof that nothing was missed. The `search` description and guidelines are task-first mini-training — task → needed evidence → exact `search` call(s) (definition/callers/importers, re-export origin, tests, impact, related/flow, statements, paths/counts): same-anchor evidence together in ONE query, distinct anchors as parallel independent `search` calls in one turn (Codemode batching too), and N Bash turns (grep chains, find+cat/sed, pipelines, per-package loops) collapsed into ONE scoped/combined search, combining plain text/path/count/files/context with `read` `outline:true`/`reads` only for missing bodies; beyond Bash grep they name re-export origin, direct-vs-via-re-export importers, verified vs textual-candidate labels, static tests, impact/flow/related and coverage/total/nextOffset, plus the result Stop line that ends every structural result (`complete-within-scope` with no limits/unresolved = stop; partial obeys its named limit once by narrowing or `offset` via `total`/`nextOffset`, never re-grep). Per-variable Bash equivalents live in each parameter description (`cd` base/workdir, `grep -E`/`-i`/`-C`/`-A`/`-B`, `head`, paging, `grep -n`/`-rl`/`-c`, `--include`/`--exclude`). Bash stays for builds, tests, git, scripts and running programs. Prompt budget for `search` text: description 1857 (cap 2300) + snippet 80 (cap 160) + guidelines 769 (cap 900) + parameter descriptions 982 (cap 1200) = 3688 bytes (cap 4300). `edit` refuses a file changed on disk since its direct full read; re-read and retry.

Where the host compatibility gate permits, `read`, `edit` and `bash` are this package's compatible same-name tools: `read` adds batched/selector reads and skips whole unchanged blocks already shown by `search`; `edit` adds multi-file `files`, explicit `replace_all`, single-file `range`/`newText` line replacement and single-file `symbol`/`newText` definition replacement (resolved through the structural graph, never guessed; refused by name when no graph is composed or the name is ambiguous); `bash` accepts `workdir` for a single call, without changing the next call's directory. Each one delegates to the host's own execution when its added form is not used. `grep`, `write`, `find` and `ls` stay host-owned. No separate setup is needed to enable this baseline. See [the shipped defaults](#shipped-defaults) for other capabilities and [the benchmarks](docs/BENCHMARKS.md) for what was measured. These functional defaults do not by themselves establish fewer turns or faster tasks.

## Start here

Not sure which one to open? [docs/README.md](docs/README.md) maps each question to its document.

| Document | Purpose |
|---|---|
| [PRD.md](PRD.md) | Authoritative product goals, scope, functional requirements, acceptance criteria and release policy. |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Modular TypeScript package layout, dependency boundaries, diagrams and distribution. |
| [docs/METHODOLOGY.md](docs/METHODOLOGY.md) | Engineering and benchmark-driven development workflow. |
| [docs/SHELL_EXECUTION.md](docs/SHELL_EXECUTION.md) | Compound scripts, pipelines, mixed batches, attribution, native execution and safety tests. |
| [contracts/DATA_CONTRACTS.md](contracts/DATA_CONTRACTS.md) | Internal evidence, execution, context and persistence contracts. |
| [docs/TECHNICAL_SPEC.md](docs/TECHNICAL_SPEC.md) | Architecture, Pi integration, providers, algorithms, storage, lifecycle and failure semantics. |
| [contracts/TOOL_CONTRACTS.md](contracts/TOOL_CONTRACTS.md) | Model-facing schemas, descriptions, result examples, prompt profiles and configuration contracts. |
| [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) | Dependency-ordered work items, technical spikes, verification and release gates. |
| [docs/BENCHMARKS.md](docs/BENCHMARKS.md) | Reproducible evaluation methodology, experiment matrix, fixtures and decision rules. |
| [docs/adrs/](docs/adrs/) | Accepted decisions, the alternatives each one rejected and its consequences. |

Two names recur below. *Documentation and configuration retrieval* (E-12..E-15) is also called *non-code retrieval* or *knowledge retrieval*, and its flag is `features.knowledgeRetrieval`. The *gate slice* is the subset that the early evidence gate G0 in [plan §12](docs/IMPLEMENTATION_PLAN.md#12-early-evidence-gate-g0) must prove before the rest of the core work starts.

## Knowledge base / memory (Engram)

For the Context Engine's durable knowledge/memory front we use **Engram** (local-first Go binary
with SQLite/FTS5, CLI/MCP, and Pi-native `mem_*` tools via `gentle-engram`). It is an **external
prerequisite**, not bundled in this package: install the core binary from
<https://github.com/Gentleman-Programming/engram> (e.g. `brew install gentleman-programming/tap/engram`
or a release/`go install`) and enable Pi integration with `engram setup pi` (or
`pi install npm:gentle-engram@0.9.0` + `pi-engram init`), then restart Pi. CIE remains our
deterministic Code Graph/evidence provider; Engram stores durable decisions, conventions, learnings
and memory, and is verified against current code before being treated as code fact. Full setup,
integration boundary, privacy/retention and troubleshooting: [`docs/ENGRAM_KNOWLEDGE_BASE.md`](docs/ENGRAM_KNOWLEDGE_BASE.md).

## Quick path

1. Read [PRD.md](PRD.md) for what the product must do, then the capability status below for what exists today.
2. Check which plan items have command evidence in [plan §11](docs/IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections); an item not listed there is pending.
3. Verify the package locally with `npm run typecheck`, `npm test`, `npm run check:boundaries` and `npm run smoke:pack`; `npm run test:integration` adds the real-host cases and skips the ones whose host is absent.
4. Continue with the next unblocked plan item. Paid benchmarks stay opt-in.

## Which tool fits the next step?

| Need | Use | Stop when |
|---|---|---|
| Locate exact text or files | `search` with quoted text or a bounded glob, optionally with `scope` | The hit or path is known. Use `read` for just the needed ranges; batch independent ranges. |
| Locate a definition or understand a relation | `search` with a bare identifier or the whole relation question | The verified evidence answers the question. Lexical fallback is not a call graph; direct callers are not proof of re-export closure. |
| Apply already-known changes | `edit` for exact replacements, `replace_all` for repeated literal replacements, `range`/`newText` for whole 1-based lines in one file, `symbol`/`newText` for a symbol's verified definition lines, `write` for complete file contents | The intended bytes are present. Use native sibling calls or a Codemode batch when available; order same-file mutations. |
| Get the next behavior result | `bash` for the project's focused test, build or Git command | The required check has a known outcome. In TDD, observe RED before the implementation batch, then GREEN. |

The [scripted Pi integration](tests/integration/compat/workflow-tools.test.ts) verifies a glob, a
bounded batched read, one Codemode call grouping test writes and the focused RED check, and a second
grouping implementation changes and GREEN. It proves data and behavior on that fixture, not adoption,
latency, or savings. Shell commands remain available; no shell syntax is prohibited by this guidance.

## How this package is documented

This package follows specification-driven development: product requirements (what/why), technical design (how), executable work plan (what to implement and verify), evidence (why a decision is plausible). Requirement IDs link artifacts. The plan is intentionally not a claim that the proposed APIs work on the user's installed version.

## Capability status

The documents describe the full proposed product; not every requirement is shipped. [Plan §11](docs/IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections) records the evidence for what is implemented, and [plan §12](docs/IMPLEMENTATION_PLAN.md#12-early-evidence-gate-g0) defines the early gate that the rest of the core work waits on.

| Capability | Status |
|---|---|
| `search` with `{query, scope?, workdir?, regex?, ignoreCase?, context?, limit?, offset?, output_mode?, include?, exclude?}`: additive Bash-equivalent text/path exploration controls (`output_mode` values `content`/`files_with_matches`/`count` mirror `grep -n`/`-rl`/`-c`; `offset`+`limit` paginate, past-end is an explicit notice) where `regex`/`ignoreCase` (and `output_mode`/`include`/`exclude` on structural-looking queries) select the text route, path-like queries keep the path route for path-honoured options, `context` alone keeps the structural route and expands bounded excerpts around non-primary items (text routes keep context lines; omitted/`context: 0` is byte-identical), and `limit`/`offset` paginate any route; one discovery tool that routes automatically by query shape (quoted literal text, path/glob, identifier, relationship question, test-evidence question or free-form question); no mode knob, no hidden index creation or maintenance; an explicit tests request orders test candidates ahead of other context without claiming coverage; one query may explicitly combine several evidence types for the same anchor (tests, callers, impact, flow, related) and returns one bounded grouped answer with per-type coverage; multiple independent searches are separate parallel `search` calls in one turn (Codemode batching too), with no separate batch companion tool | implemented, **on by default** (`features.search`; pin it off explicitly to disable). Same workspace cache and host authorization as `explore` |
| `explore` with `{query, scope?, content?}`: deterministic intent, rank fusion, routing steps, verified current source, scope denial | implemented, off by default (`features.explore`); the `content` selector additionally needs `features.knowledgeRetrieval`. Measured offline only |
| `rewrite` with `{scope, oldText, newText}` (literal preview), `{scope, pattern, replacement}` (syntax-aware preview for JS/TS/TSX plus Python, Rust, Go, Java, C, C++, C#, Ruby, Lua, Bash, JSON and YAML; PHP and Vue honestly `unsupported-language`) or `{planRef}` (apply): a bounded replacement discovered across an explicitly scoped set of files, previewed with per-file occurrence counts and bounded before/after snippets, then applied as exactly that previewed set | implemented, **on by default** (`features.rewrite`; a project config layer may only turn it off, never on, and every execute additionally requires `rewrite` in the host's active tool set, rechecked after workspace resolution). Literal form works without the optional parser; AST form uses pinned `@ast-grep/napi` 0.51.4 (single-node patterns, captures, outermost match wins with `skippedNestedMatches`; malformed/unsupported/backend-missing refuses honestly). Preview writes nothing and returns `planRef` only for complete coverage; apply revalidates previewed bytes and AST span signatures, is not atomic and reports each file `edited`/`failed`/`notAttempted`. Applying runs no tests automatically |
| `autoTest` edit/write hooks: transitive test selection, deterministic summary (`Transitive tests X/Y PASSED (R recycled), detail in AT-<id>`), SQLite content-addressed store, conservative recycling, gated `test_evidence` retrieval tool, configurable trigger/scope/no-rerun policies | implemented behind disabled `features.autoTest` (default off). Oracle: 54/54 synthetic + 17/17 real-repo mutation cases (Go/Rust/JS), zero escaped failures, 3,198/17,109 tests saved on real repos; incremental map 8-94 ms, selection avg 33 ms; agent paired suite: TDD prompts add turns without pass gain, ATG no-rerun guidance cuts duplicate test runs and beats default autoTest turns/tokens, but no policy beats bare Pi on wall/cost — feature stays off with ATG as best opt-in |
| `recall`, SQLite session store with raw/normalized/rendered levels, config, `doctor`, local telemetry | implemented; `recall` needs `features.recall`, output shaping needs `features.outputShaping`, telemetry is local and on by default, and config and `doctor` are always available |
| Bash observation, Git log/status, search, TypeScript-diagnostic and Vitest/`node:test` adapters, mixed-batch attribution, operation fingerprints and stored deltas | implemented; a repeated capture renders as a delta only behind `features.incrementalResults`, and [`output.maxDeltaChain`](docs/IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections) is enforced by delivery: at the bound the full form is redelivered. By default `bash` is this package's same-name replacement adding a per-call `workdir` (execution stays the host's), where the pre-registration gate permits; beside Gentle Shell quiet tools the gate declines and the host's own `bash` stays |
| Workspace identity and leases, mutation invalidation, compatibility adapter, visibility registry | implemented; the registry carries unit-only evidence and never authorizes omission |
| Documentation and configuration retrieval: knowledge provider over Markdown, JSON, YAML and TOML, `explore.content` routing | implemented behind the disabled `features.knowledgeRetrieval`; measured offline on one synthetic repository only |
| `read` `section`/`key`, `read` batch (`reads`) and `symbol`, explicit `outline`, `grep` structural annotation, and automatic structural continuation for truncated plain `read` of supported multi-language files (JS/TS/TSX, Python, Rust, Go, Java, C, C++, C#, Ruby, Lua, Bash, JSON, YAML; PHP/Vue no map) | delivered in explicit `replacement` mode, which stays off by default ([ADR-0012](docs/adrs/0012-same-name-replacement.md)): the matching half is the host's own definition and only the model-facing text changes where documented, so `details` and `structuredContent` stay the host's. Explicit `outline:true` returns a bounded (100 symbols / 8192 bytes) body-free symbol listing from one captured byte buffer (1 MiB cap; unsupported grammar, invalid UTF-8, parser failure, over-cap and aborts refuse honestly), with details `{selector:"outline",path,symbols,omitted}` and no snapshot arming; outline-derived `offset`/`limit` ranges can be read in one `reads` batch graph-free (up to 10 items / 51,200 bytes), while `symbol` needs the structural graph. A direct plain `read` that the host actually truncates on a supported multi-language file tees the exact host stream bytes (coded cap 1 MiB) and appends a bounded (<=12 symbols/2 KiB) outline of the omitted tail with exact line ranges and next offset; no re-read, no map in batch/nested/selector/paged reads, and any capture/parse doubt omits the map. Not delivered: `grep` `contextMode`, never built |
| Failure-aware retrieval of the new and modified failures of a parsed test or compiler capture (E04) | implemented behind the disabled `features.failureRetrieval`; unmeasured, and it reads the report the output pipeline already parsed, so it also needs `features.outputShaping` |
| Incremental results, delta omission, preview, prefetch, handoff, index seeding, P1 intelligence (X01–X06) | planned, not delivered, off by default |
| Persistent documentation index (SQLite FTS5) and semantic retrieval | not implemented (EXP); FTS5 was observed on Node 22.23.4 and 26.8.1 and is unverified on the 22.19.0 floor, and enabling it needs a measured benefit ([ADR-0011](docs/adrs/0011-knowledge-retrieval-feasibility.md)) |

Offline retrieval evidence exists for code on one synthetic fixture ([Stage A](benchmarks/reports/stage-a.md)) and for code, documentation and configuration on one synthetic fixture ([non-code retrieval](benchmarks/reports/non-code-retrieval.md)). Neither report involves a model, so neither says anything about task success, turns, cost or elapsed time, and neither promotes a default.

## Release status, defaults and limitations

**Release-readiness statement.** This is a development build. Experimental capabilities ship behind flags that are off by default; the product baseline is the exceptions pinned below — `search` and `rewrite` on by default, and `bash` replaced by default (delegating to the host's own execution, adding `workdir`) where the pre-registration gate permits, with the host's own `bash` as the fallback when it declines. Native `read`, `grep`, `edit`, `write`, `find` and `ls` stay host-owned, no active tool set is forced, and every shipped default is pinned below by a test. No efficiency claim of any kind is made: `B03` has run twice — 32 cells on a saturated corpus, then 192 cells on a widened one with three repetitions ([agent-pilot-2.md](benchmarks/reports/agent-pilot-2.md)) — and no arm showed a cost, turn or success difference larger than the interval the harness can resolve, the interface microbench `B02` and the non-code pilot `B03a` have not run and each needs its own approved budget, and both [BENCHMARKS §1](docs/BENCHMARKS.md#1-decision-rule) and [plan §12](docs/IMPLEMENTATION_PLAN.md#12-early-evidence-gate-g0) state that an inconclusive result promotes no default. Nothing in this package is a claim that it saves calls, turns, tokens, time or money.

### Implemented today

Each item traces to a command-evidence row in [plan §11](docs/IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections).

- **`explore`** (`lib/intelligence/`): deterministic intent resolution with Unicode-aware term extraction, structural and textual providers, rank fusion with per-kind reserved slots, four-step routing for non-code content, verified current source and explicit partial coverage. Off by default.
- **`recall`** (`lib/context/recall/`, `lib/storage/`): bounded paging and query over stored output, answering the best level still held (raw, then normalized, then rendered) with explicit expired, denied, partial and unavailable states and no re-execution.
- **Bash observation and output shaping** (`lib/pi/hooks/bash-result.ts`, `lib/output/`): one observation of the native result, conservative adapters for Git log, Git status, search, TypeScript diagnostics and the Vitest/`node:test` families, mixed-batch attribution, integrity self-checks and raw fallback. The captured text stays byte-identical.
- **Knowledge retrieval** (`lib/providers/knowledge/`, `lib/intelligence/retrieval/knowledge.ts`): Markdown sections by heading ancestry, RFC 6901 JSON values, YAML and TOML key paths, every span sliced from hash-verified current bytes, and a typed outcome for every failure (`partial`, `stale`, `unsupported`, `denied`, `cancelled`). Behind `features.knowledgeRetrieval`; no index exists.
- **Workspace and safety services**: checkout identity, per-workspace leases with crash recovery, mutation invalidation after a real `edit`/`write`, current-source verification, and the compatibility adapter that reports the integration mode actually in effect.
- **CIE worktree index** (`lib/providers/code-intelligence.ts`, `lib/code-intelligence/indexer.ts`): the first-party CIE provider is the shipped default. Each workspace resolves to its exact canonical root; the content-addressed store is shared across worktrees of the same repository while each worktree keeps its own manifest, and no external index binary is spawned. A terminal CIE outcome is reported honestly and retrieval falls back to textual matching. Multi-language syntax facts now persist in the same `blob_facts` store as JS/TS facts (keyed by content hash + parser/version + `multilang:<grammar>:<tier>` kind) and are reused without reparse; JS/TS facts are untouched in shape. Grammar-unavailable and textual-candidate fallbacks are never persisted (re-derived per build so a missing backend cannot poison the store), parser failures persist honestly as parser failures, and corrupt or over-large (`payload-too-large`, 8 MiB default cap) stored facts are named (`multilang-fact-unusable:`/`multilang-fact-not-cached:`) with an honest reparse fallback.
- **Context Engine slices 0–7**: implemented, each behind its own default-off gate (slice 8 deferred). Slice 0 is the offline `buildContext` benchmark arm; slice 1 planner-driven budgets (`features.plannerBudgets`); slices 2–3 project/git context and static analysis (`features.projectContext`, `features.staticAnalysis`, with stable-prefix delivery and the widened claim gate); slice 4 multi-language fact persistence above; slice 5 token-ledger telemetry + stable-prefix audit; slice 6 the injected-only memory boundary (`features.memoryContext`); slice 7 the keyed handoff bundle (`features.handoffContext`).
- **Local telemetry, config resolution and `doctor`** (`contracts/config.ts`, `lib/telemetry/`, `lib/pi/commands/`): layered config with project-layer protection and restart diagnostics, redacted local counters, and one read-only report of flags, ownership, store, output limits and compatibility. Telemetry events may carry additive `tokenLedger` entries (kinds `section`/`provider`/`tool`, max 8 per event); `aggregate.ledger` summarizes delivered bytes / bytes÷4 estimated tokens (plus reported cache read/write tokens) per kind/name, bounded to 64 distinct keys with overflow counted, never enforced as a cutoff, and `doctor` prints the ledger totals/breakdown when entries exist.

### Experimental, behind an off-by-default flag

- `features.explore`, `features.recall` and `features.outputShaping` — the gate arms; each must be turned on explicitly and stays off until `B03` reports.
- `features.knowledgeRetrieval` — the whole non-code retrieval path, including `explore.content`; the offline half of `B-07` measured it, the live `B03a` pilot did not run.
- `features.incrementalResults` — a repeated capture renders as a delta against the session's own baseline of the same operation; off, and no omission or preview is emitted either way.
- `features.failureRetrieval` (E04) — the Bash arm that appends the verified current source of the failures this
  session's comparison calls new or modified; delivered, off, and unmeasured.
- `features.prefetch` (E03) — the prompt hook's bounded evidence arm; declared, validated and off.
- `features.autoTest` — post-edit/write test selection, conservative recycling and the gated `test_evidence` tool; off by default, audited in `odd/tasks/auto-test-module.md`.
- `features.plannerBudgets` (Context Engine slice 1) — planner task-kind/role/model budget narrowing for `search`/`explore` inside the shipped hard ceilings, with tier-aware expansion; off by default, byte-identical shipped budgets while off, tighten-only in project layers.
- `features.projectContext` (slice 2) — language-neutral project rules/docs discovery delivered in the stable prompt prefix, plus detected ecosystem build/test/lint commands and changed files labelled by exact mode/tier through an in-memory fingerprint-keyed session cache. The prompt path builds no CIE facts, so changed files deliver as honest `textual-fallback` (no symbol identity claimed there; the semantic diff API claims symbols only with CIE facts and a non-textual tier). The fingerprint is HEAD + porcelain status + a bounded content hash of dirty/untracked files + the workspace root (untracked directories are expanded to their individual files — a second edit under a collapsed `?? dir/` entry moves the fingerprint); truncated, malformed or over-cap fingerprints are incomplete and never cached. A JS build/test/lint command is detected only when its script is present in `package.json` and a lockfile names the package manager — a lockfile alone never implies a runnable command. Off by default (no discovery, no git calls, no prompt change while off), tighten-only in project layers.
- `features.staticAnalysis` (slice 3) — normalized diagnostics from captured Bash output (static vs executed-test labelled honestly), plus the widened labelled-claim verification gate. With `features.projectContext` also on, the detected lint command — only lint; build/test commands are never auto-run — additionally runs bounded through the injected runner (explicit argv, no shell, hard caps/timeouts; spawn/timeout/unrecognized stays honest `unknown`/`unavailable`, never clean) and its labelled evidence joins the prompt block and the claim gate. A truncated capture (producer or runner flag) is `partial` with a named truncation limit and rendered as incomplete counts, never a clean complete zero; static vs executed-test labels are preserved. Off by default (no producer runs, shipped structural wrapper exactly while off), tighten-only in project layers.
- `features.memoryContext` (slice 6) — advisory memory reads only through a client the host injects at registration (`RegisterOptions.memoryClient`); no client is shipped or loaded, writes stay off unconditionally, and with no client injected every read is honestly `unavailable`; off by default, tighten-only in project layers.
- `features.handoffContext` (slice 7) — consumption of a host-supplied handoff bundle (`RegisterOptions.handoffBundle`) keyed by worktree identity + revision (HEAD + bounded dirty-content fingerprint); the receiver re-verifies spans, delivers only re-verified spans on a match, and on a same-worktree mismatch re-retrieves fresh spans (host-injected `RegisterOptions.handoffRetriever`, else the built-in reread re-reads referenced files in this worktree and verifies each span against current bytes — range in bounds and recorded symbol still present in range — emitting only freshly verified spans with current hashes; a deleted symbol is withheld and resolves to an honest re-retrieve with nothing delivered, never re-emitted as verified) with sender spans withheld — cross-worktree bundles are rejected outright without consulting the retriever — and language/tier labels are preserved never upgraded; off by default, tighten-only in project layers.
- `features.rewrite` — the scoped multifile rewrite tool (`{scope, oldText, newText}` or `{scope, pattern, replacement}` previews, `{planRef}` applies exactly that set; AST form uses optional `@ast-grep/napi` with lazy dynamic grammars for JS/TS/TSX/JSX, Python, Rust, Go, Java, C/C++, C#, Ruby, Lua, Bash, JSON/YAML, while PHP and Vue refuse honestly as `unsupported-language`); on by default, tighten-only in project layers.
- `prompts.enabled` — the prompt hook exists (`lib/pi/prompts/`) and registers only when the flag is on; it has no plan §11 evidence row and no measured effect.
- `output.mode` `adaptive` — selectable, unmeasured, and not the default; `aggressive` is deliberately not selectable (EXP04).

### Blocked, and by which decision

| Blocked capability | Blocking decision |
|---|---|
| `grep` `contextMode` | Not built: `contextMode` was never built. Replacement mode itself is no longer blocked — see [ADR-0012](docs/adrs/0012-same-name-replacement.md) and SPIKE-05b |
| Annotation of `read`/`grep`/Bash-search matches (E02), delta omission and incremental rendering (O05/O06), preview | [ADR-0003](docs/adrs/0003-pi-1-8-host-contract.md) and [ADR-0010](docs/adrs/0010-context-visibility.md): a hook that returns content replaces it and drops `structuredContent`, and a later handler, a forced prompt, a payload rewrite or compaction's own summarization can remove evidence unobservably — so rewriting is not additive, omission stays disabled and the visibility registry may only claim "present in Pi's pre-request transcript" |
| Prefetch (E03) | It depends on prompt-injection evidence SPIKE-04 left unproven ([ADR-0010](docs/adrs/0010-context-visibility.md)) and stays past the gate in plan §12. Failure-aware retrieval (E04) injects no prompt — it appends one block to a Bash capture — so it is delivered behind its own flag instead, still unmeasured |
| `B02`, `B03`, `B03a`, `X01`–`X06` | Paid evaluation: the owner approved the recorded caps (about 40 attempts or 5 USD per run, plan §11 Stage B row) and `B03` ran twice inside them on 2026-12-09 — first 32 cells on a saturated corpus, then 192 cells on a widened one with three repetitions ([agent-pilot-2.md](benchmarks/reports/agent-pilot-2.md)) — which is why no default is promoted: no arm separates from the native baseline by more than the harness can resolve. `B02`, `B03a` and `X01`–`X06` still need their own approved budget |
| Index seeding (X04) and shared caches | SPIKE-06 full isolation is still pending (plan §11) |

### Never measured

No document in this package reports any of the following, and none of them may be inferred from the reports that do exist:

- **Any model-facing effect**: task success, turns, tool calls, input/output tokens, cost, or elapsed time on a real task. `B02`, `B03` and `B03a` have not run.
- **Any efficiency number.** The only measurements are retrieval metrics on two synthetic fixtures ([Stage A](benchmarks/reports/stage-a.md), [non-code retrieval](benchmarks/reports/non-code-retrieval.md)). Tokens there are bytes/4 estimates rather than bills, latency includes provider index checks and is not comparable across index modes, one repository proves nothing about other layouts, and differences of a few hundredths are noise.
- **Benefits of prompt sections, telemetry, the knowledge index, replacement mode or omission** — the first three are off or unbuilt and the last two are blocked above.
- **The Node floor.** Runs are observed on Node 22.23.3/22.23.4 and 26.8.1; 22.19.0 itself is not observed.
- **The Gentle Shell overlay and quiet-tools stack.** 23 integration cases skip on a host without the pinned checkout at `GENTLE_SHELL_ROOT`.

### Shipped defaults

`tests/unit/contracts/defaults-audit.test.ts` pins every leaf of the shipped default set to the decision that established it: the test fails when a default changes without a matching ledger entry, every flag that is waiting on a gate is asserted to ship `false`, and every key the ledger calls alive must name the runtime reader that still reads it. The `search` and compatible `read`/`edit`/`bash` defaults are the product baseline (unified-search-baseline S4–S5, T6), not a measurement promotion — no efficiency claim follows from them — and both live pilot halves remain unrun.

**Removed keys are rejected, never ignored.** `features.changeRetrieval`, `features.deduplication`, `features.handoff`, `features.indexSeeding`, `features.executionReuse` and `features.knowledgeIndex` were declared, validated and defaulted while no runtime path read them, so they were deleted from the contract ([S5](odd/tasks/tool-surface.md)). (The slice-7 gate is the distinct, live key `features.handoffContext`, not the removed `features.handoff`.) A configuration layer that still sets one fails validation as a whole and reports `Unknown key "<section>.<key>".` with code `unknown-key` at that path; nothing is silently accepted and nothing is partly applied. Check your agent-home and project configuration for those six keys after upgrading.

| Area | Shipped default | Why |
|---|---|---|
| Tool ownership | `replacement`, `replaceTools: ["read", "edit", "bash"]` | Compatible same-name `read` (batch/selectors, reuse of complete unchanged blocks delivered by `search`), `edit` (multi-file `files`, explicit `replace_all`, single-file `range`/`newText` lines, single-file `symbol`/`newText` definition lines) and `bash` (`workdir`); each delegates to host execution unless its added form is used; the gate declines beside Gentle Shell quiet tools and the host's own tools stay as fallback. `grep`, `write`, `find`, `ls` stay host-owned |
| Gate arms | `explore`, `recall`, `outputShaping` off; `search`, `rewrite` **on**; Context Engine gates `plannerBudgets`, `projectContext`, `staticAnalysis`, `memoryContext`, `handoffContext` all off | `explore`/`recall`/`outputShaping` must be turned on explicitly (`B03` has not run); `rewrite` is on by default and can be pinned off by an explicit layer (project layers tighten-only); `search` is the product baseline and can be pinned off by an explicit layer (project layers tighten-only); the five Context Engine gates ship `false`, are tighten-only in project layers, and while off leave shipped budgets/prompt/verification behavior byte-identical (memory/handoff also consult no injected client/bundle) |
| Non-code retrieval | `knowledgeRetrieval` off | Offline measurement only; `B03a` has not run |
| `explore` content default | `explore.defaultContent: "code"` | The value an omitted `content` argument resolves to, which is what the routing already did before the key existed. It exists so the `auto` policy can be measured at all: a benchmark cannot force a per-call argument, so without this key `B03a`'s K2 arm had no cells. Nothing has measured `auto`, so the default stays `code` |
| Remaining feature flags | all off | Each waits on a gate named in the audit ledger. `features.augmentation` has a real runtime path (E02's read annotation, one-shot Bash literal capture annotation with rearm/availability filtering, and the bounded `turn_end` verification nudge) and ships `false` until something measures that cost |
| Providers | structural `cie`, textual `ripgrep` | T22 default switch: the first-party CIE provider is the shipped default (41/41 languages by registry — real or delegated AST), serving from a lazily loaded content-addressed store and `none` is unchanged. No fallback structural provider is injected; a terminal CIE outcome is the honest typed outcome and textual fallback answers from there. Only a user/global/session layer may switch providers; a project layer may only tighten `providers.structural` to `"none"` (or repeat the value already in effect), and an untrusted project layer is ignored entirely |
| Output | `mode: safe`, `maxDeltaChain: 3`, `retainRaw: false`, `retentionDays: 7`, `maxStoreMiB: 128` | ADR-0006 bounds and privacy; no measurement set them, and no delta is emitted at these defaults because `features.incrementalResults` is off |
| Prompts and profiles | `prompts.enabled: false`, guidelines on but read only when prompts are on, role `default`, model profile `universal`, no routing | Conservative baseline; no measured prompt effect |
| Telemetry | on, `includeSource` and `includePrompts` off | Local counters only; with every gate arm off no session store is opened and nothing is recorded |

### Verification evidence

Recorded on 2026-12-09 on Node v22.23.3 with the Gentle Shell checkout absent:

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0, no diagnostics |
| `npm test` | 1356 tests, 1356 pass, 0 fail, 0 skipped (158 suites) |
| `npm run test:integration` | 189 tests, 166 pass, 0 fail, 23 skipped — all for one reason: Gentle Shell checkout not found at `/home/sv-home/dev/upstream/gentle-shell` |
| `npm run check:boundaries` | 276 files checked, 0 violations |
| `npm run smoke:pack` | packed 141 files, allowlist 141 files, 0 problems; a real `pi ... --mode rpc` host loaded the package, registered `code-intelligence` and ran `doctor` with exit 0 |
| `node --test tests/unit/contracts/defaults-audit.test.ts` | 1 test, 1 pass, 0 fail |

Counts are a snapshot of this tree; the commands, not the numbers, are the contract.

## How to hand this to an agent

Place these files at the root of a new project, retaining the `docs/`, `contracts/`, and `assets/` directories. Give the agent the following task:

> Read PRD.md, docs/ARCHITECTURE.md, docs/TECHNICAL_SPEC.md, docs/SHELL_EXECUTION.md, docs/METHODOLOGY.md, contracts/TOOL_CONTRACTS.md, contracts/DATA_CONTRACTS.md, docs/IMPLEMENTATION_PLAN.md, and docs/BENCHMARKS.md. Inspect the actual repository and installed Pi versions first. Begin with the technical foundation and baseline instrumentation in the implementation plan. Validate every claimed integration using the pinned public APIs and executable tests. Implement in dependency order, update the requirement traceability and status, and record ADRs for deviations. Keep experimental capabilities disabled until their gates pass. Do not invent benchmark results or silently reduce scope.

## Reading order and conflict resolution

1. Safety and the host's existing authorization constraints take precedence.
2. PRD defines scope and behavior; the technical spec and tool contracts define proposed implementation details; the plan defines sequencing; benchmarks define evidence needed for activation.
3. If two normative documents conflict, record the issue and resolve it explicitly; do not silently choose the easier implementation. Update affected documents together.
4. Use requirement IDs rather than copying long instructions into prompts.

## Key decisions at a glance

| Area | Decision |
|---|---|
| Shape | One native Pi extension written initially in TypeScript, with a host-independent intelligence core. CIE is the shipped default structural provider, not a public tool contract. |
| Tool surface | `search` on by default, plus the gated `explore`, `recall` and `test_evidence` (auto-test detail). Targeted upgrades to familiar native tools; non-invasive hooks as the compatibility baseline. `bash` replacement is the default but still preflighted: on Gentle Shell the gate requires disabling quiet-tools, because a load-time same-name registration aborts the host, and a declined gate leaves the host's `bash` in place ([ADR-0009](docs/adrs/0009-gentle-shell-compatibility.md), [ADR-0012](docs/adrs/0012-same-name-replacement.md)). |
| Engines | Three main engines: Agent Interface, Adaptive Evidence, Output & Context. Shared workspace, persistence and evaluation services. |
| Runtime cost | Local, deterministic routing, ranking, output transformation and result comparison. No extra LLM call required for runtime optimization. |
| Non-code content | Code, documentation and configuration are retrieved through one tool and one evidence pipeline: an internal knowledge provider behind the existing provider ports, on-demand extraction from Markdown/JSON/YAML/TOML, and routing that never assumes semantic understanding of natural language. Disabled by default; see [ADR-0008](docs/adrs/0008-document-and-configuration-retrieval.md). |
| Profiles | Role and model profiles are configurable; prompt additions are optional and additive. Preserve permissions and exact source. Never treat omitted output as a successful execution. |
| Workspaces | Worktree-aware isolation, freshness, bounded indexing, optional safe seeding, and cross-process coordination. |
| Scope | Full scope remains in the PRD; milestones and evidence gates determine implementation/activation order. All first-party implementation is TypeScript; any future language change is outside the scope and requires explicit approval. |

**Next step:** read [PRD.md](PRD.md), then confirm current status in [plan §11](docs/IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections) before starting any item.
