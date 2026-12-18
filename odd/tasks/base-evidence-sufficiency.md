# Base Pi evidence sufficiency

Branch: `feat/base-evidence-sufficiency`, starting from `origin/main` (`5f1eb80`).
Delivery: a narrow offline experiment before product changes; no paid runs, default/tool changes, or Gentle Shell-specific hooks.

## Specs

- S1. “Por eso, explorar siempre lo preciso, usando lo que tiene y agregando explorando solo lo que le falta”. Measure finding missing evidence and not fetching evidence explicitly supplied as available and current, in separate checkpoints. Do not confuse stored history with model-visible context or exact bytes with task sufficiency.
- S2. “Pero eso es mas para hsrnees como gentle shell, no tanto global, primero optimizis y dejaría fino el base y luego sumaría mejoras enfocadas osrs gentle shell, pero el foco es lo que ya te menciones, para que lo continúes”. Base Pi only. Preserve native `read`/`grep`; no prefetch, prompts, delegated role or default change in this experiment.
- S3. “el propósito principal no es tanto reducir tokens, pues para una tarea se requiere normalmente el mismo contexto, sino que lo principal es reducir turnos, que una tarea se termine en menos tiempo o que su resultado ses mejor., o ses mejor análisis/contexto tuvo para hacer la tarea.” A model-free comparison checks required source ranges, false coverage claims, bytes and retrieval work/wall time; it cannot establish task quality, agent adoption or turns saved. Retain a strong native-style control and the current `explore` control on the same pinned inputs.

## Tasks

- T1 — S1. DONE: benchmark-only checkpoint reuses explicit prior evidence for the same question and revision. Focused 4/4; full unit suite 2882/2882. Route: inline; benchmark work-unit commit pending.
- T2 — S1–S3. DONE: historical T2 CLI replay with current `explore`, native-style text and checkpoint controls. Verified all 24 rows. Route: inline; benchmark work-unit commit pending.
- T3 — S1–S3. Hold out a distinct pinned task for the candidate-locate/range-extract hypothesis from the Doctor diagnostic. Report misses and which mechanism earns further work. Route: bounded explorer for source map; parent runs the probe. No production write or paid inference.

## Log

- L1 — “porqueparas,no has terminado, continua  conlo  quetepedi”
- L2 — Prior controls: historical T2 at `b391d15` returned 0/4 anchors under unstructured or three plain-language searches; a manually grouped lexical control found 4/4 files and 2/4 anchors. Fastify exact import enumeration was 4/4 with a direct lexical predicate and 0/4 with `explore` on acceptance-aligned wording. Express known files had 3/3 anchors from both `explore` and direct full reads; the `explore` multiline branch surfaced a ripgrep limit/failure. Context reread sample contained no eligible user-correction windows. These are not agent comparisons or evidence of avoidable reads.
- L3 — Focused checkpoint tests against the always-lookup control: exit 1, two expected failures (partial and sufficient). After selecting only questions lacking explicit verified current-revision evidence: exit 0, 4/4; stale or mismatched evidence still uses the full lookup. Typecheck, import boundaries (494 files), and diff check exit 0. Pinned CLI replay implemented in `benchmarks/retrieval/evidence-checkpoint-replay.ts` and documented in the benchmark README. No production code, tool defaults, or provider contracts changed.
- L4 — Historical T2 replay: exit 0 (job-70); raw 24 rows checked independently against the expected coverage and call counts. All arms found zero new exact anchors. Missing/stale: 0/4 at three queries. Partial: 1/4 supplied, no added anchors; checkpoint runs two rather than three queries (3.915–3.983 s vs 5.969–6.212 s for full Explore). Sufficient: 4/4 supplied, checkpoint runs zero vs three; no discovery gain. This is a controlled no-redundant-lookup check only; no automatic context visibility, sufficiency, quality, or model efficiency proven. Doctor term×scope diagnostic (job-71, exit 0): a named `doctor` term returned both relevant files, but all variants missed both exact anchors. Separate declaration refinement using only the four discovered candidate files (job-73, exit 0) returned both anchors in two runs and 2926 bytes of new ranges; includes only literal `doctor` in the declaration line and `codegraph` in the bounded declaration body, an intentionally task-informed diagnostic, not a generic parser or production strategy. A distinct pinned case is being mapped to challenge transfer before promotion. Full unit exit 0 (job-72, 2882/2882, 302 suites, zero skips). No product change.
