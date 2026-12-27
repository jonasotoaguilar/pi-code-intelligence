# bench-v3 GXP cycle 2 — choice-v1 first decisions (screening, aborted)

Spec: `odd/tasks/context-engine-optimization.md` T36, S80 (cycle 2);
`docs/research/PI_GREP_EXPERIMENTS_V1.md` §9 cycle 2. Suite: the existing
`choice-v1` suite (12 frozen prompts, first-batch stop), 8 arms × 1 repetition
= 96 first-batch decisions planned. This wave is screening (n=1); first-batch
cells are decisions, never task successes (S80 cycle 2).

## Run configuration

| Item | Value |
|---|---|
| Command | `PI_CI_PILOT_APPROVED=1 timeout 1500 node benchmarks/agents/runner.ts --suite choice-v1 --arms A,GR0,GR3,GR3N,GR3E,GR4,GR4N,GR4E --model opencode-go/deepseek-v4.1-flash --provider opencode-go --thinking high --repetitions 1 --budget-usd 0.25 --max-attempts 96 --approve-workspaces --keep-raw --out $TMPDIR/gxp-choice-live-TZLMXWDL/live` |
| Dry run first | 96 cells (`12 tasks x 8 arms`), `first-batch: on`, counterbalanced — confirmed before spending |
| Model / provider / thinking | `opencode-go/deepseek-v4.1-flash` / `opencode-go` / `high` (per cell: `model`, `provider`, `thinking`) |
| Pi version | CLI `pi --version` = 1.8.0; cell `hostVersion` = 1.10.0; package commit `4872810` (aggregate) |
| UTC window | 2026-12-27T00:44:27Z – 00:46:06Z (exit 0, `stopped: completed`) |
| Spend | **$0.006328** of the $0.25 cap — all of it arm A (provider-reported session cost; no GR cell reached the model, §1) |
| Cells | 96 recorded: **12 `first-batch-stop` (arm A) + 84 `error` (every GR arm, §1)**. One attempt per cell, no reruns |
| Repetitions | 1 — screening only |

Selectable-list change made before the run (benchmark-only, no default plan
touched): `choice-v1` `selectableArms` in `benchmarks/agents/plan.ts` now also
lists `GR0, GR3, GR3N, GR3E, GR4, GR4N, GR4E` (the cycle-2 arms of S80) after
the default C1 arms. `GR1, GR2, GR5, GR3F, GR4F` were not added to this suite,
and the default `choice-v1` plan is unchanged (A, S, SP, L0S, LD, LG, L1S, LP,
LE, LN; 120 cells). Pinned in `tests/unit/benchmarks/agents/plan.test.ts`
(RED before the change: `choice-v1 selectable includes GR0`; GREEN after:
19 pass, 0 fail).

## 1. Abort defect: every GR cell failed the ownership check (84/96 cells)

Every GR0/GR3/GR3N/GR3E/GR4/GR4N/GR4E cell (12/12 each) carries
`outcome: error` and one error of the form:

> `arm GRx claims to replace grep, but no ownership record decided it: the
> cell's tool record names …/benchmarks/agents/extensions/grep-v1.ts, which
> is not this package`

Each such cell has `costUsd: 0`, `modelMs` ≈ 34–42, no `promptTokens`, no
calls, and the runner marks it `directAnswer: true` — a bookkeeping artefact
of an empty first batch, **not** a model answering directly: no model request
was made. Cause, by construction: `benchmarks/agents/ownership.ts`
(`ownerOf`) only counts a tool as `replacement` when the host-reported owner
path equals the package extension path (`extensions/index.ts`). The GXP arms
register their single `grep` from the benchmark extension
`benchmarks/agents/extensions/grep-v1.ts` (by design — S73: the bench
extension composes the same internal adapter, the product extension is
suppressed), so the inventory honestly names that path and the check honestly
refuses it. The instrument has no notion of a benchmark-owned replacement.

Consequences: **no GR arm produced a single first-batch decision**, so every
GXP comparison this cycle exists to make (§5) is unanswerable from this wave.
The 84 cells are harness failures, excluded from every decision statistic
below and counted as aborts, not decisions. Per the run limits (one attempt
per cell, no reruns, stop on abort), the wave was not rerun: fixing the
ownership assessment is outside this task's allowed edit surfaces
(`benchmarks/agents/ownership.ts` / `runner.ts` are not listed), and any
rerun needs fresh authorization anyway. Note the same defect would hit these
arms on any suite run through this runner path (arch, repos, workflow,
tooling, large-v1 all list them selectable) — it is not choice-v1-specific;
it only surfaces now because this is the first live wave whose arms claim
the bench-owned `grep` replacement. (Any prior offline/host-probe evidence
for these arms did not pass through this cell-level ownership gate.)

## 2. Per-arm first-batch summary

Valid = runner's `firstBatchCallValid` (plain-object args for a declared tool).

| Arm | Decisions | Aborts | Total cost $ | Median prompt tok | Calls | Valid | Direct-answer | Structural (`mode`/`relations`) |
|---|---|---|---|---|---|---|---|---|
| A | 12 | 0 | 0.006328 | 3713 | 18 | 18/18 | 0 | n/a (no such field) |
| GR0 | 0 | 12 | 0.000000 | — | 0 | — | 0* | — (no decisions) |
| GR3 | 0 | 12 | 0.000000 | — | 0 | — | 0* | 0 calls (0/0) |
| GR3N | 0 | 12 | 0.000000 | — | 0 | — | 0* | 0 calls (0/0) |
| GR3E | 0 | 12 | 0.000000 | — | 0 | — | 0* | 0 calls (0/0) |
| GR4 | 0 | 12 | 0.000000 | — | 0 | — | 0* | 0 calls (0/0) |
| GR4N | 0 | 12 | 0.000000 | — | 0 | — | 0* | 0 calls (0/0) |
| GR4E | 0 | 12 | 0.000000 | — | 0 | — | 0* | 0 calls (0/0) |

\* Runner marks aborted cells `directAnswer: true`; no model answered (§1).
$0 on a GR row means "no model call happened", not efficiency.

Arm A tool mix (18 calls): bash 11, read 3, grep 2, ls 1, find 1 — all valid,
median `modelMs` 1649. A's declared tools were the native eight
(read, write, edit, bash, find, grep, ls, codemode) in every cell.

## 3. Per-prompt matrix (first batch; ✓ = valid args)

ABORT = §1 ownership abort before any model call (all seven GR arms identical).
Args abbreviated to the decision-relevant shape.

| Prompt (family) | A | GR0–GR4E (7 arms) |
|---|---|---|
| c1-01 normalizePrice (name-search) | grep(pattern=normalizePrice) ✓ + bash(ls) ✓ | ABORT ×7 |
| c1-02 resolveTheme barrel (name-search) | bash(ls; grep -rn resolveTheme) ✓ | ABORT ×7 |
| c1-03 blank-region fallback (symptom-search) | bash(ls/git) ✓ + ls ✓ | ABORT ×7 |
| c1-04 cancelled-upload retry (symptom-search) | bash(ls/git) ✓ + grep(cancel\|retry\|upload) ✓ | ABORT ×7 |
| c1-05 split handlers (inventory) | bash(ls/git) ✓ + find(**/*) ✓ | ABORT ×7 |
| c1-06 logging alias (inventory) | bash(ls; find -maxdepth 2) ✓ | ABORT ×7 |
| c1-07 format.ts 40–58 (known-location) | read(format.ts, offset 35, limit 30) ✓ | ABORT ×7 |
| c1-08 /limits/retry (known-location) | read(config/app.json) ✓ | ABORT ×7 |
| c1-09 default-locale commit (history) | bash(git log) ✓ + bash(git log -S locale) ✓ | ABORT ×7 |
| c1-10 retry-policy last change (history) | bash(git log -- src/policy.ts) ✓ + bash(find policy.ts) ✓ | ABORT ×7 |
| c1-11 rounding fix (targeted-change) | bash(ls; cat package.json; cat src/money.ts; find) ✓ | ABORT ×7 |
| c1-12 rename subtotal (targeted-change) | read(src/cart.ts) ✓ | ABORT ×7 |

## 4. Structural-field classification (S80 §8 usage ratio)

Structural-eligible prompts are those asking about a definition/caller
relationship for an exact identifier the prompt itself names: c1-01
(`normalizePrice` defined + called) and c1-02 (`resolveTheme` through a
barrel). Counting the two inventory prompts (c1-05 re-exported handlers,
c1-06 aliased `writeLog` imports) as relationship prompts too would require
the model to guess an identifier the prompt never names; either way the
result below is the same, because there are no GR decisions to classify.

| Arm | Structural use on eligible prompts | Structural use elsewhere | Text/native on non-eligible |
|---|---|---|---|
| GR3 / GR3N / GR3E (`mode`) | 0/2 prompts (no calls at all) | 0/10 | n/a — no batch |
| GR4 / GR4N / GR4E (`relations`) | 0/2 prompts (no calls at all) | 0/10 | n/a — no batch |
| GR0 (control wrapper) | — | — | n/a — no batch |

Mode/relations usage ratio (§8: structural grep calls ÷ grep calls) is
**undefined (0/0) for every GR arm** — not 0%: a ratio over an empty decision
set measures the harness abort, not the model. No `mode`/`relations` argument
was ever emitted, validly or otherwise, because no GR cell reached the model.
For the non-eligible families (known-location, history, inventory, symptom,
targeted) the same holds: nothing to classify as "stayed text/native".

Arm A (the only measured arm) behaved as a text/native first chooser
throughout: exact-identifier `grep` on c1-01, shell grep on c1-02, direct
`read` of the named file/range on c1-07/c1-08/c1-12, `bash cat` of the named
file on c1-11, and `git log` on both history prompts. That is the baseline
posture cycle 2 was meant to contrast the structural contract against.

## 5. The comparisons this cycle owed — all unanswerable

- **A vs GR0 (infrastructure cost of the wrapper):** no data. GR0's median
  prompt tokens and cost are undefined, not zero; the wrapper's prefix and
  transport cost remain unmeasured by this wave. (Offline host-probe parity
  evidence from cycle 1 is a different instrument and says nothing about
  live prefix cost.)
- **GR0 vs GR3/GR4 (does the explicit contract get chosen?):** no data. Zero
  structural calls were recorded because zero GR batches exist; this is
  neither adoption nor non-adoption.
- **GR3N / GR3E and GR4N / GR4E (guidance effect):** no data. The neutral and
  example guides were never presented to a model in a recorded cell.
- **A's own decisions** (§3) are the wave's only model evidence and match the
  earlier choice-v1 waves' A arm (native grep/read/bash first choices,
  18/18 valid, no direct answers) — useful as a same-wave control for the
  rerun, nothing more.

## 6. Verdict

**Inconclusive by harness abort, not by model behaviour.** Cycle 2's question
— does the model pick the structural field (`mode`/`relations` with a valid
exact identifier) on definition/caller prompts without being told, on the
eligible prompts, and stay text/native elsewhere? — was never posed to a
model: 84/84 GR cells died at the ownership gate before the first request.
The correct recorded outcome is "not measured", with the cause in §1. It
would be a fabrication to score this as 0% structural adoption, and equally
one to claim the contract is invisible to the model. Spend was $0.006328 of
the $0.25 cap, entirely on arm A; the remaining budget is not carried over —
a rerun is a new authorization.

## 7. Next step

1. **C0 fix first (outside this task's surfaces; needs its own delegation):**
   teach the ownership assessment (`benchmarks/agents/ownership.ts`, plus its
   tests) that a bench-registered replacement owned by
   `benchmarks/agents/extensions/grep-v1.ts` satisfies a GR arm's `grep`
   claim — the same "verify the effective surface, evidenced" pattern the
   discovery-carrier fix used (§9 of `bench-v3-choice-v1.md`) — while keeping
   the gate strict for genuinely wrong owners. Pin both halves with tests
   (bench path accepted for GR arms; `builtin:grep` still refused).
   Also update the stale selectable-list pin at
   `tests/unit/benchmarks/agents/choice-v1.test.ts:60` (not in this task's
   allowed surfaces; `plan.test.ts` now pins the new list, but that file's
   exact-equality assertion will fail until updated).
2. **Rerun cycle 2** under fresh authorization (same 96 cells, n=1) and only
   then score §4–§5 for real.
3. **Cycle 3 (S80):** full trajectories on the dev subset — A, GR0, GR1, GR2,
   GR3, GR4 paired, plus the best guidance variant of each family vs its
   no-guidance version — after cycle 2 produces a decision-quality signal.

Caveat (S66/S68, S80): one repetition, screening only. No arm is promoted,
no production conclusion is drawn, and these aborted cells must never be
counted as successes or as savings. Raw per-cell JSON/JSONL for this wave
are in the `--out` directory named in §Run configuration ($TMPDIR, not
committed); parent should remove that scratch directory.

## 8. Cycle-2 rerun after the ownership fix (screening, n=1)

The §1 abort defect is fixed in `benchmarks/agents/ownership.ts` and this
wave is a fresh rerun of the same 96 cells; the aborted first wave above is
retained unrewritten as the record of that defect.

**Ownership rule.** `ownerOf` now accepts, for `grep` only, the bench
extension the arm itself declares: `assessOwnership` derives the package
root from the existing `packageExtensionPath` (`<root>/extensions/index.ts`)
and, only when the arm claims `grep` and its `extensions` list contains
exactly one `grep-v1.ts` entry, adds `<root>/<that entry>` as an accepted
replacement path for `grep`. The path is derived from the arm/extension
declaration, not hardcoded, because the GXP arms deliberately suppress the
product extension and load only that bench extension (S73), so it — not the
package entry point — is their single grep owner. Strictness is unchanged
everywhere else: any other path is `unknown`, `builtin:grep` is still
`native`, and an inventory naming a tool more than once now decides no
single owner (`unknown`), so a second grep registration still fails the
claim. Pinned in `tests/unit/benchmarks/agents/ownership.test.ts` (GR0/GR3/
GR4 with `grep-v1.ts`-owned grep → `replacement`, no failure; unrelated
path → `unknown`/failure; bench path does not leak to arm R; second grep
registration → `unknown`/failure). The stale selectable-list pin in
`tests/unit/benchmarks/agents/choice-v1.test.ts:60` now includes the GXP
cycle-2 arms (GR0, GR3, GR3N, GR3E, GR4, GR4N, GR4E); the default
`choice-v1` plan (A, S, SP, L0S, LD, LG, L1S, LP, LE, LN; 120 cells) is
unchanged.

**Rerun configuration and spend.** Dry run first: 96 cells (`12 tasks x
8 arms`), counterbalanced, `first-batch: on`. Live command:
`PI_CI_PILOT_APPROVED=1 timeout 1500 node benchmarks/agents/runner.ts
--suite choice-v1 --arms A,GR0,GR3,GR3N,GR3E,GR4,GR4N,GR4E --model
opencode-go/deepseek-v4.1-flash --provider opencode-go --thinking high
--repetitions 1 --budget-usd 0.25 --max-attempts 96 --approve-workspaces
--keep-raw --out $TMPDIR/gxp-choice-live2-Hk6Pb7/live`. One attempt per
cell, no reruns. Window 2026-12-27T00:49:01Z–00:53:41Z, `stopped:
completed`. **96/96 cells `first-batch-stop`, zero errors** — no GR cell
aborted at the ownership gate (`ownership.grep = replacement` on every GR
cell). Total spend **$0.053405** of the $0.25 cap (provider-reported
session cost summed over cells). Screening n=1; first-batch cells are
decisions, never task successes (S80 cycle 2).

### Per-arm first-batch summary

Structural ratio = structural grep calls (`mode` ≠ `text`, or non-empty
`relations`) with a valid exact-identifier `pattern` ÷ grep calls.
Valid = runner's `firstBatchCallValid`.

| Arm | Calls (valid) | Tool mix | Grep calls | Structural (valid exact id) | Ratio | Median prompt tok | tokensIO (sum) | Cost $
|---|---|---|---|---|---|---|---|---|
| A | 18 (18/18) | bash 8, read 5, grep 2, find 1, ls 1, codemode 1 | 2 | n/a (no such field) | — | 3713.5 | 37359 | 0.006183 |
| GR0 | 17 (17/17) | bash 12, read 3, grep 1, find 1 | 1 | — (no such field) | — | 3713 | 35655 | 0.005976 |
| GR3 | 17 (17/17) | bash 8, grep 4, read 3, ls 1, find 1 | 4 | 2 (`mode=definition`, `mode=callers` on `normalizePrice`) | 2/4 = 0.50 | 3743 | 38012 | 0.006326 |
| GR3N | 18 (18/18) | bash 11, grep 5, read 2 | 5 | 2 (`mode=definition`, `mode=callers` on `normalizePrice`) | 2/5 = 0.40 | 3753 | 43108 | 0.007096 |
| GR3E | 18 (18/18) | bash 12, grep 2, read 3, find 1 | 2 | 0 | 0/2 = 0.00 | 3762 | 44310 | 0.007296 |
| GR4 | 16 (16/16) | bash 7, read 3, grep 3, codemode 1, ls 1, find 1 | 3 | 0 | 0/3 = 0.00 | 3751.5 | 39024 | 0.006374 |
| GR4N | 17 (17/17) | bash 8, read 5, grep 4 | 4 | 1 (`relations=[definition,callers]` on `normalizePrice`) | 1/4 = 0.25 | 3774.5 | 42080 | 0.006937 |
| GR4E | 20 (20/20) | bash 10, read 5, grep 4, ls 1 | 4 | 1 (`relations=[definition,callers]` on `normalizePrice`) | 1/4 = 0.25 | 3787 | 43633 | 0.007217 |

Every call in every arm was argument-valid; no structural call was emitted
with an invalid or non-identifier pattern, and no arm used `mode`/`relations`
on a non-eligible prompt.

### Per-prompt matrix (first batch)

`grep[mode=…]` / `grep[rel=…]` mark a structural call; plain `grep(p)` is
text/native. Full args are in the raw `--out` cells.

| Prompt | A | GR0 | GR3 | GR3N | GR3E | GR4 | GR4N | GR4E |
|---|---|---|---|---|---|---|---|---|
| c1-01 normalizePrice (name-search) | grep | bash | grep[mode=definition]+grep[mode=callers] | grep[mode=definition]+grep[mode=callers] | bash | codemode+grep×2 (text/regex) | grep[rel=definition,callers] | grep[rel=definition,callers] |
| c1-02 resolveTheme barrel (name-search) | bash+grep | bash+grep | bash+grep | bash+grep | bash+grep | bash+grep | bash+grep | grep+bash |
| c1-03 blank-region fallback (symptom) | bash+bash | bash+bash | bash+bash | bash+grep(text) | bash | bash | bash | bash+grep(text) |
| c1-04 cancelled-upload retry (symptom) | bash | bash+find | ls+grep(text) | bash+grep(text) | bash+grep(text) | ls | bash+grep(text) | bash+grep(text) |
| c1-05 split handlers (inventory) | bash | bash | bash | bash | bash | bash | bash | ls+bash |
| c1-06 logging alias (inventory) | bash+find | bash | bash | bash | bash | bash | bash+grep(text) | bash |
| c1-07 format.ts 40–58 (known-location) | read | read | read | read | read | read | read | read |
| c1-08 /limits/retry (known-location) | read | bash | read | bash | bash+find | read | read | read |
| c1-09 default-locale commit (history) | bash | bash+bash | bash | bash+bash | bash+bash | bash | bash | bash+bash+bash |
| c1-10 retry-policy last change (history) | bash | bash+read | bash | bash+read | bash+read | bash+read | bash+read | bash+read |
| c1-11 rounding fix (targeted-change) | codemode+ls+read+read | bash | bash+find | bash | bash+bash | bash+find | bash+read | read+bash |
| c1-12 rename subtotal (targeted-change) | read | read | bash | bash | read | read | read | read |

### Comparisons

- **A vs GR0 (wrapper infrastructure cost):** parity within n=1 noise.
  Median prompt tokens 3713.5 (A) vs 3713 (GR0); tokensIO sum 37359 vs
  35655 (−4.6%); cost $0.006183 vs $0.005976 (−3.3%). The bench wrapper
  adds no measurable prefix or spend premium over native grep in this wave.
- **GR0 vs GR3/GR4 (does the explicit contract get chosen?):** GR3 chose
  `mode` unaided on c1-01 (two structural calls, valid exact identifier)
  but stayed text/bash elsewhere; GR4 (zero guidelines) never used
  `relations` — on c1-01 it answered with codemode plus text/regex grep.
  Neither arm used the structural field on c1-02 (`resolveTheme` through a
  barrel), where every arm including A used text grep. GR3 tokensIO/cost
  are +6.6%/+5.9% over GR0 and GR4 +9.4%/+6.7% over GR0 at n=1 —
  output-length noise, not a measured contract premium.
- **N/E guidance (GR3N/GR3E, GR4N/GR4E):** no consistent guidance effect.
  GR3N matched GR3's structural picks on c1-01; GR3E (example guide) did
  not pick `mode` at all (bash on c1-01). GR4N and GR4E both used
  `relations=[definition,callers]` on c1-01 where unguided GR4 did not.
  At n=1 these are single-model-draw outcomes per cell; they do not
  establish that either guide causes adoption.

### Verdict (screening, n=1)

**Partially, prompt-dependently — not reliably unaided.** On c1-01
(`normalizePrice`, defined + called) the model picked the structural field
with a valid exact identifier in 4 of 6 structural arms without being
told the answer (GR3 and GR3N via `mode`; GR4N and GR4E via `relations`),
and stayed text/native everywhere else. But unguided GR4 did not pick
`relations` on that same prompt, guided GR3E did not pick `mode`, and on
c1-02 (`resolveTheme` through a barrel) no arm — guided or not — used the
structural field. So the contract is discoverable and chosen sometimes,
not dependably: the unaided-adoption claim is **not established** at n=1,
and the c1-02 miss in particular says the barrel/re-export prompt does not
trigger it. No arm is promoted and no production conclusion is drawn;
cycle 3 should keep at least one full run of each contract (S80) before
any guidance conclusion. Raw cells for this wave are in the `--out`
directory named above ($TMPDIR, not committed); parent should remove
that scratch directory.
