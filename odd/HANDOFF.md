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
- Branch is 15 commits (972 authored changed lines) ahead of `origin/main`; published as three
  stacked PRs to `main` (#96, #97, #99) at commit boundaries `4e946de` and `e6ced61`.
- Latest gates: `npm test` 2893/2893 pass (302 suites), `npx tsc --noEmit` exit 0,
  `npm run check:boundaries` 494 files / 0 violations.
- Feature doc and mirror: `odd/tasks/base-evidence-sufficiency.md` (S1–S4, T1–T9 done, L1–L16);
  Engram `odd/base-evidence-sufficiency/tasks`.

## Completed on this branch

- Evidence-checkpoint offline replay (`121ca37`) — benchmark instrument only.
- Retrieval/intent fixes (`9652e1d`, `d887e75`, `97a1992`): multiline prose no longer literal
  search, path-first ranking with bounded explicit-path widening (up to five), single-line
  prose with backticks/paths classified as natural language where it is not a literal
  request/config/diagnostic. Pinned Express query finds 3/3 anchors in 536 B.
- Stale-index rebuild (`12f5750`, fixed in `768e8e7`): `reindexRecommended=true` makes an index
  unusable; rebuild moves DB/WAL/SHM aside (`renameSync`, mid-move rollback), runs
  `codegraph index -q`, restores byte-identical on failure (`reindex-failed:<reason>`), discards
  backup on success (rebuilt index answers without the `reindex-recommended` limit), refuses
  while `rebuildInProgress`, invalidates request-local snapshots, both explicit and automatic
  sync use it. Independently verified twice (`Spec: T7`, `Risk: item 1`): round 1 found 3
  discrepancies, round 2 confirmed all met and all data-safety probes byte-identical.
- Paid A-vs-I architecture run (`benchmarks/reports/native-interception-arch.md`): I delivered
  275 augmentation blocks, both arms 8/8, wall time significantly worse (+44,946 ms per cell),
  turns/tokens/cost CIs crossed zero. Verdict: reject I as default.
- General evidence-sufficiency strategy rejected (`docs/STUDIES.md` §10, commit `83e54b8`):
  checkpoint replay stays benchmark-only; no production sufficiency guard.
- Paid A-vs-C-vs-R architecture run (`benchmarks/reports/retrieval-explore-arch.md`,
  `docs/BENCHMARKS.md` §8.12): 24 cells, 24/24 verified, run dir
  `/tmp/gpvYJ5YP/tmp.sSQrYhCZ4k/pilot`, commit `ffed871`. All arms 8/8.
  `A`: 44 turns, 259,977 ms, 693,833 tokens, $0.036259. `C`: 52 turns, 267,631 ms, 819,329
  tokens, $0.035290. `R`: 46 turns, 263,007 ms, 623,130 tokens, $0.033859. Paired C−A turns +1.0
  CI [0.125, 2]; R−A neutral. `explore` called 0 times and `backendCalls: 0` in every cell, so
  the retrieval path was never exercised. Verdict: keep `explore` off by default.

## Key decisions and limits

- Pi native first; no harness-specific prefetch/role/explorer defaults. Keep CodeGraph as engine.
- Do not block native `read`/`grep` or invent stale history visibility; visibility registry proves
  delivered bytes, not sufficiency.
- Tests are synthetic/pinned unless a paid run is named; do not generalize one model/suite result.
- Paid runs must go through `fish -lc ...` in this environment: `OPENCODE_API_KEY` is a fish
  universal exported variable and the Pi process environment does not contain it; the runner's
  isolated agent dir has no auth file and forwards the parent environment.
- Benchmark `--out` must live under Node's real `TMPDIR` (`/tmp/gpvYJ5YP` here).
- Known unavailable/blocked: Python/Java real-repo coverage; directed session correction-window
  probe (sensitive-path policy).

## Evidence locations

- Paid A-vs-C-vs-R raw: `/tmp/gpvYJ5YP/tmp.sSQrYhCZ4k/pilot/` (`report.json`, `aggregate.json`,
  `attempts.json`, `cells/*.raw.jsonl`).
- First failed paid attempt (no API key, 1 zero-turn cell): `/tmp/gpvYJ5YP/tmp.qlJr8IojRi/pilot`.
- Paid A-vs-I raw: `/tmp/gp974yJv/tmp.5ORof4vN5Q/run` (may disappear if `/tmp` is cleaned;
  summary committed in `benchmarks/reports/native-interception-arch.md`).
- Gate logs: `/tmp/pi-ci-t7-fix-{test,tsc,bound}.log` (temporary).
- Upstream read-only references: `~/dev/upstream/` and `~/dev/projects/odd-worktree`; do not modify.

## Pending / next steps

1. Delivery: three stacked PRs to `main` — #96 `feat/base-evidence-retrieval` (base `main`),
   #97 `feat/bench-interception-rebuild` (base `feat/base-evidence-retrieval`), #99
   `feat/evidence-sufficiency-close-v2` (base `feat/bench-interception-rebuild`). PR #98 was
   closed because its head branch could not be updated in place after the S2 test fix; #99 carries
   the same S3 content on the updated S2 tip. Merge remains the owner's decision.
2. Model-level evidence for the T4–T6 retrieval fixes is still missing: this run never invoked
   `explore` or reached `retrieveExploration`, and the architecture suite is at ceiling. Any
   future test would need tasks/prompts that actually exercise the retrieval path.
3. Advisory from T7 verification (not a defect): committed tests cover move-aside-on-success
   and failure restore, but mid-move rollback and timeout/cancel/spawn rebuild restore were only
   verified by independent probes.
4. Optional later track: Gentle Shell-specific prefetch/role/explorer improvements, kept opt-in;
   not global defaults.

## Resume commands

```bash
cd /home/sv-home/dev/projects/pi-code-intelligence
git status --short
git log --oneline -14
npm test
npx tsc --noEmit
npm run check:boundaries
```
