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
