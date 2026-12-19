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
- T2 — S1, S3–S4. Done (inline verification; no independent verdict claimed). Concrete tool-use examples shipped only in tool-owned surfaces, no new parameters/behaviour: `search` description scope-vs-workdir forms + tests-demand route (1196→1442 bytes; snippet/guidelines unchanged, never names `search_many`); `search_many` own Codemode-only description batch example (524→655); `read` guidelines direct range/batch/`section`·`key`·`symbol`/automatic tail-outline footer with no `outline` parameter (joined 122→379, ≤512); `edit` guideline single/`files` forms + tool-agnostic stale-read retry (re-read the file and retry fresh; 212→342); `bash` workdir bullet concrete call (joined 193→240); `rewrite` description literal `{scope,oldText,newText}` / syntax-aware `{scope,pattern,replacement}` capture / apply-only `{planRef}` examples + PHP/Vue unsupported (844→1110). No global prompt block; loadout seam unchanged (224 of 512 bytes added, arm-off byte-identity held on pinned host). Declared-plus-prompt payload for the four replacements pinned exactly: 1491→1925 bytes (read 406→663, edit 635→765, bash 396→443, grep 54 unchanged), budget raised 1500→1950 in `tool-payload.test.ts`. Evidence: RED 9 failures (233/242) before implementation; GREEN focused 255/255 after parent removed unavailable-tool naming, contracts+tools unit sweep, prompts/hooks/rewrite, pinned compat (descriptions-request, rewrite/search baselines, loadout visibility) 17/17, typecheck 0, boundaries 531/0. No benchmarks/model calls (S4).
- T3 — S1, S5. Done (review; implementation deferred). Reviewed the upstream fff/ast-sgrep warm-index and Rust native-backend candidates behind `contracts/ports.ts` (`StructuralProvider`/`TextSearchProvider`): a warm searcher could avoid per-query spawn, but retained native state adds memory, needs explicit root/scope/freshness/bounds/fallback parity, and no dependency or measured benefit is available under the owner's no-benchmark constraint (S4). No Rust/warm-index code is adopted; existing bounded ripgrep/CodeGraph providers remain the shipped path. Follow-up requires an explicitly approved evaluation/backend choice, not a claim of performance. No benchmark/model calls.
- T4 — S1, S3–S4. Partial (typed search_many slice done and independently verified; remaining items pending). Implemented typed text/path/glob `search_many` under typed-search-many T2 (`7feeeb4` + `e484c59` + `de40d00`; independent recheck met on `de40d00`: 13/13 probes, 156/156 unit, 9/9 pinned, typecheck/boundaries clean). Remaining researched improvements not yet delivered: edit range/symbol targeting and error next-step guidance, write/native-tool improvements, additional outline languages beyond the shipped registry, adaptive loop/retry guidance and dynamic tool-guidance lifecycle. Only implement with contracts/tests; no benchmark.

## Log

L1 — Owner correction:

> No es hash como parámetro, no lo revisaste, lo ocupa para ver si cambio. No revisaste bien porque no sabes lo que te dije

L2 — Later owner inventory request:

> y lo demas, de mejoras a read, edit, writre, como que lo que pedi en este ciclo? te dije todo, que paso con todas las otras ideas, los guardas, recordatorios, mejoras a tools nativas. Todo el trabajo investigado y analizado

L3 — Scope: this slice implements the internal read snapshot guard, not model-visible hashes. Raw bytes are hashed in a session-scoped bounded registry (max 256 entries FIFO, skip >2 MiB or nested reads); successful direct read records it, successful writes/edits refresh it, session start/compact clears it. Before edit mutations, if a snapshot exists and current raw bytes hash differs, refuse before writing with a named stale message; no snapshot means native fail-open behavior; replace_all checks inside the file mutation queue; batch edits apply stale refusal per file without changing existing partial semantics; native edit/write behavior otherwise remains host-owned. No new config flag required initially; do not alter host schema or emit hashes to model/structured output.

L4 — Implementation evidence: `b542741` + `79c5561` — registry/read/edit/rewrite/observer/wiring implemented; 300 focused unit tests, 14 pinned read compat, typecheck 0, boundaries 531/0. Independent verifier launch rejected by admission format, so no independent verdict; T1 kept open pending full gates.

L5 — Final evidence on `b59ce1e`: full package gates job-18 exit 0 — typecheck 0, boundaries 531/0, unit 3292/3292, integration 281/281, zero skips, `smoke:pack: ok`. Inline verification is the admitted substitute for the rejected verifier launch; no independent verdict is claimed. T1 closes on inline evidence; no benchmarks/model calls (S4). T2/T3/T4 remain Pending.

L6 — T2 evidence: examples added only where schema alone was ambiguous (scope vs workdir, read batch/selectors/tail outline, edit `files`+stale retry, rewrite three forms with a capture, search_many Codemode batch, bash `workdir` call); each is tool-owned text that disappears with its tool, direct `search` never names `search_many`, and the loadout seam/arm-off path adds no example bytes (pinned-host descriptions-request green). Payload budget raised exactly by the shipped example bytes (1491→1925, ceiling 1950) with per-tool deltas still exact-pinned. Counts: RED 9 fail/233 pass of 242; GREEN 312/312 focused, 584/584 contracts+tools, 121/121 prompts/hooks/rewrite, 17/17 pinned compat, typecheck 0, boundaries 531/0. No independent verdict; T3/T4 remain Pending.

L7 — Parent review correction: the edit stale-retry guideline initially named `read`; replaced with tool-agnostic `re-read the file and retry fresh` so an unavailable/hidden `read` is never named; payload delta updated edit 761→765, total 1921→1925 (still ≤1950). Focused 255/255 tests green after correction; no independent verdict.

L8 — T3 review decision: prior read-only upstream audit (Engram `providers/native-backend-boundaries`) and current provider-port review identify fff-style warm indexes and ast-sgrep stdio/native backends as candidates, not an adopted migration. Retained warm state raises total memory; a replacement requires parity, root/scope isolation, freshness, bounded memory and native fallback evidence first. With no dependency selected and benchmarks forbidden by S4, no code or performance claim is added; existing bounded ripgrep/CodeGraph providers stay shipped. T3 closes as reviewed/deferred; T4 typed search_many slice is next.

L9 — T4 typed search_many slice closes independently on `de40d00`: S1/S2/S3/Risk 2 met; 13/13 probes, 156/156 focused unit, 9/9 pinned integration, zero skips, typecheck 0, boundaries 531/0. Remaining T4 sub-items (edit range/symbol targeting, write/native improvements, adaptive loop/retry and dynamic guidance lifecycle) remain pending; no claims or benchmarks.

L10 — Final package gates job-19 on `91266fe` exit 0: typecheck 0, boundaries 531/0, unit 3310/3310, integration 281/281, zero skips, `smoke:pack: ok`. T4 remains partial only for the pending sub-items; no benchmark/model calls/publication.
