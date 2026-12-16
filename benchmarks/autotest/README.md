# Autotest mutation oracle matrix (T6 part A)

Deterministic mutation oracle for the auto-test selection engine, conservative pass recycling and
the per-language/per-framework adapter matrix. It runs the complete unfiltered suite through the
adapter as the oracle, applies one frozen mutation per case in a temp copy of the fixture, builds
the test map, selects tests through `selectTests`, runs the selected plans and requires every
oracle-failing test to be selected, executed and failed (zero escaped failures). No paid model
runs, no network, no repository scripts or dependencies.

Run the full matrix:

```sh
npm run autotest:oracle
```

The command prints the Markdown report and writes `benchmarks/autotest/reports/oracle-matrix.json`
and `oracle-matrix.md`. Tests call the exported `runOracleMatrix({ reportDir })` with a temp report
directory.

## Fixture and shim matrix

| Fixture | Framework | Language | Runner | Kind | Tests |
| --- | --- | --- | --- | --- | --- |
| `fixtures/node` | Node built-in (`node --test`) | JavaScript | real `node --test --test-reporter=tap` | real | `tests/**/*.test.mjs` |
| `fixtures/vitest` | Vitest | JavaScript | `vitest --run --reporter=json` -> `shims/vitest` | shim | `tests/**/*.spec.mjs` |
| `fixtures/jest` | Jest | JavaScript | `jest --runTestsByPath --json` -> `shims/jest` | shim | `tests/**/*.check.mjs` |
| `fixtures/pytest` | pytest | Python | `pytest --junitxml=... -q` -> `shims/pytest` | shim | `tests/**/test_*.py` |
| `fixtures/go` | `go test -json` | Go | real `go` binary, offline `go.mod` + empty `go.sum` | real | `**/*_test.go` |
| `fixtures/rust` | `cargo test` | Rust | real `cargo` binary, offline std-only crate | real | `src/**/*.rs` same-file `#[cfg(test)]` |

`vitest`, `jest` and `pytest` binaries are not installed in this environment, so their shims live
under `benchmarks/autotest/shims/`. The shims emulate each runner's argv and machine-readable report
format (Vitest/Jest JSON, pytest JUnit XML) while executing the committed fixture tests with real
runtimes: Vitest/Jest fixtures run the fixture assertions through `node --test` and convert TAP to
runner JSON; pytest fixtures run the fixture assertions through Python's `unittest.FunctionTestCase`
and emit JUnit XML. The real toolchains (Node, Go, Cargo) execute their fixtures directly; a missing
required binary is absent, that fixture is skipped with an explicit `skippedFixtures` reason in the report (Node/python3 for the JS/Python fixtures, go for Go, cargo for Rust).

Each fixture has production modules `src/...`, unit/component/integration test files (at least three
tests) for the filtered and whole-suite cases, package/config/lockfile inputs, and an inactive
`e2e-widening/` asset that the e2e mutation activates as a discovered e2e test. Keeping e2e/unknown
tests out of the base fixture is deliberate: the current selection engine widens the whole suite
whenever any enumerated e2e/unknown test exists, so the direct/indirect/test-edit cases must run on
the base inventory and the e2e mutation proves the widening rule.

## Frozen mutation corpus

`mutations/<fixture>.json` declares the fixture and nine deterministic cases; every case lists its
changed files, expected selection mode, expected reason/gap codes where deterministic, expected
oracle failures and frozen `write`/`replace` patch operations (replacements must match exactly one
occurrence). Cases per fixture:

- `direct`: production behavior change; exactly the direct unit test file is selected and fails.
- `indirect`: change `C` in `A -> B -> C`; the test importing `A` is selected and fails.
- `test-edit`: edit one test file; only that changed test is selected and fails.
- `config`: manifest, lockfile and config changes widen to the whole suite.
- `dynamic`: dynamic import / unresolved local import / unresolved Rust module is a local scoped
  gap on its file; the changed production file still selects its affected tests without widening
  unrelated tests to the whole suite.
- `e2e`: adds a discovered e2e test kind and widens to the whole suite.
- `no-match`: changes a production file with no dependent tests; widens instead of claiming
  unaffected.
- `unsupported`: adds an unsupported `.rb` file; widens to the whole suite.
- `recycle-safety`: seeds a complete unfiltered pass, confirms a no-change hook recycles it without
  spawning a runner, then changes a production dependency and confirms recycle is skipped, the
  affected red test reruns, and a later recorded failure/skip/flaky outcome never recycles the older
  PASS.

## Oracle metrics

Per case the report records fixture/framework/language, oracle failing tests, selected tests,
executed tests, tests saved (`oracle total - executed`), over-selection
(`selected - oracle failing`), selection latency in ms (`selectTests` duration), escaped failures
(must be 0), recycle hits/misses and pass/fail. Escaped failure means an oracle-failing test was not
covered by the selection targets or not executed-failed in the selected run. The recycle case counts
a hit per recycled PASS and a miss per verified non-recyclable decision (changed dependency,
recorded failure, skip, flaky).

## Limitations

- Vitest/Jest/pytest reports are produced by deterministic shims because those binaries are absent;
  they still execute real fixture assertions with real runtimes, and the shims are intentionally
  narrow (flat `test()`/`def test_*` cases, no suites/watch/coverage).
- Node built-in multi-file TAP omits locations for passing tests; location-less results are
  attributed by unique selected test name from the static file inventory, while duplicate names or
  location/name conflicts remain a parse gap. The complete-suite oracle still runs one unfiltered
  plan per file for exact file attribution.
- Rust same-file tests live under `src/` modules in one lib target so `cargo test` produces one
  binary summary per invocation (the parser handles multiple summaries, including doc-tests).
- Latency numbers are observed wall-clock durations and vary per run; report structure, case
  outcomes and counts are deterministic. Temp fixture copies and report directories live in the
  system temp directory and are removed by teardown.

# Real-repository timing baseline (T8)

`benchmarks/autotest/perf.ts` is a read-only timing benchmark over temp copies of cached real
repositories (`$HOME/.cache/pi-code-intelligence/bench-repos/github.com-{expressjs-express,fastify-fastify,honojs-hono,nestjs-nest,vitest-dev-vitest}`)
plus a temp copy of this repository. Cached repos and the working tree are never modified; an
absent cache entry is reported as an explicit skip reason instead of failing the run. Every phase
is bounded by timeouts, the Node process runs under `--max-old-space-size=2048`, and temp copies
are removed in teardown.

Run the full benchmark (writes `benchmarks/autotest/reports/perf-after.{json,md}`, preserving the
committed T8a `perf-baseline.{json,md}` as the before baseline):

```sh
npm run autotest:perf
```

Run the faster CI-friendly profile (fewer iterations, smaller map/init budgets; the report records
`mode: "quick"`):

```sh
npm run autotest:perf -- --quick
```

Optional filters: `--repos=self,express` limits repositories; `--report-dir=<path>` redirects the
report; `--report-name=perf-baseline` selects a different output stem (the default is `perf-after`).
The report embeds the summary of the existing mutation oracle report
(`benchmarks/autotest/reports/oracle-matrix.json`), so run `npm run autotest:oracle` first when
refreshing both artifacts. Per-repo map details include gap state (total/global/local/uncertain),
map completeness, the observed incremental mode/rows touched, and both full-snapshot reload and
targeted selected-record read timings for the recycle path.

T8b changes measured here: local file gaps no longer mark the map incomplete or force full
rebuilds/whole-suite widening (only global workspace gaps do); uncertain-closure tests are always
selected but never recycled; incremental `ensureTestMap` performs targeted SQLite upserts/deletes
and recomputes only affected tests; hook execution reuses one workspace analysis across detect,
enumerate, fingerprint and selection with mtime+size hash stamps and cross-edit caching.

Observed full-mode p50 comparison (T8a `perf-baseline` -> T8b `perf-after`):

| Repo | Cold map ms | 1-file inc ms | Hook steady ms | Gaps after (total/global/local/uncertain) | Complete after |
| --- | --- | --- | --- | --- | --- |
| express | 107.2 -> 123.8 | 50.3 -> 8.0 | skipped (no adapter) | 41/0/41/0 | yes |
| fastify | 279.9 -> 319.5 | 189.5 -> 93.9 | 273.3 -> 313.2 | 250/0/250/147 | yes |
| hono | 244.4 -> 280.3 | 246.6 -> 10.1 | 371.5 -> 223.9 | 86/0/86/72 | yes |
| nest | 798.8 -> 870.0 | 774.0 -> 33.8 | skipped (no adapter) | 6/0/6/0 | yes |
| vitest | 955.8 -> 1039.3 | 955.7 -> 38.1 | 1073.9 -> 248.0 | 339/0/339/89 | yes |
| self | 732.8 -> 673.2 | 663.3 -> 16.7 | 728.9 -> 290.0 | 228/0/228/143 | yes |

Fastify's remaining steady hook cost is dominated by the shared dependency update (106 affected
node-test file targets rewriting 2,095 closure rows) plus wall-clock runner noise; the same run shows
`mapEnsureMs` 86.8 ms vs 142 ms at baseline. Cold-map milliseconds are wall-clock single samples and
vary between runs; map completeness and incremental mode are deterministic.

What is measured per repository temp copy:

- **Map/selection:** cold full `ensureTestMap` (files walked/hashed/extracted, tests enumerated,
  map rows written), 1-file incremental `ensureTestMap` after modifying a source file,
  `queryAffectedTests` and `selectTests` warm p50/p95/max, and the recycle path
  (`readTestMapSnapshot` full reload rows/time, targeted `readTestMapTestRecords` read plus
  `queryRecyclablePlan`). Rows written are captured
  by instrumenting the store's `writeTestMap` input; no store schema or production code changes.
- **Hook phases:** `runAffectedAutoTests` via `runAffectedAutoTests` with instrumented adapters,
  store, map-ensure wrapper and runner. Reports cold first edit (fresh store/map absent), steady
  source edits (map exists), and test-file edits (TDD path), broken down into adapter detect,
  enumerate, config fingerprint, map ensure, selection query, runner spawn, parse, store writes and
  other store work. Node-detected repositories use a bounded single-file real `node --test` runner
  with parse attribution narrowed to that file; repositories without a detected adapter skip the
  hook with the reason. Phase totals are wrapper sums and may nest (for example map-ensure includes
  its internal detect/enumerate/fingerprint/store calls); steady/test phases are means across
  samples.
- **Structural CLI:** `codegraph init -y` on the temp copy under a timeout, then `open`/status,
  two `search` terms, `relationships`, `impact`, and an explore-like sequence (2 searches + relation
  expansion) through `createCodegraphProvider` with a counting runner. Reports spawn counts,
  timings, and the status-cache opportunity estimate (saving every status probe after the first);
  init timeouts skip the query phases honestly and are counted as timeout hits.

Interpretation notes:

- `npm run autotest:perf` is the timing measurement only; it does not change provider or
  selection code. Compare T8b `perf-after.{json,md}` against the committed T8a
  `perf-baseline.{json,md}` by reading p50/p95, spawn counts, map row counts and gap state per
  repository.
- Since T8b local file gaps are scoped (uncertain test closures) and no longer set
  `metadata.complete=false` or block incremental updates/recycling; only global workspace gaps do.
  The notes record the observed incremental mode, rows touched, gap counts and uncertain tests.
- Structural provider queries currently spawn one `codegraph status --json` probe before every
  operation in addition to the actual query process; the report's `Spawns` / status-cache columns
  quantify that opportunity without modifying the provider.
- Timing numbers are observed wall-clock values and vary per run; report structure, counts,
  skip reasons and the shape validation (`tests/unit/autotest/perf-helpers.test.ts`) are
  deterministic.
