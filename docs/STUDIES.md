# Studies: research and measured evidence shaping this package

This versioned study records the research that shaped Pi Code Intelligence: the questions asked, the evidence found, the conclusions adopted, and the measurements taken here. It cites **official provider documentation, papers by arXiv identifier, and language, runner and standards documentation**. Other harnesses, plugins, products and example projects are described **only by mechanism**; an idea is reported as a mechanism, never as a named endorsement or dependency. CodeGraph is named because it is the structural engine this project depends on and is already recorded in the ADRs.

Author-reported results are labelled as such and are not results of this project. Section 10 contains the numbers measured locally; the working ledger is `odd/tasks/bench-cycle.md` and the recorded reports under `benchmarks/reports/`.

## 1. Research questions and adopted conclusions

| Question | Findings and adopted design |
|---|---|
| Why do agents ignore structural tools? | Learned tool preferences, overlapping descriptions, role allowlists and prompt composition all matter. Adopt familiar tool names, simple contracts, augmentation and measured guidance; do not force use by blocking tools. |
| Does a code graph make agents faster? | Evidence is mixed and depends on retrieval quality, task, model and output. Keep CodeGraph behind a provider port and retained literal search and exact source. |
| How should worktrees be supported? | Separate checkout state, reuse compatible snapshots only with correctness proofs, coordinate same-checkout sessions and bound warm-up. |
| How can round trips be reduced? | Composite retrieval, scoped prefetch, failure and diff context, evidence reuse, batch read and adaptive ranking. |
| How can context be reduced safely? | Command-aware rendering, recoverable output, exact or semantic deltas with visible baselines. Avoid aggressive source compression, retroactive history rewrites and mid-session cache churn. |
| How should shell scripts be handled? | Execute the original script once with native shell semantics, classify with an advisory parser, shape only the final observed output, and attribute mixed blocks only when evidence supports it. |
| How should cheap and frontier models be supported? | Universal minimal schemas, familiar names, explicit outcomes, optional role and model profiles, progressive disclosure and holdout tests. |
| Do we need a new graph engine or Rust? | Not justified by current evidence. Keep a TypeScript core and Pi extension, with a reusable structural provider; a new engine or language requires evidence and explicit approval. |
| How should the structural dependency be used? | Read-only through its public API and CLI: close missing capabilities in our own layer (same-file tests, dynamic imports, doctests, test classification, runner adapters) rather than patching a foreign repository. |

## 2. Structural code intelligence and the engine we use

### 2.1 What CodeGraph gives

The structural provider is CodeGraph, pinned and measured at 1.6.5 in this repository. Its JSON subcommands cover symbol `query`, `callers`, `callees`, `impact`, `context`, `files` and `status`; the high-level `explore` and `node` subcommands are prose only and are never parsed into edges. The provider composes JSON subcommands and local source reads, and checks each returned range against current bytes.

What it exposes directly:

- **Symbol-level impact:** reverse traversal from a symbol with default depth 2–3 (clamp 1–10) and budgets of 10,000 nodes and 50,000 edges.
- **File-level affected files:** `affected` walks file dependents at default depth 5, detects tests by path pattern, and excludes same-file edges, so Rust `#[cfg(test)]` tests in the same file are invisible to it.
- **Public APIs and synchronisation:** `getImpactRadius`, `getFileDependents`, `getNodesInFile`, `getNodesByName`, and `sync()` with SHA-256 content hashes and a watcher.

Measured gaps in the pinned version:

- No per-symbol test mapping and no combined impact-plus-test API.
- Anonymous default exports and higher-order wrappers, dynamic `import(expr)`/`require(expr)`, and Python doctests are unresolved; there is no type checker or language server.
- Re-exports (`export *`) are followed to depth 8 and TypeScript path aliases are supported; Python `__init__`/`__all__` are supported.
- Test detection in `affected` is path-based only; a test scope classifier exists elsewhere in the engine but is not used by `affected`.
- SPIKE-07 measured that CodeGraph does not cover Markdown, JSON, TOML, plain text, MDX, INI or extensionless files; YAML appears only as a file record without ranges.

The engine's own author-reported benchmark used one architecture question per repository, a median of 4 runs, a strong model, and the CLI blocked in both arms: 88% fewer calls, 53% faster, 62% fewer tokens and 44% cheaper. Its stated caveat is about 80% more retrieval context left resident afterwards. The win occurs because one graph query answers and stops (2–4 calls against 6–43); our suites mostly used small repositories, implementation tasks, and no declared `explore` in the replacement arm, so that condition does not transfer automatically.

### 2.2 What the wider evidence says

- A graph augmentation study (arXiv:2410.14684) reported about +2.3 percentage points on a code-repair benchmark when a repository graph was plugged into four systems.
- A controlled study (arXiv:2602.20048, 258 trials) found a large gain on tasks with a **hidden dependency** (99.4% against 76.2% plain and 78.2% keyword retrieval, p<0.001), a loss on structural tasks (76.4% against 79.7–85.1%), and no benefit on semantic tasks. In that study 58% of graph-enabled trials made zero tool calls; when the tool was used, success was 99.5% against 80.2%.
- Vulnerability-detection studies (arXiv:2604.08417, arXiv:2602.06751) show that extra raw context can hurt: one model class lost up to 25% accuracy while token cost rose 94–102%; relevance selection and structured reasoning, not more context, recovered accuracy in another setting.
- Paired retrieval tests (arXiv:2612.04270) found keyword top-5 recall of 48.7% against 31.6–36.8% for graph variants, and graph diffusion lowered an embedding-plus-keyword baseline from 71.8% to 62.4%.

### 2.3 Alternatives by mechanism and the read-only rule

Alternatives surveyed by mechanism only:

| Mechanism | What it offers | Why it is not the baseline here |
|---|---|---|
| Heavier native structural engine | More grammars, hybrid language-server type resolution, documentation and infrastructure edges, trace and diff APIs | Requires a native daemon and binary; scope and resource cost are not justified by current evidence |
| Language-server precision tier | Exact definitions, references and types | Gives no graph or flow view and needs a per-language server; suitable only as optional escalation where static evidence is ambiguous |
| Coverage-based affected-test tool | Maps tests to source line ranges and stores fingerprints in SQLite | Focused on test selection, not general structural retrieval; its store schema informs the auto-test design |
| Result-hook augmentation | Adds structural context to familiar search/read results | Useful precedent for our additive mode; not a replacement for a provider contract |
| Textual ranking or indexed search | Fast candidate discovery | Complements structure; ranking and next-action sufficiency matter more than raw search speed |

**Decision:** keep CodeGraph as a read-only dependency through its public CLI and API, close its gaps in our own layer, and keep an optional language-server precision tier as a possible experiment. Do not modify the foreign repository, do not build a full indexer of our own, and do not introduce a second provider into every request.

## 3. Document and configuration retrieval

The goal is bounded retrieval of documentation and configuration beside code without adding a second agent-facing tool, a second graph engine, a model or a mandatory daemon. Scope and requirements are owned by [ADR-0008](adrs/0008-document-and-configuration-retrieval.md) and [ADR-0011](adrs/0011-knowledge-retrieval-feasibility.md); the module boundaries are in [Architecture §3.1](ARCHITECTURE.md#31-provider-and-resource-kind-routing).

Evidence:

- Code-QA-Bench (arXiv:2605.29277) reports 628 repository QA tasks, 100 documentation-dependent. On those 100, average normalised score rose from 0.860 with code only to 0.931 with documentation access; gains were model-dependent (+0.053 to +0.091).
- Compact documentation (arXiv:2609.31587) reports mean test-pass fraction rising from 0.08 to 0.71 on 11 source-withheld fixtures with optimised descriptions, but inconsistent issue-resolution gains when source was available. Generated descriptions are not a substitute for human specifications or configuration.
- A small contributor experiment on six documentation questions in a repository with 109 Markdown files reported no behaviour change from heading indexing alone; after returning selected sections directly, median calls were 1 versus 4 and cost $0.30 versus $0.54 per cell. It used an experimental branch and one frontier model; it is a design lead, not a reproducible result.
- SPIKE-07 on this repository established that CodeGraph does not index the non-code formats named above, that Markdown sections and JSON Pointer spans are feasible with current dependencies, that YAML and TOML extraction is only partial (anchors, aliases, merge keys, unsafe tags and duplicates are reported rather than guessed), and that SQLite FTS5 with `bm25()` works on Node 22.23.4 and 26.8.1 but is unverified on the declared floor 22.19.

Adopted design:

- One optional `content` selector on `explore` (`auto`, `code`, `docs`, `config`, `all`); explicit selection beats automatic routing.
- Deterministic routing by explicit selector, shape signals and bounded preliminary evidence; no semantic classifier or second model.
- Classification by content rather than extension alone; discovery reuses the authorised scope and ignore policy; no execution, include resolution or remote fetch.
- On-demand extraction: Markdown sections per CommonMark and GFM rules, JSON properties and values addressed by JSON Pointer (RFC 6901), YAML/TOML property blocks with verified source ranges, exact-text fallback for other eligible text.
- Separate candidate pools per content kind, fused by rank only (reciprocal rank fusion) with reserved slots; weak novelty signals yield a location only, never a prose appendix.
- Conflicts between code and documentation are returned as evidence with both locations, never resolved automatically.
- Freshness and permissions reuse workspace identity and byte verification; deduplication requires a proven current and model-visible baseline; no history rewriting.
- On-demand extraction is the baseline. A persistent FTS5 index is feature-gated and built only if profiling shows a real discovery or quality gap.
- Multilingual handling uses Unicode-aware term extraction and language-neutral shapes (identifiers, paths, extensions, keys); English stopword and question-word tables are only a refinement for Latin prose. Fixtures pin identifier-, key-, path- and prose-question shapes in several languages; CJK segmentation, transliteration, semantic understanding and retrieval quality remain open or unmeasured.

## 4. Shell semantics and output handling

The binding contract is [SHELL_EXECUTION.md](SHELL_EXECUTION.md); the central invariant is **execute the requested script once, unchanged, and optimise only output delivered after execution**.

- Shell semantics follow the GNU Bash manual: pipelines, short-circuiting `&&`/`||`, sequencing `;`, background lists and redirections. Parsing proves syntax, not runtime branches, child exit codes or stream boundaries. Never inject `set -e`, `pipefail`, traps, marker commands or extra `wait`.
- Static analysis is advisory and bounded. Use a grammar-aware parser with source spans after a spike; reject parse errors and missing nodes to opaque fallback. Never treat a shell script as an argv vector or use regex as a complete parser.
- Capture uses the host's structured result first: exit code, wall time, bounded combined stdout/stderr and a host-owned spill file when available. P0 is hook-only on the pinned host; no owned capture wrapper was needed. Never reconstruct separate streams from merged output or trust paths printed by commands.
- Attribution has three levels: host-verified boundary and status; strong format recognition labelled `Reported` with aggregate exit preserved; ambiguous or interleaved output passed through as composite. A test summary may prove a reported failure, not an unseen child exit code.
- The owned `bash` replacement in replacement mode delegates to the host factory and returns the host's result unchanged. It adds one optional non-empty `workdir` parameter (resolved against the call cwd, stripped before the host call), keeps the host's execution, bytes, truncation, spill and error strings, and carries the guideline that each call is a fresh shell so agents pass `workdir` instead of `cd`.
- Any package annotation is appended after the host's exact output prefix, delimited as an addition; it never reorders, truncates or rewrites the host's bytes. Downstream structured output, `details` and `isError` stay the host's.

Measured shell-output evidence:

- On the pinned host, a Bash call exposes a structured `exit_code`, `wall_time_seconds`, combined output and a 1 MiB structured limit with host spill metadata; display output has a smaller separate truncation policy.
- Measured `cd` as first token fell from 59 to 12 on `scale` and 68 to 12 on `repos` with `workdir` plus the fresh-shell guideline (run 12); with the never-`cd` guideline in run 14 the baseline stayed at 79 while arm R was 11 on `scale`.
- Deterministic shell-output filters in an independent benchmark solved 54/100 against 57 baseline with +13% cost and +16% input, hid failures in 9.4% of clean outputs, and altered 91.3% of source reads for 6% savings; ANSI stripping was the only safe filter (1.71% of shell characters).
- Reversible spill plus preview kept 77–99% of bytes out of context in local benchmarks; the task outcome is neutral when recovery works and untested when not.
- An execution-rewrite experiment remains separate and opt-in: only an approved no-side-effect equivalence corpus may be rewritten; compound scripts, aliases, expansions, pipes, redirections and background constructs disqualify. Rewriting external comparators are isolated comparators, never the default.

## 5. Prompts, tool schemas, model gap and tool adoption

### 5.1 Evidence on schemas, descriptions and names

- **Schema > description > name.** A controlled metadata study (arXiv:2610.14334) found parameter-schema effects strongest and most stable (23/28 effects excluding zero, median |β| 3.82) against name effects (1.48). With names only, the first-listed tool was chosen 79–96% of the time across several model families; renaming a parameter from `to` to `recipient_id` dropped selection to 1–10%, and identical field descriptions removed most of the penalty.
- **Tool form.** A preprint study reported full parameter schemas beating names alone by about 57 percentage points and dropping descriptions costing about 1.9 points. The answer protocol (JSON/Python versus XML) mattered more than schema format in a published prompt-variation study.
- **Instruction hierarchy is imperfect.** In conflict settings accuracy fell from 91.9 to 70.0 on one model and from 85.9 to 30.7 on another (arXiv:2502.08745); instructions hidden in tool descriptions were followed only 38–54% of turns. "MUST use X" guidance is dropped when the task can finish without X.
- **Position and examples.** Position bias is large in name-only settings but model- and task-dependent (arXiv:2612.17348); concise few-shot examples of 0–3 inside the stable prefix help (arXiv:2604.20148).
- **Guard placement.** In an 8-run audit, guards on file-edit tools were routed around by shell (398 bash calls, 8 writes, 3 edits); a guard inside the shell tool itself is the un-routable form. Our contract forbids blocking native tools to force adoption.
- **Schema portability.** Provider APIs do not all accept composition keywords at the root of a tool input schema: on the pinned host's conversions, the Anthropic non-strict rebuild silently drops a root union, OpenAI transports send it and the API rejects it, and Google preserves it on a route whose subset rejects it. Roots are therefore plain objects (`type`, `properties`, `required`), form rules are validated in the handler, and optional markers are kept off the wire.
- **Model gap and instruction stacking.** A reported single-line description change moved two cheaper models (78%→98% and 85%→100%) while two others stayed at 100%; it used author-selected settings and one skill. Instruction stacking and condition Conflicts (arXiv:2608.02639, arXiv:2507.00699) support isolated schema/description experiments and bounded guidance rather than uncontrolled prompt growth. Schema and name quality motivate isolated parameter tests (arXiv:2510.00307, arXiv:2610.14334), not a universal naming rule.
- **Model training.** DeepSeek V4.1 (arXiv:2609.19969, arXiv:2606.19348 and its model card) was trained with SFT, RL and on-policy distillation across several harness scaffolds including Pi. Same-name replacement is in-distribution in names, but changed schemas and descriptions are not guaranteed in-distribution. Thinking mode requires replaying prior reasoning content.

### 5.2 Adopted interface rules

1. Freeze the leading prompt prefix: tool list order, schemas, descriptions and system prompt; keep history append-only.
2. Rewrite tool metadata only at session start, never mid-session. Trim prompt payload before the first turn.
3. Keep full parameter schemas, parameter-level descriptions, few tools and distinct names; prefer native JSON Schema and JSON/Python return protocols.
4. Use 0–3 concise worked examples inside the stable prefix; prefer imperative one-line guidance that names the tool.
5. Put redirect guidance where the model reads it: the tool description, snippet or guideline, gated on the tool being declared. Global system-prompt sections are not the lever.
6. Keep Explore as a relation and complete-set tool with a narrow disjoint job; never present it as another way to find text.
7. Evaluate interface changes as controlled one-factor experiments with holdout cases and per-model reporting.

Shipped prompt text has a measured byte budget: `explore` description ≤1,600 bytes, snippet ≤160, guidelines ≤512 joined, parameter descriptions ≤512 joined, all four ≤2,400; shipped with the content selector off these are 785, 122, 273 and 259 bytes (1,439 total), and 1,698 total with it on. The loadout seam adds at most 512 bytes across three host-tool description lines (222 shipped). The declared and prompt payload overhead fell from +4,268 bytes in early runs to +767 bytes over native in run 14.

## 6. Context, caching and token economy

### 6.1 Provider prompt and context caching

| Provider | Prefix match | Minimum | Read price | Write price | TTL | What invalidates |
|---|---|---|---|---|---|---|
| OpenAI | exact prefix, explicit or implicit breakpoints | 1,024 visible tokens (current models) | 0.1x | 1.25x (30m) / 2.5x (12h) | 5–10m / 24h by model | tool list/order/schema, system prefix, earlier history |
| Anthropic | hierarchy tools → system → messages, up to 4 breakpoints | 512–4,096 by model | 0.1x (lower on newest) | 1.25x (5m) / 2x (1h) | 5m / 1h | any change to tool names, descriptions or parameters invalidates everything; `tool_choice` only messages |
| Google Gemini | implicit, automatic | 4,096 (current 3.x/4) | 90–95% discount | none now (write charge later) | best-effort up to 24h | tool add/remove/reorder; thinking-level change invalidates 100% |
| DeepSeek | disk prefix cache, best effort | not stated | hit = 2% of miss price | none | hours–days | any prefix change; in-history system updates and addition-only tool loading on V4.1-Flash avoid rewriting the prefix |

Consequences:

- In long agent sessions, 90%+ of input tokens are cache reads; cache traffic is about 87% of reconstructed cost and the always-on harness surface (system plus tools) is 74.7% of billed cost, while tool outputs are 3.3% (arXiv:2607.12161).
- Trim payload before turn 0 and never mid-session: invalidating a 100k prefix costs about 115k token-equivalents extra, while saving 1k cached tokens per turn returns about 100 per turn at Anthropic rates.
- The package rewrites tool descriptions only at `session_start`, never mid-session, and its loadout seam leaves native descriptions byte-identical when the flag is off.
- Thinking-mode tool use on DeepSeek requires replaying prior reasoning content; temperature is ignored while thinking is on.

### 6.2 Measured context literature

- **Observation masking vs deletion.** Delayed or batched masking kept solve rates in 37/42 configurations and could halve cost without cheap caching; immediate deletion hurt in 19/42 configurations (arXiv:2610.35496). Under 0.1x cache reads, no masking policy was cheaper and 26/42 were significantly more expensive, with rolling-window variants +87–116% (arXiv:2611.22238).
- **Injected retrieval.** Appending retrieved code cut searches 18–34% but raised cost 33–42% at 0.1x cache with no measurable resolution gain (arXiv:2611.22238). A 2,848-run analysis (arXiv:2607.12161) found one arm cut result tokens 38% while paired billed cost rose 6.8%, and exact-patch application fell from 27/40 to 15/40.
- **Compaction.** Mechanical retention preserved 79.1% of recurring details against ≤16.0% for LLM summaries (arXiv:2610.31710); post-compaction accuracy averaged 56.7% (arXiv:2611.25673).
- **Cost harness studies.** A 176-configuration study found context management mattered most under small budgets and rare recall of removed content (arXiv:2609.20804); combinations improved cost by up to 35% in another proof of concept (arXiv:2611.12122). These are bounds from tested settings, not forecasts for this package.
- **Compact formats.** Alternative compact formats in multi-turn tool loops lost about 9 percentage points while saving 18% of tokens and caused cascading parse failures (arXiv:2605.29676). Keep the tool protocol native and compare display formats independently.
- **Duplicates.** Byte-identical repeated tool results were 0.3% of result characters across 92 mined sessions (81 of 11,149; 1 in 542 reads); in our own runs they were 0% on `scale` and 4.2–6.7% on `repos`. Exact-duplicate elimination has little volume; the cost is total output volume.
- **Code mode.** Scripted tool execution wins on long chains and large catalogs (vendor-reported −58% to −92% input tokens at equal or +1 pass) and loses on small jobs (about 10x tokens in a local evaluation when steered). Models already emit parallel tool calls when told to, so batching is never a default.

## 7. Evaluation methodology

The project uses five evidence layers before any default changes:

| Layer | What it establishes | Evidence |
|---|---|---|
| L1 Infrastructure | cold/warm index, sync, memory, disk, concurrency, cancellation | wall-time p50/p95, peak RSS, index prep, lock wait, errors |
| L2 Retrieval | pinned queries with verified gold evidence | recall@k, precision@k, MRR, token-budgeted recall, location accuracy, relation precision, abstention |
| L3 Interface | microtasks for selection, arguments, output comprehension, errors, editing | correct next action, invalid arguments, interpretation accuracy, extra calls, edit success |
| L4 Agent | implementation, debug, refactor and testing tasks with an actual model | independently verified pass, turns, tokens, cost, latency |
| L5 Multi-agent | delegation, worker and independent verify across worktrees | aggregate cost/tokens, critical path, duplicate discovery, isolation |

Corpus and protocol rules:

- Small deterministic fixtures first, with seeded symbols, alias imports, dynamic relationships, duplicate test names, changed contracts, errors, unindexed and config files, false-positive lexical matches and no-gold tasks.
- Public retrieval sets may be used only at pinned versions with documented splits and scoring (arXiv:2607.24882, arXiv:2606.07297, arXiv:2602.05892). Published numbers are the authors' own; verify dataset versions, splits and retrieval budgets before quoting them.
- Retrieval evaluation separates code2test, trace2code, comment2context, edit2ripple and no-gold abstention. On one published 225-example v1 set, Recall@20 was 62.99% for a repository-map method, 58.28% for an embedding model, 48.74% for lexical search and 44.92% for a code-embedding model; no provider won all classes.
- Gold evidence is verified against fixture bytes, not prose. Verifiers are deterministic probes, exact byte comparisons or independent acceptance checks; no model grades its own answer. Replay establishes retrieval and rendering differences only; live microtasks and agent tasks establish behaviour.
- Every run records host, provider, model, reasoning level, config, prompt/tool hashes, fixture commit, environment, cache state, index state and pricing assumptions. Cold and warm strata are separate; failures and timeouts are retained; no paid runs happen without an explicit budget and attempt cap.
- Metrics include cost per verified success (all attempts, including failures), turns, direct/nested/backend calls and actual executions separately, wall time with index preparation reported separately, input/output/cache/reasoning tokens, retrieval recall/precision/MRR, redundancy and recovery calls, and zero-tolerance safety failures.
- A pilot is exploratory unless paired repetitions and holdout tasks support a decision. "A cheaper failure is never a saving" is the entry rule: tokens saved on a wrong answer are not savings.

## 8. Benchmark and statistical methodology

The live harness runs five suites: `agents` (16 tasks × 4 arms), `non-code` (12 tasks × 4 content policies), `repos` (13 tasks on pinned clones × 4 arms), `headroom` (4 synthetic tasks × 3 arms) and `scale` (6 synthetic tasks × 3 arms). Arms are:

- **A** bare Pi, native tools; **B** conventional CodeGraph tools; **C** unified `explore`; **D** C plus output adapters and `recall`.
- **P** arm C with prompt guidance enabled; **R** replacement surface (`grep`, `read`, `edit`, and later `bash` with `workdir`) with ownership recorded from the host registry; **K0–K3** non-code content policies (`code`, explicit `code`, `auto`, `all`).
- Every arm declares the same base tool list including `codemode`, and `--tools` is identical for arms that differ only in implementation, so reports identify arms by id and ownership rather than by tool list.

Paired report (`report.json`) rules:

- Outcome buckets stay separate per arm × task and arm × tier/front: `verified-pass`, `verified-fail`, `turn-limit`, `wall-clock-limit`, `aborted`, `error`.
- Pass statistics use only `verified-pass` cells (median and nearest-rank p95); pair differences are arm pair `B − A` over complete pairs sharing `(taskId, repetition)`; incomplete pairs are counted and discarded.
- **McNemar** is the exact two-sided binomial test on discordant pairs, with no continuity correction.
- **Confidence intervals** are 95% task-clustered bootstrap intervals: whole `taskId` clusters are resampled with replacement for 2,000 draws with a deterministic PRNG (seed `20261212` by default) and linear interpolation.
- Each arm pair reports `allTasks` (every complete pair) and `decision` (non-floor tasks only); tasks marked `floor` stay in their own bucket and out of the decision denominator. Top-level pair fields mirror `allTasks`.
- `partialScore` is the fraction of editable files whose per-file byte probe passed when a task names editable files, the gold recall for file-set tasks, otherwise the fraction of probe subtests passed; it is absent when no test ran. Reports give the median over all scored cells and over failing scored cells, with counts.
- **Cost per verified success** is all attempts' cost, failures included, divided by verified successes; it is `null` with zero successes.
- **Counterbalanced order** rotates the starting arm per `(taskIndex + repetition) % arms.length`, so repetitions do not all start with the same arm.
- **Run metadata** records thinking level, provider, model, host version, package commit, repetition seed, counterbalance rule, price-table source and per-cell `warmCache`. `--keep-raw` (default off) writes one raw RPC JSONL transcript per cell; cells also carry `resultTools` (per-tool result bytes and content hash), `cacheHitRatio`, `timeToFirstToolMs`, argument counters and ownership.
- **Nominal intervals and small-cluster caveat.** The `scale` suite has six tasks, so a task-clustered bootstrap resamples six clusters; its intervals are coarse and nominal, not proof of equivalence. The `repos` decision denominator has eleven tasks after two floor tasks are excluded. Small pilots are directional.

The cycle procedure is: state one variant per run; run the declared suite/arms with pinned host, model and caps; read `report.json` rather than raw sums; decide with the verdict rules — **keep** if the decision metric improves without a pass regression, **revert** if a metric regresses with a CI excluding zero or pass drops, **inconclusive** if the CI crosses zero, and **combine** only after each part was measured alone — then record one ledger row at `odd/tasks/bench-cycle.md` and keep reports under `benchmarks/reports/`.

## 9. Auto-test module (designed, not implemented)

The module is designed and **not implemented**; its design is recorded in [Architecture §3.2](ARCHITECTURE.md#32-auto-test-module-designed-not-implemented) and starts only after the current refinement and benchmarks close.

Required behaviour:

- A hook on `edit` (and `write` where owned) runs the affected tests immediately so edit → run tests becomes one step, appending a short deterministic summary such as `Transitive tests 13/14 PASSED, detail in <ref>` with the full detail stored and retrievable.
- **Transitive tests by symbol:** direct tests of changed symbols plus tests of symbols that transitively call them, bounded by configurable depth (default 4) and count (200), widening to file then package/workspace when a bound or unresolved construct is reached. For a test file edit, run the changed tests themselves (`Test changed 5/8 PASSED`).
- **Test kinds:** unit and component tests are selected by symbol/module; integration tests when they import the changed module or a full-run coverage record shows they exercised it; end-to-end tests are never selected by symbol (they exercise a route or workflow), and run only under an explicit route/config widening rule or in CI. Every test carries its kind; a missing kind widens to the file or suite.
- **Runner granularity:** most runners provide file plus name filters — Vitest/Jest file and test-name pattern with JSON/JUnit output; pytest node id and `-k`; `go test` package/file and `-run` regex with `-json`; cargo test substring/`--exact` and nextest filtersets; Gradle/Maven class/method filters; `dotnet test --filter`; PHPUnit `--filter`; RSpec `file:line`; CTest/GoogleTest name filters. Symbol-level selection is used only where the runner test id equals the function name; otherwise selection is by file.
- **Conservative result recycling:** recycle a pass only from a complete, unfiltered, hermetic run over identical content-addressed inputs (source, runtime dependencies, config, environment fingerprint, lockfile, runner command). Always re-run failures, errors, skips, flaky, new, changed and unknown tests; a partial-suite pass never counts as a full-suite pass. Widen to the whole suite on runner config, lockfile, environment, dynamic/reflective, generated-file or parse-gap changes. A commercial test-impact product skips flaky tests using older passes across commits; that is the documented counterexample this rule rejects.
- **Soundness first:** static selection alone has documented misses (dynamic imports, file-read fixtures, static assets, external services, config/global setup, reflection, dependency injection, test-order coupling, same-file tests, macros and generated aliases). Runtime coverage records grow per-test dependency sets and a static graph is additive, never a downgrade of measured dependencies; when the graph cannot prove a test unaffected, the test runs.
- **Speed budget:** measured in this repository, engine index build is 23 seconds for 380 files (42 MB database) and each CLI query is about 0.4 seconds (0.38–0.46 s). The hook must therefore use an in-process engine or warm worker plus a precomputed test-to-dependency table in our store, not spawn a CLI per edit. Selection budget is ≤100 ms warm with a 500 ms hard timeout, falling back to the edited file's tests if exceeded; selection latency is benchmarked separately from runner latency.
- **Store:** per-workspace SQLite in WAL mode, content-addressed and environment-scoped; records runs, completeness and filters, per-test outcomes, dependency sets with file hashes and environment fingerprints; schema version bumps rebuild. 10,000 tests with about 20 dependencies deduplicated fits in single-digit MB.
- **Read-only engine, own layer:** use the engine's public API (impact, file dependents, nodes, content hashes, sync); close same-file tests, dynamic imports, anonymous default exports, doctests, runner-config-driven test classification and per-symbol mapping in our own layer (or an optional language-server sidecar). Never patch the engine repository.
- **Verification plan:** oracle mutation tests on this repository first (edit exported symbol, indirect dependency, file read only via `fs`, test file, config/lockfile, dynamic-import fixture), requiring zero escaped failures; then a dedicated `autotest` suite for the MVP runner languages and pass-recycling oracle.

## 10. Our own measured results

Local measurements are recorded in the reports under `benchmarks/reports/` and the ledger `odd/tasks/bench-cycle.md`; they are not external evidence.

**Offline retrieval (no model).** Stage A and non-code offline fixtures measured span accuracy, ranking and budget behaviour on synthetic repositories; they are retrieval-only and do not claim agent behaviour or end-task value.

**Agent and repository pilots.** An early 8-task × 4-arm screen saturated at 62/64 verified cells and separated no arm. A widened 16-task × 3-repetition pilot had 189/192 verified cells with every cost and turn interval crossing zero. A repository pilot over four pinned repositories found answer-quality parity; apparent large-tier wins were withdrawn after repeated runs reversed them. `explore` was called zero times in 80 early cells and only when the prompt named it; the retrieval capability itself was fixed model-free and reached 100% recall on set questions across the four repositories. These results keep feature defaults off.

**Benchmark cycle runs 1–14.** The measured package overhead and behaviour moved as follows:

| Observation | Measured result |
|---|---|
| Declared and prompt payload overhead | +4,268 B over native reduced to +767 B (run 14); per-turn median tokens fell below baseline at larger sample in run 9 |
| `workdir` and never-`cd` guidance | `cd` as first token 59 → 12 on `scale`, 68 → 12 on `repos` (run 12); run 14 `scale` `cd` A 79 vs R 11 |
| Bounded grep enrichment | 20 verified matches, at most 3 symbols, 2 callers and 1 test reference per symbol; beyond a bound, plain matches plus one `explore` line |
| Duplicate tool results in-session | 0% of result bytes on `scale`, 4.2% (A) and 6.7% (R) on `repos` counting every occurrence of repeated text; redundant after the first occurrence 2.1% (A) and 3.6% (R); census 0.3% |
| Tool output volume | Shell dominates result bytes (about 59%); on `repos` R's grep block was about 1.3 KB larger per call and R explored with more one-purpose calls |

**Run 14 (final recorded run of this cycle):** arms A (bare Pi) and R (same-name replacement surface), model `opencode-go/deepseek-v4.1-flash`, pinned host 1.10.0, caps `--max-attempts` and `--budget-usd 10`, `codemode` was not yet declared in every arm and is now standard in the harness for later runs.

- `scale` (60 pairs over six tasks): A 60/60 versus R 59/60, McNemar p = 1. R was worse in turns (+0.53, 95% CI [0.32, 0.85]), tokens (+4,163, CI [2,416, 6,019]) and cost (+$0.00018, CI [7.2e-5, 2.9e-4]); cost per verified success A $0.00142 versus R $0.00162. The suite is at ceiling; the six-task bootstrap resamples six task clusters and gives coarse, nominal intervals.
- `repos` (39 pairs; 33 in the decision denominator after the two floor tasks are excluded): over all tasks A 35 versus R 36, McNemar p = 1; turns −0.03 CI [−0.36, 0.36]; tokens −4,685 CI [−22,320, 7,052]; cost −$0.00006 CI [−$0.00062, $0.00034]; **cost per verified success over all tasks A $0.00270 versus R $0.00256 (R about 5% better)**; over the decision denominator A 29 versus R 30, cost per verified success A $0.00283 versus R $0.00256, turns +0.03; partial-score medians 1.0 in both arms.

A run-15 note: the parallel-call hint was reverted (it did not lower turns), and with `codemode` declared in every arm its repos leg gave A 35/39 vs R 39/39 (McNemar p = 0.125), codemode used 23-24 times per arm and batch options 0.

Honest limits of that result: one model, one pinned host and one host environment; `scale` has six tasks and is at ceiling, so its intervals are nominal and its turn/token gap has no single proven cause (the arm makes more one-purpose calls where the baseline compounds shell, and carries the payload); `repos` has eleven tasks in the decision denominator; floor tasks are excluded by rule; the suite does not establish an implementation or vulnerability-detection front. No default is promoted on run 14 alone. The next cycle variant (parallel-call hint and run 16's codemode declaration and `explore` text rewrite) remains to be measured.

## 11. Sources

**Official provider documentation:** OpenAI prompt caching (`https://platform.openai.com/docs/guides/prompt-caching`), function calling (`https://developers.openai.com/api/docs/guides/function-calling`); Anthropic prompt caching (`https://docs.anthropic.com/en/docs/build-with-claude/prompt-caching`), tool engineering (`https://www.anthropic.com/research/writing-tools-for-agents`) and context engineering (`https://www.anthropic.com/research/effective-context-engineering-for-ai-agents`); Google Gemini caching (`https://ai.google.dev/gemini-api/docs/generate-content/caching`); DeepSeek KV cache (`https://api-docs.deepseek.com/guides/kv_cache/`), tool calls (`https://api-docs.deepseek.com/guides/tool_calls/`) and thinking mode (`https://api-docs.deepseek.com/guides/thinking_mode/`). Pi extension and RPC documentation (`https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md`, `https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md`).

**Papers and studies (arXiv identifiers):** 2607.12161 (token reduction vs cost), 2611.12122 (cost-efficient harnesses), 2609.20804 (harness design), 2605.29676 (notation/compact formats), 2610.35496 (observation deletion), 2611.22238 (context has a price), 2610.31710 (compact bench), 2611.25673 (post-compaction accuracy), 2502.08745 (instruction hierarchy), 2612.17348 (position bias), 2604.20148 (few-shot tool use), 2505.18135 and 2605.23916 (position bias), 2610.14334 (tool metadata), 2609.22114 (schema filtering), 2609.19969 and 2606.19348 (DeepSeek V4.1/V4), 2405.15793 (agent-computer interface), 2410.14684 (repository graph), 2602.20048 (controlled graph study), 2604.08417 and 2602.06751 (context in vulnerability detection), 2612.04270 (paired retrieval), 2605.29277 (code QA with documentation), 2609.31587 (compact documentation), 2607.24882 (retrieval benchmark), 2606.07297 (exploration isolation), 2602.05892 (context bench), 2608.02639 and 2507.00699 (competing instructions and model differences), 2603.29919 (skill reduction), 2510.00307 (tool description bias), 2408.02442 and 2604.03616 (output format studies). Also: the DeepSeek V4.1-Flash model card, a published function-calling prompt-variation report, a tool-form preprint, and a 2018 vendor engineering report and a 2015 vendor paper on predictive test selection and test scheduling.

**Standards, systems and language/runner documentation:** GNU Bash manual (`https://www.gnu.org/software/bash/manual/bash.html`), Node child process API (`https://nodejs.org/api/child_process.html`), CommonMark (`https://spec.commonmark.org/current/`) and GFM (`https://github.github.com/gfm/`), JSON Pointer RFC 6901 (`https://www.rfc-editor.org/info/rfc6901/`), SQLite FTS5 (`https://www.sqlite.org/fts5.html`), CodeGraph API/CLI reference (`https://github.com/colbymchenry/codegraph/blob/main/site/src/content/docs/reference/api.md`, `.../cli.md`), and runner documentation for Vitest, Jest, pytest, cargo test/cargo-nextest, `go test`, Gradle, Maven, `dotnet test`, PHPUnit, RSpec, CTest and GoogleTest.

### Addendum: the architecture suite (runs 17-18)

When discovery itself was the task (deterministic flow, impact, caller and complete-set questions on pinned repositories, including two large-repository tasks on vitest), all three arms — bare shell, separately declared structural tool listed first with trigger text and a worked example, and the replacement surface — solved the same number of tasks (20/20 and 29/30) and the separate tool was called once in 30 cells. The pair with the rewritten description and first position spent significantly more tokens than the bare baseline; the replacement surface did not differ significantly. Conclusion recorded: structure embedded in the familiar tool names is the approach that holds; the separate tool is an optional explicitly-invoked extra, not a bet.

### The mechanism cycle (runs 19-27)

A second cycle tested mechanisms rather than wording, on the same pinned model, with the instrument from section 3 (paired arms, counterbalanced order, task-clustered bootstrap, exact McNemar, separate outcome buckets) and two new suites: a hard suite (deterministic vulnerability audit with decoys, exploit fix, cross-package renames) and composite architecture tasks requiring several relations at once on large pinned repositories. Findings: explicit workflow playbooks in the system prompt are the strongest selection lever measured (separate tool calls rose from ~0 to 20-21 per 18 cells; unified search calls rose to 59-97) but cost tokens and, when they said to trust results without verification, produced wrong answers; a drift-nudge message was neutral; a same-name alias (`find`) was never invoked; transparent interception of shell discovery results did not fire on simple-only detection because real shell usage is 99.6% compound, and after compound parsing gave no benefit; tool-order plus tool-local redirect metadata moved unified search use without prompt bloat but hurt accuracy on real repos; the replacement surface regressed on the hard tasks while the unified search tool on native tools held or improved cost per verified success on real repositories and reduced turns on composite discovery tasks. Conclusion recorded: one familiar, well-named search entry point with modes (including related-context bundles) is the surface worth shipping; system-prompt instruction stacking is not, and force-style redirection trades accuracy for tool-call counts.

### Closing experiments (runs 28-30)

Three further ideas from the workflow, context and developer-loop research were measured against the bare and unified-search arms and none was adopted: conditional per-mode worked examples moved mode diversity (including the first explicit callers call) but cost turns; a session context/read guard with append-only stubs never engaged in real repository tasks (zero stubs, few and unique reads) and was discarded; dropping the `mode` selector for argument-shape routing with edit-ready snippets left search called once in 24 cells (routing not exercised), and a short tool-local verification/minimal-diff contract had the worst cost per success. The recorded conclusion is that the unified search tool is the surface worth carrying forward, prompt and guard stacking do not pay in turns or accuracy on this model, and deeper gains should come from reducing test/verification work through a conservative transitive test module rather than from more prompt text.

### Transitive test selection module: design, oracle and measured effect

A conservative auto-test module was designed from test-impact-analysis practice (pytest-testmon block/import dependencies, Vitest/Jest changed and related-test graphs, cargo-affected/cargo-litmus static and coverage maps, Go package/test caching, ts-morph reference precision) and from TDD evidence (small positive external-quality effect and little overall productivity effect in a 27-study meta-analysis; sequencing less important than granularity and uniformity; harness practice: focused RED/GREEN behavior tests, proportionate verification, advisory related-test feedback). It adds one default-off feature: a SQLite WAL store of content-addressed runs and outcomes, a uniform adapter contract (detect, enumerate, argv, machine-readable report parse, input fingerprints) with adapters for Node builtin, Vitest, Jest, pytest, Go and Rust, static dependency extraction for JS/TS, Python, Go and Rust, a precomputed indexed selection map (warm query 0.53 ms, select 5.69 ms; 500 ms timeout with fallback), conservative widening (config, lockfile, generated, dynamic, parse gap, unknown or e2e tests, no match -> whole suite), edit/write hooks that append a deterministic summary and retrieve full detail via a gated tool, fail-open preservation of host results, and bash test-run observation with recycling only from complete unfiltered hermetic runs with identical inputs (failures/skips/flaky filtered runs never recycle). A frozen mutation oracle over 6 fixtures/4 languages x 9 cases measured 54/54 cases with zero escaped injected failures, 72 of 222 tests saved (32%), and exposed two real adapter bugs fixed with regression tests. An agent-level paired run on three tiny Node tasks showed the hook firing in every cell but no turn saving and +1,621 tokens per cell on ceiling tasks: the mechanism's proven gain is avoiding test executions and keeping soundness, not reducing turns when the agent would run one short suite itself.

### Auto-test policy experiment (run 32)

After measuring real session behavior (80% filtered test commands, test turns ~12% of turns / 14% of tokens, model re-runs tests itself) and real-repo hook timings, a paired suite tested normal vs TDD prompts and four hook policies on six mostly-tiny tasks. Results: all arms passed 18/18; TDD prompts added turns without pass gain; the no-rerun guidance variant cut the agent's duplicate test commands (34→24) and significantly reduced turns/tokens versus default autoTest, while direct-only scope and code-only trigger were worse; however no autoTest policy beat bare Pi on wall time or cost per verified success because the hook's own test runs added overhead that the tiny suites did not repay. The feature therefore remains default off, with the no-rerun guidance variant recorded as the best opt-in configuration; harder, iterative and real-repository tasks are required before any default adoption.

### Real-repository validation and final status of the auto-test module

A conservative transitive-test module was validated beyond synthetic fixtures on provisioned copies of three real repositories (Go `ken`, Rust `cargo-litmus`, JS `fastify`): 17 frozen mutation cases with a full-suite oracle per case passed with zero escaped failures and zero timeouts, saving 3,198 of 17,109 executed tests, with selection averaging 33 ms (max 102 ms) and conservative recycling (188 hits / 752 misses). The validation exposed and fixed real defects: JS directory/package-entry resolution (`require('..')` to `fastify.js`, 100/100 test files), unsupported-language widening, Go dynamic subtest gap scoping, and Rust nested/doctest enumeration plus mixed unit/integration targets. Real-repository timing showed that gap scoping and incremental map updates are essential (incremental map 8-94 ms vs 50-956 ms before; steady hook 248-290 ms on vitest/self vs 729-1074 ms). Dependency evaluation measured the in-process CodeGraph library at <36 ms warm vs 0.7-1.3 s CLI at a 298 MiB/native packaging cost; the MCP daemon returns prose only and was rejected for structured evidence; own extractors matched parser libraries without missing edges. At the agent level, a paired suite with normal/TDD prompts and policy variants (no-rerun guidance, direct-only scope, code-only trigger) showed all arms passing, TDD prompts adding turns without pass gain, the no-rerun guidance cutting duplicate test runs and reducing turns/tokens versus default autoTest, but no autoTest policy beating bare Pi on wall time or cost per success on the ceilinged tasks. The feature therefore ships default off, with the no-rerun-guidance variant recorded as the best opt-in configuration and the selection/recycling engine validated on real repositories.

### Evidence sufficiency beyond offline replay: rejected

A general production evidence-sufficiency strategy — deciding before a lookup that the model already holds sufficient visible evidence and skipping or narrowing the call — was evaluated and rejected. The offline checkpoint replay (`benchmarks/retrieval/evidence-checkpoint-replay.ts`) proves only the mechanism: when the question and its verified current-revision answer coverage are supplied externally, redundant lookups can be avoided. A production guard would have to infer that sufficiency from request wording and previously delivered bytes, and the measured cases do not support that inference: an improvised lexical factory proof selected the wrong witness (`NONCE` instead of `secureHeaders`) while a stricter predicate missed two real factories, and the earlier session context/read guard never engaged in real repository tasks (zero stubs) before being discarded. The visibility registry establishes that bytes were delivered to the transcript, not that they answer the next question, and the mutation flag only signals possible staleness. Blocking or narrowing native `read`/`grep` on such an inference would trade a known correct lookup for an unproven suppression, which the native-first rule and the rejected interception arm (measured wall-time regression, no turn or cost gain) both argue against. The checkpoint replay stays as a benchmark instrument; no production sufficiency guard is added.
