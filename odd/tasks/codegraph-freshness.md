# CodeGraph freshness per touched worktree
Branch: `fix/evidence-driven-tooling`; baseline `1a429e9`/current HEAD before language work. Local commits; no benchmarks/publication.
Verification: deterministic unit/integration tests, including real local CodeGraph 1.6.7 temp fixtures; no paid/model calls.

## Specs

- S1. “tambien quiero saber si lo de codegraph quedo todo listo, tiene un daemon o algo que lo va actualizando mienstras trabajamos y para cada worktree que tocamos en la sesion, en su mayoria estamos en el chyeckout principal y desde ahi se trabajan en worktree no se mueve la sesion, auqque igual esta el cvaso de sesiones abierta directamente en un worktree. Y la base de codigo indexada debe estar siempre actualizada, siempre iniciada en su ultima version y que se actualize mientras trabajamos en cada cambio para no leer cosas desfasafas con search, nos basamos en varios ejemplos de plugin para esto asi que deberia estar bien en teoria pero asegurate de ello”
- S2. “porque no lo usa, como lo disenaste? revisaste todos los otros ejemplso de plugins de codegraph? recien me entero que construiste la capa de codegraph incompleta”
- S3. “y lo de sync es un punto, nose que mas te falto o hiciste mal”
- S4. “por el momento no hagas mas bench”

## Tasks

- T1 — S1–S4. Done. `3394230` + `8312a0b`: CodeGraph freshness for every canonical workspace/worktree touched by a session (touched-root registry, official per-root keeper/watcher reuse, initialization/version/reindex coordination, query-time freshness backstop so `search` never knowingly serves stale indexed data, cleanup/idle handling, diagnostics and deterministic tests including real CodeGraph 1.6.7 multi-worktree fixtures). Independent recheck met both blockers: 150 unit focused, 19 integration, typecheck 0, boundaries 531/0; real 1.6.7 probes: sealed `closeAll` creates no new proxy/transports, refused synthetic-HOME DB byte-identical, pending 1→1 partial dirty creates no new symbol; explore lazy-init exception preserved; docs scoped. Route: bounded writer + independent verifier. Risk: items 1–3.
- T2 — S1, S4. Pending. Adaptive loop/retry guidance and remaining native-tool improvements after freshness; no benchmark.

## Log

L1 — Owner request:

> tambien quiero saber si lo de codegraph quedo todo listo, tiene un daemon o algo que lo va actualizando mienstras trabajamos y para cada worktree que tocamos en la sesion, en su mayoria estamos en el chyeckout principal y desde ahi se trabajan en worktree no se mueve la sesion, auqque igual esta el cvaso de sesiones abierta directamente en un worktree. Y la base de codigo indexada debe estar siempre actualizada, siempre iniciada en su ultima version y que se actualize mientras trabajamos en cada cambio para no leer cosas desfasafas con search, nos basamos en varios ejemplos de plugin para esto asi que deberia estar bien en teoria pero asegurate de ello

L2 — Owner correction:

> porque no lo usa, como lo disenaste? revisaste todos los otros ejemplso de plugins de codegraph? recien me entero que construiste la capa de codegraph incompleta

L3 — Audit findings: our provider uses spawn-per-query CLI (`lib/providers/codegraph.ts`), no daemon/watcher; `search` passes `lazyIndex:false` and `syncBeforeQuery:false` and intentionally serves dirty/reindex-recommended indexes as limited evidence; only `explore` enables lazy init (feature off by default); no touched-worktree registry; worktree store mapping exists but no per-root keeper; version/reindex handling works only on maintained callers; no freshness tests. Official CodeGraph source has per-root detached `serve --mcp` daemon sharing a watcher/socket/writer lock and idle exit; plugin keeper should reuse official daemon rather than create a parallel watcher; daemon must not become query transport (MCP prose); CLI reindex can stop daemon and keeper must reattach. Parent has not implemented this yet; no claim of freshness.

L4 — Follow-up audit for owner scenarios: official daemon per canonical root; each Pi session holds its own thin `serve --mcp` stdio proxy child; multiple sessions share the daemon, closing one only decrements its client refcount, daemon idle-exits at 300s; never SIGTERM daemon pid on shutdown. `init` must happen before keeper because daemon requires initialized `.codegraph`; store lock serializes missing-root init. CLI `sync` can contend with daemon's DB file lock transiently (poll watcher first, sync fallback/retry); CLI `index` stops the daemon (must re-touch/restart our proxy after reindex); CLI query/status are safe concurrent WAL readers; MCP daemon has no sync/index tool. Managed `.codegraph` symlinks resolve all daemon/socket/pid/lock/db files into managed dir; socket may fall back to tmpdir; store GC must preserve live artifacts. Unrelated `workdir` roots need explicit trust/sensitive/root guards before auto-init/watch; same-repo worktrees use root identity; never inherit main index. Query backstop: status → bounded poll for watcher drain (≥2s window; quick 300ms) → CLI sync fallback with lock retry; reindexRecommended uses existing rebuild and recovers keeper; still dirty serves explicit limited/non-stale fallback. Implement with touched-root registry, lazy init-before-keep, per-root keeper proxies, multiple-session cleanup and real temp git-worktree/unrelated-root/duplicate-session acceptance tests.

L5 — T1 Done on `3394230` + `8312a0b`: independent recheck met both blockers — 150 unit focused, 19 integration, typecheck 0, boundaries 531/0; real 1.6.7 probes: sealed `closeAll` creates no new proxy/transports; refused synthetic-HOME DB byte-identical; pending 1→1 partial dirty creates no new symbol; explore lazy-init exception preserved; docs scoped (no broad freshness claim beyond the verified paths). T2 remains Pending. No benchmarks.
