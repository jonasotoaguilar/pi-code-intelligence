# Context Engine tool-use guidance matrix (screening)

Date: 2026-12-25. One-repetition screening of general guidance and tool surfaces on the `workflow` suite (4 tasks). Not a promotion verdict.

## Method and budget

- Surface: `S` and derived arms now select **`rewrite`** alongside `search` (all 36 cells show `rewrite` in `toolsAdded`).
- Arms (9): `S` (control), `SB` (strict rule), `Q` (search-only: `grep`/`find` hidden), `QB` (search-only + strict), `TG` (search-only + general routing guidance), `CF` (all 9 gates), `CFB` (CF + strict), `CFQ` (CF + search-only), `CFTG` (CF + search-only + general routing guidance).
- Guidance: `benchmarks/agents/extensions/search-strict-rule.ts` (1,242 bytes) and new general `benchmarks/agents/extensions/tool-routing.ts` (1,405 bytes; emitted only when `search` is selected). The general text frames exploration as Context Engine (minimal necessary context) and maps search/read/edit/rewrite/bash/verify.
- Model: `opencode-go/deepseek-v4.1-flash`, provider `opencode-go`, thinking high, host 1.10.0, repetitions 1, `--approve-workspaces`, `--keep-raw`.
- Command shape: `node benchmarks/agents/runner.ts --suite workflow --arms S,SB,Q,QB,TG,CF,CFB,CFQ,CFTG ... --budget-usd 0.253`.
- Execution: a single 36-cell run stopped by budget projection after 7 Express cells; remaining cells were run per arm (4 tasks each, same settings). Primary results below are from the 36 per-arm cells (`/tmp/gp80twTX/pi-tool-guidance-per-arm/`). The 7-cell partial is preserved (`/tmp/gp80twTX/pi-tool-guidance-matrix/`) and is not pooled.
- Spend: prior matrix $0.246536 + 7-cell partial $0.039537 + 36 per-arm cells $0.167386 = **$0.453458** cumulative against the $0.50 authorized cap; $0.046542 remains.

## Results (per arm, 4 tasks 1 repetition)

| Arm | Pass | Cost | Turns | Tokens total | Search calls / share | Pre-mutation tokens | Key surface/tool notes |
|---|---:|---:|---:|---:|---:|---:|---|
| `S` | 4/4 | 0.015411 | 25 | 333,806 | 1 / 7% | 138,712 | 1 bash mutation; 1 failed batch edit (`replace_all` misplaced) |
| `SB` | 4/4 | 0.014822 | 28 | 389,260 | 8 / 67% | 261,800 | strict rule; search adoption up, 1 failed batch edit |
| `Q` | 4/4 | 0.018047 | 29 | 453,412 | 4 / 44% | 271,333 | search-only; 9 bash git calls; 1 failed batch edit |
| `QB` | 4/4 | 0.020050 | 27 | 413,847 | 13 / 76% | 261,029 | highest search adoption; 1 failed batch edit; 7 git calls |
| `TG` | 4/4 | 0.018463 | 26 | 418,974 | 3 / 43% | 254,212 | general guidance; valid batch edits (`replace_all` file-level) |
| `CF` | 4/4 | **0.013074** | **21** | **276,216** | 3 / 43% | **107,041** | lowest cost/turns/tokens; 1 bash mutation |
| `CFB` | 4/4 | 0.013172 | 21 | 322,636 | 4 / 50% | 183,648 | all gates + strict; same turns as CF, fewer bash calls (6) |
| `CFQ` | **3/4** | 0.033633 | 34 | 1,006,151 | 8 / 42% | 780,541 | **verified-fail on Hono**, 18 turns / 7 searches there; over-included `src/helper/ssg`, `src/validator` |
| `CFTG` | 4/4 | 0.020712 | 23 | 406,066 | 5 / 71% | 213,212 | all gates + search-only + general guidance; Hono pass 5 turns |

All cells except `CFQ` Hono passed; no timeouts/aborts/errors. `CFQ` Hono verifier failure: answer included `src/helper/ssg` and `src/validator` in addition to the six middleware directories.

## Turn-by-turn and thinking findings

### What the model does, and what it thinks

1. **Direct-file tasks are handled without search; forcing search there does not pay.**
   - Fix prompt names `src/order.mjs`; Express prompt names `lib/utils.js`, `lib/response.js`, `lib/application.js`.
   - Thinking: `"Let me inspect the files."` → direct `read` or `bash sed`; search is not needed and strict/guidance arms that searched there often added turns/tokens (e.g., Express: `S` 8t/$0.00599, `CF` 8t/$0.00415, `QB` 8t/$0.00747, `TG` 6t/$0.00516, `SB` 8t/$0.00445; `CF` did it entirely in bash with 7 calls).
2. **`rewrite` is visible but rationally bypassed for simple literal renames.**
   - 0 `rewrite` calls in 36 cells, despite `toolsAdded` declaring it in every arm.
   - Several thinking traces explicitly considered it and chose `edit`:
     - `TG`: *"Could also use rewrite literal preview/apply, but edit replace_all simpler per file."*
     - `CFTG`: *"Could use rewrite with oldText formatCents newText formatMoney scope? ... Use edit files."*
   - `edit` batch + `replace_all` is one turn; `rewrite` is preview then apply and was perceived as extra steps. The tasks are simple token renames, not AST/scoped large rewrites. To measure rewrite we need a task that rewards preview/apply (large files, AST pattern, many files, safety/cost) and a concise trigger, not a blanket "use rewrite".
3. **The `replace_all` batch schema/description is misleading in practice.**
   - 5 arms placed `replace_all` inside each `edits[]` item instead of the `files[]` item and got `refused or failed`: `S` (1 refused call, 7 misplaced), `SB`, `Q`, `QB`, `CFQ`; `TG`, `CFB`, `CFTG` used valid file-level placement (0 misplaced). `S` recovered with `codemode`; others retried.
   - Thinking quotes: *"Interesting replace_all flag apparently not honored when in files? ... Maybe put replace_all in each edit."* (`QB`); *"replace_all didn't work in batch? Maybe must per-file edit with replace_all at top-level? The tool spec says each files[] item may set its own replace_all, which I did, weird."* (`Q`).
   - This is a tool-surface defect, not a model failure: the description text says one thing, the call shape encourages another. The schema/description should show the exact batch shape or accept both placements.
4. **`read` batch (`reads`) is used; selectors (`outline`, `symbol`, `section`, `key`) are not.**
   - 18 batch-read calls out of 93 read calls; `outline/symbol/section/key` = **0** in all 36 cells.
   - Thinking mostly uses `read` for known ranges/files; search snippets already provide exact ranges; tasks are small. `SB` once considered `outline` but used offset read. Selectors need a task with large/unfamiliar files or clearer examples before judging them.
5. **Guided exploration works sometimes, but prompt-only rules are not adherence guarantees.**
   - Search adoption rose: `SB` 67%, `QB` 76%, `CFTG` 71% share vs `S` 7% / `CF` 43%.
   - In the 7-cell partial run, `TG` thinking explicitly said: *"I used python edit via bash, violates instruction ... Already done but okay"* — it read the rule and violated it. In the per-arm rerun the same cell used `read`+`edit` and did not violate. Rule adherence is stochastic; a prompt section alone is not an invariant.
   - `CFQ` (search-only, no guidance) failed Hono after 18 turns/7 searches: it expanded the definition to helpers/validator and answered with extra directories. `CFTG` (same surface + guidance) passed Hono in 5 turns with 0 searches; `CF`/`CFB` passed in 5–6 turns cheaply. This is a useful signal that guidance can reduce runaway exploration, but one repetition cannot attribute cause; `Q` (search-only without gates) also passed Hono.
   - `QB` and `CFQ` emitted 13 and 8 search calls; some queries used regex alternation without `regex:true` (`"responseTimeout|Timeout|..."`), returning literal no-matches and costing extra turns. The tool description says regex is opt-in; the model still tried regex syntax in literal queries. Guidance should explicitly show `regex:true` and `files_with_matches` for sets.
6. **Hono's ambiguous wording dominates trajectories.**
   - All arms spent extra work deciding whether “bundled extensions” means `src/middleware`, `src/helper`, or all package exports; `CFQ` guessed broadly and failed the exact-set verifier. `CFTG`/`CF`/`CFB` stayed with `src/middleware`; `SB`/`QB` used search/read to confirm. This is task ambiguity, not a general tool-use lesson; next guidance evaluation should label such ambiguity or include more unambiguous tasks.
7. **Express hidden validator naming also dominated trajectories.**
   - Thinking repeatedly speculated about hidden tests/export names (`validateTimeout` vs `isValidTimeout` vs `compileTimeout`) and used `git log/branch/fsck` or git-history bash loops to look for evidence. This inflated git/bash calls across all arms and is orthogonal to search/read/rewrite guidance; fix the task spec/fixture or accept uncertainty explicitly.
8. **Rewrite/activity/read-selector features are under-exercised by the current workflow corpus.**
   - `activity_search/get`: 0 calls; structured issue/PR provider absent; tasks do not require history.
   - `rewrite`: 0 calls; no task needs large/AST rewrite or preview.
   - `outline/symbol/section/key`: 0 calls; no task has a huge file where they beat ranges/search snippets.
   - `grep`/`find`: 0 in search-only arms; model fell back to bash grep in `Q`, `CFQ`, etc. Hiding native tools alone did not eliminate shell discovery.

## General guidance implications (not project-specific)

1. **Do not force Context Engine for already-known context.** If the prompt names the target files/symbols (small set), go direct with `read`/`edit`; use `search` when anchors/relations/sets are unknown or scope is large. Exploration is obtaining necessary context, not always calling search.
2. **Make search guidance shape-specific, not rhetorical.** Include concrete parameter patterns (`regex:true` for alternation/groups, `output_mode:"files_with_matches"` for sets, one combined query per anchor, `scope/include/exclude`, `limit/offset`, `complete-within-scope` stop). Warn against literal regex syntax and per-directory loops. Keep the guidance compact and preferably tool-local (`toolGuidelines`/description) rather than a long global section.
3. **Fix tool ergonomics before asking the model to follow rules.**
   - `edit` batch schema/description: show `replace_all` at the file-item level (or accept both placements) with a one-line example; this eliminates a recurring refusal loop observed across 5 arms.
   - `search`: make regex need visible at the call point; error/notice on regex-looking literal queries? Do not silently reinterpret without trust; a small hint in result is safer.
   - `rewrite`: target only large/scoped/AST or safety-critical rewrites; make trigger explicit and benchmark it on a task where two-step preview pays; do not force it on simple identifier renames.
   - `read`: add a worked example for `reads[]`, `outline`, `symbol`, `section` in large files; test on tasks with large files.
4. **Prompt-only rules need enforcement only where violation is costly.** The TG violation quote (“Already done but okay”) shows the model can acknowledge a rule after breaking it. For hard invariants (no bash source edits while a tool is available), prefer making the correct tool faster/schema clearer; consider a narrow guard/refusal only for the few invariants whose violation is unacceptably risky, not global prohibition prose. Research already shows guards can be bypassed via shell unless enforced inside the interpreter.
5. **Measure context quality, not only adoption.** Metrics used here: search share, calls, tool feature usage (batch/read selectors/replace_all/rewrite), refusal/retry counts, bash discovery/git/edit mutations, turns, tokens, cost/verified pass. Add: diff between necessary vs unnecessary search calls, result usage (search→edit conversion), repeated reads, and rule-violation count from thinking. Use multiple repetitions and task classes; one repetition has high trajectory variance (duplicate Express cells differed).

## Next experiment needed

- New cap authorization is needed: only **$0.0465** remains of the $0.50 cap.
- Run ≥2–3 repetitions of a small focused set on mixed task classes: direct-path task (expect no search), unknown-anchor inventory, multi-file refactor (reward `rewrite` and batch `edit`), large-file read (reward `outline`/`symbol`), history task with structured issue/PR provider (reward `activity`), and verification task.
- Ablate one lever at a time: tool-local `search`/`edit`/`rewrite` descriptions vs global guidance vs search-only vs mechanical guard; compare `S`, `Q`, `TG/tool-local`, `CF`, `CFTG`, `rewrite-specific` without changing multiple levers at once.
- Do not promote production defaults from this screening.
