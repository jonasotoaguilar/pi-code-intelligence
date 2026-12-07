# Foundation slice — SPIKE-01, F01, F02

Worktree: pi-code-intelligence-worktrees/foundation, branch feat/foundation. First implementation slice of docs/IMPLEMENTATION_PLAN.md.

## Specs

- S1: "revisa todo el plan del proyecto que disene" — review findings are reported to the user and recorded as plan corrections in docs (ADR/plan edits), not silently ignored.
- S2: "ayudame a implementarlo" — implement the plan in dependency order, starting at SPIKE-01 (IMPLEMENTATION_PLAN §2).
- S3: Plan §2 SPIKE-01: "Pin Pi, Node, TypeBox, TS and Gentle Shell compatibility; create minimal extension, inspect actual native schemas, `registerTool`, same-name override, `prepareLoadout`, hook types, renderer and settings; package install + RPC smoke. Record exact versions/signatures."
- S4: Plan §2: "Unsupported optional API => supported fallback; required behavior impossible => stop affected item and document, do not invent an API or fork silently."
- S5: Plan §3 F01: "Scaffold one Pi package using documented tree, strict TS, explicit extension manifest, peer deps, lockfile, tests and CI import-boundary checks. Package smoke loads assets and extension."
- S6: Plan §3 F02: "Define runtime validated contracts, feature/config schemas, effective precedence and startup ownership settings. Unit tests invalid config and no unsafe project override."
- S7: ARCHITECTURE §2: "All first-party code, tests and runners are TypeScript"; "Prefer `lib/` over a second `src/` tree"; "Use `tests/`"; "do not create empty placeholders".
- S8: Methodology §3: "Never require credentials for normal test suite." No paid model runs.

## Tasks

- T1 (S2,S3,S4) SPIKE-01 — static part DONE: docs/adrs/0003 (Pi 1.8.0 contract + matrix). Runtime smoke (install + RPC) verified by T2. Commit: see git log "docs(adr): 0003"
- T2 (S5,S7,S8) F01 — DONE, verified by parent (typecheck, 20/20 tests, 0 boundary violations, pack + real pi RPC smoke). Commits: 6442838,50adc51,227041b
- T3 (S6,S8) F02 — DONE (RED: ERR_MODULE_NOT_FOUND, then 28 config tests green; total 48/48; typecheck, boundaries, pack smoke pass). Commit: 0b967bc. Loader (file I/O, agent home, trust signal) is deferred to P03/P-05.
- T4 (S1) Plan corrections recorded in IMPLEMENTATION_PLAN §11, TOOL_CONTRACTS §1/§5, BENCHMARKS §2. Commit: 66541a8

## Log

- L1: "revisa todo el plan del proyecto que disene y ayudame a implementarlo"

## Slice boundary

Commits so far on feat/foundation: 6bf7af6 (design docs, ~1.4k lines, pre-existing content), ADR-0003, scaffold, doctor, boundary+smoke, config, plan corrections. Everything after 6bf7af6 is code and docs of this slice, reviewable per commit.
