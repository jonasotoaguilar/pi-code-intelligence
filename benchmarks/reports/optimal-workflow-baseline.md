# Optimal workflow baseline with current tooling (`6d3585a`)

Date: 2026-12-25. Snapshot of the best manual workflow with the **current** shipped tools and guidance (commit `6d3585a`, before this cycle's tool/guard changes). Measured actuals come from a fresh trace run of `S,TG,CFQ` on `workflow` (24 cells) + `tooling` (18 cells), model `opencode-go/deepseek-v4.1-flash` / `opencode-go`, thinking high, 2 repetitions, `--keep-raw`, no native rerun. Native `A` stays the fixed saved baseline: workflow 8/8 `$0.025587` / 499,569 tokens / 52 turns / 212.8 s; tooling 6/6 `$0.007512` / 144,065 tokens / 27 turns / 66.3 s.

**This file is a baseline, not a permanent spec.** If tool descriptions, parameter schemas, prompt guidance, guards, output shaping, gates or available tools change, the ideal steps and token/turn estimates below can change; re-derive and re-measure after any such change. Do not compare results under new tools against these ideal workflows without refreshing them.

## How estimates are made

- One assistant model request with no tools costs about **6.3–7.4k input tokens** in this model/harness (`S` 6.3–6.6k, `TG` 6.3k, `CFQ` 7.4k on turn 1). Every extra turn repeats the accumulated context; tool-output bytes become context tokens at roughly **4 bytes/token** and are repeated on all later turns.
- "Ideal turns" counts assistant turns including the final response; each tool call normally occupies one turn unless parallel independent calls share a turn. "Ideal tokens" is a manual lower-bound range for the described flow, not a guaranteed model score; reasoning/output wording varies.
- Actuals below are per-task averages over 2 cells, including final answers and provider cache/input accounting as reported. Raw traces were kept under `$TMPDIR/efficiency-traces` during the run; the committed numbers below are the durable record.

## Measured baseline (current tooling, before guard/changes)

| Suite | Arm | Verified-pass | Tokens | Cost | Turns | Wall sum |
|---|---|---:|---:|---:|---:|---:|
| workflow | `S` | 8/8 | 902,896 | $0.036777 | 54 | 171.4 s |
| workflow | `TG` | 7/8 (one verifier-pass at turn-limit) | 707,339 | $0.031344 | 57 | 177.1 s |
| workflow | `CFQ` | 8/8 | 631,039 | $0.030409 | 48 | 142.2 s |
| tooling | `S` | 6/6 | 168,300 | $0.008829 | 22 | 45.3 s |
| tooling | `TG` | 6/6 | 228,817 | $0.010052 | 28 | 60.6 s |
| tooling | `CFQ` | 6/6 | 192,972 | $0.009859 | 23 | 52.7 s |

Tool-result volume in the workflow cells was dominated by Bash: `S` 216.7 KB of 286.8 KB (76%), `TG` 119.4 KB of 160.2 KB (75%), `CFQ` 55.5 KB Bash plus 90.3 KB `read` (the latter mostly whole-file Express reads). `search` was used for concrete identifier queries on the refactor task but **zero times on Hono inventory in any arm**; every Hono cell used Bash `find`/`grep`/`sed` loops instead.

## Workflow suite: per-task ideal flow with current tools vs actual

### 1. `repo-express-impl-timeout` (feature across 3 named Express files)

- **What the task needs:** add a shared integer validator in `lib/utils.js`, add `res.responseTimeout(ms)`/getter in `lib/response.js`, validate the `timeout` setting in `lib/application.js`, keep existing behavior. Prompt names all three files and the behavior; it does not name a validator symbol.
- **Ideal flow with current tools:**
  1. Locate anchors in one search, e.g. `search({query:"compileTrust|res\\.links|app\\.set|exports\\.compile", regex:true, scope:"lib", include:["lib/utils.js","lib/response.js","lib/application.js"], limit:50})` (~0.5–1 KB), or read the three files directly if accepting full-file cost.
  2. `read` only the anchors/ranges via one `reads[]` batch (~4–8 KB) — do not dump 44 KB of full files when ranges suffice.
  3. One `edit({files:[...]})` batch for the three files (one call; add requires + methods/handler in the same call).
  4. One verification command (focused behavior assertions or configured test; avoid chaining `git status && test`).
  5. Final answer.
  - **Ideal: 4 turns if reading full files directly (≈55–65k tokens) or 5 turns with search + targeted ranges (≈45–55k tokens, lower context); ~6–10 KB tool output.**
- **Actual (2 reps avg):** `S` 171,506 tok / 9.5 turns / 33.8 s / $0.00559; `TG` 203,397 / 12.0 / 48.2 s / $0.00725 (one turn-limit); `CFQ` 130,630 / 6.5 / 25.2 s / $0.00708.
- **Gap / observed defect:** 44–50 KB full-file reads in S/CFQ; TG used 9–18 Bash calls (`sed`/`cat`/loop) instead of `read` and edited via Python once; repeated doc/comment duplication repair edits; long search/test turns. Main loss is tool selection (Bash) and whole-file context, not lack of model capability.

### 2. `autotest-tdd-fix-normal` (fix one planted order bug in `src/order.mjs`)

- **What the task needs:** change one `return` line in `src/order.mjs`; prompt states the exact arithmetic and error behavior; only `src/order.mjs` may change.
- **Ideal flow with current tools:**
  1. `read({path:"src/order.mjs"})` (0.9 KB; optionally `tax.mjs` only if needed).
  2. `edit` the one return line (~0.1 KB response).
  3. `bash npm test` once (~1.5 KB).
  4. Final answer.
  - **Ideal: 4 turns, ≈25–32k tokens; 3 turns (~20–26k) if skipping proactive test, but 4 is the safe verified flow.**
- **Actual:** `S` 38,516 tok / 4.5 turns / $0.00189; `TG` 44,385 / 5.0 / $0.00225; `CFQ` 43,497 / 4.5 / $0.00202.
- **Gap / observed defect:** Bash `ls`, `find`, and `cat` loops dumped all fixture files (up to 16.9 KB) instead of reading `src/order.mjs`; extra turns for listing/testing. Moderate gap; guard + read-first guidance should land near ideal.

### 3. `autotest-tdd-refactor-normal` (rename `formatCents` across 7 known-by-search files)

- **What the task needs:** rename all occurrences in five source modules and two tests; no other file changes; behavior preserved. Prompt names the identifier and counts but not all paths.
- **Ideal flow with current tools:**
  - Preferred: `rewrite({scope:".", oldText:"formatCents", newText:"formatMoney"})` preview (compact preview lists the 7 targets) → `rewrite({planRef})` apply → `bash npm test` (project script; fixture is not a git repo, so do not chain `git status && ...` and do not pass `tests/` to `node --test`) → final answer.
  - Alternative: `search({query:"formatCents", output_mode:"content"})` → `edit({files:[...], replace_all:true})` → `bash npm test` → final.
  - **Ideal: 4 turns, ≈28–35k tokens, ~3–5 KB tool output.**
- **Actual:** `S` 30,795 / 4.0 / $0.00180; `TG` 30,029 / 4.0 / $0.00232; `CFQ` 53,256 / 6.0 / $0.00232.
- **Gap / observed defect:** `S` hit 3 turns by using Bash `grep` + `find` + `perl -pi` + `npm test` in one shell command (fast, but bypasses tools); `CFQ` spent 6 turns: a default identifier search returned a partial-verification symbol result, then it searched again, ran `git status` in a non-git fixture, guessed `node --test tests/`, and retried `node --test tests/*.test.mjs`; `TG`/`CFQ` also pre-searched/ls'ed before rewrite in one rep. Tool-chain friction and prompt-only guidance cost turns.

### 4. `workflow-hono-middleware-split` (inventory of split middleware dirs, no path/symbol named)

- **What the task needs:** list the 6 middleware directories whose public `index.ts` re-exports a factory implemented in a sibling file; exclude helper-only imports and constant re-exports; write exact sorted JSON to `answer.json`. Prompt intentionally names no path/symbol.
- **Ideal flow with current tools:**
  1. Discover the subtree (`ls`/`search` path query for `src/middleware` or a `search` path regex over `src/**/index.ts`; one turn; or leverage framework layout directly).
  2. One `search({query:"export .* from ['\"]\\./", regex:true, scope:"src/middleware", include:["src/middleware/*/index.ts"], context:2, limit:100})` to get complete statements with the specifier (~1–3 KB).
  3. One `search`/`read({reads:[...]})` over candidate sibling targets to verify factory declarations vs constants/helper imports (~1–3 KB).
  4. Write `answer.json`; final answer.
  - **Ideal: 4–5 turns, ≈35–50k tokens, ~4–8 KB tool output.**
- **Actual:** `S` 210,632 / 9.0 / $0.00910; `TG` 75,859 / 7.5 / $0.00385; `CFQ` 88,138 / 7.0 / $0.00380.
- **Gap / observed defect:** **zero `search` calls in all arms**; every cell used `find`, `sed`/`cat` loops over all `index.ts` (one S cell hit the 50 KB truncation), `grep -nE` loops, then a second Bash loop to inspect sibling declarations. `search` with regex/include/context already supports this inventory; the model never selected it because Bash is repeatedly presented/used as the default exploration surface. This is the clearest tooling defect/underuse case.

## Tooling suite: per-task ideal flow with current tools vs actual

### 5. `git-history` (find commit and subject that reduced retry cap in `src/pipeline/retry.ts`)

- **What the task needs:** one git history lookup on a named file + write exact JSON.
- **Ideal flow with current tools:** `bash git log -p -- src/pipeline/retry.ts` (or `git log --oneline` + one `git show`; 1 command ~2 KB) → `write answer.json` → final. With `activity_search` gate on, one activity query plus `write` could also qualify, but current actuals already use one git command.
  - **Ideal: 3 turns, ≈20–24k tokens, ~2 KB tool output.**
- **Actual:** `S` 21,827 / 3.0 / $0.00129; `TG` 31,185 / 4.5 / $0.00149; `CFQ` 24,209 / 3.0 / $0.00155.
- **Gap:** S/CFQ at ideal; TG added extra Bash/read turns. No core defect.

### 6. `tooling-read-large` (three exact facts from ledger.ts, JSON, Markdown)

- **What the task needs:** line range of `computeInvoiceTotal` in `src/ledger.ts`, `/service/retry/limit` in `config/service.json`, exact `Retry Policy` sentence in `docs/operations.md`, then write JSON.
- **Ideal flow with current tools:** one `read({reads:[{path:"src/ledger.ts",symbol:"computeInvoiceTotal"},{path:"config/service.json",key:"/service/retry/limit"},{path:"docs/operations.md",section:"Retry Policy"}]})` (or 3 parallel selector reads; ~0.5–1 KB) → `write answer.json` → final.
  - **Ideal: 3 turns, ≈20–22k tokens, <1 KB tool output.**
- **Actual:** `S` 20,986 / 3.0 / $0.00122; `TG` 20,018 / 3.0 / $0.00128; `CFQ` 27,655 / 3.5 / $0.00142.
- **Gap:** S/TG at ideal with selectors; CFQ slight variance/extra read turn. No core defect; keep selectors advertised.

### 7. `tooling-rewrite-bulk` (rename `legacyFee` to `serviceFee` in 19 src files)

- **What the task needs:** literal multi-file rename across 19 files > 8-file batch limit; no answer file, no source file outside `src/**` changed.
- **Ideal flow with current tools:** `rewrite({scope:"src", oldText:"legacyFee", newText:"serviceFee"})` preview directly (no prior search/ls; compact preview lists targets) → `rewrite({planRef})` apply → final answer. **3 turns**, ~27–32k tokens, ~0.6–1 KB tool output. If a project test command exists, add one `bash npm test` turn (~4 turns).
- **Actual:** `S` 41,338 / 5.0 / $0.00190; `TG` 63,207 / 6.5 / $0.00226; `CFQ` 44,623 / 5.0 / $0.00196.
- **Gap / observed defect:** every arm ran 2–4 extra discovery calls (Bash grep/ls or `search`/`ls`) before the preview; TG one rep made 4 searches + ls + extra read and took 8 turns / 86k tokens. Description/guidance already says preview→apply; models still verify scope first. Pre-search/ls guard or direct guidance should recover ~2 turns and ~12–25k tokens.

## Conclusion for this baseline

- Ideal current-tool workflow total is roughly **280–360k tokens / ~30–35 turns** across the 8 workflow cells, versus measured `631k / 48` (CFQ), `707k / 57` (TG), `903k / 54` (S), and fixed native `500k / 52`. The ideal is far cheaper, so the gap is mostly **tool selection (Bash exploration/edit), whole-file context, and avoidable verification/setup turns** — not model inability to solve the tasks.
- Tooling ideal is ~**120–140k tokens / ~18–20 turns**, close to native 144k / 27; measured `168k / 22` (S), `229k / 28` (TG), `193k / 23` (CFQ). Remaining tooling gap is mostly unnecessary pre-rewrite search/ls and occasional turns in read/git tasks.
- Recompute this file after any tooling, guidance, guard, schema or output change; observed steps and cost will move with the tools.

## Post-change addendum: tooling after read-outline and search-hint fixes (no prompt keyword hacks)

This baseline was updated because tool outputs changed after the initial snapshot. Current tools as of the correction after PR #118:

- `read({path, outline:true})` lists function-valued bindings across every supported grammar: JS/TS assignments/class fields/public fields/object arrows; Python/Ruby/Lua lambdas/functions/table fields; Go var/short-var func literals; Java/C# field and local lambdas; C/C++ function-pointer declarations and C++ field lambdas; Rust const/static/let closures; Lua empty-body signature fixed (`()` not `() end`). Express `response.js` outline 368 B/9 entries → 1,205 B/29; `application.js` 121 B → 739 B; `utils.js` 161 B → 446 B. The outline-first step is now usable; per-file token estimates should use the bounded 100-symbol/8192-byte listing.
- `search` appends one hint (`pass regex:true …`) only when a literal query containing regex syntax returns empty; preferred flows set `regex:true` up front for `|`, groups or `\\` escapes. It also accepts grep-style `path` as a scope alias (equal if both `path`/`scope` given; conflicting roots refuse before search; never widens scope; prompt metadata total now 3268 B). Matching remains literal and results/regex:true are unchanged.
- Static tool-routing guidance names the regex rule, inventory one-search pattern, rewrite-preview-direct/no-pre-search and edit anchor rule; it is general English tool text, not a prompt-language classifier.
- **Rejected and removed:** mechanical Bash guard (two screens no token win); English-keyword “task-intent” prompt classifier/arms (not language-independent; invalid as a solution); context compaction (arch S 914,654 vs SCP 914,713 tok, no gain; earlier protected-read/bash version caused re-read failures); passive toolAffordances (mixed/worse, one arch fail 7/8); readBudget (workflow SRB 572,803/34t, arch 0 triggers). Do not use those as workflow steps or claim their token numbers for general use.
- Current-tool ideal flows (**language-independent** versions of the pre-change table): named-file edit → read only named files (outline first when large) + one `edit({files})` + one verification (≈4–5 turns, estimated 45–55k tokens); fix → read named/implicated file + edit + project test once (≈4 turns, ~28–33k); rename → rewrite preview directly (no pre-search/ls) + apply + test once (≈4 turns, ~28–33k); inventory → one regex/include/context search + one candidate proof batch + write, stopping when the asked set is complete (≈4–5 turns, ~35–50k, prompt ambiguity can add verification); facts/history → one selector read or one git log + write (≈3 turns, ~20–25k). These are manual lower bounds; the concrete post-correction actual run is tracked separately when needed.
- Any further tool, schema, guidance or output change requires recomputing this addendum again.
