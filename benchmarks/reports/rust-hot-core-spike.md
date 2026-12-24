# Rust hot-core spike — T12 baseline (scan/read/hash/line-count)

Date: 2026-12-20. Status: **measured baseline only**, not adoption. Sources:
`benchmarks/cie/rust-hot-probe/{Cargo.toml,src/main.rs,probe.mjs}` (std-only Rust vs Node/TS).
This spike does **not** implement AST extraction, import resolution, indexer or NAPI/worker IPC;
it measures the file-I/O/scanning/hashing/line-counting layer that sits below CIE's TS orchestration.
AST parsing itself already runs in Rust via `@ast-grep/napi` (TS calls native grammar modules).

## Method

- Toolchain: `rustc 1.99.0` / `cargo 1.99.0`; release build `opt-level=3, lto=true, codegen-units=1, panic=abort`.
- Node: current environment `node` with `probe.mjs`.
- Read-only inputs (pinned real repos in `~/.cache/pi-code-intelligence/bench-repos/`):
  `github.com-vitest-dev-vitest`, `github.com-nestjs-nest`, `github.com-fastify-fastify`.
- Same walk rules: extensions `ts/tsx/js/jsx/mjs/cjs`; skip `.git/node_modules/dist/build/target/.codegraph`;
  skip symlinks; read full bytes; count `\n`; FNV-1a 64 checksum; 3 repetitions per repo (warm cache).
- Rust reads peak RSS from `/proc/self/status` `VmHWM`; Node reports `process.resourceUsage().maxRSS`
  (OS-specific accounting; treat as order-of-magnitude, not identical meters).
- Checkpoint values for files/bytes/lines matched exactly across Rust and Node on all 3 repos.
  Checksums differ only because directory traversal order differs between implementations; this spike
  does not claim cross-language hash equality.

## Results (3 runs each; median shown; raw outputs in the session log)

| Repo | Files / bytes | Rust-total ms (3 runs) | Node-total ms (3 runs) | Rust peak RSS (VmHWM) | Node maxRSS |
|---|---:|---:|---:|---:|---:|
| vitest | 2559 / 7,681,492 | 96.52 / 96.56 / 96.19 | 2093.97 / 2138.63 / 2089.75 | ~2.23–2.30 MB | ~61.8–62.6 MB |
| nest | 2311 / 8,597,016 | 99.64 / 96.43 / 95.22 | 2302.17 / 2591.19 / 2286.52 | ~2.33–2.36 MB | ~61.9–63.0 MB |
| fastify | 302 / 2,388,700 | 16.21 / 15.97 / 15.75 | 680.02 / 657.79 / 663.60 | ~2.01–2.22 MB | ~57.2–57.5 MB |

In this micro-probe Rust scanning+FNV/line-count was ~20–40× faster and used ~25× less peak RSS than
the equivalent Node loop. This is expected for a tight native loop and **does not** establish CIE
speedups: CIE's AST parse already uses native Rust (ast-grep NAPI), and TS still owns resolver/query/
shape/storage. It supports the ADR-0014 direction that a Rust hot core may be worthwhile for repeated
large-repo scans/indexing/watchers; it is not proof that a full native worker is materially faster.

## Caveats / limits

- n=1 environment, 3 repetitions, warm FS cache; no statistical significance.
- Different RSS meters (`VmHWM` Linux proc vs Node `maxRSS`); both include process baseline.
- Traversal checksum order mismatch is expected; file/byte/line counts matched.
- No AST/resolver/NAPI/worker protocol or packaging-size measurement yet; no prebuilt artifact was
  created or added to package dependencies; `target/` was built under `/tmp/rust-hot-target` only.
- No paid model run, no network, no private material.

## Next spike (not done yet)

Compare a Rust native worker/NAPI module implementing (batch) scan + AST extraction via a shared
native parser and import/re-export resolution against the TS CIE reference on the pinned repos/fixtures:
cold/warm p50/p95, peak RSS, indexing throughput/cold start, NAPI vs stdio protocol cost, package size
and fallback behavior. Only then decide whether a Rust hot core replaces a CIE TS hot path under
ADR-0014; current default remains TS + optional native `@ast-grep/*` parsers with CodeGraph fallback.
