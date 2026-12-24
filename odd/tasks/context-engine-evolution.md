# Context Engine evolution — slices 0-7 + search output efficiency
Branch: `feat/search-adoption-arms` (baseline `4f48aec` + gate baseline `035b1ed`). Authorized large ODD implementation; local commits only, no push/merge.
Plan and evidence: `docs/CONTEXT_ENGINE_EVOLUTION_PLAN.md` (tracked, multilingual-first, slices 0-8, §12 decisions) and `docs/research/` dossiers (gitignored).

## Specs

- S1. "Continua con todo el plan restante pendiente"
- S2. "hay que dejar CIE completamente fino, igual analiza que otros aspectros le falta o podrian mejor, no solo lo que te mencione, busca mas posibilidades, investiga web sobre exploraicones de agentes, indexacion de codigo, emmbendig, vectores u otros sistemas, estrategias y enfoques que podrian ser util para CIE/search, o estudios para mejorar adopcion y su uso sea mejor"
- S3. "recordando que esta disenado para desarrollo de software serio, o sea, abarcar multiples idiomas/lenguajes no es solo js/ts"
- S4. "adelante con eso igual, no agregar cosas porque si sino porque de verdad aputan a optimizar velocidad/consumo y lo que buscamos que es mejorar la exploracion de agentes, reducir tokens, turnos, etc."
- S5. "para ver si los output de search estan todos optimizados en tokens y formato para agentes. Ademas de como maneja multiples consultas en una llama, si solo concadena respuesta o las junta todas en una optimizada (gasta menos contexto que separada quizas), conectado puntos y no repitiendo partes del output."

## Pending plan decisions (defaults taken under S1; no new owner confirmation)
- Plan §12 Q1: apply planner narrowing by task kind/role/model inside current hard ceilings, feature-gated default-off; all 8 task kinds use existing `plan.ts` profiles.
- Q2: memory boundary only consumes an injected client when the host supplies one; no shipped memory client; advisory reads, writes off.
- Q3: external context fetch is deferred (slice 8) — not implemented.
- Q4: partial-overlap delta delivery is deferred (slice 8) — ADR-0010 unchanged.
- Q5: token ledger is telemetry-only; no hard session cutoff.
- Q6: cross-session cache is out of scope.
- Q7: dense/embedding retrieval deferred (slice 8) — no experiment or dependency.
- Q8: multilang fact persistence uses the existing content-addressed store for all grammar tiers with language/tier metadata; per-language cost/eval gates.
- Q9: project/test/command discovery is ecosystem-generic (common manifest/config names detected, never assumed; `unknown` when undetected); static analysis producer reuses captured output/configured commands and never mandates one analyzer suite.

## Tasks

- T0 — S1/S2/S3. Slice 0: offline `buildContext` evaluation arm over existing gold corpora, stratified by language family/tier incl. polyglot repos; frozen baseline numbers; tests/harness only; no production behavior change. Risk: none.
- T1 — S1/S2/S4. Slice 1: planner-driven budgets for `search`/explore via `plan.ts` task-kind/role/model narrowing within hard ceilings + tier-aware expansion, feature-gated default-off, default output unchanged when off. Risk: item 3 (shared search retrieval behavior).
- T2 — S1/S3/S4. Slice 2: project/git context provider wiring (`project.ts` via injected runner, in-memory cache keyed by fingerprints, language-neutral discovery of docs/rules/manifests/commands across ecosystems, git status/diff/log/blame/co-change + semantic changed-symbol diff with honest textual fallback, stable-prefix rules), feature-gated default-off. Risk: item 3.
- T3 — S1/S3/S4. Slice 3: static-analysis producer from captured output/configured commands (generic normalized diagnostics, static-vs-executed distinction, framework-agnostic test evidence) and widening `goVerify` for labelled claims only; no mandatory analyzer; unavailable/unknown honest; gated. Risk: item 3.
- T4 — S1/S3/S4. Slice 4: persist multi-language syntax facts in the existing content-addressed store with the same fingerprint/manifest freshness semantics, language/tier metadata, and per-language cold/warm evaluation; no new storage/dependency. Risk: item 3.
- T5 — S1/S4. Slice 5: token ledger telemetry-only over existing telemetry fields + stable-prefix ordering audit; additive fields, no hard budget cutoff. Risk: none.
- T6 — S1/S3. Slice 6: memory boundary injection seam if the host supplies a client (advisory reads only, writes off, redaction preserved); no shipped client and no new persistent memory. Risk: item 2 (memory content/secret boundary).
- T7 — S1/S3. Slice 7: handoff bundle keyed by worktree identity + revision (HEAD + dirty fingerprint), language/tier labels preserved and never upgraded, receiving side re-verifies fingerprints or re-retrieves; host still owns orchestration. Risk: item 3.
- T8 — S1/S5. Search-output efficiency from the audit: decisive stop/next-action last; honest rendered-byte token accounting; merge/dedupe redundant group labels/counts; compact complete footer; test suffix once per group and excerpt overlap merge; trim description/guideline duplication within pinned budgets; multi-intent merge remains single-pool/dedup; preserve honesty and delivered-block reuse. Risk: item 3 (shared search output and pinned prompt/schema contract).
- T9 — S1. Close: full gates, independent verifier for named high-risk items, read diff, update feature doc/Engram, report.

Slice 8 (external fetch, dense NL retrieval, partial-overlap delta) remains deferred by the plan's measured-need rule.

## Log

- L1 — 2026-12-23: User asked to continue all remaining pending plan work. Context Engine evolution plan (`docs/CONTEXT_ENGINE_EVOLUTION_PLAN.md`, slice 0-8, multilingual-first) and research dossiers are the specification; slices 0-7 + search-output efficiency are in scope now with the defaults above; slice 8 deferred.
- L2 — 2026-12-23: Implemented and committed slices 0-7 + T8: slice 0 benchmark+bounded baseline `b4b1d22` (28/28, n=38/gold=33/P=0.146/R=0.714/F1=0.243, unmeasured strata explicit); slice 1 `e8be82a` feature gate `features.plannerBudgets` default-off (146/146 focused); slice 4 `1cc9913` multilang fact persistence in existing `blob_facts` (11/11 new, CIE/provider 350/350); slices 2+3 `426bcfa` gates `features.projectContext`/`features.staticAnalysis` + project/static wiring + widened labelled-claim gate (89/89 new, context/output/hooks/prompts/pi/contracts bundle 955/955); T8 `6396c74` search output efficiency (266/266 focused, full unit 4182/4182, explore integration 9/9; prompt budget 3858→3688B); slices 5-7 `aed7ee0` token ledger telemetry-only + stable-prefix audit + injected-only memory boundary (`features.memoryContext`) + keyed worktree/revision handoff (`features.handoffContext`) (87/87 new, 627/627 bundle); docs `45584aa`. Gate-off behavior byte-identical preserved; no new tools/deps/models/LLM calls/storage; slice 8 remains deferred by measured-need rule. Next: independent verification of high-risk items + full gates.
- L3 — 2026-12-23: Independent verification PASS on final HEAD `09f0545` for all high-risk items: T1 (planner budgets: explicit paths preserved or named limit + partial; real grammar-tier expansion skip for textual-partial), T8 (search output: complete/per-page honest Budget, Stop tails incl. offset-over-zero partial, scoped guideline + focused-read bridge within 3767B caps), T2 (Project/Git: per-manifest cwd/manager isolation, same-dir Gradle wrappers, untracked dirty content fingerprints, nested rule discovery + limits in prompt, clean nested manifest discovery + honest script/depth/scan caps, porcelain -z/MM/rename framing, incomplete walk never claims absence), T3 (static analysis: lint only in trusted workspace + package cwd (never build/test), truncated captures partial/incomplete, stderr banner recovery, timeout/spawn/unknown honesty, claim-gate parity), T4 (multilang facts persisted in blob_facts with language/tier, warm reparse 0, parser-failure honest, corrupt/wrong-tier/oversize fallback, per-language cold/warm benchmark), T6 (memory title/body redaction, whitespace omitted, injected-only writes off), T7 (keyed handoff, Unicode ID_Continue boundary, hashless/revision/mixed re-retrieve reasons, realpath symlink confinement, cross-worktree reject, labels preserved). Fix rounds `2cc8419`..`09f0545`; final gates on `09f0545`: typecheck 0, boundaries 0, unit 4279/4279 (548 suites, 0 skipped), integration 301/301 (42 suites, 0 skipped), smoke:pack ok (266 files). Slice 8 remains deferred by plan. No push/merge.
