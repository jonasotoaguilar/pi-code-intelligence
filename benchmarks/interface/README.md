# Interface microbench (B02)

Measures the interface layer on its own: given a prompt, which tool does the model choose first,
with which arguments, and what does it understand from the result. It never grades a task's quality —
that is the agent pilot's job (`benchmarks/agents`).

## Run it

```bash
# No process is started, no model is called:
node benchmarks/interface/runner.ts --dry-run --model example/model --variants I0,I1

# A live run. Both caps are mandatory and have no defaults:
PI_CI_PILOT_APPROVED=1 node benchmarks/interface/runner.ts \
  --model <provider/model> --provider <provider> --thinking high \
  --variants I0,I1 --max-attempts 40 --budget-usd 1 --out "$(mktemp -d)/interface"

# Score a recorded run (free, no model, no network):
node benchmarks/interface/verify.ts --results <the --out directory>

# Which tool does each surface steer toward? Zero cost, no model, CI-runnable:
node benchmarks/interface/probe.ts --out "$(mktemp -d)/probe"
```

The runner stops on either cap with its own exit code and reports what it observed. Cells whose
variant could not be applied are refused before they are scored, so they cost nothing; they are
counted in the outcomes as `variant-not-applied`. A run that measures no cell exits
`EXIT_NO_CELLS` (5) instead of reporting success, because the first recorded I1 run measured nothing
and still exited 0.

## What the cells record

Per cell: the prompt and its limits, the first tool call as the transport received it (name and
arguments), the result the model then saw, its next text, the tools declared to it, usage, and the
outcome (`observed`, `turn-limit`, `variant-not-applied`). Scoring is deterministic and lives in
`verify.ts`: selection, argument properties, comprehension and extra calls, each scored separately.

## Variants

| Id | Variant | Ran in the recorded run |
|---|---|---|
| I0 | native: no extension, no declaration touched | yes |
| I1 | description rewrite for `read` and `grep`, native schema and output | no — see below |
| I2-I6 | schema simplification, compact output, semantic delta, adaptive output, model profile | no |

I2 to I6 carry their refusal in `variants.ts`, next to the variant.

I1 is declared runnable and its seam is now proved at request level. The recorded run refused all
twenty I1 cells twice: with the carrier out of the `--tools` allowlist the host never collects its
`prepareLoadout` hook, so the declarations keep the host's own words; with it in the allowlist the
hook runs and the rewrite is delivered, but an instrument that verifies from the transcript sees the
carrier there (the transcript records the active set, hidden declarations included) and refused the
variant for a leak the request never had. `surface.test.ts` settles both halves from the request the
real host sends, and `variants.ts` verifies what the transcript can actually show.

## The selection probe (zero cost)

`probe.ts` captures each surface variant's declarations from the real pinned host through a
credential-free scripted provider (`extensions/interface-surface.ts`, no network, no model) and
reports, per variant, which tool a fixed corpus prompt set is steered toward first:

```bash
node benchmarks/interface/probe.ts
```

| Id | Variant | What changes |
|---|---|---|
| P0 | native | nothing: the host's own declarations, the baseline |
| P1 | description | `read` and `grep` re-described through the same launch rule `I1` uses |
| P2 | guidelines | one added tool with a `promptSnippet` and at most three guidelines, each naming it (S7) |

The prompts are the corpus tasks in `benchmarks/agents/corpus/tasks.ts` minus the held-out ones,
verbatim. The choice is a pure lexical score over the delivered declarations: a token in a tool's
name counts 3, a token in its description or guidelines counts 1, the highest total wins and
declaration order breaks a tie. It is a proxy for the interface **signal**, not for a model: it says
whether a variant's words can move a first choice at all, which is the precondition for spending on
a paid run. It is deterministic, so it runs in CI, and it costs nothing.

## What it cannot tell you

- Nothing about a variant it did not run.
- Nothing about task quality, cost per solved task, or whether an agent finishes work.
- The probe's selection rule is lexical, not a model: it measures whether a surface's words move the
  interface signal, and a moved signal still needs the paid runner before any claim about a model.
- The expected first action per prompt is hand-written; a prompt whose intended action is ambiguous
  scores as a miss. Prompts that need more than the cell's turn budget to produce a first action
  score as `turn-limit`, which is a statement about the prompt, not the interface.
