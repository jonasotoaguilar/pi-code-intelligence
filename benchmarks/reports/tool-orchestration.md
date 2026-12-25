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
