# Context Engine roadmap — neutral routing defaults, structured-output parity, evidence baseline

Branch from `main` `82c8ce4` (#124). Authorized large ODD feature document, bootstrapped before any source writes. This slice is documentation-only: no source, schema, or filter changes, and no paid experiment runs, until the tasks below say otherwise. Source research: the gitignored `docs/research/CONTEXT_ENGINE_RESEARCH_AND_ROADMAP.md` in this same repository (see Log L2); its full text is not reproduced here.

## Specs

- S1: "resultados de investigacion de otro agente, revisalo y analizalo"
- S2: "empeiza el plan de mejoras para el plugin"
- S3: "reucerda que siempre puedes investigar mas en web"

## Tasks

- T1 — S2. Fix and verify neutral routing defaults in `search` (first implementation slice). RED-before-fix public execution cases for the core routing defaults: fields supplied at their neutral/default values (for example `regex:false`, `ignoreCase:false`, and the default `output_mode:"content"` projection) must not silently reroute a structural query to the text route. Preserve explicit `regex:true` intent, and preserve the existing search-granularity T3 option-precedence narrowing behavior (`resolveEffectiveSearchMode` in `lib/pi/tools/search.ts`), pending the baseline checks in T3 below. Non-default filter semantics beyond these core defaults are not changed in T1. Risk: item 3 (shared search retrieval behavior).
- T2 — S2/S3. Audit text/path structured-output parity as an offline design, with an explicit compatibility scope. Deliverable is the audit/design only in this slice: which routes currently deliver structured data versus a rendered string, what a single canonical typed result would have to preserve for direct and Code Mode consumers, and what compatibility surface (pinned Pi version, providers, serialized schemas) bounds any later implementation. No schema or output-shape change is authorized by T2 itself. Risk: item 3 (shared search output and pinned tool contract).
- T3 — S2/S3. Specify an offline evidence evaluation plus a serialized metadata baseline, before changing search filters/schema beyond T1 or running any paid experiment. The specification must define: the offline evidence cases and gold/trajectory evidence they check; the serialized metadata baseline (the tool definitions, schemas, and descriptions actually serialized, with sizes); and the comparison method against that baseline. Search-filter/schema expansion and paid experiments stay blocked until this baseline exists. Risk: none for the specification itself; it gates item-3 changes and any paid run.

## Future priorities (outside the initial implementation tasks)

Noted from the research roadmap for later ODD features; none of these is authorized by T1–T3 above, and none is claimed as validated here:

- Set/inventory-style exploration queries over the existing index, where a queryable feature is verified case by case instead of assumed.
- Evaluating an optional canonical structural-query grammar against the current free-query routing, without classifying the user's prompt by language-specific words.
- Verifying the read/edit/write/rewrite model-facing contracts against what providers actually serialize, and reducing repair loops where evidence supports it.
- Evidence reuse, Project & Change, and Verification Context as shared, selective services over existing modules, rather than duplicated mechanisms.
- End-to-end cost instrumentation (cache, input/output, latency) so future comparisons separate price, context load, time, and compute.

## Log

- L1 — 2026-12-25: User verbatim: `/home/jona/mnt/sv-home/dev/projects/pi-code-intelligence/docs/research/CONTEXT_ENGINE_RESEARCH_AND_ROADMAP.md resultados de investigacion de otro agente, revisalo y analizalo, luego empeiza el plan de mejoras para el plugin, reucerda que siempre puedes investigar mas en web`
- L2 — 2026-12-25: Parent decisions recorded from repository evidence. (1) The research snapshot declares baseline `21fcb69`, which predates #124; the current baseline is `main` `82c8ce4`, so snapshot findings must be re-checked against HEAD before implementation. (2) The document source is the gitignored `docs/research/CONTEXT_ENGINE_RESEARCH_AND_ROADMAP.md` in this same repository, not the mounted path named in L1. (3) Both the current report and the code show mixed evidence for Code Mode; there is no global promotion, and the native fixed arm (A) is retained as the baseline comparator. (4) No paid run is authorized in this slice. Scope for the first implementation is T1–T3 above; future priorities listed in this document remain outside the initial implementation tasks.
- L3 — 2026-12-25 (T1 in flight, not done; no commit): Narrow selection-only fix in `resolveEffectiveSearchMode` — shipped-default values (`regex:false`, `ignoreCase:false`, `context:0`, `output_mode:"content"`) no longer select a route, so a structural (incl. multi-intent) or path-like query keeps its auto route; `presentGranularityFields` and text/path execution are unchanged, so explicit neutrals on an already-effective text route still reach the provider as literal/case-sensitive and active siblings still select text. `context:0` on an auto-path query now keeps `path` (bounded walker answers, public text byte-identical to the omitted path answer in the differential probe). RED observed before the fix (structural+neutral rerouted to text, intents/structured lost; path+`context:0` rerouted to text); GREEN after. Differential vs a `git archive HEAD` baseline copy in OS temp: omitted/text-neutral/active/include/context cases identical (outcome, text, details, provider calls); differences confined to path+`context:0`/`regex:false`/`ignoreCase:false`/all-neutral (text no-match → path listing). Active `regex:true`, `ignoreCase:true`, `output_mode:"count"`/`"files_with_matches"`, positive `context`, include/exclude and validation/refusals preserved. No new field, no config-default change, no paid run; T2/T3 untouched. Parent verification pending.
