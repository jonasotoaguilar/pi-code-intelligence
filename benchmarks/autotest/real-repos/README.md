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
| `ken` | Go / `go test -json` | `~/dev/upstream/ken` @ `bd0a1127bc82a2cb34e9359ce902dbfadc3d32b8` | Test packages `engine` and `internal/db` (bounded suite; all production files retained). `internal/buildchecks` and other package tests excluded to bound runtime and because doc/subprocess integrity tests assume the full test-file inventory. Dynamic `t.Run` files are retained as file-scoped `dynamic-subtest` uncertain closures, so unrelated changes stay filtered while those tests are always included. | `go mod download` exit 0, 14.8 s into `~/.cache/pi-code-intelligence/real-repos-deps/ken/gomodcache` (699 MB); warm `go test -run ^$ ./engine ./internal/db` exit 0, 30.9 s using the user `GOCACHE`; `go version go1.27.5 linux/amd64`. |
| `cargo-litmus` | Rust / `cargo test` | `~/dev/upstream/cargo-litmus` @ `1b43797d4d3e2652880ea5bec166d80afa45794b` | Full crate suite: 97 lib unit tests + 109 nested integration tests + 1 doctest (207 enumerated tests). Oracle adds `--no-fail-fast` so all targets are measured even after a failing unit target. | Initial probe `cargo metadata --offline` failed (`no matching package named git2`); `cargo fetch --locked` exit 0, 4.1 s populated `~/.cargo/registry`; subsequent harness `cargo metadata --offline` exit 0, 0.19 s; warm `cargo test --offline --locked --no-run` exit 0, 54.1 s into `~/.cache/pi-code-intelligence/real-repos-deps/cargo/target` (1.8 GB); `cargo 1.99.0` / `rustc 1.99.0`. |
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

The committed report covers 17 cases across `ken` (6), `cargo-litmus` (5) and `fastify` (6):
`ken` direct/indirect/test-edit select filtered plans with file-scoped `dynamic-subtest`
uncertain closures, config/unsupported/no-match widen the whole suite; `cargo-litmus`
direct/indirect/test-edit select filtered unit+integration+doctest plans, config/unsupported widen
the whole suite; `fastify` direct/indirect/test-edit/recycle filter, while config and unsupported
widen the whole suite.

Recycling is exercised in `fastify`: a complete unfiltered pass seeds recyclable PASS rows
(observed 188 clean targets recycled / 752 misses across recycle queries); a dependency change
invalidates changed-dep rows and the selected run reruns and fails the red test; recorded `fail`,
`skip` and `flaky` outcomes never offer a stale PASS. On fastify the product hook fails closed with
`parse-incomplete` for multi-file TAP attribution (it prints no misleading PASS), so the case records
the store-level recycle decisions plus the direct selected red run. `ken` and `cargo-litmus` omit a
recycle case from the frozen manifests; `fastify` carries the recycling scenario.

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

## T9b fixes validated on the real repositories

1. **fastify `require('..')` resolution:** JS relative directory/package entry resolution now maps
   all 100 `require('..')` test files to `fastify.js` (no unresolved `..` gaps; 124 remaining local
   gaps vs 251 before). `fastify-test-edit` narrowed from 1999 to 318 selected/executed tests.
2. **Unsupported-language widening:** changing/adding an unsupported file now widens the whole
   suite with `unsupported-language` (fastify-unsupported selects/executes 2483/2483 tests).
3. **cargo-litmus Rust enumeration:** enum finds all 207 tests (97 lib unit, 109 nested
   integration, 1 doctest) with no false `include!` gaps; filtered cases run mixed targets with
   `--lib`/`--bins` and `--test integration`, plus a separate `--doc` plan for the doctest.
4. **ken Go dynamic `t.Run` scoping:** dynamic subtests are file-scoped `dynamic-subtest`
   uncertainties (`target.uncertain=true`); direct/indirect/test-edit stay filtered (71/110/56
   selected) while unrelated clean tests stay excluded and no-match still widens.
5. **Rust mixed unit+integration argv:** a pgr-like fixture proves `cargo test` plans include
   `--bins` alongside `--test mcp_integration`, and the real pgr enumeration (50 unit + 13
   integration) maps unit modules to the binary target instead of dropping them.

## Limitations

- Real suites are bounded/filtered as described above; `ken` is a two-package scope, and
  `cargo-litmus`/`fastify` retain their full suites. Numbers are observed single-run wall times and
  vary with machine load; counts, selection modes and zero-escaped assertions are deterministic.
- Python and Java/Kotlin are unprovisioned due absent toolchains (exact errors above).
  `express`, `hono`, `nest`, `vitest` were not provisioned (adapter/install-size reasons).
- `cargo-litmus` filtered cases still select all 109 integration tests for changes in any crate
  source file because integration modules conservatively depend on every crate source; `ken` marks
  every dynamic `t.Run` file uncertain and always selects those tests; `fastify` still has 124 local
  map gaps (`dynamic-require`, `unresolved-import`) making many tests uncertain and always selected,
  so significant over-selection remains on that monorepo.
- `report.json` caps `parseErrors` per case (20-30 unique entries plus an omitted-count marker) and
  records the full count in `parseErrorCount`, keeping the report under 100 KB while preserving the
  zero-escaped metrics and evidence.
