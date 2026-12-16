# Real-repository validation for the auto-test module (T9)

This directory holds the bounded real-repository mutation oracle for T9 (S2/S5/S7/S10/S11/D1-D7).
It provisions temporary copies of pinned upstream repositories, snapshots a complete unfiltered
per-test oracle, applies frozen exact-once mutations, runs `ensureTestMap` + `selectTests` +
the selected runner plans, and compares the selected execution with the full-suite oracle.
No production code is modified and no paid model runs are used.

Run the full matrix (bounded per-command timeouts; temp copies are removed in teardown):

```sh
node benchmarks/autotest/real-repos/run.ts
```

Optional bounded filters:

```sh
node benchmarks/autotest/real-repos/run.ts --repo=ken --case=ken-direct
node benchmarks/autotest/real-repos/run.ts --repo=fastify
node benchmarks/autotest/real-repos/run.ts --cache-dir=/path/to/cache --report-dir=/path/to/reports
```

The command writes `report.json` and `REPORT.md` in this directory (or `--report-dir`) and prints
the Markdown report. Helper/self-check tests are fast and never touch real repositories:

```sh
node --test tests/unit/autotest/real-repos.test.ts
```

## Repositories, provisioning and filters

| Repo | Language / runner | Source and commit | Scope / filter | Provisioning evidence (observed) |
| --- | --- | --- | --- | --- |
| `ken` | Go / `go test -json` | `~/dev/upstream/ken` @ `bd0a1127bc82a2cb34e9359ce902dbfadc3d32b8` | Test packages `engine` and `internal/db` (164 statically enumerated tests; all production files retained). `internal/buildchecks` and other package tests excluded to bound runtime and because doc/subprocess integrity tests assume the full test-file inventory. Dynamic `t.Run` tests are retained, so selection conservatively widens to the whole bounded suite. | `go mod download` exit 0, 14.8 s into `~/.cache/pi-code-intelligence/real-repos-deps/ken/gomodcache` (699 MB); warm `go test -run ^$ ./engine ./internal/db` exit 0, 30.9 s using the user `GOCACHE`; `go version go1.27.5 linux/amd64`. |
| `cargo-litmus` | Rust / `cargo test` | `~/dev/upstream/cargo-litmus` @ `1b43797d4d3e2652880ea5bec166d80afa45794b` | Full crate suite: 97 lib unit tests + 109 integration tests + 1 doctest (207 parsed tests). Oracle adds `--no-fail-fast` so all targets are measured even after a failing unit target. | Initial probe `cargo metadata --offline` failed (`no matching package named git2`); `cargo fetch --locked` exit 0, 4.1 s populated `~/.cargo/registry`; subsequent harness `cargo metadata --offline` exit 0, 0.19 s; warm `cargo test --offline --locked --no-run` exit 0, 54.1 s into `~/.cache/pi-code-intelligence/real-repos-deps/cargo/target` (1.8 GB); `cargo 1.99.0` / `rustc 1.99.0`. |
| `fastify` | JavaScript / `node --test --test-reporter=tap` | `~/.cache/pi-code-intelligence/bench-repos/github.com-fastify-fastify` @ `979444f67fc5fc206d9c738e2ab6a3c65c36d56a` | Full `test/**/*.test.{js,mjs}` suite: 199 test files, 2483 oracle TAP tests. `.git`/`.codegraph` excluded; `node_modules` provisioned into the dependency cache and symlinked into each temp copy. Upstream has no lockfile (`.npmrc`); only `package.json` manifest hash is recorded. | `npm install --ignore-scripts --prefer-offline --no-audit --no-fund --no-progress` exit 0, 11.3 s into `~/.cache/pi-code-intelligence/real-repos-deps/fastify/workspace` (209 MB); `node v22.23.3`, `npm 10.9.9`. |

The reported provisioning timings above were observed during fresh provisioning; the committed
`report.json` records those fresh-provisioning commands and timings, while the final matrix re-used
the populated dependency cache. Pinned manifest hashes
(SHA-256) are recorded in `report.json` (`repositories[].manifestHashes`):
`ken` `go.mod`/`go.sum`, `cargo-litmus` `Cargo.toml`/`Cargo.lock`, `fastify` `package.json`.
Cached dependency directories are kept under `~/.cache/pi-code-intelligence/real-repos-deps/`
(699 MB Go module cache, 1.8 GB Cargo target, 209 MB node_modules); repo temp copies are removed by
teardown. The Cargo registry under `~/.cargo/registry` was also populated by `cargo fetch --locked`.

### Skipped / unavailable toolchains

- **Python (pytest):** `python3 -m pytest` reported `No module named pytest`; `python3 -m pip`
  reported `No module named pip`; `python3 -m venv` failed because `ensurepip` is unavailable.
  No Python repository was provisioned.
- **Java/Kotlin:** `java`, `gradle` and `mvn` are absent. Skipped.
- **Other cached Node repos:** `express` has `node_modules` but its suite is mocha (`describe`/`it`)
  with no supported adapter and no `node --test` signal; `hono`, `nest` and `vitest` are pnpm/workspace
  monorepos requiring large installs (`nest`/`vitest` explicitly out of the bounded budget).
  Only `fastify` was provisioned for the Node language.

## Frozen mutation corpus

Each `mutations/<repo>.json` declares exact-once `replace` operations on real source lines (or a new
unsupported `.rb` file) and the expected selection mode. The harness applies each patch to a fresh
temp copy, verifies the touched-file set, runs the complete unfiltered oracle, builds the map,
selects tests, runs the selected plans, and reports zero escaped failures (an oracle-failing test
must be selected, executed and fail).

- `ken`: direct (`internal/db/filter.go`), indirect depth 2-3 (`internal/structural/enrich.go` ->
  engine `TestBuildIndexBytes`), test-edit (`internal/db/filter_test.go`), config (`go.mod`),
  unsupported `.rb`, no-match (`tools/perf-startup-m2/main.go`).
- `cargo-litmus`: direct (`src/nextest.rs`), indirect (`src/parser.rs` include_bytes classification
  failing caller tests in `src/compilation.rs`), test-edit (`src/parser.rs` assertion), config
  (`Cargo.toml` + `Cargo.lock` comments), unsupported `.rb`.
- `fastify`: direct (`lib/errors.js` message asserted only by `test/internals/errors.test.js`),
  indirect (`lib/errors.js` message reaching `test/custom-parser.0.test.js` through a depth >= 2
  dependency), test-edit (`test/internals/errors.test.js` assertion), config (`package.json`),
  unsupported `.rb`, and recycle-safety (`lib/errors.js`).

Recycling is exercised in `fastify`: a complete unfiltered pass seeds recyclable PASS rows
(observed 49 clean targets recycled / 196 misses); a dependency change invalidates changed-dep rows
and the selected run reruns and fails the red test; recorded `fail`, `skip` and `flaky` outcomes never
offer a stale PASS. On fastify the product hook fails closed with `parse-incomplete` for multi-file
TAP attribution (it prints no misleading PASS), so the case records the store-level recycle
decisions plus the direct selected red run. `ken` and `cargo-litmus` omit a recycle case because
their global enumeration gaps make `selectTests` return `wholeSuite` (`recycleEligible=false`).

## Oracle execution notes

- Go and Rust use one complete unfiltered `adapter.argv` plan; Rust adds `--no-fail-fast` to the
  oracle plan only. Fastify's complete oracle runs one unfiltered `node --test` process per test file
  with bounded concurrency (6) so TAP results keep exact file attribution; selected runs use the
  product multi-file plan.
- The harness retries a failing node oracle file once and picks the attempt with fewer failing tests
  to keep flaky timing/network tests from polluting mutation results; any deterministic failure
  remains. For non-node oracle plans a failing plan is retried up to twice only when it reduces the
  failing count (this absorbs the observed occasional cargo-litmus integration flake without hiding
  deterministic mutation failures). Retry counts are recorded as `oracleRetries` when non-zero.
- Selection latency is the measured `selectTests` duration; map and oracle timings are wall-clock.
  Tests saved = oracle total - executed total; over-selection = selected covered oracle tests -
  oracle failing tests.

## Product findings from this validation

The report records findings without editing production code (parent-owned follow-up):

1. **fastify `require('..')` false negative:** 100 test files use `require('..')`; the JS graph
   attributes only 48/199 files as depending on `fastify.js` and emits no unresolved-import gap for
   e.g. `test/hooks.test.js` (`require('..')` has no edge to `fastify.js`), so mutations in root/lib
   files can miss callers that only load the package root.
2. **fastify unsupported file stays filtered:** adding `scripts/oracle-unsupported.rb` reports
   `unsupported-language` but selects a filtered uncertain-closure set instead of widening the whole
   suite, violating the S7 unsupported-file widening rule when uncertain tests exist.
3. **cargo-litmus Rust enumeration gaps:** enum finds 99 tests (14 src files) while `cargo test
   --list` reports 207 (97 lib unit, 0 main, 109 nested `tests/integration/main.rs`, 1 doctest);
   `include!` sources emit `macro-generated-tests` unknowns, forcing whole-suite widening for every
   change even though the selected name filter still saves integration/doctest execution.
4. **ken Go dynamic-subtest gaps:** 37 dynamic `t.Run` files produce an unscoped
   `adapter-enumeration-incomplete` gap, so every change widens to the whole suite (and selection
   caps at `maxTests=200` when a real suite exceeds 200).
5. **pgr Rust mixed-target argv:** probing `~/dev/upstream/pgr` shows adapter argv with files
   `[src/ranking.rs, tests/mcp_integration.rs]` emits `cargo test --test mcp_integration ...`, which
   omits the 50 unit tests in `src/main.rs`; a `ranking.rs` change can execute only the 13
   integration tests while 50 enumerated unit tests exist.

## Limitations

- Real suites are bounded/filtered as described above; `ken` is a two-package scope, and
  `cargo-litmus`/`fastify` retain their full suites. Numbers are observed single-run wall times and
  vary with machine load; counts, selection modes and zero-escaped assertions are deterministic.
- Python and Java/Kotlin are unprovisioned due absent toolchains (exact errors above).
  `express`, `hono`, `nest`, `vitest` were not provisioned (adapter/install-size reasons).
- `cargo-litmus` selection always widens with reason `enumerate-incomplete`; `ken` always widens
  with `enumerate-incomplete`; `fastify` filters but has 251 local map gaps (`dynamic-require`,
  `unresolved-import`) making many tests uncertain and always selected, so significant over-selection
  remains on that monorepo.
