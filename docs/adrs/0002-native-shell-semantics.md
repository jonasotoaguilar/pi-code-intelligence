# ADR-0002 — Native shell execution, compound-aware output

**Summary:** run the command string once, unchanged, through the native host, and optimize only the observed output; never rewrite the command or the script.

Status: accepted design direction; runtime proof pending SPIKE-03. Date: 2026-12-07.

Note (2026-12-10): the runtime proof this status waits for has since been recorded. [ADR-0004](0004-bash-capture.md) reports 22 real-host cases against native `/bin/bash`, and plan §11 marks SPIKE-03 done with hook-only observation, no owned `bash` wrapper in P0. The decision above stands unchanged.

## Context

Agents often combine unrelated commands in one shell call, and also compose dependent pipelines, conditional lists, redirects and background jobs. Reducing turns is desirable; command splitting or rewriting can change execution and conceal failures. Static analysis and command rewriting cannot establish reliable attribution for arbitrary mixed output. The design must distinguish native execution semantics, observed output and explicit execution boundaries (see [Shell specification](../SHELL_EXECUTION.md)).

## Decision

1. Treat the command string as an opaque executable script and an optional static analysis input.
2. Execute once through the authorized native host.
3. Prefer native structured output and verified spill capture; if necessary, use an explicitly owned wrapper preserving native behavior.
4. Analyze shell AST conservatively, then classify observed output.
5. Compact mixed reports only when attribution is reliable, and preserve aggregate shell status independently from reported test outcomes and unknown child status.
6. Never modify data flowing between pipeline stages.
7. Preserve ambiguous/interleaved outputs.
8. Recall uses captured evidence, never re-execution.
9. All first-party components are TypeScript.

## Alternatives

- Rewrite each recognized command like a CLI proxy: can reduce output at source but risks changing pipe data, side effects and shell state. Optional experiment only after equivalence proof.
- Execute separate commands through a batch API: reliable per-command outcomes for explicit independent tasks, but not equivalent to arbitrary shell scripts. Existing Codemode remains available; no new mandatory batch tool.
- Inject per-command tracing markers: may affect shell state, streams and exit behavior; marker spoofing and process attribution require proof. Out of P0 scope.
- Generic post-processing only: safe default for unknown output, but cannot exploit reliable mixed reports. Use specialized parsers with strict validation and fallback.

## Consequences

- Some output remains unoptimized.
- Capture and attribution are bounded, evidence-based and independently tested.
- No invented per-command outcomes.
- SH-01..13 native-equivalence fixtures, replay and live interpretation checks are required before enabling compound-aware optimization by default.
