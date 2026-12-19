# Session read snapshots and stale edit guard
Branch: `fix/evidence-driven-tooling`; baseline `1a429e9`. Local commits; no benchmarks/publication.
Verification: deterministic offline tests and pinned-host regression tests.

## Specs

- S1. “Hash en edit, entre otros varios para tools nativa o nuevas tools. Agregamos reemplace de tools pero podrían ser mas o mejorar esa, o meterle opciones o modos a las nativas como read para leer el outilne, por símbolo o linea”
- S2. “No es hash como parámetro, no lo revisaste, lo ocupa para ver si cambio. No revisaste bien porque no sabes lo que te dije”
- S3. “y lo demas, de mejoras a read, edit, writre… Todo el trabajo investigado y analizado”
- S4. “por el momento no hagas mas bench”
- S5. “los ejemplos, lo de rust quizás, entre otros”

## Tasks

- T1 — S1–S4. Done (inline verification; independent verifier launch rejected by admission format). Implemented in `b542741` + `79c5561`: session-scoped internal read snapshots (raw-byte hash, no model-visible hash parameter) and stale single/batch/replace_all edit guard; refresh from successful reads and mutations; bounded/FIFO/session-cleared. 300 focused unit tests, 14 pinned read compat, typecheck 0, boundaries 531/0; full package gates job-18 on `b59ce1e` exit 0: unit 3292/3292, integration 281/281, zero skips, `smoke:pack: ok`. No independent verdict claimed. Route: bounded writer; independent verifier not admitted. Risk: items 1–3.
- T2 — S1, S3–S4. Pending. Tool-use examples and prompt/local guidance: add concise concrete usage examples where schema alone is ambiguous (search summary forms, read range/selector, edit/replace_all, rewrite literal/AST, bash purpose) without global prompt bloat or naming unavailable tools; test presence/budget and fallback when guidance arm off.
- T3 — S1, S5. Pending. Rust/native performance path: review/implement optional Rust-backed provider or warm-index integration (e.g. fff-style process/index reuse) behind the existing provider port with bounded memory, invalidation, caps and fallback; `@ast-grep/napi` already supplies the optional Rust parser for AST rewrite/read outline, but no warm Rust search/index daemon or replacement of CodeGraph/grep is implemented and no benchmark claim is made.
- T4 — S1, S3–S4. Pending. Remaining researched tool/guidance improvements: edit range/symbol targeting and error next-step guidance, write/native-tool improvements, typed text/path `search_many` hits, additional outline languages, adaptive loop/retry guidance and dynamic tool-guidance lifecycle. Only implement with contracts/tests; no benchmark.

## Log

L1 — Owner correction:

> No es hash como parámetro, no lo revisaste, lo ocupa para ver si cambio. No revisaste bien porque no sabes lo que te dije

L2 — Later owner inventory request:

> y lo demas, de mejoras a read, edit, writre, como que lo que pedi en este ciclo? te dije todo, que paso con todas las otras ideas, los guardas, recordatorios, mejoras a tools nativas. Todo el trabajo investigado y analizado

L3 — Scope: this slice implements the internal read snapshot guard, not model-visible hashes. Raw bytes are hashed in a session-scoped bounded registry (max 256 entries FIFO, skip >2 MiB or nested reads); successful direct read records it, successful writes/edits refresh it, session start/compact clears it. Before edit mutations, if a snapshot exists and current raw bytes hash differs, refuse before writing with a named stale message; no snapshot means native fail-open behavior; replace_all checks inside the file mutation queue; batch edits apply stale refusal per file without changing existing partial semantics; native edit/write behavior otherwise remains host-owned. No new config flag required initially; do not alter host schema or emit hashes to model/structured output.

L4 — Implementation evidence: `b542741` + `79c5561` — registry/read/edit/rewrite/observer/wiring implemented; 300 focused unit tests, 14 pinned read compat, typecheck 0, boundaries 531/0. Independent verifier launch rejected by admission format, so no independent verdict; T1 kept open pending full gates.

L5 — Final evidence on `b59ce1e`: full package gates job-18 exit 0 — typecheck 0, boundaries 531/0, unit 3292/3292, integration 281/281, zero skips, `smoke:pack: ok`. Inline verification is the admitted substitute for the rejected verifier launch; no independent verdict is claimed. T1 closes on inline evidence; no benchmarks/model calls (S4). T2/T3/T4 remain Pending.
