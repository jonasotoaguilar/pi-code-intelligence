# ADR-0001 — TypeScript modular Pi extension

**Summary:** ship one native Pi package in TypeScript with a host-independent core, and keep every optimization default benchmark-gated.

Status: accepted design direction; runtime compatibility pending technical validation. Date: 2026-12-07. Amended in part by ADR-0014 (2026-12-20): TypeScript remains the default; optional measured Rust hot cores are allowed under ADR-0014 gates.

## Context

The product must optimize the Pi agent interface, evidence retrieval and tool results across multiple models and worktrees. It is not primarily a new graph parser. Gentle Shell is a relevant compatibility target, not a dependency or a limit on tool replacement. The user explicitly chose an all-TypeScript implementation.

## Decision

1. Ship one native Pi package in TypeScript.
2. Use one explicit factory in `extensions/index.ts`, modular `lib/`, validated shared `contracts/`, private prompt assets, mirrored tests and independent benchmark runners.
3. Implement a host-independent evidence/output/context core.
4. Initially integrate CodeGraph through one validated private adapter; use Git, ripgrep and filesystem separately.
5. Prefer hooks for metadata and safe augmentation; explicitly own native-tool replacements when needed.
6. Keep all optimization defaults benchmark-gated.
7. No Rust service, fork of Pi, required external harness, additional model or alternative graph parser at this stage. (Amended by ADR-0014: optional measured Rust hot cores are allowed under its benchmark/package/fallback gates; TS remains the default/integration language.)

## Alternatives

- A single extension file is simpler for a prototype but does not fit the product boundaries.
- Multiple independently loaded extensions complicate ownership and lifecycle.
- A Rust CLI/daemon could be justified by measured infrastructure bottlenecks but adds distribution and IPC complexity and conflicts with the current language requirement.
- A new graph engine would duplicate parsing and resolution work before we know the limiting factor.
- A thin CodeGraph wrapper misses the principal value of the project.

## Consequences

- The initial development is simpler and the agent interface is independent of CodeGraph.
- Shared services require cross-process correctness and bounded resource management.
- The actual Pi and CodeGraph APIs must be pinned and tested.
- Any future service, graph engine or language change requires benchmark evidence and an explicit ADR/user decision.
- The package is not an implementation or verified runtime release yet.
