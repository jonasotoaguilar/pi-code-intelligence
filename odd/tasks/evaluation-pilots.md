# Evaluation pilots B02 and B03a

Owner: jonasotoaguilar. Branch: `phase/evaluation-pilots`, off `main`.

## Specs

S1. The owner approved the remaining pilots with the same envelope:
"Para las demás mismo presupuesto, lo apruebo. Continua."

S2. "Mismo presupuesto" means the envelope already recorded for a pilot run: about 40 attempts or
5 USD per run, whichever hits first, enforced by the runner's own guards and never exceeded. A suite
whose plan needs more cells than the attempt cap is refused, not granted a larger cap.

S3. B03a is exactly [BENCHMARKS §10.2](../docs/BENCHMARKS.md): four policies K0 (current `explore`,
code only), K1 (explicit content selection, default `code`), K2 (adaptive `auto`), K3 (always all
eligible kinds) over the same 12 tasks across the §10.1 fixture classes, one repetition, arm order
rotated, model, reasoning setting, prompts, other tools, timeouts and output budgets held constant.
Correctness comes from deterministic acceptance checks and an independent check of the produced
change, never from model self-report. §10.3 thresholds and decision rules were pre-registered and
are applied as written.

S4. B02 is the interface microbench of [BENCHMARKS §2](../docs/BENCHMARKS.md) and §3: tool
selection, argument validity, and output/delta comprehension measured separately from task quality,
on variants that this package can actually ship (a description rewrite, a compact output, a delta),
not on seams it does not have.

S5. No shipped default changes on either pilot's own evidence alone: §10.3's promotion rules decide
`auto`, and a variant that fails a hard gate stays disabled however large its savings.

S6. Nothing is claimed that a record does not support. Provider-local token estimates are never
reported as billed tokens; a directional screen is reported as directional.

## Tasks

| ID | Task | Spec | Route | Commit |
|---|---|---|---|---|
| T1 | A suite selector so the runner can run `agents` (16 tasks x A-D) and `non-code` (12 tasks x K0-K3) without changing either corpus's meaning | S3 | worker | |
| T2 | The four K policies as arm definitions, with the content selector each one implies | S3 | worker | |
| T3 | Twelve non-code tasks across the §10.1 classes, each with a deterministic acceptance check | S3 | worker | |
| T4 | Fixture work the twelve tasks need (conflicting evidence, long repetitive documentation, a non-English question) | S3 | worker | |
| T5 | The interface microbench: variants, prompts, first-call observation, argument validity, output comprehension | S4 | worker | |
| T6 | Run B03a (48 cells) and B02 within the caps | S1,S2 | parent | |
| T7 | Apply §10.3 to the B03a numbers, report both suites, record the plan rows | S3,S5,S6 | parent | |

## Log

L1 (owner, verbatim): "Para las demás mismo presupuesto, lo apruebo. Continua."

L2 (agent, decision): the K policies are a second suite rather than four more arms in `ARMS`,
because adding them to the existing arm list would silently double the 16-task pilot to 128 cells
and change the meaning of every recorded B03 number.
