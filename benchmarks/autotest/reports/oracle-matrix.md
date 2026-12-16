# Autotest mutation oracle matrix

- Zero escaped failures: yes
- Total cases: 54 (passed 54, failed 0)
- Oracle failing tests: 36
- Selected tests: 150; executed tests: 150
- Tests saved: 72; over-selection: 114
- Selection latency: max 10.00 ms, avg 2.46 ms
- Recycle hits/misses: 6/24
- Frameworks: go, jest, node-test, pytest, rust, vitest
- Languages: go, javascript, python, rust

## Fixture and shim matrix

| Fixture | Framework | Language | Runner | Command | Kind | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| node | node-test | javascript | node --test | `node --test --test-reporter=tap` | real | Real Node built-in test runner executing committed .test.mjs fixtures. |
| vitest | vitest | javascript | vitest | `vitest --run --reporter=json` | shim | Vitest CLI/JSON-report shim executes real fixture assertions through node --test; vitest binary is not installed here. |
| jest | jest | javascript | jest | `jest --runTestsByPath --json` | shim | Jest CLI/JSON-report shim executes real fixture assertions through node --test; jest binary is not installed here. |
| pytest | pytest | python | pytest | `pytest --junitxml=.pi-autotest/pytest-junit.xml -q` | shim | pytest CLI/JUnit-XML shim executes real fixture assertions through python3 unittest; pytest is not installed here. |
| go | go | go | go test | `go test -json -count=1` | real | Real go test -json against an offline stdlib-only module. |
| rust | rust | rust | cargo test | `cargo test --lib` | real | Real cargo test against an offline std-only crate. |

## Cases

| Fixture | Case | Category | Selection | Oracle failing | Selected | Executed | Saved | Over-select | Latency ms | Escaped | Recycle hits/misses | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| node | node-direct | direct | filtered | 1 | 1 | 1 | 3 | 0 | 10.00 | 0 | 0/0 | pass |
| node | node-indirect | indirect | filtered | 1 | 1 | 1 | 3 | 0 | 4.00 | 0 | 0/0 | pass |
| node | node-test-edit | test-edit | filtered | 1 | 1 | 1 | 3 | 0 | 3.00 | 0 | 0/0 | pass |
| node | node-config | config | wholeSuite | 0 | 4 | 4 | 0 | 4 | 3.00 | 0 | 0/0 | pass |
| node | node-dynamic | dynamic | wholeSuite | 1 | 4 | 4 | 0 | 3 | 4.00 | 0 | 0/0 | pass |
| node | node-e2e | e2e | wholeSuite | 1 | 5 | 5 | 0 | 4 | 2.00 | 0 | 0/0 | pass |
| node | node-no-match | no-match | wholeSuite | 0 | 4 | 4 | 0 | 4 | 2.00 | 0 | 0/0 | pass |
| node | node-unsupported | unsupported | wholeSuite | 0 | 4 | 4 | 0 | 4 | 4.00 | 0 | 0/0 | pass |
| node | node-recycle-safety | recycle | filtered | 1 | 1 | 1 | 3 | 0 | 3.00 | 0 | 1/4 | pass |
| vitest | vitest-direct | direct | filtered | 1 | 1 | 1 | 3 | 0 | 1.00 | 0 | 0/0 | pass |
| vitest | vitest-indirect | indirect | filtered | 1 | 1 | 1 | 3 | 0 | 4.00 | 0 | 0/0 | pass |
| vitest | vitest-test-edit | test-edit | filtered | 1 | 1 | 1 | 3 | 0 | 2.00 | 0 | 0/0 | pass |
| vitest | vitest-config | config | wholeSuite | 0 | 4 | 4 | 0 | 4 | 3.00 | 0 | 0/0 | pass |
| vitest | vitest-dynamic | dynamic | wholeSuite | 1 | 4 | 4 | 0 | 3 | 2.00 | 0 | 0/0 | pass |
| vitest | vitest-e2e | e2e | wholeSuite | 1 | 5 | 5 | 0 | 4 | 1.00 | 0 | 0/0 | pass |
| vitest | vitest-no-match | no-match | wholeSuite | 0 | 4 | 4 | 0 | 4 | 3.00 | 0 | 0/0 | pass |
| vitest | vitest-unsupported | unsupported | wholeSuite | 0 | 4 | 4 | 0 | 4 | 3.00 | 0 | 0/0 | pass |
| vitest | vitest-recycle-safety | recycle | filtered | 1 | 1 | 1 | 3 | 0 | 3.00 | 0 | 1/4 | pass |
| jest | jest-direct | direct | filtered | 1 | 1 | 1 | 3 | 0 | 2.00 | 0 | 0/0 | pass |
| jest | jest-indirect | indirect | filtered | 1 | 1 | 1 | 3 | 0 | 2.00 | 0 | 0/0 | pass |
| jest | jest-test-edit | test-edit | filtered | 1 | 1 | 1 | 3 | 0 | 1.00 | 0 | 0/0 | pass |
| jest | jest-config | config | wholeSuite | 0 | 4 | 4 | 0 | 4 | 5.00 | 0 | 0/0 | pass |
| jest | jest-dynamic | dynamic | wholeSuite | 1 | 4 | 4 | 0 | 3 | 1.00 | 0 | 0/0 | pass |
| jest | jest-e2e | e2e | wholeSuite | 1 | 5 | 5 | 0 | 4 | 2.00 | 0 | 0/0 | pass |
| jest | jest-no-match | no-match | wholeSuite | 0 | 4 | 4 | 0 | 4 | 1.00 | 0 | 0/0 | pass |
| jest | jest-unsupported | unsupported | wholeSuite | 0 | 4 | 4 | 0 | 4 | 2.00 | 0 | 0/0 | pass |
| jest | jest-recycle-safety | recycle | filtered | 1 | 1 | 1 | 3 | 0 | 2.00 | 0 | 1/4 | pass |
| pytest | pytest-direct | direct | filtered | 1 | 1 | 1 | 3 | 0 | 1.00 | 0 | 0/0 | pass |
| pytest | pytest-indirect | indirect | filtered | 1 | 1 | 1 | 3 | 0 | 2.00 | 0 | 0/0 | pass |
| pytest | pytest-test-edit | test-edit | filtered | 1 | 1 | 1 | 3 | 0 | 2.00 | 0 | 0/0 | pass |
| pytest | pytest-config | config | wholeSuite | 0 | 4 | 4 | 0 | 4 | 3.00 | 0 | 0/0 | pass |
| pytest | pytest-dynamic | dynamic | wholeSuite | 1 | 4 | 4 | 0 | 3 | 3.00 | 0 | 0/0 | pass |
| pytest | pytest-e2e | e2e | wholeSuite | 1 | 5 | 5 | 0 | 4 | 2.00 | 0 | 0/0 | pass |
| pytest | pytest-no-match | no-match | wholeSuite | 0 | 4 | 4 | 0 | 4 | 2.00 | 0 | 0/0 | pass |
| pytest | pytest-unsupported | unsupported | wholeSuite | 0 | 4 | 4 | 0 | 4 | 2.00 | 0 | 0/0 | pass |
| pytest | pytest-recycle-safety | recycle | filtered | 1 | 1 | 1 | 3 | 0 | 2.00 | 0 | 1/4 | pass |
| go | go-direct | direct | filtered | 1 | 1 | 1 | 3 | 0 | 2.00 | 0 | 0/0 | pass |
| go | go-indirect | indirect | filtered | 1 | 1 | 1 | 3 | 0 | 1.00 | 0 | 0/0 | pass |
| go | go-test-edit | test-edit | filtered | 1 | 1 | 1 | 3 | 0 | 1.00 | 0 | 0/0 | pass |
| go | go-config | config | wholeSuite | 0 | 4 | 4 | 0 | 4 | 2.00 | 0 | 0/0 | pass |
| go | go-dynamic | dynamic | wholeSuite | 1 | 4 | 4 | 0 | 3 | 3.00 | 0 | 0/0 | pass |
| go | go-e2e | e2e | wholeSuite | 1 | 5 | 5 | 0 | 4 | 3.00 | 0 | 0/0 | pass |
| go | go-no-match | no-match | wholeSuite | 0 | 4 | 4 | 0 | 4 | 2.00 | 0 | 0/0 | pass |
| go | go-unsupported | unsupported | wholeSuite | 0 | 4 | 4 | 0 | 4 | 2.00 | 0 | 0/0 | pass |
| go | go-recycle-safety | recycle | filtered | 1 | 1 | 1 | 3 | 0 | 1.00 | 0 | 1/4 | pass |
| rust | rust-direct | direct | filtered | 1 | 1 | 1 | 3 | 0 | 2.00 | 0 | 0/0 | pass |
| rust | rust-indirect | indirect | filtered | 1 | 1 | 1 | 3 | 0 | 2.00 | 0 | 0/0 | pass |
| rust | rust-test-edit | test-edit | filtered | 1 | 1 | 1 | 3 | 0 | 1.00 | 0 | 0/0 | pass |
| rust | rust-config | config | wholeSuite | 0 | 4 | 4 | 0 | 4 | 5.00 | 0 | 0/0 | pass |
| rust | rust-dynamic | dynamic | wholeSuite | 1 | 4 | 4 | 0 | 3 | 2.00 | 0 | 0/0 | pass |
| rust | rust-e2e | e2e | wholeSuite | 1 | 5 | 5 | 0 | 4 | 2.00 | 0 | 0/0 | pass |
| rust | rust-no-match | no-match | wholeSuite | 0 | 4 | 4 | 0 | 4 | 2.00 | 0 | 0/0 | pass |
| rust | rust-unsupported | unsupported | wholeSuite | 0 | 4 | 4 | 0 | 4 | 3.00 | 0 | 0/0 | pass |
| rust | rust-recycle-safety | recycle | filtered | 1 | 1 | 1 | 3 | 0 | 3.00 | 0 | 1/4 | pass |

Escaped failures total: 0
