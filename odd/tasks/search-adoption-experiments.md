# Search adoption experiments

Branch: `feat/search-adoption-arms`; baseline `e680148` (main). Benchmark-only prototypes first; production changes only if measured evidence justifies them. No private material; bounded live runs require explicit approval/caps.

## Specs

- S1. “deepseek harness teneia algo para manejar esto, nose si ya metimos todo lo que tenia para afrontarlo. Quizas haya que ser mas riguroso, investiga, que sean tipo reglas estrictia no como consejos, tipo "no usen cat, grep" sino tipo "prohibido o nunca usar cat, grep para explorar, leer o editar archivos", nose si hay algun estudio sobre eso o algun harness lo aplica.”
- S2. “Y tambien fortalecer mas search, no es solo que cae mucho en bash, sino que no sabe explorar usando search. En bash ya sabe que tiene todas esas cadenas y demas (su entrenamiento) para explorar complejas, pero con search no lo sabe, no sabe que esto lo hacia con bash se hace asi en search, o tipo con bash necestia estos 4 bash, con search es solo 1 asi. ... hay que seguir investigando y ajustado las tools y probar como hacer no deje de usar bash en exceso y que use search de manera correcta...”
- S3. “Esta hasta pensando ponerle a serch algo tiopo nombre bash_exploring, y cambiar la variable que recibe, tipo hacerlo algo mas similar a bash para que lo se acople mejor, siga siedo tipo preguntas lo principal, pero que tipo el modelo piense que ees una bash solo para explorar, una mejorada enfocada, son ideas, habria que probarlas.”
- S4. Prior evidence: W/UW/DS moved search selection but hurt cost/correctness on repos; F alias never called; EX per-mode examples not adopted; augmentation off in S arm. Screen benchmark-only arms before any production change.

## Tasks

- T1 — S1–S4. Done (benchmark-only, no production edits). Added SB/SG/SX on the S base in a separate `SEARCH_ADOPTION_ARMS` list (production default layer `{}`, selectable on `arch`/`workflow`, default suite counts unchanged): SB strict prohibition section (780 B) with bash→search/read bridge examples; SG Pi 1.10 `tool_call` guard blocking the first discovery-class bash per session; SX `bash_exploring` alias over the parameterized bench unified-search factory (documented confound vs production search). Screening command recorded in `benchmarks/agents/README.md` (`--arms A,S,SB,SG,SX`, 40 cells).
- T1b — S1–S4. Done (benchmark-only, no production edits). Added SI on the S base in `SEARCH_ADOPTION_ARMS` (layer `{}`, selectable on `arch`/`workflow`, defaults unchanged): bench `search_intents` tool with required `query` and optional multi-valued `command` (`grep|symbols|tests|impact|context`, single or deduped array ≤5; unknown/empty/malformed refused by name; omitted = auto). Multiple commands combine per-mode sections in requested order with reservations (`answered`/`partial(fallback)`/`unresolved`), line dedupe, never claimed complete. Confounds documented (bench search not production, `tests`→related bundle, `search_intents` name avoids production `search`). Screening command updated to `--arms A,S,SB,SG,SX,SI` (48 cells).
- T2 — S1–S4. Pending. Run bounded screening on `arch` arms A,S,SB,SG,SX,SI (1 rep, explicit cap, keep-raw), analyze adoption/correctness/cost/tools and decide finalists/production adjustments; no unapproved production defaults.
- T3 — S1–S4. Pending. Close ledger/docs/PR/merge only for validated experimental code; production promotion requires separate evidence/decision.

## Log

- T1 implemented and verified: new unit tests 15/15 pass; full `tests/unit/benchmarks/agents/` suite 785 pass / 0 fail; `npm run typecheck` exit 0; `npm run check:boundaries` 0 violations; `git diff --check` clean. No live benchmark run launched (T2, parent-owned).
- T1b (SI) implemented and verified: new `search-intents` tests pass (10) plus adoption-arm tests (15/15 combined new+adoption files); full `tests/unit/benchmarks/agents/` suite 795 pass / 0 fail; `npm run typecheck` exit 0; `npm run check:boundaries` 0 violations (547 files); `git diff --check` clean; dry-run arch `A,S,SB,SG,SX,SI` = 48 cells, nothing launched. No production files touched.
