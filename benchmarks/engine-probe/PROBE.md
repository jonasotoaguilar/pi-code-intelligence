# Engine & parser dependency probe — T11

Measured build-vs-buy evaluation for the structural engine and static test-map extractors. Generated 2026-12-16T20:07:41.447Z by `node benchmarks/engine-probe/probe.ts` on v22.23.3 (linux/x64), npm 10.9.9, 8 CPUs, 13.6 GiB RAM, PATH `codegraph` 1.6.5 at `/home/sv-home/.local/npm/bin/codegraph`.

Everything below is measured on disposable temp copies of the cached real repositories (`$HOME/.cache/pi-code-intelligence/bench-repos/github.com-{expressjs-express,fastify-fastify,honojs-hono,nestjs-nest,vitest-dev-vitest}`) and a temp copy of this repository. `npm install` was run in temp projects outside the repo; no package.json, lib/completion/tests or cached repo was modified. Temp copies and install dirs were removed by the probe teardown.

## 1. Install / availability evidence and dependency cost matrix

### CodeGraph package (`@colbymchenry/codegraph`)

- Install probe: `npm install --no-audit --no-fund @colbymchenry/codegraph@1.6.7` in a fresh temp project; exit 0, wall 4876.6 ms (registry fetch included). Status: `installed`; installed version `1.6.7` from npm registry temp project.
- Manifest: main `@colbymchenry/codegraph`@`1.6.7`, license `MIT`, `main: npm-sdk.js`, `types: dist/index.d.ts`, exports `{".":{"types":"./dist/index.d.ts","default":"./npm-sdk.js"},"./package.json":"./package.json"}`. Published package `engines` field: **absent**. Upstream source package.json (read-only inspection) declares `node >=20.0.0 <25.0.0`; runtime uses `node:sqlite` (experimental warning on Node 22.23.3, works; Node >=22.5 is the practical floor) and its bundled CLI runtime is a 126.9 MB bundled Node binary.
- Packaging shape: 298 MiB / 2032 files in `node_modules` for this one package (platform optional dependency only; 6 platform packages exist in `optionalDependencies`). Native/runtime payload: 1 `.node` native kernel (35.9 MiB), bundled Node runtime (121 MiB), 68 `.wasm` grammar files (118 MiB). Install/postinstall scripts: **none** (no install-time native build).
- ESM/importability: dynamic `import("@colbymchenry/codegraph")` succeeded in 270.0 ms; namespace keys `["default"]` — CommonJS facade exposes only a default export (named `CodeGraph` is `undefined`; use `default.CodeGraph`). Worker import measured 138.5 ms.
- ESM API verified from installed typings/source: `CodeGraph.init(root,{index})`, `CodeGraph.open`, `indexAll`, `searchNodes`, `getCallers`, `getImpactRadius`, `buildContext`, `sync`, `getStats`, `close`. Vendor/dependency risk: per-platform optional package (6 targets), platform-specific bundled Node + native `.node` kernel + WASM grammars, version must match the index format used by the CLI, and package install footprint is ~298 MiB per installed platform.

### Dependency cost matrix

| Candidate | Version | Install ms | Installed size (files) | License | Node engine floor | Native/runtime deps | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `@colbymchenry/codegraph` (main + platform) | 1.6.7 | 4876.6 | 298 MiB (2032 files) | MIT | not published (source `>=20 <25`; `node:sqlite` >=22.5) | native `.node` 35.9 MiB + 121 MiB bundled Node + 118 MiB WASM; no install scripts | CJS default export only; 6 platform packages; per-platform install ~303 MiB |
| `@babel/parser` (+ @babel/types deps) | @babel/helper-string-parser@7.29.20 (MIT), @babel/helper-validator-identifier@7.29.20 (MIT), @babel/parser@7.29.20 (MIT), @babel/types@7.29.20 (MIT) | 1718.4 | 4.70 MiB (201 files) | MIT | >=6.0.0 | pure JS; 0 native; 0 WASM; no install scripts | parse only; resolution/gap logic remains ours |
| `web-tree-sitter` + `tree-sitter-wasms` | tree-sitter-wasms@0.1.11 (Unlicense), web-tree-sitter@0.25.10 (MIT) | 3671.7 | 53.3 MiB (104 files) | MIT + Unlicense | none declared | 37 WASM grammars (50.0 MiB); 0 native; no install scripts | old 0.1.11 grammars have parse errors on some modern TS |
| `typescript@5` (compiler API) | typescript@5.9.3 (Apache-2.0) | 1969.0 | 22.5 MiB (133 files) | Apache-2.0 | >=14.17 | pure JS; 0 native; no install scripts | local repo ships TS 7.0.2 (native preview; no classic `createSourceFile`), so prototype used temp TS 5.9.3 |
| Own static extractors (JS/Python/Go/Rust) | in-tree | 0 | 0 B | in-tree MIT | current package `>=22.19.0` | 0 deps, 0 native, 0 WASM; no install | regex/lexer + our resolution/tsconfig/dynamic-gap rules |
| Python `ast` (stdlib) | python3 3.13.5 | 0 | 0 B | PSF | toolchain | 0 deps; subprocess `python3` | parse only; test-map resolution remains ours |
| Go `go/parser` (stdlib) | go 1.27.5 | 0 | 0 B | BSD | toolchain | 0 deps; `go run` compile/startup cost | parse only; test-map resolution remains ours |

Parser prototype load time (all 3 JS/TS libs + grammars in-process): 605.8 ms.

## 2. CodeGraph: in-process library vs CLI vs daemon (MCP)

CLI measurements use the installed PATH `codegraph` 1.6.5 through the current `createCodegraphProvider` (plus direct CLI JSON/explore calls for accuracy and explore timings). The in-process library and MCP server use the temp-installed 1.6.7 package. Diagnostics were bounded with 20 s query / 120 s init/index timeouts.

### Cold index, startup and memory (real temp repo copies)

| Repo (files) | CLI init ms | CLI index MiB | Lib import ms | Lib init ms | Lib indexAll ms | Lib index MiB | Lib max RSS MiB | Lib RSS after index MiB | CLI status peak RSS MiB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| express (216) | 6523.3 | 4.2 | 138.5 | 501.7 | 3831.0 | 4.2 | 331.3 | 227.4 | 103.8 |
| fastify (396) | 7003.9 | 17.2 | 79.1 | 278.6 | 6177.5 | 17.3 | 584.5 | 310.7 | 115.5 |
| hono (544) | 8802.8 | 29.6 | 116.2 | 481.2 | 11285.1 | 29.6 | 669.3 | 344.5 | 124.2 |
| nest (2830) | 20219.8 | 105.8 | 81.1 | 261.8 | 23749.3 | 105.9 | 1203.0 | 480.6 | 173.3 |
| vitest (3426) | 18076.6 | 75.2 | 61.5 | 232.3 | 18484.2 | 75.3 | 1196.9 | 499.1 | 169.1 |
| self (1174) | 11183.6 | 56.9 | 95.8 | 376.9 | 11986.9 | 57.0 | 900.1 | 411.1 | 144.7 |

### Warm latency p50 (ms; sample counts in report.json)

| Repo | CLI open | CLI status | CLI search | CLI relationships | CLI impact (provider) | CLI explore-like (2 search + rel) | CLI explore direct | Direct CLI impact (no provider) | Daemon search (bytes) | Daemon callers | Daemon impact | Daemon explore | Lib search | Lib search2 | Lib callers | Lib impact | Lib buildContext | Lib sync |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| express | 889.8 | 907.8 | 1303.1 | 1429.5 | 1486.0 | 4160.3 | 1122.0 | 424.1 | 9.2 (343 B) | 4.4 | 3.8 | 390.5 | 1.8 | 0.8 | 0.1 | 0.1 | 13.7 | 678.8 |
| fastify | 512.6 | 509.4 | 676.8 | 659.8 | 703.9 | 2033.3 | 593.6 | 259.0 | 3.5 (243 B) | 2.1 | 23.7 | 277.5 | 1.9 | 0.7 | 0.1 | 13.7 | 14.7 | 1131.3 |
| hono | 551.6 | 552.3 | 773.7 | 809.1 | 852.0 | 2350.3 | 600.6 | 272.0 | 10.4 (332 B) | 2.6 | 30.5 | 286.9 | 6.3 | 7.2 | 0.3 | 36.3 | 33.0 | 2364.5 |
| nest | 960.5 | 955.7 | 1206.5 | 1551.8 | 1444.7 | 3890.8 | 849.6 | 233.9 | 25.6 (272 B) | 3.0 | 3.3 | 548.9 | 0.5 | 2.4 | 0.0 | 0.1 | 30.2 | 3323.8 |
| vitest | 915.1 | 951.2 | 1131.2 | 1163.4 | 1144.9 | 3449.1 | 1023.5 | 211.0 | 27.3 (289 B) | 2.7 | 2.7 | 472.3 | 1.4 | 4.1 | 0.1 | 0.1 | 14.5 | 2751.3 |
| self | 638.9 | 611.7 | 835.6 | 851.2 | 865.5 | 2545.7 | 766.4 | 231.1 | 2.2 (119 B) | 1.8 | 2.1 | 452.7 | 0.4 | 0.3 | 0.1 | 0.1 | 21.7 | 1560.7 |

Notes: CLI provider search/relationships/impact each spawn a `status --json` probe before the query; the total spawn counts and breakdown are below. `CLI impact (provider)` is the current provider outcome (backend failure on every repo — see finding); `Direct CLI impact` runs `codegraph impact <symbol> -j -d 2 -f <file>` and matches the library set. Daemon search includes its first cold call (661.2–1384.9 ms) in the 3-call p50 set; daemon warm calls after the first are 2–27 ms. In-process `sync` is one-file incremental sync after appending a comment to the picked source file (679–3324 s).

### CLI spawns counted during the provider warm loop

| Repo | Total spawns | Total spawn ms | `status` spawns (ms) | `query` spawns (ms) | `callers` spawns (ms) | `impact` spawns (ms) | First explore-like sequence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| express | 44 | 31387.4 | 24 (22189.5) | 10 (4407.8) | 5 (2328.0) | 5 (2462.1) | 8(status,query,status,query,status,callers,status,impact) |
| fastify | 44 | 15900.8 | 24 (11363.2) | 10 (2124.5) | 5 (1162.4) | 5 (1250.7) | 8(status,query,status,query,status,callers,status,impact) |
| hono | 44 | 19848.3 | 24 (14148.4) | 10 (2600.7) | 5 (1396.3) | 5 (1702.9) | 8(status,query,status,query,status,callers,status,impact) |
| nest | 44 | 32328.1 | 24 (26717.6) | 10 (2460.8) | 5 (1581.7) | 5 (1568.0) | 8(status,query,status,query,status,callers,status,impact) |
| vitest | 44 | 27002.8 | 24 (22371.1) | 10 (2212.2) | 5 (1119.6) | 5 (1299.9) | 8(status,query,status,query,status,callers,status,impact) |
| self | 44 | 19474.3 | 24 (14895.7) | 10 (2212.0) | 5 (1173.6) | 5 (1193.0) | 8(status,query,status,query,status,callers,status,impact) |

### Accuracy comparison: CLI JSON vs in-process library

Compared on the same temp repo contents and the same chosen symbol/file: `search` and `search2` compare symbol name + file + startLine + endLine + kind (CLI limit 5 vs `searchNodes(limit:5)`); `callers` compares caller name + file + line; `impact` compares affected node name + file + startLine + kind (`depth:2`, CLI narrowed by `-f`). Mismatch counts are CLI-only / library-only after common-key subtraction.

| Repo | Symbol@file | Search (CLI/lib/common) | Search2 | Callers | Impact | Mismatches |
| --- | --- | --- | --- | --- | --- | --- |
| express | tryStat@lib/view.js | 5/5/5 | 1/1/1 | 1/1/1 | 3/3/3 | none |
| fastify | Hooks@lib/hooks.js | 5/5/5 | 1/1/1 | 4/4/4 | 221/221/221 | none |
| hono | Hono@src/hono-base.ts | 5/5/5 | 5/5/4 | 11/11/11 | 233/233/233 | search2: +1/-1 |
| nest | resolveTypescriptSource@vitest.config.integration.mts | 3/3/3 | 5/5/5 | 1/1/1 | 2/2/2 | none |
| vitest | main@scripts/publish-ci.ts | 5/5/5 | 5/5/5 | 1/1/1 | 2/2/2 | none |
| self | gateFlags@lib/pi/index.ts | 1/1/1 | 1/1/1 | 2/2/2 | 5/5/5 | none |

23/24 compared query sets matched exactly. Differences: hono search2: CLI-only ["testApiGatewayRequestContextV2|adapters/aws-lambda/test/index.test.ts|34|64|constant"], library-only ["test|adapters/deno/vite.config.ts|14|18|field"]. These are top-5 ranking-boundary differences between the installed CLI 1.6.5 and the temp-installed library 1.6.7 (same result counts, different symbol at the rank boundary), not missing symbol/range/caller/impact data on the matched set; the library was separately re-indexed from scratch after removing `.codegraph`.

### Provider `impact` finding (current CLI provider vs CLI 1.6.5)

- `provider.impact` failed on every repository with `backend-failure` / `invalid-response` (`codegraph impact --json: invalid payload shape`). The CLI prints top-level `affected` entries without `id` (id is nested under `definitions[].affected`), while `ImpactPayloadSchema` requires `id` on each top-level entry; `Value.Check` returned false on the actual CLI output. Passing `limit` additionally fails because CLI 1.6.5 `impact` has no `-l` option (`error: unknown option '-l'`).
- The direct CLI `impact -j -d 2 -f <file>` command succeeds and its affected set matches the in-process `getImpactRadius` set exactly on all 6 repos (see table). This is a production provider/schema integration issue surfaced by the probe, not a probe workaround; it should be fixed or covered by the provider tests before relying on provider `impact`.

### Daemon / MCP (`codegraph serve --mcp`) measurements

- Default tool surface (tiny fixture, no allowlist): 1 tool(s), names `["codegraph_explore"]`; initialize 476.0 ms. With `CODEGRAPH_MCP_TOOLS=explore,search,node,callers,callees,impact,files,status`, `tools/list` exposes 8 tools (measured on every repo).
- MCP responses are prose-only: every tool result has `content[0].type = "text"`, `structuredContent` is absent, `isError` is absent, and the text is markdown (not JSON-parseable). The daemon therefore cannot replace structured JSON evidence without a markdown parser (the ADR-0005 prohibition on prose-as-edges still applies).
- First client startup/initialize: ~196.4–451.6 ms; first tool call cold 661.2–1384.9 ms, warm search p50 2.2–27.3 ms, callers/impact p50 up to 30.5 ms; explore 277.5–548.9 ms. A second `serve --mcp` client attaches to the detached daemon, but its proxy startup/initialize still costs 225.1–429.0 ms (the daemon socket protocol is not exposed as a stable public client library).
| Repo | First init ms | Tools listed | Warm attach init ms | Client close ms | Daemon idle exit ms | Forced stop | Leftover artifacts |
| --- | --- | --- | --- | --- | --- | --- | --- |
| express | 451.6 | 8 | 429.0 | 52.9 | 2111.8 | false | ["daemon.log"] |
| fastify | 243.4 | 8 | 227.6 | 20.0 | 2104.1 | false | ["daemon.log"] |
| hono | 234.3 | 8 | 231.5 | 22.2 | 2105.1 | false | ["daemon.log"] |
| nest | 238.6 | 8 | 250.9 | 23.7 | 2105.1 | false | ["daemon.log"] |
| vitest | 196.4 | 8 | 225.1 | 21.9 | 2105.7 | false | ["daemon.log"] |
| self | 225.2 | 8 | 225.3 | 19.2 | 2108.6 | false | ["daemon.log"] |

- Operational complexity measured/observed in source and run: per-project `.codegraph/daemon.sock` + `daemon.pid` lock + `daemon.log` + watcher; detached daemon survives the client close and exits only on idle timeout (default 300 s idle / 1.8 M s max; probe used a bounded 2 s idle/4 s max env override); POSIX socket path length fallback to temp dir and Windows named pipes; writer-lock coordination with CLI/index jobs; project-removal/install-change checks. Cleanup after idle left `daemon.log` behind in every repo copy. This is a materially heavier lifecycle than the current one-shot CLI provider (which leaves only the index).

## 3. Parser libraries vs own static extractors

### Own extractors: full-repository build time (all walked source files)

| Repo | Source files | Walk ms | View ms | Extract ms | Files/s | Direct deps | External imports | Gaps by code |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| express | 142 | 3.30 | 0.85 | 182.0 | 780 | 116 | 245 | `{"dynamic-require":3,"unresolved-import":38}` |
| fastify | 303 | 2.95 | 0.44 | 272.0 | 1114 | 361 | 590 | `{"dynamic-require":1,"unresolved-import":249}` |
| hono | 418 | 10.16 | 2.21 | 248.8 | 1680 | 980 | 236 | `{"dynamic-import":1,"unresolved-import":13}` |
| nest | 2390 | 24.59 | 6.28 | 844.4 | 2831 | 6875 | 1660 | `{"dynamic-import":1,"unresolved-import":5}` |
| vitest | 2564 | 29.32 | 5.95 | 741.3 | 3459 | 2687 | 4192 | `{"dynamic-import":45,"dynamic-require":9,"unresolved-import":282}` |
| self | 884 | 9.72 | 2.43 | 591.9 | 1493 | 2038 | 1703 | `{"dynamic-import":11,"dynamic-python-import":1,"unresolved-import":132,"unresolved-local-package":2}` |

Own extractors process every walked source file in 182.0–844.4 ms for 142–2564 source files (780–3459 files/s), with zero dependencies. Gaps are conservative (dynamic/non-literal imports, unresolved local paths) and feed the sound fallback; examples are in report.json.

### Parser prototypes on deterministic 120-file JS/TS samples

Same temp repos, up to 120 evenly-spaced `.js/.ts/.tsx/...` files per repo; each parser extracts raw specifiers from its AST and the probe applies the same local/alias/tsconfig resolution rules as our extractor. `Edge mismatches` compare resolved local file sets; `Dynamic gap mismatch` counts files where own extractor and parser disagree on presence of a dynamic-import/require gap.

| Repo (JS/TS total) | Sample | Own full extract ms | Babel parse p50 ms / errors / edge mismatches | TS5 parse p50 ms / errors / edge mismatches | Tree-sitter parse p50 ms / errors / edge mismatches | Dynamic gap mismatches (Babel/TS/tree) |
| --- | --- | --- | --- | --- | --- | --- |
| express (142) | 120 | 182.0 | 2.9 ms / 0 err / 0 files (0 missing, 0 extra) | 2.9 ms / 0 err / 0 files (0 missing, 0 extra) | 2.8 ms / 0 err / 0 files (0 missing, 0 extra) | 0/0/0 |
| fastify (303) | 120 | 272.0 | 1.6 ms / 0 err / 0 files (0 missing, 0 extra) | 1.5 ms / 0 err / 0 files (0 missing, 0 extra) | 1.9 ms / 1 err / 1 files (1 missing, 0 extra) | 0/0/0 |
| hono (418) | 120 | 248.8 | 2.1 ms / 0 err / 1 files (1 missing, 0 extra) | 2.1 ms / 0 err / 1 files (1 missing, 0 extra) | 1.5 ms / 1 err / 2 files (5 missing, 0 extra) | 0/0/0 |
| nest (2390) | 120 | 844.4 | 0.7 ms / 0 err / 1 files (1 missing, 0 extra) | 0.4 ms / 0 err / 1 files (1 missing, 0 extra) | 0.3 ms / 2 err / 2 files (17 missing, 0 extra) | 0/0/0 |
| vitest (2564) | 120 | 741.3 | 0.5 ms / 0 err / 1 files (1 missing, 0 extra) | 0.3 ms / 0 err / 1 files (1 missing, 0 extra) | 0.3 ms / 2 err / 1 files (1 missing, 0 extra) | 0/0/0 |
| self (846) | 120 | 591.9 | 2.7 ms / 0 err / 0 files (0 missing, 0 extra) | 1.6 ms / 0 err / 0 files (0 missing, 0 extra) | 2.0 ms / 0 err / 0 files (0 missing, 0 extra) | 0/0/0 |

Measured accuracy observations: Babel and TypeScript 5 had 0/0 parse errors across all samples and edge mismatches in 3/3 files; all of those differences were edges present in our own extractor but absent from the parser walker (conservative own-extractor extras: a `from '../../../src'` inside a template string in Hono `generate-app.ts`, a type-position `import('@nestjs/common/internal')` in Nest `sse-options-older-common.spec.ts`, and an import inside a template string in Vitest `failure-screenshot.test.ts`), not real runtime edges that our extractor missed. Tree-sitter had 6 parse errors (fastify 1, hono 1, nest 2, vitest 2) with the 0.1.11 grammars and 6 mismatch files, losing edges on those files. AST parsers avoid the own-extractor template/string/type-position over-detection, but our extractor over-approximation is sound (extra deps widen/over-select rather than miss) and all real resolved edges were found. Python's only dynamic mismatch was the same kind of own-extractor false positive on a local helper named `import_module`.

### Python / Go / Rust prototypes (present only in this repo; cached repos have 0 such files)

| Language / parser | Files | Parse p50 ms | Wall ms (toolchain included) | Parse errors | Edge mismatches | Dynamic gap mismatches | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Python `ast` via `python3` | 16 | 0.019 | 57.3 | 0 | 0 files (0 missing) | 1 | wall includes python3 startup; dynamic mismatch is own false positive on local `import_module` helper (benchmarks/autotest/shims/pytest-shim.py) |
| Go `go/parser` via `go run` | 11 | 0.0031 | 300.8 | 0 | 0 files (0 missing) | 0 | wall includes Go compile/startup; prototype mirrors own same-dir test→package rule; imports-only parser needs our semantics |
| Rust via tree-sitter-rust WASM | 11 | 0.048 | in-process | 0 | n/a (raw use/mod extraction only) | n/a | 2 use declarations, 14 mod items; mapping to mod tree/edges not automated |

## 4. Recommendations by path (data-driven)

### 4.1 Auto-test map build (test-to-symbol / file dependency graph)

**Recommendation: keep our own static extractors; do not add the CodeGraph dependency or a parser library to the map-build path.** Measured own full-repo map extraction averages 480.1 ms across the six repos (182.0–844.4 ms; 780–3459 files/s), has zero third-party dependencies and no ~298 MiB per-platform payload. The in-process CodeGraph `indexAll` takes 3.8–23.7 s for the same repos and captures symbols/calls, not the test-map invariants we need (test file classification, dynamic/alias/tsconfig/Go/Rust module gaps, conservative widening); adopting it would add a native/WASM per-platform bundle and a second versioned index format for no measured map-build gain. Add targeted extractor fixes for the measured conservative false positives (ignore `.import()`, ignore strings/template literals for `from`/`import(`, ignore local Python `import_module` definitions instead of flagging dynamic import) rather than a parser dependency.

### 4.2 Structural explore / read (`StructuralProvider`)

**Recommendation: hybrid — keep the existing CLI provider as the default/fallback, and only consider an opt-in in-process library worker for hot explore paths after fixing the provider issues below; do not adopt the detached daemon/MCP path.** Measured benefit: in-process warm search/callers/impact/context p50 stays below 36.3 ms across all six repos (average search 2.0 ms) versus CLI provider p50 0.7–1.3 s per search query (average search 987.8 ms) because every provider call spawns `status` + query (8 spawns per search+search+relation sequence; 24 status spawns in the 5-iteration loop). Accuracy matched the CLI on 23/24 compared query sets; the only difference was a top-5 ranking boundary on Hono search2 (CLI 1.6.5 vs library 1.6.7), while all search symbol/path/range matches on the common set, all callers sets and all impact sets were exact. Cold indexing is comparable (library 3.8–23.7 s vs CLI init 6.5–20.2 s), and the index files are equivalent size (4.2–105.8 MiB). Cost/risk of the library: ~298 MiB per platform, 1 native `.node` kernel (37.7 MB), 126.9 MB bundled Node runtime, 68 WASM grammars (124.2 MB), 2,032 files; published package has no `engines` field while using experimental `node:sqlite` (Node >=22.5; observed warning), CJS default-only ESM interop, max RSS 331.3–1203.0 MiB on these repos, blocking synchronous reads and 0.7–3.3 s sync that are not abortable. If adopted, ship it as an explicit optional peer/worker and fall back to CLI; do not vendor it silently. The daemon/MCP alternative is warm-fast (warm search p50 2.2–27.3 ms after a 661.2–1384.9 ms cold call) but returns only prose markdown (`structuredContent` absent, not JSON-parseable), spawns a detached daemon with socket/pid/log/watcher lifecycle and a ~300 s default idle lifetime, so it cannot serve structured evidence and is operationally heavier than CLI.

ADR-0005 implications: the ADR's decision to use JSON CLI as primary remains justified for structured evidence and dependency-free packaging; however its assumption that CLI cold/warm latency is acceptable should be revisited for the auto-test hook and high-frequency explore. Two concrete provider defects were measured and should be addressed separately: (1) `impact` schema validation rejects the CLI 1.6.5 top-level `affected` entries (missing `id`) and fails all 6 repos with `invalid-response`; (2) passing `limit` adds unsupported `-l` to `impact`. A status-probe cache or in-process library worker can remove the ~0.4 s status overhead per call, but the library adoption should be a deliberate optional packaging decision given the size/native/version risks; fallback remains the existing CLI provider (missing backend still degrades to filesystem evidence).

### 4.3 Parser libraries for static extractors

**Recommendation: keep and tighten own extractors; do not adopt @babel/parser, TypeScript 5, or tree-sitter now. If a full AST becomes necessary later (for example to eliminate string/type-position over-detection at scale), @babel/parser is the cheapest candidate (4.70 MiB, 4 pure-JS packages, MIT, 0 parse errors on samples, 0.5–2.9 ms/file p50) — but it only parses; our resolution/tsconfig/gap logic is still required and current AST prototypes found no real edge missed by our extractors.** TypeScript 5 adds 22.5 MiB (Apache-2.0) at 0.3–2.9 ms/file; web-tree-sitter + tree-sitter-wasms adds 53.3 MiB (MIT + Unlicense) with old 0.1.11 grammars that produced 6 parse errors on modern TS samples; Python `ast`/Go stdlib are effectively free when their toolchains are present (sub-ms parse p50) but require a subprocess/toolchain and still need our resolution semantics; Rust has no cached-repo sample and tree-sitter gives raw use/mod counts only (2 uses/14 mods on 11 files), so a Rust parser adoption is not justified by data. Own extractor speed is 0.29–1.28 ms/file full-repo average with no install/complexity cost.

## 5. Limitations and skips

- CLI measurements use the installed PATH codegraph CLI (1.6.5); the temp-installed in-process library and MCP server are 1.6.7. Version skew is recorded, not hidden.
- Repository copies exclude VCS, node_modules, build outputs and other cache directories via the same walker/copy rules as the T8 baseline.
- Parser prototypes run on a deterministic evenly-spaced sample of up to 120 JS/TS files per repository; own-extractor timing runs on all walked source files.
- RSS for in-process library is the worker process RSS (V8 heap + WASM + native kernel); CLI peak RSS is measured for one status process via Python getrusage, not every spawn.
- Daemon/MCP probes use CODEGRAPH_MCP_TOOLS to expose structured-named tools, which still return prose markdown only; default tool count is probed separately on a tiny fixture.
- Timing numbers are observed wall-clock values and vary per run; report structure, counts, skip reasons and accuracy sets are deterministic except timing fields.
- Cached repos contained no Python, Go or Rust source files; those prototypes ran only on this repository (16 Python, 11 Go, 11 Rust files). Rust edge mapping was not automated; tree-sitter parse counts are reported as raw use/mod stats.
- The probe ran with network available for temp `npm install` measurements; npm cache/registry availability affects install timings. No paid model runs, commits, pushes, or repository modifications occurred. All temp install and repo copies were removed by teardown.
- `codegraph` 1.6.5 CLI and 1.6.7 library/MCP are different versions by necessity (installed PATH CLI vs temp npm install). 23/24 compared query sets matched; the one Hono search2 difference was a top-5 ranking boundary, but version skew remains a packaging risk in production.
- The daemon probe overrides `CODEGRAPH_DAEMON_IDLE_TIMEOUT_MS=2000` / `MAX_IDLE=4000` to observe lifecycle cleanup within a bounded run; source default is 300 s idle / 1.8 M s max. `CODEGRAPH_MCP_TOOLS` was used to expose the named tools (default surface is one tool, `codegraph_explore`).

## 6. Reproduce and self-checks

```sh
node benchmarks/engine-probe/probe.ts                 # full run; rewrites report.json (temp installs/copies cleaned)
node benchmarks/engine-probe/probe.ts --repos=express # faster single-repo run
node benchmarks/engine-probe/probe-format.ts          # rewrites PROBE.md from report.json
node benchmarks/engine-probe/probe-check.ts           # validates report/PROBE shape
node --test benchmarks/engine-probe/probe-helpers.test.ts
node benchmarks/engine-probe/provider-chain.ts --base=29f5d6dd553c2039127e9c5b387e88a67a9693c2d21a28cd99b1dea84d307ccf
```

Artifacts: `benchmarks/engine-probe/probe.ts` (orchestrator), `codegraph-worker.ts` (isolated in-process library worker), `parser-probe.ts` (own extractors + parser prototypes), `probe-helpers.ts` (pure helpers), `probe-format.ts` (this report), `probe-helpers.test.ts` (self-check tests), `probe-check.ts` (report check), `report.json` (all measured samples/details), `provider-chain.ts` (baseline-vs-candidate request-chain probe), `provider-chain-report.json` (chain measurements), `PROBE.md` (this file). The T11 probe changed no production files; the provider-chain probe measures the T3/S4 provider implementation.

## 7. Provider chain status reuse (T3/S4)

Measured 2026-12-17 with `node benchmarks/engine-probe/provider-chain.ts --base=29f5d6dd553c2039127e9c5b387e88a67a9693c2d21a28cd99b1dea84d307ccf` on Node v22.23.3 (linux/x64, 8 CPUs), installed PATH `codegraph` 1.6.7 at `/home/sv-home/.local/bin/codegraph`. Baseline source was extracted with a safe `git archive` of `lib/` and `contracts/` at the explicit base ref into a disposable OS temp scratch with the existing `node_modules` symlinked (no install and no secrets copied). Each pinned repository was copied from the existing cache into a fresh temp directory and indexed once with `prepareCodegraphIndex`; cached/upstream checkouts were never indexed or mutated. Warmups/samples ran against the same copy/index; index digests were unchanged before and after.

Pins: fastify `979444f67fc5fc206d9c738e2ab6a3c65c36d56a`, hono `f6e5ce1473781ffa1fa245c78c4767a78988515c` (from the existing corpus pin), vitest `25fee541c9b98a55f5ec622862b87641b4e40d30`. Source fingerprints: baseline digest `fd50d26de54f4ad12ef55ead1732afac210820ab10aa33d148da29f1ea60a367` (`lib/providers/codegraph.ts` `2297a46d7b5b415887e8695f9bd38a4e5377c67cf33a28e17c764017c788beec`), candidate digest `ae8f53f85448219897d24348018ce5e1621eb771c2ceaa4bf609d758243f3853` (`lib/providers/codegraph.ts` `5357f8b48fc8a5d0a93796dc1e5386364e579b989919e7002e61c80ab7c37e84`); only `lib/providers/codegraph.ts` differed.

Design: 1 warmup per variant (not counted), 5 measured samples per variant, interleaved alternating order (baseline→candidate on even iterations, candidate→baseline on odd), fresh AbortSignal and callId per repetition, one RequestContext for the `open` → `search` → `relationships` → `impact` chain. Chain wall time in ms:

| Repo | Baseline p50 (range) | Change p50 (range) | Status spawns (5 samples) | Total spawns (5 samples) | Semantics parity |
| --- | --- | --- | --- | --- | --- |
| fastify | 4491.96 (4433.03–4502.30) | 2080.61 (2047.00–2093.65) | 20 → 5 | 35 → 20 | 5/5 identical; search 5, callers 4, impact 221 |
| hono | 4952.81 (4938.52–4971.84) | 2367.82 (2343.82–2415.86) | 20 → 5 | 35 → 20 | 5/5 identical; search 5, callers 5 (partial/truncated), impact 246 |
| vitest | 8142.37 (8121.25–8175.31) | 3208.60 (3167.81–3240.69) | 20 → 5 | 35 → 20 | 5/5 identical; search 5, callers 3, impact 6 |

Every measured chain spawned 1 `status`, 1 `query`, 1 `callers` and 1 `impact` under the change versus 4 `status` plus those three under baseline; all CLI spawns exited zero with no cancellation, timeout or spawn error. Per-operation p50 also dropped for `search` (fastify 1137.98→340.86, hono 1224.14→347.60, vitest 2110.92→421.05), `relationships` (1165.34→347.07, 1270.14→394.79, 2137.35→426.99) and `impact` (1359.85→556.85, 1565.63→683.52, 2114.90→423.49), while `open` stayed one status probe (800.98→832.27, 901.45→931.60, 1791.32→1944.59); the small open increase is the corrected candidate's baseline workspace-freshness and binding-identity scan. Typed outcomes for search hits, relationships and impact were byte-identical per iteration and across all samples (single result digest per variant per repo).

Limits: this is a provider-chain microbenchmark on 3 already-provisioned pinned repositories, not an agent-turn, token, task-pass or product-speed claim; it does not rerun T11 installs/parser matrix, daemon/library-worker probes, or graph query/result caching. The candidate also checks live binding identity and workspace source-metadata freshness on reuse; that filesystem scan is included in the candidate timings. The change is intended to remove repeated intra-request status probes only; fresh logical requests still probe status independently, timings vary per run, and exact per-sample samples/spawns/order/source fingerprints are in `provider-chain-report.json`.
