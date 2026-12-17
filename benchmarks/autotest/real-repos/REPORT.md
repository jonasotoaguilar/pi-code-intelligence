# Autotest real-repository validation (T9)

- Zero escaped failures: yes
- Repositories provisioned: 3; skipped: 6
- Cases: 17 (passed 17, failed 0)
- Languages: go, javascript, rust; frameworks: cargo test, go test, node-test
- Oracle tests: 17109; executed: 13911; saved: 3198
- Selected tests: 14222; over-selection: 14203
- Escaped failures: 0; timeout hits: 0
- Recycle hits/misses: 188/752
- Selection latency: max 102.00 ms, avg 33.00 ms
- Widen reason counts: lockfile-change=1, manifest-change=3, max-tests-bound=2, no-matched-tests=1, uncertain-closure=12, unsupported-language=3
- Total oracle wall time: 440.1 s; selected: 202.8 s

## Provisioning

| Repo | Language | Framework | Commit | Scope | Manifest hashes | Setup commands | Cache |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ken | go | go test | `bd0a1127bc82` | Go packages engine and internal/db (full test files; bounded real-repo scope) | go.mod:1f606fb6f10d, go.sum:052478ba4ec5 | go mod download (reused cache) exit=0 0.0s; go warm build (reused GOCACHE) exit=0 0.0s | /home/sv-home/.cache/pi-code-intelligence/real-repos-deps |
| cargo-litmus | rust | cargo test | `1b43797d4d3e` | Full cargo-litmus crate test suite (lib unit + integration + doctest) | Cargo.toml:a47631a57c37, Cargo.lock:138934924dd5 | cargo metadata --offline exit=0 0.1s; cargo test --no-run warm build exit=0 12.7s | /home/sv-home/.cache/pi-code-intelligence/real-repos-deps |
| fastify | javascript | node-test | `979444f67fc5` | Full fastify test suite (test/**/*.test.{js,mjs}) | package.json:e3c65e464563 | npm install (reused cache) exit=0 0.0s | /home/sv-home/.cache/pi-code-intelligence/real-repos-deps |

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
| ken | 196 | 0 | 10851.3 | `e1adcc56d8da` |
| cargo-litmus | 207 | 0 | 17935.4 | `12d07674897a` |
| fastify | 2483 | 0 | 34605.4 | `137f1a8d3f91` |

## Mutation cases

| Repo | Case | Category | Mode | Oracle failing | Selected | Executed | Saved | Over-select | Escaped | Oracle ms | Selected ms | Select ms | Map ms | Timeouts | Recycle | Widen/gaps | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ken | ken-direct | direct | filtered | 5 | 71 | 72 | 124 | 66 | 0 | 25538 | 2957 | 11.00 | 371 | 0 | 0/0 | gap:dynamic-subtest,uncertain-closure | pass |
| ken | ken-indirect | indirect | filtered | 2 | 110 | 110 | 86 | 108 | 0 | 25473 | 7370 | 6.00 | 298 | 0 | 0/0 | gap:dynamic-subtest,uncertain-closure | pass |
| ken | ken-test-edit | test-edit | filtered | 1 | 56 | 57 | 139 | 55 | 0 | 25337 | 2971 | 6.00 | 316 | 0 | 0/0 | gap:dynamic-subtest,uncertain-closure | pass |
| ken | ken-config | config | wholeSuite | 0 | 131 | 131 | 65 | 131 | 0 | 10729 | 7468 | 7.00 | 291 | 0 | 0/0 | gap:dynamic-subtest,gap:manifest-change,manifest-change,uncertain-closure | pass |
| ken | ken-unsupported | unsupported | wholeSuite | 0 | 131 | 131 | 65 | 131 | 0 | 10677 | 7426 | 7.00 | 288 | 0 | 0/0 | gap:dynamic-subtest,gap:unsupported-language,uncertain-closure,unsupported-language | pass |
| ken | ken-no-match | no-match | wholeSuite | 0 | 131 | 131 | 65 | 131 | 0 | 10667 | 7403 | 8.00 | 279 | 0 | 0/0 | gap:dynamic-subtest,gap:no-matched-tests,no-matched-tests,uncertain-closure | pass |
| cargo-litmus | litmus-direct | direct | filtered | 1 | 161 | 52 | 155 | 160 | 0 | 28824 | 1257 | 93.00 | 264 | 0 | 0/0 | none | pass |
| cargo-litmus | litmus-indirect | indirect | filtered | 4 | 170 | 61 | 146 | 166 | 0 | 28835 | 1239 | 98.00 | 207 | 0 | 0/0 | none | pass |
| cargo-litmus | litmus-test-edit | test-edit | filtered | 1 | 170 | 61 | 146 | 169 | 0 | 28561 | 1255 | 102.00 | 240 | 0 | 0/0 | none | pass |
| cargo-litmus | litmus-config | config | wholeSuite | 0 | 200 | 207 | 0 | 200 | 0 | 18359 | 5343 | 100.00 | 258 | 0 | 0/0 | gap:lockfile-change,gap:manifest-change,lockfile-change,manifest-change,max-tests-bound | pass |
| cargo-litmus | litmus-unsupported | unsupported | wholeSuite | 0 | 200 | 207 | 0 | 200 | 0 | 18162 | 5404 | 88.00 | 235 | 0 | 0/0 | gap:unsupported-language,max-tests-bound,unsupported-language | pass |
| fastify | fastify-direct | direct | filtered | 1 | 2469 | 2469 | 14 | 2468 | 0 | 34889 | 30394 | 4.00 | 397 | 0 | 0/0 | gap:dynamic-require,gap:unresolved-import,uncertain-closure | pass |
| fastify | fastify-indirect | indirect | filtered | 2 | 2469 | 2469 | 14 | 2467 | 0 | 34932 | 29829 | 4.00 | 319 | 0 | 0/0 | gap:dynamic-require,gap:unresolved-import,uncertain-closure | pass |
| fastify | fastify-test-edit | test-edit | filtered | 1 | 318 | 318 | 2165 | 317 | 0 | 34768 | 1549 | 2.00 | 324 | 0 | 0/0 | gap:dynamic-require,gap:unresolved-import,uncertain-closure | pass |
| fastify | fastify-config | config | wholeSuite | 0 | 2483 | 2483 | 0 | 2483 | 0 | 34852 | 30350 | 4.00 | 336 | 0 | 0/0 | gap:dynamic-require,gap:manifest-change,gap:unresolved-import,manifest-change,uncertain-closure | pass |
| fastify | fastify-unsupported | unsupported | wholeSuite | 0 | 2483 | 2483 | 0 | 2483 | 0 | 34739 | 30359 | 4.00 | 339 | 0 | 0/0 | gap:dynamic-require,gap:unresolved-import,gap:unsupported-language,uncertain-closure,unsupported-language | pass |
| fastify | fastify-recycle-safety | recycle | filtered | 1 | 2469 | 2469 | 14 | 2468 | 0 | 34711 | 30270 | 17.00 | 0 | 0 | 188/752 | gap:dynamic-require,gap:unresolved-import,uncertain-closure | pass |

## Limitations

- cargo-litmus enumeration now finds 207 tests (97 lib unit, 109 nested integration, 1 doctest) with no false include! gaps; filtered changes run mixed unit+integration targets with --lib/--bins and --test integration, and doctests run as a separate --doc plan.
- cargo-litmus and ken recycle cases are omitted from the frozen mutation manifests even though their changes now select filtered plans; fastify carries the recycling scenario.
- ken scope is bounded to test packages engine and internal/db (dynamic t.Run files retained as file-scoped uncertain closures) to keep full-oracle mutation runs bounded; production files for all packages remain in the copy for graph extraction. The unfiltered repository has 1348 Go test events and ~2 minutes per full run plus toolchain-spawning packages; internal/buildchecks was excluded because its doc/subprocess integrity tests assume the full repository test-file inventory.
- fastify full suite has 199 test files/2063 top-level TAP results; the oracle runs one unfiltered process per file (concurrency 6) for exact TAP file attribution, while selected runs use the product multi-file plan.
- cargo-litmus oracle adds --no-fail-fast to the full unfiltered cargo test plan so all targets are measured even after a failing unit target; the product selected plan is unchanged.
- Python pytest and Java/JDK were unavailable in this environment (no pip/ensurepip/pytest, no java/gradle/mvn); no Python/Java repositories were provisioned.
- Cached express (mocha, no supported adapter), hono, nest and vitest monorepos were not provisioned: express has no adapter match, hono/vitest need pnpm workspace installs and nest/vitest are large workspace installs; fastify was the manageable Node repo with node --test.
