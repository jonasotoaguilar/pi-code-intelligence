# Pi Code Intelligence — documentation map

Pi Code Intelligence is a native Pi package written in TypeScript: one extension entry point (`extensions/index.ts`) plus an intelligence core in `lib/` that gives Pi structural navigation, evidence, context and output engines. This folder holds the specification and the decision records in [`docs/adrs/`](adrs/); the internal contracts live in `contracts/` and the measured evidence in `benchmarks/reports/`.

## Which document answers which question

| Question | Document |
|---|---|
| What is shipped today, and what is still a proposal? | [README.md](../README.md) — status line, capability table, release status and limitations |
| What is the product, for whom, and what must it do? | [PRD.md](../PRD.md) — goals, non-goals, requirements A–F, acceptance scenarios, risks, open decisions |
| Which modules exist, and what may import what? | [ARCHITECTURE.md](ARCHITECTURE.md) — target tree, dependency rules, runtime model, lifetime, trust boundaries |
| How do Pi integration, retrieval, output shaping and storage work? | [TECHNICAL_SPEC.md](TECHNICAL_SPEC.md) — Pi surface, providers, retrieval pipeline, budgets, config, failure semantics |
| How must a compound shell call run, and what may be optimized? | [SHELL_EXECUTION.md](SHELL_EXECUTION.md) — execution semantics, capture hierarchy, attribution, fixtures |
| What exactly do the agent-facing tools and the internal data look like? | [TOOL_CONTRACTS.md](../contracts/TOOL_CONTRACTS.md) (schemas, descriptions, config) and [DATA_CONTRACTS.md](../contracts/DATA_CONTRACTS.md) (evidence, ports, storage) |
| What is being built next, and what is already done? | [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) — work items, spikes, §11 progress with commits, §12 early gate |
| How is work done, reviewed and verified here? | [METHODOLOGY.md](METHODOLOGY.md) — work cycle, development discipline, interface review checklist |
| How is a change measured, and what decides activation? | [BENCHMARKS.md](BENCHMARKS.md) — arms, corpus, metrics, gates, run manifest |
| What research shaped the design, and what did the recorded runs measure? | [STUDIES.md](STUDIES.md) — versioned study: research questions, structural engine, document and configuration retrieval, shell semantics, models and tool adoption, context economy, evaluation, auto-test design and measured results |
| Where are the recorded numbers? | [stage-a.md](../benchmarks/reports/stage-a.md), [stage-a-rerun.md](../benchmarks/reports/stage-a-rerun.md), [stage-a-polish.md](../benchmarks/reports/stage-a-polish.md), [non-code-retrieval.md](../benchmarks/reports/non-code-retrieval.md) — offline retrieval reports; [agent-pilot.md](../benchmarks/reports/agent-pilot.md), [agent-pilot-2.md](../benchmarks/reports/agent-pilot-2.md), [repository-pilot.md](../benchmarks/reports/repository-pilot.md), [non-code-pilot.md](../benchmarks/reports/non-code-pilot.md), [non-code-pilot-2.md](../benchmarks/reports/non-code-pilot-2.md), [interface-microbench.md](../benchmarks/reports/interface-microbench.md) — live model runs and interface probes |

Status has one owner: [IMPLEMENTATION_PLAN.md §11](IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections) for items, and the [capability table and limitations section](../README.md#capability-status) for features and release state. The other documents state intent and evidence, not status.

## Decision records

One file per decision in [docs/adrs/](adrs/), numbered oldest first. A record states what was decided and what was observed at its own date; where it predates a later probe, the newer ADR or plan §11 is the current answer.

| ADR | Decision in one line |
|---|---|
| [0001](adrs/0001-typescript-modular-extension.md) | One native TypeScript package with a host-independent core; the structural provider is an adapter, not the product |
| [0002](adrs/0002-native-shell-semantics.md) | Execute the script once, unchanged; optimize only the observed output |
| [0003](adrs/0003-pi-1-8-host-contract.md) | Pi 1.8.0 declarations are the host contract: no build step, host-provided peers, `node:sqlite` |
| [0004](adrs/0004-bash-capture.md) | Hook-only bash capture; no owned wrapper in P0 |
| 0005 | Historical transport decision for the structural provider (superseded: CIE is first-party, in-process) |
| [0006](adrs/0006-session-recall-store.md) | `recall` reads a bounded ephemeral store per (workspace, session); scope is the authorization |
| [0007](adrs/0007-explore-retrieval.md) | `explore` runs one bounded pipeline: rank fusion, verified ranges, typed limitations |
| [0008](adrs/0008-document-and-configuration-retrieval.md) | Document and configuration retrieval through `explore`; planned P1, no second tool |
| [0009](adrs/0009-gentle-shell-compatibility.md) | Same-name `read`/`grep` replacement beside Gentle Shell is unsafe; `augmented` only |
| [0010](adrs/0010-context-visibility.md) | A visibility registry is safe as a bounded claim; omitting evidence on it is not |
| [0011](adrs/0011-knowledge-retrieval-feasibility.md) | The structural index holds no documents; Markdown/JSON extraction feasible, YAML/TOML partial, FTS5 present |
| [0012](adrs/0012-same-name-replacement.md) | Replacing a built-in is silent and works; a second extension registering the same name aborts the host; no seam adds a parameter |

## Conventions

- Requirement IDs are defined where they live: `A-01`, `E-12`, `O-06` and `W-03` in [PRD.md](../PRD.md) §5, `SH-01..13` in [SHELL_EXECUTION.md §6](SHELL_EXECUTION.md#6-acceptance-fixtures-and-methodology), and work items plus evidence in the [plan](IMPLEMENTATION_PLAN.md).
- Every document is in English, and each claim must be traceable to code, a contract, an ADR or a recorded run.
