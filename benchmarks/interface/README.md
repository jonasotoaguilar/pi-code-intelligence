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
```

The runner stops on either cap with its own exit code and reports what it observed. Cells whose
variant could not be applied are refused **before** the process starts, so they cost nothing; they
are counted in the outcomes as `variant-not-applied`.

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

I2 to I6 carry their refusal in `variants.ts`, next to the variant. I1 is declared runnable but on
Pi 1.8.0 its carrier leaks: `prepareLoadout` only runs from a tool the extension owns, and that probe
tool reached the model's declaration set despite being declared hidden, so every I1 cell refused
itself rather than being recorded as I0. See
[the recorded run](../reports/interface-microbench.md) before assuming I1 can be measured.

## What it cannot tell you

- Nothing about a variant it did not run.
- Nothing about task quality, cost per solved task, or whether an agent finishes work.
- The expected first action per prompt is hand-written; a prompt whose intended action is ambiguous
  scores as a miss. Prompts that need more than the cell's turn budget to produce a first action
  score as `turn-limit`, which is a statement about the prompt, not the interface.
