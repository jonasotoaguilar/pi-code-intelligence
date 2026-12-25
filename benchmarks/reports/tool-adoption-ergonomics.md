# Tool adoption ergonomics: edit replace_all, read selectors, rewrite, search scope and activity

Date: 2026-12-25. Iterative benchmark cycle under the owner-authorized **$5** cycle budget. Three live runs (140 cells total, 140/140 verified, **$0.424813** spent): tooling cycle 1 (42 cells), tooling cycle 2 after fixes (42 cells), workflow validation cycle 3 (56 cells). Model/provider: `opencode-go/deepseek-v4.1-flash` / `opencode-go`, thinking high, host 1.10.0, 2 repetitions per cell, `--approve-workspaces`, `--keep-raw`.

## Fixes implemented

1. **`edit` `replace_all` placement** — prose said file-item level but the handler silently ignored `replace_all` placed inside `edits[]`, so the host refused multiple occurrences as non-unique. Now a consistent nested `replace_all` is normalized up to the file item/top level and stripped before host delegation; mixed true/false, conflicting or non-boolean values refuse by name before any file is touched. Descriptions/guidelines show `replace_all` beside `edits` with exact batch examples.
2. **`read` selector guidance/schema** — `section`, `key`, `symbol` now carry parameter descriptions; guideline triggers name `outline:true` for big/unknown files, `reads[]` batches, `section` for headings, `key` for JSON/YAML/TOML, and `symbol` for definitions.
3. **`rewrite` bridge + trigger** — description and new promptSnippet/promptGuidelines state: use `rewrite` preview→`{planRef}` apply for a multi-file rename/AST rewrite across unknown or many files (what a python/sed loop would do); use `edit files[]/replace_all` for one/few known files.
4. **`activity_search` once per task** — description + prompt metadata + routing guidance + strict-rule activity section state: make `activity_search` the FIRST tool call of every task, even read-only/direct-file tasks; empty/unavailable is cheap and fine; never skip; follow useful refs with `activity_get`.
5. **Search scope root bug** — `retrieve.ts` narrowed `authorizedScope.readRoots` to the scope path whenever `scope` was supplied, so CIE denied its own workspace (`denied (outside-scope)`) and `read symbol` failed for the same reason. It now keeps the caller's workspace read roots (scope still filters every emitted item and textual/knowledge paths/scopes) with a regression test.
6. **General routing guidance** — `tool-routing` prioritizes `search` as primary exploration, requires `regex:true` for alternation/groups, `output_mode:files_with_matches` for sets, file-item `replace_all`, python/sed→edit/rewrite bridge, read selector triggers, Stop/coverage honesty, and conditional activity first-call rule.
7. **Tooling benchmark suite** — new `tooling` suite (3 tasks): `git-history` (reused verbatim), `tooling-rewrite-bulk` (19 files > 8-file edit batch), `tooling-read-large` (182-line ledger + nested JSON key + Markdown section). All 832 benchmark tests pass; dry-run exit 0.

## Results

### Tooling suite cycle 2 (post-fix; 42/42 verified, $0.085977; 3 tasks × 2 reps)

| Arm | Pass | Cost | Turns | Tokens | Search share | Activity calls |
|---|---:|---:|---:|---:|---:|---:|
| `TG` (search-only + general guidance) | 6/6 | **$0.009594** | 25 | 219,099 | 100% | 0 (gate off) |
| `QB` (search-only + strict) | 6/6 | $0.010807 | 27 | 238,888 | 86% | 0 (gate off) |
| `S` (stock) | 6/6 | $0.011341 | 27 | 246,048 | 17% | 0 (gate off) |
| `CFTG` (all gates + guidance) | 6/6 | $0.012181 | 24 | 252,498 | 100% | 6 search + 2 get |
| `CF` (all gates) | 6/6 | $0.013138 | 27 | 284,563 | 75% | 6 + 2 get |
| `CFQ` (all gates + search-only) | 6/6 | $0.014215 | 27 | 276,438 | 100% | 6 + 4 get |
| `CFB` (all gates + strict) | 6/6 | $0.014702 | 28 | 316,002 | 100% | 6 + 5 get |

Key adoption outcomes (cycle 1 → cycle 2):
- **Activity:** 21/24 → **24/24** activity-capable cells called `activity_search` (every task, both reps; including the direct-read task that previously skipped); cycle 3 workflow confirmed **32/32** activity-capable cells.
- **Rewrite:** cycle 2 tooling **14/14** rewrite-bulk cells used rewrite preview+apply (2 calls each; total 28 rewrite calls) after the task and description bridge; cycle 3 workflow also used it in 3 refactor cells (6 calls).
- **Read selectors:** cycle 2 used `symbol` 6, `section` 5, `key` 3, `reads` batch 4 (cycle 1 used `outline` 4 times in CFB r0, S r0/r1 and TG r1); `read symbol` failures **0** after the scope fix.
- **Search:** structural denials/fallback errors **0/0** (cycle 1 had many scope-denial errors); search was correctly skipped on direct known-file read tasks in some arms (decision-based guidance).
- **Edit (cycle 3 workflow):** 77 valid file-level `replace_all` placements, **0 misplaced/nested `replace_all`**, only 1 genuine oldText mismatch and 1 malformed edits entry (both unrelated to placement), versus repeated placement refusals in the prior matrix.

### Workflow validation cycle 3 (56/56 verified, $0.245973; 4 tasks × 2 reps)

| Arm | Pass | Cost | Turns | Tokens | Search share | Activity (32 cells total across CF*) |
|---|---:|---:|---:|---:|---:|---:|
| `TG` | 8/8 | **$0.030502** | 55 | 838,129 | 43% | gate off |
| `CFQ` | 8/8 | $0.031124 | **45** | **670,166** | 20% | 8/8 search |
| `CF` | 8/8 | $0.031331 | 46 | 735,084 | 0% | 8/8 search |
| `CFB` | 8/8 | $0.033354 | 51 | 838,256 | 71% | 8/8 search |
| `S` | 8/8 | $0.035094 | 57 | 911,889 | 0% | gate off |
| `CFTG` | 8/8 | $0.036753 | 51 | 839,234 | 45% | 8/8 search |
| `QB` | 8/8 | $0.047815 | 70 | 1,531,404 | 85% | gate off |

All 56 workflow cells passed; all 32 activity-capable cells called `activity_search`; no timeouts/errors.

## Turn/thinking evidence

- **Rewrite trigger works when the task actually rewards it.** On 19-file rename, thinking says *“rewrite is apt”*, *“preview then apply”*, *“Both style? rewrite is suited”*; all arms chose 2-step rewrite instead of 3 edit-batch calls. On the old 7-file workflow refactor, some cells still chose `edit batch` (one call) and some chose `rewrite` (2 calls) — the reasoning matches the cost trade-off.
- **Activity wording mattered.** Cycle 1 thinking: *“Start with activity_search per instructions”* on history/rewrite tasks, but direct-read cells omitted it. After rewording to FIRST tool call even for read-only tasks, cycle 2/3 had 56/56 activity-capable cells call it. CFTG used `activity_get` on two refs in cycle 1 git-history and CFB/CFQ used `activity_get` in cycle 2.
- **Edit placement reasoning is gone.** Prior thinking repeatedly asked *“replace_all flag apparently not honored when in files?”* and fell back to codemode; after normalization, zero misplaced placements in 56 workflow cells. Only one oldText mismatch remained (genuine).
- **Search scope bug was a tool defect, not model refusal.** Cycle 1 searches with `scope` returned *“structural-failed: denied (outside-scope)”*; thinking said *“structural provider failed”* and fell back to grep/bash. After the readRoots fix, `read symbol` and scoped search succeeded (0 errors in cycles 2–3).
- **Search is primary only where context is unknown.** General guidance `TG` achieved lowest workflow cost with 43% search share; strict `QB` forced 85% search share and the highest cost (70 turns, $0.047815), mostly on tasks where direct reads/edits were cheaper. Decision-based guidance (“search when anchors/relations/sets unknown; direct read/edit when files are known; stop on complete-within-scope”) outperformed unconditional prohibition. Search-only surface without guidance (`CF` workflow) sometimes used zero search but still passed cheaply; the guidance arms show the intended adoption path.

## General guidance extracted (project-independent)

1. **Exploration is Context Engine:** use `search` first only when anchors/relations/sets are unknown or the file set is large; if the task names exact files/symbols, go direct with `read`/`edit`. Stop when `Stop: complete-within-scope` has no limits/unresolved; never loop search per package/anchor in codemode.
2. **Bridge thoughts explicitly:** python/sed/cat/grep/sed loops → `search` (explore), `read` with `reads[]`/`outline`/`symbol`/`section`/`key` (read), `edit({files, replace_all})` (known files), `rewrite` preview→apply (unknown/many files or AST rewrite). Bash remains for builds, tests, git status/branch/diff and scripts.
3. **Tool ergonomics beat prohibitions:** make placement obvious and tolerant (nested `replace_all` normalized), attach parameter descriptions, show `regex:true`, return decisive Stop/coverage, and fix scope bugs before asking the model to trust a tool.
4. **Activity once per task:** make it the first tool call when `repositoryActivity` is enabled, even for read-only/direct-file tasks; empty/unavailable is cheap; follow refs with `activity_get`. With one clear rule, 56/56 enabled cells adopted it.
5. **Measure outcome + trajectory:** pass/verified, cost, turns, tokens, feature adoption (rewrite preview/apply, selectors, batch replace_all, activity/get), structural/search errors, and thinking rationale. Pass alone hides adoption and tool defects.

## Native baseline comparison (A vs system arms, 2 reps)

Workflow: 4 tasks × 2 reps = 8 cells/arm, all 8/8 verified. Tooling: 3 tasks × 2 reps = 6 cells/arm, all 6/6 verified. Total comparison cost $0.149933; tokens/cost are provider-reported session totals; wall is sum of per-cell wall times.

| Suite | Arm | Pass | Cost | Δcost | Turns | Δturns | Tokens | Δtokens | Wall sum | Δwall |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| workflow | A native | 8/8 | $0.025587 | — | 52 | — | 499,569 | — | 212.8s | — |
| workflow | S product | 8/8 | $0.027766 | +8.5% | 45 | −13.5% | 647,985 | +29.7% | 179.7s | −15.5% |
| workflow | TG guidance | 8/8 | $0.029346 | +14.7% | 49 | −5.8% | 662,543 | +32.6% | 199.3s | −6.4% |
| workflow | CFQ all gates | 8/8 | $0.028644 | +12.0% | 44 | −15.4% | 660,421 | +32.2% | 179.1s | −15.8% |
| tooling | A native | 6/6 | $0.007512 | — | 27 | — | 144,065 | — | 66.3s | — |
| tooling | S product | 6/6 | $0.010035 | +33.6% | 26 | −3.7% | 230,686 | +60.1% | 73.0s | +10.1% |
| tooling | TG guidance | 6/6 | $0.009155 | +21.9% | 24 | −11.1% | 209,115 | +45.2% | 63.1s | −4.8% |
| tooling | CFQ all gates | 6/6 | $0.011888 | +58.3% | 25 | −7.4% | 262,448 | +82.2% | 72.0s | +8.6% |

**Verdict:** on these saturated suites (all arms pass), the system does **not** yet beat native on cost/tokens: it uses ~30–32% more tokens and 8–12% more cost on workflow (native is cheapest), while saving 13–15% turns and ~15–16% wall time in S/CFQ. On the small tooling tasks only TG improves turns/wall (11%/5%) but costs +22% and +45% tokens; S/CFQ are more expensive/tokens and slower wall. No accuracy/effectiveness separation is measurable because native passes all tasks too. Search/activity/rewrite value needs harder non-ceiling tasks (where bash misses/loops) and output/prompt overhead reductions before claiming cost efficiency. CFQ activity fired only on git-history (1 call), confirming the conditional applicability policy; read-large skipped it.

## Remaining questions

- No production default promotion of general guidance or `repositoryActivity` is made here; the `tooling` suite and cycle data are the evidence base.
- `rewrite` still costs two calls; in simple known-file renames `edit` batch remains cheaper (correct behavior), so trigger only for unknown/many-file/AST rewrites.
- `activity` on the `tooling` fixture reports `unavailable` when no git repo is present (expected cheap outcome); `git-history` exercises the hit path with real commits.
- Cumulative this cycle: **$0.424813 of $5**, 140/140 verified cells; no additional live spend is needed for this report.
