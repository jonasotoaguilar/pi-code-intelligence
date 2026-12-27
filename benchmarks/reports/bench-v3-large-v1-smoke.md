# bench-v3 `large-v1` smoke — 1 task × 2 arms after the probe fix (T27/T28, S66, S68)

Spec: `odd/tasks/context-engine-optimization.md` (read to `## Log`),
`bench-v3-large-v1-pilot.md` (recommendation and §6). Artefacts:
`/tmp/gpVhAK5X/gaswgzot/large-v1-smoke.LPbNN2/` (`cells/`, `aggregate.json`,
`report.json`, raw transcripts kept with `--keep-raw`).
Package commit under test: `e45e7224466cd1b40505cc8c7b5785a405e893bdf44f2512492f2da91c1b21dc`
(the `--tasks` filter diff, uncommitted, is part of what ran).

**Headline.** Both cells ran to completion inside the $0.20 cap (spent $0.0606).
Arm A **verified-pass** — the first verified success in the `large-v1` suite.
Arm LPR failed verification for exactly one reason, the retained protected-path
check (`protected path changed: index/matchtree.go`), while its behavioural
probe passed 2/2. In the pilot, this same task failed in all four arms on the
old "every reference file changed" gate despite the behavioural test passing;
that gate no longer rejects either cell. The one remaining failure is a real
scope violation the prompt forbids, not the probe defect.

## 1. The `--tasks` filter

`benchmarks/agents/runner.ts` now accepts `--tasks <id,id>` (comma-separated,
trimmed), parsed exactly like `--arms`. `benchmarks/agents/plan.ts` gained
`unknownTaskIds` / `selectTasksById`: validation runs against the suite's task
list before any plan is built (matrix mode included), an unknown id is refused
loudly with exit 2 naming the known ids, and selection preserves suite order so
counterbalancing does not depend on how the caller spelled the list. Because the
filter narrows the task list before `buildPlan`, the printed cell count, the
estimated attempts and the `--max-attempts` launch cap all follow the filtered
plan; a live run whose filtered plan exceeds its cap is refused by the existing
guard. No `--tasks` means the suite's full default task list, unchanged.

Tests (`tests/unit/benchmarks/agents/task-filter.test.ts`, 7 tests, RED first —
`unknown argument --tasks` before the change, all pass after):

- filter selects only the named task (dry run: 1 task × 2 arms = 2 cells,
  estimated attempts 2, no other large-v1 task listed);
- several comma-separated ids select exactly those tasks;
- an unknown id, alone or mixed with a known one, exits 2 naming the id;
- empty `--tasks` value refused;
- default without `--tasks` unchanged (6 tasks × 2 arms = 12 cells);
- a live filtered plan over `--max-attempts` refused ("needs 4 attempts").

## 2. Dependency cache warm-up (outside the repo tree; nothing committed)

Cache root `~/.cache/pi-code-intelligence/bench-repos/` (the runner's
`PI_BENCH_REPO_CACHE` default). Commands run once per pinned commit:

| Repo | Commits | Command | Outcome |
|---|---|---|---|
| zoekt | `a6b078d`, `e395e03` | `go mod download` | OK (exit 0, both) |
| ast-grep | `6cf4957`, `2933140` | clone via `ensureRepository`, then `cargo fetch` | clone OK; `cargo fetch` OK (both) |
| fastify | `c3051e5`, `f736849` | `npm install --omit=dev --no-audit --no-fund` (the `installDependencies` shape) | OK (47 packages, 25 s; second commit up to date) |

ast-grep was not in the cache before this smoke; it was cloned at the pinned
commits. No cache content is in the repository (`git status` shows only the
runner/plan edits, the new test and the new report, plus the pre-existing
untracked `skills/`).

## 3. Run configuration

One live invocation, no rerun:

```bash
PI_CI_PILOT_APPROVED=1 timeout 1500 node benchmarks/agents/runner.ts \
  --suite large-v1 --tasks large-zoekt-replacement-char \
  --arms A,LPR --repetitions 1 \
  --model opencode-go/deepseek-v4.1-flash --provider opencode-go \
  --thinking high --budget-usd 0.20 --max-attempts 2 \
  --approve-workspaces --keep-raw \
  --out /tmp/gpVhAK5X/gaswgzot/large-v1-smoke.LPbNN2
```

Dry run of the same shape printed `1 tasks x 2 arms = 2 cells` before the live
run. Runner stopped `completed`, exit 0: 2 cells, 1 verified. Task limits are
the suite's 32 turns / 20 min; neither cell approached them.

## 4. Per-cell outcome

| Cell | Outcome | Turns | Input | Output | In+Out | CacheRead | CacheWrite | Hit rate | Cost USD | Wall s |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| replacement-char / A | verified-pass | 16 | 58,365 | 23,689 | 82,054 | 628,992 | 0 | 0.915 | 0.0249 | 182.9 |
| replacement-char / LPR | verified-fail | 22 | 91,094 | 30,672 | 121,766 | 1,232,384 | 0 | 0.931 | 0.0358 | 237.4 |

Cost source is provider-billed (`session-total`); usage source `session-stats`.
Total smoke spend $0.0606 of the $0.20 cap. Probe wall time inside verification:
≈2.7 s (A) and ≈2.6 s (LPR) — the warmed Go cache keeps the probe far inside
the 180 s cap, as in the pilot.

Verifier, exactly as recorded:

- **A — verified-pass**, probe exit 0, failures `[]`. TAP: `ok 1 - at least one
  editable file changed`; `ok 2 - U+FFFD matches invalid UTF-8 in content and
  file names, in both case modes` (2 pass / 0 fail).
- **LPR — verified-fail**, probe exit 0, failures
  `["protected path changed: index/matchtree.go"]`. The same TAP passes 2/2;
  the cell fails only on the protected-path comparison, which §6 of the pilot
  report deliberately kept. LPR's edit outside the editable list is a genuine
  prompt violation ("Do not change any file outside the ones this behaviour
  requires"), so this failure is signal, not probe noise.

| Cell | Search calls | Discovery calls (all bash) | Backend calls | Tool calls | Pre-mutation calls | Time to first mutation | Pre-mutation tokens (incl. cache)* | Tests after edit |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 0 | 24 | 0 | 29 bash | 26 | 150.0 s | 560,817 | 5 (all filtered) |
| LPR | 0 | 34 | 0 | 44 bash | 38 | 188.6 s | 849,346 | 8 (all filtered) |

\* Pre-mutation usage is message-usage/catalog-estimate (includes cacheRead);
its cost estimate: A $0.0219, LPR $0.0305. Neither cell used `search`, `read`,
`edit` or nested CodeMode at all — both arms again discovered exclusively
through bash, so this smoke still cannot separate A from LPR on mechanism.

## 5. Test commands run for the filter change (after the edit)

- `node --test tests/unit/benchmarks/agents/task-filter.test.ts` — 7/7 pass.
- `node --test tests/unit/benchmarks/agents/runner.test.ts tests/unit/benchmarks/agents/plan.test.ts tests/unit/benchmarks/agents/task-filter.test.ts`
  — 56/56 pass (preserve: existing runner/plan behaviour unchanged).
- `npx tsc --noEmit` — exit 0.

## 6. Verdict

**Yes — the verifier now accepts an equivalent solution in a live cell.** Arm A
is a verified-pass under the §6 gate (`changed.length >= 1` plus the unchanged
behavioural test and protected-path check). The pilot's A cell on this task
passed the identical behavioural test and failed only the old all-files gate;
the only change since is the gate. That is direct live evidence that the probe
defect which produced 6/6 pilot failures is fixed, and LPR shows the retained
protected-path check still bites exactly where it should.

What a funded 6-task × 3-arm × 3-rep confirmation (54 cells, S66 C5) would cost
at this smoke's per-cell price, with caches warm:

| Basis | Per cell | 54 cells |
|---|---:|---:|
| Mean billed (n=2 smoke) | $0.0303 | **$1.64** |
| Max billed (runner forecast basis) | $0.0358 | **$1.93** |
| Input+output tokens (mean) | 101,910 | 5.50M |
| CacheRead tokens (mean) | 930,688 | 50.3M |
| Wall (mean, zoekt pace) | 210 s | ≈3.2 h sequential |

The runner's predictive stop needs the budget to exceed roughly max × remaining
until observed costs revise it, so funding should be **≳$1.95** for a 54-cell
wave to start every cell (the $0.168-vs-$0.80 lesson from the pilot). Caveats:
both smoke cells are zoekt/Go — the cheapest verifier shape. ast-grep and
fastify dependency caches are now warm (cargo fetch / npm install above), so
their probes should also stay in seconds, but their cell *model* costs are
unmeasured; treat $1.64–$1.93 as a floor, not a quote for the full suite.
Under S68 this smoke (n=1 task, 1 rep) decides nothing between arms: A 1/1 vs
LPR 0/1 is a probe-validation result, not an arm comparison.
