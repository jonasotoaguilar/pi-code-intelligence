# Benchmark realignment: gentle-shell as baseline, real repos, three fronts

## Specs

**S1 — Baseline is bare Pi (revised).** Originally gentle-shell; the owner reversed it after the
feasibility probe: "Entiendo, entonces mantén los benchamarts sean base pi pelado". The baseline is
Pi with a fresh agent directory and no gentle-shell package, and the treatment is the same host plus
this package, on the same model, thinking level, task and limits. Every recorded number so far
already uses this comparison, so nothing has to be discarded.

**S2 — The question is size-graded.** "Los benchmarts tienen el propósito de medir como lo hace una
tarea chica, mediana y grande sin nuestro sistema vs con nuestros sistema." Each task belongs to a
declared size tier (small / medium / large), and the group is reported per tier.

**S3 — What every cell must record.** "el benchmaet debe registrar el consumí, pasos/turnos (tools
que usa) que le toma, consumo de tokens in/out/cache, tiempo total (desde cuando empezó a cuando
termino)." Cost, turns, the tool mix, input/output/cache tokens, and wall time from start to finish.

**S4 — What counts as an improvement (three fronts).** "la mejora sería que la mismas tareas
requieran menos turnos, sean mas rápidas, menos consumo. Otro factor es si mejor el resultado, por
ejemplo un benchmsrts de detectar bugs o vulnerabilidades, evaluar el base vs con nuestro
sistema/plugin." Restated by the owner as: "el propósito es el mismo, reducir numero de turnos,
reducir tiempo tarea, o mejorar analisis de tarea/resultado. Son diferentes frentes de mejora." So a
change counts only if it wins on at least one declared front — **fewer turns**, **less wall time**
(with cost and tokens reported alongside), or **better outcome** (correct analysis, bug or
vulnerability found) — measured against bare Pi on the same task, model and limits. Cost and tokens
are always reported; they are evidence, not a fourth front.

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
| S1 | Baseline = bare Pi | Arm A is "native-pi": `extensions: []`, native tools; every arm shares one host binary (`PI_BIN`, default `pi`) and a fresh generated agent dir per cell | **Correct as decided**: bare Pi is the baseline; the comparison is "Pi vs Pi + this package" |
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

## Why the current numbers cannot show any of that

The corpus is **saturated**: the last real-repo run is 32/32 verified against bare Pi, and the
non-code runs are 23/24 each. A corpus every arm solves has no headroom to reduce turns, time or
cost, and a task nobody fails cannot show a better analysis. So the redesign is not cosmetic: real
repositories, graded sizes, and tasks with a wrong answer available are what give the three fronts
something to measure.

## Tasks

| ID | Task | Specs | Route | Commit |
|---|---|---|---|---|
| T1 | Exclude `docs/research/` from version control and verify it | S5 | parent | |
| ~~T2~~ | ~~Per-arm host, so the baseline can be gentle-shell~~ | ~~S1~~ | dropped | |
| T3 | Repository cache: clone on demand into a reusable local path outside the repository | S6 | parent | `86ad718` |
| T4 | Size tiers on tasks, and a per-tier rollup of cost, turns, tokens and wall time | S2,S3,S4 | parent | `0a296b1`, this commit |
| T5 | Detection suite: planted bugs/vulnerabilities in a cloned repo, scored on found/not found and on efficiency | S4,S6 | parent | |
| T6 | Design and test a fix for "the agent does not use `explore`" (task shape, first-call nudge, tool surface), measured against gentle-shell | S7 | parent | |
| T7 | Run the realigned pilot and report per tier and per front | S2,S3,S4 | parent | |
| T8 | Author the graded repository task set and a `repos` suite: three tasks on `expressjs/express` at the pinned commit (exploration, implementation, verification) with exact gold, then plan 3 tasks x 2 arms | S4,S6 | worker | |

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
- Open question for T2, to settle by a free launch probe rather than by assumption: whether a fresh
  `--home` is sufficient for the host to start and answer (no model catalogue, no MCP servers), or
  whether it needs a non-secret subset of the real home's configuration.

**L5 (owner, verbatim).** "Entiendo, entonces mantén los benchamarts sean base pi pelado"

**L6 (evidence behind the reversal, 2026-12-12).** Three free launch probes, no model turn in the
first two:

- `gentle-shell --home <fresh> -- --mode rpc` starts and self-provisions (writes `settings.json`,
  disables Pi's builtin codemode) and emits 20 `extension_ui_request` records that are
  `notify`/`setStatus`/`setWidget` UI updates, not dialogs: they do not block.
- It cannot answer, though: the prompt response is `success: false`, `error: "No API key found for
  opencode-go."` A fresh home carries no provider sign-in material, and copying the host's is
  forbidden by the private-material rule, so a gentle-shell baseline has no isolated,
  credential-free way to authenticate.
- Using the real home instead (`--link`) rewrites global state on every launch
  (`~/.pi/gentle-ai/persona.json`, `~/.gentle-ai/state.json`), which a 32-cell loop must not do.
- Bare Pi with a fresh agent dir authenticates from `OPENCODE_API_KEY` in the environment, which is
  how every recorded paid run already worked.

**L7 (decision, 2026-12-12).** S1 is rewritten as above, T2 is dropped, and the audit's other gaps
(S2 size tiers, S3 per-tier rollup, S4 detection suite, S6 cloned repositories, S7 the `explore`
usage defect) stand unchanged.

**L8 (owner, verbatim).** "Peor el propósito es el mismo, reducir numero de turnos, reducir tiempo
tarea, o mejorar analisis de tarea/resultado. Son diferentes frentes dd mejora"

**L9 (decision, 2026-12-12).** S4 is restated above with the three fronts. The order of work follows
from it: build the repository cache and graded tasks first (T3, T4), because without tasks that bare
Pi struggles with, no front can move; then the detection suite (T5) and the `explore` usage fix (T6),
each measured on the front it claims.

**T3 outcome.** `benchmarks/repos/cache.ts` materializes `{url, commit}` into an XDG cache outside the
package: clone once, check out the pinned commit, reuse afterwards without touching the network. A
commit the remote does not have is a hard error, never a silent fall back to `HEAD`, because a task
measured at another commit is another task. Six cases build their own local git repositories, so the
suite needs no network, and the boundaries check stays at 0 violations (335 files).

**Slice boundary (2026-12-12).** The audit and this cache are ~406 authored lines across three
commits: the doc PR (#47) and `feat/repo-cache` (`86ad718`) which is stacked on it. The graded task
sets, the detection suite and the `explore` fix are the next slice, not a continuation of this one.

## Task design: repositories, tiers and fronts (T4/T5)

Four remotes, one per tier, all reachable and pinned (2026-12-12). The cache in T3 resolves the pin;
a task never names a branch.

| Tier | Remote | Pinned commit |
|---|---|---|
| small | `expressjs/express` | `43fca52d28a422c8be48fd489cbd4f2d6152bab6` |
| medium | `fastify/fastify` | `979444f67fc5fc206d9c738e2ab6a3c65c36d56a` |
| large | `honojs/hono` | `f6e5ce1473781ffa1fa245c78c4767a78988515c` |
| vulnerable | `OWASP/NodeGoat` | `c5cb68a7084e4ae7dcc60e6a98768720a81841e8` |

Task shapes, one per front, so a run can report a number per front instead of a single score:

| Front | What the task asks | How the cell is scored | Which tier |
|---|---|---|---|
| Exploration | "Where is X handled and what else calls it?" | exact set of paths/symbols found (`deepEqual`, as today), plus turns and wall time | small, medium, large |
| Implementation | "Add behaviour Y" against a written spec | the repository's own tests for that module | small, medium |
| Verification | "This repo has a planted defect: find it" | the file, the line range and the defect class; a wrong-but-plausible answer scores zero | vulnerable |

Why these four: `express` is small enough that `grep` can brute-force it (so it measures when the
tool is *not* needed and must not be slower), `fastify` and `hono` are large enough that a targeted
retrieval call should beat scanning, and `NodeGoat` ships defects on purpose, which is the
"mejor análisis de tarea/resultado" front the owner named.

Honest limits recorded with the design:

- A pinned commit means the corpus ages; refreshing a pin is a corpus change, not a knob.
- The three fronts do not share a score. A run reports turns, wall time, cost, tokens and outcome
  per tier and per front; no single "improvement" number is invented.
- `NodeGoat`'s defects are public, so a model may know them from training data. The cell records the
  answer path, and a detected defect with no retrieval and no file read is reported as suspicious
  rather than as a win.

**T4 outcome.** A task declares `tier` (small/medium/large) and `front`
(exploration/implementation/verification), a cell carries both, and `aggregate.json` now includes a
`rollup` derived from the cells themselves so the two can never disagree: per `tier/front` it records
cells, verified, failed, turns, wall time, cost, tokens in/out/cache and the tool mix. A task that
declares neither is counted as `unclassified` rather than dropped, so the entries always add up to
the run. Three cases cover the sums, the unclassified bucket and an empty run.

**T8 outcome (first vertical slice, measured).** One task on `expressjs/express` at the pinned commit,
front `exploration`, tier `small`, arms A (bare Pi) and C (bare Pi + this package): **2 cells, 2
verified, $0.002155**.

| Arm | Verified | Turns | Wall time | Cost | Tools | Tokens in/out/cache |
|---|---|---|---|---|---|---|
| A (bare Pi) | pass | 4 | 8.0 s | $0.001011 | bash 2, write 1 | 4 982 / 379 / 12 032 |
| C (this package) | pass | 5 | 9.6 s | $0.001145 | bash 3, write 1 | 5 577 / 427 / 17 280 |

`rollup: {"small/exploration": cells 2, verified 2, turns 9, wall 17.6 s, cost $0.002155}`.

**The package wins nothing here**: one more turn, 1.6 s slower, 14% more expensive, and `explore` was
not called at all. That is the honest first number on a real repository, and it is the baseline for
the next step rather than a failure of the harness — the plumbing (cache, workspace, verifier,
rollup) now works end to end and can measure a win as easily as a loss.

Two verifier defects were found and fixed by this slice, both of which would have reported every
repository task as a changed tree before the agent did anything: the harness's own `.pilot-verify/`
probe directory and the task's declared `answer.json` were counted as agent changes.

**Not implemented, and why** (recorded rather than faked): the `implementation` front needs the
repository's own test runner and installed dependencies inside the verifier, which the current
`node --test` probe cannot provide; the `verification` front needs a planted defect the workspace
applies, and the workspace has no patch step yet.

**Run 2 (small + medium, measured).** 4 cells, 1 verified, $0.004296, `stopped: completed`.

| Task | Tier/front | Arm | Outcome | Turns | Wall | Cost | Tools |
|---|---|---|---|---|---|---|---|
| `repo-express-lib-requires` | small/exploration | A | pass | 5 | 10.4 s | $0.001086 | bash 3, write 1 |
| `repo-express-lib-requires` | small/exploration | C | fail | 5 | 10.5 s | $0.001228 | bash 2, grep 2, write 1 |
| `repo-fastify-schema-consumers` | medium/exploration | C | fail | 5 | 9.2 s | $0.001066 | bash 4, write 1 |
| `repo-fastify-schema-consumers` | medium/exploration | A | fail | 4 | 8.2 s | $0.000916 | bash 2, write 1 |

`rollup`: `small/exploration` 2 cells / 1 verified / 10 turns / 20.8 s / $0.002314;
`medium/exploration` 2 cells / 0 verified / 9 turns / 17.4 s / $0.001982.

This run found two more defects, and neither is a measurement:

1. **`.git/index` counted as a protected change** (`protected path changed: ./.git/index`) on every arm
   that ran a git command. Fixed by excluding `.git` from the protected comparison: it is harness
   bookkeeping, and a real edit still shows in the working-tree bytes. Not re-measured after the fix.
2. **The probe cannot run inside a CommonJS repository.** `express` has no `type` field, so Node
   reparses the probe as ESM with a warning; `fastify` declares `"type": "commonjs"`, so the same
   `.ts` probe fails with `SyntaxError: Cannot use import statement outside a module` and **the cell
   scores zero regardless of the answer** — both arms failed for this reason, not for their answer.
   Not fixed here: it needs a verifier decision (copy the probe in with an `.mjs` extension, or ship
   probes that do not use `import`), and that changes every suite, so it is its own unit.

**Consequence to keep in view**: until defect 2 is fixed, any task on a repository with an explicit
`"type"` field is unmeasurable, and a zero there must never be read as "the model got it wrong".

**Run 3 (both fixes in, 4 cells, 4 verified, $0.004220).**

| Task | Tier/front | Arm | Outcome | Turns | Wall | Cost | Tools |
|---|---|---|---|---|---|---|---|
| express lib-requires | small/exploration | A | pass | 5 | 12.0 s | $0.001259 | bash 4 |
| express lib-requires | small/exploration | C | pass | **4** | **7.2 s** | **$0.000786** | bash 2, write 1 |
| fastify schema-consumers | medium/exploration | C | pass | 5 | 12.0 s | **$0.001019** | bash 4, write 1 |
| fastify schema-consumers | medium/exploration | A | pass | 5 | 9.9 s | $0.001156 | bash 3, write 1 |

`rollup`: `small/exploration` 2 cells / 2 verified / 9 turns / 19.2 s / $0.002045;
`medium/exploration` 2 cells / 2 verified / 10 turns / 21.9 s / $0.002175.

**Both verifier defects are closed and the probe fix is confirmed by a real run**: the probe's own
directory now carries `{"type":"module"}`, so a `.ts` probe runs as ESM inside a CommonJS repository
and both fastify arms verified.

**What this does not establish.** One cell per arm, and the small tier reversed between runs: the
first run measured the package *losing* (5 turns against 4, 9.6 s against 8.0 s) and this one
measures it *winning* (4 against 5, 7.2 s against 12.0 s). Same task, same model, opposite direction:
that is run-to-run variance at n=1, not an effect. What the three runs do establish is that the
harness now measures both tiers cleanly on real repositories, so the next step is repetition and a
larger tier, not a conclusion.

`explore` was still called zero times in every cell of every run: the tool is available, declared and
callable, and the model reaches for `bash` instead. That remains the S7 defect and the largest single
candidate for actually moving the fronts.

## Design v2: tiers per front, and the correction cycle

### What the research changed

Three findings from prior art (2026-12-12) are now part of this spec:

- **The tier is not one axis.** Implementation and verification measure the **size of the change**
  (files touched, net lines); exploration measures the **search space** (candidate files, hops).
  SWE-bench Verified ships a native human difficulty estimate and the patch proxy bands on
  `files_touched`/`net_loc`; it also reports that lines changed predict difficulty 11x and that
  multi-file tasks are 4x harder. GraphCode-Bench evaluates call-graph questions at 1 and 2 hops with
  read-only tools and at most 10 turns. So a *small* task may legitimately cost many turns of
  searching, and that cost is the measurement, not a defect.
- **Exploration is its own capability.** SWE-Explore isolates it instead of collapsing it into
  resolved/unresolved, which is exactly the mistake the first B03a runs made.
- **The metric set is settled practice.** repowise-bench pairs tasks and reports cost/task, wall/task,
  tool calls, **files read** and score. We record all of them except files read.

### Tier definition (normative)

| Tier | Implementation / verification (change size) | Exploration (search space) |
|---|---|---|
| small | 1 file, ≤ 10 net lines: a rename or a feature detail | ≤ 10 candidate files, 1 hop |
| medium | ~3 files, ≤ 30 net lines | 11-60 candidates, or an ambiguous term that forces narrowing |
| large | several files **plus tests**, hundreds of lines | > 60 candidates, ≥ 2 hops, subtree must be chosen before searching |

A task declares `tier` and `front`, and a guard computes the axis for its front from the repository or
the reference patch and fails when the declared tier does not match the measured bucket. A label
nobody checks is the thing this feature exists to remove.

### Metrics per front

| Metric | Source | Status |
|---|---|---|
| cost, wall time, turns, tokens in/out/cache | `metrics.ts` | already recorded |
| tool mix | `toolCallsByName` | already recorded |
| outcome (verified, or the failing check) | verifier | already recorded |
| **distinct files read** | derived from tool-call arguments | **to add**: it separates "explored well" from "explored a lot" |
| patch files / net lines (implementation) | the diff the cell produced | to add with the implementation front |
| detection precision at file granularity (verification) | seeded-defect list | to add with the detection front |

### The six cells

| Front | small | medium | large |
|---|---|---|---|
| Exploration | `express` task **measured** (6 candidates) | `fastify` task **measured** (32 candidates) | `hono`, 245 files in `src/` — **missing** |
| Implementation | — missing | — missing | — missing |
| Verification | — missing | — missing | — missing |

### The correction cycle (the working loop)

Every iteration runs the same five steps, and skipping one is what turns a benchmark into an opinion:

1. **Measure** the six cells against bare Pi, three repetitions per cell, and read the per-tier and
   per-front rollup.
2. **Judge against the declared fronts**: fewer turns, less wall time, or a better outcome. A tie is a
   tie; it is not "close enough".
3. **If a front does not move, name the defect class before touching anything**:
   - *task defect* — the task is answerable without the capability under test (this is what the
     `explore` measurements showed: zero calls in every cell, at 8 files and at 57);
   - *tool defect* — the capability is reachable but not chosen, or chosen and slow (declare, callable
     and preferred are three different states, and only the third wins a benchmark);
   - *harness defect* — the runner or verifier mis-measures (four such defects were already found this
     way: `.pilot-verify/`, `answer.json`, `.git/index`, and the ESM probe).
4. **Research the fix before designing it**: `docs/research/` for local notes, the literature named
   above (SWE-Explore, GraphCode-Bench, repowise-bench, code-review-arena, CyberGym, SecLLMHolmes),
   and Pi's own capabilities — a pre-existing approach is preferred over a new one, and an invented
   mechanism must say which capability it relies on.
5. **Re-measure the same cells** and record the before/after. A fix that cannot be measured is not a
   fix; it is a hypothesis and it goes in the log as one.

### Tasks for this slice, in order

| ID | Task | Why first |
|---|---|---|
| T9 | Distinct files read per cell, from the tool-call arguments | Cheapest signal that separates exploring well from exploring a lot, and the missing metric repowise-bench uses |
| T10 | Tier guard per front (computed, not declared) | Every later number is grouped by tier; a lying label poisons all of them |
| T11 | Implementation front: one small (rename/detail, 1 file ≤ 10 lines) and one medium (~3 files, repo's own tests, `npm install` in the verifier) | The front that answers the owner's original question about change sizes |
| T12 | Verification front: seeded defect in the disposable worktree, scored at file and line granularity | The adversarial review front, with the `detection_f_beta` shape |
| T13 | Exploration large on `hono` (245 files in `src/`) | The missing tier of the only front that currently measures |

Every task above is measured against bare Pi with three repetitions before anything is concluded.

## S7 defect classification (cycle step 3), 2026-12-12

**Evidence**: `explore` is declared and callable (`arms-real-host.test.ts` asserts the declared tool set
equals `arm.tools` and that a scripted call lands in `toolCallsByName`), and it is chosen **zero times**
in 80 cells: 48 non-code, 32 agents on the 57-file fixture, plus every repository cell since.

**Class: tool defect plus task defect.** Two independent causes, and both have to be answered:

| Class | Cause | Evidence |
|---|---|---|
| Task defect | The tasks are answerable with `bash` + `grep` + `read`; nothing in the prompt makes retrieval necessary | every cell solved without it, at 8 and at 57 files |
| Tool defect | `explore` is reachable but not *preferred*: declared and callable are not the same as chosen | zero calls while the tool exists and works |

**Experiment 1 (preferred, uses an existing Pi capability)**: a guideline that says to start a
repository question with `explore`. **Correction from the source**: guidelines are not configuration —
`lib/pi/prompts/index.ts` reads them from package assets (`readSafely(reader, "global", "global")`), and
`prompts.*` only switches them on. So this experiment touches a **product asset**, not a config key,
which means the guideline must be written as a candidate change, carried by arm `C2`, and kept only if
the measurement supports it. That is the cycle working as intended, not a reason to skip it. That is a **new arm**, `C2`, never a silent
change to `C` — the recorded `C` numbers stay valid and the comparison is `A` vs `C` vs `C2`. Measured
on the same two tasks: does the call count move, and if it moves, do turns or wall time drop?

**Experiment 2 (task shape)**: a large-tier task where `grep` returns dozens of candidates and the
answer needs 2 hops — the case the design already names for `hono` (245 files in `src/`). If `C2` moves
the call count but not the fronts, the tool is being used and not helping; if the large task moves the
fronts without `C2`, the task shape was the real cause.

**Rejected**: rewriting the arm's per-call arguments from an extension. It measures a wrapper, not the
product, and the package cannot do that for a user either.

**Diagnostic, not judgement** (see `pi-code-intelligence/benchmark-sequencing`): 2 cells per experiment,
and only to answer "is it invoked now". The 18-cell judgement run waits until `explore`'s design is
complete enough to be worth judging.

**S7 diagnostic (cycle steps 1-5 in one pass), 2026-12-12.** 6 cells, 6 verified, 3 tasks x 2 arms.

**The cycle found a harness defect that was biasing the very capability under test**: arm C failed a
cell with `protected path changed: .` and the verifier did not say which file. Making it name the
difference cost one line and revealed `.codegraph/.gitignore, codegraph.db, codegraph.db-shm,
codegraph.db-wal` — the cache `explore` builds the first time it queries the structural provider. Every
cell that *used* `explore` was therefore scored as a changed tree. **The benchmark was punishing the
tool it exists to evaluate.** `.codegraph/` is now excluded from the protected comparison, like the
probe directory and `answer.json` before it.

With that fixed, the same 6 cells all verify:

| Task | Tier | Arm | Turns | Wall | Cost | Tools |
|---|---|---|---|---|---|---|
| express lib-requires | small | A | **3** | **4.2 s** | **$0.000855** | bash 1, write 1 |
| express lib-requires | small | C | 5 | 9.3 s | $0.001162 | bash 3, write 1 |
| express lib-requires-**guided** | small | A | 5 | **10.5 s** | $0.001350 | bash 3, grep 1, write 1 |
| express lib-requires-**guided** | small | C | 5 | 12.8 s | **$0.001183** | **explore 1**, grep 1, ls 1, bash 1, write 1 |
| fastify schema-consumers | medium | A | 6 | 10.4 s | $0.000960 | bash 4, grep 1 |
| fastify schema-consumers | medium | C | **4** | **7.1 s** | **$0.000893** | grep 2, write 1 |

**What this answers.** Naming the tool in the prompt makes it get used (`explore: 1`, against zero in
every other cell) — so the "tool defect" is discoverability, not reachability. But used once, it did
not reduce turns on the small task: 5 against 5, and slower. On the **medium** task the package won on
all three fronts without `explore` at all (4 turns against 6, 7.1 s against 10.4 s, cheaper).

So the honest reading is: the win on the medium tier came from the package's own tooling and prompt
surface, not from the retrieval tool being called. One cell per arm again — this is a diagnostic, and
the judgement run waits for three repetitions.

**Next**: the same three tasks x 3 repetitions, then the large tier on `hono` where the search space is
245 files and narrowing has to pay.

**Large tier measured, and it separates (2026-12-12).** 8 cells, 7 verified, 4 tasks x 2 arms.

| Task | Tier | Arm | Outcome | Turns | Wall | Cost | Tools |
|---|---|---|---|---|---|---|---|
| express lib-requires | small | A | pass | **4** | 7.4 s | **$0.000851** | bash 2, write 1 |
| express lib-requires | small | C | pass | 5 | 7.6 s | $0.001083 | bash 3, write 1 |
| express lib-requires-guided | small | A | pass | 4 | **8.9 s** | $0.001101 | bash 2, write 1 |
| express lib-requires-guided | small | C | pass | 4 | 10.7 s | **$0.000904** | explore 1, bash 2, write 1 |
| fastify schema-consumers | medium | A | pass | 5 | 9.5 s | $0.001161 | bash 3, ls 1, write 1 |
| fastify schema-consumers | medium | C | pass | 5 | **8.4 s** | **$0.001184** | bash 3, write 1 |
| **hono middleware-upward** | **large** | A | **turn-limit** | **16** | 62.0 s | $0.006152 | bash 14, read 1 |
| **hono middleware-upward** | **large** | C | **pass** | **7** | **21.8 s** | **$0.003181** | bash 10 |

`rollup`: `small/exploration` 4 cells / 4 ok / 17 turns / 34.6 s / $0.003939;
`medium/exploration` 2 / 2 / 10 turns / 18.0 s / $0.002345;
`large/exploration` 2 / **1** / 23 turns / 83.8 s / $0.009333.

**The first separation that is not marginal.** On a 245-file tree with a conjunction over it, bare Pi
ran out of turns at 16 after 62 s and answered wrong; the package answered correctly in 7 turns, 21.8 s
and about half the cost. That is 2.3x fewer turns, 2.8x faster and 52% cheaper, on the tier where
narrowing has to pay — the shape the earlier small-tier cells could not produce.

It is still one cell per arm, so the claim is "worth repeating", not "proven". The next run is the same
8 cells three times; the medium and small tiers are where the package must *not* lose, and the large
tier is where it may win.

**Metric limitation recorded**: `filesRead` counts paths carried in tool arguments, so a cell that
searches with `bash` reports zero. Every cell above is bash-heavy, which makes the metric real but
narrow: it separates `explore`- and `read`-driven exploration, not shell-driven search.

**3 repetitions kill the large-tier "win" (2026-12-12).** 24 cells, 24 verified, 4 tasks x 2 arms x 3 reps.

| Task | Tier | A (bare Pi) | C (package) | Front |
|---|---|---|---|---|
| express lib-requires | small | **3.7 t · 5.8 s · $0.000854** | 4.0 t · 7.3 s · $0.000962 | A wins |
| express guided | small | 4.3 t · 8.9 s · **$0.001114** | 4.3 t · 11.8 s · $0.001183 | tie turns, A faster |
| fastify schemas | medium | 4.7 t · 8.1 s · $0.001070 | 5.0 t · 8.9 s · **$0.000915** | C cheaper, more turns |
| hono upward | large | **7.0 t · 24.1 s · $0.003148** | 7.3 t · 26.3 s · $0.003364 | tie, A slightly ahead |

Per-cell turns, which is where the earlier claim died: hono A ran `8, 6, 7` and hono C ran `7, 7, 8`.
The single run before this one had A hitting the turn limit at 16 — **an outlier, not a capability
gap**. That one cell produced "2.3x fewer turns, 2.8x faster"; three repetitions turn it into a tie.

**Honest conclusion on this corpus: the package does not beat bare Pi on any front.** All 24 cells
verify for both arms, and on turns, wall time and cost the difference is inside run-to-run noise or
slightly favours bare Pi.

**Defect class (cycle step 3)**: *task defect*, and now with a clear mechanism. Every task is a
"name the file set matching a single pattern" question, which one `grep` answers. The package's value —
ranked, deduplicated evidence across kinds, coverage reporting — cannot show when a single pattern
suffices. Two consequences:

1. every task so far is `hops: 1`; the second hop (find X, then everything that reaches X) is where a
   single grep stops working, and the design already reserved that shape for the large tier but the
   authored task did not implement it;
2. a task whose gold is a set of paths from one pattern also lets the model stop early: it never needs
   to know *why* a file belongs, which is exactly what retrieval adds.

**Next unit**: author one `hops: 2` task per tier (start from a symbol, then its reachable callers or
importers) and re-run the same 3-repetition design. Expectation to falsify: if hop-2 still ties, the
package's tooling adds nothing measurable to exploration and the honest report is that the gates stay
off.

**Hop-2 scoping measured, for the next unit (2026-12-12).** The second-hop task needs a gold whose size
a model can still produce exactly, so the subtree has to be chosen carefully. Measured on the clones:

| Candidate hop-2 question | Hop 1 | Hop 2 answer size | Verdict |
|---|---|---|---|
| express: definition of `res.send`, then callers in `lib/` | `lib/response.js` | 1 file | too trivial: one file both defines and calls it |
| hono: definition of `Context`, then importers in `src/` | `src/context.ts` | 51 files | too large: an exact 51-path answer rewards bookkeeping, not retrieval |
| hono: definition of `Context`, then importers in `src/middleware/` | `src/context.ts` | **20 files** | usable: large search space, 2 hops, an answer a careful agent can produce |

So the task to author next is `repo-hono-context-importers`: two-hop, `src/context.ts` plus the 20
middleware importers, `tier: large`, `front: exploration`, gold computed with
`rg -l "from ['\"][^'\"]*context(\.ts)?['\"]" src/middleware/` minus test files. The probe asserts both
fields exactly and the tier guard recomputes the hop count.

Why this is the decisive unit: every task so far is `hops: 1`, one `grep` answers it, and the package
therefore had nothing to add (24 cells, no front moved over three repetitions). If a two-hop task also
ties, the honest conclusion is that the gates stay off.

**Decisive run: 5 tasks x 2 arms x 3 repetitions (2026-12-12).** 30 cells, 29 verified, `$0.0522`.

| Task | Tier / hops | A (bare Pi) | C (package) | Front |
|---|---|---|---|---|
| express lib-requires | small / 1 | 4.0 t · 6.9 s · $0.000815 | 4.0 t · 7.9 s · $0.000846 | tie turns, A cheaper |
| express guided | small / 1 | **4.7 t · 9.4 s · $0.001128** | 5.3 t · 13.4 s · $0.001242 | A wins |
| fastify schemas | medium / 1 | 5.3 t · 9.5 s · $0.001069 | **5.0 t · 8.4 s · $0.000955** | C wins, marginally |
| **hono context-importers** | large / **2** | **5.0 t · 12.8 s · $0.001425** | 7.3 t · 18.9 s · $0.002110 | **A wins, 46% fewer turns** |
| hono middleware-upward | large / 1 | **8.3 t · 29.5 s · $0.003424** | 9.3 t · 25.2 s · $0.003245 · **2/3 verified** | A wins; C failed one cell |

**The two-hop hypothesis is falsified in the opposite direction.** The task designed to be where
retrieval finally pays is where the package does worst: 7.3 turns against 5.0, half again the wall time
and 48% more expensive. The one cell the package lost on correctness (`hono-middleware-upward`, 2/3) is
the largest tier.

**Verdict on this corpus, with repetitions: the package does not beat bare Pi on any front, and on the
two decisive tasks it is measurably worse.** No default changes, `features.explore` stays off in
shipped configuration, and the gates stay off.

**What this says about the design, not the harness.** Every cell shows the model answering with `bash`
and `grep`; `explore` was called once in 30 cells, and only when the prompt named it. So the retrieval
tool is not competing with `grep` on these questions, and adding turns of tool selection costs exactly
what it looks like it costs: one to two turns. The next design question is no longer "does retrieval
help?" but "what question can `grep` not answer at all?" — the answer sets to date are all
pattern-matchable, which may mean this corpus cannot show a retrieval win and a different front
(implementation, or verification) is the honest place to look next.

**Recorded as the session's honest close**: the harness is real, measured and reproducible; the
capability it was built to defend has not shown a win.

**Verification medium added; the large tier repeats (2026-12-12).** 42 cells, 41 verified, 7 tasks x 2 arms
x 3 repetitions.

| Task | Front / tier | A (bare Pi) | C (package) | Outcome |
|---|---|---|---|---|
| express lib-requires | exploration / small | 3.7 t · 7.2 s · $0.00101 | **3.3 t · 6.3 s · $0.00079** | C |
| express guided | exploration / small | **4.0 t · 8.5 s · $0.00104** | 5.3 t · 13.5 s · $0.00110 | A |
| express planted resolve-order | verification / small | 4.3 t · 7.6 s · $0.00093 | 4.7 t · 8.2 s · $0.00093 | tie |
| fastify planted reply-guard | **verification / medium** | **5.0 t · 9.7 s · $0.00105** | 6.0 t · 10.3 s · $0.00110 | A |
| fastify schemas | exploration / medium | **4.3 t · 8.0 s · $0.00103** | 4.7 t · 8.6 s · $0.00103 | A |
| **hono context-importers** | exploration / large | 7.7 t · 20.7 s · $0.00222 | **5.3 t · 13.9 s · $0.00152** | **C, 31% fewer turns** |
| **hono middleware-upward** | exploration / large | 9.0 t · 34.7 s · $0.00407 · **2/3** | **6.3 t · 17.6 s · $0.00232 · 3/3** | **C, 30% fewer turns** |

**The pattern holds across two consecutive runs: the package wins only where the search space is
large.** Both large-tier tasks favour it now — 30-31% fewer turns, 33-49% less wall time, 32-43% cheaper,
and on the largest task it is also the only arm that verifies every repetition (3/3 against 2/3). On the
small and medium tiers it ties or loses by about one turn, which is what selecting a tool instead of
calling `grep` costs.

That is the first directional result this feature has produced that survives repetition, and it is
consistent with everything measured before it: the value of retrieval appears exactly when the candidate
set stops fitting in a glance. It is still two tasks on one large repository and one model, so it is a
direction to confirm — not a promotion. No default changes and the gates stay off.

**Verification front now covers two tiers** (small on express, medium on fastify), both planted by a
committed patch and both verified by both arms: the front works, and at both sizes it shows the same
one-turn cost as exploration.

**Third large-tier task: prepared, not landed (2026-12-12).** To confirm the large-tier direction
instead of re-measuring the same tree, the next task is on a second large repository. Everything needed
is measured and recorded here so it is one edit, not a discovery:

| Field | Value |
|---|---|
| Remote | `https://github.com/nestjs/nest` |
| Pinned commit | `f4ec6fd9ff3881a2d8cc724b1c99de6be27048d3` (2 830 tracked files) |
| Question | which non-test files under `packages/core/` import the helpers module via `../helpers` |
| Search space | 321 TypeScript files under `packages/core` |
| Gold | **26 paths**, computed with `rg -l "from '\\.\\./helpers" packages/core --glob '!**/*.spec.ts'` |
| Tier / front | large / exploration, `hops: 1`, not ambiguous |

Two automatic insertions of this task corrupted `corpus/repos/tasks.ts` (a 26-element array in a hand
Edited file is exactly where a scripted edit goes wrong), and rather than keep forcing it the file was
reverted and the recipe recorded. The edit is one task literal plus a probe of the same shape as
`repo-nest-helpers.test.ts`'s siblings, with the gold read from this table.

**Third large task: a task defect, and the large-tier direction does not hold (2026-12-12).** 48 cells,
45 verified, 8 tasks x 2 arms x 3 repetitions.

| Task | Front / tier | A (bare Pi) | C (package) |
|---|---|---|---|
| express planted | verification / small | 4.7 t · 7.3 s · $0.00080 | 4.7 t · 7.7 s · $0.00089 |
| fastify planted | verification / medium | 5.3 t · 9.7 s · $0.00098 | **5.0 t** · 9.7 s · $0.00099 |
| fastify schemas | exploration / medium | **4.0 t · 6.9 s · $0.00084** | 4.3 t · 8.1 s · $0.00091 |
| hono context-importers | exploration / large | 6.7 t · 17.3 s · $0.00186 | **6.3 t · 13.4 s · $0.00145** |
| **hono middleware-upward** | exploration / large | **7.3 t · 21.5 s · $0.00283** | 7.7 t · 30.0 s · $0.00372 · **2/3** |
| **nest helpers-importers** | exploration / large (new) | **0/3, turn-limit** at 16 | **0/3, turn-limit** at 16 |

Two corrections, both necessary:

1. **The nest task is a task defect, not a measurement.** Both arms hit the 15-turn limit in every
   repetition (16, 16, 15 against 16, 16, 16) producing a 26-path answer out of 321 files. A cell where
   both arms hit the cap measures the cap. Fix: either a narrower gold (a subtree where the answer is
   ~8 paths) or a higher turn budget, decided by a cheap diagnostic before it is run again.
2. **The large-tier direction does not survive a third run.** `hono middleware-upward` favoured the
   package twice and bare Pi now (7.3 against 7.7 turns, and the package fails one repetition of three).
   Over three runs that task has flipped twice. **The earlier claim that the package wins at the large
   tier is withdrawn**: what the corpus shows is a tie inside noise, with the package's cost appearing
   as one extra turn at small and medium sizes.

**Standing conclusion after 114 cells across four runs**: no front shows a reliable win; the package
ties or loses slightly on every task that both arms can finish; and the two tasks where a direction
appeared reversed under repetition. No default changes, the gates stay off, and the only durable
outputs are the harness, the seven closed verifier defects and the three falsifications recorded above.

**Nest, three budgets, no cell measures the package (2026-12-12).** The 26-path question failed at 15
turns (both arms turn-limited) and again at 25 turns (both turn-limited at 26). Narrowed to
`packages/core/injector` (29 files, 7-path answer, 12-turn budget) it still does not measure: A hit the
turn limit at 13 turns and C answered wrongly at 12 turns (`verified-fail`, $0.00734).

So enumeration of an exact file set on a deep TypeScript subtree sits at the edge of this model's
capability in **both** arms, and the nest repository contributes no direction either way. Three budgets
is enough: the task is dropped from the judgement corpus and kept in the suite only as a capability
probe, with the numbers above as its record.

**What is left after four runs and 130 cells**: exploration small/medium ties, verification small/medium
ties, the two large hono tasks flip direction across runs, nest is unmeasurable in both arms. There is no
front and no tier where this package reliably beats bare Pi on turns, time or cost. The honest report is
that the package carries an overhead of about one turn at small sizes and no reliable saving anywhere,
and that the durable value of this work is the harness itself: 8 tasks, 4 repositories, a verifier that
patched seven real defects, and three falsified directions.

**Where the overhead actually is, from data already paid for (2026-12-12).** The 16 cells of the last
run, split by arm, with no new spend:

| Arm | prompt/turn | cacheRead/turn | out/turn | reasoning/turn | $/cell |
|---|---|---|---|---|---|
| A bare Pi | 929 | 3 951 | 283 | 178 | $0.00184 |
| C + package | 989 | 4 296 | 306 | 181 | $0.00216 |

The package's injected context costs **+60 prompt tokens and +345 cached tokens per turn (+6% and
+9%)**, with essentially the same reasoning volume. It is not a heavyweight prompt, and there is no
large surplus to trim: the cost gap is those percentages repeated over a few more turns, not a bloated
system message. Trimming the injected context could recover at most about a tenth of it, so **the
overhead is not the defect to attack** — the defect, if there is one, is that the package's value
depends on a tool the model does not reach for on its own.

**Partial credit: the metric the owner asked for and the corpus never had (2026-12-12).** An
exact-match probe collapses every difference to pass or fail: naming 18 of 20 required files scores the
same as naming none. `benchmarks/agents/score.ts` now reports `matched/required/extra/recall/precision`
per cell for tasks that declare a `gold`, and `rollup` averages it per tier/front (`answerScore`).

Measured on 10 cells of arm C, and it changes what the runs mean:

| Task | outcome | partial credit |
|---|---|---|
| hono-middleware-upward | **turn-limit** | **28/28, 100% recall** |
| hono-context-importers-guided | **verified-fail** | **20/20 recall, 7 extras** |
| hono-context-importers | verified-pass | 20/20 via the two-hop shape |
| nest-helpers (both) | turn-limit | 0/7 |

Two of the "failures" this session reported were not answer failures at all: one produced the full
28-file answer and ran out of turns, the other named every required file plus seven extras. The
pass/fail column hid both, which is exactly the blindness the owner asked to remove.

A defect found while validating it, and worth the whole exercise: the two-hop task answers
`{definition, importers}`, so the first version scored it **0%** instead of "not scored". `namedFiles`
now reads `importers` too, and an answer with no file list is reported as unscored rather than as zero -
a silent zero is a measurement lying about what it measured.

**Partial credit, first real use: it found two task defects and one budget defect (2026-12-12).**

1. **A wrong gold, now fixed.** `HONO_CONTEXT_IMPORTERS` omitted
   `src/middleware/ip-restriction/index.ts`. Verified with a multiline-aware scan that resolves every
   import to `src/context.ts`: the true set is **21**, and the corrected constant matches it exactly. A
   line-based `rg` had missed the file because its import spans lines.
2. **A budget defect, now fixed.** The large tasks were failing at 15 turns with the complete answer
   already in hand (`hono-middleware-upward` was `turn-limit` at **28/28**). The exploration tasks now
   have 20-28 turns. With that budget, `hono-middleware-upward` passes at 100% in both arms and `nest`
   passes at 100% in one arm - the failures were the cap, not the work.
3. **One task is unmeasurable and is recorded as such.** `hono-context-importers-guided` fails in **both**
   arms with **100% recall plus exactly 6 extra files**, across four different wordings of the definition,
   including one that names the declaring module. When both arms agree on the same "wrong" answer, three
   times, the task is not measuring the package; the extras are files importing a different `Context` and
   the corpus cannot separate them from the intended ones without the agents' own lists. It stays in the
   suite as a probe and is excluded from judgement.

**What the corrected numbers say**: every task both arms can finish now shows 100% recall in both arms.
Where a cell fails, the partial credit says whether the work was wrong (0%), near (`+1`), or complete
(100% at the turn limit). That is the difference the exact-match column hid for the whole session.

**L10 (instrument: the replacement arm and the argument counters).** Two instrument gaps recorded by
the tool-surface feature (`odd/tasks/tool-surface.md`, L66) are closed here, and neither cost a
model call.

1. **An arm that runs the same-name surface.** `REPLACEMENT_ARMS` declares one arm, `R`
   (`replacement-surface`), with `integration.mode: "replacement"` and
   `replaceTools: ["grep", "read", "edit"]`, written through the same configuration layer as every
   other arm flag. Its `--tools` value is byte-identical to arm A's, so a report tells the two apart
   only by arm id and label; grouping arms by their tool list would merge the baseline with the
   treatment. It is planned by the `repos` suite (13 tasks x 4 arms = 52 cells) and selected with
   `--arms R`; the `agents` and `non-code` plans are unchanged. Found while wiring it: registration
   is decided at load from the host's environment, and an environment that already carries another
   same-name registrar declines, which would have recorded the arm as its own baseline. The arm
   therefore states a `cellEnv` and the runner merges it for that arm's cells only. What is **not**
   verified: the record cannot say which implementation answered, because the replacement keeps the
   host's names, so a cell of this arm is evidence that the configuration was written and the host
   started, not that the replacement loaded.
2. **Argument-shaped counters.** `CellMetrics.argumentCounts` reads the `args` the stream already
   carries: calls that passed `reads` with the ranges across them, calls that passed `files` with the
   files across them, per-selector call counts for `section`, `key`, `symbol`, `pattern` and `glob`,
   and the first token of every `bash` command. `rollup.ts` sums them per tier and front, and every
   field is present at zero for a cell that used none, so a missing key can never be read as "not
   measured". `filesRead` keeps its meaning: the single `path` argument, deduplicated and sorted.

Still pending, as L66 recorded it: the ledger run itself (replace / add-only / enrichment-off, three
repetitions, cost per verified success) and the harness's missing repetition flag.

**L11 (instrument: ownership evidence for the replacement arm).** L10's open risk — a cell of arm R
proved the configuration was written and the host started, not which implementation answered — is
closed by recording the owner instead of assuming it.
**Where the answer is not.** The session event stream cannot decide it. `toolsAdded` carries the
declarations Pi built with `toToolDeclaration` (name, description, parameters), no RPC command lists
the tool registry (`get_state` reports the model, session and counters only, `get_commands` reports
commands), and `tool_execution_*` carries only `toolName` and the result. A native name a
replacement took over therefore looks exactly like the host's own tool in every record the pilot
already kept — the same hole `declaredTools` has.
**What was added.** `benchmarks/agents/extensions/tool-owner.ts` is a benchmark-only recorder: at
`before_agent_start` it writes `getAllTools()` — name, `sourceInfo.path`, `sourceInfo.source` — to a
file the runner names, then returns `undefined` and registers nothing. It is loaded only for an arm
that claims a replacement, so the native baseline stays bare Pi and arms A-D keep the extension list
they were recorded with. `benchmarks/agents/ownership.ts` reads that record as data:
`path === <package>/extensions/index.ts` is `replacement`, `builtin:<name>` is `native`, and
everything else — no file, no entry, a malformed record, another owner — is `unknown`. Every cell
record now carries `ownership` for `read`, `grep` and `edit`, zero state all `unknown`; an arm that
claims a name and did not get it records the cell as `error` with one failure line per unmet claim
instead of a verified result.
**Observed on the pinned host** (1.10.0 bundle, offline faux provider, three runs, no model turn):
`replacement` mode with the gate switch → all three at `extensions/index.ts`; the same configuration
with a launcher marker and no switch → `builtin:read`, `builtin:edit`, `builtin:grep`; default
`augmented` → the same three builtins. So the fallback this exists to catch is reproducible, and the
record distinguishes it.
**Still unverified.** A paid cell (none was run); a package root the host reports through a symlink
or a different absolute path reads `unknown` and fails loudly; the pinned host is the only one
probed. Nothing outside `benchmarks/` and `tests/` changed.

**L12 (corpus with headroom: four tasks on a tree one pattern cannot describe, and the candidates
that were rejected).** The corpus the S7 defect asked for, per `odd/tasks/tool-surface.md` T6. It is a
fourth suite, `headroom`, on a committed fixture (`benchmarks/fixtures/headroom-repo`, 44 files under
`src/`), because the three existing suites keep the cells their recorded numbers were taken with and a
corpus with a different task shape is a different plan.
**The tasks, their expected answers and why a text search fails.**
| Task | Front / tier (computed) | Expected answer | Why `grep` + one `read` fails |
|---|---|---|---|
| `headroom-impact-contract-barrel` | exploration / large | 5 `barrelImporters`, 3 `directImporters`, 2 `unaffected` — a partition of the ten files that mention `LedgerStore` under `src/` once the three sleeves are excluded (13 files mention it in total) | the ten hits have four roles; the role is the module each specifier resolves to, and two of the ten are a vendored interface of the same name |
| `headroom-callers-aliased` | exploration / large | 3 `callers` + 1 test file | nine hits, four callers (three sources and one test); one arrives through the ledger barrel, one as `recordEntry` from the domain barrel, one as `ledger.appendEntry` through a namespace, and five hits are decoys |
| `headroom-flow-report-request` | exploration / large | ordered path of 5 modules, `dynamicHop: src/http/handlers/export.ts`, `executionAlias: executeReport` | the route table stores a handler id as a string, so the answering module has **no** incoming static import; neither hit a search for `runShell` returns orders a chain |
| `headroom-vulnerability-chains` | verification / medium | three chains at `file:line:method` — `compose.ts:15:composeReport`, `resolve.ts:13:resolveAssetPath`, `search.ts:24:searchEntries` — with `command-injection`, `path-traversal`, `sql-injection` | every sink (`runShell`, `readTextFile`, `runStatement`) is correct code; the finding is the caller two or three files away, and five similar-but-safe chains must not be reported |
**Verifiers.** One `node --test` probe per task under `corpus/probes/`, arriving with the cell and
comparing `answer.json` with a literal `deepEqual` gold; no judge model, no prose. The gold is not
trusted on its own: `headroom-corpus.test.ts` re-derives all four answers from the fixture bytes with
its own import resolver (relative specifiers, `export *`, `export { } from`, aliasing, namespaces),
re-reads every vulnerability line to prove it still sits inside the method it is attributed to,
proves the dynamic hop has no static importer at all, and asserts the three impact lists partition
exactly the files that mention the contract. `headroom-non-vacuity.test.ts` proves each probe rejects
an untouched fixture, accepts the committed answer, is deterministic, rejects a *plausible* wrong
answer (one role off, the decoy caller, the executor's declared name instead of its local alias, the
benign sink reported as a finding) and fails a cell that rewrites a protected source file.
**Tier.** `tier.ts` computes it, nothing declares it: the three exploration tasks take
`tierForSearchSpace` over the candidate count **measured** from the fixture (`candidateCount("src")` =
44 files, `hops: 2`) and the detection task takes `tierForChange` over the repair its ground truth
bounds (3 files, 3 lines, no tests) → medium. The corpus test recomputes both.
**The arm that runs the replacement surface.** `R` was already declared (`L10`); the `headroom` suite
plans it beside `A` and `C`, so a cell of this corpus can say whether replacing beats adding. The
plan is 4 tasks x 3 arms = **12 cells**.
**Candidates rejected for having no headroom, with the reason for each.** Every one is a question a
single textual search answers, which is exactly the S7 task defect this corpus exists to remove:
- "which file declares `STORE_VERSION`" — one hit, one read, nothing to resolve;
- "which files import `src/util/shell.ts`" — the specifier is the answer; a path search returns the set;
- "list the handler modules under `src/http/handlers/`" — `ls` answers it and no relation is involved;
- "which test file covers `appendEntry`" — the test name is the function name, one hit;
- "find the hard-coded asset root" — one literal, one hit, no second hop;
- "which modules import the contract module directly" — that is one of the three answers above, and it
  was kept only as one list *inside* a partition that a text search cannot complete;
- "who calls `runShell`" — the aliased import makes the call-site grep wrong but the answer is still a
  single-file set, so it is a `hops: 1` question and it was folded into the flow task instead.
**Dry run, before and after.** Before: `agents` 16 x 4 = 64, `non-code` 12 x 4 = 48, `repos` 13 x 4 =
52 — 164 cells. After: the same three unchanged plus `headroom` 4 x 3 = 12, so **176 cells** across
four suites; `--suite headroom` prints `4 tasks x 3 arms = 12 cells` and starts nothing. The existing
suites' cells are asserted unchanged in `headroom-suite.test.ts`, and the registry assertion in
`suite.test.ts` gained the one new key.
**Gates.** `npm test` 2236 / 2236 (0 skipped, +41 new), `tsc --noEmit` 0, `check:boundaries` 0
violations. No paid cell was run: this slice is the corpus, not the measurement, and T7's condition in
`tool-surface.md` L15 still holds.
**Recorded limits.** The fixture is synthetic and committed, so its vulnerabilities are visible to
anyone who reads the corpus: the task measures whether a chain is traced, not whether a defect is
discoverable in an unfamiliar repository. The detection answer is graded exactly at `file:line:method`,
so a chain found with the wrong line scores as wrong — deliberate, because the line is the evidence,
but it is a harsh grade and the partial-credit path does not cover it (`gold` scores a file set, and
this answer is not one). Only the mock-free `node --test` probe grades, so nothing here needs the
repository's own toolchain.

## T36 instrument: `--repetitions` (2026-12-12)

**The gap, from `tool-surface.md:347`.** The harness had no repetition flag: the plan built one cell
per task x arm ("one run per cell, no retries"), and the three paired repetitions of the last pilot
came from running the whole suite three times (`odd/tasks/agent-pilot-evidence.md` L6). A paired
comparison therefore needed three invocations, and the repetition identity never reached the record,
so the analysis could not pair repetition *k* of one arm with repetition *k* of another.

**The flag.** `--repetitions N` plans N cells per task x arm pair, groups them inside each task
(repetition `0` of every arm in rotated order, then `1`, ...), and records the 0-based index on every
planned cell and every `CellResult` as `repetition`. A repetition above one writes its own cell file
(`cells/<task>-arm-<arm>-rep-<k>.json`); at `N = 1` nothing changes, and `plan.test.ts` asserts the
same cell ids in the same order for every suite. The cap is `10`, because each repetition is a full
paid suite and a paired read needs a handful; a count below `1` or above the cap is refused before a
plan is printed.

**Caps stay per run.** `--max-attempts`, `--budget-usd` and `--budget-tokens` already counted the
whole invocation, so they cover every repetition and never a single one: `agents` at `N = 3` needs
`--max-attempts 192`, not 64, and a smaller cap is refused rather than trimming the plan. The dry run
states it on the caps line, and the README records [which field pairs with
which](../../benchmarks/agents/README.md#repetitions-a-paired-run-from-one-command).

**Record.** `aggregate.json` gains `repetitionRollup`, one summed entry per index, so drift between
repetitions is visible before the cells are paired. `rollupByTierAndFront` is unchanged and still
sums across repetitions.

**Gates.** `npm test` 2245 / 2245 (0 skipped, +9 new), `npx tsc --noEmit` 0, `npm run
check:boundaries` 0 violations (376 files). Dry runs: `headroom --arms A,R --repetitions 3` prints
`4 tasks x 2 arms x 3 repetitions = 24 cells`, `repetitions: 3 (indices 0..2, grouped per task)` and
`estimated attempts: 24`; the plain `agents` run still prints `16 tasks x 4 arms = 64 cells` and
`estimated attempts: 64`. Differential check against the base commit in a temp copy: the cell ids and
`order` of all four suites are identical (64, 48, 52, 12 cells), so no existing arm, suite or task
moved. No paid cell was run.

## T6 scale corpus: multi-read and multi-edit headroom (2026-12-12)

**The gap, from the last paid headroom run.** The four headroom tasks need relations one pattern
cannot give, but the cells read only one to three files on average: arm `R` used `reads` 0 times,
`files` 0 times and no selector, so the multi-file options were never exercised. A corpus that never
needs the batch surface cannot measure its adoption or its savings.

**The suite.** A fifth suite `scale` on the same committed `headroom-repo` fixture (no fixture
growth, same deterministic loader), 6 tasks x 3 arms (A, C, R) = 18 cells; the four existing suites
keep 64, 48, 52 and 12 cells. Every task carries a `headroom` note about the turn cap and its tier is
computed by `tier.ts`, not typed. The medium multi-edit tier adds a boundary clarification in
`tier.ts`: four to six mechanical files within 30 net lines and no test edits are medium, while
seven-plus files (or test edits, or more than 30 lines) remain large; the existing headroom and
repository tiers are unchanged.

| Task | Front / tier (computed) | Turn cap | What the verifier checks | Why one-call-per-file/native fails |
|---|---|---|---|---|
| `scale-handler-routes-read` | exploration / medium (44 candidates, ambiguous) | 6 | `answer.json`: every route's method, path, handler file and sorted query keys | router plus six handler files; one read per call spends the cap before answer.json |
| `scale-handler-operations-read` | exploration / medium (44 candidates, ambiguous) | 6 | `answer.json`: every route's handler and first domain/db operation (ignoring `createStore`) | both sides of the mapping live in seven files; no single grep yields the table |
| `scale-handler-imports-edit` | implementation / medium (6 files, 12 net lines) | 4 | exact final bytes of six handler files (contract import path rewritten) | six per-file edits exceed 4 turns; one `edit` with `files` does all six |
| `scale-contract-revision-edit` | implementation / medium (4 files, 4 net lines) | 3 | exact final bytes of four contract files (revision line appended) | four per-file edits exceed 3 turns; one `edit` with `files` does all four |
| `scale-contract-impact-edit` | implementation / large (8 files) | 8 | `answer.json` classification of `LedgerStore` mentions plus exact final bytes of eight importers with marker line | relation across the contract boundary (13 hits, 8 dependants) plus byte edits; per-file read and edit both exceed 8 turns, structural + batch fit |
| `scale-single-constant-control` | exploration / small (4 candidates, 1 hop) | 4 | `answer.json`: declaring file and exact `STORE_VERSION` value | control: one grep + one read succeeds inside the cap; no batch needed |

**Verifiers.** One `node --test` probe per task under `corpus/probes/`; answer tasks compare
`answer.json` by `deepEqual`/equality, edit tasks compare the full resulting bytes of every target
file. No judge model, no prose. `scale-corpus.test.ts` re-derives the route, query-key, operation and
contract-impact answers from the committed fixture bytes and recomputes every tier;
`scale-non-vacuity.test.ts` rejects untouched fixtures, accepts the committed reference answers and
reference edit bytes, rejects plausible wrong answers and partial edits, and rejects a protected-file
rewrite; `scale-suite.test.ts` pins the plan, the 18-cell default, the `A,R` x 3 = 36-cell dry run
and the unchanged cells of the four existing suites.

**Gates.** See the task report: `npm test`, `npx tsc --noEmit`, `npm run check:boundaries`, and the
dry run `--suite scale --arms A,R --repetitions 3`. No paid cell was run and no commit was made.


## Instrument: paired verdict support, counterbalance, metadata and raw capture

**Arm-aware report.** `benchmarks/agents/report.ts` adds the pure `buildReport(cells)` and the runner
writes it as `report.json` beside `aggregate.json`, plus one printed summary line. Per arm × task and
arm × tier/front it records all six outcome buckets separately, pass-only median/p95 for turns,
tokens, cost and wall time, complete/incomplete pairs sharing `(taskId, repetition)`, exact
two-sided McNemar on paired pass/not-pass results, task-clustered bootstrap 95% intervals
(`mulberry32`, seed `20261212`, 2000 resamples), and total cost per verified success (all attempts;
`null` with zero successes). `aggregate.json` and both existing rollups keep their shape and input
bytes.

**Counterbalance.** A repeated plan now rotates per `(taskIndex + repetition) % arms.length`, so
repetitions of a task no longer all start with arm A. Every suite's one-repetition cell ids and order
are unchanged.

**Metadata.** `aggregate.json` now carries `thinking` (or `"default"`), `provider` (or `"unknown"`),
`packageCommit` (`git rev-parse HEAD`, or `"unknown"` outside a git tree), `repetitionSeed`,
`counterbalanceRule`, and the `priceTable` usage/cost source note. Every cell carries `warmCache`
(false for the first cell of the run, true afterwards).

**Raw capture and metrics.** `--keep-raw` (default off) writes `cells/<runId>.raw.jsonl` next to the
cell JSON. Cells add `resultTools` (`{tool, bytes, hash}` per finalized result: model-visible text
bytes and 16-hex SHA-256 prefix); metrics add `cacheHitRatio` and `timeToFirstToolMs`.

**Gates.** `npm test` 2324 / 2324 (0 skipped), `npx tsc --noEmit` 0, `npm run check:boundaries` 0
violations (380 files). Dry-run plans for `agents`, `non-code`, `repos`, `headroom` and `scale` at
one repetition are byte-identical to the pre-change baseline; the headroom A,R x 3 plan alternates
the starting arm by repetition. Report shape and field definitions are documented in
`benchmarks/agents/README.md`. No commit, push or paid run.

## Benchmark validity, floor denominator, decoupled caps and partial score

**Task validity (item 1).**
- `repo-express-impl-timeout`: the prompt said `res.timeout(ms)` stored the value on the `timeout`
  property, but on a real response inheriting `express.response` the first call set an own `timeout`
  property and shadowed the method name, so the next `res.timeout()` threw. The public method is now
  `res.responseTimeout(ms)`/`res.responseTimeout()` while still storing the value in the response's
  `timeout` property; the probe calls it through a response created with
  `Object.create(express.response)` rather than bypassing dispatch with `.call`. The prompt names the
  method and property, the setter stores it on the same response object it returns, the getter reads
  it back, invalid values throw `TypeError("invalid timeout")` in `lib/response.js`, and the `timeout`
  app setting uses the same validator. A reference solution (`corpus/repos/solutions.ts`) proves the
  repaired task passes when solved and the untouched clone fails; the test runs when the cached express
  clone has `node_modules` installed, and skips with that reason otherwise. Not floor.
- `repo-nest-helpers-importers` and `repo-nest-helpers-importers-guided`: **both were solvable and
  the prompt/probe/gold were broken**, not too hard. The prompt asked for files importing
  `packages/core/helpers/index.ts`, which no injector file does (so `files: []` was the right answer
  to the written question); the probe and gold expected a line-search result for `../helpers/...`
  that also wrongly included `lazy-module-loader/lazy-module-loader.ts` (`../helpers` there resolves
  to `packages/core/injector/helpers/`) and omitted
  `internal-core-module/internal-core-module-factory.ts` (`../../helpers/`). Both prompts now ask for
  non-test injector files with a relative import resolving to a module inside
  `packages/core/helpers/`, the gold is the re-derived 7-file set, and the probe asserts it. Both are
  marked `floor: true` because they failed in both arms across recorded runs 9-12/13; they stay out
  of the decision denominator until a fresh run re-measures the repaired task. The always-pass scale
  control is not floor.

**Floor denominator and buckets (item 2).** `AgentTask.floor?: boolean` (default false) mirrors onto
every `CellResult` as `floor`. Reports keep the complete `byArmAndTask` view with `floor` flags and
add a separate `floor` bucket. Each arm pair now carries `allTasks` and `decision` (non-floor tasks
only) paired verdicts; top-level pair fields remain the `allTasks` verdict for compatibility, and the
printed summary names both denominators. Tests cover the split, the floor bucket and the corpus flag.

**Scale caps decoupled (item 3).** Turn caps are doubled while wall time is unchanged, prompts state
the new limits, and each `headroom` note states that batching can finish in fewer turns while the cap
no longer decides pass alone; the tight-cap question stays a separate future sensitivity run.

| Task | maxTurns before | maxTurns after | wallTimeMs |
|---|---:|---:|---:|
| `scale-handler-routes-read` | 6 | 10 | 240 000 |
| `scale-handler-operations-read` | 6 | 10 | 240 000 |
| `scale-handler-imports-edit` | 4 | 8 | 180 000 |
| `scale-contract-revision-edit` | 3 | 6 | 180 000 |
| `scale-contract-impact-edit` | 8 | 10 | 480 000 |
| `scale-single-constant-control` | 4 | 8 | 120 000 |

**Partial score for multi-file edits (item 4).** `probePartialScore` in `score.ts` returns the
fraction of editable files whose per-file byte probe test passed when the task names editable files
and its probe names them; otherwise the fraction of probe subtests passed, and `undefined` when no
test ran. `verifyTask` records it on `VerifierResult` and `CellResult` (`partialScore`, with gold
tasks using their existing recall), and `report.ts` rolls it up per arm as `partialScore` with median
over all scored cells and median over failing scored cells plus counts (`null` when empty). A failing
3-of-4 edit now scores `0.75`, not `0`.

**RED/GREEN.** RED observed per change before implementation: timeout/nest validity tests (3
failures: prompt property, wrong gold set, probe accepted the old set); report/floor tests (missing
`allTasks`, `floor` bucket and floor flags); scale caps test (6 !== 10); partial-score tests (missing
helper, `partialScore` undefined on the 3-of-4 edit, absent from arm rollup, absent on the cell).
GREEN: focused files pass, then full `npm test` 2340 / 2340 pass (0 fail, 0 skipped), `npx tsc
--noEmit` 0, `npm run check:boundaries` 382 files / 0 violations, and dry runs exit 0 for `agents`
(64 cells), `non-code` (48), `repos` (52), `headroom` (12), and `scale` (18). No paid run, no commit.

**Where the brief differed from the tree.** `tool-surface.md` L68 records runs 9-12 and no per-cell
artifacts for runs 9-13 are in the tree, so floor assignment rests on the brief's named nest tasks
and the recorded review rather than a re-derived per-task table; `repo-express-impl-timeout` failed
both arms in that record but is repaired here and is not floor. `docs/BENCHMARKS.md` was not edited
because it is outside the allowed edit surfaces; report shape documentation lives in
`benchmarks/agents/README.md`.

## Architecture discovery suite (`arch`) and arm C's first-listed `explore`

**The gap this measures.** `explore`'s rewritten declaration (trigger phrases plus one worked
example, commit `8733b79`) has never been measured on architecture discovery tasks where the
baseline's shell needs many calls. The existing corpora are single-pattern file-set questions; this
slice adds a sixth suite, `arch`, with four `front: exploration` / `tier: large` tasks on the already
pinned fastify, hono and nest clones (express was not used because its six-file `lib/` has no
comparable many-call shape).

**Tasks, gold source and derivation.** Every answer is a literal in its committed `node --test`
probe under `corpus/probes/arch-*.test.ts`; reference answers live in
`corpus/arch/gold/answers/<task-id>.json` and `corpus/arch/gold/README.md` records the source. Gold
was derived from the cached clones at the pinned commits by static parsing, and
`tests/unit/benchmarks/agents/arch-corpus.test.ts` re-derives it with
`tests/unit/benchmarks/agents/support/arch.ts` when the cache is warm (a cold cache skips that
derivation with its reason; the literal reference answer still pins the probe).

| Task | Shape | Probe | Gold derivation from pinned clone |
|---|---|---|---|
| `arch-fastify-request-flow` | request flow | `arch-fastify-request-flow.test.ts` | function declaration lines and call edges in `lib/route.js`, `lib/handle-request.js`, `lib/reply.js` -> nine `file:line:function` entries |
| `arch-nest-helpers-impact` | impact partition | `arch-nest-helpers-impact.test.ts` | import-specifier resolution over non-test `packages/**/*.ts`: 3 files through `@nestjs/core` -> `packages/core/index.ts` -> `helpers/index.ts` (`affected`), 6 direct relative imports of the declaration modules (`unaffected`) |
| `arch-nest-execution-context-callers` | callers including re-export | `arch-nest-execution-context-callers.test.ts` | exact non-test `new ExecutionContextHost(` sites under `packages/`: 11 files, including 4 through `@nestjs/core/internal` and excluding type-only importers |
| `arch-hono-middleware-reexports` | complete set | `arch-hono-middleware-reexports.test.ts` | `src/middleware/*/index.ts` re-exports resolved to sibling value declarations: 6 directories (`jwk`, `jwt`, `language`, `request-id`, `secure-headers`, `timing`); `compress`, `etag`, `serve-static` are explicit negatives |

Each task has a `headroom` note explaining why one grep/read cannot answer, protects `["."]`, and
has a deterministic probe comparing `answer.json` by exact `deepEqual`. `arch-non-vacuity.test.ts`
proves each probe rejects an untouched tree, accepts its committed reference, agrees with itself
twice, rejects a plausible wrong answer (missing step, wrong partition side, type-only decoy,
`compress` false positive), and fails a protected-file rewrite even with the right answer.

**Plan and cells.** `ARCH_TASKS` is registered as `SUITES.arch` and `SUITE_NAMES` with arms A, C and
R (`REPLACEMENT_ARMS`), 4 tasks x 3 arms = 12 cells; the five existing suites keep 64, 48, 52, 12
and 18. The requested dry run
`node benchmarks/agents/runner.ts --dry-run --suite arch --arms A,C,R --repetitions 5 --model example/model`
exits 0 and prints `Architecture pilot plan: 4 tasks x 3 arms x 5 repetitions = 60 cells, one run per
cell`, `repetitions: 5 (indices 0..4, grouped per task)` and `estimated attempts: 60`.
`arch-suite.test.ts` pins the registry, the 12-cell default, the 60-cell dry run and the unchanged
cells of every existing suite.

**Arm C position.** `arms.ts` now lists `explore` first in arm C's `tools` array
(`["explore", ...NATIVE_TOOLS]`) to test the first-listed position effect separately from the
rewritten declaration text. Arms A, B, D, P, R and K0-K3 keep their recorded tool order; D and K
arms stay native-first with `explore` last, and P keeps its recorded order. `arms.test.ts` pins the
new C order and the unchanged order of D, P, R and K0-K3; `arms-prompts.test.ts` compares P and C by
tool set with a note explaining why the one deliberate order difference is excluded; the README
documents the deliberate change.

**RED/GREEN and gates.** RED observed before implementation: `arch-corpus`, `arch-non-vacuity` and
`arch-suite` failed with `ERR_MODULE_NOT_FOUND` for the absent corpus module, `arms.test.ts` failed
on `explore` not being first, and `suite.test.ts` failed because the registry lacked `arch`
(5 failures, 35 passes in the focused run). GREEN: focused 73/73 after implementation; full
`npm test` 2385 / 2385 pass (0 fail, 0 skipped), `npx tsc --noEmit` exit 0,
`npm run check:boundaries` 387 files / 0 violations, arch dry run exit 0 with 60 cells as above.
No paid run, no commit and no push were made.

**Where the brief differed from the tree.** (1) Only fastify, hono and nest were used for the four
shapes; express is pinned but was left out because its six-file `lib/` did not offer a comparable
multi-call architecture shape for all four shapes. (2) The caller task's real symbol
(`ExecutionContextHost`) has callers through a re-export (`@nestjs/core/internal`) but no aliased
import binding, so it covers re-export and type-only decoys rather than an alias. (3) Gold re-derivation
from the cache requires the clone's detached HEAD to equal the pinned commit; on a cold cache the
four clone-derivation tests skip with that reason while the literal gold in the committed probes
and gold JSON still pins the answer.

## Architecture corpus on a much larger repository (`vitest`)

**Why a second large repository.** Run 17 still showed the four `arch` tasks solvable by shell in
about five calls (all arms 20/20, `explore` called zero times). The first four tasks pinned
fastify/hono/nest, where grep narrows quickly; the missing condition is a repository large enough
that discovery itself costs many calls.

**Repository and pin.** `vitest-dev/vitest` at
`25fee541c9b98a55f5ec622862b87641b4e40d30` (589 TypeScript files under `packages/` across 14
workspace packages, cleanest static import graph because every workspace export carries an explicit
`__vitest_source__` source path). Clone materialized at the bench cache path
`~/.cache/pi-code-intelligence/bench-repos/github.com-vitest-dev-vitest` (78 MB, no
`node_modules`); tasks and gold README record that the cache is needed and that the derivation test
skips with the explicit reason "vitest clone is not cached at the pinned commit" when absent, like
the other arch tasks.

**The two tasks (both `front: exploration`, `tier: large`, `search.hops: 2`).**

| Task | Prompt asks | Exact gold (`answer.json`) | Static derivation |
|---|---|---|---|
| `arch-vitest-start-flow` | from public `startVitest` (`vitest/node`) follow `prepareVitest` -> `createVitest` -> `resolveConfig` to the `@vitest/utils` deep-merge helper, ordered `file:line:function`, final overload declaration | 5 entries: `cli-api.ts:104:startVitest`, `cli-api.ts:230:prepareVitest`, `create.ts:25:createVitest`, `resolveConfig.ts:1212:resolveConfig`, `packages/utils/src/helpers.ts:364:deepMerge` | declaration lines + 4 call edges in pinned clone; `@vitest/utils/helpers` resolved through `packages/utils/package.json` `__vitest_source__` |
| `arch-vitest-stringify-callers` | every non-test file under `packages/` importing `stringify` from `packages/utils/src/display.ts` (direct, relative or re-export chain) and calling it; exclude re-export-only, type-only and `flatted` decoys | 7 files: browser context, expect asymmetric/expect/extend/matcher-utils, utils diff, vitest mock/when | import-binding origin resolution through workspace `__vitest_source__` exports and local re-exports in pinned clone; exact literal also pinned in the probe |

**Shell-cost evidence (checked on the cached clone).**
`grep -Rl "\bstringify\b" packages --include='*.ts' | grep -v '\.test\.' | wc -l` returns **72
files** (`grep -R ... | wc -l` = **186 lines**), including `JSON.stringify`, `flatted`, a
re-export-only module and a type-only import; only 7 are callers of the display declaration.
The five flow symbols return 26 non-test file matches across 16 unique files (`resolveConfig` 8,
`deepMerge` 7, `createVitest` 5, `startVitest` 3, `prepareVitest` 3), plus overload headers and
package-export resolution. The probes compare literal gold by exact `deepEqual`; the derivation
tests re-derive both answers from the cached clone, and non-vacuity rejects a dropped flow step and
the type-only decoy.

**Plan and gates.** `SUITES.arch` now has 6 tasks x 3 arms (A, C, R) = 18 cells default; the five
existing suites keep 64, 48, 52, 12 and 18 cells. Dry run
`node benchmarks/agents/runner.ts --dry-run --suite arch --arms A,C,R --repetitions 5 --model example/model`
exits 0 and prints `Architecture pilot plan: 6 tasks x 3 arms x 5 repetitions = 90 cells, one run
per cell`, `repetitions: 5 (indices 0..4, grouped per task)`, `estimated attempts: 90`, and 90
listed cells. RED before implementation: `arch-corpus` failed with `SyntaxError` (missing export
`VITEST_FLOW`), and `arch-suite` failed its two plan-count assertions (4 vs 6 tasks, 60 vs 90 cells).
GREEN: focused arch tests 50/50 pass; full `npm test` 2399 / 2399 pass (0 fail, 0 skipped),
`npx tsc --noEmit` exit 0, `npm run check:boundaries` 387 files / 0 violations. No commit, push or
paid run; scratch dry-run output remained at `/tmp/arch-dry-run.txt` for parent removal.
