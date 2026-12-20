# Harness insights: bench, telemetry and test improvements

Branch: `feat/harness-insights`; baseline `8c3e466` (main after PR #104). No paid benchmarks/model calls; deterministic offline tests only; publication authorized by ongoing owner instruction to finish and merge pending work.

## Specs

- S1. “Otra cosa que encongr fue https://github.com/alexshpunt/pi-coding-agent-test ,  https://github.com/alexshpunt/pi-coding-agent-eval,  https://github.com/dawson-design/do-eval,  https://pi.dev/packages/@hheei/pi-debug,  https://pi.dev/packages/@amaster.ai/pi-telemetry.
Los clonaría todos en upstream y revisaría no son par smejorar el harness es para tesstear y probarlo mejor, algunos están muy potentes, quiero que lo revises para ver si podemos usarl alguno directamente para nuestro test y bench, o sacar ideas para mejorar nuestros test, bench y telemetría.”
- S2. “Para mejorar lo que tenemos, cambiarlo o agregar nuevos”
- S3. “por el momento no hagas mas bench”

## Tasks

- T1 — S1–S3. In progress. Benchmark harness improvements from the upstream audit: pre-first-successful-mutation metrics (tokens/cost/tool calls/source-exposure bytes, mutation set including `edit`/`write`/`rewrite`) and inactivity/stall timeout beside existing wall/turn/approval/budget guards, with deterministic unit tests and README/docs updates; no benchmark run. Route: bounded writer; independent verifier if admitted.
- T2 — S1–S3. Pending. Local-only telemetry improvement from HEPI/TGYD audit: record real provider usage (input/output/cache/reasoning tokens, cost source) and TTFT/turn timing without network/global exporters, preserving redaction/bounds/no-op disabled semantics and doctor output; tests. Route: bounded writer + verification.
- T3 — S1–S3. Pending. Test-harness improvement from upstream audit: deterministic replayable run bundle or TUI frame-snapshot pattern only where applicable to our existing harness; no brittle scripted-gold scoring or heavy dependency adoption; tests/docs.
- T4 — S1–S3. Pending. Full gates, PR and merge to `main`; update ledgers/memory; no benchmarks.

## Log

L1 — Owner request/audit:
> Otra cosa que encongr fue https://github.com/alexshpunt/pi-coding-agent-test , https://github.com/alexshpunt/pi-coding-agent-eval, https://github.com/dawson-design/do-eval, https://pi.dev/packages/@hheei/pi-debug, https://pi.dev/packages/@amaster.ai/pi-telemetry.
> Los clonaría todos en upstream y revisaría no son par smejorar el harness es para tesstear y probarlo mejor, algunos están muy potentes, quiero que lo revises para ver si podemos usarl alguno directamente para nuestro test y bench, o sacar ideas para mejorar nuestros test, bench y telemetría.

L2 — Audit conclusion: cloned all five (three repos plus monorepos containing debug/telemetry packages) in `/home/sv-home/dev/upstream`; no drop-in package is safe (Pi version skew, Node 24, heavy OTEL/Playwright/PTY deps, weaker privacy/safety). Adopt ideas only: pre-mutation metrics, inactivity timeout, replayable bundles/TUI snapshots, local TTFT/usage accounting, metric extension/regression reporting. Preserve current approval/budget/bootstrap/McNemar and privacy guarantees.

L3 — T1 implemented (S1–S3, no benchmark run): `metrics.preMutation` in cell metrics and optional paired report differences (`preMutationTimeToFirstSuccessfulMutationMs`, `preMutationToolCalls`, `preMutationSourceExposureBytes`, `preMutationTokens`, `preMutationCostUsd`) snapshot time/tool-calls/source-exposure bytes/usage/cost at the first successful `edit`/`write`/applied-`rewrite` decision (failed and not-changed results never count; a rewrite preview never counts; no successful mutation keeps the field absent; session stats still replace whole-run totals only). Runner gains an inactivity/stall timeout beside wall/turn limits: default 120 s, `--inactivity-timeout-ms <ms|0>` (0 disables, invalid refused pre-launch), every RPC record resets it, expiry kills the child and records outcome `inactivity-timeout` with the stall in `errors`; wall/turn outcomes unchanged. Deterministic tests only: RED 25-test focused run 9 pass/10 fail before implementation; GREEN focused 96/96, full `tests/unit/benchmarks/agents/**` 775/775, `npm run typecheck` and `npm run check:boundaries` clean, `git diff --check` clean. Docs updated in `benchmarks/agents/README.md` and `docs/BENCHMARKS.md`. Residuals: inactivity is record-granular (a long-running tool with no records can still trip it; override/disable per run); kill uses the existing child `kill()` (no process-tree signal in `rpc.ts`, out of scope).
