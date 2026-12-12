# Interface microbench (B02, first live run)

Status: one live paid screen of the interface layer, measured separately from task quality as
[BENCHMARKS §2](../../docs/BENCHMARKS.md) asks. It measured the native baseline (I0) and **could not
measure its one alternative** (I1): the variant refused itself before launching. Both facts are the
result.

## 1. Provenance

- Date of the recorded run: 2026-12-11, 23:25 to 23:27 (machine time)
- Repository: branch `phase/evaluation-pilots`; host Pi 1.8.0, Node v22.23.3, linux x64, 8 CPUs
- Model: `opencode-go/deepseek-v4.1-flash`, thinking `high`, identical in every cell
- Plan: 20 prompts x 2 variants = 40 cells; caps `--max-attempts 40`, `--budget-usd 1`; stopped
  `completed`, 40 attempts
- Spend: **$0.01418**, all of it in I0. Every I1 cell was refused before a process started, so it
  cost nothing
- Prompt limits: 3 turns for answer prompts, 4 for edit prompts, 2 to 4 minutes of wall time

## 2. What was measured

Per prompt the runner records the **first** tool call the transport received — name and arguments —
and the result the model then saw, then scores four things separately: whether the selected tool was
the intended one, whether the required argument properties were present and well formed, whether the
output was read correctly, and how many extra calls were spent.

| Variant | Cells | Selection | Arguments | Comprehension | Extra calls | Outcomes |
|---|---|---|---|---|---|---|
| I0 native | 20 | 10/20 | 9/20 | 14/20 | 28 | observed 14, turn-limit 6 |
| I1 description rewrite | 20 | — | — | — | — | variant-not-applied 20 |

## 3. I1 could not be measured, and the refusal is the honest outcome

The description rewrite needs a carrier: `prepareLoadout` only runs from a tool the extension owns,
so the bench extension registers its own probe tool and declares it hidden. On Pi 1.8.0 the probe
tool reached the model's declaration set anyway:

```
the probe tool `interface_descriptions` was declared to the model; the extension did not hide it
```

The runner refuses the cell rather than recording it as I0. Two things follow. First, no I1 number
exists and none is quoted. Second, this is a **real host-seam observation** worth carrying into
ADR-0012's account: hiding a declaration through `prepareLoadout` was observed working there in one
shape, and it does not hold for this one. A clean I1 measurement needs either a host that honours the
hidden declaration for this carrier, or a different carrier that does not add a tool.

## 4. What the I0 numbers say, and what they do not

The native baseline gets the intended tool on the first call in **half** the prompts and the
expected argument properties in **9 of 20**, while reading the output correctly in 14. Six prompts
exhausted their 3-to-4-turn budget without a first call that satisfied them.

That is a statement about the *prompt set and the budget* as much as about the interface: these
prompts were written to discriminate a first action, and several of them need more than three turns
to produce one, which means they are too broad for a first-call measurement. A fair I0 reference
would use prompts whose intended first action is reachable in one step. Until that is fixed, the
10/20 figure must not be read as "the model picks the wrong tool half the time".

No variant comparison exists, so B02 supports **no** conclusion about descriptions, schemas, output
formats or deltas. Nothing is promoted, and no product default depends on this report.

## 5. Limits

- One model, one host version, one repetition, 20 prompts.
- The alternative variant has zero cells.
- The scoring is deterministic and never asks a model to grade, but the expected first action per
  prompt is hand-written, so the 10/20 figure inherits whatever ambiguity the prompts carry.
- Comprehension is scored from the recorded tool result and the assistant's next text, not from a
  final task outcome; it is a reading of one turn, not of a task.
- Cost is provider-reported session accounting.
