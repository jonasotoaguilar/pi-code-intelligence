# Work handoff — pi-code-intelligence

Last updated: 2026-12-18. Branch: `feat/base-evidence-sufficiency` (local, not pushed or merged),
based on `origin/main` at `5f1eb80` (PR #95 merged).

## Objective

Improve `pi-code-intelligence` with evidence: better agent outcomes, fewer turns, lower cost and
lower real wall time than base Pi. Keep native Pi tools first; `explore`, `recall`, `autoTest` and
prompt features remain optional/off by default. Separately distinguish provider, deterministic
retrieval and model-agent evidence; never claim agent improvement from a fixture-only check.

## Current state

- Working tree should be clean on `feat/base-evidence-sufficiency`.
- Branch commits (newest first):
  - docs/ledger commit after `12f5750` (this handoff, stale-index docs, paid A-vs-I report, arm-I
    test expectation fix).
  - `12f5750` `fix(provider): rebuild stale extraction indexes with rollback`
  - `8b3a9e5` `test(bench): make native interception observable with a prepared index`
  - `4e946de` `docs(odd): record single-line intent fix and assessment notes`
  - `97a1992` `fix(intent): treat single-line implementation prose as natural language`
  - `c339cfd` `docs(odd): record explicit path lookup result`
  - `d887e75` `fix(retrieval): include explicitly named files in explore budget`
  - `aa420e5` `docs(odd): record base evidence trials and multiline fix`
  - `9652e1d` `fix(intent): keep multiline prose out of literal search`
  - `121ca37` `test(bench): replay evidence checkpoints on historical tasks`
- Latest gates: `npm test` 2889/2889 pass (302 suites), `npx tsc --noEmit` exit 0,
  `npm run check:boundaries` 494 files/0 violations. Explore-host integration previously 9/9.
- Feature doc and mirror: `odd/tasks/base-evidence-sufficiency.md` (S1–S4, T1–T8 done, T9 pending,
  L1–L12); Engram `odd/base-evidence-sufficiency/tasks` (id 10111).

## Completed and merged before this branch

- PRs #91–#94 merged: original tool surface, benchmark instrument, mechanism cycles (runs 19–30),
  failure annotation, auto-test module and follow-ups. Defaults:
  `integration.mode:"augmented"`, `features.explore:false`, `recall:false`, `autoTest:false`,
  `noRerunGuidance:false`, `prompts.enabled:false`.
- PR #95 merged to main (`5f1eb80`), from `feat/worktree-codegraph`:
  - T1 central per-worktree CodeGraph store/locks/binding/GC (`lib/workspace/codegraph-store.ts`,
    commits `6d47767`, `b391d15`).
  - T2 running-CLI version gate (`MIN_CODEGRAPH_VERSION=1.6.5`, preferred/tested 1.6.7,
    `lib/providers/codegraph-version.ts`, commit `29f5d6d`).
  - T3 request-local status reuse (`open→search→relationships→impact`), validated snapshot,
    binding/fingerprint rechecks, mutation epoch (commit `1313bdb`, measurement in
    `benchmarks/engine-probe/PROBE.md`: status 20→5, total 35→20, p50 roughly halved for 3 repos).
  - ADR 0005 (`docs/adrs/0005-codegraph-transport.md`): CLI primary; in-process worker deferred;
    daemon/MCP rejected for structured evidence.

## Completed on this branch

- Evidence-checkpoint offline replay (`121ca37`): proves redundant lookups can be avoided when
  supplied evidence is sufficient; does not improve retrieval of missing evidence or agent outcomes.
- Retrieval/intent fixes (`9652e1d`, `d887e75`, `97a1992`): multiline prose no longer sent to
  literal search; single-line prose with backticks/paths classified as natural language where it is
  not a literal request/config/diagnostic; explicit paths rank first and multi-file requests widen
  the lookup budget up to five explicit paths. Pinned Express query now finds 3/3 anchors in 536 B.
- Stale-index rebuild (`12f5750`): `reindexRecommended=true` makes an index unusable; rebuild
  backs up DB/WAL/SHM, runs `codegraph index -q`, restores on failure (`reindex-failed:<reason>`),
  discards backup after success (`reindex-recommended`), respects `rebuildInProgress`, and explicit
  plus automatic sync use it. Docs updated in README/ARCHITECTURE/TECHNICAL_SPEC.
- Paid A-vs-I architecture run (`benchmarks/reports/native-interception-arch.md`): I delivered 275
  augmentation blocks, both arms passed 8/8, but wall time was significantly worse (+44,946 ms per
  cell including index prep), turns/tokens/cost confidence intervals crossed zero. Verdict: reject I
  as default. Production interception defaults stay 2 candidates/2 s; benchmark arm uses 1/8 s and
  a prepared index only to make delivery observable.
- Tool description length investigation: native Pi descriptions are 127–326 B; ours keep them
  byte-for-byte, add at most 222 B across bash/find/ls lines under augmentation, and `explore` is
  785 B (924 B with content selector), snippet 122 B, guidelines 273 B, params 259 B. Prior research
  (`docs/STUDIES.md` §5) and runs show schema/names and task structure matter more than longer
  descriptions. No default text expansion adopted.

## Key decisions and limits

- Pi native first; no harness-specific prefetch/role/explorer defaults. Keep CodeGraph as engine;
  do not replace it.
- Do not copy the fork's warm/cache gate as adoption: it does not inject evidence into the model.
- Evidence sufficiency is not implemented as a general production strategy; checkpoint replay is an
  offline proof. Do not block `read` or invent stale history visibility.
- `doctor` declaration refinement requires a task-informed term and is not a generic parser.
- Hono lexical factory proof had a wrong witness (`NONCE` vs `secureHeaders`); stricter annotation
  missed two factories. No heuristic promoted.
- Real-session correction-window probe was blocked by sensitive-path policy; do not bypass or infer
  reread frequency.
- Tests are synthetic/pinned unless a paid run is named; do not generalize one model/suite result.
- Benchmark `--out` must live under Node's real `TMPDIR` (`/tmp/gp974yJv` in this environment).

## Evidence locations

- Paid run raw: `/tmp/gp974yJv/tmp.5ORof4vN5Q/run/` (may disappear if `/tmp` is cleaned; report
  summary is committed in `benchmarks/reports/native-interception-arch.md`).
- Logs: `/tmp/pi-ci-reindex-full-after-fix.log` (2889 pass), `/tmp/pi-ci-final-tsc.log`,
  `/tmp/pi-ci-final-boundaries.log`, plus earlier `/tmp/pi-ci-*.log` (temporary).
- Upstream read-only references: `~/dev/upstream/` and `~/dev/projects/odd-worktree`; do not modify.

## Pending / next steps

1. Decide whether to continue `feat/base-evidence-sufficiency`: complete T9 by comparing current
   retrieval fixes and optional `explore` against native Pi on pinned tasks with a model (paid
   authorization exists within caps), then push/open PR only when gates are green and review is
   ready. Branch is currently local and ahead of `origin/main`.
2. General evidence-sufficiency strategy beyond offline replay remains unimplemented; do not claim
   it until modeled and measured.
3. Re-run the real-model comparison for retrieval fixes (the A-vs-I run did not exercise `explore`
   or the new intent/path fixes).
4. Validate stale-index rebuild on a real worktree/copy with `reindexRecommended` and a failed
   rebuild path if not already covered beyond unit tests; independent verification of risk item 1
   (stored-data safety) is due before shipping the rebuild.
5. Optional later track: Gentle Shell-specific prefetch/role/explorer improvements, kept opt-in;
   not global defaults.
6. Known unavailable/blocked: Python/Java real-repo coverage in this environment; directed session
   correction-window probe blocked by sensitive-path policy.

## Resume commands

```bash
cd /home/sv-home/dev/projects/pi-code-intelligence
git status --short
git log --oneline -12
npm test
npx tsc --noEmit
npm run check:boundaries
```
