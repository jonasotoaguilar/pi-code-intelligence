# Workflow token efficiency: trace analysis, tool fixes and task-routing guidance

Date: 2026-12-25. Branch `feat/workflow-efficiency` from `6d3585a`. Model/provider `opencode-go/deepseek-v4.1-flash` / `opencode-go`, thinking high, host 1.10.0, `--approve-workspaces --keep-raw`. Native `A` is the fixed saved baseline (workflow 8/8 `$0.025587` / 499,569 tokens / 52 turns / 212.8 s; tooling 6/6 `$0.007512` / 144,065 / 27 / 66.3 s) and was not rerun. Per-task ideal current-tool flows were recorded before changing tools in `benchmarks/reports/optimal-workflow-baseline.md`; its addendum records the post-change baseline.

## Trace findings (current tooling, before fixes)

Fresh 2-rep trace run, no native rerun (24 workflow + 18 tooling cells, all verified except one TG workflow verifier-pass that hit the turn limit):

| Suite | Arm | Verified | Tokens | Cost | Turns | Wall |
|---|---|---:|---:|---:|---:|---:|
| workflow | `S` | 8/8 | 902,896 | $0.036777 | 54 | 171.4 s |
| workflow | `TG` | 7/8 (one turn-limit) | 707,339 | $0.031344 | 57 | 177.1 s |
| workflow | `CFQ` | 8/8 | 631,039 | $0.030409 | 48 | 142.2 s |
| tooling | `S` | 6/6 | 168,300 | $0.008829 | 22 | 45.3 s |
| tooling | `TG` | 6/6 | 228,817 | $0.010052 | 28 | 60.6 s |
| tooling | `CFQ` | 6/6 | 192,972 | $0.009859 | 23 | 52.7 s |

- Workflow tool-result volume was dominated by Bash: `S` 216.7 KB of 286.8 KB (76%), `TG` 119.4/160.2 KB (75%), `CFQ` 55.5 KB Bash + 90.3 KB `read`.
- **Hono inventory:** all arms used Bash `find`/`grep`/`sed`/`cat` loops and **zero `search` calls**; one `S` cell dumped all `index.ts` files until the 50 KB truncation.
- **Express:** models read full 14–25 KB files (44–50 KB per cell), used Bash for ranges (`sed -n`), mis-edited docs/JSDoc and spent repair turns; TG used 9–18 Bash calls or Python edits.
- **Refactor:** `CFQ` default symbol search returned a labelled result but the widened verification gate made the whole result `partial` (`verification-partial:7`) because of textual/test claims; the model re-searched, then ran `git status` in a non-git fixture and guessed `node --test tests/`, wasting three turns. `S` instead used one Bash `grep` + `find` + `perl -pi` + `npm test` command (fast but bypassing tools).
- **Rewrite bulk tooling:** every arm pre-searched/listed before calling `rewrite` preview; one TG rep spent 4 searches + ls + read and 8 turns / 86k tokens.
- **Read outline defect:** `read({path,outline:true})` on Express returned only top-level `function` declarations: `response.js` 368 B / 9 entries (no `res.status`, `res.links`, …), `application.js` 121 B / 2 entries, `utils.js` 161 B / 3 entries. The advertised outline-first workflow was useless for CommonJS/prototype-style files and forced full-file chunk reads.
- **Search regex footgun:** literal queries containing regex syntax (`res\\.|proto\\.`) returned `No matches found` with no hint to pass `regex:true`; TGB spent 4 searches on this. Only 3 of 57 guard-run searches also used wrong field names (`pattern`/`path`) and were rejected by schema validation.
- **Guard idea (tested and rejected):** a mechanical `tool_call` guard blocking Bash discovery/edit commands was implemented and screened in two versions with actionable redirects. v1 (24 cells): SGB 1,098,107 tok / 62t, TGB 983,532 / 68t, CFQB 891,273 / 60t — all worse than baseline (guard redirected to many `ls`/`read`/`search`/codemode loops). After the two tool fixes and stronger redirects, v2 (1 rep, 12 cells): SGB 360,221 tok / 30t, TGB 387,017 / 28t, CFQB 325,134 / 28t vs same-week no-guard 1-rep S 304,923 / TG 347,928 / CFQ 301,721. It did not beat no-guard on tokens; the product gate and guard arms were removed. Negative evidence is kept here and in the feature log; Bash was often a cheaper one-turn composite than the blocked replacement sequence.

## What was fixed and shipped

1. **`read({outline:true})` now lists function-valued declarations/assignments** (`lib/pi/tools/read-outline.ts`): JS/TS assignments such as `exports.validateTimeout = function`, `res.links = function (links) { … }` and `app.helper = (item) => …` are indexed with the full dotted name, assignment-statement range and bounded signature (plus classes). Unit test added in `tests/unit/pi/tools/read-outline.test.ts`.
   - Measured on Express files after the fix: `response.js` outline 368 B / 9 entries → **1,205 B / 29 entries** including `res.status`, `res.links`, `res.send`; `utils.js` 161 B → 446 B; `application.js` 121 B → 739 B including `app.init`, `app.defaultConfiguration`, `app.set`. The outline remains bounded (100 symbols / 8192 bytes).
2. **`search` empty literal regex hint** (`lib/pi/tools/search.ts`): when a literal text search has zero results and the query contains regex syntax (`|`, `\\.`, groups/classes, `.*`/`.+`), the result appends one hint to pass `regex:true`; matching remains literal and the hint never appears when results exist or regex was already true. Unit test added (literal empty vs regex).
3. **Guidance improvements** (`benchmarks/agents/extensions/tool-routing.ts`): explicit `regex:true` rule for `|`/groups/`\\`, inventory one-search recipe, rewrite-preview-direct/no-pre-search and edit anchor rule.
4. **Task-intent routing guidance** (`benchmarks/agents/extensions/task-routing.ts`, bench-only): classifies the first user prompt into generic work shapes (`history`, `rename`, `inventory`, `facts`, `fix`, `namedEdit`, `general`) and appends one compact task-flow recipe (no project names; stable bytes per task; clears when search is not selected). Arms `TGI` (search-only surface + task routing) and `CFQI` (all nine gates + activity + search-only + task routing) are selectable on workflow/tooling without changing default plans.

## Final validation: TGI against fixed native baseline and pre-fix system arms

TGI ran 2 repetitions on workflow (8 cells) and tooling (6 cells), all 14/14 verified-pass. Requests were routed by the task-intent recipes: fix → read named file, edit, npm test; rename → rewrite preview/apply + one test; Express → read only the three named files, one edit batch, one verification; inventory → search regex/include/context + stop when the asked set is complete; facts/history → selector read/git log once.

| Suite | Arm | Pass | Tokens | Cost | Turns | Wall |
|---|---|---:|---:|---:|---:|---:|
| workflow | native `A` fixed baseline | 8/8 | 499,569 | $0.025587 | 52 | 212.8 s |
| workflow | pre-fix `S` | 8/8 | 902,896 | $0.036777 | 54 | 171.4 s |
| workflow | pre-fix `TG` | 7/8 | 707,339 | $0.031344 | 57 | 177.1 s |
| workflow | pre-fix `CFQ` | 8/8 | 631,039 | $0.030409 | 48 | 142.2 s |
| workflow | **TGI (2 reps)** | **8/8** | **643,500** | **$0.029857** | **46** | **124.3 s** |
| tooling | native `A` fixed baseline | 6/6 | 144,065 | $0.007512 | 27 | 66.3 s |
| tooling | pre-fix `S` | 6/6 | 168,300 | $0.008829 | 22 | 45.3 s |
| tooling | pre-fix `TG` | 6/6 | 228,817 | $0.010052 | 28 | 60.6 s |
| tooling | pre-fix `CFQ` | 6/6 | 192,972 | $0.009859 | 23 | 52.7 s |
| tooling | **TGI (2 reps)** | **6/6** | **177,529** | **$0.010043** | **24** | **56.6 s** |

Workflow deltas vs pre-fix arms: TGI vs `S` −28.7% tokens / −18.8% cost / −14.8% turns / −27.5% wall; vs `TG` −9.0% / −4.7% / −19.3% / −29.8%; vs `CFQ` +2.0% / −1.8% / −4.2% / −12.6%. Vs fixed native: tokens +28.8%, cost +16.7%, turns −11.5%, wall −41.6% — still above native token/cost, better turns/wall.

Per-task workflow (2 reps avg):

| Task | TGI tokens | TGI turns | Pre-fix best tokens/turns | Note |
|---|---:|---:|---:|---|
| fix | 40,459 | 5.0 | S 38,516 / 4.5 | near baseline; recipe used read+bash+edit |
| refactor | 28,615 | 4.0 | TG 30,029 / 4.0; CFQ 53,256 / 6.0 | **best**; rewrite preview/apply; CFQ −46% |
| express | 118,355 | 6.5 | CFQ 130,630 / 6.5; S 171,506 / 9.5; TG 203,397 / 12.0 | **best**; recipe read-3/edit-batch/verify; still above 45–55k ideal |
| hono | 134,322 | 7.5 | TG 75,859 / 7.5; CFQ 88,138 / 7.0 | recipe stop helped vs TGI v1 180k, but prompt ambiguity ("bundled extensions") still causes extra verification reads; not improved vs TG/CFQ |

Tooling TGI: git-history 20,943 tok/3.0t (best), read-large 29,422/4.0t (worse than S/TG 20–21k/3t; why one extra turn not isolated), rewrite-bulk 38,400/5.0t (best vs S 41.3k, CFQ 44.6k, TG 63.2k, but still 2 turns above the 3-turn preview/apply/final ideal). Overall TGI tooling is +5.5% tokens vs S, −22.4% vs TG, −8.0% vs CFQ; native tooling remains cheaper in tokens/cost.

## Honest conclusion

- **Worked:** real tool fixes (outline assignments, regex hint), task-intent guidance reduced workflow tokens by 28.7% vs S and 9% vs TG and improved turns/wall vs all prior system arms; Express and refactor approaches are now near the documented ideal; refactor CFQ overhead removed.
- **Did not work:** mechanical Bash guard (both versions; removed), all-gates CFQI (408,725 tok/26t in 1-rep screen, worse than TGI 324k/25t), prompt ambiguity in Hono (still over-verifies helpers/adjacent directories), tooling facts task occasionally takes an extra turn.
- **Remaining gap:** workflow is still +28.8% tokens / +16.7% cost over native fixed baseline, driven by Express/Hono full-file reads and extra turns; tooling remains +23% tokens / +34% cost over native. A 2-rep sample with high Hono/Express variance cannot establish small differences; the task-intent guidance is bench-only and not a default change.
