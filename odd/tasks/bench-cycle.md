# Benchmark and correction cycle

How the package is evaluated and how a change is accepted, reverted or combined. Companion documents:
`odd/tasks/tool-surface.md` (the feature and its measurements, L61-L69), `odd/tasks/benchmark-realignment.md`
(the benchmark harness and corpora), `docs/BENCHMARKS.md` (targets).

## The cycle

1. **One variant per run.** A change is stated in one line (what it changes and the expected direction of
   effect). One run tests it; two changes ride together only when their surfaces cannot interact (a prompt
   text and a benchmark metric, for example).
2. **The run.** `--suite scale --repetitions 10` and `--suite repos --repetitions 3`, arms A (bare Pi) and R
   (this package's same-name surface), model `opencode-go/deepseek-v4.1-flash`, pinned host 1.10.0, caps
   `--max-attempts` / `--budget-usd 10`, fresh `--out` directory. `codemode` is part of the standard tool
   surface declared in every arm. One run costs about US$0.15-0.20.
3. **Read `report.json`, never the raw sums alone.**
   - pass: paired McNemar p value and the task-clustered bootstrap CI of passRate (decision denominator:
     floor tasks excluded);
   - turns / tokens / costUsd: paired differences with 95% CI (task-clustered bootstrap);
   - cost per verified success per arm; partialScore medians; outcome buckets kept separate;
   - behavioural counters: `commandCd` (cd anywhere / first), `reads`/`files` batch counts, ownership,
     result bytes by tool, in-session duplicate result bytes.
4. **Verdict rules.**
   - **keep** when the decision metric improves without a regression in pass (CI of passRate not negative) and
     the behavioural counters move in the intended direction;
   - **revert** when a metric regresses significantly (CI excludes 0 against us) or pass drops;
   - **inconclusive** when the CI crosses 0: keep only if the change is a prerequisite for another test, and
     re-run it with more repetitions before relying on it;
   - **combine** only after each part was measured alone; a combination is itself one more variant and gets
     its own run. If a combination regresses, revert the last part added.
5. **Record.** Every run appends one row to the ledger below (variant, what changed, key numbers, verdict) and
   the full `aggregate.json` / `report.json` of a kept or reverted run is summarised in
   `benchmarks/reports/cycle-ledger.md` so the evidence survives `/tmp`.

## Ledger

Runs 1-12: the `report.json` paired report did not exist yet; numbers are totals and medians from
`aggregate.json` (logged in `odd/tasks/tool-surface.md` L61-L68).

| # | Variant | Change | Key numbers (R vs A) | Verdict |
|---|---|---|---|---|
| 1 | baseline | headroom suite, 24 cells | 12/12 both; tokens +35.6%; 0 batch options; bash 56 vs 46; turns 66 vs 60 | — (diagnostic) |
| 2 | trim 1 | schema descriptions shortened (6,758 -> 5,437 B declared) | 15/18 vs 18/18; batch starts (reads 2, files 4); bash 38 vs 45; +23% tokens | keep |
| 3 | trim 2 | nested schema copies stripped, snippets/guidelines to two bullets, grep guideline stops naming explore | 28=28; bash 54 vs 75; calls 112 vs 127; +15.2% tokens; reads 10/53, files 7/40 | keep |
| 4 | grep bound 5 -> 100 | enrichment fired on real repos | 27 vs 29; +33.5% tokens; 0 batch on repos | keep (prerequisite) |
| 5 | run 4 re-run | same suite, same tree | 30 vs 28; +11.7% tokens; middleware task R 3/3 vs A 1/3 | keep |
| 6 | arm R owns bash | bash prompt metadata ours | 25 vs 23; turns 124=124; calls 124 vs 135; bash 59 vs 74 | keep |
| 7 | trim 4 | descriptions back to host's own, compact reads/files items, loadout 256 B | scale 25=25, calls 134 vs 138, bash 64 vs 77, +15.1% (median/turn +12.5%); repos 27 vs 30, +32.0% | keep (prerequisite) |
| 8 | bash guideline names read/grep/edit | reverses L53 for measurement | scale 25=25, calls 127 vs 149, bash 56 vs 64, +14.4% (median/turn +3.1%); repos 29 vs 28, +7.8%, cost +1.5% | keep |
| 9 | larger sample | scale x10 (120 cells), repos x6 (156) | scale 47 vs 54, turns +28; repos 56 vs 57, turns +18; median tokens/turn R lower (-3.7%/-2.3%) | diagnostic |
| 10 | edit guideline direct | "call edit directly, without reading first" | scale 51 vs 55, turns +14, bash 115 vs 155, +9.6% | keep |
| 11 | imperative bash description | Hermes-style line, gated on read+grep+edit | scale 49 vs 55, turns +25; bash 143 vs 152 (no effect); repos 27 vs 29, tokens -5.1%, cost -8.3% | keep (repos), flag scale |
| 12 | workdir + fresh-shell guideline | bash `workdir` parameter | cd first token 68 -> 12 (repos), 59 -> 12 (scale); bash 125 vs 149; repos cost -0.3%, tokens +8.4%; scale tokens +19.9% | keep (behaviour), flag tokens |
| 13 | never-cd guideline + new report | prompt hardening + paired stats | scale 46 vs 52, McNemar p=0.146, turns +0.57 CI [0.27,0.90], tokens +4,240 CI [2,206,6,793]; repos 28 vs 27, p=1.0, tokens +6,660 CI [1,960,11,497]; cd 21/18 | keep guidance; report reveals token regression |
| 14 | payload 767 B + bounded enrichment + bench validity | schemas/prompts trimmed, grep 20/2/1, caps x2, floor, partial | scale 59 vs 60 p=1, turns +0.53 CI [0.32,0.85], tokens +4,163 CI [2,416,6,019], cost/pass 0.00162 vs 0.00142; repos 36 vs 35 p=1, turns -0.03 CI [-0.36,0.36], tokens -4,685 CI [-22,320,7,052], cost/pass 0.00256 vs 0.00270 | keep (repos at parity, R cheaper per success) |
| 15 | parallel-call hint in the loadout line | "(parallel when independent)" | scale A 60 vs R 58, turns +0.57 CI [0.17,0.92], tokens +5,067 CI [2,352,7,612]; repos (codemode active) A 35 vs R 39, p=0.125 | reverted |
| 16 | codemode in every arm, explore text (not in A/R), hint reverted | standard surface | scale A 60 vs R 59, turns +0.62, tokens +4,926; repos A 39 vs R 37, p=0.5; A used codemode 31x vs 15x (mostly tool discovery scripts) | keep codemode; R gap is payload + turns |
| 17 | arch suite: A vs C (explore first, new text) vs R | discovery tasks, 60 cells | all arms 20/20; C explore calls 0 (declared first, triggers + example in prompt); turns 105/109/108, tokens 1,037k/1,134k/1,054k, CIs cross 0 | separate explore not selected; R holds; test on a large repo next |
| 18 | arch + two large-repo (vitest) tasks | 90 cells | all arms 29/30, McNemar p=1; explore used once in 30 C cells; C tokens +6,725 vs A CI [1,784,12,620]; turns 162/167/167 | separate explore question closed; R embedded stays; parity end state |
| 19 | mechanisms: unified search `U`, playbook `W`, combined `UW`, alias find `F` | arch, 108 cells | A/R/U/F/W 18/18, UW 16/18; playbook moved selection (W explore 20, UW search 59); W turns +0.61, tokens +18.7k vs A; U 18/18 cost/pass $0.00355 best; F 0 calls, tokens +12.2k vs R | playbook is the first selection lever but needs adjustment; U promising at parity; F dropped |
| 20 | hard suite (vuln audit, fix, nest/vitest renames) with A,R,U,W,UW,F | 72 cells | all arms 12/12 full score; U 48 turns/325k ~ A 48/319k, cost/pass $0.00185 vs R $0.00291; R +1.92 turns and +24.6k tokens vs A; W +19.4k tokens | U holds on hard while R regresses; test U on repos next |
| 21 | unified search `U` on real repos | repos A vs R vs U, 117 cells | all 35/39 pass; U cost/pass $0.00223 best (R $0.00241, A $0.00247); U tokens -5.5k vs R significant; search 29 calls (text 21, path 5, symbol 2, auto 1) | keep U as candidate; adjust playbook/search/nudge next |
| 22 | lean playbook W/UW, adjusted search U, drift nudge N | arch, 90 cells | A/U/W/N 18/18, UW 15/18; W 21 explore calls, UW 97 search calls but +17.6k tokens and 3 fails; N turns 95, tokens 1.22M (lowest), cost/pass $0.00374 vs A $0.00358; U parity | playbook still costs and now breaks answers; nudge mild positive; U stable; next transparent interception arm I |
| 23 | transparent interception arm I | arch, 54 cells | all 18/18; 0 blocks fired (simple-only detection vs 99.6% compound bash); I looked like A + noise (turns +0.67, tokens +18.7k) | mechanism untested; fix compound parsing and rerun |
| 24 | interception I with compound parsing | arch, 54 cells | all 18/18; I turns +0.44 CI [0.17,0.83] worse, tokens +4.2k CI crosses 0; U parity (96 turns, tokens -3.7k) | I dropped; next arm DS (U + search first + tool-local bash redirect guidance, DSH-based) |
| 25 | DSH-style controls arm DS (search first + tool-local bash redirect) | arch, 54 cells | A 18/18, U/DS 17/18 (same one stringify failure class); DS search 26 calls vs U 5; tokens DS 1.36M ~ A 1.38M, U 1.69M; turns DS 102 ~ A 100; cost/pass A $0.00396, DS $0.00415, U $0.00476 | DS moved selection at baseline-level cost; test on repos next |
| 26 | DS vs U vs A on real repos | repos, 117 cells | U 38/39, A 38/39, DS 36/39; cost/pass U $0.00216 best, A $0.00231, DS $0.00257; U tokens 1.446M lowest; DS search 56 calls but 3 verified fails | DS dropped; U stays candidate; next composite harder arch tasks for headroom |
| 27 | composite headroom arch (8 tasks incl. relations), A vs U vs C | arch, 72 cells | A 24/24, U 23/24 (partial 23.8), C 23/24 (partial 23.5); U turns -0.58 CI [-1,-0.17] significant, tokens -9.9k CI crosses 0; C turns -0.42, explore 0 calls; cost/pass C $0.00488, U $0.00504, A $0.00510 | U edge is turns/cost; port U into product surface and re-measure |
| 28 | conditional per-mode examples EX | arch, 72 cells | A 24/24, EX 24/24, U 23/24; EX modes text 6/symbol 5/callers 1/path 1 (U text 12/symbol 1); EX turns +0.333 CI [0.042,0.583] worse, cost/pass $0.00496 vs A $0.00458 | examples improve mode diversity but cost turns; not adopted; run G next |
| 29 | context/read guard G on real repos | repos, 117 cells | A 38/39, G 38/39, U 36/39; G stubs 0 (reads 9, all non-trivial, 0 tiny results); G turns 187/tokens 1.170M/cost-$0.00173 vs A 207/1.517M/$0.00227, U 190/1.367M/$0.00216 | discard guard: mechanism never engaged; differences are variance |
| 30 | no-mode routing AR + edit-ready snippets, verification contract V | arch, 96 cells | A 24/24, AR/U/V 23/24 each (one partial); AR used search 1 call in 24 cells (routing unexercised), turns -0.667 CI [-1.333,-0.042] vs A, cost/pass $0.00457 best; V cost/pass $0.00519 worst, turns 143 vs 146 | AR inconclusive/not adopted (counter unmoved); V discarded; close cycle, PR+merge, start auto-test module |

## What the ledger already says

- The payload and the turns are the two costs; the payload went from +4,268 B to +767 B and the per-turn
  median gap closed, but turns still differ on the synthetic suite because the model explores with several
  one-purpose calls where the baseline compounds shell.
- Exact-duplicate dedupe has no volume (0% in scale, 4-7% in repos in-session); do not build it.
- `workdir` is the one option that changed behaviour at scale (cd 68 -> 12) and it is kept.
- On real repositories the paired report shows parity on pass, turns and tokens with R cheaper per verified
  success; on `scale` the suite is at ceiling and R pays the payload plus extra turns.
| 31 | autotest agent suite: A vs R vs AT (autoTest off/on) | autotest, 27 cells | all 9/9 pass; AT hook fired 9/9 cells; R vs AT turns equal (40), AT tokens +1,621/cell CI [969,2,734] worse, cost/pass R $0.00138 vs AT $0.00153; R vs A +0.778 turns/+5.3k tokens | autoTest sound at selection/recycling (oracle 0 escaped, 72/222 saved) but no agent gain on ceiling tasks; keep default-off, document overhead |
| 32 | autotest-tdd suite: normal vs TDD x policies A,R,AT,ATG,ATD,ATC | autotest-tdd, 108 cells | all arms 18/18 (ceiling); TDD prompts +1-3 turns no pass gain; test cmds A25/R32/AT34/ATG24/ATD33/ATC25; ATG beats AT turns -0.611 CI [-0.946,-0.278], tokens -3.6k significant (guidance cuts re-runs); all autoTest arms add wall vs A, cost-pass A $0.00176 best, ATG $0.00180 | no policy promoted; keep feature off; ATG best opt-in; ceiling limits conclusion |
