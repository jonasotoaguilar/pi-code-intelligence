# Benchmark realignment: gentle-shell as baseline, real repos, three fronts

## Specs

**S1 — Baseline is gentle-shell, not bare Pi.** The owner's words: "El base no seria pi sin nada,
seria una copia de mi pi o mas bien gentle-shell, aquí el base es gentle-shell." Every comparison
is "gentle-shell (base) vs gentle-shell + this package", on the same model, thinking level, task and
limits.

**S2 — The question is size-graded.** "Los benchmarts tienen el propósito de medir como lo hace una
tarea chica, mediana y grande sin nuestro sistema vs con nuestros sistema." Each task belongs to a
declared size tier (small / medium / large), and the group is reported per tier.

**S3 — What every cell must record.** "el benchmaet debe registrar el consumí, pasos/turnos (tools
que usa) que le toma, consumo de tokens in/out/cache, tiempo total (desde cuando empezó a cuando
termino)." Cost, turns, the tool mix, input/output/cache tokens, and wall time from start to finish.

**S4 — What counts as an improvement.** "la mejora sería que la mismas tareas requieran menos turnos,
sean mas rápidas, menos consumo. Otro factor es si mejor el resultado, por ejemplo un benchmsrts de
detectar bugs o vulnerabilidades, evaluar el base vs con nuestro sistema/plugin." Two axes:
efficiency (turns, wall time, cost, tokens) and outcome (did it find the bug / vulnerability /
implement correctly).

**S5 — `docs/research/` is local only.** "la carpeta docs/resesrch (que no se debe versionar, va en
ignore o demás, excluir, es solo de uso local)". Nothing under `docs/research/` is committed.

**S6 — Real repositories, reused.** "Para benchmarts podrías usar hasta repos públicos, hay varios
open source como que le tienen vulnerabilidades a propósito para porbsr que agentes lo encuentre, o
tiene pequeño, mediano, grandes para explorar, asignarle un implementación o verificación que serian
los 3 frentes, el benchmarts lo puede clonar y usar en ruta reutilizable y era." Three fronts —
exploration, implementation, verification — on cloned public repositories (including deliberately
vulnerable ones), cached in a reusable local path.

**S7 — Not using `explore` is a design defect to fix.** "si no esta usan tool de explore ahí tenemos
un gran problema, y se debe diseñar una solución."

## Audit of the current environment (2026-12-12, `main` @ `10301e6`)

| S# | Requirement | What exists today | Verdict |
|---|---|---|---|
| S1 | Baseline = gentle-shell | Arm A is "native-pi": `extensions: []`, native tools, and **every arm shares one host binary** (`PI_BIN`, default `pi`) and one generated agent dir | **Wrong baseline**: the comparison is "bare Pi vs package", never "gentle-shell vs package" |
| S2 | Size tiers | One 57-file fixture, 16 tasks; non-code suite on an 8-file fixture; no tier field anywhere | **Missing** |
| S3 | Metrics | `metrics.ts` records `turns`, `directToolCalls`, `nestedToolCalls`, `backendCalls`, `commandExecutions`, `timeToFirstEditMs`, `wallTimeMs`, `toolCallsByName`, and `usage{input, output, cacheRead, cacheWrite, reasoning, total, costUsd}`, with `startedAt`/`finishedAt` | **Already correct**; needs only a per-tier rollup and a check that `cacheWrite` is non-zero where the host reports it |
| S4 | Efficiency and outcome | Cells record cost/turns/time and a verifier verdict | **Half correct**: outcome exists per task, but there is no bug/vulnerability detection suite and no per-tier efficiency reporting |
| S5 | research not versioned | 0 files tracked, but `.gitignore` did not exclude it | **Fixed**: `docs/research/` added to `.gitignore` |
| S6 | Real repos, three fronts, reusable cache | Hand-built fixtures only; nothing clones a repository | **Missing** |
| S7 | `explore` usage | 0 `explore` calls in 80 cells (48 non-code + 32 agents), while the tool is declared and callable (proved by `arms-real-host.test.ts`); 261 native calls in the 32-cell diagnostic | **The defect to design against** |

## The finding that drives the design

`explore` is **available, declared and functional** (the real-host integration test asserts the
declared tool set equals `arm.tools` and that a scripted call lands in `toolCallsByName`), and the
model **never chose it** in 80 cells, at both 8 and 57 files. So the cause is not size and not a
broken tool: on these tasks, `bash` + `grep` + `read` answer everything, and this model at thinking
`high` prefers them. A benchmark that never invokes the tool cannot show an improvement from it, and
a corpus alone does not fix "the task does not need retrieval" — the tasks and the tool surface both
have to change.

## Tasks

| ID | Task | Specs | Route | Commit |
|---|---|---|---|---|
| T1 | Exclude `docs/research/` from version control and verify it | S5 | parent | |
| T2 | Per-arm host: each arm names its own binary and agent directory, so the baseline can be gentle-shell | S1 | parent | |
| T3 | Repository cache: clone on demand into a reusable local path outside the repository | S6 | parent | |
| T4 | Size tiers on tasks, and a per-tier rollup of cost, turns, tokens and wall time | S2,S3,S4 | parent | |
| T5 | Detection suite: planted bugs/vulnerabilities in a cloned repo, scored on found/not found and on efficiency | S4,S6 | parent | |
| T6 | Design and test a fix for "the agent does not use `explore`" (task shape, first-call nudge, tool surface), measured against gentle-shell | S7 | parent | |
| T7 | Run the realigned pilot and report per tier and per front | S2,S3,S4 | parent | |

## Log

**L1 (owner, verbatim).** "La idea o pródigo si recurras era mejorar la exploración. Los benchmarts
tienen el propósito de medir como lo hace una tarea chica, mediana y grande sin nuestro sistema vs
con nuestros sistema. Ahí el benchmaet debe registrar el consumí, pasos/turnos (tools que usa) que le
toma, consumo de tokens in/out/cache, tiempo total (desde cuando empezó a cuando termino). La idea es
mejorar las tareas de exploración o los pasos de exploración (implementación y testeo también podrían
requerir explorar) y la mejora sería que la mismas tareas requieran menos turnos, sean mas rápidas,
menos consumo. Otro factor es si mejor el resultado, por ejemplo un benchmsrts de detectar bugs o
vulnerabilidades, evaluar el base vs con nuestro sistema/plugin. El base no seria pi sin nada, seria
una copia de mi pi o mas bien gentle-shell, aquí el base es gentle-shell. Así que revisa los
benchsemart ses correctos, su entorno/propósito y demás. Y hay que evaluar y analizar sus resultados,
si no esta usan tool de explore ahí tenemos un gran problema, y se debe diseñar una solución.
Recuerda que esta la carpeta docs/resesrch (que no se debe versionar, va en ignore o demás, excluir,
es solo de uso local) que tienes varios ejemplos de reposo que puede clonar y explorar (te permito
clonar) o docs y demás que puedes consultar web para mejorar el diseño actual deficiente (si no usa
explore o mas bien no reduce numero de turnos frente al gentle-shell base estos hay deficiencias en
el diseño). Primero hay que revisar el entorno de pruebas y bencharmats sea correctos (Y asegura que
no se versione research). Para benchmarts podrías usar hasta repos públicos, hay varios open source
como que le tienen vulnerabilidades a propósito para porbsr que agentes lo encuentre, o tiene
pequeño, mediano, grandes para explorar, asignarle un implementación o verificación que serian los 3
frentes, el benchmarts lo puede clonar y usar en ruta reutilizable y era."

**L2 (evidence, 2026-12-12).** `explore`: 0 calls in 48 non-code cells ($0.04861 + $0.05449) and 0 in
32 agent cells on the 57-file fixture ($0.06245, 32/32 verified, 261 native calls). Declared and
callable per `tests/integration/benchmarks-agents/arms-real-host.test.ts` (3/3 passing on `10301e6`).

**L3 (decision, 2026-12-12).** The audit above is accepted as the baseline for this feature. Nothing
is promoted and no default changes on the strength of any measurement taken so far.

**L4 (discovery, 2026-12-12).** How the baseline becomes gentle-shell, without copying credentials:

- `gentle-shell` is installed at `/home/sv-home/.local/npm/bin/gentle-shell` and takes Pi arguments
  after `--`: `gentle-shell [options] [-- pi-args...]`.
- `--home <path>` selects a custom agent home, so a cell can get its own home instead of the
  default `~/.gentle-shell/agent`. A **fresh** home needs no provider sign-in material because paid
  runs already authenticate with `OPENCODE_API_KEY` from the environment, and copying the host's
  private configuration files is forbidden by the private-material rule.
- Therefore **both** arms run `gentle-shell`: the baseline passes no `-e` and no package config, the
  treatment passes `-e <repo>/extensions/index.ts` plus the generated `code-intelligence` config.
  That isolates this package as the only difference, which is the owner's "sin/con nuestro sistema".
  Today both C and D run bare `pi` with a generated agent dir, so the recorded numbers compare the
  package against bare Pi, not against gentle-shell.
- Open question for T3, to settle by a free launch probe rather than by assumption: whether a fresh
  `--home` is sufficient for the host to start and answer (no model catalogue, no MCP servers), or
  whether it needs a non-secret subset of the real home's configuration.
