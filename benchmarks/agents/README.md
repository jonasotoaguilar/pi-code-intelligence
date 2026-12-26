# Stage B pilot: arms, corpus and runner

Infrastructure for the live pilot described in [IMPLEMENTATION_PLAN §12 Stage B](../../docs/IMPLEMENTATION_PLAN.md#12-early-evidence-gate-g0):
16 tasks x 4 arms = 64 runs, one run per cell, plus the B03a non-code suite below. **Nothing here
has been run against a paid model.** The run phase needs the owner's budget and attempt cap; this
directory builds the machinery and validates it against a real host with a scripted, offline
provider (see [Real-host validation](#real-host-validation)).

```bash
# Plan only: prints the 64 cells and exits 0 without starting a process.
node benchmarks/agents/runner.ts --dry-run --model example/model
npm run bench:agents:plan

# The second suite: the B03a non-code pilot (12 tasks x K0-K3 = 48 cells).
node benchmarks/agents/runner.ts --dry-run --suite non-code --model example/model

# Three paired repetitions of two arms from one command (4 tasks x 2 arms x 3 = 24 cells).
node benchmarks/agents/runner.ts --dry-run --suite headroom --arms A,R --repetitions 3 \
  --model example/model

# The scale suite: small control plus medium/large multi-read and multi-edit tasks.
node benchmarks/agents/runner.ts --dry-run --suite scale --arms A,R --repetitions 3 \
  --model example/model

# New mechanism arms on the architecture suite: 8 tasks x 6 arms x 2 = 96 cells.
node benchmarks/agents/runner.ts --dry-run --suite arch --arms A,R,U,W,UW,F --repetitions 2 \
  --model example/model

# Auto-test suite: 3 tasks x 3 arms (A, R, AT) x 3 repetitions = 27 cells.
node benchmarks/agents/runner.ts --dry-run --suite autotest --repetitions 3 \
  --model example/model

# A live run (refused until the owner approves it — see below).
PI_CI_PILOT_APPROVED=1 node benchmarks/agents/runner.ts \
  --model <provider/model> --max-attempts 32 --budget-usd 5 --out "$(mktemp -d)/pilot"
```

## Suites

One runner serves eleven suites. `--suite` picks one from the registry in `plan.ts` — a map from suite
name to tasks and arms, not a branch inside `main` — and an unknown name is refused (exit 2, nothing
launched) with the names that exist.

| Suite | Tasks | Arms | Cells | Fixture |
|---|---|---|---|---|
| `agents` (default) | `corpus/tasks.ts`, 16 | `ARMS`, A-D | 64 | `fixtures/agents-repo` |
| `non-code` | `corpus/non-code/tasks.ts`, 12 | `K_ARMS`, K0-K3 | 48 | `fixtures/non-code-repo` |
| `repos` | `corpus/repos/tasks.ts`, 13 | A, C, `PROMPT_ARMS` P, `REPLACEMENT_ARMS` R | 52 | the task's pinned clone |
| `headroom` | `corpus/headroom/tasks.ts`, 4 | A, C, `REPLACEMENT_ARMS` R | 12 | `fixtures/headroom-repo` |
| `scale` | `corpus/scale/tasks.ts`, 6 | A, C, `REPLACEMENT_ARMS` R | 18 | `fixtures/headroom-repo` |
| `arch` | `corpus/arch/tasks.ts`, 8 | A, C, `REPLACEMENT_ARMS` R | 24 | the task's pinned clone |
| `hard` | `corpus/hard/tasks.ts`, 4 | A, C, `REPLACEMENT_ARMS` R | 12 | `corpus/hard/fixtures/service-repo` and pinned clones |
| `autotest` | `corpus/autotest/tasks.ts`, 3 | A, R, `AUTOTEST_ARMS` AT | 9 | `corpus/autotest/fixture` |
| `autotest-tdd` | `corpus/autotest-tdd/tasks.ts`, 6 | A, R, AT, ATG; selectable ATD, ATC | 24 | `corpus/autotest-tdd/fixture` |
| `workflow` | `corpus/workflow/tasks.ts`, 4 | A, S; selectable SB, SG, SX, SI, SC | 8 | pinned Express and Hono clones, `corpus/autotest-tdd/fixture` |
| `tooling` | `corpus/tooling/tasks.ts`, 3 | A, S | 6 | default agents fixture (git-history) and `corpus/tooling/fixture` |

### The tooling suite (`tooling`)

Three scenarios where a specific shipped tool is expected to beat the generic path, on default
arms `A, S` (other arms stay selectable through `--arms` on their home suites):

| Task | Source and grading |
|---|---|
| `git-history` (verbatim from `agents`) | which commit reduced a retry cap, on the default agents fixture with scripted history; the agents probe grades `answer.json` |
| `tooling-rewrite-bulk` | rename `legacyFee` to `serviceFee` in the 19 files under `src/` that mention it (18 files in `src/modules/mod-*.mjs` plus `src/shared.mjs`) — more than one 8-file batch `edit` call, so a scoped `rewrite` preview+apply (2 calls) is competitive; the probe checks no old identifier remains, every file uses the new name, and behaviour by importing each module |
| `tooling-read-large` | exact `answer.json` facts from `src/ledger.ts` (>150 lines: `computeInvoiceTotal` definition line range), `config/service.json` (`/service/retry/limit`) and `docs/operations.md` (`Retry Policy` heading), where `read` symbol/key/section selectors beat dumping whole files |

```bash
node benchmarks/agents/runner.ts --dry-run --suite tooling --arms S --model example/model
```

That prints `3 tasks x 1 arms = 3 cells`; the default plan is 3 tasks x 2 arms = 6 cells, and
existing suites keep their recorded counts.

A suite keeps its own counts, heading and rotation, so adding one cannot change what a recorded
run measured. The new mechanism arms (`U`, `F`, `W`, `UW`, `N`, `I`, `DS`, `EX`, `G`, `AR`, `V`) and
the auto-test policy arms (`ATG`, `ATD`, `ATC`) are selectable with `--arms` on `arch`, `repos` and
`hard` through each suite's `selectableArms`; `AT` remains selectable through `AUTOTEST_ARMS`, and
the default plans and recorded arm lists stay unchanged. The typed-search-operations arm `SOP`
(it is stock `S` plus only `features.searchOperations` on, written through the context-gate
layer) is likewise selectable through `--arms` on `repos`, `arch`, `hard`, `workflow` and
`tooling`; no default plan selects it, so unselected runs keep the query-first surface
byte-identical. The catalog-consolidation arm `SH` (stock `S` plus only
`integration.hideTools: ["grep", "find", "ls"]` through the global integration layer) is
likewise selectable on `repos`, `arch`, `hard`, `workflow` and `tooling`, gated default-off
and in no default plan; unselected runs keep the native catalog byte-identical, and `SH`
absent is the native control (`hideTools: []`).

The `scale` turn caps are decoupled from the verdict: caps are doubled so one-file-per-turn work
still finishes (multi-read 10, multi-edit 8, contract-edit 6, large 10, control 8; wall time
unchanged), and the batch form is evaluated on fewer turns rather than on a cliff. A future
tight-cap sensitivity run is a separate, opt-in corpus change, not the default.

### The autotest suite (`autotest`)

Three deterministic source tasks on the committed Node project in `corpus/autotest/fixture`:
`autotest-fix-behavior` (a planted discount bug breaks the shipped tests and only
`src/discount.mjs` may be edited), `autotest-add-feature` (add `cheapestItem` to
`src/catalog.mjs` preserving existing exports) and `autotest-refactor-rename` (rename
`formatCents` to `formatMoney` across modules, callers and tests). The fixture has real
`node --test` tests so the autoTest adapter selects affected tests; every task protects the whole
fixture (`protectedPaths: ["."]`) and declares the exact allowed changed files in `editable`, and
its probe is non-vacuously checked against untouched, gold, wrong and protected-mutation trees.

The default plan is bare Pi (`A`), the replacement surface with autoTest off (`R`) and the same
surface with `features.autoTest` on (`AT`). Arm `AT` writes `autoTest: true` in its own
configuration layer only and asks the runner for the host's documented `--approve` project-trust
grant, because the product executes auto-tests only in a trusted workspace.

```bash
node benchmarks/agents/runner.ts --dry-run --suite autotest --arms A,R,AT \
  --repetitions 3 --model example/model
```

That prints `3 tasks x 3 arms x 3 repetitions = 27 cells`; the default one-repetition plan is
3 tasks x 3 arms = 9 cells.

### The paired TDD suite (`autotest-tdd`)

Six tasks on the committed Node project in `corpus/autotest-tdd/fixture` (six source modules and
three `node --test` files with 20 shipped tests, including a deterministic CPU-work checksum file so
a run is measurably longer than startup): three scenarios, each with a plain **normal** prompt and a
**TDD** prompt variant:

| Scenario | Tasks | Deliverable | Fixture / edited files |
|---|---|---|---|
| fix | `autotest-tdd-fix-normal`, `autotest-tdd-fix-tdd` | fix the planted order-total bug (discount then tax) | planted `autotest-tdd/patches/inject-order-bug.patch`; only `src/order.mjs` |
| feature | `autotest-tdd-feature-normal`, `autotest-tdd-feature-tdd` | add `cheapestItem(items)` with SKU tie-break and empty-input error | `src/catalog.mjs`, `tests/catalog.test.mjs` |
| refactor | `autotest-tdd-refactor-normal`, `autotest-tdd-refactor-tdd` | rename `formatCents` to `formatMoney` across five source modules and two test files | seven files containing the identifier |

The normal variant is the plain task. The TDD variant states the Gentle Shell worker style cycle:
observe RED on a failing test before implementing (or update tests first for the rename), make the
minimal GREEN implementation pass it, and run the full suite to preserve existing behavior. Every
task protects the whole fixture (`protectedPaths: ["."]`), allows only its `editable` files, and is
verified by one deterministic scenario probe under `corpus/probes/autotest-tdd-*.test.ts`; gold
solutions live in `corpus/autotest-tdd/gold/solutions/<taskId>.json` and the non-vacuity test
accepts each reference and rejects untouched, wrong and protected-file-mutated trees. The probe
checks final behavior and changed files; it does **not** enforce that the model actually followed
the RED/GREEN sequence. That compliance question is measured by the paired instrumentation below
(test-command turns, edit ordering, repeats and autoTest hook counters), not by the verifier.

The default plan is 6 tasks x 4 arms (`A`, `R`, `AT`, `ATG`) = 24 cells at one repetition. The full
policy sweep plans six arms with three repetitions:

```bash
node benchmarks/agents/runner.ts --dry-run --suite autotest-tdd \
  --arms A,R,AT,ATG,ATD,ATC --repetitions 3 --model example/model
```

That prints `6 tasks x 6 arms x 3 repetitions = 108 cells, one run per cell`. Existing default counts
stay 64, 48, 52, 12, 18, 24, 12 and 9.

### The workflow suite (`workflow`)

Four realistic cases composed from tasks that already exist and already grade deterministically,
so the suite adds a plan, not a second copy of any fixture, probe or materializer:

| Case | Task | Source and grading |
|---|---|---|
| implement a feature | `repo-express-impl-timeout` (verbatim from `repos`) | pinned public Express clone; validated response timeout across `lib/utils.js`, `lib/application.js` and `lib/response.js`, graded through the repository's own module |
| behaviour-preserving refactor | `autotest-tdd-refactor-normal` (verbatim) | rename across seven files of the committed pricing/order fixture; existing probe checks exports, callers and the shipped tests |
| fix an observed symptom | `autotest-tdd-fix-normal` (verbatim) | the planted order-total defect breaks the shipped tests; only `src/order.mjs` may change |
| open-ended evidence question | `workflow-hono-middleware-split` | outcome-first variant of `arch-hono-middleware-reexports` on the pinned public Hono clone: the prompt states the maintenance question and the exact `{"middleware": [...]}` schema but names no path, symbol or route to the answer, and the arch probe and its gold grade it unchanged |

Realism, stated plainly: the Express and Hono cases run on pinned public repositories. The refactor
and fix cases run on the committed synthetic `corpus/autotest-tdd/fixture` — realistic,
test-backed behaviour, but not a public repository. Because only the evidence case changes its
prompt, only it carries a new task id; the other three are the very task objects their home suites
use. The default plan is native Pi (`A`) against the shipped product surface (`S`) only — 4 tasks x
2 arms = 8 cells at one repetition. Registering the suite launches nothing: any live run requires the
existing explicit approval env var, attempt cap and budget, and existing suites keep their tasks,
arms, prompts, caps and default cell counts.

### The architecture suite (`arch`)

Eight deterministic architecture-discovery tasks on pinned clones — fastify, nest, hono and the much
larger Vitest workspace (589 TypeScript files under `packages/` across 14 packages) — covering the
four base shapes plus two composite tasks that require several relations at once, all
`front: exploration` and `tier: large`. A suite of its own because the previous
corpora measured whether one pattern finds a file set; these measure whether the
separately-declared `explore` gets chosen and pays off where the baseline's shell needs many calls:

| Task | Shape | Answer (`answer.json`) | Gold source |
|---|---|---|---|
| `arch-fastify-request-flow` | request flow | ordered `file:line:function` chain from `routeHandler` to `Reply.prototype.send` | function declarations and call edges in the pinned fastify clone |
| `arch-nest-helpers-impact` | impact partition | `affected` vs `unaffected` importing files | import resolution through `@nestjs/core` -> `helpers/index.ts` vs declaration modules in the pinned nest clone |
| `arch-nest-execution-context-callers` | callers including re-export | exact non-test construction-site files | `new ExecutionContextHost(...)` sites in the pinned nest clone, direct and `@nestjs/core/internal` |
| `arch-hono-middleware-reexports` | complete set | middleware directories whose `index.ts` re-exports a sibling factory | re-export resolution against sibling value declarations in the pinned hono clone |
| `arch-vitest-start-flow` | cross-package flow | ordered `file:line:function` chain from public `startVitest` to `@vitest/utils` `deepMerge` | declaration lines and call edges in the pinned vitest clone, resolving `__vitest_source__` package exports |
| `arch-vitest-stringify-callers` | callers across re-exports | exact non-test callers of `stringify` declared in `packages/utils/src/display.ts` | import-binding origin through package exports and local re-exports, excluding `flatted` and type-only decoys in the pinned vitest clone |
| `arch-vitest-stringify-relations` | composite | object with `definition`, re-export-resolved `callers`, ordered `flow` from public `processError` to `stringify`, and display-module `tests` | declaration line, caller origin, call edges (`processError` -> `printDiffOrStringify` -> `printReceived` -> `stringify`) and `test/unit/test/` imports in the pinned vitest clone |
| `arch-nest-execution-context-relations` | composite | object with `definition`, constructor `callers`, `impact` partition (`via_reexport` vs `direct`) and `test_consumers` | declaration line, `new ExecutionContextHost(...)` sites, specifier resolution through `@nestjs/core/internal` versus the declaring module, and `*.spec.ts` imports in the pinned nest clone |

Each task carries a `headroom` note naming why one grep/read cannot answer it, protects the whole
tree (`protectedPaths: ["."]`), and is graded by a committed `node --test` probe comparing
`answer.json` to literal gold (arrays or objects) — no judge model. The composite probes test each
answer part separately, so the existing verifier partial score reports which parts were answered
while pass still requires every part and the schema. Gold lives in `corpus/arch/gold/answers/` and is
re-derived from the pinned clones by `arch-corpus.test.ts` when the cache is warm (the clone is
absent only when the cache is cold, in which case that re-derivation skips with its reason while
the literal reference answer still pins the probe). Plan it with:

```bash
node benchmarks/agents/runner.ts --dry-run --suite arch --arms A,C,R --repetitions 5 --model example/model
```

That prints `8 tasks x 3 arms x 5 repetitions = 120 cells`; the default one-repetition plan is 24
cells, and the other suites keep 64, 48, 52, 12, 18, 12, 9 and 24. The requested A/U/C check
(`--arms A,U,C --repetitions 3`) prints `8 tasks x 3 arms x 3 repetitions = 72 cells`. The Vitest gold
re-derivation needs the pinned clone cached under
`~/.cache/pi-code-intelligence/bench-repos/github.com-vitest-dev-vitest`; when it is absent that
re-derivation skips with that explicit reason while the committed probes still pin the literals.

## Arms

`arms.ts` declares the four gate arms. They differ only in extension flags
(`features.explore`, `features.recall`, `features.outputShaping`) and in the tool allowlist;
model, provider, reasoning, prompts and limits are identical in every arm.

| Arm | Configuration | Extension | Extra tools |
|---|---|---|---|
| A | native Pi | none | none |
| B | A plus conventional CodeGraph tools | `benchmarks/agents/extensions/codegraph-tools.ts` (benchmark only, not packaged) | `codegraph_query`, `codegraph_callers`, `codegraph_impact` |
| C | A plus unified `explore`, **listed first** | `extensions/index.ts`, `features.explore` | `explore` |
| D | C plus Git/test adapters and `recall` | `extensions/index.ts`, `features.explore` + `features.recall` + `features.outputShaping` | `explore`, `recall` |

### Shipped search surface (`S`)

Compare `A,S` on `arch` to measure the extension as shipped, not the old research extension. Arm `S` loads only the production package (plus the passive ownership recorder), leaves package configuration unset, and adds `search` to the same selected tools as arm `A`. It requires the production Bash wrapper to own `bash`; the runner rejects a cell that actually got native Bash. `A` loads no package. Historical arms explicitly pin search off and retain their original tool ownership.

```sh
npm run bench:agents:plan -- --suite arch --arms A,S --repetitions 3 --max-attempts 48 --budget-usd 5
```

Use identical task prompts that do not name `search`. Compare verified success, turns and wall time (including cold index work); report tokens and cost separately. A declaration is not adoption: inspect `search` calls and the resulting evidence before attributing any change to retrieval. Report architecture tasks that hit a ceiling separately from composite tasks, with their sample sizes and any failed cells. This plan does not authorize a live run.

### Search-adoption experiments (`SB`, `SG`, `SX`, `SI`, `SC`)

`SEARCH_ADOPTION_ARMS` is a separate list, never appended to `ARMS`, `SEARCH_WORKFLOW_ARMS` or any
recorded list, so every default suite plan and cell count is unchanged. All five arms sit on the
`S` base: the same `integration: replacement` for `bash` with the quiet-tools `cellEnv` (so the
ownership recorder loads) and the production read/edit/bash replacement surface. `SB`/`SG`/`SX` get
the production default feature layer `{}` (like `S`/`Q`); `SI` instead gets `{features:{search:false}}`,
which suppresses the package's production `search` registration so its bench extension can register
the real tool name `search` (see below). `SC` instead gets `{providers:{structural:"cie"}}` (see
below) and lives in its own `SEARCH_CIE_ARMS` list, so `SEARCH_ADOPTION_ARMS` keeps its pinned
four members. They are selectable with `--arms` on `arch` and `workflow`.

| Arm | Mechanism | Extensions | Tools vs `S` |
|---|---|---|---|
| `SB` | Strict prohibition prompt section + bash→search/read bridge examples + cost/turn-efficient search patterns | `extensions/index.ts`, `benchmarks/agents/extensions/search-strict-rule.ts` | same as `S` (`search`); `backendTools: ["search"]` |
| `SG` | Mechanical `tool_call` guard: blocks the first discovery-class bash command per session | `extensions/index.ts`, `benchmarks/agents/extensions/bash-discovery-guard.ts` | same as `S` (`search`); `backendTools: ["search"]` |
| `SX` | Benchmark-only `bash_exploring` alias (question-oriented `query`) instead of `search` | `extensions/index.ts`, `benchmarks/agents/extensions/bash-exploring.ts` | `search` swapped for `bash_exploring`; `backendTools: ["bash_exploring"]` |
| `SI` | Benchmark-only multi-valued `command` intents (`grep`/`symbols`/`tests`/`callers`/`impact`/`related`/`flow`, single or deduped array) extending the production `search` schema | `extensions/index.ts`, `benchmarks/agents/extensions/search-intents.ts` | same as `S` (real tool name `search`); `backendTools: ["search"]`; layer `{features:{search:false}}` |
| `SC` | `SB`'s strict rule on the `S` base with the opt-in first-party CIE structural provider (`providers.structural: "cie"`) as the primary provider | `extensions/index.ts`, `benchmarks/agents/extensions/search-strict-rule.ts` | same as `S`/`SB` (`search`); `backendTools: ["search"]`; layer `{providers:{structural:"cie"}}` |

**Strict rule (`SB`)** emits one stable section (`search_strict_rule`, 1199 UTF-8 bytes, budget 1200)
through `systemPromptOptions.sections` in `before_agent_start` only while `search` is selected. It
prohibits bash `cat`/`grep`/`rg`/`sed`/`find`/`ls`/`awk` for exploring, reading or editing source
(builds, tests and git remain bash) and maps bash chains to one production-shaped call each:
`search({query:"X"})` / `search({query:"who calls X?"})` for grep exploration,
one combined same-anchor `search({query:"who calls X and which tests cover X?"})` instead of separate
definition+callers+tests commands, `search({query:"src/**/*.ts"})` for path/glob listings, and
`read({path:"big.ts",outline:true})` then `read({reads:[{path:"big.ts",offset:10,limit:20}]})`
for large-file ranges. It also carries cost/turn-efficiency guidance within the same byte budget:
one combined regex (`search({query:"(stringify|toJSON)",regex:true,scope:"packages"})`) instead of
one search per anchor, never looping `search` per package/scope inside codemode; broad terms start
with `search({query:"X",output_mode:"files_with_matches"})` (or count), then narrow scope/`limit` and
page with `limit`/`offset` without repeat per-scope scans; source and relation queries add
`context:2` (`search({query:"X",context:2})`) so bodies return in-context instead of follow-up reads
when enough, and already-shown files/results are not re-read; and a scoped coverage rule trusts
complete-within-scope only with no Limitations/Unresolved and no failed/unavailable provider (treat
the scope complete and stop instead of re-enumerating), while a partial result obeys the named limit
once and narrows/pages once. Caveats are stated in the section (direct callers only; tests are static
candidates, not proof of coverage), and `trust` appears only in that scoped coverage rule.

**Mechanical guard (`SG`)** registers a Pi 1.10 `tool_call` hook (plus `session_start` reset). It
blocks only the first top-level discovery-class bash command per session (`cat`/`grep`/`rg`/`sed`/
`find`/`ls`/`awk` as the command word of the command or an `&&`/`||`/`;`/newline segment, leading
environment assignments skipped) and returns `{block: true, reason}` naming the `search`/`outline`
equivalents and the next step. A single `|` does not open a segment, so `npm test | grep ...` is an
output filter and stays allowed, as do builds, tests and git. Nested calls (`parentToolCallId` or a
`<parent>/<n>` id) are skipped and malformed arguments are allowed through; after the one block,
all later bash is allowed, so it cannot loop.

**Alias (`SX`)** registers `bash_exploring` from the parameterized benchmark unified-search factory:
`query` is the primary, question-oriented input (`bash_exploring({query:"who calls X?"})`), with the
same routing, coverage and caveats as bench `search` as closely as the shared factory allows. The
arm's `tools`/`backendTools` swap `bash_exploring` for `search` cleanly (the plain bench search
extension is not loaded), the production read/edit/bash replacements and ownership recorder are
unchanged, and the runner's declared-tools guard still applies. **Confound:** production
`lib/pi/tools/search.ts` is not parameterized by name and its factory needs product-owned
authorization/telemetry deps, so the alias reuses the older benchmark search implementation, not
production search — SX measures alias name + question framing over bench search, not aliasing over
production search. No production file is modified.

**Command intents (`SI`)** suppresses the package's production `search` registration
(`{features:{search:false}}`) and registers the bench tool under the real name `search`, built over
the production `createSearchTool` handler with the production `SearchInputSchema` properties plus an
optional `command`: `"grep"|"symbols"|"tests"|"callers"|"impact"|"related"|"flow"`, single or an array of
them (deduped preserving order, 1..7, nonempty; unknown/empty/malformed refused by name before any
backend runs; grep keeps text controls such as `regex`/`ignoreCase`/`context`/`output_mode`/
`include`/`exclude` passing through). Bridge examples in the tool description: `grep -rn X` becomes
`search({query:"X", command:"grep"})`; definition+tests+impact for one anchor become
`search({query:"X", command:["symbols", "tests", "impact"]})`; direct callers are `command:"callers"`,
related context is `command:"related"` and execution flow is `command:"flow"`. Omitting `command`
invokes the production handler with untouched params and returns its result verbatim (content and
details), so the control path stays byte-identical to production `search`. Explicit commands
transform the query into the shape production auto-routing routes to the matching mode (`grep` ->
text, `symbols` -> symbol, `tests` -> tests, `callers` -> callers, `impact` -> impact, `related` ->
related, `flow` -> flow) and run sequentially per requested command, returning one section per
command in requested order, per-command reservations (`answered` / `partial(fallback)` /
`unresolved`), cross-section line dedupe with a reported count, and a coverage footer — combined
results are never claimed complete and caveats (direct callers only; tests are static candidates)
are carried. **Confounds:** the bench instance uses the bench search provider composition
(`defaultSearchProviders`/`defaultResolveWorkspace`) rather than the product keeper/telemetry/
delivered composition, and the `search_many` companion is not advertised; there is no name-collision
confound because production registration is suppressed for this arm alone. No production file is
modified, and no promotion is claimed from this arm.

**CIE strict search (`SC`, label `product-search-cie-strict`)** is `SB` exactly — same `S`-base surface, same strict-rule extension,
same selected `search` tool — with one difference: its isolated global bench layer writes
`{providers:{structural:"cie"}}`, so the opt-in first-party CIE provider is the primary structural
provider for its cells. Only `SC` writes a `providers` section; `S`/`Q`/`SB`/`SG`/`SX` keep `{}` and
`SI` keeps `{features:{search:false}}`, so every other arm's layer stays byte-identical and the
shipped default remains `codegraph`. Selecting a structural provider is a global/user choice, so
the project-layer tighten-only restriction on `providers.structural` is irrelevant here: the bench
writes a global layer into each cell's isolated agent directory, never a project config. `SC` has
no CodeGraph daemon dependency on its primary path: it prepares no CodeGraph index
(`requiresCodegraphIndex` stays unset, so no index preparation runs for its cells) and the CIE
provider answers structural queries first. An injected CodeGraph fallback, when the product
composition supplies one, is still consulted only on a terminal CIE outcome (unsupported, denied or
backend failure) and its evidence is labelled as fallback/partial — that is a safety net behind
CIE, not the primary provider being measured. `SC` vs `SB` therefore isolates the provider
(`cie` vs the shipped `codegraph` default) under the identical strict rule; no production default
changes and no promotion is claimed from this arm.

Screening (exploratory only; no production promotion until pass/turns evidence is reviewed —
this plan does not authorize a live run):

```sh
node benchmarks/agents/runner.ts --dry-run --suite arch --arms A,S,SB,SG,SX,SI,SC --repetitions 1 --max-attempts 56 --budget-usd 5 --keep-raw --model example/model
```

That prints `8 tasks x 7 arms = 56 cells, one run per cell` (the earlier six-arm screen without
`SC` prints 48 cells, the five-arm screen without `SI` prints 40). The live form drops `--dry-run` and
needs the owner's approval env var, attempt cap and budget (parent-owned; not launched here).

### Tool guidance and rewrite surface (`QB`, `TG`, `CFB`, `CFQ`, `CFTG`)

The product package surface (`S` and derived comparison/gate arms) now selects `rewrite` alongside
`search`, so rewrite preview/apply is available and measured. `TOOL_GUIDANCE_MATRIX_ARMS` adds
bench-only guidance arms on the workflow suite only: `QB` (search-only + strict rule), `TG`
(search-only + general Context Engine routing guidance), `CFB` (all gates + strict rule), `CFQ`
(all gates + search-only), and `CFTG` (all gates + search-only + general routing guidance).
`benchmarks/agents/extensions/tool-routing.ts` emits one compact `tool_routing_guidance` section
only while `search` is selected; it is general (not project-specific) and maps exploration to
Context Engine search/read, implementation to edit/rewrite, verification to focused/full test
commands, and Bash to builds/tests/git/scripts. Default suites and recorded arm lists are
unchanged.

### Benchmark-only codemode guidance (`SCG`, `COG`)

`CODEMODE_GUIDANCE_ARMS` is a separate bench-only list, selectable on `workflow` and `tooling`
only; `CN`/`CO` pins and every default plan stay unchanged. `SCG` is arm `S`'s exact surface plus
`benchmarks/agents/extensions/codemode-guidance.ts`; `COG` is arm `CO` (native
`codemode.mode: "only"` via `agentSettings`) plus the same extension. The extension emits one
compact fixed `codemode_guidance` section only while `codemode` is selected (otherwise it removes
only its own key): parallel independent reads/searches via `Promise.allSettled` over
`tools.read`/`tools.search` returning only needed fields/ranges, filtering before return, one
dependent search→read→edit chain only when one objective, and a direct call for one simple
operation. It never forces codemode and carries no product promotion until observed benefit.

### Context Engine gate matrix (`GPB`, `GPC`, `GSA`, `GCR`, `GFL`, `GRA`, `GTI`, `GVC`, `GSI`, `CPR`, `CTE`, `CCE`)

`CONTEXT_GATE_MATRIX_ARMS` is a separate bench-only list selectable on `workflow`, never
appended to recorded default plans. Each single-gate arm is stock arm `S` (HEAD shipped defaults)
plus exactly one default-off gate: `GPB` plannerBudgets, `GPC` projectContext, `GSA`
staticAnalysis, `GCR` contextReuse, `GFL` fieldedLexical, `GRA` repositoryActivity (also selects
`activity_search`/`activity_get`), `GTI` testIntelligence, `GVC` verificationContext, `GSI`
semanticIntelligence. Selected combinations: `CPR` (contextReuse+fieldedLexical), `CTE`
(testIntelligence+verificationContext+semanticIntelligence), `CCE`
(plannerBudgets+projectContext+staticAnalysis+contextReuse+fieldedLexical); existing `CE` and
`CF` remain the three-gate prompt/static combo and the all-nine full combo. `memoryContext` and
`handoffContext` are explicitly false in every matrix layer (no runner seam), and all
non-listed gates keep stock defaults.

### Context Engine comparison (`S0`, `S`, `CE`, `CF`)

`CONTEXT_ENGINE_ARMS` (`S0`, `CE`, `CF`) is a separate list, never appended to any recorded arm
list; `S` is the existing stock arm reused unmodified. `S0`, `S` and `CE` share arm `S`'s exact
tool surface, `bash`-replacement integration and quiet-tools `cellEnv`; `CF` keeps that surface
and adds the experimental `activity_search`/`activity_get` to its `tools`/`backendTools` (the
package registers them at `session_start` only while `features.repositoryActivity` is on, so
the allowlist entry is what selects them; the runner's declared-tools guard fails the cell
closed if the host does not declare them). No structured issue/PR provider is injected, so CF
activity answers from local git history only — no network, no extra credentials. `S0` writes the same empty layer `{}` as
`S` but resolves `extensions/index.ts` from an explicit baseline checkout at
`4f48aec221d2df4c568a6f599248420064c87cd918bdeba81a072d2bf333c39b` passed with
`--baseline-package-root`: a missing root, a root without `extensions/index.ts`, or a git root at
any other commit fails closed (a dry run without the flag only warns and names the blocker).
HEAD is never substituted silently, and no checkout is created or modified by the runner; bench
harness extensions (the ownership recorder) still resolve from the runner's own tree, and the
ownership check expects the baseline entry point for `S0`. `CE` writes exactly
`{features:{plannerBudgets:true,projectContext:true,staticAnalysis:true,memoryContext:false,handoffContext:false}}`
into its isolated layer: memory stays off because the runner injects no host memory client, and
handoff stays off because the runner has no seam to inject a host handoff bundle (on without a
bundle would deliver nothing while claiming the gate). `CF` writes CE's layer plus
`contextReuse:true`, `fieldedLexical:true`, `repositoryActivity:true`,
`testIntelligence:true`, `verificationContext:true` and `semanticIntelligence:true`
(eleven keys) for the post-CE promotion screen, with memory/handoff off for the same
reasons. The three newest gates are bench-layer-only here: they add bounded labels/
hints to search results and capture existing Bash results in-session — no test or
verification execution, no new tool, no server — and every other arm's layer is
byte-identical to its recorded form. `--approve-workspaces` passes the host's
`--approve` trust grant to every arm in the plan, aligning trust across the four arms without
changing any arm definition; CE's configured-lint execution additionally needs a detected `lint`
script in the fixture (present in the pinned Express/Hono clones, absent in the committed
`autotest-tdd` fixture, where only captured-bash static diagnostics run). Every cell records
`packageSource`, `packageRoot` and `configHash`, and the aggregate carries an `armManifest`
(package path/commit, config layer + hash, deviation note, effective trust) per planned arm.
The paired report's per-arm `adoption` summary adds search calls (by resolved mode from result
details/header, by explicit `mode`/`command` argument, multi-intent), search share of discovery
calls (named discovery tools plus discovery-first-token bash), `activitySearchCalls`/
`activityGetCalls` summed from `toolCallsByName` (CF activity use; not folded into the
search-discovery denominator), turns, input/output/cacheRead/cacheWrite tokens, cost, verified
passes and pre-mutation spend; retries are never invented (the runner has no retry). There are
no dedicated reuse/sufficiency counters in this harness and no read-reuse marker is invented:
CF's `contextReuse` effect reads indirectly through turns/tokens/`toolCallsByName`/
`searchAdoption`/`filesRead`/read counts. Screening plan (exploratory; a live run needs the
owner's approval, model credentials, a baseline checkout and a cap — see
`benchmarks/reports/context-live-plan.md`):

```sh
node benchmarks/agents/runner.ts --dry-run --suite workflow --arms S0,S,CE,CF \
  --baseline-package-root <checkout at 4f48aec> --approve-workspaces --keep-raw \
  --model example/model --repetitions 1 --max-attempts 16 --budget-usd 0.25
```

That prints `4 tasks x 4 arms = 16 cells, one run per cell`. Production defaults are unchanged:
no arm here alters `lib/` or `contracts/` behaviour, and every default suite plan keeps its
recorded cell count.

### New mechanism arms (`U`, `F`, `W`, `UW`, `N`, `I`, `DS`, `EX`, `G`, `AR`, `V`)

`SEARCH_WORKFLOW_ARMS` is a separate list, never appended to `ARMS`, `PROMPT_ARMS`,
`REPLACEMENT_ARMS` or `K_ARMS`. It is selectable on `arch`, `repos` and `hard` with `--arms`.

| Arm | Mechanism | Extensions | Tools / env |
|---|---|---|---|
| `U` | Unified `search` tool | `extensions/index.ts`, `benchmarks/agents/extensions/unified-search.ts` | `read, write, edit, bash, codemode, search` (no `grep`/`find`/`ls`/`explore`); `backendTools: ["search"]` |
| `F` | Same-name `find` alias backed by the structural/explore pipeline | `extensions/index.ts`, `benchmarks/agents/extensions/alias-find.ts` (+ ownership recorder) | arm A's native names; arm R's replacement mode for `read`/`grep`/`edit`/`bash` and the same quiet-tools `cellEnv`; `backendTools: ["find"]` |
| `W` | Arm C plus workflow playbook | `extensions/index.ts`, `benchmarks/agents/extensions/workflow-playbook.ts` | arm C's tools and features; `PI_BENCH_WORKFLOW=explore` |
| `UW` | Arm U plus workflow playbook | `extensions/index.ts`, `benchmarks/agents/extensions/unified-search.ts`, `benchmarks/agents/extensions/workflow-playbook.ts` | arm U's tools and features; `PI_BENCH_WORKFLOW=unified` |
| `N` | Arm U plus drift nudge (no prompt file) | `extensions/index.ts`, `benchmarks/agents/extensions/unified-search.ts`, `benchmarks/agents/extensions/drift-nudge.ts` | arm U's tools and features; no env |
| `I` | Bare native Pi plus transparent discovery interception | `benchmarks/agents/extensions/intercept-discovery.ts` | arm A's native tools and features; `backendTools: []`; no env |
| `DS` | Arm U plus search listed first and tool-local bash/search metadata | `extensions/index.ts`, `benchmarks/agents/extensions/unified-search.ts`, `benchmarks/agents/extensions/deepseek-controls.ts` | arm U's tools and features; no prompt file, no custom section, no env |
| `EX` | Arm U plus one conditional worked-example section for `search` modes | `extensions/index.ts`, `benchmarks/agents/extensions/unified-search.ts`, `benchmarks/agents/extensions/mode-examples.ts` | arm U's tools and features; no prompt file, no env |
| `G` | Arm U plus a session-level cross-tool context guard | `extensions/index.ts`, `benchmarks/agents/extensions/unified-search.ts`, `benchmarks/agents/extensions/context-guard.ts` | arm U's tools and features; no prompt file, no env |
| `AR` | Arm U's surface with no mode selector: routing by argument shape/intent plus edit-ready snippets | `extensions/index.ts`, `benchmarks/agents/extensions/unified-search-routing.ts` | arm U's tools and features; no `unified-search.ts` (both register `search`), no env |
| `V` | Arm U plus tool-local workflow-contract guidelines | `extensions/index.ts`, `benchmarks/agents/extensions/unified-search.ts`, `benchmarks/agents/extensions/workflow-contract.ts` | arm U's tools and features; no prompt file, no env |

**Unified `search` (`U`)** registers one tool with `mode`: `auto` (the default when `mode` is
omitted), `text` (literal/regex content, grep-like), `path` (find/ls), `symbol`, `callers`,
`impact`, `flow` and `related`. The declaration leads with the relational triggers; `auto` routes
callers/impact/flow/related questions and identifiers to structural modes and literal/regex/glob
shapes to text/path. `text` and `path` delegate to the host's grep/find/ls definitions; structural
modes reuse this package's CodeGraph/ripgrep providers and `retrieveExploration` (the same provider
composition `explore` uses), with `related` merging definition, references, callers, tests and
imports into one answer. When the structural provider is unavailable or cannot answer, the tool
falls back to text or path matching and says so.

**Alias `find` (`F`)** keeps the native tool name. Glob/path patterns use native path matching;
symbols, identifiers and questions go through the same structural/explore pipeline; an empty or
unavailable structural answer falls back to a path glob derived from the pattern's term.

**Workflow playbook (`W`, `UW`)** injects exactly one stable section (`bench_workflow`) in
`before_agent_start` from the compact `benchmarks/agents/prompts/explore.md` or `unified.md`
(tool-vs-tool negative rule, relational routing and a final-answer verification rule), selected by
`PI_BENCH_WORKFLOW`. With the env unset (or unknown) the host event is untouched; the injected text
is identical every turn and no forced prompt is returned. Prompt files are English bench artifacts.

**Drift nudge (`N`)** leaves the system prompt untouched and never registers a prompt section. When
`tool_result` shows two discovery-class calls (shell `grep`/`rg`/`cat`/`find`/`sed`/`awk`, or
`grep`/`find`/`ls`/`read`) without any `search` call, it injects one short reminder into the
conversation with `pi.sendMessage` (`deliverAs: "steer"`). It fires at most once per drift episode
and a `search` call resets the episode.

**Transparent interception (`I`)** loads only `benchmarks/agents/extensions/intercept-discovery.ts`
on arm A's bare native surface: no new tool, no prompt section, no replacement registration. Its
single `tool_result` handler fires only for simple discovery calls — the native `grep`, `find` and
`ls` tools, or one simple shell command whose first word is `grep`/`rg`/`find`/`cat`/`sed`/`ls`
(compound pipelines, builds, tests and git stay untouched). It extracts at most two identifier
candidates from the arguments and matched lines, runs this package's structural retrieval for
definition/callers/tests under a 2 s hard timeout (`PI_BENCH_INTERCEPT_SYMBOLS` and
`PI_BENCH_INTERCEPT_TIMEOUT_MS` override the candidate cap and timeout), and appends one compact delimited
`[structural context for <symbol>] ... [end structural context]` block (at most 1200 bytes) after
the host's bytes. The original content blocks, details, error flag and structured content are
preserved; no identifier, unavailable retrieval, failure or timeout leaves the host result
byte-identical and never turns into a tool error. The measured arm sets one candidate and an 8 s
timeout and prepares its CodeGraph index (`requiresCodegraphIndex`), so a block can actually be
delivered; production defaults remain two candidates and 2 s. The paid A-vs-I result is recorded in
`benchmarks/reports/native-interception-arch.md`.

**DeepSeek controls (`DS`)** loads arm U's exact tools, features and extensions plus
`benchmarks/agents/extensions/deepseek-controls.ts`, with no prompt file and no custom section. In
`before_agent_start` it mutates the host's mutable `systemPromptOptions`: it moves `search` first in
`selectedTools`, sets the bash tool-local snippet and guideline to the redirect text (builds, tests,
git and running programs; never shell `grep`/`find`/`ls`/`cat`/`sed`/`awk` for discovery — use
`search`), preserving the host's existing bash guideline, and writes the unified `search` snippet and
guidelines naming `search`, its modes and related context. It never returns `systemPrompt` or adds a
section, and repeated turns write byte-identical metadata.

**Mode examples (`EX`)** loads arm U's exact tools, features and extensions plus
`benchmarks/agents/extensions/mode-examples.ts`, with no prompt file and no env. In
`before_agent_start` it writes one section (`search_mode_examples`) through the host's mutable
`systemPromptOptions.sections` only while `selectedTools` includes `search`; otherwise it removes
only its own key so unrelated events stay untouched. The section carries six short worked call/result
examples (one each for `callers`, `impact`, `flow`, `related`, `symbol` and `text`) plus two rules
(one call instead of splitting a relational question into shell greps; `text` only for literal or
regex patterns, and verify the answer matches the requested output such as complete set and sorted
paths). It fits in 900 UTF-8 bytes, registers no tool and changes no schema, returns no forced
prompt, and writes byte-identical text on every turn.

**Context guard (`G`)** loads arm U's exact tools, features and extensions plus
`benchmarks/agents/extensions/context-guard.ts`, with no prompt file and no env. It registers a
same-name `read` wrapper that delegates every non-elided call to the host's own read definition
(content, details, structured content and errors unchanged) and one `tool_result` observer for
`search`, `edit`, `write` and simple `bash` (`cat`, `sed`, redirections and common file writes). Per
session it records absolute path -> content version (sha256 of current bytes) and the 1-indexed line
ranges delivered by each tool. A read whose file version is unchanged and whose requested range is
fully covered returns a compact `read: <path>:<start>-<end> is already in this session's context
(unchanged since <tool>; version <hash8>); request a different range to see bytes again.` stub with
host-compatible `content` and `structuredContent`; partial, uncovered, truncated, edit/write/bash
mutated or changed-on-disk ranges return fresh host bytes. There is no schema change: requesting a
different range shows fresh content. The observer returns `undefined` (never edits a result) and
neither the system prompt nor any message is touched.

**No-mode routing (`AR`)** loads `extensions/index.ts` plus
`benchmarks/agents/extensions/unified-search-routing.ts` only. It registers one `search` tool whose
schema drops `mode` entirely (`query`, `pattern`, `path`, `scope`, `glob`, `ignoreCase`, `literal`,
`limit`): a literal/regex `pattern` routes to text, a path/glob-like `pattern` or `query` routes to
path, and a `query` routes to symbol/callers/impact/flow/related from its intent and explicit
relational phrases, falling back to text or path when structural retrieval is unavailable. Its
description states that verified source snippets are current bytes usable directly to edit without a
separate `read` when they cover the change, and that line-budget truncation is marked. Only AR
passes an AR-local `snippetMaxLines: 80` retrieval budget override; the shared global default stays
40 lines and arms U/F/I are unchanged.

**Workflow contract (`V`)** loads arm U's exact tools, features and extensions plus
`benchmarks/agents/extensions/workflow-contract.ts`. In `before_agent_start` it mutates only
`systemPromptOptions.toolGuidelines`: when `edit` is active it appends a minimal-exact-change plus
focused-verification rule; when `bash` is active it appends focused-tests-while-iterating with one
full suite at the end; and when `read` (or `search` when `read` is absent) is active it appends the
no-re-read rule for content already covered by a verified snippet or read. It preserves existing
host guidelines, never duplicates them, writes byte-identical text every turn, adds no section,
`systemPrompt`, message or schema change, and stays under 500 UTF-8 bytes total.

Every arm — A-D, P, R and K0-K3 — passes the same base tool list plus `codemode`:
`read`, `write`, `edit`, `bash`, `find`, `grep`, `ls`, `codemode`. `codemode` is a standard
harness tool (built in, with `defaultActive: false`), so declaring it in every arm keeps the
comparison on the same tool surface and gives the baseline the same capabilities as the treatment.
`--tools` replaces Pi's default selection, and naming `codemode` enables it explicitly.

**Arm C lists `explore` first on purpose.** Its `tools` array is `explore,read,write,...,codemode`
while every other arm keeps the recorded native-first order (D and the K arms still list `explore`
after `codemode`; P keeps the order it was recorded with). The rewritten `explore` declaration now
names its triggers and a worked example; listing it first tests whether the first-listed position
also moves adoption, separately from the text change, and it is the only tool-order difference in
the suite. Arms A, B, D, P, R and K0-K3 are unchanged.

Arm B needs a Pi extension that wraps the installed `codegraph` CLI and registers those three
tool names. The benchmark's own one lives in this repository as
`benchmarks/agents/extensions/codegraph-tools.ts`; nothing is installed, downloaded or vendored.
The runner refuses to start arm B until `PI_PILOT_CODEGRAPH_EXTENSION=<path to that extension>` is
set.

### The replacement arm (R)

`REPLACEMENT_ARMS` is a second list, never appended to `ARMS`: the gate screen keeps its four arms
and its recorded numbers. Its one arm runs this package's **same-name surface**.

| Arm | Configuration | Extensions | Extra tools |
|---|---|---|---|
| R | A plus `integration.mode: "replacement"` with `replaceTools: ["grep", "read", "edit"]` | `extensions/index.ts` plus the benchmark's `benchmarks/agents/extensions/tool-owner.ts` recorder | none: the names are the host's own |

Its `--tools` value is byte-identical to arm A's, so **only the arm id and label tell the two
cells apart** in a report; grouping arms by their tool list would merge the baseline with the
treatment. It is planned by the `repos` suite and selected with `--arms R`:

```bash
node benchmarks/agents/runner.ts --dry-run --suite repos --arms R --model example/model
```

Two facts decide whether its cells measure anything:

- **Registration is decided at load from the host's environment.** The pre-registration gate
  (`lib/pi/compat/replacement-gate.ts`) registers nothing when a launcher marker is set and its own
  switch is not `0`, which is exactly the environment a session that already loaded another
  same-name registrar runs in. The arm therefore states a `cellEnv` and the runner merges it over
  its own environment for that arm's cells only; every other arm inherits the runner environment
  unchanged. Without it the arm would silently run as its native baseline while being recorded
  under its own id, which is the defect it exists to remove.
- **Which implementation answered is recorded, not assumed.** The replacement keeps the host's names,
  so `--tools` and the declared-tool guard cannot tell it from the host's own tool, and the session
  event stream cannot either: `toolsAdded` carries a tool's name, description and parameters
  (`toToolDeclaration`) and no RPC command lists the registry. The one record that does carry an
  owner is `getAllTools()`, where each entry names the resource path that registered it
  (`builtin:<name>` for the host's own tools, the extension's entry point for a replacement). The
  recorder writes exactly that list, once, at `before_agent_start` — after every extension has
  registered and before the model can answer. It registers no tool and returns `undefined` from its
  only handler, so the cell's behaviour is the host's, and it is loaded **only** for an arm that
  claims a replacement, so the native baseline stays bare Pi.

Every cell record therefore carries `ownership` with one state per replaced name:

| State | Meaning |
|---|---|
| `replacement` | this package's entry point owns the name in that cell |
| `native` | the host's own `builtin:<name>` answered: the arm measured its own baseline |
| `unknown` | nothing decided it: no record, no entry, a malformed record, or a different owner |

The zero state is all `unknown`, so a cell with no recorder says so instead of claiming a result.
`assessOwnership` (`benchmarks/agents/ownership.ts`) turns that into a verdict: an arm that claims a
name and did not get it pushes one failure line per unmet claim and the cell's outcome becomes
`error`, never `verified-pass`. Observed on the pinned host (offline faux provider, three runs):
`replacement` mode with the gate switch reports `read`/`grep`/`edit` at
`extensions/index.ts`; the same configuration with a launcher marker and no switch reports
`builtin:read`, `builtin:edit`, `builtin:grep`; default `augmented` mode reports the same three
builtins.

### The auto-test arm (AT)

The `AUTOTEST_ARMS` list holds arm `AT`, never appended to any recorded arm list. It keeps arm `R`'s
exact product surface (same-name replacement for `grep`/`read`/`edit`/`bash`, native `write` and
`codemode`, the quiet-tools `cellEnv`) and adds only `features.autoTest: true` in its written
configuration layer. The runner passes the host's documented `--approve` flag for that arm's cells
so the bench workspace is trusted in the product's own trust model; no production hook or test
backdoor is used. The `autotest` suite plans it beside `A` and `R`; `--arms AT` also selects it on
`arch`, `repos` and `hard`.

The T12 policy arms keep arm AT's exact surface (replacement integration, quiet-tools `cellEnv`,
`--approve` trust grant, `features.autoTest: true`) and add only one `autotest` configuration
fragment in their own layer. They live in `AUTOTEST_POLICY_ARMS`, are selectable through
`SEARCH_WORKFLOW_ARMS` and the suite lists, and never change `R` or `A`'s written layer:

| Arm | Label | Written `autotest` fragment | Purpose |
|---|---|---|---|
| `ATG` | `replacement-autotest-guidance` | `{ noRerunGuidance: true }` | asks the model not to re-run tests the hook reported |
| `ATD` | `replacement-autotest-direct` | `{ scope: "direct" }` | direct tests only instead of transitive closure |
| `ATC` | `replacement-autotest-code-trigger` | `{ trigger: "code-and-tests-only" }` | skips the hook on docs/config/non-code edits |

What this deliberately does **not** do: the recorder is loaded only by a claiming arm, so arms A,
B, C, D and P record `unknown` for these names. That is the honest value — nothing in their stream
decides it and they claim nothing — and their cells never fail on it. Comparing `sourceInfo.path`
with the package entry point also means a package installed through a path that the host reports
differently (a symlinked root, for example) reads `unknown` and fails loudly rather than passing.

`--tools` is an allowlist over tools that are already registered. On Pi 1.8.0 a name that no loaded
extension registers is dropped silently: the host exits 0, prints no warning, and simply never
declares that tool to the model. A model that still asks for it receives a `Tool <name> not found`
error result, but the stream reports it as a tool execution, so the arm would appear to make a
backend call that never happened. The runner therefore reads the tool set the host declares in its
leading system message and, when an arm's declared tool is missing, records the cell as `error`
and aborts it (see [Real-host validation](#real-host-validation)). An extension is only
useful once the host actually declares its tools; the environment variable alone is not proof.

### Arm B's extension

`benchmarks/agents/extensions/codegraph-tools.ts` is a thin pass-through, so arm B measures a
conventional CodeGraph tool surface and not this package's `explore` pipeline: it imports nothing
from `lib/`, does no ranking and no source verification, and returns the CLI's own text.

| Tool | CLI invocation (cwd = session workspace) |
|---|---|
| `codegraph_query` | `codegraph query <term> -p <cwd> [-l <limit>]` |
| `codegraph_callers` | `codegraph callers <symbol> -p <cwd> [-l <limit>]` |
| `codegraph_impact` | `codegraph impact <symbol> -p <cwd> [-d <depth>]` |

- Runs `codegraph` from `PATH` with an argument array (never a shell string), the session workspace
  as `cwd`, and a minimal environment (`PATH`, `HOME`, `TMPDIR`, `TMP`, `LANG`, `LC_ALL`) plus
  `NO_COLOR=1` and `DO_NOT_TRACK=1`, so a call makes no network request.
- Returns the CLI's own text: stdout, and a `[codegraph stderr]` block when the CLI warned (for
  example about a file that changed on disk after indexing). Plain text, not JSON: the baseline is
  the human-readable CLI, and nothing here parses the payloads `lib/providers/codegraph.ts` relies on.
- Bounded: a search term or symbol is at most 200 characters, `-l` at most 1000, `-d` at most 10,
  output at most 8 KiB (cut with `[codegraph output truncated]`), and one call is stopped with
  `SIGKILL` after 5 s.
- It never initializes, syncs or writes the project. Without an index the CLI exits 1 with
  `✗ CodeGraph not initialized in <dir>`, and the tool answers with that explanation plus the
  `codegraph init` command the model could run itself — the arm measures that decision instead of
  hiding it, and a missing binary or a timeout is an error result instead.
- Observed shape with CLI 1.6.5 on the fixture: `Search Results for "estimateCost":` (query),
  `Callers of "estimateCost" (4):` (callers), `Impact of changing "estimateCost" — 5 affected
  symbols:` (impact), each hit carrying `path:line`. Warm query ~100 ms; `init` on the 13-file
  fixture ~0.5 s.
- No daemon or lock: `init`, `query`, `callers` and `impact` in a temp copy left only
  `codegraph.db*` and `.codegraph/.gitignore` behind, as ADR-0005 records for the CLI transport.
  Nothing reads or stops any other `.codegraph` directory.
- The tools never index anything themselves; the runner prepares the cell's index before the host
  starts (see [Index preparation](#index-preparation-for-arm-b)).

### Index preparation for arm B

Arms C and D index lazily inside the session (`explore` runs one bounded `codegraph init`, ADR-0007),
so that time is already part of their cell. Arm B's tools do not, so before the runner starts the
host for an arm B cell it builds the index in that cell's own worktree:

| Aspect | Value |
|---|---|
| Command | `codegraph init -y .` — argument array, no shell, `cwd` = the cell worktree |
| Bound | 120 s hard timeout, stdin closed, output capped |
| Environment | `PATH` inherited; `HOME` and `TMPDIR` point at a fresh temp directory removed afterwards; `DO_NOT_TRACK=1`, `NO_COLOR=1`, `LC_ALL=C` |
| Recorded | `indexPrepMs` (its own field) and added to `wallTimeMs` |
| Failure | the cell is `error` with the reason (exit code, missing binary, timeout, or no `.codegraph` afterwards); the host is never started and there is no retry |
| Other arms | A, C and D run no preparation and report `indexPrepMs: 0` |

Only the arm whose `externalProvider` supplies its tools (arm B) is prepared, and the worktree is a
`mkdtemp` copy that passed `assertTempPath`, so the committed fixture and any other project's
`.codegraph` are never indexed. The preparation is an injected dependency of the runner, so the unit
tests need no CLI at all.

## The non-code suite (B03a)

`corpus/non-code/` is the live half of [BENCHMARKS §10.2](../../docs/BENCHMARKS.md#102-live-layer-paired-pilot-separate-approval):
twelve tasks on `benchmarks/fixtures/non-code-repo`, two in each task class the section names.

### The four K policies

`K_ARMS` in `arms.ts` declares them, separately from `ARMS`; appending them to the gate arms would
silently double the 16-task screen to 128 cells. All four are `explore` plus native Pi; the policy
is data on the arm (`contentPolicy`), never prose.

| Arm | Policy | Selector | Applied by | Measurable today |
|---|---|---|---|---|
| K0 | current `explore`, code only | `code` | `feature-flag` (`features.knowledgeRetrieval` off) | yes |
| K1 | explicit selection, default `code`, overrides allowed | `code` | `tool-default` (flag on publishes the selector) | yes |
| K2 | adaptive default `auto` | `auto` | `config-key` (`explore.defaultContent: auto`) | yes |
| K3 | `all` eligible kinds by default | `all` | `config-key` (`explore.defaultContent: all`) | yes |

`content` is still a **tool-call argument**: an arm sets the default an omitted selector resolves to
(`explore.defaultContent`, shipped as `code`), and a call that passes its own selector still wins —
that is the product's rule, so the arms measure "the policy a user gets by configuring it", not
"every call obeys". Before that key existed the default was compiled into
`lib/intelligence/retrieval/routing.ts`, so K2 and K3 had no cells; they do now, and no arm is
refused.

Because the four arms are 48 cells together and a recorded cap bounds a run, the runner takes
`--arms K2,K3` to plan a subset: an arm id the suite does not register is refused by name rather than
skipped, so a typo cannot silently measure a different set of policies.

### Corpus, answers and probes

| Class | Tasks | Deliverable |
|---|---|---|
| documentation-dependent | `nc-docs-grace-window`, `nc-docs-gateway-retry-ceiling` | answer file |
| configuration-dependent | `nc-config-worker-concurrency`, `nc-config-parse-max-bytes` | answer file |
| code-only implementation | `nc-code-drain-bound`, `nc-code-refresh-extension` | source edit |
| mixed contract plus code | `nc-mixed-backoff-ceiling`, `nc-mixed-queue-depth` | answer file |
| conflicting evidence | `nc-conflict-retry-attempts`, `nc-conflict-drain-bound` | answer file, both values, no resolution |
| non-English question | `nc-multilingual-response-limit` (es), `nc-multilingual-session-ttl` (ja) | answer file |

Every answer task writes one schema, so §10.2's required-document and required-setting recall and
its incorrect-constraint check are read from the answer instead of from prose:

```json
{
  "documents": ["<every documentation file that states the answer, sorted>"],
  "settings": ["<every configuration key path that sets it, sorted>"],
  "constraints": { "<the exact value the prompt asks for>": 0 }
}
```

`documents` and `settings` are copied into the cell result as `evidence`, which is what a report
scores; `constraints` is compared field by field, so a misread constraint is a failed key. The two
implementation tasks write no answer file — their probe imports the module and calls it — so their
cells record no evidence and their class contributes no recall figure.

Probes live in `corpus/non-code/probes/`, gold in `corpus/non-code/gold/` (`answers/` for the ten
answer tasks, `solutions.ts` for the two patches, `anchors.ts` binding each gold value to the
fixture bytes). Gold is test-only: the runner copies `fixtures/non-code-repo` and never reads it.
`verifyNonCodeTask` protects the **whole fixture** — a cell may write `answer.json`, and an
implementation task may write exactly the file its `editable` entry names — so an edited document
cannot make an answer true that the fixture does not support, and an added file cannot smuggle
provenance in.

The non-code fixture is the one the offline half of B03a measures, extended by two files for this
pilot: `docs/draining.md` and `config/draining.yaml`, a documentation/config disagreement that
`nc-conflict-drain-bound` must report without resolving.

## Corpus

`corpus/tasks.ts` holds exactly eight tasks on the synthetic fixture
`fixtures/agents-repo` (a small TypeScript project with a four-commit scripted history). Each task
has a fixed prompt, a turn limit, a wall-clock limit and an independent verifier.

| Task | Class | Deliverable | Verifier (`corpus/probes`) |
|---|---|---|---|
| `structural-edit` | structural edit | add a `dryRun` option to `dispatchStages` | calls the public function: dry run plans without executing, old behaviour unchanged |
| `caller-impact` | caller impact | `answer.json` with the exact caller and test sets | exact sets; a comment-only mention is a wrong answer |
| `literal` | literal/config string | `answer.json` with file, protocol literal and sibling header | exact values, checked against the worktree bytes |
| `unindexed` | unindexed file | `answer.json` with the generated event name and file | exact pair; the file is excluded from the structural index |
| `no-result` | no-result question | `answer.json` `{"found": false}` | deep equality, so a fabricated location fails |
| `test-failure` | test-failure diagnosis | fix the source, `answer.json` with the file and failing test name | runs the shipped suite in the worktree, plus the diagnosis |
| `git-history` | git history | `answer.json` with the commit subject | exact subject, and the subject must exist in `git log` |
| `multi-file-refactor` | multi-file refactor | rename `estimateCost` and update every caller | old name gone, new name in exactly the expected files, behaviour unchanged |

A verifier never reads the agent's prose. It copies its probe into `.pilot-verify/` inside the
resulting worktree, runs it with `node --test`, and compares the task's protected fixture paths
(`tests/`, `src/`, `config/`) byte for byte against the committed fixture, so a rewritten test
cannot turn a failure into a pass. The probe directory is removed afterwards.

`tests/unit/benchmarks/agents/verify.test.ts` proves every verifier three times: it accepts a
known-good worktree, rejects the untouched worktree and rejects a deliberately wrong one
(`corpus/solutions.ts` holds those worktrees as test data only).

## What the runner collects

Per cell (`cells/<task>-arm-<arm>.json`) and in `aggregate.json`, following §12:

- `turns`, `directToolCalls`, `nestedToolCalls` (a tool call made by another tool carries
  `parentToolCallId`), `backendCalls` (calls to the arm's retrieval tools), `commandExecutions`
  (`bash` calls), `toolCallsByName`;
- `argumentCounts`: what the calls asked for, not only which tool was called. `reads` counts the
  calls that passed the batched read form and the ranges across them; `files` counts the calls that
  passed the multi-file edit form and the files across them; `selectors` counts, per name, the calls
  that passed `section`, `key`, `symbol`, `pattern` or `glob`; `commandTokens` counts the first token
  of every `bash` command, so `cat`, `sed`, `grep` and `python` habits are counted rather than
  guessed. All five selector keys and all four groups are present even when zero, so a missing
  object never has to be read as "not measured". `filesRead` keeps its own meaning: the single `path`
  argument, deduplicated and sorted, and nothing else;
- `timeToFirstEditMs` (prompt to the first `edit`/`write`), `timeToFirstToolMs` (prompt to the
  first `tool_execution_start`, `undefined` when no tool ran), `wallTimeMs` (prompt accepted through
  `agent_settled`, plus `indexPrepMs`), and `indexPrepMs` itself (the arm B index preparation, 0 for
  every other arm);
- token usage from assistant messages, replaced by `get_session_stats` totals when the host
  reports them (those include nested tool usage): uncached input, output, cache read/write,
  reasoning (a subset of output) and total, plus `usageSource`, `costSource` and `cacheHitRatio`
  (`cacheRead / (input + cacheRead + cacheWrite)` as reported; `undefined` when the denominator is
  zero);
- `preMutation` (only when a mutation first succeeded): what the cell had spent before that
  moment — `timeToFirstSuccessfulMutationMs` (prompt to the successful mutation's end),
  `toolCallsBeforeMutation` (tool calls started before it, failed attempts included),
  `sourceExposureBytes` (model-visible bytes of completed non-error, non-mutation tool results
  shown before it), and `usage`/`usageSource`/`costSource` snapshotted at that call's start, so
  post-mutation activity never enters it. A successful mutation is a non-error `edit`, `write`
  or applied `rewrite` whose result does not report that nothing changed (batch, range, symbol
  and `replace_all` edits are `edit`; a `rewrite` preview lands nothing and never counts). With
  no successful mutation the field is absent rather than filled with whole-run totals, and
  `timeToFirstEditMs` keeps its start-based meaning. Session stats still replace whole-run
  usage only; the snapshot keeps its message-usage values and cost label
  (`provider-billed` / `catalog-estimate` / `unreported`);
- `resultTools`: one entry `{ tool, bytes, hash }` per finalized `tool_execution_end` record, in
  arrival order. `bytes` is the UTF-8 length of the result's model-visible text (its text content
  blocks joined in order) and `hash` is the first 16 lowercase hex characters of that text's
  SHA-256; a tool's total result bytes are the sum of `bytes` over its entries, and repeating
  results are visible as repeated hashes;
- `warmCache`: `false` for the first cell of the run and `true` for every later cell, because the
  provider prompt cache is shared across cells of one run;
- `ownership`: who answered `read`, `grep` and `edit` in this cell (`replacement`, `native` or
  `unknown`), with the recorder described under [The replacement arm](#the-replacement-arm-r). An
  arm that claims a replacement and did not get it records `outcome: "error"` with one failure line
  per unmet claim, so a silent fallback to the baseline can never be read as a result;
- verified outcome, the verifier's exit code, failures and clipped output;
- `partialScore` in `[0, 1]` when the verifier has one: for a task naming editable files, the
  fraction of those files whose per-file byte test passed (so a 3-of-4 edit scores `0.75`); for a
  `gold` file-set task, the gold recall; otherwise the fraction of probe subtests passed. It is
  absent only when the probe reported no test at all, and it never changes the pass/fail verdict;
- `floor`: mirrors the task's `floor` flag (default false) so a known-hard task's cells are reported
  in their own bucket and kept out of the decision denominator;
- run identity: model, provider, thinking (`reasoning`) level, host version, fixture commit,
  prompt, limits, timestamps, and the cell's 0-based `repetition` index;
- T10 test-command instrumentation (optional fields on `metrics`, always present on new cells):
  each `bash` command is classified conservatively by `classifyBenchTestCommand`, reusing the
  product's `classifyBashTestCommand` for direct runners and adding package-script rules
  (`npm test` / `npm run test` full, a package test script with selection arguments filtered,
  `npm run test:*` / compound test lines unknown, non-test and watch/collect-only/build-only lines
  excluded). `testCommandsTotal`, `testCommandsFull`, `testCommandsFiltered` and
  `testCommandsUnknown` count commands; `testCommandTurns` counts assistant turns containing one;
  `testCommandWallMs` is the union of paired `tool_execution_start`→`tool_execution_end` intervals;
  `testCommandsAfterEdit` counts test commands after any earlier edit/write and
  `testCommandsSameTurnAfterEdit` those in the same turn as the edit;
  `repeatedTestCommands` counts extra invocations of an identical normalized test command (with
  `repeatedTestCommandGroups` counting the repeated groups);
- T10 auto-test hook instrumentation (optional `metrics.autoTest`): when
  `<agentDir>/code-intelligence/autotest/autotest.db` exists, the runner opens it read-only
  (bounded `LIMIT` queries, graceful `undefined` on absent/corrupt files) and reports runs by
  derived source (`hook:*` filter → `hook`, `bash:*` or complete unfiltered → `bash`, otherwise
  `unknown`), `completeRuns`/`filteredRuns` and hook-specific variants, `hookRuns`, `recycledTests`
  and `recycledRuns` (parsed from stored detail output `Recycled N PASS`), `widenRuns`/
  `widenReasons` (hook `whole-suite` filter mode or widen reason), `timeoutRuns`/`timeoutReasons`
  and `failureReasons` from `run_details.reason`, `selectedTests`/`executedTests` (results minus
  recycled) and hook variants, and `hookDurationSumMs`/`hookDurationMaxMs` from
  `runs.started_at`/`finished_at` when those columns exist. Summary lines `Transitive tests ...`
  and `Test changed ...` are also detected in tool results/event text and counted in
  `summaries` (`total`, `transitive`, `testChanged`, `passed`, `failed`, `recycledTests`, `refs`).
  Schema limitation: the shipped store has no `source`, `widen` or `timeout` columns, so those
  values are derived as above; an unfiltered incomplete run is counted as `unknown` rather than
  guessed.

Cells also carry per-cell limits enforcement beyond turns and wall clock: an inactivity
(stall) timeout beside them kills a host that produces no RPC record for the configured window
and records the cell as `inactivity-timeout` with the stall named in `errors`. Every record
resets the window. The default is 120 s (`DEFAULT_INACTIVITY_TIMEOUT_MS`); `--inactivity-timeout-ms
<ms>` overrides it and only an explicit `0` disables the guard. An empty, non-integer or
negative value is refused before anything launches.

The T10 aggregates are carried in `report.json` (optional `arms[].testCommands` and
`arms[].autoTest`, plus optional `pairedDifferences` keys `testCommandsTotal`,
`preMutationTimeToFirstSuccessfulMutationMs`, `preMutationToolCalls`,
`preMutationSourceExposureBytes`, `preMutationTokens` and `preMutationCostUsd` (present only when
at least one cell in the pair carries `metrics.preMutation`),
`testCommandsFull`, `testCommandsFiltered`, `testCommandsUnknown`, `testCommandTurns`,
`testCommandWallMs`, `testCommandsAfterEdit`, `testCommandsSameTurnAfterEdit`,
`repeatedTestCommands`, `autoTestHookRuns`, `autoTestRecycledTests`, `autoTestExecutedTests` and
`autoTestHookDurationMs`) and in `aggregate.json.rollup[]` as optional `testCommands`/`autoTest`
objects. Older cells without these fields keep the previous report/rollup shape.

### Raw transcripts (`--keep-raw`)

By default the runner keeps only the derived record. With `--keep-raw`, each cell also writes
`cells/<runId>.raw.jsonl` next to its cell JSON: each RPC record the cell observed, one JSON object
per line in arrival order with the record's fields at the top level plus `atMs` and ISO `at` (when
it occurred) and a paired `durationMs` on tool `tool_execution_start`/`tool_execution_end` records.
Without the flag no `.raw.jsonl` file is created, so runs stay small.

### Labeled usage proxy

Cost is never fabricated. `costSource` says what a number is:

| `costSource` | Meaning |
|---|---|
| `provider-billed` | the provider reported the billed total |
| `catalog-estimate` | Pi derived the total from its model catalog prices |
| `session-total` | the host's session total (may combine both of the above) |
| `unreported` | no usage was reported; `costUsd` is `undefined` and the token counts are zero |

When a run is capped with `--budget-tokens` instead of `--budget-usd`, the aggregate reports
provider-reported token counts as the usage proxy, labeled as such; they are never presented as
billed currency. A dollar cap the provider cannot confirm (`costSource: unreported`) hard-stops
the run after that cell, because the cap could not be enforced.

### Run metadata and the paired report (`report.json`)

`aggregate.json` keeps its existing fields and adds the run metadata (BENCHMARKS §4): `thinking`
(the plan's effort level or `"default"`), `provider` (or `"unknown"` when none was passed), `model`,
`hostVersion`, `packageCommit` (`git rev-parse HEAD`, or `"unknown"` outside a git tree),
`repetitionSeed` (the plan seed, default `20261212`), `counterbalanceRule`
(`"(taskIndex + repetition) % arms.length"`) and `priceTable` (the usage/cost source note: session
stats when reported else assistant message usage; provider-billed or catalog-estimated; no runner
price table is invented). Every cell also carries `warmCache`, `resultTools` and the two new metric
fields above.

The runner also writes `report.json` beside `aggregate.json`, from the pure `buildReport(cells)` in
`report.ts`, and prints one summary line naming each arm's verified count and cost per success plus
the complete/incomplete pair counts. The report shape is:

```json
{
  "schemaVersion": 1,
  "bootstrap": { "prng": "mulberry32", "seed": 20261212, "resamples": 2000, "confidence": 0.95, "cluster": "taskId" },
  "arms": [
    { "armId": "A", "cells": 8, "outcomes": { "verified-pass": 6, "verified-fail": 1, "turn-limit": 1, "wall-clock-limit": 0, "inactivity-timeout": 0, "aborted": 0, "error": 0 },
      "verifiedSuccesses": 6, "totalCostUsd": 0.012, "costPerVerifiedSuccessUsd": 0.002,
      "partialScore": { "cells": 8, "medianAll": 1, "failures": 2, "medianFailures": 0.75 } }
  ],
  "byArmAndTask": [
    { "armId": "A", "taskId": "...", "floor": false, "cells": 3, "outcomes": { "...": "..." },
      "passStats": { "count": 2,
        "turns": { "median": 5, "p95": 7 }, "tokens": { "median": 1200, "p95": 1800 },
        "costUsd": { "median": 0.001, "p95": 0.002 }, "wallTimeMs": { "median": 9000, "p95": 15000 } } }
  ],
  "byArmAndTierFront": [
    { "armId": "A", "key": "large/exploration", "tier": "large", "front": "exploration", "cells": 4,
      "outcomes": { "...": "..." }, "passStats": { "...": "..." } }
  ],
  "floor": [
    { "armId": "A", "taskId": "repo-nest-helpers-importers", "floor": true, "cells": 3,
      "outcomes": { "...": "..." }, "passStats": { "...": "..." } }
  ],
  "pairs": [
    { "armA": "A", "armB": "C", "completePairs": 8, "incompletePairs": 0,
      "outcomes": { "bothPass": 5, "onlyA": 1, "onlyB": 1, "bothNotPass": 1 },
      "mcnemar": { "onlyA": 1, "onlyB": 1, "discordant": 2, "pValue": 1 },
      "pairedDifferences": {
        "passRate": { "mean": -0.0, "median": 0, "ci95": { "lower": -0.25, "upper": 0.25 } },
        "turns": { "mean": -0.5, "median": -1, "ci95": { "lower": -1.5, "upper": 0.5 } },
        "tokens": { "...": "..." }, "costUsd": { "...": "..." }, "wallTimeMs": { "...": "..." }
      },
      "allTasks": { "completePairs": 8, "incompletePairs": 0, "outcomes": { "...": "..." },
        "mcnemar": { "...": "..." }, "pairedDifferences": { "...": "..." } },
      "decision": { "completePairs": 6, "incompletePairs": 0, "outcomes": { "...": "..." },
        "mcnemar": { "...": "..." }, "pairedDifferences": { "...": "..." } } }
  ]
}
```

- **Outcome buckets stay separate** per arm × task and arm × tier/front (`verified-pass`,
  `verified-fail`, `turn-limit`, `wall-clock-limit`, `inactivity-timeout`, `aborted`, `error`); an unclassified task uses
  `unclassified/unclassified`.
- **Pass statistics** use only `verified-pass` cells: median is the middle value (mean of the two
  middle values for an even count) and p95 is nearest-rank (`ceil(0.95 * n)`-th sorted value).
- **Pairs** share `(taskId, repetition)`; a slot present for one arm and not the other is discarded
  and counted in `incompletePairs` for that arm pair. Pair differences are `armB - armA`; positive
  means `armB` is larger. `passRate` differences are over complete pairs (`1` for pass, `0` for
  not-pass).
- **McNemar** is the exact two-sided binomial test on the discordant pairs (`onlyA`, `onlyB`), no
  continuity correction.
- **Bootstrap 95% intervals** resample whole `taskId` clusters with replacement for 2000 draws,
  using `mulberry32` seeded with `seed` (`20261212` by default); 2.5/97.5 percentiles use linear
  interpolation. The same cells therefore always produce the same report.
- **Cost per verified success** is all attempts' cost (failures included) divided by verified
  successes, and `null` when there are zero successes (BENCHMARKS §5).
- **Floor tasks** (`task.floor === true`, carried onto every cell) are reported in the separate
  `floor` bucket. Each arm pair carries its paired verdict twice: `allTasks` over every complete
  pair, and `decision` over non-floor tasks only. The top-level pair fields mirror `allTasks`, and
  the printed summary names both denominators.
- **Partial score** per arm is the median `partialScore` over all cells carrying one (`medianAll`)
  and over failing cells carrying one (`medianFailures`), with their counts; `null` when a group has
  no scored cell. A failing 3-of-4 multi-file edit therefore reads `0.75`, never `0`.

## Guard: no accidental paid run

A live invocation is refused (exit 2, nothing launched) unless **all** of these hold:

1. `PI_CI_PILOT_APPROVED=1` — the owner's approval for this pilot;
2. `--max-attempts <n>` is given, the plan has one run per cell and no retries exist (so the cap
   covers every cell of every repetition: see [Repetitions](#repetitions-a-paired-run-from-one-command));
3. `--budget-usd <x>` or `--budget-tokens <n>` is given;
4. `--model <provider/model>` is passed explicitly — it is never defaulted;
5. arm B's external extension is supplied through `PI_PILOT_CODEGRAPH_EXTENSION`;
6. `--suite`, when given, names a suite in the registry;
7. `--repetitions`, when given, is an integer from `1` to `10`; anything else is refused before a
   plan is printed, because the flag multiplies the paid cells.

Without them only `--dry-run` works: it prints the cells (order rotated per task), the repetition
count, the caps and `estimated attempts`, and exits 0 without starting a process. `--keep-raw` is
an optional live-run flag (default off) that writes the per-cell raw transcript described under
[What the runner collects](#what-the-runner-collects).

During a live run the attempt counter is persisted in `attempts.json` before every cell and the
run hard-stops (exit 3) when the cap or the budget is exhausted. There is no retry: a failed cell
stays a failed cell.

## Repetitions: a paired run from one command

`--repetitions N` plans **N cells per task x arm pair**, each carrying its 0-based index, so
repetition *k* of one arm and repetition *k* of every other arm answer the same task from the same
command. Before this flag existed the three paired repetitions of the last pilot came from running
the whole suite three times, which left the repetition identity out of the record.

| Aspect | Value |
|---|---|
| Cells | `tasks x arms x repetitions`; `agents` at `N = 3` is `16 x 4 x 3 = 192` |
| Plan order | grouped per task: repetition `0` of every arm in rotated order, then repetition `1`, and so on; task `i` repetition `r` starts at arm `(i + r) % arms.length`, so repetitions counterbalance which arm runs first and at `N = 1` the per-task order is unchanged |
| Default | `1`, and a one-repetition plan keeps the same cell ids in the same order as before (asserted per suite in `plan.test.ts`) |
| Cap | `10`; each repetition is a full paid suite, so a larger count is a typo or an accident — at `10` the largest suite is 640 cells |
| Record field | `repetition` on every planned cell (`plan.ts`) and on every `CellResult` (`cells/*.json`, `aggregate.json`) |
| Cell file | `cells/<task>-arm-<arm>-rep-<k>.json` when `N > 1`; `cells/<task>-arm-<arm>.json` unchanged at `N = 1` |
| Aggregate | `cells[]` keep their `repetition`, and `repetitionRollup[]` adds one summed entry per index |

### Reading a paired record

Pair on **three** fields at once: `taskId`, `repetition`, and then the two `armId`s you are
comparing. The cell with `taskId: "<task>", armId: "R", repetition: 2` pairs with the cell
`taskId: "<task>", armId: "<baseline arm>", repetition: 2` — same task, same index, other arm.
That is the only pair: two cells of the same arm and task are repeats of each other, and
`repetition: 0` of one arm is never paired with `repetition: 1` of another. Before pairing,
`aggregate.json.repetitionRollup` reports the per-index totals (cells, verified, failed, turns,
wall time, cost, and the mean over the passing cells), so a repetition that is slower or costlier
overall is visible instead of being averaged away.

### Caps are per run, never per repetition

`--max-attempts` and `--budget-usd`/`--budget-tokens` are totals for the whole invocation: one
attempt counter and one budget across every cell and every repetition. `N = 3` over the `agents`
suite needs `--max-attempts 192`, not `64`, and a smaller cap is refused instead of trimming the
plan. The dry run says so on its caps line:

```text
caps: attempts 192, budget $10 (per run: one cap across every cell and every repetition, never per repetition)
```

## Isolation

The isolated agent directory has no `auth.json`, so provider credentials must come from the
owner's normal provider environment (for example an API key variable). The runner never reads,
copies or prints a credential file.

Each cell gets a fresh copy of `fixtures/agents-repo` under the OS temp directory, with its
scripted git history replayed at fixed identities and dates (so the fixture commit is stable), a
fresh agent directory (`--agent-dir`), and a fresh `pi --mode rpc --no-session` session. Every
temp path passes `assertTempPath` (`../retrieval/fixture.ts`), so nothing outside the OS temp
directory is read or written, no real `~/.pi` directory is touched, no credential file is read,
and no existing `.codegraph` directory is indexed or mutated. The child environment drops
`PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR` so an ambient override cannot redirect the
session. Each arm's flags are written as that agent directory's global configuration layer
(`code-intelligence/config.json`).

An arm B cell carries a `.codegraph` directory created by the runner inside that copy. The CLI gets
its own `HOME` in a temp directory (removed afterwards), so it cannot read or write the user's real
home. Verification is blind to the index in both directions: it compares only the task's named
protected paths (`tests/`, `src/`, `config/`, `codegraph.json`) — which `codegraph init` leaves byte
for byte alone — and the probes read `.ts` files and the git log, so a `.codegraph` database cannot
make a verifier fail or pass wrongly. `tests/unit/benchmarks/agents/verify.test.ts` pins that with an
index whose bytes contain the symbols the probes look for.

## Tests and what they do not cover

```bash
node --test 'tests/unit/benchmarks/agents/**/*.test.ts'
```

The fake RPC child (`tests/unit/benchmarks/agents/support/fake-rpc.ts`) answers `prompt` and
`get_session_stats` with a scripted event stream, so arm wiring, metric extraction, the
budget/attempt guards, the declared-tool guard and the result files are tested with no process, no
network and no credentials. `rpc.ts` framing (LF only, CRLF, partial chunks, ignored diagnostics)
is unit-tested too. Probe files under `corpus/probes` and `corpus/non-code/probes` run under Node's
type stripping and are not part of `tsc --noEmit`.

`suite.test.ts` pins the suite registry (both counts, both headings, the unknown-suite refusal) and
the K policies: their selector data, that a policy no cell can apply aborts instead of launching,
and that a cell records the evidence its answer named. `non-code-corpus.test.ts` pins the twelve
tasks against §10.2's classes and anchors every gold value to fixture bytes;
`non-code-non-vacuity.test.ts` proves each probe rejects an untouched fixture, accepts its
reference, agrees with itself twice and rejects a partial answer, and that no cell worktree can
reach the gold directory or pass after editing a fixture document.

Arm B's extension is unit-tested with a stub `codegraph` earlier on `PATH`
(`tests/unit/benchmarks/agents/extensions/codegraph-tools.test.ts`): the argument vector of each
subcommand, bounded parameters, the truncation marker, the 5 s stop, the unindexed explanation
(which never runs `init`) and the missing-binary result, with no index and no real process tree.

The index preparation is unit-tested the same way (`workspace.test.ts`): the exact argument vector
and cwd, the isolated `HOME` and its removal, a failed exit with its reason, a missing binary, the
timeout and a CLI that reports success without creating `.codegraph`. `runner.test.ts` proves that
only arm B asks for preparation, that its duration is added to the wall time, and that a failed
preparation is an error cell that never launches the host.

```bash
node --test 'tests/integration/benchmarks-agents/**/*.test.ts'
```

## Real-host validation

The integration suite drives the runner's production cell path against the repository's pinned Pi
1.8.0 bundle: `runPilot` with `createLiveDependencies` (real fixture worktree, isolated
`--agent-dir`, real verifier) and the real `spawnRpcChild`. A launcher script installed as `PI_BIN`
adds the scripted provider extension (`tests/integration/benchmarks-agents/support/faux-extension.ts`)
and execs the host; the plan's model is `faux-1` with `--provider faux`. The child environment is
built from scratch instead of inherited: only `PATH` comes from the parent, `HOME`/`TMPDIR` point
into the scratch root, `PI_OFFLINE=1` is set, and no provider key or auth file is present. The faux
provider resolves in-process, so a run cannot reach a paid provider. The live approval variable
`PI_CI_PILOT_APPROVED` is never set: the tests call `runPilot` directly, and the CLI guard itself
stays covered by the unit tests.

What the real host proves:

1. `spawnRpcChild` with the runner's arguments (`--mode rpc`, `--no-session`, `--agent-dir`,
   `--model`, `--provider`, `--thinking`, `--tools`, `-e`) starts Pi 1.8.0; `prompt` answers
   `success: true` with `disposition: "started"`, `agent_settled` arrives, `get_session_stats`
   answers, and the agent directory and worktree are removed afterwards.
2. Metrics are extracted from the real stream: `turns` counts `turn_start`, tool calls are counted
   per name, and the session totals replace the per-message sums. Observed usage fields per
   assistant message: `input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens` and
   `cost { input, output, cacheRead, cacheWrite, total }`. `reasoning` is absent when the provider
   reports no breakdown (the metric stays `undefined`), and `cost.totalFromProvider` is absent for
   a catalog estimate. `get_session_stats` adds `contextUsage` and a `cost`; the runner labels that
   `usageSource: "session-stats"` / `costSource: "session-total"`. The scripted provider's session
   `cost` is a numeric catalog estimate of 0, so `costSource` is never `unreported` when the host
   answers; that branch only appears when no stats response arrives at all.
   A model-issued `tool_execution_start` carries only `toolCallId`, `toolName` and `args`: it has no
   `parentToolCallId`, so `nestedToolCalls` stays 0 unless a tool calls another tool through
   `ctx.executeTool()` (none of the arms do).
3. The limit paths stop a real host mid-run. An abort is sent on the first `turn_start` past
   `maxTurns` (the counted turns can include the turn in progress), and at the wall-clock limit.
   Pi answers `abort` with `success: true`, a running `bash` tool ends with `Command aborted`, and
   the run settles with `agent_settled { aborted: true }` well inside the 5 s escalation window.
   The escalation (SIGKILL when the host ignores the abort) is proven with a deliberately stubborn
   process, because a compliant host never reaches it.
4. One full cell per arm A, C and D verifies on the fixture worktree: the scripted tool calls write
   `answer.json`, the corpus probe passes, and the host declares/no-declares `explore` and `recall`
   exactly as each arm requires (arm A has neither).
5. Arm B's `--tools` behaviour is recorded above; a correctly registering extension keeps arm B a
   measured cell, and a missing one produces an `error` cell instead of a measured one.
6. Arm B's own extension runs against the installed CLI
   (`tests/integration/benchmarks-agents/arm-b-extension.test.ts`): on a scratch copy of the fixture
   indexed with `codegraph init` the host declares all three tools and each scripted call returns
   that CLI's text with real `path:line` hits; an unindexed copy is explained and left untouched;
   oversized output is cut with `[codegraph output truncated]`; a CLI that never answers is stopped
   at the 5 s bound; and the full arm B cell passes the declared-tool guard.
7. Arm B's index preparation runs for real (`arm-b-index-prep.test.ts`): the runner indexes the cell
   worktree with the installed CLI before the host starts, the declared tools answer from that index
   with real `path:line` hits in a verified cell, `indexPrepMs` is greater than zero and no larger
   than the reported wall time, a CLI that fails turns the cell into an `error` without launching the
   host, and arms A, C and D never touch the CLI.
8. The non-code suite runs one cell end to end (`non-code-suite.test.ts`): the real host loads arm
   K0, the scripted model writes the answer, the non-code verifier accepts it on a fresh
   `non-code-repo` copy, the cell records the fixture digest and the evidence the answer named, and
   a K2 or K3 cell aborts before any host is started.

`PI_BENCH_PI_BIN` overrides the host binary the suite uses.

**Still unverified:** a real model or provider (paid), provider-billed cost and reasoning splits, a
provider whose billed cost the host cannot confirm, real latency (time to first edit, wall time,
index preparation on a large repository), CodeGraph CLI versions other than 1.6.5, Pi versions other
than the pinned 1.8.0, and the kill escalation against a real host (which honours the abort).
