# Bounded read continuation for large files
Branch: `fix/evidence-driven-tooling`; baseline `517e6b0`. Local commits; no benchmarks/publication.
Verification: deterministic offline tests and pinned Pi 1.10.0 host.

## Specs

- S1. “Igual read las mejoras cuando lee muy grande creo, el resto quedaba tipo outline, no recuerdo bien, era un plugin ese, igual estaba interesante, entre otras. Estas interesantes deberías encontrarlas tu, no nombrarme cada una”
- S2. “Para aumentar velocidad, tarea tomen menos tiempo y gaste menos tokens, menos turnos mas bien.”
- S3. “por el momento no hagas mas bench”

## Tasks

- T1 — S1–S3. Done (`c3c0e0d` + regression test `a8b43e8`). Independent verifier met S1, Risk 2 and Risk 3: exact stream tee, UTF-8/ERROR/cap filters, bounded model-text-only footer, byte-identical non-target reads; 71 read unit tests, two pinned-host runs pass, 133 hook/index wiring tests pass, typecheck and boundaries 521/0, independent probe assertions pass. Earlier isolated integration failure not reproduced under low load.

## Log

L1 — Owner direction:

> Igual read las mejoras cuando lee muy grande creo, el resto quedaba tipo outline, no recuerdo bien, era un plugin ese, igual estaba interesante, entre otras. Estas interesantes deberías encontrarlas tu, no nombrarme cada una

L2 — Design from pinned Pi source and prior exploration: `read` native streams text through `operations.createReadStream` to EOF, stores only the shown window and counts the rest; `details.truncation` gives exact `totalLines`/`outputLines`; `structuredContent` mirrors content. Use a tee in `createReadStream` that captures exact bytes read only for plain direct `read` on supported text extensions, bounded; run the host definition with those operations so host output, scope validation, errors, renderers, `details`, and `structuredContent` stay native. Append a compact model-text-only continuation map only when the host actually truncated a plain full-file read; never for batch, nested Codemode, selectors, or explicit offset/limit reads. Keep programmatic visible content unchanged. If the read does not truncate, or AST parsing/outline fails/unsupported/language/size cap, return the host result byte-for-byte.

L3 — Outline must be computed from the same captured bytes when intact and within the capture bound (or omitted when not), never re-read stale disk content or estimate ranges. Show symbols located after the shown window (and/or omitted region) with exact line, kind, and name/short signature, bounded; tell the single useful next `offset`. Do not present missing map as empty coverage. No new index maintenance or hidden subprocesses if avoidable; initial supported languages are limited to parser-supported TS/JS extensions and report nothing outside. Tests must cover exact truncation trigger, byte-identical non-truncated/selector/batch/nested reads, exact line ranges and CRLF, over-cap fallback, parser failure, and model/structure separation.

L4 — Candidate `c3c0e0d` (1,081 lines with tests): `lib/pi/tools/read-outline.ts` tees host `createReadStream` chunks up to 1 MiB, requires host `details.truncation.truncated`, full/complete capture, fatal UTF-8, parser program root without ERROR nodes, TS/JS/TSX extensions, and emits <=12 symbols/<=2048-byte model-text-only footer anchored at host next offset, preserving `details`/`structuredContent`; only direct plain full-file reads (`annotate`, no offset/limit/selector, not batch, no nested parent marker) use teed operations. Worker 16/16 outline and 71/71 combined read tests; pinned integration passed 1/1 but 1 of 6 earlier runs failed under concurrent dirty workers/load (no reproducible cause reported). Parent ran 71/71 unit tests; integration rerun and independent verification pending after noisy workers finish. No new tool/flag/package changes.

L5 — Independent verifier met S1, Risk 2 and Risk 3: 71/71 read unit tests, two pinned-host runs 1/1 (no skips), 133/133 hook/index wiring tests, typecheck exit 0, boundaries 521/0, independent probe assertions pass; source review confirms copied chunks, complete=false on early return/over-cap, host-equal stream sizing, no disk re-read, invalid UTF-8/ERROR filtering and native details/structuredContent preservation. Earlier isolated integration failure did not reproduce in two low-load runs. Durable boundary regressions added in `a8b43e8` (5/5, typecheck exit 0).

L6 — Final package gates job-17 on `507f248` passed: typecheck 0, boundaries 524/0, unit 3176/3176, integration 278/278, zero skips, `smoke:pack: ok`. No benchmarks/model calls/publication.
