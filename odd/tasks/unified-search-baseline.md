# Unified search product baseline
Branch: `feat/unified-search-baseline`. Start from `9b58f18`. Delivery: local work units; publication is separate.

## Specs

- S1. “si el proposit odel plugin es reducir turnos, mejorar resultados tarea, reducir tiempo que tarda una tarea, opcionalmente quizas reducir gasto de tokens.”
- S2. “una sola tool para explorar, la de "search" que tenia dentro grep, find, explore y demas. Pero configurarla con auto, y en la descrip de la tool hacerla bien fuerte, con ejemplos y demas.”
- S3. “si necesita nose altro literal ponga solo el texto (para que busque por grep o si detecta que busca simbolos por symbol), o si quiere todo el contexto ponga una pregunta o algo tipo query para que use explore y le traiga todo el contexto asociado para la tarea”
- S4. “que paso con bash con workdir tambien lo borraste”
- S5. “entregamue lo que te pedi, usa los recursos, inestigacion, consultas web, haz lo que te piden mierda, no un pi nativo”
- S6. “Quiero algo funcional, no teorias, y con pruebas, no descartar porque si. SI algo fallo o no dio resultado revisar e investigar porque”
- S7. “O quizas existen nuevos enfoques, disenos o ideas, de otros proyectos, open source, harnnes, plugins. Quizas algo rescatable a probar o incroporar a un enfoque que ya tenemos u opcion”

## Tasks

- T1 — S2–S3, S5–S6. Done. Product tool, tool-level tests and contract in `f346e61`; scope/outcome correction `065feba` independently rechecked, focused 19/19. Risk: item 2 (new scoped tool entry point).
- T2 — S4–S5. Done. Product registration/defaults, host proof and README in `86f9de3`; default host seam and compatibility fallback independently verified. Risk: item 3 (default configuration and tool ownership).
- T3 — S1, S5–S7. In progress; parent inline. Diagnose prior adoption, contrast open implementations, verify the actual default surface and compare with bare Pi. Separate adoption, evidence, correctness, turns, wall time and secondary token/cost data.

## Log

L1 — Original request:

> y porque mierda hiciste eso, si el proposit odel plugin es reducir turnos, mejorar resultados tarea, reducir tiempo que tarda una tarea, opcionalmente quizas reducir gasto de tokens. No hiciste ni una mierda, me diste un pi nativo, para que usaria este plugin entonces si no ofrece nada, en que momento de desvbiaste tanto, tanto trabajo para que me digas que no cambia nada.
>
> investigaste caleta, tienes ejemplso, todo a tu dispocicion y no me entregaste nada, solo hiciste opciones, no me diste lo que te solicite , un diseno con resultados funcional que cumpla lo que buscamos. Tantos pruebas, bench y una mierda.
>
> si me dices que es por intencion o deteccion automatico, no era mejor el diseno de una sola tool para explorar, la de "search" que tenia dentro grep, find, explore y demas. Pero configurarla con auto, y en la descrip de la tool hacerla bien fuerte, con ejemplos y demas. De que si necesita nose altro literal ponga solo el texto (para que busque por grep o si detecta que busca simbolos por symbol), o si quiere todo el contexto ponga una pregunta o algo tipo query para que use explore y le traiga todo el contexto asociado para la tarea, o cosas asi, diferentes), con los ejemplos o nose que mas, tu investigaste como hacer las tools bien, que requieren, reddacion, tokens, etc.
>
> o si probaste con tool explore aparte, que paso con bash con workdir tambien lo borraste, no entiendo que mierda disenaste, todos lo cambios y trabajo al pedo, cuanto gastamos y construimos para un pi nativo me entregues.
>
> entregamue lo que te pedi, usa los recursos, inestigacion, consultas web, haz lo que te piden mierda, no un pi nativo

L2 — Starting evidence: `docs/BENCHMARKS.md` §8.6–8.7 records a discovery-heavy turn signal for `U` (unified search with explicit modes, including `auto`), but one use in 24 cells for `AR` (shape-only). Port the evidenced candidate, make `auto` the natural path, and do not treat declaring a tool or replaying a fixture as an agent improvement. [Anthropic](https://www.anthropic.com/research/writing-tools-for-agents) and [OpenAI](https://developers.openai.com/api/docs/guides/function-calling) support one purposeful workflow entry point, clear argument boundaries, concrete examples, targeted output, and task-level evaluations. No system prompt playbook or forced interception is needed.

L3 — Product composition: new sessions get `search` and, where the existing replacement gate permits, `bash` with `workdir`. Keep native `read`, `edit`, and host-selected fallback tools; do not force an active set or weaken a launcher/scope guard. Search uses the same read authorization and workspace cache as `explore`. Externally, `query` is enough: literal, path/glob, identifier or relationship question; explicit mode may disambiguate rather than forcing the model to select a mode on every call. Historical benchmark arms must be pinned to their historical surfaces. Risks: item 3 (default tool ownership/config/benchmark contracts) and item 2 (search file scope and tool authorization); verify independently.

L4 — Benchmark instrument: `A` (bare Pi) vs `S` (production package defaults, identical task prompts and native tools, adds `search` and verifies the claimed Bash ownership). Historic arms pin product search off and keep their prior integration. Planned `arch`: eight pinned discovery tasks, three repetitions, 48 cells; verify success before claiming turn or time gains, track actual use and returned evidence, report composite-task sample separately, include index work in wall time. No live run without an explicit per-run cap approval. Focused RED exit 1 (25 pass, 3 fail on missing arm/control pins), plan dry run exit 0 (16 cells in one-repetition smoke); focused GREEN awaits T2's schema.

L5 — User selected “Sí, hasta USD 5 y 48 intentos”. Authorization is for the `arch` A/S comparison with three repetitions after functional proof, not for unbounded repetitions or a follow-up prompt run.

L6 — User correction:

> lo de search es una idea, teniamos varias mas, si te vi buscar nuevas, investigar, probar combinaciones. Quiero algo funcional, no teorias, y con pruebas, no descartar porque si. SI algo fallo o no dio resultado revisar e investigar porque, puede que sea el enfoque correcto pero pusite mal la tool descripcion, muy corta o quizas le faltaba un prompt system global aparte. O quizas existen nuevos enfoques, disenos o ideas, de otros proyectos, open source, harnnes, plugins. Quizas algo rescatable a probar o incroporar a un enfoque que ya tenemos u opcion

L7 — Evidence audit: zero-call runs measure selection for that request, not retrieval efficacy. Previous shape-only and reorder/redirect treatments changed more than one variable. Examples changed mode diversity without increasing call count in the isolated examples arm. A global playbook moved call count from single digits to dozens but told the model not to re-verify, alongside a fall in verified answers. Open implementations demonstrate separate narrow lexical tools and a per-call working directory; targeted shell search with concise global instructions; and ranked repository maps under a token budget. The product takes the narrow-text-versus-relational distinction and workdir, not an always-on map or a blanket redirection rule. If the surface is visible but not selected on relational tasks, isolate a focused tool-boundary nudge versus the same surface; if used but incomplete, fix evidence first. The paid authorization applies to A/S only.

L8 — Parent correction: related uses one retrieval budget rather than three; inactive search is refused before workspace resolution; coverage does not replace verifying missing evidence. Public regressions RED exit 1 (two intended failures), then focused GREEN exit 0 (36 tests). Real host: default search executed a literal query, Bash workdir applied per call, native tools and compatibility gate unchanged; 3/3 passing. First broad unit gate failed on three legacy fixture assumptions (native benchmark config and two mocked doctor ownership reports); corrected fixtures pinned to their intended surface, then 117/117 focused. Full rerun and independent verification pending. Delivery boundaries (local; no publication): `f346e61` search adapter/contract/regressions, `86f9de3` baseline defaults/host proof, `e7ebcf0` benchmark and ledger, `39abc19` fixture correction. The tool plus its public tests exceeds the advisory slice size; do not cut coverage to meet it.

L9 — User clarification:

> igual lo de skill diet y otras investigaciones de que estan pre entrenados a usar ciertas tools para tarea, por eso es importante el prompt system, skills, descirpcion, ejemplos, poner quizas antipatrones o no hagas esto en este caso, o haz esto en este caso, ahi lo investigate recuerdo.

The user reiterated learned tool preference, system prompts, skills, wording, examples and anti-patterns. Primary guidance from a skill-slimming project's own report recommends the lowest instruction layer that still reaches the agent in time plus same-task old/new/no-skill comparisons. A provider reports examples improving complex argument accuracy in its own test, not repository-task performance. Here the positive instruction is when to ask one relationship question, the negative instruction is not to infer completeness from a partial result, and existing native Bash remains usable. If adoption is weak despite correct delivery, evaluate a single bounded guidance change against the same candidate; do not bundle new prompts, examples, position and routing in one causal comparison.

L10 — Independent verifier on `39abc19`: S2, S4 and the S5 host seam met; S3/S6 incomplete. Real CodeGraph 1.6.7 returned verified definition/caller ranges (related one open). Four repros: Pi reinterpreted leading `@` in a canonicalized relative scope for text and paths; an absolute file under an explicit scope was prefixed twice; timeout/cancellation could trigger fallback; an empty fallback omitted scope and coverage. Parent regression suite reproduced all four (15 pass, 4 fail); canonical absolute host paths, scope-relative paths for absolute queries, terminal outcome checks and explicit empty fallback coverage corrected them (19/19). Full unit pass on prior candidate: 2916/2916. Full integration exit 1 (262/264): two historical replacement-surface cells inherited search default and had not pinned their old tool list; explicitly pinned that fixture's old feature configuration. No paid calls before recheck.

L11 — Independent recheck passed on `065feba`: 19/19 committed unit tests, eight formerly failing verifier cases now pass, scoped companion with real CodeGraph 1.6.7 now passes, and fixture hashes unchanged. Committed follow-up assertions cover the verifier's sibling-scope refusal and empty path fallback through the same public test cases (19/19 after adding the assertions). Full corrected gates: typecheck and boundaries exit 0 (497 files), 2919/2919 unit and 264/264 integration tests. Package verification initially failed because the standalone smoke process inherited launcher markers and correctly reported the compatibility fallback on stderr. Isolated that scratch process's environment; the pinned-Pi package smoke now passes and reports `search` on and package-owned `bash` with native `read`/`edit`. No production gate changed.
