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
- Against the fixed native `A` baseline (workflow 499,569 tokens/$0.025587/52 turns; tooling 144,065/$0.007512/27 turns): post-change product arms used fewer tokens/cost/turns on both suites (`CO` workflow best tokens/cost/turns; `S` tooling best cost/tokens; `CN` tooling tokens slightly below `S`).

## Product changes summarized

1. **Code Mode structured outputs:** `search` declares `ExploreResultSchema`; `activity_search`/`activity_get` declare outcome schemas; text fallback remains for unstructured results.
2. **`edit` contract:** one file per call, required `path` + non-empty typed `edits[]` (text `{oldText,newText,replace_all?}`, lines `{range:{startLine,endLine},content}` with documented newline/EOL/EOF rules, symbol `{symbol,part,content}` with required part and honest `interior` refusal). All items resolve against the original snapshot, overlap refusal, one atomic owned write (same-directory temp+rename preserving symlinks, mode, `SIGXFSZ`→EFBIG cleanup), legacy normalization, removed cross-file batch.
3. **`read` contract:** `path` required + optional non-empty same-file `reads[]` operations; omitted reads = native whole-file; items are `{offset?,limit?}`, `{outline:true}` optionally with offset/limit (range outline semantics, limit is line count), `{symbol}`, `{key}`, `{section}`; selectors validated before reading; old cross-file batch and top-level selector fields removed from schema, legacy normalized in `prepareArguments`; budget/order/labels and per-operation snapshots/annotation preserved; multiple files use separate calls or Code Mode.
4. **Exposure benchmark support:** isolated arm `settings.json` (`agentSettings`), `CN` (no codemode) and `CO` (`codemode.mode="only"`).

## Verification and caveats

- Full gates after read redesign (`1382ce9`): typecheck 0, boundaries 650 files/0 violations, unit 4525/4525, integration 301/301, smoke:pack ok; focused edit/read/contract/host integration suites passed.
- Independent edit verification confirmed symlink-preserving atomic write and default-signal RLIMIT integrity on `f792b33`; the combined symlink+limit and concurrent `EFBIG` probes passed. Final full integration suites are covered by the green full-gate run above.
- Not yet done: multi-rep runs and second model; code-first selective exposure; state-reuse and prompt-example experiments; hard `S` arm registration (not selectable in the suite's arm registry); rewrite multi-file consolidation remains as currently scoped (guidance updated, no extra heterogeneous batch added); search field audit recorded usage evidence (query/scope/limit/output_mode used; no synonym/alias reintroduced).
