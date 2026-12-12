# explore discoverability

Make `explore` the tool the model reaches for on structural questions, then re-measure the same cells.
The measurement that motivates this: 0 `explore` calls in 48 non-code benchmark cells, 0 in a 32-cell
agent-suite diagnostic, and 1 call in the one task whose prompt names the tool — reachable, not
discovered.

## Specs

**S1.** The shipped `explore` surface must state, in the description the model receives, *when* to use
it by contrast with the tools the model already reaches for (`grep`, `read`, `bash`, `find`): a
structural question about imports, callers, callees, reachability or the shape of a module tree.

**S2.** The description must name at least one concrete situation the model can recognise in a task
prompt without being told about `explore` — not "use it for exploration", which restates the name.

**S3.** The description must not grow beyond what a model needs to decide: no restatement of the input
schema, no worked examples, no marketing. The measured overhead budget is small (+6% prompt tokens per
turn was the whole package's cost) and this change must not be the thing that pushes it up materially.

**S4.** The `knowledgeRetrieval` variant keeps its distinct meaning; the trigger sentence in S1 is
shared, so the two surfaces cannot drift into two different stories about when to call the tool.

**S5.** Every existing contract stays: tool name, input schema fields, refusal codes, authorization
path. This changes wording the model reads, nothing it calls.

**S6.** After the change, the same benchmark cells are re-run unchanged and the result is reported as
what it is: if calls appear and turns drop, the discovery hypothesis was right; if calls stay at zero,
the hypothesis is wrong and is recorded against the package, not against the harness.

## Tasks

| ID | Spec | Route | State |
|---|---|---|---|
| T1 | S1-S3 | explore the current surface and its pins, then reword | in progress |
| T2 | S1-S4 | unit test pinning the trigger sentence, and the schema/name unchanged | pending |
| T3 | S5 | run the full unit suite and any contract test that pins the surface | pending |
| T4 | S6 | re-run the repos suite unchanged, compare calls and turns | pending |

## Log

**L1 (owner, verbatim):** "La medición dio negativo y ya sé por qué: el modelo no invoca `explore` solo.
¿Qué ataco ahora?" → chose "Descubrimiento de `explore`": work the description/contract so the model
picks the tool without the prompt naming it, and re-measure the same cells.

**L2 (evidence, this session):** `explore` was declared and callable throughout (`arms-real-host.test.ts`
3/3) and was invoked **0 times** in 48 non-code cells plus 32 agent-suite cells; adding a task variant
whose prompt names the tool produced exactly 1 call. Discoverability, not reachability.

**L3 (evidence):** the package's total per-turn overhead is +60 prompt and +345 cache-read tokens
(+6%/+9%), so a wording change is affordable and cannot excuse a large addition.

**L4 (measured, one repetition, 16 cells, 13 verified):** with the new description the tool is still
**not** invoked: `backendCalls: 0` on every unguided task; the one task whose prompt names the tool
still shows `1`. So a better description does **not** change tool selection, and by S6 this is recorded
against the product: the model does not consider a non-native tool for structural questions no matter
how the tool describes itself.

Per-task, one repetition (the large hono tasks flip between runs, so nothing here is a direction):
`hono-middleware-upward` A failed at 8 turns while C answered in 4; `nest` failed in both arms at the
13-turn cap.

**T1-T3 accepted, T4 answered negatively.** The wording change stays: it is 31 words, it costs nothing
measurable, and it is now the honest description of when the tool applies.

**L5 (the root cause, found by exploration):** the package already ships tool-selection guidance —
`assets/prompts/global.md:1` reads *"Use explore to understand code structure and relationships, grep
for exact text, read for exact source, and bash to execute commands"* — and the model never sees it,
because **`DEFAULT_CONFIG.prompts.enabled` is `false`** (`contracts/config.ts:148`) and that flag gates
the whole prompt hook (`lib/pi/index.ts:710`). So the zero-call result is not a wording problem at all:
the package ships guidance it does not deliver.

**L6 (blocked by a contract, not by effort):** measuring what that guidance is worth needs an arm with
the prompt layer on. Adding a fifth arm to `ARMS` breaks two pinned contracts - `ArmId` is a union of
four and `tests/unit/benchmarks/agents/suite.test.ts` asserts "exactly four arms in gate order" and the
16x4 plan. The established pattern for an extra measurement variant is the K-arm list, which is never
appended to `ARMS`. Turning the layer on therefore belongs in its own task with that pattern, not as a
quick edit, and it was reverted rather than forced.

**The decision this leaves the owner**: `prompts.enabled` ships off. Either the guidance is worth
delivering (and it must be measured through a K-style arm before any default changes), or the shipped
guidance text is dead weight that misleads whoever reads the assets.
