# Autotest real-repository validation (T9)

- Zero escaped failures: yes
- Repositories provisioned: 3; skipped: 6
- Cases: 17 (passed 17, failed 0)
- Languages: go, javascript, rust; frameworks: cargo test, go test, node-test
- Oracle tests: 17109; executed: 15058; saved: 2051
- Selected tests: 15058; over-selection: 15039
- Escaped failures: 0; timeout hits: 0
- Recycle hits/misses: 49/196
- Selection latency: max 21.00 ms, avg 10.24 ms
- Widen reason counts: enumerate-incomplete=11, lockfile-change=1, manifest-change=3, map-incomplete=11, rust-include-unresolved=2, rust-module-unresolved=2, uncertain-closure=11, unsupported-language=1
- Total oracle wall time: 439.1 s; selected: 206.3 s

## Provisioning

| Repo | Language | Framework | Commit | Scope | Manifest hashes | Setup commands | Cache |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ken | go | go test | `bd0a1127bc82` | Go packages engine and internal/db (full test files; bounded real-repo scope) | go.mod:1f606fb6f10d, go.sum:052478ba4ec5 | go mod download exit=0 14.8s; go test -run ^$ warm build exit=0 30.9s | /home/sv-home/.cache/pi-code-intelligence/real-repos-deps |
| cargo-litmus | rust | cargo test | `1b43797d4d3e` | Full cargo-litmus crate test suite (lib unit + integration + doctest) | Cargo.toml:a47631a57c37, Cargo.lock:138934924dd5 | cargo metadata --offline exit=0 0.2s; cargo test --no-run warm build exit=0 54.1s | /home/sv-home/.cache/pi-code-intelligence/real-repos-deps |
| fastify | javascript | node-test | `979444f67fc5` | Full fastify test suite (test/**/*.test.{js,mjs}) | package.json:e3c65e464563 | npm install --ignore-scripts --prefer-offline exit=0 11.3s | /home/sv-home/.cache/pi-code-intelligence/real-repos-deps |

### Skipped repositories

- python-pytest: toolchain unavailable: python3 -m pytest reported No module named pytest; python3 -m pip reported No module named pip; python3 -m venv failed because ensurepip is unavailable (python3 -m pytest --version; python3 -m pip --version; python3 -m venv <tmp>)
- java-jdk: toolchain unavailable: java, gradle and mvn binaries are absent (command -v java; command -v gradle; command -v mvn)
- express: cached express uses mocha (describe/it), has no node --test signal and no supported mocha adapter
- hono: cached hono needs pnpm workspace install and uses unsupported vp/vitest runner
- nest: cached nest is a large npm workspace with vitest and no node_modules; skipped as impractical within budget
- vitest: cached vitest monorepo is a large pnpm workspace without node_modules; skipped as impractical within budget

## Baseline complete-suite oracle

| Repo | Oracle tests | Baseline failures | Wall ms | Digest |
| --- | --- | --- | --- | --- |
| ken | 196 | 0 | 10629.5 | `e1adcc56d8da` |
| cargo-litmus | 207 | 0 | 17808.1 | `89327a039591` |
| fastify | 2483 | 0 | 34633.0 | `137f1a8d3f91` |

## Mutation cases

| Repo | Case | Category | Mode | Oracle failing | Selected | Executed | Saved | Over-select | Escaped | Oracle ms | Selected ms | Select ms | Map ms | Timeouts | Recycle | Widen/gaps | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ken | ken-direct | direct | wholeSuite | 5 | 131 | 131 | 65 | 126 | 0 | 25399 | 7381 | 21.00 | 376 | 0 | 0/0 | enumerate-incomplete,gap:adapter-enumeration-incomplete,map-incomplete | pass |
| ken | ken-indirect | indirect | wholeSuite | 2 | 131 | 131 | 65 | 129 | 0 | 25412 | 7252 | 8.00 | 305 | 0 | 0/0 | enumerate-incomplete,gap:adapter-enumeration-incomplete,map-incomplete | pass |
| ken | ken-test-edit | test-edit | wholeSuite | 1 | 131 | 131 | 65 | 130 | 0 | 25315 | 7294 | 8.00 | 299 | 0 | 0/0 | enumerate-incomplete,gap:adapter-enumeration-incomplete,map-incomplete | pass |
| ken | ken-config | config | wholeSuite | 0 | 131 | 131 | 65 | 131 | 0 | 10616 | 7443 | 8.00 | 298 | 0 | 0/0 | enumerate-incomplete,gap:adapter-enumeration-incomplete,gap:manifest-change,manifest-change,map-incomplete | pass |
| ken | ken-unsupported | unsupported | wholeSuite | 0 | 131 | 131 | 65 | 131 | 0 | 10871 | 7231 | 7.00 | 280 | 0 | 0/0 | enumerate-incomplete,gap:adapter-enumeration-incomplete,map-incomplete | pass |
| ken | ken-no-match | no-match | wholeSuite | 0 | 131 | 131 | 65 | 131 | 0 | 10610 | 7397 | 8.00 | 300 | 0 | 0/0 | enumerate-incomplete,gap:adapter-enumeration-incomplete,map-incomplete | pass |
| cargo-litmus | litmus-direct | direct | wholeSuite | 1 | 97 | 97 | 110 | 96 | 0 | 28635 | 160 | 16.00 | 86 | 0 | 0/0 | enumerate-incomplete,gap:adapter-enumeration-incomplete,gap:rust-include-unresolved,gap:rust-module-unresolved,map-incomplete,uncertain-closure | pass |
| cargo-litmus | litmus-indirect | indirect | wholeSuite | 4 | 97 | 97 | 110 | 93 | 0 | 28717 | 159 | 19.00 | 79 | 0 | 0/0 | enumerate-incomplete,gap:adapter-enumeration-incomplete,gap:rust-include-unresolved,gap:rust-module-unresolved,map-incomplete,rust-include-unresolved,rust-module-unresolved,uncertain-closure | pass |
| cargo-litmus | litmus-test-edit | test-edit | wholeSuite | 1 | 97 | 97 | 110 | 96 | 0 | 28539 | 157 | 13.00 | 81 | 0 | 0/0 | enumerate-incomplete,gap:adapter-enumeration-incomplete,gap:rust-include-unresolved,gap:rust-module-unresolved,map-incomplete,rust-include-unresolved,rust-module-unresolved,uncertain-closure | pass |
| cargo-litmus | litmus-config | config | wholeSuite | 0 | 97 | 97 | 110 | 97 | 0 | 18069 | 1119 | 12.00 | 72 | 0 | 0/0 | enumerate-incomplete,gap:adapter-enumeration-incomplete,gap:lockfile-change,gap:manifest-change,gap:rust-include-unresolved,gap:rust-module-unresolved,lockfile-change,manifest-change,map-incomplete,uncertain-closure | pass |
| cargo-litmus | litmus-unsupported | unsupported | wholeSuite | 0 | 97 | 97 | 110 | 97 | 0 | 18143 | 1203 | 13.00 | 72 | 0 | 0/0 | enumerate-incomplete,gap:adapter-enumeration-incomplete,gap:rust-include-unresolved,gap:rust-module-unresolved,map-incomplete,uncertain-closure | pass |
| fastify | fastify-direct | direct | filtered | 1 | 2469 | 2469 | 14 | 2468 | 0 | 34757 | 30340 | 6.00 | 368 | 0 | 0/0 | gap:dynamic-require,gap:unresolved-import,uncertain-closure | pass |
| fastify | fastify-indirect | indirect | filtered | 2 | 2469 | 2469 | 14 | 2467 | 0 | 34942 | 30244 | 4.00 | 300 | 0 | 0/0 | gap:dynamic-require,gap:unresolved-import,uncertain-closure | pass |
| fastify | fastify-test-edit | test-edit | filtered | 1 | 1999 | 1999 | 484 | 1998 | 0 | 34754 | 19194 | 3.00 | 265 | 0 | 0/0 | gap:dynamic-require,gap:unresolved-import,uncertain-closure | pass |
| fastify | fastify-config | config | wholeSuite | 0 | 2483 | 2483 | 0 | 2483 | 0 | 34720 | 30389 | 5.00 | 278 | 0 | 0/0 | gap:dynamic-require,gap:manifest-change,gap:unresolved-import,manifest-change,uncertain-closure | pass |
| fastify | fastify-unsupported | unsupported | filtered | 0 | 1898 | 1898 | 585 | 1898 | 0 | 34757 | 19000 | 4.00 | 261 | 0 | 0/0 | gap:dynamic-require,gap:unresolved-import,gap:unsupported-language,uncertain-closure,unsupported-language | pass |
| fastify | fastify-recycle-safety | recycle | filtered | 1 | 2469 | 2469 | 14 | 2468 | 0 | 34861 | 30291 | 19.00 | 0 | 0 | 49/196 | gap:dynamic-require,gap:unresolved-import,uncertain-closure | pass |

## Product findings

- **fastify: JavaScript graph misses directory-root require('..') so package.json main is not a dependency edge** — In the fastify temp copy, 100 test files use require('..'); the map attributes only 48/199 test files as depending on fastify.js and no unresolved-import gap is emitted for test/hooks.test.js's require('..') (deps: lib/symbols.js, test/helper.js, test/hooks.test.js). Mutation cases avoid the false negative; the gap is recorded for follow-up.
- **fastify: Unsupported changed file stays filtered when uncertain closures exist instead of widening the whole suite** — Adding scripts/oracle-unsupported.rb to fastify yields selectionMode=filtered with reason unsupported-language and gap unsupported-language; 1898 oracle tests are covered only because uncertain-closure tests are always selected, not because the unsupported file is proven unaffected. S7 expects explicit whole-suite widening on unsupported-language changes.
- **cargo-litmus: Rust adapter enumeration misses nested integration tests and marks include! sources as global enumeration gaps** — Adapter enumeration finds 99 tests (14 src files) while cargo test --list reports 207 tests (97 lib unit, 0 main, 109 tests/integration/main.rs, 1 doctest); unknowns include macro-generated-tests:src/compilation.rs, src/parser.rs, tests/integration/index_cli.rs, forcing whole-suite widening for every litmus case.
- **ken: Go adapter dynamic-subtest enumeration gaps widen the entire workspace suite** — ken enumeration reports 37 dynamic-subtest unknowns (e.g. engine/env_test.go, internal/db/db_test.go); any dynamic t.Run test file makes map metadata incomplete and selectTests widen every change to the whole bounded suite (and cap targets at maxTests=200 when the suite exceeds 200).
- **pgr: Rust adapter mixes unit and integration targets behind a single --test selector** — Probed pgr (commit from ~/dev/upstream/pgr): adapter argv with files [src/ranking.rs, tests/mcp_integration.rs] emits `cargo test --test mcp_integration ...`, which omits the 50 unit tests in src/main.rs; selecting a ranking.rs change can therefore execute only the 13 integration tests while 50 enumerated unit tests exist. Documented without editing production code.

## Limitations

- cargo-litmus selection always widens to the whole suite because adapter enumeration reports 4 unknown macro-generated/include gaps; the selected run still filters by the 99 enumerated test names, saving integration/doctest execution.
- cargo-litmus and ken recycle cases are omitted because selectTests returns wholeSuite (recycleEligible=false) for every change due to global enumeration gaps; fastify carries the recycling scenario.
- ken scope is bounded to test packages engine and internal/db (164 statically enumerated tests; dynamic t.Run files retained so selection conservatively widens to the whole bounded suite) to keep full-oracle mutation runs bounded; production files for all packages remain in the copy for graph extraction. The unfiltered repository has 1348 Go test events and ~2 minutes per full run plus toolchain-spawning packages; internal/buildchecks was excluded because its doc/subprocess integrity tests assume the full repository test-file inventory.
- fastify full suite has 199 test files/2063 top-level TAP results; the oracle runs one unfiltered process per file (concurrency 6) for exact TAP file attribution, while selected runs use the product multi-file plan.
- cargo-litmus oracle adds --no-fail-fast to the full unfiltered cargo test plan so all targets are measured even after a failing unit target; the product selected plan is unchanged.
- Python pytest and Java/JDK were unavailable in this environment (no pip/ensurepip/pytest, no java/gradle/mvn); no Python/Java repositories were provisioned.
- Cached express (mocha, no supported adapter), hono, nest and vitest monorepos were not provisioned: express has no adapter match, hono/vitest need pnpm workspace installs and nest/vitest are large workspace installs; fastify was the manageable Node repo with node --test.
