# Tool Orchestration / Code Mode exposure experiment

Date: 2026-12-25. Branch `feat/tool-orchestration` from `99b031e`. Model/provider `opencode-go/deepseek-v4.1-flash` / `opencode-go`, thinking high, host 1.10.0, `--approve-workspaces --keep-raw`. Native `A` fixed baseline unchanged.

## What was investigated

- Native Pi Code Mode already provides the sandboxed runtime, `tools.<name>` bindings, `text/image/return`, discovery (`ALL_TOOLS`, `searchTools`, `describeTool`, `api()`), exposure modes (`codemode.mode` `on`/`only`, `inlineBudget`), `outputSchema`/`structuredContent`, `store/load` session-branch state, nested tool calls (`parentToolCallId`), `executeTool`, worker/time/output limits, and hook/consent boundaries. No custom runtime is justified.
- Gentle-Shell already appends thin-orchestration `CODEMODE_GUIDELINES` (coherent objective per script, `Promise.allSettled()` by independence, check per-result failure fields, non-transactional side effects, return evidence not noise, no polling, discovery via search/describe) and nested-call observability when present; the plugin must not duplicate these.
- External harnesses/studies were cloned/updated under `~/dev/upstream`; detailed third-party notes stay only in gitignored `docs/research/TOOL_ORCHESTRATION_RESEARCH.md` per repository naming policy. Key takeaways: discovery inside scripts avoids definition bloat; structured values matter; persistent state/partial recovery is valuable; security differs across runtimes; model/cost/caching effects are large and task-dependent.

## Product changes in this slice

1. **Benchmark exposure arms and native settings support**
   - Runner writes optional `arm.agentSettings` to isolated `<agent-dir>/settings.json` (tested only for new arms; existing arms unchanged).
   - `CN`: product surface without `codemode` — direct tool-calling/native surface.
   - `CO`: product surface with native Pi `codemode.mode="only"` — code-only (direct tools hidden from the model, listed in the codemode section and callable only through scripts).
   - Both selectable on workflow/tooling/arch/hard; default plans unchanged; tests added.
2. **Structured programmatic output for search**
   - `search` now declares `outputSchema: ExploreResultSchema`. Structural routes (which already returned `structuredContent` as `ExploreResult`) now resolve to structured values inside `codemode` scripts instead of text; text/path routes without structuredContent continue to resolve to text by Pi's native fallback.
   - No tool/text changes for direct model callers; tests updated (search/contracts 102/102). This is the first step of the outputSchema audit; activity tools remain to be covered.

## Exposure screen (1 rep, 4 workflow tasks + 3 tooling tasks; all 13/13 verified)

| Suite | Arm | Surface | Tokens | Cost | Turns | Wall | Codemode calls |
|---|---|---|---:|---:|---:|---:|---:|
| workflow | `S` | Hybrid (product, mode on) | 352,646 | $0.013386 | 27 | 77.1 s | 0 |
| workflow | `CN` | Direct/native (no codemode tool) | **271,585** | **$0.013337** | **24** | **62.1 s** | 0 |
| workflow | `CO` | Code-only (mode only) | 385,201 | $0.017698 | 26 | 91.0 s | 22 |
| tooling | `S` | Hybrid (product, mode on) | **91,338** | **$0.004739** | **12** | **24.1 s** | 0 |
| tooling | `CN` | Direct/native (no codemode tool) | 108,696 | $0.004848 | 14 | 29.1 s | 0 |
| tooling | `CO` | Code-only (mode only) | 114,627 | $0.005955 | 15 | 31.8 s | 12 |

Observations:
- Code-only **did adopt Code Mode** (22 codemode calls in workflow, 12 in tooling, all cells) but was the worst on tokens/cost/wall in both suites. Forcing the interface is not a win on these tasks.
- Direct/no-codemode `CN` had the lowest workflow tokens/turns/wall (cost essentially equal to S) but was worse on tooling; Hybrid `S` was best on tooling and close on workflow. No single exposure strategy dominates across task types; this supports per-model/role/task policies rather than a global code-only default, and none is promoted from 1 rep.
- Workflow fragments: S had 17 bash calls vs CN 14 bash + 5 grep + 1 ls; CO nested scripts performed bash/edit/read/grep calls but paid extra codemode round trips and script payloads.

## Pending from the brief (next slices)

- Finish `outputSchema`/structured output audit (`activity_*`, `read` selector/list forms, `edit` no structured value; preserve coverage/truncation/provenance fields).
- Tool contract corrections: `edit` per-item `edits[]` operations (text/range/symbol), remove top-level `files` and fold heterogeneous/multi-file semantics carefully into `rewrite` only where justified, single canonical `search` vocabulary/field audit (no aliases), regex auto-detect/fallback evaluation, internal defaults for low-use fields (`ignoreCase`, `exclude`, `offset`), richer multiline/statement search consideration.
- Code-first selective exposure (some direct, some codemode/deferred) and role-aware policies; prompt/example experiments with Pi/Gentle-Shell rules; state-reuse experiments on `store/load` + Context Reuse invalidation; nested-call hook/evidence/freshness audit; harder/follow-up task suites and a second model (Muse Ember); full multi-rep benchmark matrix.
- No exposure strategy/default change was made in this slice.

## Post-change matrix (commit `1382ce9`, after edit/read contract redesigns, outputSchema fixes, prompt guidance)

1 rep per cell, same model/provider/thinking/working options as the screen above; native `A` fixed baseline untouched. All cells verified. `hard` does not register arm `S`; it was run with `CN,CO`.

| Suite | Arm | Verified | Tokens | Cost | Turns | Wall | Codemode calls |
|---|---|---:|---:|---:|---:|---:|---:|
| workflow | `S` | 4/4 | 350,187 | $0.016165 | 26 | 72.3 s | 1 |
| workflow | `CN` | 4/4 | 310,110 | $0.013652 | 28 | 82.5 s | 0 |
| workflow | `CO` | 4/4 | **211,244** | **$0.011232** | **19** | **54.4 s** | 15 |
| tooling | `S` | 3/3 | **102,074** | **$0.004873** | **13** | **24.1 s** | 0 |
| tooling | `CN` | 3/3 | 101,387 | $0.004911 | 14 | 30.9 s | 0 |
| tooling | `CO` | 3/3 | 119,141 | $0.005616 | 15 | 33.2 s | 12 |
| arch | `S` | 8/8 | 976,134 | $0.046483 | 50 | 209.4 s | 0 |
| arch | `CN` | 8/8 | **878,591** | **$0.041863** | 51 | **189.7 s** | 0 |
| arch | `CO` | 8/8 | 959,430 | $0.051154 | 51 | 198.2 s | 43 |
| hard | `CN` | 4/4 | 430,874 | $0.019373 | 34 | 115.9 s | 0 |
| hard | `CO` | 4/4 | **197,520** | **$0.011286** | **22** | **74.2 s** | 18 |

Comparison to the pre-change screen (`S,CN,CO` on workflow/tooling):

- `CO` (code-only) improved sharply on workflow: 385,201→211,244 tokens (-45%), $0.017698→$0.011232, 26→19 turns, 91.0→54.4 s, with 15 codemode calls. It also beat `CN` strongly on `hard` (197,520 vs 430,874 tokens; 22 vs 34 turns; $0.011286 vs $0.019373). It was still worse than `S`/`CN` on tooling tokens/cost and worse than `CN` on arch tokens/cost.
- `S` stayed close on workflow tokens (352,646→350,187) and best on tooling; `CN` remained best on arch. No single exposure dominates across suites; no default role/model exposure change was made from 1-rep observations.
- Tool usage shifted with the new read schema: read calls dropped in favor of bash in several arms (e.g. workflow `S` reads 7→1; `CO` still uses nested reads). All runs remained verified; this is 1 rep and mixes edit/read/prompt changes, so multi-rep/model attribution is required before promoting any policy.
- **Correction — native comparison must normalize repetitions:** the fixed native `A` baseline is a 2-rep total (workflow 8/8: 499,569 tokens/$0.025587/52 turns/212.8 s; tooling 6/6: 144,065/$0.007512/27 turns/66.3 s), while the post matrix above is 1 rep per arm. Per-rep normalized native `A`: workflow 249,785 tokens/$0.012794/26 turns/106.4 s; tooling 72,033/$0.003756/13.5 turns/33.15 s.

| Suite | Arm | Tokens/rep | Cost/rep | Turns/rep | Wall/rep | vs native tokens | vs native cost | vs native turns | vs native wall |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| workflow | native `A` (fixed, /2) | 249,785 | $0.012794 | 26.0 | 106.4 s | — | — | — | — |
| workflow | `S` | 350,187 | $0.016165 | 26 | 72.3 s | +40.2% | +26.4% | 0% | −32.0% |
| workflow | `CN` | 310,110 | $0.013652 | 28 | 82.5 s | +24.2% | +6.7% | +7.7% | −22.5% |
| workflow | `CO` | 211,244 | $0.011232 | 19 | 54.4 s | **−15.4%** | **−12.2%** | **−26.9%** | **−48.9%** |
| tooling | native `A` (fixed, /2) | 72,033 | $0.003756 | 13.5 | 33.15 s | — | — | — | — |
| tooling | `S` | 102,074 | $0.004873 | 13 | 24.1 s | +41.7% | +29.7% | −3.7% | −27.3% |
| tooling | `CN` | 101,387 | $0.004911 | 14 | 30.9 s | +40.8% | +30.8% | +3.7% | −6.8% |
| tooling | `CO` | 119,141 | $0.005616 | 15 | 33.2 s | +65.4% | +49.5% | +11.1% | +0.2% |

Normalized reading: on workflow only `CO` beats fixed native per rep on tokens/cost/turns/wall; `S`/`CN` still spend more tokens/cost than native (faster wall, `S` equal turns). On tooling all product arms spend more tokens/cost than native per rep; `S` uses slightly fewer turns and less wall, `CN` is near native turns/wall, `CO` is heavier. `arch` and `hard` have no separate fixed native `A` baseline in this matrix (`hard` also lacks arm `S`); do not compare them to the workflow/tooling baseline. 1 rep and mixed changes remain insufficient for a default exposure policy.

## Product changes summarized

1. **Code Mode structured outputs:** `search` declares `ExploreResultSchema`; `activity_search`/`activity_get` declare outcome schemas; text fallback remains for unstructured results.
2. **`edit` contract:** one file per call, required `path` + non-empty typed `edits[]` (text `{oldText,newText,replace_all?}`, lines `{range:{startLine,endLine},content}` with documented newline/EOL/EOF rules, symbol `{symbol,part,content}` with required part and honest `interior` refusal). All items resolve against the original snapshot, overlap refusal, one atomic owned write (same-directory temp+rename preserving symlinks, mode, `SIGXFSZ`→EFBIG cleanup), legacy normalization, removed cross-file batch.
3. **`read` contract:** `path` required + optional non-empty same-file `reads[]` operations; omitted reads = native whole-file; items are `{offset?,limit?}`, `{outline:true}` optionally with offset/limit (range outline semantics, limit is line count), `{symbol}`, `{key}`, `{section}`; selectors validated before reading; old cross-file batch and top-level selector fields removed from schema, legacy normalized in `prepareArguments`; budget/order/labels and per-operation snapshots/annotation preserved; multiple files use separate calls or Code Mode.
4. **Exposure benchmark support:** isolated arm `settings.json` (`agentSettings`), `CN` (no codemode) and `CO` (`codemode.mode="only"`).

## Verification and caveats

- Full gates after read redesign (`1382ce9`): typecheck 0, boundaries 650 files/0 violations, unit 4525/4525, integration 301/301, smoke:pack ok; focused edit/read/contract/host integration suites passed.
- Independent edit verification confirmed symlink-preserving atomic write and default-signal RLIMIT integrity on `f792b33`; the combined symlink+limit and concurrent `EFBIG` probes passed. Final full integration suites are covered by the green full-gate run above.
- Not yet done: multi-rep runs and second model; code-first selective exposure; state-reuse and prompt-example experiments; hard `S` arm registration (not selectable in the suite's arm registry); rewrite multi-file consolidation remains as currently scoped (guidance updated, no extra heterogeneous batch added); search field audit recorded usage evidence (query/scope/limit/output_mode used; no synonym/alias reintroduced).

## Prompt-surface trim + conditional Codemode guidance screen (2 reps, commit `e12d661`)

Same model/provider/thinking; 2 repetitions per cell; native `A` fixed baseline is also a 2-rep total (workflow 8 cells, tooling 6 cells), so totals are directly comparable. Arms: `S` product hybrid; `CN` product without codemode; `CO` codemode-only; `SCG` S + benchmark `codemode-guidance` extension; `COG` CO + guidance. All workflow cells verified except `CN` 7/8 (one `turn-limit` on `repo-express-impl-timeout` rep 1); tooling 6/6 for every arm.

| Suite | Arm | Verified | Tokens | Cost | Turns | Wall | Codemode | Read | Bash | vs native tokens/cost/turns/wall |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| workflow | native `A` (fixed, 2 reps) | 8/8 | 499,569 | $0.025587 | 52 | 212.8 s | 0 | — | — | — |
| workflow | `S` | 8/8 | 772,535 | $0.032366 | 57 | 187.1 s | 2 | 14 | 41 | +54.6% / +26.5% / +9.6% / −12.1% |
| workflow | `CN` | 7/8 | 812,364 | $0.031064 | 68 | 191.3 s | 0 | 17 | 34 | +62.6% / +21.4% / +30.8% / −10.1% |
| workflow | `CO` | 8/8 | 611,893 | $0.028477 | 48 | 150.5 s | 40 | 22 | 40 | +22.5% / +11.3% / −7.7% / −29.3% |
| workflow | `SCG` | 8/8 | 1,091,751 | $0.035405 | 63 | 181.3 s | 3 | 7 | 32 | +118.5% / +38.4% / +21.2% / −14.8% |
| workflow | `COG` | 8/8 | **498,170** | **$0.022731** | **44** | **124.1 s** | 36 | 11 | 31 | **−0.3% / −11.2% / −15.4% / −41.7%** |
| tooling | native `A` (fixed, 2 reps) | 6/6 | 144,065 | $0.007512 | 27 | 66.3 s | 0 | — | — | — |
| tooling | `S` | 6/6 | 197,315 | $0.008996 | 26 | 48.7 s | 0 | 6 | 9 | +37.0% / +19.8% / −3.7% / −26.5% |
| tooling | `CN` | 6/6 | 183,721 | $0.009089 | 26 | 51.4 s | 0 | 7 | 9 | +27.5% / +21.0% / −3.7% / −22.5% |
| tooling | `CO` | 6/6 | 170,234 | $0.008285 | 26 | 52.2 s | 20 | 11 | 13 | +18.2% / +10.3% / −3.7% / −21.3% |
| tooling | `SCG` | 6/6 | 232,239 | $0.009771 | 29 | 54.2 s | 1 | 8 | 9 | +61.2% / +30.1% / +7.4% / −18.3% |
| tooling | `COG` | 6/6 | 226,275 | $0.010666 | 30 | 60.0 s | 24 | 14 | 13 | +57.1% / +42.0% / +11.1% / −9.5% |

Trim measurements (commit `e12d661`): search description 1783→1442 B (prompt total 3199→2858); edit delta 1152→948; read parameter description 312→160 B, read guideline 519→581 B (≤600) with multi-file guidance, read delta 871→781; bash delta 460→435; rewrite guideline 176→79 B; payload total 2537→2218 B (budget 2234). Focused 300/300, typecheck and boundaries 651/0 passed before the screen.

Interpretation:
- **Conditional Codemode guidance is not safe to promote globally.** It helps code-only on workflow in paired same-run comparison (`COG` vs `CO`: tokens −18.6%, cost −20.2%, turns −8.3%, wall −17.5%) and `COG` narrowly beats fixed native workflow totals across all four metrics; but it hurts tooling (`COG` vs `CO`: tokens +32.9%, cost +28.7%, turns +15.4%, wall +14.9%) and `SCG` is worse than `S` on both suites (workflow dominated by a 406,338-token Hono rep-1 outlier; tooling +17.7% tokens, +11.3% wall). Keep guidance benchmark-only (`SCG`/`COG`), no product emission.
- **Trims/read guidance effects are mixed and need a matched pre-trim 2-rep baseline before claiming a win.** Workflow/tooling 2-rep totals are higher than the fixed native totals except `COG` workflow; compared with the earlier 1-rep post-#122 screen, `tooling-read-large` improved per-rep (S 32,585→~25,855; CN 38,215→~26,806 tokens) with reads still used (1–4/cell) and fewer bash calls, but rep/model variance and other changes prevent causal attribution. Surface bytes are objectively lower with triggers/refusals preserved.
- `CN`'s single turn-limit failure (`repo-express-impl-timeout` rep 1) is an agent turn-limit outcome, not a tool refusal; no other arm failed.

## Roadmap implementation integrated matrix (2 reps, commit `793bef0`, after T1–T8)

Model/provider/thinking as above. Native `A` remains the fixed 2-rep baseline. Arms run after full implementation: `S` (stock product), `SOP` (S + `features.searchOperations` explicit typed operations), `SH` (S + `integration.hideTools:["grep","find","ls"]`), `GCR` (S + `features.contextReuse`). All tooling cells verified; workflow had provider-stream `inactivity-timeout` stalls recorded as non-verified, not product refusals.

| Suite | Arm | Verified | Tokens | Cost | Turns | Wall | vs native fixed tokens/cost/turns/wall |
|---|---|---:|---:|---:|---:|---:|---|
| workflow | native `A` (fixed, 2 reps) | 8/8 | 499,569 | $0.025587 | 52 | 212.8 s | — |
| workflow | `S` | 8/8 | 1,051,387 | $0.035823 | 62 | 218.3 s | +110.5% / +40.0% / +19.2% / +2.6% |
| workflow | `SOP` | 7/8 | 842,628 | $0.034920 | 57 | 306.6 s | incomplete (+68.7% tok with 1 stream timeout) |
| workflow | `GCR` | 5/8 | 1,147,329 | $0.038589 | 71 | 841.2 s | incomplete (2 stream timeouts + 1 turn-limit) |
| workflow | `SH` | 8/8 | 866,241 | $0.033311 | 57 | 179.0 s | +73.4% / +30.2% / +9.6% / −15.9% |
| tooling | native `A` (fixed, 2 reps) | 6/6 | 144,065 | $0.007512 | 27 | 66.3 s | — |
| tooling | `S` | 6/6 | 230,513 | $0.009787 | 28 | 64.1 s | +60.0% / +30.3% / +3.7% / −3.3% |
| tooling | `SOP` | 6/6 | 223,732 | $0.010968 | 28 | 64.6 s | +55.3% / +46.0% / +3.7% / −2.5% |
| tooling | `GCR` | 6/6 | 250,833 | $0.012337 | 27 | 71.3 s | +74.1% / +64.2% / 0% / +7.6% |
| tooling | `SH` | 6/6 | 209,341 | $0.009506 | 28 | 67.1 s | +45.3% / +26.5% / +3.7% / +1.3% |

Notes:
- `SH` hides `grep`/`find`/`ls` from direct and Code Mode catalogs; its cells used no grep/find/ls calls and remained verified. Its first matrix run failed ONLY because the benchmark runner's declared-tool ownership check incorrectly expected the hidden names to be declared; fixed in `793bef0` (`expectedHiddenTools`) and `SH` rerun alone (`$TMPDIR/cm-sh`); the failed cells are not counted.
- `SOP`/`GCR` workflow failures were host/provider stream inactivity timeouts (raw logs end mid-toolcall delta, no tool error) plus one GCR turn-limit whose probe passed; they are recorded as incomplete and not promoted.
- Relative to `S`, `SH` used fewer tokens/cost on both suites (workflow 866k vs 1,051k tokens, tooling 209k vs 231k) with no grep/find/ls calls, but still did not beat the fixed native baseline on tokens/cost; no default/behavior promotion from this matrix.
- T6c `structuredToolOutputs` and T8 hybrid/containment/evidence-ID efficacy are validated offline by unit/pinned-host probes, not paid arms in this matrix; their net token effect and formatter/marker variants remain follow-up experiments. All T9 offline evidence checks and complete local gates passed before the matrix (typecheck, boundaries, unit 4602/4602, integration 311/311, smoke:pack); harness fix `793bef0` has focused suite verification + CI to recheck.

### Task-level trace diagnosis of the roadmap matrix

The aggregate regression of `S` vs the previous #124 `S` run is dominated by one trajectory outlier in `workflow-hono-middleware-split`:

- Task totals (2 reps): `autotest-tdd-fix-normal` 95,383→106,866 (+12%), `autotest-tdd-refactor-normal` 90,018→75,242 (−16%), `repo-express-impl-timeout` 458,307→300,582 (−34%), **`workflow-hono-middleware-split` 128,827→568,697 (+341%)**. Excluding Hono, new `S` used 482,690 tokens vs 643,708 (−25%).
- Hono `S` rep0 used 86,371 tokens / 7 turns / 7 bash calls; rep1 used **482,326 tokens / 14 turns / 21 bash calls**. Raw events end with normal assistant tool calls and no tool errors; rep1 repeatedly ran Bash exploration (`find`, `grep`, `cat`, `sed`, `README` reading) and never called `search` or `read` until writing `answer.json`.
- The system prompt in those cells contained all declared tools and the search rules/guidelines; thinking blocks occurred on every turn with no truncation anomaly. This is a tool-selection trajectory loop (Bash habit), not a missing prompt field or schema error.
- `SH` cells did not call `grep`/`find`/`ls`; Hono `SH` still called `search` zero times and Bash 8/6 times. The host's pro-Bash reminder after hiding those three tools counteracts consolidation; no adoption win measured.
- Tooling `S` rose 197,315→230,513 (+16.8%) but no prior raw per-task breakdown exists to localize it. SOP/GCR workflow misses were provider stream `inactivity-timeout`s (raw log ends mid-toolcall delta), not tool refusals.
- Comparison snapshot: the previous best workflow arm was `COG` (498,170 tokens, 44 turns, 124.1 s) and tooling best was `CO` (170,234) / `S` (197,315); `COG`/`CO` were not part of the new matrix. The new matrix therefore does not show a new best path: matched paired runs including the old best arms, 3+ repetitions, and a dedicated `structuredToolOutputs` arm are required before any default promotion.
