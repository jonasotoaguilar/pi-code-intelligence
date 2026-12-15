---
title: Shell execution and compound result optimization
owner: jonasotoaguilar
sources:
  - lib/shell/**
  - lib/pi/hooks/bash-result.ts
  - lib/output/**
  - lib/context/**
  - contracts/shell.ts
verified: 01ed682
status: draft
---

# Shell execution and compound result optimization

This document specifies how one Bash call is executed, captured and rendered without changing what the script does or what it produces. It is written for implementers of the shell subsystem and for reviewers who must judge whether a rendered result may be trusted; its outcome is the rule set that keeps execution native while still allowing an attributable, compact report.

## Quick path

1. Read [§2](#2-implementation-decisions) for the decisions that bind every change.
2. Trace a call through the [§3](#3-modular-components-and-execution-pipeline) pipeline before touching capture or attribution.
3. Prove a change with the [§6](#6-acceptance-fixtures-and-methodology) fixtures before enabling it.

**Normative design.** Covers A-04, A-07, A-11, E-05, E-07, O-01..08, O-11..12. Implement in TypeScript; integrate through public Pi APIs. This is not a shell interpreter or a permission engine. The central invariant is **execute the requested script once, unchanged, and optimize only evidence delivered after execution**. A Bash call is a script, not an argv vector; a single call can contain an entire workflow. P0, P1 and EXP are the release priorities defined in [PRD §4](../PRD.md#4-release-policy).

## 1. Why this needs a dedicated subsystem

Agents often batch unrelated commands in one call to save an inference, or use connected commands to produce a specific final value. Both are useful behaviors; do not force the agent to split them or convert them to Codemode. The same command text may perform different work depending on control flow, shell settings, working directory, functions, aliases, runtime expansions and external state. A syntactically parsed command is not proof that it ran or that its output can be identified.

| Shape | Example | Semantics / policy |
|---|---|---|
| Standalone | `git log --oneline -8` | Execute native; parse known format, compare by commit IDs. |
| Pipeline | `rg -n 'session' src \| head -30` | Producer data is input, not terminal output; only final observed data may be shaped. Preserve ordering, pipe status and truncation. |
| Conditional list | `npm test && git status --short` | Second command only runs if first succeeds. Do not assume execution from syntax. |
| Recovery list | `npm test \|\| tail -80 test.log` | Shell may exit 0 despite test failure; surface proven failure and final shell status independently. |
| Independent batch | `npm test; git log -5; git status --short` | Multiple unrelated outputs, final status generally only last command. Do not treat batch as one test report. |
| Newline list | `git status --short` followed by `git diff --stat` on next line | Same concerns as semicolon; quoted multiline strings are not list separators. |
| Mixed graph | `cd packages/api && npm test; git status --short; rg -n 'timeout' src \| head -20` | Runtime cwd changes, conditional paths and pipeline. Do not bind each operation to starting cwd. |
| Background / parallel | `npm test & git log -5 & wait` | Streams can interleave, wait status is not all child statuses. No inferred boundaries or exit codes. |
| Redirection / tee | `npm test > test.log 2>&1; tail -80 test.log` | Captured output may be only the tail. Do not read arbitrary redirected files automatically or claim complete test output. |
| Shell state | `export MODE=test; cd pkg; npm test` | Same shell environment matters. Do not spawn separate processes to optimize independently. |
| Group / substitution | `(cd pkg && npm test); echo "$(git rev-parse HEAD)"` | Nested execution, substitution outputs may never be directly visible. Default opaque. |
| Complex | loops, functions, heredocs, `eval`, `source`, `xargs`, `find -exec`, `bash -c`, process substitution | May be dynamic or execute arbitrary work. Default opaque, bounded capture only. |

## 2. Implementation decisions

- Preserve native Bash semantics, including pipeline status, short-circuiting, sequencing and asynchronous lists. See the [GNU Bash manual](https://www.gnu.org/software/bash/manual/bash.html). Static parsing does not prove runtime execution or individual exit codes. Do not inject `set -e`, `set -o pipefail`, `trap`, marker commands or extra `wait` by default.
- Default to post-execution shaping, never arbitrary script rewriting or per-segment execution. Preserve intermediate pipeline streams and the original command; evaluate external output optimizers only as isolated comparators or separately validated optional integrations.
- Use a bounded, grammar-aware parser with source spans, e.g. Tree-sitter Bash after the parser spike. Reject parse errors and missing nodes; preserve opaque scripts. Do not treat shell syntax as an argv vector or use regex as a complete parser. Native/WASM dependency selection requires validation; no first-party native implementation.
- Explicit batching APIs can expose independent execution boundaries, but must not be substituted for a user-authored script. Preserve native Bash and Codemode. No shell instrumentation initially; any later instrumentation must demonstrate semantic transparency and trustworthy attribution.
- Reuse Pi's native shell operations and process-tree lifecycle. Validate against the pinned host behavior and the official [Node child process API](https://nodejs.org/api/child_process.html). Validate full-output spill metadata, structured exit status, cancellation, limits and streaming behavior; do not invent separate streams from merged output.

### 2.1 Owned bash replacement and `workdir`

In `replacement` mode the package may own the `bash` name, but only to carry its own prompt metadata and one optional non-empty `workdir` parameter. The owned definition spreads the host's factory, builds the host definition per call with the session's live shell settings, and delegates to the host's own `execute`; the command is spawned, streamed, truncated, spilled and reported by the host's code, and `details`, `structuredContent`, `isError` and every error string stay the host's own. When `workdir` is present it is resolved against the call's current directory, passed to the host as the call cwd, and stripped from the params the host receives; the host still validates that the directory exists. A call without `workdir` passes the host's exact params and context through. This is a same-name tool replacement, not a capture wrapper: P0 capture remains hook-only (§3.2).

**The host's bytes stay preserved.** The owned tool returns the host's result object unchanged. Any package annotation or enrichment is appended after the host's exact output prefix inside its own delimiters and never reorders, truncates or rewrites the host's bytes; `details`, `isError` and `structuredContent` are preserved exactly as the host produced them.

The shipped guidance tells the model: `Each bash call is a fresh shell: never use cd; pass workdir.` Measured on the pinned host, `cd` as the first command token fell from 59 to 12 on `scale` and from 68 to 12 on `repos` after `workdir` and the fresh-shell guideline landed (run 12), while the native baseline stayed at 60–81; with the never-`cd` guideline in run 14 the `scale` baseline was 79 against 11 for the replacement arm. The parameter and guideline changed behavior; they are kept for that measured behavior, not as a claim about turns or cost.

## 3. Modular components and execution pipeline

Add `lib/shell/{analysis,classification,capture,segmentation,adapters,integrity}/` with an exported narrow API. `lib/pi/tools/bash.ts` and `lib/pi/hooks/tool-events.ts` own host adapters; `lib/shell` imports no Pi types. `lib/output` owns semantic rendering and validation; `lib/context` owns operation/result fingerprints and visibility. `contracts/shell.ts` defines typed records. Avoid circular dependency: shell analysis produces operation observations; evidence/output engines consume them through contracts.

The gate slice implements the conservative classifier in `lib/shell/classification.ts` (`classifyScript`, bounded by `MAX_SCRIPT_BYTES`) and the host observer in `lib/pi/hooks/bash-result.ts`; the remaining folders land with their work items.

```mermaid
flowchart TD
    I[Original command string + authorized host context] --> P[Bounded static parse: script shape and source spans]
    I --> X[Pi native execution exactly once]
    P --> H[Possible operation hints only]
    X --> C[Capture final observed output and host outcome]
    H --> S[Segment attribution]
    C --> S
    S --> Q{Attribution and format reliable?}
    Q -- no --> R[Opaque composite / safe presentation only]
    Q -- yes --> N[Parse attributable blocks into typed records]
    N --> V[Integrity checks and completeness]
    V --> D[Optional evidence and visible-baseline delta]
    D --> F[Render independent execution and content states]
    R --> F
    C --> B[Bounded authorized raw or host result store]
    B --> K[Recall, no reexecution]
    F --> M[Model / Codemode]
```

### 3.1 Static analysis is advisory

Resolve actual execution backend/shell dialect, configured shell prefix and initial cwd, not the user's interactive login shell. If backend cannot be identified or is not supported, classify opaque. Preserve exact command bytes and source spans (define byte vs character indices explicitly).

Use AST where practical; detect top-level lists, pipelines, redirects, groups, substitutions, assignments, background constructs and parse errors. Never expand arguments by executing `eval`, sourcing configuration, or resolving shell commands with an extra shell run. A literal token can be a hint; an alias/function may shadow it. Bound nested depth, byte count and runtime; unsupported nodes or invalid encoding degrade to opaque. Do not interpret parser success as a security decision.

A command passed to the host remains the original command, including all whitespace and metacharacters. No shell mutation in `tool_call` in P0.

### 3.2 Capture hierarchy

In P0 capture is hook-only: [ADR-0004](adrs/0004-bash-capture.md) observed on the pinned host that `tool_result` plus `tool_execution_end` cover every case this specification names, so no owned wrapper is registered. The hierarchy below stays normative for what hooks cannot cover.

1. Use original host result and existing structured output; preserve its metadata and error state. Read verified host-owned spill path if present, authorized, bounded and still valid; do not trust arbitrary paths printed by commands. No deletion of host-owned temp files unless contract grants ownership.
2. If capture is insufficient, an explicit same-name wrapper may reuse Pi's public `createBashToolDefinition`/`createBashTool` with documented operations. Validate callbacks, raw chunk ordering as observed, combined versus separate streams, exit/error mapping, timeout and cancellation. Do not replace a native shell with an incompatible `spawn` call. Record capture completeness and actual provenance.
3. If neither is available, process only host-visible output and mark partial/unknown. No claim of full output, no fabricated raw ref. Native output remains recoverable only if actually stored.

For Codemode, preserve its native structured output, especially complete output when requested programmatically; do not substitute rendered text for fields a script uses. If safe schema-compatible transformation is impossible, skip transformation. Stream UI updates remain native; final model output optimization does not remove real-time diagnostics. Failed/cancelled commands never rerun on optimizer error. Use bounded spool, byte and record caps, secure temporary files, no unbounded in-memory buffering. Backpressure and disk full must not alter execution or hide failure; retain available data and warn.

## 4. Output attribution and independent batches

Static command segmentation and output segmentation are distinct. Static parsing yields **possible** operations; final shell result gives only observed bytes and aggregate outcome. No assumption that each segment ran.

For concatenated outputs, use format-specific boundaries only when parsers can validate start/end, mandatory fields, exclusive byte spans, expected record grammar and no unmatched high-severity diagnostics. Explicit user-provided markers can help navigation but are untrusted output, not authority for execution status or tool permissions. Do not generate markers by rewriting the original script.

For recognized mixed output, assign `format-recognized` provenance, not `verified subprocess` unless the host supplies trusted per-process observations. Preserve unmatched sections and original order. A recognized test summary may establish a reported test failure, not an observed child exit code. Never attribute an arbitrary line to a specific child based solely on position.

| Attribution | Allowed optimization |
|---|---|
| Host-proven boundary and outcome | Semantic adapter and per-segment delta if scope and visibility match. |
| Strong format recognition, no independent status | Compact self-contained report with `Reported` labels; preserve aggregate exit and unmatched output. Segment deltas only for uniquely mapped, complete records and validated fingerprints. |
| Ambiguous or interleaved | Treat as composite; presentation-only safe filtering or exact whole-result comparison if complete and visible. No semantic per-command delta. |
| Truncated / partial | Indicate what is captured; no exhaustive counts unless explicitly reported, no claim of unchanged complete output. |

Example: `npm test; git log --oneline -3` returns a test summary with a failing assertion followed by three Git records; shell exit 0. If distinct reports can be parsed, render:

```text
Shell execution: completed (exit 0; final command status, not all commands).
Test report: FAILED — 39 passed, 1 failed (reported by test runner).
  tests/session.test.ts:128 — rejects expired sessions
  Expected 401, received 200.
Git log: 3 commits (recognized report)
  a82f31c Fix session validation
  b91d42a Add token refresh
  c73e12b Update auth middleware
Individual command exit codes: unknown.
Recall: R7k3m9-042 (captured output).
```

If recognition fails, return original combined output with shell status and explicit capture limits. If a later run shows same Git records but different test result, optionally render unchanged Git section and new failure section only when the matching baseline remains model-visible and the sections were fully identified.

If another run executes only one conditional branch, say what was observed; never interpret missing report as success or an empty set. For parallel `&` output without host framing, leave interleaving intact. For `npm test > test.log; tail test.log`, do not imply the runner summary is complete merely because the shell completed. Never compress unknown stderr diagnostics to silence.

### 4.1 Typed observations (conceptual)

```ts
type ScriptShape = 'simple' | 'pipeline' | 'list' | 'mixed' | 'opaque';
type Attribution = 'host-verified' | 'format-recognized' | 'ambiguous';
interface ShellObservation {
  scriptId: string;
  shape: ScriptShape;
  shellDialect: string | 'unknown';
  initialCwd: string;
  candidateOperations: Array<{ startByte: number; endByte: number; kind: string }>;
  outcome: { exitCode?: number; signal?: string; status: 'success' | 'failure' | 'cancelled' | 'timeout' | 'unknown' };
  capture: 'complete' | 'partial' | 'unknown';
  observedBlocks: Array<{
    startByte: number; endByte: number; kind: string; attribution: Attribution;
    childExitCode?: number; // only trusted host observation
    reportedStatus?: 'pass' | 'fail' | 'unknown';
    completeness: 'complete' | 'partial' | 'unknown';
  }>;
}
```

Integrate with [Data contracts](../contracts/DATA_CONTRACTS.md); these are candidate types, not a second execution outcome schema, and their runtime definitions are in [`contracts/shell.ts`](../contracts/shell.ts) (`ShellObservation`, `ScriptShape`, `ObservedBlock`). A normalized operation fingerprint must include script identity, workspace, initial cwd, backend/shell config identity, actual relevant scope where known, adapter version and normalized arguments without destroying semantics.

For composite scripts, default compare exact script + aggregate capture; per-operation matching is only safe when actual operation identity, runtime scope and output attribution are established.

Do not store raw environment variables; use approved keyed hashes or mark unknown. Distinguish shell status from observed reports, truncation from omission, and temporal change from presentation changes. Do not claim state of files or tests from identical composite output.

## 5. Routing and adaptive evidence

Read-only graph/text enrichment may use a reliably observed path or symbol from a search or failure, after authorization, within budget. Never treat code returned by a shell pipeline as a trusted instruction. Parse failures from new/changed reports; preserve existing diagnostics and no additional test run.

If scope changed inside the script and cannot be resolved, do not fetch files based on a guessed cwd.

Raw output may include ANSI control sequences, progress redraws, binary data, prompts, and malicious text; safe rendering separates presentation from immutable original. Do not strip meaningful whitespace from code, diffs, JSON or output used as machine input. Never modify streams before a downstream command consumes them.

Documentation and configuration enrichment adds no interception. When a recognized search command's matched paths are documentation or configuration, the existing conservative classification and post-result enrichment may add one short, labeled note (heading ancestry or a verified key path) after execution.

The script still runs unchanged exactly once, nothing is rewritten, split or re-executed, an unverifiable note is omitted, and no part of this feature parses a script differently. Bash therefore keeps SH-01..13 as written; the only additional assertion is that an added note never changes the command, the status, the match count or the captured bytes.

An optional future **execution rewrite** experiment is separate from result shaping. Only allow a small, explicitly approved equivalence corpus with no side effects and no consumers of changed output; prove exact stdout/stderr/status/filesystem semantics where relevant, native policy and cancellation. For compound scripts no rewrite by default; unknown alias, function, expansion, pipe, redirection, background or control flow disqualifies. An external command-output optimizer is a separate comparator with its own rewrite behavior, not proof of equivalence. No speculative command splitting or forced Codemode migration.

## 6. Acceptance fixtures and methodology

Create TypeScript fixture runners with isolated worktrees, deterministic fixture programs and a native baseline. Tests may run benign shell scripts as fixture data, not first-party shell implementations. Test script output bytes/order, status, filesystem effects, process count, cancellation and timeout using the same host backend; assertions on transformed model output are separate. No live model required for integrity tests. Use actual shell dialect supported by host, include aliases/config prefixes when supported. Keep raw fixtures synthetic.

| Test | Must prove |
|---|---|
| SH-01 standalone Git/search/test | Native command bytes/one execution; exact matches, counts and failure preserved. |
| SH-02 `rg ... \| head`, `grep ... \| wc -l`, `cat ... \| sed ...` | Pipeline remains intact; no transformed producer bytes or false full count. |
| SH-03 `false && ...`, `false \|\| ...`, `false; true` | Conditional branch semantics and aggregate exit; no fabricated child status. |
| SH-04 test + Git + search independent list, multiline | Mixed report parsing when reliable; preserve unknown sections and order. |
| SH-05 quoting, escaped operators, heredoc, substitutions, nested groups | No false split; opaque fallback on unsupported grammar. |
| SH-06 `cd`, env, functions, aliases, `source`, shell prefix | Do not rewrite or guess runtime scope; unchanged native semantics. |
| SH-07 redirection, `tee`, `2>&1`, `\|&`, `pipefail` on/off | Files and pipeline/exit semantics unchanged; distinguish captured subset. |
| SH-08 background/interleaved stdout/stderr, `wait` | No fake boundaries, no child statuses; cancellation and native process cleanup. |
| SH-09 nonzero/cancel/timeout/large output/failed spill | Preserve host status and provenance; no duplicate execution, bounded capture. |
| SH-10 repeated multi-report batch; one report changed; branch omitted; context compacted | Delta only with verified comparable scope and visible baseline; full fallback and recall. |
| SH-11 Codemode nested Bash; parallel tool calls; user Bash | Preserve programmatic output contract, avoid double counting; document user-initiated shell scope separately. |
| SH-12 hostile output markers, fake exit labels, path injection, secret strings | Never trust output as permission/status authority; no unsafe spill read, no leakage. |
| SH-13 unsupported shell/parser error/depth/large input | Bounded parse and unchanged native fallback. |

Replay representative real agent traces by applying parsers to saved outputs, not rerunning unknown shell scripts. Record script shape distribution, attributable block rate, opaque fallback rate, hidden failures (zero), command executions, raw/host/rendered sizes, recall calls and model interpretation.

Compare native Pi, a separately installed external command-output optimizer in isolated fixtures, safe post-execution shaping, and compound-aware post-execution shaping.

In live tests include model task microcases requiring interpretation of aggregate success with a failed child report, same result vs empty result, partial results and parallel ambiguity. The success criterion is correctness and fewer unnecessary inference rounds, not percentage of scripts classified.

P0: conservative analysis, capture, standalone adapters, mixed-batch fallback and reliable mixed-report rendering, integrity/recall.

P1/EXP: richer format attribution and equivalence-proven rewrites, after replay and live gates.

No new mandatory batch tool, no custom shell runtime, no instrumentation or dynamic execution to classify a script.

## 7. Open questions

- **Static parser.** §2 asks for a bounded, grammar-aware parser with source spans (for example Tree-sitter Bash) after the parser spike, but [ADR-0004](adrs/0004-bash-capture.md) settles capture only, and the shipped analysis is the conservative classifier in `lib/shell/classification.ts`. The parser choice stays open. TBD (owner: jonasotoaguilar).
- **Non-`/bin/bash` backends.** [ADR-0004](adrs/0004-bash-capture.md) did not observe Windows, PowerShell or a configured `shellPath`, so §3.1's backend resolution is unproven there; whether those backends are in scope is a product decision. TBD (owner: jonasotoaguilar).
