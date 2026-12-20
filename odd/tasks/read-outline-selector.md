# Explicit read outline selector and multi-symbol reading

Branch: `feat/read-outline-search-intents`; baseline `7d3c0e1` (main). No benchmarks/model calls/private material; deterministic offline tests and pinned host tests.

## Specs

- S1. “no existe el parámetro outline. o entiendoi esa estupidez en read. Porque mencionans algo qeu dices que no exite? lo confundes, es una descreip. Aparte que paso con outline? no se supone que lo habiamos metido a read, apra que leyera el outline del archivo? porque se saco y em su lugar metiste estuipidamene y sin justificacion no existe (no leiste toda las docs e investigacion sobre el etema?)”
- S2. “outline porque no se implemento, lo habiamos sacado inspirado en otro plugin recuerdo, y quedamos de meterlo a read, no solo lo del fotter, no entiendo en que moment ose cambio eso. Hay que agregarlo y actualizar la tool descrip y demas, el outline es fuerte digo para leer solo las funciones que necesita, puede leer el outline y depuese u nsolo read leer solo los simbolos que necesitas (se puede hace eso, en un read leer varios simbolos?)”
- S3. “l ode outlien revisa primero de donde salio, fue de un repo upstream recuerdas? para ver bien el diseno y demas y lo de lectura luego con symbols”
- S4. “por el momento no hagas mas bench”

## Tasks

- T1 — S1–S4. Implemented (checks below). Explicit `read({path, outline:true})` (single-file, exclusive with offset/limit/selectors/reads), returning a bounded symbol outline (ranges/kinds/names/signatures) without body text, reusing the in-process multi-language outline extraction and exact/snapshot-safe bytes; the prompt clause “no `outline` parameter exists” is removed; read guidelines/schema/contracts/payload/tests and pinned host cases updated. Automatic tail footer for truncated direct reads and all existing read behavior kept; no disk re-read/parser race. Multi-symbol reading uses the existing `read({reads:[...]})` batch with symbol or outline-derived offset/limit (documented and tested), not a redundant top-level array.
- T2 — S1–S4. Pending. Verify integration, docs/ledgers, full gates, PR and merge to `main`; no benchmarks.

## Log

L1 — Origin trace: upstream `pi-read-map` supplies the auto-on-truncation map idea; its successor `pi-hashline-readmap` supplies explicit `map:true` plus symbol-only reads (with staged snapshot consistency, fuzzy lookup, and map caps); neither upstream has `symbols[]` multi-symbol parameter. Our prior implementation only adapted the auto tail footer and never shipped explicit outline; the prompt line “no `outline` parameter exists” was an unjustified narrowing to be removed.

L2 — Parent design decision: add `outline?: boolean` to `read` as an explicit single-file mode, exclusive with offset/limit/section/key/symbol/reads; return model-visible bounded symbol listing (no raw body), with structured metadata and honest refusal for unsupported/parse/oversized input. Reuse the existing multi-language registry and extraction from captured bytes; no new dependencies. Multi-symbol reading remains `read({reads:[...]})` (up to 10 items/51,200 bytes; multiple `{path,symbol}` or ranges from outline), documented with examples; no top-level `symbols:string[]`.

L3 — Implementation evidence (T1): explicit outline formats from one bounded capture (1 MiB source cap) through the existing `extractSymbols` registry path; listing capped at 100 symbols / 8192 bytes with exact omitted count (`[read outline: <path>]`, `- <start>-<end> <kind> <name><signature>` lines, `(no symbols)`); details `{selector:"outline", path, symbols, omitted}`, no content/digest, no snapshot record/refresh; named refusals for unsupported-language (PHP/Vue), invalid UTF-8, parser failure, over-cap, incomplete capture and read failure; `outline:false` and all pre-existing read forms byte-identical (native deep-equal pins), automatic tail footer (1 MiB/12/2048) unchanged. RED 20 failures / GREEN: focused read+outline+contracts 142/142, full unit 3426/3426, real-host compat (read-outline, read-past-cap, replacement-mode, replacement-surface) pass, `npm run typecheck` exit 0, `npm run check:boundaries` 539 files 0 violations. Payload: read delta 663→887 (+224 = outline schema property 118 + snippet 11 + guidelines 95 net, joined guidelines 474/512 bytes), total 2653→2877, budget raised minimally 2700→2900. No benchmarks run (S4).
