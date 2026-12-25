# Workflow token efficiency: trace findings, real tool fixes and rejected heuristics

Date: 2026-12-25. Branch from `6d3585a`. Model/provider `opencode-go/deepseek-v4.1-flash` / `opencode-go`, thinking high, host 1.10.0, `--approve-workspaces --keep-raw`. Native `A` is the fixed saved baseline (workflow 8/8 `$0.025587` / 499,569 tokens / 52 turns / 212.8 s; tooling 6/6 `$0.007512` / 144,065 / 27 / 66.3 s) and was not rerun. Per-task ideal current-tool flows were recorded before changes in `benchmarks/reports/optimal-workflow-baseline.md`; its addendum records the corrected post-change baseline.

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
- **Express:** models read full 14–25 KB files (44–50 KB per cell), used Bash `sed -n` for ranges and sometimes Python edits; edit doc/JSDoc mangling cost repair turns.
- **Refactor:** `CFQ` default symbol search returned a labelled result but the widened verification gate marked the result `partial` (`verification-partial:7`) because of textual/test claims; the model re-searched, then ran `git status` in a non-git fixture and guessed `node --test tests/`, wasting turns. `S` used one Bash `grep`+`find`+`perl -pi`+`npm test` command (fast but bypassing tools).
- **Rewrite bulk tooling:** arms pre-searched/listed before `rewrite` preview; one TG rep took 8 turns/86k tokens.
- **Read outline defect:** `read({path,outline:true})` on Express returned only top-level `function` declarations: `response.js` 368 B/9 entries (no `res.status`, `res.links`…), `application.js` 121 B/2 entries, `utils.js` 161 B/3 entries, making the outline-first workflow useless for CommonJS/prototype-style files.
- **Search regex footgun:** literal queries containing regex syntax (`res\\.|proto\\.`) returned `No matches found` with no hint to pass `regex:true`; TGB spent 4 searches on this.
- **Search field drift:** 3 of 57 guard-run searches used grep-style `pattern`/`path` keys and were rejected by schema validation (small occurrence, noted for future ergonomics).

## What was actually changed (shipped)

1. **`read({outline:true})` lists function-valued assignments/exports** (`lib/pi/tools/read-outline.ts`): JS/TS `exports.validateTimeout = function`, `res.links = function (links) { … }`, `app.helper = (item) => …` and classes are listed with full dotted name, assignment-statement range and bounded signature. Express measurements: `response.js` 368 B/9 entries → **1,205 B/29 entries** (includes `res.status`, `res.links`, `res.send`); `application.js` 121 B/2 → **739 B/19** (`app.init`, `app.defaultConfiguration`, `app.set`); `utils.js` 161 B/3 → **446 B/10**. Bounded at 100 symbols/8192 B. Unit test added.
2. **`search` empty-result regex hint** (`lib/pi/tools/search.ts`): when a literal text search returns zero results and the query contains regex syntax (`|`, `\\.`, groups/classes, `.*`/`.+`), one short hint says to pass `regex:true`; matching stays literal and the hint is absent when results exist or `regex:true` was set. Unit test added.
3. **General tool-routing guidance text** updated (regex:true rule, inventory one-search pattern, rewrite-preview-direct/no-pre-search, edit anchor rule). These are static English tool-usage notes, not a task classifier; no prompt parsing.
4. Contracts/tests updated for (1)–(2): `contracts/TOOL_CONTRACTS.md`, unit tests.

## Rejected experiments (not shipped; not solutions)

- **Mechanical Bash guard:** product `bashGuard` gate + arms implemented and screened twice. v1 (24 cells): SGB 1,098,107 tok/62t, TGB 983,532/68t, CFQB 891,273/60t, all worse than baseline S 902,896/CFQ 631,039. After tool fixes/JIT redirects, v2 (12 cells): SGB 360,221/30t, TGB 387,017/28t, CFQB 325,134/28t vs same-week no-guard 1-rep S 304,923/TG 347,928/CFQ 301,721. No token win; gate/arms removed.
- **Prompt-keyword “task-intent routing” (PR #118):** a benchmark-only extension classified the first user prompt with **English-only keyword regexes** into hardcoded shapes (`history`/`rename`/`inventory`/`facts`/`fix`/`namedEdit`) and appended fixed recipes; arms `TGI`/`CFQI`. On this English benchmark corpus it produced TGI workflow 643,500 tok/$0.029857/46t vs S 902,896/TG 707,339/CFQ 631,039, but **this is an English wording patch, not a language-independent solution**: a Spanish or other-language prompt, or different phrasing, would not classify; it does not generalize and was **removed** from code/reports as a solution. No token-reduction claim for general use is made from it. Real fixes must come from tool affordances/outputs/state (observable regardless of prompt language), not from regex-parsing the user's words.

## Current honest position

- Shipped fixes repair concrete tool-surface defects (outline misses for assignment-style methods; missing regex hint on empty literal search). These are observable in unit tests and trace outputs.
- General workflow token gap vs fixed native remains: pre-fix system trace was 631–903k tokens / 48–57 turns vs native 500k / 52t on workflow. The removed English-keyword guidance cannot be counted as a general fix; further token reductions require language-neutral tool/state improvements (e.g., result-shaped next actions, automatic coverage/next-step affordances, read/edit output budgets), not prompt keyword classifiers.
- Tooling pre-fix was S 168k/22t, TG 229k/28t, CFQ 193k/23t vs native 144k/27t; no general token claim is made after removal of the classifier.
- All code/test/config state after removal: typecheck passes; full unit/integration/smoke verified in follow-up correction PR; negative experiments remain documented here and in `odd/tasks/workflow-efficiency.md`.
