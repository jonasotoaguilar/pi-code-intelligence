# Workflow token efficiency: traces, ideal flows, tool/guidance improvements

Branch `feat/workflow-efficiency` from `6d3585a` (`main` after PR #117). Owner-authorized follow-up cycle; budget remaining ~$4.3 of the $5 cycle allocation. Native `A` baseline is fixed (`workflow` $0.025587 / 499,569 tokens / 52 turns / 212.8 s; `tooling` $0.007512 / 144,065 / 27 / 66.3 s) and is not rerun while native is unchanged.

## Specs

- S1: "En workflow, aun estamos gastando mas tokens que vs nativo. Y aunque hay una mejora en tiempos y turnos no ed muy significativa."
- S2: "Revisaste el detalle? El thinking, su tools y demás? Porque necesitamos identificar, lo que hace."
- S3: "Ver la tares y analizar cual sería el mejore flujo dd acción, los pasos idóneos para obtener todo el contexto relevante y realizarla. Con eso calcular cuantos turnos y tokens tomarías. Oses que calcules manual cual seria el mejor caso, si el mejor caso gasta mas tokens o turnos es porque hay un defecto o puntos de mejora en las tools que hay trabajar, investigar el problems que presentan o los puntos que aumentan gasto o que provoca que igual sean varios turnos."
- S4: "Si el mejor camino es bastante mejor el problema esta en como la usa aun, no le saca todo su potencial, ahí el problema o enfoque pars enfrentarlo es el toolking descrip, guidelines, recordatorios, guards, bloqueos, etc. Hay que hacer no solo que las use, sino que las usen lo mejor, lo mas eficaz y eficiente que debería."
- S5: "O pueden ser en parte ambos. Pars cads problems detectados hay que consultar docs y repo upstream haber si hay soluciones o enfoques ya pensados e investigar en web y probarlos. Sino tu mismo con todo lo que sabes y haz probados ides in enfoque o idea de solución y probarlo."
- S6: "Puede ser que search aun requiera muchos turno pars bash o que lo use en varios turnos. Quizás ver como mediante prompt, variable, modo una para recabar tofo el contexto de una, o quizas eso le da demasiado contexto demás. Quizás algún detectos, variable o algo para detectar mejor lo que realmente necesita, como relacionar a si query o tarea. Nose si que pudiera definir la tarea o nose."
- S7: "Hay muchas ideas o razones quebsesn alto, así que sigue el ciclo de mejoras, que no es solo diets de promot tools y demás sino también mejorar, modificar las tools (quizás estén mal, muchas variables, o pocas variables, o mal diseñadas enfocadas, su output, le falta filtros, etc)"
- S8: Preserve honesty/passes/adoption/turn and wall gains; no new dependencies or default-on gates beyond existing contract; keep `A` fixed and only benchmark system arms.

## Tasks

- T1 [done] — Capture fresh S/TG/CFQ raw traces (workflow + tooling, 2 reps, A not rerun) into `$TMPDIR/efficiency-traces`; analyze per-task thinking/tool/turn/token trace against workflow-required and other tasks/ideal lower-bound (turn/token estimate), separating tool defect vs model underuse.
- T2 [done] — Inspect upstream repos/docs (Express, Hono, Pi host, `docs/SEARCH_BENCH_OPTIMAL_USAGE.md`, `docs/BASH_EXPLORATION_PATTERNS.md`, relevant research) and web for existing exploration/tooling designs relevant to findings.
- T3 [done] — Implement highest-value fixes on tools and/or guidance (search multi-anchor / task-intent / batching / output filters, read/edit/rewrite ergonomics, guards) with tests and contract updates; keep default-off gates honor.
- T4 [done] — Validate with focused tests and live paired system-only benchmark vs fixed native baseline; iterate if defects remain.
- T5 [in_progress] — Full gates, independent verification when admissible, report, PR/merge.

## Log

- L1 — Owner request verbatim (2026-12-25):
"En workflow, aun estamos gastando mas tokens que vs nativo. Y aunque hay una mejora en tiempos y turnos no ed muy significativa.

Revisaste el detalle? El thinking, su tools y demás? Porque necesitamos identificar, lo que hace.

Ver la tares y analizar cual sería el mejore flujo dd acción, los pasos idóneos para obtener todo el contexto relevante y realizarla. Con eso calcular cuantos turnos y tokens tomarías. Oses que calcules manual cual seria el mejor caso, si el mejor caso gasta mas tokens o turnos es porque hay un defecto o puntos de mejora en las tools que hay trabajar, investigar el problems que presentan o los puntos que aumentan gasto o que provoca que igual sean varios turnos.

Si el mejor camino es bastante mejor el problema esta en como la usa aun, no le saca todo su potencial, ahí el problema o enfoque pars enfrentarlo es el toolking descrip, guidelines, recordatorios, guards, bloqueos, etc. Hay que hacer no solo que las use, sino que las usen lo mejor, lo mas eficaz y eficiente que debería.

O pueden ser en parte ambos. Pars cads problems detectados hay que consultar docs y repo upstream haber si hay soluciones o enfoques ya pensados e investigar en web y probarlos. Sino tu mismo con todo lo que sabes y haz probados ides in enfoque o idea de solución y probarlo.

Puede ser que search aun requiera muchos turno pars bash o que lo use en varios turnos. Quizás ver como mediante prompt, variable, modo una para recabar tofo el contexto de una, o quizas eso le da demasiado contexto demás. Quizás algún detectos, variable o algo para detectar mejor lo que realmente necesita, como relacionar a si query o tarea. Nose si que pudiera definir la tarea o nose.

Hay muchas ideas o razones quebsesn alto, así que sigue el ciclo de mejoras, que no es solo diets de promot tools y demás sino también mejorar, modificar las tools (quizás estén mal, muchas variables, o pocas variables, o mal diseñadas enfocadas, su output, le falta filtros, etc)"
- L2 — Native baseline decision confirmed: reuse saved A values; no A rerun unless native changes. Existing report corrected (`6d3585a`). Fresh S/TG/CFQ trace run launched (workflow + tooling, 2 reps, no A) in `$TMPDIR/efficiency-traces`.

- L3 — Pre-change trace run on current tooling (S,TG,CFQ; workflow 24 + tooling 18 cells; no native rerun; raw in `$TMPDIR/efficiency-traces`): workflow S 902,896 tok/$0.036777/54t/8/8, TG 707,339/$0.031344/57t/7/8 (one verifier-pass at turn-limit), CFQ 631,039/$0.030409/48t/8/8; tooling S 168,300/$0.008829/22t, TG 228,817/$0.010052/28t, CFQ 192,972/$0.009859/23t. Bash dominated workflow tool results (S 216.7/286.8 KB, TG 119.4/160.2 KB, CFQ 55.5 KB bash + 90.3 KB read); Hono had zero search calls in all arms; Express read full 14–25 KB files and used Bash ranges/Python edits; CFQ refactor got verification-partial on default symbol search and wasted test-setup turns; rewrite-bulk pre-searched before preview. Best manual workflow baseline recorded before mutations in benchmarks/reports/optimal-workflow-baseline.md.
- L4 — Research: docs/SEARCH_BENCH_OPTIMAL_USAGE.md, docs/BASH_EXPLORATION_PATTERNS.md, upstream local agent/tooling prompt sources and web results (cost-efficient harness/cache-read dominance, FuseSearch redundant parallel invocations, tool context management, parallel-tool policy). Implication: guard/JIT + better read/search + task-intent recipes; test each empirically.
- L5 — Guard v1 (SGB/TGB/CFQB 2 reps, 24/24 verified): SGB 1,098,107 tok/$0.040913/62t, TGB 983,532/$0.038243/68t, CFQB 891,273/$0.038172/60t — all worse than baseline S 902,896/CFQ 631,039 due redirection into many ls/read/search/codemode loops. Meanwhile trace exposed two real tool defects: read outline missed function-valued assignments (Express response.js 368 B/9 entries, application.js 121 B/2), and empty literal regex searches gave no regex:true hint (4 wasted TGB searches). Implemented fixes: assignment-valued declarations in read outline (response.js → 1,205 B/29 entries, app.js → 729 B/19; tests) and regex-looking literal empty-result hint in search (tests).
- L6 — Guard v2 (1 rep, 12 cells, after fixes/JIT update): SGB 360,221 tok/$0.014136/30t/84.2s, TGB 387,017/$0.015817/28t/93.1s, CFQB 325,134/$0.014558/28t/88.0s vs same-week no-guard 1-rep S 304,923/TG 347,928/CFQ 301,721. Still no token win; guard gate/arms removed (negative result documented in benchmarks/reports/workflow-efficiency.md).
- L7 — Task-intent routing: added bench extension task-routing.ts (history/rename/inventory/facts/fix/namedEdit/general recipes from first user prompt; no project names; stable bytes) and arms TGI/CFQI. Screen 1 (1 rep): TGI 324,132 tok/$0.016427/25t (Express 66,075/4t; refactor 36,042/5t; fix 41,915/5t; Hono 180,100/11t) vs CFQI 408,725/26t. Inventory recipe updated to stop once asked set complete; TGI rerun 4 workflow cells: 271,582 tok/$0.012658/21t/70.6s (Hono 180k→98k/7t).
- L8 — Final TGI validation (2 reps, workflow 8 cells + tooling 6 cells, all 14/14 verified): workflow 643,500 tok/$0.029857/46t/124.3s vs pre-fix S 902,896/TG 707,339/CFQ 631,039 (S −28.7% tokens/−18.8% cost/−14.8% turns, TG −9%/−4.7%/−19.3%, CFQ +2%/−1.8%/−4.2%); native fixed baseline workflow 499,569/$0.025587/52t/212.8s (TGI +28.8% tokens, −11.5% turns, −41.6% wall). Tooling TGI 177,529/$0.010043/24t/56.6s vs S 168,300/TG 228,817/CFQ 192,972 and native 144,065/$0.007512/27t/66.3s. Report: benchmarks/reports/workflow-efficiency.md; baseline addendum updated in benchmarks/reports/optimal-workflow-baseline.md.
- L9 — Cleanup: removed negative Bash-guard gate/arms/tests; kept product tool fixes (read outline assignments, search regex hint), guidance updates and bench task-routing extension/arms; full gates/PR/merge in T5.
