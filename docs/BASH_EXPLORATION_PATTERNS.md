# Bash exploration patterns observed in sessions and benchmarks

This catalog exists to drive a native, CodeGraph-independent code-intelligence provider ("Gentle
Graph"). It records how the agent actually explores with Bash and tools, what evidence each
command combination produces, how many turns/tokens it consumes, and what native operation could
replace it (or must not).

## Provenance and limits

- Primary bench context: `docs/SEARCH_BENCH_OPTIMAL_USAGE.md` and the 48-cell arch run
  `2ff00a4` (8 tasks, arms A/S/SB/SG/SX/SI; all arms 8/8 verified, 1 repetition at ceiling, model
  `opencode-go/deepseek-v4.1-flash`, cap $5, `--keep-raw`).
- The transient raw directory `/tmp/gpHphEHw/bench-arch-2ff00a4.iqTpAC` is **not present** in the
  current sandbox (`RAW_MISSING`), so exact per-command frequencies for that run cannot be
  re-tallied now. Exact commands/bytes cited below come from tracked artifacts derived from that
  run or a second tracked run (`benchmarks/reports/unified-search-arch.md`), plus the 548-session
  report (`benchmarks/sessions/reports/session-test-behavior.md`). Items marked *est.* are
  estimates from gold/exposure, not measurements. Future benchmark runs should archive raw
  transcripts under a durable, non-transient path outside `/tmp`.
- Ceiling caveat: all 48 cells passed, so turns/cost/tokens below are descriptive (n=1), not
  statistical evidence.

## 1. How much the agent explores, and what the task actually needs

| Task | Required gold/verifier fact | Gold size | Native A actual | Typical exposure vs gold |
|---|---|---|---:|---:|
| fastify-request-flow | 9 `file:line:name` chain from route to `Reply.prototype.send` | ~0.3 KB *est.* | 7 turns, 9 Bash + 1 read, $0.00358 | 34.9 KB → ~1% relevant *est.* |
| hono-middleware-reexports | 6 dirs whose `index.ts` re-exports a factory from sibling; exclude const/import-only | ~0.15 KB *est.* | 4 calls / 5 turns, $0.00150 | 11.6 KB → ~1% *est.*; S arm 61.1 KB via `sed` dumps |
| nest-execution-context-callers | 11 non-test files constructing `new ExecutionContextHost(`, any specifier; exclude specs/type/re-export/declaring file | ~0.55 KB *est.* | 5 turns, 2 greps + loop, $0.00238 | S cheapest: 5 turns/$0.00160, one search 2.7 KB → ~20% *est.* |
| nest-execution-context-relations | definition + 11 callers + 14-importer partition direct/via-reexport + 19 spec consumers | ~1.6 KB *est.* | 7 turns, 15 Bash/Python, $0.00710 | 91 KB → ~2% *est.* |
| nest-helpers-impact | 9 non-test import statements for `ContextIdFactory\|HttpAdapterHost`, partitioned via barrel vs relative; exclude declarations/tests | ~0.45 KB *est.* | 5 turns, 4 Bash, $0.002075 | 16.4 KB → ~3% *est.*; SB 22.9 KB |
| vitest-start-flow | 5 implementation declarations + 4 call edges incl. package `__vitest_source__`; ignore overload headers | ~0.3 KB *est.* | 5 turns, 10 Bash, $0.00354 | 25.9 KB → ~1% *est.*; SB 113.6 KB |
| vitest-stringify-callers | definition/export + 7 files importing the binding through re-export chains and calling it; exclude JSON.stringify/flatted/type-only/re-export-only | ~0.35 KB *est.* | 7 turns, 14 Bash, $0.00688 | 63 KB → <1% *est.*; SB 175 KB / 65 searches |
| vitest-stringify-relations | same definition + 7 callers + flow `processError→printDiffOrStringify→printReceived→stringify` + 2 test files (incl. alias) | ~0.6 KB *est.* | 8 turns, 14 Bash, $0.00885 | 99 KB → <1% *est.*; S 187 KB |

**Key observation:** the graded facts are tiny (hundreds of bytes to ~1.6 KB), while exploration
exposes 11–175 KB per cell. Most bytes are noise for the task. Turn/cost differences come from
how many times the agent had to re-query/re-read to *find and trust* those few facts.

### Real-session benchmark

From `benchmarks/sessions/reports/session-test-behavior.md` (548 sessions; raw commands
deliberately withheld in the tracked report):

- Bash accounts for **17,568 assistant turns (59.6%)** and **61.8% of tokens**; test commands are
  **3,595 (79.7% filtered)** (`node --test` 1,679, `jest` 524, `pytest` 338, `cargo test` 402,
  etc.), median 8 test commands per session-with-tests, 21.5% after the last edit; 84.8% happen on
  later turns. Bash remains the execution surface for builds/tests/scripts/edits/verification.
- Codemode: 1,281 calls; internals not inspected in that report — an open measurement gap.

## 2. Command pattern catalog

Frequency/byte notes are from tracked raw-derived evidence where available; absence of a pattern
from summaries is not proof it never appeared in raw.

| # | Pattern / primitive | Representative observed form | Observed/derived frequency and cost | Evidence produced | Native replacement or keep Bash |
|---|---|---|---|---|---|
| 1 | Broad text search | `grep -rn "stringify" packages --include=*.ts … \| head -n 200`; `grep -rn --include=*.ts --include=*.tsx -E "(import\|export).*\bstringify\b" packages` | `stringify-callers` rep0/rep1: 65,485 B / 60,264 B result bytes over 16/14 calls; A broad grep 22–23 KB | Candidate files/lines; often capped/noisy | `search{query,regex,include,exclude,scope,output_mode:"files_with_matches"\|"content"\|"count",limit,offset}` with truthful total/nextOffset |
| 2 | Targeted line search | `grep -n "prepareVitest\|createVitest\|resolveConfig" …`; `grep -nE "^\s*(export\|import).*from ['\"]\./"` | vitest-start A: 10 Bash (`grep -n` + `sed`), 25.9 KB/5 turns | Declaration lines or export lines | `search` text content + statement-aware import/export grouping |
| 3 | Context-window grep | `for f in $(grep -rl "ExecutionContextHost" …); do … grep -n -B12 -A3 …; done` | nest-relations rep1: 73,711 B across 13 Bash | Import surroundings/edges; bridge hidden specifier | `search{context:2..5}` now bridges lines, but statement grouping is the real fix (target kind + specifier) |
| 4 | File-list discovery / glob + dump loop | `for f in src/middleware/*/index.ts; do cat "$f"; done`; `ls`; `find packages ...` | hono: S dumped all index files → 61.1 KB, 5t/$0.00432; SB listed paths first then re-read (22 calls/33.4 KB); 60,162 B/7 Bash in rep1 | Exhaustive file list; mostly unrelated bodies | Typed `paths/glob` operation returning paths/count with scope/include/exclude; never dump bodies for inventory |
| 5 | File/body range reads | `sed -n '1,200p' packages/utils/src/display.ts`; `sed -n '80,290p' …/cli-api.ts; echo ====; grep -n …`; `cat helper-barrel` | start-flow A 10 Bash / 25.9 KB; rep0 15,302 B/5 Bash; SB 49 reads/122 KB after reference-only search | Bodies/ranges/declarations | `read` batched ranges/`outline:true` + `reads`; structural `context` excerpts; do not read what search already showed |
| 6 | Chained `;`/`&&` with `echo ====` separators | `sed -n '80,290p' …; echo ====; grep -n …`; `cd … && grep … && cat …` | Recurring in tracked reps; A fastify/test tasks; SB fastify 21.6 KB/7t | Several file slices in one turn (one model turn, multiple bytes) | Parallel tool calls/multi-range read in one turn; same semantics, less transcript/context |
| 7 | Inline scripting / classification | A nest-relations wrote Python extractors (`python …`) to group imports/specifiers; `for` + `grep` loops as classifiers | A nest-relations: 15 Bash/Python calls, 91 KB, 7t | Import/export grouping, direct-vs-barrel partition | Native `import/export statement graph` + resolved specifier/origin operation; labels `verified-origin`/textual |
| 8 | Codemode-wrapped search/Bash loops | `Promise.all(pkgs.map(p => tools.search({query:'stringify',scope:'packages/'+p, output_mode:'files_with_matches'})))`; nested `grep -rn`, `cat|head`, `sed` scripts | SB `stringify-callers`: **65 search calls, 57 nested in 5 Codemode calls**, 11t/$0.01512, 370k tok, 175 KB; S `stringify-relations`: 26 search + 9 Codemode (31 nested), 187 KB | Repeated per-package/per-specifier search results; mostly duplicate/partial evidence | First-class batch/parallel query support, one combined regex/statement query; truthful coverage stops loops; do not optimize tool by housing more loops |
| 9 | Per-anchor / per-variant search splitting | SB fastify: 3 searches (`routeHandler`, `runPreParsing`, `handleRequest`) then 2 reads + Bash grep; SB relations: quote/specifier/export variant probes | SB: 105 search calls/8 cells; fastify 7t/21.6 KB; half of stringify loops variant spam | Separate definitions/refs; misses combined flow/edge view | One regex per multi-anchor question or batched parallel calls; composite evidence sections for distinct anchors if measured |
| 10 | Verification re-grep / distrust loop | S nest-callers: search (2.7 KB) then Bash grep + per-file loop anyway; SB relations: identical 17,004 B grep result returned twice; read of `helpers.ts:355..370` after outline already showed 364–393 | ≥3 tracked cells; duplicates ~2× useful bytes | Re-confirmation of facts already found | Decisive coverage footer: exact total/nextOffset/`scope-complete` stop signal; byte-verified ranges; never repeat covered ranges |
| 11 | Write answer / execute builds/tests/git | `write answer.json`; real sessions: `node --test`, `jest`, `pytest`, `cargo test`; `git status/diff/log` | Bench: writes every cell; real sessions: 3,595 test commands etc. | Artifacts/test outcomes | **Keep Bash/write/test tools**; native layer should surface affected tests/impact but never replace execution/editing/scripts |

Patterns **not observed in the tracked summaries** for these 48 cells: `rg`, `awk`, `perl`, `node -e`,
heredocs, `xargs`, `sort|cut|uniq` pipelines, `git ls-files`, `git log/show`. `docs/SHELL_EXECUTION.md`
documents generic pipeline shapes (`rg -n … | head -30`, `grep … | wc -l`, `cd && npm test; git
status; rg …`), and `benchmarks/replay/captures/git-*.txt` are Git fixtures, not agent transcripts.
These gaps are a reason to instrument/archive raw commands next run before optimizing for them.

### Command combinations and why they exist

1. **Grep → filter → read the hit range** (`grep -rn … | grep -v spec | cut -d: -f1 | sort -u`
   then `sed`/`read`): the agent first builds a candidate set, then needs bodies or exact specifier
   lines. Each stage is a turn/context re-ingestion. A native result must carry the exact relevant
   statement/line and a trustworthy set total so the filter/read stage disappears or is one
   targeted call.
2. **Find/glob → per-file cat/sed loop**: used for inventories/middleware trees. The agent does
   not want every file body; it wants one fact per file. A `paths` inventory plus statement
   predicate returns only that fact.
3. **Multi-command batched reads**: the agent parallelizes via Bash separators because a single
   `read` turn costs less than many round trips. Native batched `reads`/parallel tool calls in
   one turn preserve this without shell parsing.
4. **Inline Python/Node classifier**: appears when grouping by import specifier/re-export needs
   programmatic reasoning the current tools don't expose. Native import/export graph + resolved
   origin replaces it.
5. **Codemode loop**: appears because one broad query hit a cap (`limit:500` clamped to 200) or
   looked incomplete (`match-limit`, `relations-truncated`, “not proof of absence”). The model
   then enumerates package/scope/variant slices. Fix credibility/caps/statement output, not the
   loop primitive.
6. **Native Bash test/build/git**: intentional execution, keep as Bash. Git history/blame is a
   separate future capability; don't infer from arch cells.

## 3. Mapping from Bash combinations to native operations

| Bash workflow | Native evidence operation | What must be returned (and not returned) | Minimum expected improvement |
|---|---|---|---|
| `grep -rn [-E] … [--include …] \| grep -v …` | Text/evidence search: regex, ignoreCase, scope, include/exclude, context, output_mode (`content`/`files_with_matches`/`count`), limit/offset + truthful total/nextOffset | Matching lines/statements or path set/count; no bodies unless context; explicit cap/total | 1 call instead of broad grep + filter loop; fewer noise bytes |
| `grep -rl` / `grep -n` / `sed -n` on matched imports | Statement-aware import/export operation: complete statement (multiline), specifier, target kind, file/range, re-export flag | One statement per match (not the line fragment, not whole file) | Eliminates `ContextIdFactory,` missing `from '@nestjs/core'` reads |
| `python`/`for` loops classifying specifiers | Import/export graph + binding/origin resolution: importers of binding, direct vs re-export chain, package exports map, `verified-origin` vs `textual-candidate` | Verified mapping with confidence/labels; unresolved listed, never silently guessed | Replaces custom classifiers; enables re-export tasks where text search cannot prove origin |
| `grep -rn` + `cut`/`sort`/`uniq` file set | Path/glob inventory + set search (`files_with_matches`/`count`) | Paths workspace-relative, exclusions honored, total/nextOffset | No body dump; exact set partition |
| `sed`/`cat` chains for flow edges/declarations | Flow/edges operation: ordered declaration and call/edge evidence (`file:line:name`) for an anchor/path | Declarations + edge lines, not full function bodies | 2 turns vs 5–8; much less noise |
| `for ...; do sed -n ...; done` | Batched read/ranges/outline (`read` reads array, outline) | Only requested ranges/symbols; dedupe already-delivered blocks | Same one-turn batching without shell/echo separators |
| `grep -rl …` later re-grep verification | Coverage/diagnostics output (`complete-within-scope`, totals, `nextOffset`, limits, provider freshness) | Trustworthy stop or exact next page; no vague “not proof” footer repeated | Stops re-grep loops (SB relations 17 KB duplicate grep; 65-search loops) |
| Builds, tests, scripts, git, writes | Keep Bash (plus existing write/edit/read tools) | Do not emulate arbitrary execution | No change; native layer may help find affected tests |

## 4. Native tool/operation implications

The catalog argues for **capabilities inside one query tool** rather than multiplying modes or
tools:

- **Needed evidence operations:** text search (literal/regex, output modes, include/exclude,
  offset/limit, context), path/glob listing, declarations/symbols, import/export statements,
  references/callers/direct+resolved importers, tests (import/alias evidence), ordered flow edges,
  impact/dependents, bounded read/context excerpts, index/coverage status. Optionally Git
  history/diff later as a separate capability (there is no architecture-task evidence for it).
- **Tool surface:** keep one query tool (`search`, query-primary, current name and base surface)
  plus `read`/edit/bash; do not add separate `impact`/`test`/`callers`/`glob` tools by default.
  The bench showed tool/name proliferation does not overcome adoption (SI command got 1 call;
  SX alias 3 calls; SB strict rule was the only strong adoption lever), and stronger prompt
  rules alone increase turns when outputs lack facts. `search_many`/batching remains Codemode-only
  or internal guidance until measured; parallel independent calls in one turn should be the
  first-class path.
- **Background/native maintenance:** a lazy per-root background indexer/watcher (started on
  session/tool touch, not at import; cancellable; bounded concurrency) can keep the evidence
  graph warm without blocking queries. Queries return from warm snapshot with freshness labels or
  live fallback; no hidden stale claims. Optional shared daemon only if multi-session measurements
  require it.
- **Do not replace Bash:** test/build commands, arbitrary scripting, Git operations, and edits stay
  Bash/write/edit. Never route discovery queries through a shell in the native layer.

## 5. Open measurement gaps (archive before next design baseline)

1. Raw 48-cell transcripts are missing now; next live run must copy raw JSONL to a durable
   artifact location and produce a machine-derived command-frequency table per arm/task.
2. Codemode-internal calls (1,281 real-session calls; SB 57 nested searches) need instrumentation
   to separate model loops from tool batch behavior.
3. Relevance bytes/tokens per command (gold facts vs emitted text) require a small scorer or
   manual per-task labels; today’s `~1–3%` figures are estimates.
4. `rg/xargs/heredoc/node -e/git ls-files` frequencies are unknown in this data; don’t design
   exclusively for tracked patterns.
5. Non-code/config corpora and Git-history tasks are separate; test their Bash/tool mixes
   independently.

## References

- `docs/SEARCH_BENCH_OPTIMAL_USAGE.md` — per-task gold/context and optimal-use review.
- `benchmarks/reports/unified-search-arch.md` — tracked raw-derived command/byte evidence.
- `benchmarks/sessions/reports/session-test-behavior.md` — 548-session Bash/test behavior report.
- `odd/tasks/search-cost-turns.md`, `odd/tasks/search-adoption-experiments.md` — screening arms,
  costs, turns, adoption and strict-rule evidence.
- `benchmarks/agents/corpus/arch/{tasks.ts,gold/answers,probes}` — task prompts, gold facts,
  exact verifiers.
- Raw current run: `/tmp/gpHphEHw/bench-arch-2ff00a4.iqTpAC` (not present at review time).
