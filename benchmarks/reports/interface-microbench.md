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
so the bench extension registers its own probe tool and declares it hidden. In this run the probe
tool reached the model's declaration set anyway:

```
the probe tool `interface_descriptions` was declared to the model; the extension did not hide it
```

The runner refuses the cell rather than recording it as I0. Two things follow. First, no I1 number
exists and none is quoted. Second, this is a **real host-seam observation** worth carrying into
ADR-0012's account: hiding a declaration through `prepareLoadout` was observed working there in one
shape, and it does not hold for this one.

**A second attempt, recorded because it narrows the finding.** The probe reached the model because
`variantLaunch` put it in the `--tools` allowlist, and an explicit allowlist entry declares a tool
and wins over the variant's own `hiddenDeclarations`. The tool is no longer allowlisted while the
extension still loads with `-e`. Twenty fresh I1 cells then refused themselves for the opposite
reason:

```
the declarations do not carry the variant: `read` kept its own description; `grep` kept its own description
```

So the host calls `prepareLoadout` only for a tool that is allowed, and allowing it is exactly what
declares it. **Both configurations are now observed, and neither yields a clean description-only
variant on Pi 1.8.0**: with the allowlist the hook runs but the model sees an extra tool, without it
the hook never runs. Both refusals happened before any process started, so the two attempts cost
$0.00000 between them. A clean I1 needs a host seam that separates "active for loadout" from
"declared to the model", or a carrier that is not an added tool.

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

## 6. Correction (T1, same host): the seam worked, the instrument read the wrong source

Section 3's conclusion is **withdrawn**. The two refused attempts were not host limits; both were instrument defects, and the host seam delivers a description-only variant on the pinned 1.8.0.

**Cause.** `prepareLoadout` is collected only from **active** tools, so the carrier must be allowlisted or the hook never runs. With the carrier allowlisted the hook runs, and the variant's own `hiddenDeclarations` then hide the carrier **from the request** while the transcript still declares it, which is the documented contract. The instrument verified the variant from the *transcript*, so it refused a variant the host had delivered. The refusals were the instrument disagreeing with the host about two different surfaces.

**Reproduced, then fixed.** On the unfixed code, twenty I1 cells reported `0 observed` and the runner exited **0**: a silent zero. After the fix, the same command reports `20 cells, 20 observed`, exit 0, with the evidence line `the declarations carry the rewritten descriptions of read, grep; the carrier interface_descriptions is hidden from requests`. A run that measures no cell now exits `EXIT_NO_CELLS` (5) with one stderr line naming the first refusal, so a silent zero cannot recur. Delivery is verified at **request time**, which is where the model reads it.

**Consequence for ADR-0012.** "Hiding a declaration through `prepareLoadout` does not hold in this shape" was wrong. It holds, provided the carrier is active and the observer reads the request rather than the transcript.

### 6.1 The model-free probe

`node benchmarks/interface/probe.ts --out <dir>` reports 12 real corpus prompts across 3 surface variants: 36 cells, deterministic (two runs produced byte-identical `probe.json`), zero API cost.

| Variant | write | edit | read | find | explore |
|---|---|---|---|---|---|
| P0 native | 7 | 2 | 2 | 1 | 0 |
| P1 description | 6 | 2 | 3 | 1 | 0 |
| P2 guidelines | 5 | 2 | 1 | 1 | 3 |

**Read it as a signal about wording, not as a model result.** The selection rule is lexical, and the corpus prompts open with "Write the answer …", so `write` leads in every variant; that is the proxy obeying the prompt. Two things follow, and both are actionable. First, guidelines move 3 of 12 prompts toward `explore` while a rewritten description alone moves none, which is the channel we have been leaving empty. Second, `caller-impact` — the canonical structural question — stays on `write` in all three variants, which says the **prompts themselves** spend their first sentence on the deliverable. Whether the model behaves the same is a paid question, and no paid cell was run: I0's 10/20 has not been re-run and no I1 comparison exists yet.

### 6.2 Host versions: a claim withdrawn

The devDependency pin moved to `1.10.0`, but the `pi` on PATH is `1.8.0`, and the integration suites resolve their host through `findPi()` = `PI_SPIKE_PI_BIN ?? "pi"`. An earlier version of this section reported `probe.json` as byte-identical on 1.8.0 and 1.10.0. **That comparison was invalid**: both runs used 1.8.0 — the default capture uses the pinned bundle, which was still 1.8.0 at the time, and the `PI_BIN` override pointed at `/home/sv-home/.pi/agent/bin/pi`, also 1.8.0. Two identical inputs produced identical output, and the agreement was read as a cross-version result.

What is true: the declaration surface is whatever the host under test builds. Comparing two host versions requires proving the two binaries differ first and pinning both explicitly (`PI_SPIKE_PI_BIN` for the compat suite, `PI_BIN` for the capture). The replacement-surface compat cases recorded so far ran on 1.8.0; the 1.10.0 run is tracked in `odd/tasks/tool-surface.md` and its result belongs here once measured.

**Measured, now with the version asserted first.** With `PI_SPIKE_PI_BIN=<repo>/node_modules/.bin/pi`, which prints `1.10.0`, the compat suites pass **13 of 13 with 0 skipped**; the same files on 1.8.0 pass 8 + 5. So the replacement surface — `read`, `grep` and `edit` registering under their own names — holds on both versions, and the claim this section withdrew is now true for the right reason: the host version is printed by the run, not inferred from the pin.


