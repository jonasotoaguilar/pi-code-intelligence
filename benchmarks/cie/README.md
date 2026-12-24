# CIE offline comparison harness

Repeatable, local-only contrast of three code-exploration approaches on identical
questions/files (T7, S2–S3/S5/S7):

1. **CIE** — the committed syntax/multilang extractors + snapshot/query layer
   (`lib/code-intelligence/{syntax,syntax-multilang,snapshot,query}.ts`), read-only.
2. **Bash equivalent** — bounded `rg` (else `grep`, else a node-fs fallback)
   child processes, one search per question, argv arrays only (never a shell).
3. **CodeGraph** — the local `codegraph` CLI, only on disposable temp copies
   (the embedded synthetic fixture, the small express cache, and the
   per-language gold fixtures), with bounded timeouts. Large caches are
   never indexed in place; they record a skip reason instead.

No network, no installs/downloads, no paid/model runs, no private material.
Missing external inputs (cached repos, Serena fixtures, `rg`, `codegraph`)
degrade to recorded skips or the embedded self-contained fixtures; the run
never fails just because an optional input is absent.

## Run

```sh
node benchmarks/cie/compare.ts              # full default run
node benchmarks/cie/compare.ts --help       # options
node benchmarks/cie/compare.ts --repos=vitest,nest --no-codegraph
```

Outputs (defaults; override with `--out-md` / `--out-json`):

- `benchmarks/reports/cie-offline-compare.md` — human-readable report
- `benchmarks/cie/cie-offline-compare.json` — machine-readable twin (same run)

The markdown report's machine-readable-twin line names the JSON path
actually used for the run, so an `--out-json=PATH` override is honored and
visible in the report footer, not just in the console summary.

## Options (all bounded/clamped)

| Option | Default | Meaning |
|---|---|---|
| `--repos=a,b` | all present of express/fastify/hono/nest/vitest | Cached JS/TS repos under `~/.cache/pi-code-intelligence/bench-repos/github.com-*` |
| `--max-files=N` | 6000 (≤10000) | CIE snapshot file cap per repo |
| `--max-bytes=N` | 134217728 (≤512MiB) | CIE snapshot total-bytes cap per repo |
| `--lang-max-files=N` | 60 (≤500) | Files per multi-language Serena fixture |
| `--timeout-ms=N` | 180000 | Snapshot/index phase timeout |
| `--bash-timeout-ms=N` | 30000 | Per child-command timeout |
| `--max-buffer-bytes=N` | 4194304 | Output cap per child command (truncation is recorded) |
| `--no-codegraph` | off | Skip CodeGraph probes entirely |
| `--no-serena` | off | Skip `/home/sv-home/dev/upstream/serena/test/resources/repos/*` fixtures |
| `--out-md=PATH` / `--out-json=PATH` | defaults above | Report destinations (the JSON path actually used is named in the markdown footer) |

## What is measured

- **Gold JS/TS cases** (from `benchmarks/agents/corpus/arch/tasks.ts`): Vitest
  `stringify` callers, Nest `ExecutionContextHost` callers + import partition,
  Nest helpers barrel impact, Vitest/Fastify declaration flows, Hono middleware
  re-exports. CIE answers come from `queryCallers`/`queryImporters`/
  `queryStatements`; recall/precision are exact-set metrics against gold.
- **Real-repo no-gold cases** (express `createApplication`, hono `Hono`):
  deterministic CIE facts vs Bash agreement (Jaccard), bytes, latency.
- **Multi-language smoke** (python/rust/go/java/cpp/csharp/ruby/lua/bash/json/
  yaml/typescript Serena fixtures): committed multilang/syntax extractor status
  counts (ok/grammar-unavailable/parser-failure…), declaration/statement/call/
  top-level-key counts, plus a deterministic declaration-target lookup vs Bash.
- **Per-language gold** (T21; `gold-multilang-*` cases in `compare.ts`):
  hand-derived exact gold (definition file:line:name, caller/importer/test
  files) for Python, Rust, Go, Java, C, C++, C#, Ruby, Lua, Bash plus
  structural JSON/YAML top-level keys, on bounded Serena `test_repo` scopes
  (documented whitelists/exclusions are part of the gold). CIE answers via
  `queryCallers`/`queryImporters`/`queryTests`/`queryImpact` on the
  multilang resolver graph; Bash is one bounded `rg` search and CodeGraph is
  `codegraphOnTempCopy` (bounded init/query timeouts) — Bash/CodeGraph run
  on a scoped temp copy of the identical file set. Recall/precision are
  reported per approach (CodeGraph caller files come from its `callers`
  command, calls relationships only); unavailable/skipped CodeGraph outcomes
  are recorded honestly. Languages CodeGraph supports beyond CIE's 15
  grammars are not probed here.
- **Embedded fallback fixture**: a tiny JS/TS project (direct/barrel/test
  callers of `stringify`, decoys excluded) plus one sample file per language;
  always runs, and is the default CodeGraph temp-copy target.

Metrics per case: files scanned/source bytes, CIE output bytes + bytes/4 token
proxy + query ms (cold snapshot/build timed separately), Bash output bytes/ms/
matched files, CodeGraph init/query ms/bytes/answer files or skip reason.
Call counts (CIE 1 query, Bash 1 command, CodeGraph 3 after init) are reported
as calls, not as measured model turns.

## Safety boundaries

- Read-only on caches and fixtures; CIE uses the snapshot loader (symlinks
  never followed, caps enforced). Writes happen only under OS temp dirs
  (CodeGraph/fallback copies, removed by the harness) and the two report paths.
- CodeGraph is never installed and never indexes a cache/checkout in place.
- Child processes are `execFile` argv arrays — no shell, patterns pass after
  `--`, unsafe argv (controls/NUL) is rejected before spawn.
- No ledger, production lib/provider, or config edits. This harness only
  consumes committed CIE APIs.

## Caveats

Config contract: `contracts/config.ts` accepts only `providers.structural`
values `cie` or `none` (default `cie`). `codegraph` is **not** a config
value — in this harness it is an external CLI benchmark probe run on
temp copies, controlled only by `--no-codegraph`.

n=1 per latency (non-statistical); bytes/4 is a token proxy, not a tokenizer;
CIE cold build is amortizable by a background indexer; one Bash search is not a
full multi-turn agent exploration; CodeGraph large-repo indexing is skipped by
budget and measured on temp copies instead. See the generated report.
