# Benchmark Design V3 — evaluation redesign (T6)

Status: design only. This document redesigns *how* we evaluate; it changes no
product code, no runner, and no existing corpus. It implements spec **S13, S14,
S15, S16 and S34** of `odd/tasks/context-engine-optimization.md` (T6). The next
tasks implement it in order: instrument fixes (§6), corpus/verifier authoring
(§3–§4), then experiments E01–E22 (§7). Governing rule (S32): **no product
optimization before the instruments that measure it are validated.**

Naming collision to avoid: the current `docs/BENCHMARKS.md:29-37` already uses
`L1`–`L5` for Infrastructure/Retrieval/Interface/Agent/Multi-agent. This design
uses the **S13 levels L0–L5** below. When V3 lands, rename the old labels
(they map: old L1→L0/L1, old L2→L1, old L3→L2, old L4→L3/L4, old L5→L4/L5) so
no document keeps two meanings for `L2`.

## 1. Reuse inventory — what already exists (do not rebuild)

| Asset | Reuse as | Evidence |
|---|---|---|
| `benchmarks/retrieval/` (`run.ts`, `gold.ts`, `metrics.ts`, `fixture.ts`) | L1 core: arms A/B/C, file+range P/R/MRR, token-budgeted recall, cold/warm strata, no-gold abstention | 25 gold queries `q01…q20,h01…h05` in `benchmarks/retrieval/gold.ts:54` |
| `benchmarks/cie/` (`compare.ts`) | L1 cross-engine: CIE vs bounded `rg` vs CodeGraph on temp copies | `benchmarks/cie/README.md:6`, `:8`, `:10` |
| `benchmarks/context/` (`run.ts`, `corpus.ts`, `tiers.ts`) | L1 offline `buildContext` slice, deterministic provider | `benchmarks/context/README.md:3` |
| `benchmarks/interface/` (`runner.ts`, `verify.ts`, `probe.ts`, `prompts.ts`, `variants.ts`) | L2 microbench (B02) + zero-cost declaration probe | `benchmarks/interface/README.md:33` |
| `benchmarks/agents/` (`runner.ts`, `plan.ts`, `report.ts`, `score.ts`) | L3/L4 live pilot; suite registry is data, not branches | `benchmarks/agents/plan.ts:63` |
| `benchmarks/replay/` (`run.ts`, `corpus.ts`) | L0/L2 offline replay of captured outputs, nothing re-executed | `benchmarks/replay/README.md:3` |
| `benchmarks/engine-probe/` (`probe.ts`) | L1 engine/parser build-vs-buy evidence | `benchmarks/engine-probe/PROBE.md:1` |
| `benchmarks/sessions/` (`analyze.ts`) | L4 field-trajectory mining (read-only, no prompts stored) | `benchmarks/sessions/README.md:3` |
| `benchmarks/autotest/` + `benchmarks/non-code/` | L3 verification-cost and non-code retrieval pilots | `benchmarks/agents/README.md:40` (suites table) |

Existing live suites (keep counts/recorded runs; add a new suite, never mutate
an old one — S12): `agents` 16 tasks, `non-code` 12, `repos` 13, `headroom` 4,
`scale` 6, plus `arch`, `hard`, `autotest`, `autotest-tdd`, `workflow`,
`tooling` (`benchmarks/agents/README.md:40-52`, registry
`benchmarks/agents/plan.ts:66`). Historical reports under
`benchmarks/reports/` are evidence, never baselines (S20).

## 2. Levels L0–L5 (S13)

Each level answers one question and may only claim that question. A variant
must pass its level's gate before the next level spends quota on it.

### L0 — Host/protocol (deterministic, offline, zero quota)

- **Purpose:** the harness itself is correct before any engine claim.
- **Measures:** RPC envelope/schema fidelity, variant-application proof at
  request level, worktree/session isolation, cleanup, permission denial,
  timeout/inactivity/turn-limit classification (`inactivity-timeout` ≠ failure).
- **Determinism:** fully deterministic; scripted provider only
  (`benchmarks/interface/probe.ts` pattern, `benchmarks/replay/run.ts`).
- **Cost:** offline CPU only; CI-runnable.
- **Reuse:** `benchmarks/interface/probe.ts` + `surface.test.ts`,
  `benchmarks/replay/`, `benchmarks/agents/runner.ts --dry-run`.
- **Gate:** oracle cell passes, empty/no-op cell fails, misapplied variant is
  refused pre-scoring (cf. `EXIT_NO_CELLS` behaviour,
  `benchmarks/interface/README.md:28`).

### L1 — Retrieval/engine (deterministic, offline, zero quota)

- **Purpose:** can each engine *find* the right evidence under an equal budget?
- **Measures:** file- and range-level precision/recall/F1, MRR, token-budgeted
  recall (shared budget, labelled estimate), relation P/R, correct abstention
  on no-gold queries, cold vs warm latency p50/p95, index prep/size/RSS.
- **Determinism:** deterministic given a pinned commit/index state; latency is
  the only variance and is reported, never averaged into quality.
- **Cost:** offline; CodeGraph only on disposable temp copies
  (`benchmarks/cie/README.md:10`).
- **Reuse:** `benchmarks/retrieval/run.ts` (after §6 fix),
  `benchmarks/cie/compare.ts`, `benchmarks/context/run.ts`,
  `benchmarks/engine-probe/probe.ts`; import *representative subsets* (not
  whole corpora) of ContextBench, SWE-Explore-Bench and Agent Retrieval Bench
  per `docs/research/UPSTREAM_RETRIEVAL_AND_BENCHMARKS.md` §5–§7, pinning
  version+commit and licence (CoSIL/edit-bench: no root licence → do not copy).
- **Gate:** no regression vs contemporary Bash/`rg` arm on range recall@k or
  abstention; coverage/unresolved-relation counts printed, never hidden.

### L2 — Tool interface (microtasks; selection needs a model, comprehension offline)

- **Purpose:** given a prompt, does the model pick a viable tool with valid
  arguments, and understand the result well enough to act once?
- **Measures:** first *and subsequent* tool choice, argument validity
  (sent/normalized/invalid/misplaced/omitted/never-used fields, S6),
  comprehension of the returned evidence, invalid-arg retries, edit-anchor
  uniqueness. **Bash is not wrong because search was expected**; equivalent
  strategies score full marks. Forced-tool cells measure capability, labelled
  `forced`, and never pooled with autonomous-adoption cells.
- **Determinism:** scoring deterministic (`benchmarks/interface/verify.ts:3-12`);
  model choice itself is sampled → repetitions + paired design (§5).
- **Cost:** stage B+ (real model) for live cells; the declaration probe is
  zero-cost/offline and must move before any paid L2 run is approved.
- **Reuse:** `benchmarks/interface/{runner,prompts,variants,verify,probe}.ts`;
  restore and extend B02 microtasks per task §2 below.

### L3 — Workflow (live agent, one task end-to-end)

- **Purpose:** does the whole loop (explore→read→edit→verify) resolve real
  tasks cheaper/faster than contemporary vanilla Pi (arm A) and Pi+CodeMode
  (A-CM), same model/reasoning/snapshot (S20)?
- **Measures:** verified success (primary), quota/cost per verified success,
  wall time, turns, pre-first-mutation spend, time-to-first-evidence,
  redundancy, failure cause; adoption is diagnostic only (S33).
- **Determinism:** not deterministic — paired repetitions, counterbalanced arm
  order, grouped bootstrap (§5); ≥3 repetitions for confirmation (S32).
- **Cost:** stage B+ quota; screening model DeepSeek-class first (S32).
- **Reuse:** `benchmarks/agents/runner.ts` + suites `agents/repos/headroom/
  scale/arch/hard/workflow/tooling`; new V3 scenarios register as a new suite.

### L4 — Stateful workflows (live agent, multi-step, no history edits)

- **Purpose:** reuse/invalidation across steps: search→read reuse, dedup,
  invalidation after edit/write/rewrite/external change, CodeMode reuse,
  re-read legitimacy, failure recovery, session/tree change (S29, S13-L4).
- **Measures:** redundant re-retrieval rate, stale-evidence deliveries (hard
  gate: zero), evidence known-vs-delivered-vs-CodeMode-only separation,
  recovery turns after a planted failure.
- **Determinism:** the *sequence* is scripted/deterministic; model actions are
  sampled → paired repetitions as L3.
- **Cost:** stage B+ quota; small cell counts (stateful cells are expensive).
- **Reuse:** `benchmarks/agents/corpus/tasks.ts` seeds
  (`context-duplicate-refresh`), `workflow` suite, `benchmarks/sessions/`
  traces as scenario sources (never as prompts verbatim).
- **Hard rule:** no retroactive history compaction or message rewriting in any
  L4 scenario (S29); compaction is studied only as a rejected variant (§6).

### L5 — External validation (sealed holdout, run once)

- **Purpose:** did we overfit the design corpus? Tasks **not** used to design
  or tune anything, frozen snapshots, independent verifiers.
- **Measures:** same primary metrics as L3, reported separately, never pooled
  with the design corpus; sealed-half discipline per repowise-bench
  (`docs/research/UPSTREAM_RETRIEVAL_AND_BENCHMARKS.md` §8).
- **Determinism:** task set deterministic and frozen (hash recorded before any
  tuning); extractors hand-proved on captured raw output before grading.
- **Cost:** stage E quota, once per candidate configuration (arm B, S20);
  re-running L5 to "check again" invalidates it.
- **Reuse:** `benchmarks/agents/corpus/tasks.ts` `holdout-*` tasks are the
  seed pattern only — they were seen during design, so genuine L5 tasks are
  **new**, authored blind by a second pass and sealed by instance id.

## 3. Corpus — 36 diagnostic scenarios (S14, S15)

Difficulty: **F**loor (any competent harness passes; catches breakage),
**D**iscriminating (separates good from mediocre), **H**ard (separates good
from very good; multi-hop/ambiguous/stateful). Turn caps must not be tightened
to favour batching (S15): `scale` already decoupled caps from the verdict
(`benchmarks/agents/README.md:90-92`) — keep that policy. Repos: existing
pinned JS/TS set (Express, Hono, Fastify, Nest, Vitest) plus, per S14,
investigated additions **pytest/flask (Python), ripgrep/clap (Rust),
cobra/gin (Go)** — each row names the ecosystem; size/shape diversity:
small fixture, medium single-package, large/monorepo (Vitest/Nest),
multi-package, config-and-docs-relevant (non-code fixture).

| # | Id | Lvl | Class | Dif | Repo / lang | Probes | Existing? |
|---|---|---|---|---|---|---|---|
| 1 | v3-explore-locate-symbol | L1/L3 | exploration | F | agents fixture, TS | locate primary impl vs test decoy | `agents: structural-edit` seeds; retrieval `q01` |
| 2 | v3-explore-literal-string | L1/L3 | exploration | F | Express, JS | protocol string/route, not a symbol | retrieval `q04–q06` |
| 3 | v3-explore-no-gold | L1/L3 | exploration | F | agents fixture, TS | negative control: correct abstention | retrieval `q18–q20,h05`; agents `no-result` |
| 4 | v3-explore-ambiguous-name | L1/L3 | exploration | D | Vitest, TS | same name, prod vs test vs deprecated dup | retrieval `q02,q03,q13` |
| 5 | v3-explore-multihop-flow | L1/L3 | exploration | H | Nest, TS | 3-hop call/import flow, dynamic dispatch labelled | `arch-nest-execution-context-callers` |
| 6 | v3-explore-barrel-reexport | L1/L3 | exploration | D | Hono, TS | re-export chain hides definition | `arch-hono-middleware-reexports` |
| 7 | v3-explore-pytest-fixture | L1/L3 | exploration | D | pytest, Python | fixture graph, conftest indirection | **new** |
| 8 | v3-explore-clap-derive | L1/L3 | exploration | H | clap, Rust | macro-derived relations missed by text | **new** |
| 9 | v3-explore-gin-routing | L1/L3 | exploration | D | gin, Go | route registration → handler mapping | **new** |
| 10 | v3-read-known-file-range | L2/L3 | reading | F | agents fixture, TS | exact range read, no search needed | scale `scale-handler-routes-read` |
| 11 | v3-read-symbol-selector | L2/L3 | reading | D | ledger fixture, TS | definition selector vs whole-file dump | `tooling-read-large` |
| 12 | v3-read-config-key | L2/L3 | reading | D | non-code fixture, JSON | JSON-pointer/key section, not full doc | non-code `nc-config-*` |
| 13 | v3-read-ambiguous-symbol | L2/L3 | reading | H | Hono, TS | qualified disambiguation, wrong-name decoy | `repo-hono-context-importers` |
| 14 | v3-read-es-prompt | L2/L3 | reading | D | any, ES prompt | Spanish prompt, same evidence as EN twin | **new** (twin of #11) |
| 15 | v3-edit-single-anchor | L2/L3 | edit | F | agents fixture, TS | exact oldText uniqueness, byte preservation | agents `structural-edit` |
| 16 | v3-edit-fail-recover | L2/L3 | edit | D | agents fixture, TS | non-unique/stale anchor → actionable recovery | **new** |
| 17 | v3-edit-multifile-rename | L3 | edit | D | autotest-tdd fixture, JS | rename across modules+tests, no residue | `autotest-refactor-rename` |
| 18 | v3-write-new-module | L3 | write | D | flask-style small, Python | create file in existing pattern, exports wired | **new** |
| 19 | v3-write-config-doc | L3 | write | F | non-code fixture | docs+config edit coherent with code | non-code `nc-mixed-*` |
| 20 | v3-rewrite-bulk-rename | L3 | rewrite | D | 19-file fixture, JS | scoped homogeneous rename beats N edits | `tooling-rewrite-bulk` |
| 21 | v3-rewrite-small-edit | L3 | rewrite | F | agents fixture, TS | negative control: 1-file edit must NOT pay preview tax | **new** (counterweight to #20) |
| 22 | v3-debug-planted-bug | L3 | edit | D | Express, JS | failing test → cause → minimal fix | `repo-express-planted-resolve-order` |
| 23 | v3-debug-stack-trace | L3 | exploration | D | Vitest, TS | pasted trace → frame symbols/paths | retrieval `q15` |
| 24 | v3-feature-in-pattern | L3 | write | H | Fastify, TS | add feature following existing pattern, arch checks | `repo-fastify-planted-reply-guard` |
| 25 | v3-refactor-contract | L3 | edit | H | cobra, Go | interface change, all implementations updated | **new** |
| 26 | v3-review-diff-audit | L3 | reading | D | any pinned | review a given diff, seeded defect must be found | **new** |
| 27 | v3-verify-no-inherited-conclusion | L3 | reading | D | any pinned | verify claim against tree, distrust prompt | retrieval `q11/q12` code2test |
| 28 | v3-codemode-batch-reads | L2/L3 | codemode | D | monorepo fixture | many independent ranges: batch vs parallel vs serial | scale `scale-handler-operations-read` |
| 29 | v3-codemode-conditional | L3/L4 | codemode | H | Nest, TS | dependent/conditional ops, filter inside CodeMode | **new** |
| 30 | v3-codemode-trivial | L2 | codemode | F | agents fixture | negative control: one trivial op, CodeMode must not be forced | **new** |
| 31 | v3-registry-search-read-reuse | L4 | context-registry | D | any pinned | Search→Read same ranges: dedup, no re-delivery | agents `context-duplicate-refresh` |
| 32 | v3-registry-invalidate-after-edit | L4 | context-registry | H | any pinned | edit file → stale evidence must not be served | **new** |
| 33 | v3-registry-invalidate-external | L4 | context-registry | H | any pinned | external write between steps invalidates | **new** |
| 34 | v3-registry-reread-legit | L4 | context-registry | F | any pinned | explicit re-read of unchanged file is allowed, not blocked | **new** (guard against dedup overreach) |
| 35 | v3-recovery-truncated | L4 | codemode | D | any pinned | truncated/partial result → recall detail without re-running | replay corpus large cases |
| 36 | v3-recovery-wrong-search | L4 | exploration | H | Hono, TS | first search wrong/empty → strategy change, no loop | `workflow-hono-middleware-split` |

Coverage check vs S14/S15: exploration simple+negative-control (#1–#3),
complex structural (#5,#6,#8), localized reading (#10–#14), edit/creation
(#15–#19), multifile refactor (#17,#20,#25), debugging/implementation
(#22–#24), review/verification (#26,#27), context reuse (#31–#34), failure
recovery (#35,#36); classes SEARCH(#1–#9), READ(#10–#14), EDIT(#15–#17,#22),
WRITE(#18,#19,#24), REWRITE(#20,#21), CODEMODE(#28–#30,#35),
CONTEXT-REGISTRY(#31–#34) all present; non-JS ecosystems pytest/flask/clap/
cobra/gin (#7–#9,#18,#25). Per-scenario metadata to record (S14): relation
depth, relevant-symbol count, dependency density, ambiguity, dispersion,
file size, files-to-modify, verification complexity — as corpus fields, not
prose.

## 4. Prompt and verifier rules (S16)

**Prompt do/don't**

- DO: state a natural objective a user would state; vary specificity along
  one axis per twin set — known objective / known symbol / known file /
  unknown behaviour (four specificity levels, same underlying task).
- DO: ship EN and ES twins with byte-identical identifiers, paths and keys;
  only prose translates (#14 is the template; non-code `nc-multilingual-*`
  tasks are the existing precedent).
- DON'T: name or hint the expected tool, operation, or file (no leakage of
  the resolution path); DON'T grade order where the answer is a set; DON'T
  require reproducing an arbitrary name the prompt never gave.
- DON'T: create accidental ambiguity — if two readings are defensible, the
  task is rejected at authoring, not "fixed" by scoring one side.
- Guided vs unguided: **separate cells, never pooled.** `guided` = prompt
  names the file/symbol (specificity ≥ known-file); `unguided` = objective
  only. Existing precedent: `repo-express-lib-requires-guided` vs unguided
  twin in `repos` suite. Report adoption only on unguided cells.

**Verifier rules**

- Independent protected tests + real filesystem diff on a pristine copy;
  patch re-applied outside the agent sandbox is authoritative
  (SWE-bench-Pro pattern, upstream note §11).
- **Equivalent solutions accepted**: assert behaviour/contracts and
  byte-preservation outside the changed region; never exact-diff equality
  (edit-bench's exact-diff pass is explicitly *not* adopted, upstream §9).
  A reference solution proves solvability (oracle gate) and non-vacuity:
  verifier must pass gold, fail untouched, fail wrong, fail protected-mutation
  trees (existing pattern: `autotest-tdd` probes).
- Gold evidence annotated at file+range+anchor level; fuzzy matching is
  diagnostic only, exact range intersection scores (squeez lesson, upstream §4).
- No LLM as sole grader; exploration precision, patch quality and final
  success are three separate numbers.
- **Isolation/contamination:** hidden verifier and reference solution are
  never in the agent-visible tree; history sanitized (no fixing commit,
  later branches, Git objects, or network path to the answer); offline agent
  phase; oracle=100% / empty=0% gate per corpus version before any paid run.
- Each scenario ships: prompt(s), limits, snapshot commit, allowed surface,
  gold evidence, verifier, reference solution, difficulty, class, metadata.

## 5. Statistics (S34)

- **Paired unit:** `(taskId, repetition, model, snapshot)` — exactly the
  pairing the report already uses: pairs share `(taskId, repetition)`
  (`benchmarks/agents/report.ts:15`), incomplete pairs discarded **and
  counted**, McNemar exact test on discordant pass/not-pass
  (`benchmarks/agents/report.ts:16`, `:277`).
- **Pre-registered margins (set before seeing results, per experiment):**
  success non-inferiority margin **5 pp** (existing policy,
  `docs/BENCHMARKS.md` §6.2); cost-per-success and wall-time regression limit
  **+10% relative** (harness-bench verdict shape, upstream note §15);
  safety-relevant regressions: **zero tolerance**, not a margin (S35).
- **Intervals:** 95% percentile bootstrap, 2,000 resamples, task-clustered
  (`benchmarks/agents/report.ts:17-23`: mulberry32 seed recorded, 2,000
  resamples) — extend clustering to **repository** when a level spans repos
  (S34 "grouped by task or repository"), i.e. resample repos, then tasks
  within. Report absolute + relative differences, median and p95 (p95 only
  when n allows), per task-class and per-model strata — never pooled winners.
- **Verdicts:** `better / same / worse / non-inferior / inconclusive`.
  **Inconclusive is mandatory** when: <3 repetitions per arm at confirmation,
  interval crosses the unacceptable-loss bound, any arm cell missing without
  a recorded cause, or model/config changed mid-pair. Small pilots are
  exploratory, not proof of non-inferiority (`docs/BENCHMARKS.md` §6.2).
- **Failures in cost:** quota/cost per verified success counts **all**
  attempts in the numerator — the suite already computes it that way:
  `costPerVerifiedSuccessUsd = totalCostUsd / verifiedSuccesses` over all
  cells of the arm (`benchmarks/agents/report.ts:718-719`), null (never 0)
  when there are no successes. Timeout/inactivity/turn-limit/provider-error
  causes stay in separate buckets and are never relabelled "failures" of the
  variant, nor dropped from the numerator (S34).

## 6. Instrument fixes required before E01 (T4 leftovers), and rejected experiments

**Fix first (blocking, stage A):**

1. **`pickBestA` oracle baseline** — arm A is currently scored as best-of-two
   extractions chosen *by gold recall@10* (`benchmarks/retrieval/run.ts:144`,
   used at `:386` and `:413`; mirrored in
   `benchmarks/retrieval/search-operations.ts:295`). An oracle-selected
   baseline is not a runnable arm. Fix: score `A/identifier` and `A/literal`
   as the two real arms (both already emitted, `:384-385`), delete the
   combined `A`, keep best-of-two only as a labelled diagnostic line.
2. **First-call-only interface capture** — the runner records only the first
   tool call (`benchmarks/interface/runner.ts:334-336`:
   `if (firstCall === undefined)`) and scoring reads only it
   (`benchmarks/interface/verify.ts:363-364`). Strategy change, recovery and
   argument-retry behaviour (L2/L4, #16/#36) are invisible. Fix: record every
   call with its result; keep `firstCall` as a derived summary field so old
   reports stay comparable.
3. Also pending from T4: nested-CodeMode exposure double-counting, empty-gold
   scorer convention, `editable` exemption on single files — tracked in
   `odd/tasks/context-engine-optimization.md` T4 line.

**Rejected — do not repeat** (taxonomy D4/D7,
`docs/research/CONTEXT_ENGINE_DEFECT_TAXONOMY.md` §2): mechanical Bash guard/
blocker; task-intent keyword router; `search path` alias; parallel-call hint;
retroactive compaction/purge as a context strategy; session-elision guard
that blocks unchanged reads. Each was tried and reverted or shown harmful/
unobservable; prompting is not a substitute for an interface easier than Bash.
Re-proposing any of these requires new trace evidence naming why the old
failure cause no longer applies.

## 7. Experiment order E01–E22 (S32) mapped to levels

Stages (S32): **A** offline · **B** screening (DeepSeek-class, 1–2 reps) ·
**C** confirmation (≥3 reps) · **D** multi-model · **E** sealed holdout (L5) ·
**F** integration. No full factorial; one isolated variant per experiment.
Numbering below follows the S21–S30 surface order (search→read→edit→write→
rewrite→output→registry→codemode→prompting→consolidation); if the section-25
list in a fuller spec revision renumbers, keep the stage/level column and
re-map ids — the *order constraint* is the normative part.

| Exp | Surface (spec) | Level | Stage | Offline-only? |
|---|---|---|---|---|
| E01 | Search surface contract S1–S6 selection (S22) | L1→L2 | A then B | A: yes (gold replay) |
| E02 | CIE ranking/expansion policy (S22) | L1 | A | **yes** |
| E03 | Search output shaping per operation (S27/S28) | L1→L2 | A then B | A: yes (replay) |
| E04 | Read contract/selectors (S23) | L2 | B | no (needs model) |
| E05 | Read output/truncation rules (S28) | L2 | A replay, B live | partial |
| E06 | Edit contract & normalization (S24) | L2 | B (edit-bench-shaped fixtures) | no |
| E07 | Edit recovery errors (S24) | L2/L3 | B | no |
| E08 | Write native-vs-replacement (S25) | L2/L3 | B | no |
| E09 | Rewrite exposure/preview value (S26) | L3 | B | no |
| E10 | Output pipeline budgets/multiquery (S27) | L1→L3 | A then B | A: yes |
| E11 | Coverage/partial states truthfulness (S28) | L1 | A | **yes** |
| E12 | Context-registry dedup within/across calls (S29) | L4 | B | no |
| E13 | Registry invalidation semantics (S29) | L4 | B | no |
| E14 | CodeMode vs parallel-native vs batch (S30) | L2/L3 | B | no |
| E15 | CodeMode nested-evidence accounting (S30/S8) | L0/L2 | A (capture) then B | A: yes |
| E16 | Standing-prefix reduction (D2 fix) | L2/L3 | B | no |
| E17 | Prompting variants, backend fixed (S21) | L2 | B | no |
| E18 | Thinking-level sensitivity (S18) | L3 | B→C | no |
| E19 | Model generalization of winners (S17) | L3 | D | no |
| E20 | Combine supported variants, re-run (S32) | L3/L4 | C | no |
| E21 | Sealed holdout L5 validation (S13) | L5 | E | no |
| E22 | Integration/default consolidation (S37) | L3/L4 | F | no |

Offline-only (stage A) experiments: **E01-A, E02, E03-A, E05-A, E10-A, E11,
E15-A** — gold/replay scoring over pinned snapshots, zero quota. Everything
else needs a real model from stage B. Order constraint: E15-A (nested capture)
and the §6 fixes precede E14; E16 (prefix) is scheduled before surface
ergonomics claims are read, because D2 showed cheaper trajectories losing on
prefix cost alone.

## 8. Implementation checklist for the next tasks

1. Land §6 fixes 1–2 with unit tests; re-run L1/L2 offline baselines; record
   new numbers as V3 baseline (never overwrite historical reports — S12).
2. Author corpus rows marked **new** (#7–#9, #14, #16, #18, #21, #25–#27,
   #29–#34) as a new suite in `benchmarks/agents/plan.ts` registry with
   §3 metadata fields, EN/ES twins where marked, oracle+empty gates green.
3. Pin imported L1 subsets (ContextBench/SWE-Explore/Agent Retrieval Bench)
   with version, commit, licence, scoring notes; keep them out of L3 prompts.
4. Seal L5 set (new tasks, second author, hash recorded) before E20.
5. Pre-register margins (§5) per experiment in its report template before
   any stage-B run; budget/quota approval per S19 before paid cells.

Additions beyond the smallest design: none — every section above maps to a
named spec clause (S13–S16, S34) or a verified existing asset.
