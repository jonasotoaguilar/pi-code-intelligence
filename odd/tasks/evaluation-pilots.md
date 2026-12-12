# Evaluation pilots B02 and B03a

Owner: jonasotoaguilar. Branch: `phase/evaluation-pilots`, off `main`.

## Specs

S1. The owner approved the remaining pilots with the same envelope:
"Para las demás mismo presupuesto, lo apruebo. Continua."

S2. "Mismo presupuesto" means the envelope already recorded for a pilot run: about 40 attempts or
5 USD per run, whichever hits first, enforced by the runner's own guards and never exceeded. A suite
whose plan needs more cells than the attempt cap is refused, not granted a larger cap.

S3. B03a is exactly [BENCHMARKS §10.2](../../docs/BENCHMARKS.md): four policies K0 (current `explore`,
code only), K1 (explicit content selection, default `code`), K2 (adaptive `auto`), K3 (always all
eligible kinds) over the same 12 tasks across the §10.1 fixture classes, one repetition, arm order
rotated, model, reasoning setting, prompts, other tools, timeouts and output budgets held constant.
Correctness comes from deterministic acceptance checks and an independent check of the produced
change, never from model self-report. §10.3 thresholds and decision rules were pre-registered and
are applied as written.

S4. B02 is the interface microbench of [BENCHMARKS §2](../../docs/BENCHMARKS.md) and §3: tool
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
| T8 | Fix the I1 carrier so the probe tool is never declared, and widen the cell turn budget so a cell is not failed by its own limit | S4,S6 | parent | |
| T9 | Make the `abort` bash-capture case tolerant of host load without weakening it: the assertion must still fail on a wrong result | S6 | worker | |
| T10 | Record, per cell, which required documents and settings the answer named, so §10.2's evidence recall exists in the record and not only as a pass/fail | S3,S6 | parent | |

| T13 | Make the non-code corpus require `explore`, since both runs invoked it zero times in 48 cells | S3,S5 | parent | |

| T12 | Make K2 and K3 settable through that key and add `--arms` so a subset can be planned inside a recorded cap | S3,S5 | parent | |

| T11 | Add the `explore.defaultContent` configuration key so the `auto` and `all` policies can be measured at all | S3,S5 | parent | |

**T11 outcome.** The key ships as `"code"`, which is what the routing already resolved an omitted selector to, so a configuration without it behaves identically; it is documented, carries a defaults-ledger entry, and has two cases pinning both directions (a configured default acts like the explicit argument, and without the key the tool still consults code only). It exists because a benchmark cell cannot force a per-call argument, which is exactly why K2 and K3 had no cells.

**T12 outcome.** `K2` and `K3` now write `explore.defaultContent` into their own configuration layer (`config-key`), and nothing is refused: `MEASURABLE_K_ARMS` is all four and `K_ARM_REFUSALS` is empty. `K0` and `K1` write no `explore` block, so their layer stays byte-identical to the recorded run. The runner gained `--arms`, which narrows a plan and refuses an unknown id by name, because four arms are 48 cells and the recorded cap is about 40 attempts per run: the two previously unmeasurable policies were run as 24 cells (`--arms K2,K3`, 24 attempts) and compared with the recorded `K0`/`K1` cells from the same fixture, model and caps, a cross-run comparison the report states as a limitation.

**T13, recorded and not implemented tonight.** Both B03a runs report `backendCalls: 0` across all 48 cells, so the four policies were never invoked and no comparison is possible. The proposal is corpus work, not a knob: twelve tasks whose answer needs evidence that spans enough files that `grep` and `read` alone cost more than one `explore` call (the fixture is 8 files today, small enough that `grep` answers everything). A second option — forbidding the native tools in the K arms — changes what an arm measures and needs the owner's call. Either way it requires its own paid run to validate, so it is the next unit rather than a tail-end edit.

**T10 outcome, recorded instead of implemented.** The check that T10 was written to add already
exists: every non-code probe asserts exact equality against the gold for `documents`, `settings` and
`constraints`, so a passing cell is recall 1.00 by construction and a failing cell records which
check failed plus the TAP diff. A separate numeric recall would re-implement that equality with a
looser definition over the answer text and would report a second, weaker truth about the same
question. The report and the plan row now say exactly what the record carries, instead of claiming a
gap that is really only a missing number.

## Log

L1 (owner, verbatim): "Para las demás mismo presupuesto, lo apruebo. Continua."

L2 (agent, decision): the K policies are a second suite rather than four more arms in `ARMS`,
because adding them to the existing arm list would silently double the 16-task pilot to 128 cells
and change the meaning of every recorded B03 number.

L3 (agent, decision, superseding the arm count in S3): §10.2 asks for four policies, but only two
can be applied from a cell. An omitted `content` selector resolves to `code` inside
`lib/intelligence/retrieval/routing.ts`, compiled in, with no configuration key that changes it, so
K2 (`auto` as the default) would need a product default change and K3 (`all` on every call) would
measure an argument-rewriting wrapper instead of the policy. The suite therefore runs K0 and K1 (24
cells) and every plan prints the two policies it does not measure with their reason. The attempt cap
was not raised to fit 48 cells: a cap exists to bound spend and is not a target to reach. B03a as
recorded can therefore answer "does publishing the selector help" and cannot answer §10.3's `auto`
promotion rule, which stays unanswerable until a configuration key for the default content mode
exists.

L4 (agent, decision): slice boundaries on `phase/evaluation-pilots`: slice 1 `5ad0cfa` is the
non-code suite, the K policies and the twelve tasks; slice 2 is the interface microbench; slice 3 is
the two records and the plan rows.

L5 (agent, evidence): both pilots ran on 2026-12-11 within the caps, $0.05449 (non-code, 24 cells,
23 verified) and $0.01418 (interface, 40 cells, 14 observed). Neither produced a comparison: B03a
lost two of its four policies to a compiled default, and B02 lost its only alternative because the
description-rewrite carrier's probe tool reached the model's declaration set despite being declared
hidden, so all 20 I1 cells refused themselves at zero cost. Two defects on the bench's own side were
found by running it and are recorded rather than smoothed over: no per-cell evidence recall for
§10.2, and a prompt set that is broader than a first-call budget.

L6 (agent, decision): the I1 carrier failed for a mechanical reason, not a host limitation.
`variantLaunch` put the probe tool in the `--tools` allowlist, and an explicit allowlist entry
declares a tool to the model and wins over the variant's own `hiddenDeclarations`. The tool is now
never allowlisted while the extension is still loaded with `-e`, so its `prepareLoadout` hook runs;
the transport check that refused the cells is what will confirm it. The cell turn budget also rises
(6 turns for answer and suite prompts, 8 for edits), because a cell that fails its own limit measures
the limit rather than the interface. Both changes are pinned by tests that state the reason.
