# Real-session test behavior analysis

Read-only analysis of local coding-agent session logs, comparing observed test invocation behavior
with the edit-time auto-test hook model. No session prompts, tool output, raw commands, credentials or
personal paths are written to the reports.

Run against the default local session roots:

```sh
node benchmarks/sessions/analyze.ts
```

Write elsewhere, restrict roots, or sample deterministically:

```sh
node benchmarks/sessions/analyze.ts --out benchmarks/sessions/reports
node benchmarks/sessions/analyze.ts --roots pi=$HOME/.pi/agent/sessions,shell=$HOME/.gentle-shell/agent/sessions
node benchmarks/sessions/analyze.ts --sample 100
```

Default roots are the four explicit local directories when present:

- `~/.pi/agent/sessions` (primary Pi sessions)
- `~/.pi/agent/gentle-agents/sessions` (Pi subagent sessions)
- `~/.gentle-shell/agent/sessions` (primary gentle-shell sessions)
- `~/.gentle-shell/agent/gentle-agents/sessions` (gentle-shell subagent sessions)

Other locations (desktop/session secrets, credential stores, SQLite/other-format stores) are not
read. Reports are written to `benchmarks/sessions/reports/session-test-behavior.{json,md}`. The
analyzer reuses `lib/autotest/bash-command.ts` for single-command runner classification and adds a
conservative shell-chain/package-wrapper classifier for real command mixes.

Run the synthetic fixture self-checks (privacy-safe, no real sessions):

```sh
node --test benchmarks/sessions/analyze.test.ts
```

Fixtures live under `benchmarks/sessions/fixtures/` and cover Pi-style records, alternate flat /
`tool_use` / OpenAI-style records, malformed JSONL, missing fields, explicit execution events and
concurrent tool intervals.

## Missed action batch candidates (`missedActionBatchRuns` / `missedActionBatchCalls`)

These additive fields (per session, in `totals`, and under `behavior.missedActionBatching`) are a
conservative candidate count, **not alleged savings** of turns, tokens, or cost.

- `missedActionBatchRuns`: maximal runs of at least two consecutive qualifying assistant responses.
- `missedActionBatchCalls`: number of qualifying actions in those runs.

A response qualifies only when all of the following hold:

- it contains exactly one native `edit`/`write`-style call and no other tool calls;
- that call's target is an explicit path (non-empty, no glob or variable syntax, no `..` segment,
  and no trailing directory separator);
- an associated tool result exists and is not an error (without result association, success is
  uncertain and the call never qualifies);
- it shares the same user-turn boundary as the other responses in the run;
- the targets are lexically disjoint: distinct normalized paths, neither an ancestor of the other,
  and all in the same absolute/relative form. The analyzer does not resolve symlinks, case-folding
  aliases, or dependencies between the changes.

Excluded or run-breaking cases (not proven misses):

- one assistant response with multiple native action siblings — already grouped in a single
  response, reported separately as `sameResponseGroupedActionCalls`;
- any intervening `read`/`search`/test/`bash`/`codemode`/unknown or text-only response — a real
  read/test/error signals the next action may depend on its result;
- error/failed mutations, missing/unassociated results, and ambiguous, missing, glob, or
  escaping paths;
- same-path or ancestor/descendant overlapping paths (possible dependent/function-state edits
  to the same target);
- a user-turn boundary between responses.

Opaque forms are never parsed as runtime evidence: `codemode` scripts and shell/batch commands
are not inspected for nested calls (their JavaScript is not parsed statically as authoritative
evidence), so unknown nested activity is not zero. The existing `codemodeCalls` count and
non-inspection limitation disclosure are retained (`codemodeCallsNotInspected` in the batching
section). Nested codemode activity in a run position breaks the run rather than being counted.

Denominators: `shareOfNativeActionCalls` divides `missedActionBatchCalls` by all native
edit/write calls (`totals.editCalls`); `shareOfSessionsWithMissedActionBatchRuns` divides the
sessions containing at least one run by analyzed sessions. Assistant-response, user-message,
session, and codemode denominators are reported under `behavior.missedActionBatching.denominators`.
Paths are used only in memory for equality/overlap checks and are never written to reports.

Real examples behind this metric (Vitest `stringify` callers, Hono middleware enumeration)
require no source changes here; no benchmark was run for this metric and no savings are claimed
until a candidate path is measured end-to-end.
