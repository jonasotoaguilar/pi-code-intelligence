# Auto-test module: transitive tests after an edit, and a test-result store

Feature: a new module of the package (own layer over the structural engine, which is used read-only) that,
after an edit or write, finds the tests that transitively depend on the changed symbols, runs them in the
same hook, appends a short summary to the tool result with the detail stored for retrieval, and keeps a
per-test result store so a later full-suite run can recycle unaffected passing tests while always re-running
the rest. Status: **designed, not implemented**. Implementation starts only after the current refinement and
its benchmarks are closed. Branch: to be created.

Evidence and named sources: `docs/research/AUTO_TEST_MODULE_EVIDENCE.md` (local dossier, gitignored).

## Specs

**S1 — The hook.** An auto-test hook attached to our `edit` (and to `write`, if we own it or can hook it)
that, after a file is edited or written, determines the affected tests and runs them immediately, so the
turn sequence edit -> run tests becomes one step.

**S2 — Transitive tests by symbol.** "un hook de auto test, que con una tool se obtengan los test transitivos por
simbolo, o sea los test directo que usan esa funcion, y los test de las funciones que usan esas funcion, ahi
habria que ver hasta cuantos niveles estos, porque podria extenderse mucho." Direct tests of the changed
symbols plus tests of the symbols that transitively call them, bounded depth and bounded count.

**S3 — Result in the tool output, detail in the store.** Append to the tool result something like
"Transitive tests 13/14 PASSED, detail in <ref>" — short, English, deterministic. The full output is stored
(DB, file, or the store chosen in the design below) and readable in part or in full through a tool.

**S4 — TDD shape.** If the edited file is a test file, there are no transitive tests: run the changed/created
tests themselves and report "Test changed 5/8 PASSED, detail in <ref>" (red is an expected first colour). If
the write is a test file, run the whole file; if the write is a normal code file, obtain the transitive tests
of every symbol in it.

**S5 — Test engine discovery and granularity.** Detect the project's test engine/runner (once, cached, retried
when it fails), run the affected tests, parse machine-readable results. Use per-symbol/test-name selection
where the runner supports it; otherwise the file; decide with the measured startup cost whether symbol-level
selection is faster than the full file.

**S6 — Test-result store (the "test graph").** Every test executed by the hook or by bash is recorded with its
outcome. When bash runs the full suite, only the tests affected by changes since their last recorded run are
executed for real; unaffected passing tests recycle their recorded pass; **failures are always re-run**
("los failed diria que si se reejecutaran siempre, los pass se reciclan resultados").

**S7 — No test may ever be missed.** "no puede faltar ningun test nunca", "para no dar info erronea o algun
falso positivo, o positivo falso". Soundness outranks savings: when the graph cannot prove that a test is
unaffected, the test runs. Wide fallbacks and explicit invalidation are part of the design, not an apology.

**S8 — Read-only over engines, gaps closed on our side.** "no modifiques repos ajenos. Sino que nuestra tool si lo
usa que sume por cuenta propia lo que le falta." The structural engine is used through its public API; every
missing capability (same-file tests, dynamic imports, doctests, test classification, runner adapters) is built
in our layer (or an optional LSP sidecar), never by patching a foreign repository.

**S9 — Schema and languages exhaustively covered.** Per-language test mapping through the structural engine's
coverage and our own extractors; test runners and their selection granularity documented per language; a
language with no runner adapter keeps the conservative fallback (whole suite) rather than a guess.

**S11 — Which tests: kind by kind.** "la duda si los test transitivo seria solo los unit test o todos. Hay unit test,
integracion, componentes e2e ... los e2e involucra varios por ejemplo y es un camino no la funcion en si". Unit and
component tests are selected transitively by symbol/module; integration tests when they import the changed module
or a full-run coverage record shows they exercised it; **e2e is never selected by symbol** (it exercises a route,
not a function) and runs only under an explicit widening rule (public API/route/config change) or in CI/on demand.
Every test carries its kind in the store; the hook never guesses a missing kind - it widens to the file/suite.
Verificación: docs/research/AUTO_TEST_MODULE_EVIDENCE.md sections 1, 2 and 5.

**S12 — Speed is a requirement.** "la velocidad es importante ... si demoramos mucho en obtener los test transitivos
cada write/edit mas que ejecutarlos aparte o el file, estaríamos algo mal." Measured on this repo with the
engine CLI: index build 23 s for 380 files (42 MB index); every CLI query (`impact`, `affected`) costs ~0.4 s of
process startup. The hook may therefore never spawn the CLI per edit: it keeps the engine opened in-process (or
a warm daemon) and a precomputed test-to-symbol map in our store, so an edit resolves to a test list by lookup
(budget: warm selection <= 100 ms, hard timeout 500 ms) and falls back to running the edited file's tests if the
budget is exceeded. The design records and benchmarks selection latency separately from runner latency, against
the baseline (whole file / whole suite) and against the alternatives that skip selection.

**S10 — Measured before trusted.** A dedicated benchmark measures turns saved, wall time, tokens, and, above
all, an oracle comparison: injected faults must never be missed by the selection, and a recycled pass must
never hide a red test.

## Design

### Components (all inside the package, engine read-only)

1. **Test inventory and classifier.** Enumerate test entities (file + runner test id + symbol node when the
   runner id equals the function/method name). Our classifier extends the engine's path heuristics with:
   runner-config discovery (so test dirs/globs come from the project's own config), same-file test scopes
   (Rust `#[cfg(test)]`, Python doctests, in-file `describe` blocks), and coverage-derived records (see 4).
2. **Impact resolver.** For a changed symbol: reverse edges through the engine's public API
   (`getImpactRadius`, `getFileDependents`, `getNodesInFile`, content hashes from `sync`) plus our own
   extractors for the verified gaps: literal dynamic imports, anonymous default exports/HOC-wrapped defaults,
   Python doctests, unresolved re-export chains. Depth and count are bounded (configurable; default depth 4,
   count 200); when the bound is hit or a construct is unresolved, **widen**: file level, then package/workspace
   level.
3. **Runner adapters.** One adapter per runner family: detection (config/lock files), test enumeration, selection
   (file / test-name filter), invocation, machine-readable report parsing (JSON/JUnit), startup-cost probe.
   Each adapter declares whether symbol-level selection is safe; otherwise file-level.
4. **Result store.** SQLite (WAL) per workspace, content-addressed and env-scoped; schema below. Records every
   run: source (hook or bash), command, filter (partial or complete), per-test outcome, dependency set,
   env fingerprint. Recycling reads only from complete, unfiltered runs; missing records mean "affected".
5. **Hook and rendering.** `edit` (and `write` if owned) runs the selection synchronously with a small time
   budget; appends the S3 summary; stores detail behind a retrieval tool (`test_evidence`/existing recall
   pattern) that returns a slice or the full text by ref. A test edited in TDD mode follows S4.
6. **Bash full-suite interception (S6).** When a bash command looks like a project test run, our bash
   replacement can (a) observe the runner command and record the complete-run results, and (b) optionally
   narrow the executed set to changed+failed+unknown tests and report recycled counts. Narrowing is behind a
   flag because it changes what runs; recording is always on for recognised test commands.

### Soundness rules (never violate)

- Recycle a **pass** only if: the row was written by a **complete, unfiltered** run; env fingerprint, dependency
  hash set and test identity match the current state exactly; the test is hermetic (not marked external/flaky).
- Always re-run: failures, errors, skips, flaky, new or changed tests, tests with no record, tests whose
  dependency set is unknown/missing.
- Widen to the whole suite on: test-runner config/global setup changes, lockfile/manifest changes, env-var
  differences, dynamic/reflective boundaries, generated files, or any parse gap. Tracked-file globs are
  configurable.
- A partial-suite pass never becomes a full-suite pass. Coverage records grow per-test dependency sets; a
  static graph is additive, never a downgrade of measured dependencies.
- Store the dependency set per test with a content hash of every file (and env fingerprint); a change to any
  dependency marks the test affected.

### Minimal store schema (SQLite, WAL)

```sql
CREATE TABLE schema_meta(version INTEGER NOT NULL);
CREATE TABLE env(env_id INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL); -- toolchain, runner+args, config, lockfile, env-var hashes
CREATE TABLE file(path TEXT PRIMARY KEY, content_hash TEXT NOT NULL); -- SHA-256 of bytes
CREATE TABLE depset(depset_id INTEGER PRIMARY KEY, env_id INTEGER NOT NULL, digest TEXT NOT NULL, deps BLOB NOT NULL); -- sorted path:hash list
CREATE TABLE test(test_id INTEGER PRIMARY KEY, file_path TEXT NOT NULL, runner_id TEXT NOT NULL, symbol TEXT, UNIQUE(file_path, runner_id));
CREATE TABLE result(test_id INTEGER NOT NULL, env_id INTEGER NOT NULL, depset_id INTEGER NOT NULL, status TEXT NOT NULL, duration_ms INTEGER, run_id INTEGER NOT NULL, PRIMARY KEY(test_id, env_id, depset_id));
CREATE TABLE run(run_id INTEGER PRIMARY KEY, kind TEXT NOT NULL, command TEXT NOT NULL, complete BOOLEAN NOT NULL, filter TEXT, started_at INTEGER, finished_at INTEGER, fingerprint TEXT NOT NULL);
```
Size: 10k tests x ~20 deps with depset dedup lives in single-digit MB; SQLite with LRU by last use; JSON only
for export. WAL, `schema_version` bumps drop and rebuild.

### Per-language runner capability (selection granularity)

| Language | Runner | Selection | Structured output | MVP |
|---|---|---|---|---|
| TS/JS | Vitest, Jest | file, test-name regex, related (static) | JSON, JUnit | 1 |
| Python | pytest | file/node id, `-k`, junit-xml | XML | 2 |
| Go | go test | package/file, `-run` regex | `-json` | 3 |
| Rust | cargo test / nextest | substring, `--exact`, filtersets | JUnit (nextest), listing JSON | 4 |
| Java/Kotlin | Gradle/Maven | class/method filters | JUnit XML | later |
| C# | dotnet test | `--filter` | TRX | later |
| PHP / Ruby | PHPUnit / RSpec | name filter / file:line | JUnit / JSON | later |
| C/C++ | CTest/GTest | name regex / gtest_filter | JUnit/XML | last |

Test names not matching symbols select by file (safe) rather than by name.

### Known gaps of the structural engine and how we close them (S8)

| Gap (verified in the engine's source) | Our closure |
|---|---|
| `affected` is file-level only; same-file tests excluded | Own symbol-level traversal + same-file test classifier |
| Test detection by path regex only, configs ignored | Own classifier driven by runner config |
| Anonymous default export/HOC, dynamic `import(expr)`/`require(expr)` | Own extractor + conservative widening when unresolved |
| Python doctests not extracted | Own doctest scanner |
| No per-symbol test mapping, no combined API | Own resolver composing the engine's public API |
| No type/LSP precision | Optional LSP sidecar for languages where static precision proves insufficient |

### Speed budgets and how the map stays warm (S12)

Measured in this repository: index build 23 s (380 files, 42 MB database); `impact` and `affected` CLI calls
~0.38-0.46 s each (process spawn + query), output 0.5-47 KB. That is too slow per edit if spawned, so the module:
- uses the engine's in-process library (or one warm worker) instead of spawning a CLI per call;
- keeps its own store precomputed: `test -> dependency set` rows updated incrementally when files change (content
  hashes), so selecting tests for one edited file is an index lookup, not a graph traversal;
- static traversal is only a repair path when no coverage/dependency record exists yet, bounded and cached;
- enforces a selection budget (warm <= 100 ms, hard timeout 500 ms) and falls back to the edited file's test
  file if exceeded;
- benchmarks selection latency separately from runner latency, against baseline (whole file / whole suite).

### Verification and benchmark plan (S10)

Prototype oracle on this repository first, then a dedicated suite for the module:
1. Build the static graph; run the full suite once as oracle (per-test outcomes + timings).
2. Apply a fixed mutation set: edit an exported symbol; edit an indirect dependency; edit a file read only via
   `fs` by a test (e.g. a contracts document); edit a test file; edit config/lockfile; add a dynamic-import
   fixture. Compare selected tests with the oracle's affected set; inject one fault per mutation and require
   **zero escaped failures**.
3. Run the full suite with pass-recycling: confirm only unaffected passes recycle; force one failure and one
   flaky pass and confirm both re-run; change env/lockfile/config and confirm full invalidation.
4. Report: recall of affected tests, escaped faults (must be 0), over-selection ratio, wall-clock saved,
   turns saved (edit+test in one turn), tokens.

A benchmark suite `autotest` (fixtures with real runners per MVP language, tasks that edit code and expect the
hook to report the right tests) follows the same pattern as the existing agent suites, with the oracle
mutation test as its correctness gate.

## Tasks (after the current refinement closes)

| ID | Task | Specs |
|---|---|---|
| A1 | Store schema + env fingerprint + invalidation rules (pure, tested) | S6, S7 |
| A2 | Test inventory/classifier over engine API + own gap extractors | S2, S8, S9 |
| A3 | Impact resolver with bounded depth and widening fallbacks | S2, S7 |
| A4 | Runner adapters MVP: Vitest/Jest, pytest, go test, cargo/nextest | S5, S9 |
| A5 | Hook in `edit`/`write`: run selection, append summary, store detail | S1, S3, S4 |
| A6 | Retrieval tool for stored detail | S3 |
| A7 | Bash test-run observation + conservative recycling behind a flag | S6, S7 |
| A8 | Oracle mutation test + `autotest` benchmark suite | S10 |

## Log

**L1** (verbatim, 2026-12-15): "Otra idea que tenia era un hook de auto test, que con una tool se obtengan los test
transitivos por simbolo, o sea los test directo que usan esa funcion, y los test de las funciones que usan esas
funcion, ahi habria que ver hasta cuantos niveles estos, porque podria extenderse mucho. ... Bueno pero el
proposito de esa tool es para el testing automatico con o sin TDD, que al escribir/editar un archivo tras el
edit se obtengan los test transitivos y se ejectuen ahi mismo, y se sumen al output de la tool algo como "test
transitivos asociados 13/14 PASSED. detalle en xxx" ... Asi lo que hacemos es ahorrar un turno o paso, que
normalmente es edita -> ejecuta test) ahora seria solo 1 ... En TDD se crean los test primero, por lo que
habria que distinguir igual los simbolos de test ... Test changed 5/8 PASSED, detalle en xxx ... Otro detalle
para esto es que debe reconocer el motor de testing del proyecto para ejecutarlo y guardarlo ... Otra idea de
esto mismo seria como un grafo o registro de testing ... los failed diria que si se reejecutaran siempre, los
pass se reciclan resultados ... no puede faltar ningun test nunca ... Nose que piensas de la idea, creo que
es potente pero requiere un muy buen disenado ... lo dejaria todo investigado, documentado y disenado pero lo
implementaria o comenzaria a implementar tras terminar todo el refinamiento actual que llevamos".

**L2** (verbatim): "Con parchear codegraph porciacsso no me refería a modiviarlo, no modifiques reposo
ajenos. Sino que nueyra tool si lo usa que sume por cuenta propia lo que le falta."

**L3** (verbatim): "pero como dioje ahora analiosas, invesitga y disenas y documentas, se emepzara a construir
luego, primero prioridad terminar lo actual, sus benchmarts y dejarlo de verdad fino, que sea efectivo
realmente se obtenga esa ganancia que buscamos".

**L4** (verbatim): "Igual la duda si los test transitivo seria solo los unit test o todos. Hay unit test, intregration, componentes e2e. Ver cuales se deben buscar o ejecutar, como lo hacen los ejemplos que revisaste. Si son todos lo test o solo una parte. Porque e2e involucra varios por ejemplos y es un camino no la función en si creo, o podría ser el camino de esa, nose bien que diseño"

**L5** (verbatim): "Igual esto es importante la velocidad si ddmofs mucho en obtener los test transitivo cada wriye/edit mas que ejecutarlos aparte o el file, estaríamos algo mal. La velocidad es importante por eso el diseño es importante, obtenerlos trsntiivos rápido, por eso ver como se lamcenan obtienen, arman y guardan y analizar sus tiempos frente a lo tradicional u otros mecanismo"

## Implementation cycle (feat/auto-test-module)

Research closed (integration map + multilang/TIA/TDD research). Decisions resolving the earlier gaps:

- D1 Policy: `docs/TECHNICAL_SPEC.md` §"no internal test executions" gets an explicit, authorized exception behind `features.autoTest` (default off, trusted-workspace only); selection is fail-open, execution is fail-closed, no untrusted repo code is imported/executed while indexing.
- D2 Store: separate SQLite WAL DB under the agent directory (`code-intelligence/autotest/autotest.db`), versioned schema with corruption rebuild; content-addressed inputs (test+every dependency it reads, runner/config/lockfile/global setup, command/filters, env/toolchain fingerprint); conservative recycle: PASS only from complete, unfiltered, hermetic runs with identical inputs/env; FAIL/error/skip/flaky/new/changed/unknown always rerun; partial/filtered runs never seed recyclable PASS.
- D3 Adapter contract: `detect/capabilities`, `enumerate` (normalized `TestRef{id,file,symbol?,kind,granularity}`), `argv` (file/name/node filter, machine-readable report), `parseReport` (per-test outcomes, retries/flaky/skip, unmatched filters, no-tests/timeout/completeness), `fingerprintInputs`. MVP matrix: Node builtin `node --test` (real, self-hosting), Vitest, Jest, pytest, Go `go test -json`, Rust cargo test/nextest; Java/Kotlin/.NET/PHP/Ruby/C++ later. Toolchain note: node/python3/go/cargo are present here; pytest/vitest/jest/java are not installed, so those adapters are tested with deterministic report fixtures and fake runner shims; real-run integration uses available toolchains.
- D4 Selection: precomputed indexed map (changed file/symbol -> tests + dependency digest) in SQLite, built/updated off the edit hot path; file-level first, symbol-level only when the runner ID equals the symbol; widening on config/lockfile/manifest/global setup/generated/dynamic/parse-gap/unknown; no match never means unaffected; warm selection <=100 ms with 500 ms hard timeout and fallback to the edited file's tests.
- D5 Hook integration: owned `edit` after successful host edit executes affected tests; `write` observed via `tool_result` where safe; short deterministic summary appended to content while preserving `structuredContent`/`details`; hook has internal deadline/abort; fail-open; feature off leaves host results byte-identical; detail stored with a retrieval ref (existing recall pattern/tool behind flag, no admin surface).
- D6 Measurement: deterministic mutation oracle per language/framework fixture (frozen patches; complete-suite oracle vs selected run; zero escaped injected failures, no red hidden by recycled PASS) + `autotest` bench suite/probes measuring selection recall/over-selection, tests saved, latency, and agent-loop turns/tokens/cost with feature on/off using the paired instrument.
- D7 No full per-language indexer, no mandatory LSP daemon, no per-ecosystem instrumentation requirement, no test generation/auto-fix, no automatic flaky quarantine, no remote service.

Tasks:
T1 — Config `features.autoTest` (default false) + autotest SQLite store, migrations/corruption rebuild, workspace/env/content fingerprints, conservative recycle rules and path confinement; tests.
T2 — Adapter contract + inventory/kind classification + report parsers/argv/fingerprint for Node builtin, Vitest, Jest, pytest, Go, Rust; fixture report tests and fake-runner harness; real Node adapter integration.
T3 — Selection engine: static dependency extraction per language (JS/TS imports/require, Python imports, Go packages, Rust modules/same-file), precomputed map, widening rules, latency budget/timeout/fallback, microbench tests.
T4 — Hook integration on `edit`/`write`, deterministic summary, detail ref, fail-open, structuredContent preservation, feature-off byte-identical; fake-host/integration tests.
T5 — Bash test-run observation and conservative recycling from complete unfiltered runs; filtered/partial never recyclable; safety tests.
T6 — Mutation oracle + `autotest` matrix fixtures/probes (Node/Python/Go/Rust real where available; Vitest/Jest/pytest shims) and agent bench with feature on/off; measure escaped failures, tests saved, latency, turns/tokens/cost.
T7 — Versioned docs, boundary/performance audit, full gates, paid bench runs, adjustments, PR and merge.

T6c — Fix Node TAP multi-file attribution gap found in T6b: when a selected run spans multiple test files and TAP omits file locations for passing tests, attribute outcomes by unique selected test names from enumeration/TestRefs (duplicates/ambiguous remain unmatched gap); add regression tests covering oracle selected multi-file runs and hook summary on multi-file edits.

## Log — implementation cycle

L6 — Implemented T1-T6c on `feat/auto-test-module`: config `features.autoTest` default off; SQLite WAL store `<agentDir>/code-intelligence/autotest/autotest.db` (schema v3, corruption rebuild, content-addressed fingerprints, path confinement, conservative recycle truth table); adapter contract + 6 adapters (Node builtin real; Vitest/Jest/pytest fixture parsers and deterministic shims; Go/Rust real static/parse) with 105+ tests; selection engine with static dep extractors for JS/TS/Python/Go/Rust, precomputed SQLite map, conservative widening (config/lockfile/generated/dynamic/gap/unknown/e2e/no-match -> whole suite), warm query 0.53 ms / select 5.69 ms, 500 ms hard timeout fallback; edit/write hooks with deterministic summary (`Transitive tests X/Y PASSED (R recycled), detail in AT-<id>` etc.), gated `test_evidence` retrieval tool, fail-open preserving host content/details/structuredContent, feature-off byte-identical, policy §1.2/§4.3 documented; bash test-run observation + recycling (only complete unfiltered hermetic parseable runs with complete map snapshot seed recyclable PASS; filtered/partial/failure/skip/flaky never; unmapped failure blocks candidates; Node multi-file TAP unique-name attribution T6c with ambiguity fail-open). Mutation oracle T6a: 6 fixtures/4 languages x 9 frozen cases = 54/54 pass, zero escaped failures, 72/222 tests saved (32%), selection avg 2.5 ms, 6 recycle hits/24 misses; exposed and fixed two adapter bugs (Go selection, Rust names/multi-summary). Agent bench T6b + run 31 (`autotest`, 27 cells A,R,AT x3): all 9/9 pass (ceiling), AT hook fired in 9/9 cells; R vs AT turns equal, AT tokens +1,621/cell CI [969,2,734] worse and cost/pass $0.00153 vs R $0.00138. Verdict: module is sound at test-selection/recycling level (zero escaped, real tests saved); agent-level turn/token gain is not shown on tiny ceiling tasks (model still runs its own `npm test` once), so keep the feature behind default-off flag and document the overhead; next tuning target would be harder TDD tasks/fixture where edits iterate before tests pass.

T8 — Real-repo timing baseline + targeted performance optimization: measure with a read-only script over cached real repositories (express/fastify/hono/nest/vitest and this repo; temp copies only) cold full ensureTestMap, 1-file incremental update, queryAffectedTests/selectTests p50/p95/max, files walked/read/hashed, sqlite rows read/written, hook end-to-end phases (adapter detect/enumerate/config fingerprint/map/selection/runner spawn/parse/store/detail), structural CLI spawn counts and timings for explore/read (open/search/relationships/impact) and status-cache opportunity. Commit baseline report; then optimize only what measurements justify (incremental map upserts instead of full reload+delete/reinsert, reuse adapter/refs/config fingerprints, mtime+size fast path, warm/background map if needed, structural status cache/provider reuse or in-process/daemon evaluation) keeping oracle 54/54 zero escaped and all tests green; re-measure after.

T11 — Measured dependency/library evaluation (do not discard libs a priori): prototype in an isolated dir/temp copies (no package.json changes) the in-process `@colbymchenry/codegraph` library and daemon `codegraph serve --mcp` vs current CLI provider on cached real repos; measure import/startup/index/sync, searchNodes/getCallers/buildContext/getImpactRadius latencies, memory/RSS, accuracy vs CLI results (symbols/ranges/callers/impact), install size/native deps/Node floor/license/offline packaging risk, and fallback. Also evaluate parser-library options for our static test-map extractors vs own extractors on real repos (speed/accuracy/complexity). Report measured data and recommendation: adopt in-process library, daemon/worker, own implementation, or hybrid per path; include cost/complexity; only after data decide dependency adoption.

T8b — Fix real-repo scaling defects exposed by T8a baseline: (1) scope map gaps per file/test-closure instead of marking the whole map incomplete (global config/build gaps still widen whole suite; a test with unresolved/dynamic gap in its closure is always included as uncertain; unrelated changes stay filtered); (2) incremental ensureTestMap must not fall back to full rebuild when unrelated gaps exist; update only affected files/tests via targeted SQLite upserts/deletes, avoid full snapshot reload/reinsert; (3) hook reuse/caching: pass/reuse detected adapters/refs/config fingerprint, avoid duplicate walks, mtime+size fast path; keep recycle snapshot query within budget; (4) re-run perf baseline before/after and keep oracle 54/54 zero escaped plus all tests green.

T12 — Cost-aware hook design variants (do not assume hook on every edit with all transitive tests): after T8b/T11 plus session data (80% filtered tests, test turns 12.1%, tokens 13.9%, cost 6.3%, 3,694 modeled edits -> hook runs adding 265min vs 2,623 filtered tests replaceable only if agent stops re-running; 2,666 edits with no following test), design and benchmark configurable policies against full baseline: (a) trigger policy — hook on code/test edits only vs write too, skip docs/config/no-test edits, throttle per edit burst / per tool-call budget, skip when test closure already ran with unchanged inputs; (b) scope policy — direct tests only vs transitive depth 1/2 vs all, with oracle-measured escaped failures and cost tradeoff; (c) cache/graph reuse — reuse recorded complete runs and map/run ledger to avoid re-running already passed identical inputs, re-check after mutation; (d) agent contract variant — prompt/guidance so the agent trusts the hook summary and does not re-run the same tests, plus no-hook control; (e) sync vs async/background summary delivery and hard budget/timeout abort. Metrics: wall time per task including hook, tokens/cost, turns, verified pass, tests saved, escaped failures (zero required), re-run rate. Acceptance: adopt only a variant with net improvement vs control without degrading pass/time/tokens; otherwise keep features.autoTest default off and record discarded variants for future work.

T11b — Fix issues exposed by T11 probe: (1) codegraph provider `impact` fails on CLI 1.6.5 payloads (top-level affected entries missing `id` required by ImpactPayloadSchema; unsupported `-l` argument) — make schema/limit handling compatible (or capability-gated) with regression fixtures/tests; (2) own extractor false positives: JS/TS template-string/type-position import/from/import( over-detection, Python local `import_module` false dynamic-gap; keep oracle 54/54 zero escaped and tests green; (3) record measured CLI/in-process latency and provider defects in ADR-0005/docs.

T9 — Real-repository validation across languages/frameworks with fault injection: provision pinned offline temp fixtures (Go/Rust cached repos; Node repos with temp dependency installs if feasible; Python venv/wheelhouse if feasible; document unavailable toolchains), freeze a full-suite per-test oracle + mutation corpus per real repo (direct/indirect/test-edit/config/lockfile/dynamic/parse-gap/e2e/no-match/unsupported), run selected vs oracle asserting zero escaped failures and no recycled PASS hiding red, measure selected vs full tests/time, over-selection/widen reasons, selection/hook latency and timeout rates; fix any false-negative/transitive gap found with regression tests; report per repo/framework and limitations.

T10 — Redesign the auto-test agent benchmark and instrument: extend benchmarks/agents metrics to classify bash test commands per cell (reuse lib/autotest/bash-command), count test-command turns/durations, autoTest hook runs/recycle/widen/timeout from the cell's autotest DB/result text, persist per-tool timestamps/durations in raw JSONL and split wall time; add a paired TDD-vs-normal task suite (same scenario fixture, normal vs TDD prompt variants requiring RED/GREEN evidence, multi-edit iterative scenarios, larger test suite cost) and T12 policy arms (R off, AT default, AT scope=direct, AT noRerunGuidance, trigger=code-and-tests-only as defined) selectable via --arms; tests/dry-run; parent runs paid comparison and decides policies by net improvement (pass non-inferior; wall time/turns/tokens/test invocations).

L7 — Run 32 (`autotest-tdd`, 108 cells, 6 tasks = fix/feature/refactor x normal/TDD prompts, arms A,R,AT,ATG,ATD,ATC x 3 reps): all arms 18/18 verified (suite remains at ceiling; TDD prompt variants also all passed). TDD prompts added turns vs normal for every arm (feature 4.0->6.0-7.7; refactor 3.3-5.7->5.3-6.7; fix 5.0->5.0-5.7) with no pass gain. Cost/quality: A turns 86/wall 258.3s/tokens 513k/cost-pass $0.00176/test cmds 25 (19 full,1 filtered,5 unknown); R 96/321.1s/615k/$0.00188/32; AT 100/320.4s/623k/$0.00192/34 (24 hook runs, 43 tests executed, hook 6.2s); ATG (noRerunGuidance) 89/319.0s/559k/$0.00180/24 (22 hook runs, 29 tests, hook 5.3s); ATD (scope direct) 99/347.5s/644k/$0.00206/33; ATC (code-tests-only) 93/327.5s/584k/$0.00196/25. AT vs ATG: turns -0.611 CI [-0.946,-0.278] and tokens -3,576 CI [-6,177,-1,037] (guidance reduces agent re-runs: test cmds 34->24, test wall 17.8s->12.5s); but A vs ATG wall +3,372ms CI [70,6,269], tokens +2,526 (CI crosses 0), cost-pass worse than A $0.00176; no policy beats bare A on pass/turns/tokens/wall/cost, all autoTest arms add wall vs A. Verdict: no T12 policy promoted; keep features.autoTest default off; ATG/noRerunGuidance is the best opt-in combination (beats AT significantly on turns/tokens and reduces duplicate test runs) but hook overhead still exceeds savings in this suite; TDD prompts add turns without pass gain here. Ceiling task design limits conclusion; real-repo T9 and harder tasks remain needed before any adoption.

T9b — Fix real-repo validation findings (T9) with regressions and re-validate: (1) JS directory/package resolution — `require('..')`/`require('.')`/relative dirs resolve via package.json main/index (fastify 100 tests use require('..'), only 48 edges currently; unresolved must gap); (2) unsupported language file change widens whole suite per S7 (not filtered uncertain); (3) Go dynamic t.Run gaps scoped locally rather than forcing wholeSuite/global; (4) Rust adapter: enumerate nested integration tests/doctests correctly or report gap; avoid `cargo test --test <integration>` dropping unit tests when mixed selection includes unit+integration targets (include unit targets or widen); test mixed-target selection; (5) re-run affected T9 real-repo cases (fastify/ken/cargo-litmus) with zero escaped failures, trim report.json size while keeping metrics/evidence; update README/report; tests/gates.


L8 — Closing state of auto-test cycle: T8b fixed real-repo map scaling (scoped gaps; incremental 1-file updates 8-94 ms vs 50-956 ms; hook steady vitest 1074→248 ms, self 729→290 ms, hono 372→224 ms; all 6 repos map complete=true, 0 global gaps; oracle 54/54 zero escaped). T11 probe: in-process @colbymchenry/codegraph 1.6.7 warm search/callers/impact/context <36 ms vs CLI 0.7-1.3 s and 23/24 exact sets, but install 298 MiB/native/bundled Node/RSS high; daemon MCP prose-only rejected; own extractors beat parser libs on real repos (0 edge misses vs Babel/TS5/tree-sitter with 6 parse errors), so keep own extractors + CLI default with status cache, in-process opt-in later after provider fixes/packaging. T11b fixed provider impact CLI 1.6.5 shape/-l and JS/Python extractor false positives (2751 tests, oracle 54/54). T12 added configurable trigger/scope/skipWhenAllRecyclable/maxHookMs/noRerunGuidance policies (defaults preserve behavior; 2751 tests). Run 32 (autotest-tdd, 108 cells, 6 tasks normal/TDD x arms A,R,AT,ATG,ATD,ATC): all arms 18/18; TDD prompts add 1-3 turns no pass gain; ATG cuts agent re-runs (test cmds 34→24, test wall 17.8→12.5 s) and beats AT turns -0.611 CI [-0.946,-0.278]/tokens -3,576 CI [-6,177,-1,037], but no autoTest arm beats bare Pi on wall/cost (A $0.00176 vs ATG $0.00180; A wall 258 s vs ATG 319 s) → no policy promoted, feature stays default off, ATG best opt-in. T9/T9b real-repo validation (copies of Go ken, Rust cargo-litmus, JS fastify, deps provisioned in temp cache; Python/Java unavailable, express mocha no adapter): 17/17 frozen mutation cases pass, zero escaped failures, zero timeouts, 3,198 tests saved of 17,109 (selection avg 33 ms/max 102 ms slightly above 100 ms warm target but within 500 ms hard, recycle 188/752); fixes: JS directory/package main resolution (fastify require('..') 100/100 edges), unsupported-language wholeSuite widening, Go dynamic t.Run scoped gaps, Rust nested tests/doctests enumeration and mixed unit+integration targets (207/207), report trimmed 1.6MB→100KB; oracle 54/54 zero escaped; 2816 tests green; tsc 0; boundaries 485/0. Final decision: keep autoTest default off with validated selection/recycling engine and ATG opt-in; do not promote hook default until a task class shows net agent-level time/token win.
