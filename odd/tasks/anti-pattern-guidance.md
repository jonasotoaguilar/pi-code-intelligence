# Adaptive anti-pattern guidance
Branch: `fix/evidence-driven-tooling`; baseline `517e6b0`. Local commits; no benchmarks/publication.
Verification: deterministic offline harness tests; no model/benchmark claims.

## Specs

- S1. “Y como enfrentar y mitigar el mal uso de las tools, antipatromes, que siempre siga el mejor camino para cada tarea de exploración, implementación, verificación”
- S2. “Investiga igual como otros harness como gentle shell los enfrentar, y busca mas harness gentle shell no es el único, como tienen sus reglas de desarrollo y enfrentan estos desvíos o mal uso. O como dsscripven o arman tools para que siempre sigan el. Mejor camino.”
- S3. “Para aumentar velocidad, tarea tomen menos tiempo y gaste menos tokens, menos turnos mas bien.”
- S4. “por el momento no hagas mas bench”

## Tasks

- T1 — S1–S4. Done (`fe93a99` + `277e08b` + regression test `a8b43e8`). Independent verifier met S2/S3 and Risk 2/3: one-shot per-lane Bash annotation with rearm only on successful direct lane tools, failed/nested/unrelated/repeated Bash never rearm, existing session_start reset plus lazy single before_agent_start only under augmentation, known-absent tool clauses dropped with tool-agnostic fallback, host content prefix/details/structuredContent/isError preserved, no extra hooks with arm off. 54 focused + 133 hook/index wiring tests, typecheck and boundaries 521/0, independent probe assertions pass.
- T2 — S1–S4. Pending. Failure-shaped retry guidance / repetitive-call loop handling and bounded verification nudge where supported by host lifecycle. Route: after T1, bounded writer then independent verifier.
- T3 — S1–S4. Pending. Any remaining tool-local guidance/examples that can be delivered only when the referenced capability is available. Route: conditional; do not reintroduce hidden-tool announcements. Commit: pending.

## Log

L1 — Owner direction:

> Y como enfrentar y mitigar el mal uso de las tools, antipatromes, que siempre siga el mejor camino para cada tarea de exploración, implementación, verificación

L2 — Research synthesis: strong harnesses pair cheap/preferred defaults, tool-local guidance/availability, one-shot throttled non-blocking reminders with rearm (map 90s window, Hermes latent hint, DeepSeek tool lifetime/retirement, Cline warning at 3/hard stop at 5, Gentle Shell one-shot latch + rearm), actionable refusal reasons, and bounded verification gates (Hermes/Claude). Prompt audits warn against global prompt bloat, unenforced workflow prose, `--no-verify` hazards, and regex shell bans; preserve legitimate Git/test/build shell use and never name a tool absent from the active set. Design first slice should be inspectable, bounded, append-only model-facing text where possible, preserve tool results/details/structuredContent, and fail open on unknown state.

L3 — Candidate `fe93a99` (541 insertions, 32 deletions): `guidance-latch.ts` tracks four lanes and re-arms only on validated successful direct results (`search`/`grep`=>search, `find`/`ls`=>path-search, `read`=>read+ranged-read); malformed/failed/nested/unrelated and repeated Bash never re-arm; `registerBashResultHook` resets on `before_agent_start` and `session_start`; latch is acquired only when an annotation is actually appended. Availability uses explicit `activeTools` or an authorized plan's validated tools: known-absent clauses are dropped with tool-agnostic fallback; unknown preserves prior text. Worker RED 28/37 pass/9 fail then GREEN 40/40; approved fixture update adds find/ls to annotation-tools plan, 54/54 focused pass. Parent reran 54/54. Note per-worker validation: no global typecheck yet because rewrite worker files were concurrently dirty. Existing annotation arm remains behind `features.augmentation` (currently default off); no config flag/default changed.

L4 — Full-unit contract regression fix `277e08b`: initial registration added unconditional session_start/before_agent_start hooks, causing 7 failures (session_start count, prompt hook absence/count, factory load invariants). `registerBashResultHook` now returns `resetGuidance()` and lazy once-only `enableTurnReset()`; existing composition session_start calls reset, and before_agent_start is registered lazily only after session_start when `features.augmentation === true`. Focused bash-result+annotation+aumentation 61/61; index+auto-test-wiring 70/70; typecheck 0 errors, boundaries 521/0. Parent full unit later confirmed only one failure was a contract phrase (`outline`), fixed and 22/22 contract tests pass. Independent verification for T1 still pending.

L5 — Independent verifier met S2/S3 and Risk 2/3: 133/133 hook/index/auto-test-wiring tests, typecheck exit 0, boundaries 521/0, independent probe passed (latch rearm for read/grep and refusals for failed/nested/bash, availability exact legacy vs drop clauses, registration only tool_result at load, idempotent lazy before_agent_start). No extra hook at load and no global prompt/regex blocker; content prefix/details/structuredContent/isError preserved. Durable boundary regressions added in `a8b43e8` (5/5, typecheck exit 0). T2/T3 remain unimplemented pending host-supported designs.
