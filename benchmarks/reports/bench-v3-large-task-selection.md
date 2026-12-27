# bench-v3 large-task selection — the `large-v1` suite (T6, S14–S16)

The workflow/tooling cells resolved in ~5–6 turns and ~35k tokens: too small to separate
arms on real development. `large-v1` adds six implementation tasks re-derived from real
historical commits on pinned repositories — the workspace sits at each change's **parent**
commit, the prompt states only the observable behaviour, and an independent probe (the
repo's own toolchain, with test code adapted from the reference change) decides the verdict.
No existing suite was modified; `large-v1` is a new registry entry (`plan.ts`, `types.ts`).

## Selected tasks

| Task | Repo (source LOC at parent) | Parent → change | Source files changed | Gross lines | Verifier command |
|---|---|---|---|---|---|
| large-zoekt-replacement-char | zoekt, Go (46,307) | a6b078d → e395e03 | index/bits.go, index/indexdata.go, index/matchiter.go | 53 | go test ./index/ -run TestLargeV1ReplacementCharacter |
| large-zoekt-bm25-regexp-terms | zoekt, Go (46,342) | e395e03 → f03e5eb | index/matchiter.go, index/matchtree.go | 46 | go test ./index/ -run TestSearchBM25CountsRegexpTermsSeparately |
| large-astgrep-outline-signature | ast-grep, Rust (39,697) | 6cf4957 → 9b4fa64 | crates/core/src/replacer/template.rs, crates/outline/src/extractor.rs | 144 | cargo test -p ast-grep-outline (js+ts outline rules) |
| large-astgrep-verify-snapshot-ids | ast-grep, Rust (42,212) | 2933140 → f32036f | crates/cli/src/utils/error_context.rs, crates/cli/src/verify.rs, crates/cli/src/verify/find_file.rs | 39 | cargo test -p ast-grep --test verify_test (2 named tests) |
| large-fastify-query-empty-body | fastify, JS (10,467) | c3051e5 → bc25b74 | lib/errors.js, lib/handle-request.js, types/errors.d.ts | 33 | probe injects QUERY requests via inject() |
| large-fastify-error-status-clamp | fastify, JS (10,564) | f736849 → 9e9f61a | lib/error-handler.js, lib/error-status.js | 14 | probe injects throwing handlers via inject() |

Full SHAs, per-task LOC and commands live in `change` metadata on each task
(`corpus/large-v1/tasks.ts`), so reports need no prose archaeology. The second zoekt task's
parent is the first task's change commit: the pins form a real chain. Every task was
dry-checked in scratch clones before registration: its tests fail at the parent and pass
with only the change's source files applied (RED/GREEN observed per task).

## How prompts were derived without leaking

Each prompt was written from the change's observable behaviour — what a user of the
repository would ask for — not from its diff or commit message. Concretely: no tool names
(a unit test asserts none of explore/search/read/edit/write/rewrite/bash/codemode/grep as
words), no file paths or basenames (asserted against every editable path), no commit SHAs.
Where the reference change defines an externally observable contract (exit code 8 and the
"Invalid snapshot ID" / "Snapshot IDs must be single file names" wording; the retired error
code; the 400–599 clamp), the prompt specifies that contract because a verifier may only
require what the prompt states (S16). Turn caps stay generous (32 turns / 20 min, the
scale-suite policy of not tightening caps to favour batching).

## Verifier design

Probes live in `corpus/probes/large-*.test.ts` (flat names, the convention every suite
uses) and run under the existing `verify.ts` machinery unchanged: protected-path comparison
first (`protectedPaths: ["."]` with the task's `editable` list exempted), then `node --test`.
Each probe additionally asserts its editable files differ from HEAD, then:

- **Go/Rust**: writes or appends its test code (adapted from the reference change's tests,
  using only helpers that existed at the parent) and runs the repo's own test command.
  Test code is applied only after the protected comparison, so a cell cannot pass by
  editing tests, and equivalent implementations pass — nothing binds to internal symbol
  names the prompt never gave. (Candidates whose upstream tests bound a newly invented
  internal signature or function were rejected for exactly this reason.)
- **JavaScript**: loads the repository's own module (`install: true`, dependencies installed
  once in the cache) and drives it through `inject()`, asserting status codes, payloads and
  preserved neighbouring behaviour (missing Content-Type, empty-JSON parser refusal,
  bodied QUERY, valid 4xx codes).

Dependencies are fetched once per cache clone (`go mod download` / `cargo fetch` /
`npm install` happen implicitly on first use and are then local); after that the suite is
deterministic offline. Known limit: `verify.ts` caps a whole probe at 180s, so a cold
ast-grep-cli build (~74s warm in scratch) is the slowest verifier step; a first-ever cold
build on a slow machine could exceed it and would read as a probe failure, not a pass.

## History isolation fix (S16) — shared materialisation change

Previously a materialised cell kept the cache clone's full `.git`, so `git show
<change-commit>` inside a cell handed the agent the reference solution. `materializeRepository`
(`benchmarks/agents/workspace.ts`) now runs `isolateHistoryAtPinnedCommit` on every copy:
removes all remotes, deletes every ref (branches/tags/remote-tracking), expires reflogs and
prunes unreachable objects, keeping the detached HEAD at the pinned commit and all of its
ancestors. HEAD's SHA, tree and `git status` are unchanged, so probes using `git show
HEAD:<file>`, planted-defect patches (`git apply`) and history tasks within the pinned
ancestry keep working; several suites (`repos`, `arch`, `hard`, `workflow`/`tooling` via
shared repo tasks) materialise through this path and are affected only by losing
post-pin objects, which no committed probe or gold referenced. A new test in
`workspace-repo.test.ts` proves `git show`/`git cat-file` of a child commit fail inside a
cell while the parent history and a clean status survive. Suites sharing the path were
re-run: workspace-repo 4 pass / 2 fail (the same two pre-existing environmental failures
as on the base — nested `.codegraph` tracking — unchanged), plan/non-vacuity/repos-suite/
arch-suite/tooling-suite green. One collateral: `suite.test.ts` asserts the exact sorted
suite list; registering `large-v1` needs `"large-v1"` added there (one line, outside this
task's edit surfaces — flagged for the parent).

## What could not be included, and why

- **vitest** (named candidate): needs a pnpm-workspace install plus a full build before
  any test runs; no `node_modules` exists locally and it is not offline-feasible per cell.
- **nest**: jest/ts-jest tests need devDependencies, which the cache installer
  (`npm install --omit=dev`) deliberately excludes; the probe could not run its tests.
- **ripgrep**: 2,000 commits scanned — no qualifying ≥2-source-file behavioural commit
  with tests besides edition/rustfmt bulk runs. **clap, cobra, gin**: not cloned in
  `~/dev/upstream` (the brief's inspected set differs from the directory's contents).
- **typescript-go**: qualifying commits are compiler-baseline changes; verification is
  heavy and bound to baseline files rather than behaviour.
- **Python (pytest/flask)**: `python3 -m pytest` → "No module named pytest" locally;
  excluded per the brief's offline-runner condition.

## Dry run (spend 0)

`node benchmarks/agents/runner.ts --dry-run --suite large-v1 --arms A,S,L1S,LPR --model
opencode-go/deepseek-v4.1-flash --thinking high --repetitions 1` →
**"Large-v1 plan …: 6 tasks x 4 arms = 24 cells"** (default plan without `--arms` is
6 x 2 = 12). `npm run typecheck` passes; `large-v1.test.ts` (4 tests) and the new
workspace isolation test pass. No paid cells were run.
