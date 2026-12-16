# ADR-0003 — Pi 1.8.0 host contract and compatibility matrix

**Summary:** target the installed Pi 1.8.0 and take its own declarations as the contract; the four candidate APIs named in the technical spec all exist, so no design change is forced by absence.

Status: accepted for planning; observed by reading the installed package's declarations and docs (SPIKE-01, static part). Runtime smoke (package install + RPC) is verified by the F01 smoke test, not by this record. Date: 2026-12-07.

Note (2026-12-10): the runtime half is now recorded. `npm run smoke:pack` loads the extension in a real `pi --mode rpc` and runs `/code-intelligence doctor` without a model, and plan §11 marks SPIKE-01 (runtime) and F01 done. The two-extension same-name outcome this record left unverified is settled by [ADR-0009](0009-gentle-shell-compatibility.md) and [ADR-0012](0012-same-name-replacement.md). The declarations recorded above are unchanged.

## Context

SPIKE-01 requires exact Pi signatures rather than guesses. Source of truth: the installed `@earendil-works/pi-coding-agent` 1.8.0 (`dist/**/*.d.ts`, `docs/`). Paths below are relative to that package.

## Observed contract

| Area | Observation | Evidence |
|---|---|---|
| Runtime | `engines.node >= 22.19.0`; extensions load through jiti 2.7.0, so `.ts` runs without a build step | package.json, docs/extensions.md |
| Manifest | `package.json` `pi.extensions: string[]` (paths relative to package root, globs allowed); without a manifest Pi discovers `extensions/` one level deep | dist/core/pi-manifest.d.ts, docs/packages.md |
| Peer deps | `@earendil-works/pi-ai`, `-pi-agent-core`, `-pi-coding-agent`, `-pi-tui` and `typebox` are host-provided: declare in `peerDependencies` with `"*"`, never in `dependencies` | docs/packages.md |
| Schema lib | TypeBox `typebox` 1.3.27 bundled with the host | host package.json |
| Dev loading | `pi -e ./path.ts` or `pi -e npm:<pkg>`; settings `extensions: [...]` | docs/extensions.md |
| Factory | `type ExtensionFactory = (pi: ExtensionAPI) => void \| Promise<void>`; default export; async factories are awaited before `session_start` | dist/core/extensions/types.d.ts |
| `registerTool` | `ToolDefinition` has `name, label, description, promptSnippet?, promptGuidelines?, parameters (TypeBox), outputSchema?, exposure?, prepareLoadout?, executionMode?, renderCall?, renderResult?, execute(toolCallId, params, signal, onUpdate, ctx)` | types.d.ts |
| Result | `{ content, details, structuredContent?, isError, usage? }`; thrown errors lose `details` | types.d.ts |
| Built-in override | an extension tool with a built-in's name replaces it **silently** (no warning); `promptSnippet`/`promptGuidelines` are not inherited | docs/extensions.md |
| Extension vs extension | same tool name across extensions is reported as a conflict diagnostic; `replaceable: true` makes an inline extension yield instead | dist/core/resource-loader.js `detectExtensionConflicts` |
| Native factories | `createBashToolDefinition(cwd, options?)`, `createReadToolDefinition`, `createGrepToolDefinition`, edit/write/find/ls and `createAllToolDefinitions(cwd, options?)` are exported | dist/core/tools/index.d.ts |
| Native schemas | bash `{command, timeout?}`; read `{path, offset?, limit?}` (1-based line offset, line-count limit); grep `{pattern, path?, glob?, ignoreCase?, literal?, context?, limit?}` | tools/*.d.ts |
| Structured output | bash `{output, truncated, full_output_path?, full_output_error?, exit_code, wall_time_seconds}` | tools/bash.d.ts |
| Bash details | `BashToolDetails { truncation?, fullOutputPath?, fullOutputError? }`; host truncation 50 KB / 2000 lines with spill file | tools/bash.d.ts, truncate |
| `tool_result` | handler may return `{content?, details?, structuredContent?, isError?, usage?}`, chained; replacing `content` without `structuredContent` drops it | types.d.ts |
| Event order | `tool_execution_start` → `tool_call` (may block/mutate input) → `tool_execution_update` → `tool_result` → `tool_execution_end` | types.d.ts |
| Other events | `before_agent_start` (mutable `systemPromptOptions`, may return a message), `context`, `context_with_system`, `model_select`, `session_shutdown`, `session_before_compact`, `session_compact`, `session_compact_failed`, `session_before_switch`, `session_before_fork`, `session_before_clone` | types.d.ts |
| Host methods | `pi.getAllTools()`, `getActiveTools()`, `setActiveTools()`, `registerCommand`, `registerFlag` (boolean or string), `registerToolRenderer(resolver)` on `ExtensionAPI` | types.d.ts |
| `ctx.executeTool` | exists on `ExtensionToolContext` (tool execution context only); not on command or event contexts | types.d.ts |
| `prepareLoadout` | exists; it changes descriptions and `hiddenDeclarations` only, never parameter schemas or execution | types.d.ts |

All four candidate APIs named in [TECHNICAL_SPEC §1](../TECHNICAL_SPEC.md) (`prepareLoadout`, `ctx.executeTool`, `registerToolRenderer`, `context_with_system`) exist in 1.8.0. No design change is forced by absence.

## Decisions and consequences

1. **Targets:** Node `>=22.19.0` (host floor); development on Node 26.8.1. Peer dependencies as above; `typebox` dev dependency pinned to the host's 1.3.27 so schemas compare equal.
2. **No build step.** Source stays `.ts`, loaded by jiti. Typecheck uses `tsc --noEmit` only. Tests must not depend on jiti: they import the pure core directly under Node's type stripping.
3. **Storage:** use the built-in `node:sqlite` (verified working on Node 26.8.1, SQLite 3.53.4). No native module. It is available from the host's Node floor only if the 22.x line ships it unflagged; **F04 must verify on 22.19** and otherwise raise the floor or document the gap.
4. **A-02/A-03 versus the default mode.** `prepareLoadout` cannot add parameters. `read` symbol/outline/batch and `grep` `contextMode` therefore exist only when this package registers a same-name replacement. In `augmented` mode they are not available. Until resolved, the default stays `augmented` and these two features are documented as replacement-only (open decision, see plan notes).
5. **Replacement safety.** Overriding a built-in is silent, so ownership must be explicit in config and surfaced by `doctor`; a second extension registering the same name produces a loader conflict diagnostic that `doctor` can only report after the fact.
6. **Bash capture (feeds SPIKE-03).** The native structured output (`BashToolOutput`) carries `exit_code`, `wall_time_seconds`, `truncated` and `full_output_path`, and `tool_result` events carry `structuredContent`, so a hook-only adapter can read the exit code for normally completed calls; `details.fullOutputPath` is the spill file. `BashToolDetails` itself has no exit code, and timeout, abort or transport failures may not reach `tool_result` with those fields (`tool_execution_end` still fires). Treat the exit code as `unknown` whenever the field is absent. SPIKE-03 settles per case, on the installed host, which fields are present before any adapter reports a status; a wrapper is used only if that evidence demands it.

## Not yet verified

- Order and outcome of two extensions registering the same tool name at runtime (needs a runtime fixture).
- The exact shape of `TruncationResult` and `AgentToolCallOutcome` (the latter comes from `@earendil-works/pi-agent-core`).
- Gentle Shell's bundled Pi version and tool ownership (SPIKE-05).

## Alternatives

- Pin to the latest upstream main instead of the installed 1.8.0: rejected, the user's runtime is the compatibility target.
- Bundle our own TypeBox: rejected, the host supplies it and a second copy risks schema identity mismatches.

## Amendment — the pin moved to 1.10.0

The matrix above was recorded against 1.8.0. The package that actually loads this extension is 1.10.0, so a pin of 1.8.0 claimed support the repository did not test. On 1.10.0:

- `npm run typecheck` passes and the full unit suite passes — 2021 tests, 0 failures, 0 skipped — against 1.10.0's types, which is the evidence that the four candidate APIs still exist and behave as recorded.
- **The real-host compatibility cases now cover 1.10.0.** `findPi()` resolves `PI_SPIKE_PI_BIN ?? "pi"`, and `pi` on PATH is 1.8.0, so earlier compat runs exercised 1.8.0 — an earlier revision of this amendment wrongly took that for a cross-version result, and the claim is withdrawn. With `PI_SPIKE_PI_BIN=<repo>/node_modules/.bin/pi` (which prints `1.10.0`) the compat suites pass 13 of 13 with 0 skipped. Pin the host explicitly and print its version in the run.

Still unverified on 1.10.0: the three items under "Not yet verified" above. The file keeps its 1.8.0 name so existing links resolve; this section is the record.

