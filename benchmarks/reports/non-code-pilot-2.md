# B03a non-code pilot, run 2: K2 and K3 measured, and why they still separate nothing

Second live run of the non-code retrieval pilot
([BENCHMARKS §10.2](../docs/BENCHMARKS.md#102-live-layer-paired-pilot-separate-approval)), on
`main` at `3e60c3e`, `opencode-go/deepseek-v4.1-flash`, thinking `high`, caps 30 attempts / 1 USD.

- 24 cells (12 tasks × 2 arms), **23 verified**, `stopped: completed`, **$0.04861**, 177 turns.
- `K2` (`explore.defaultContent: auto`): **11/12**, $0.02367, 88 turns.
- `K3` (`explore.defaultContent: all`): **12/12**, $0.02494, 89 turns.

## What changed since run 1

Run 1 ([non-code-pilot.md](non-code-pilot.md)) measured `K0` and `K1` and declared `K2` and `K3`
`unsettable`, because an omitted `content` argument resolved to `code` inside the routing with no
configuration key. That was a real gap in the product, not only in the harness: a user could not
choose the default either.

The package now ships `explore.defaultContent` (default `code`, five values, read only when the model
omits `content`), so both arms write their policy into their own configuration layer and run. No arm
is refused any more, and `--arms K2,K3` plans a subset so the run stays inside the recorded cap
(four arms would be 48 cells; the cap is about 40 attempts per run).

## What this run measured, and what it did not

**The arms did not exercise `explore` at all.** Across all 24 cells: `backendCalls: 0` and zero
`explore` entries in `toolCallsByName`. The agents solved these tasks with `bash`, `read`, `grep`
and `write`, never with the tool whose policy the arms vary.

The same is true of run 1: recomputing its 24 recorded cells gives `backendCalls: 0` and zero
`explore` calls for `K0` and `K1` as well. Neither report said so, and the first report's reading —
"one cell separates the arms" — was about task solving, not about retrieval. Corrected here.

So the two runs together say:

- all four policies are now **settable**, which is what this run was for;
- the non-code suite **still cannot answer §10.3's promotion rule**, because the policy is never
  invoked. `K2` 11/12, `K3` 12/12 against `K0` 11/12, `K1` 12/12 is four samples of the same
  behaviour, not a comparison of policies;
- the difference between the arms is unmeasurable on this corpus for a reason the harness cannot fix
  by configuration: the tasks are small enough to answer with `grep` and `read`, so the unified tool
  is never needed.

That makes the next defect a corpus defect, not a knob defect: `B03a` needs tasks whose answer is
reachable only through `explore`'s own retrieval (or a prompt that forbids the native tools), before
any policy comparison means anything.

## Per-arm detail

| Arm | Policy written | Verified | Cost | Turns | `explore` calls |
|---|---|---|---|---|---|
| `K2` | `explore.defaultContent: auto` | 11/12 | $0.02367 | 88 | 0 |
| `K3` | `explore.defaultContent: all` | 12/12 | $0.02494 | 89 | 0 |

The single failure is `nc-conflict-drain-bound` on `K2`, outcome `verified-fail` with an empty
`errors` list: the agent produced an answer and the probe rejected it. It is a task-solving failure
with 8 direct tool calls (7 `bash`, 1 `write`) and no retrieval of any kind, so it is not evidence
about the content policy.

## Method notes

- **Cross-run comparison, stated as a limitation.** The cap is about 40 attempts per run and four
  arms are 48 cells, so `K2`/`K3` ran alone and are compared with run 1's `K0`/`K1`. Fixture, model,
  provider, thinking, caps and verifier are identical, but the two runs are different sessions.
- **No attempt cap was raised to fit a plan.** The cap stayed at 30 and the plan was narrowed with
  `--arms` instead.
- **Not recorded as a number**: per-cell required-document recall. Every probe asserts exact equality
  against the gold, so a passing cell is recall 1.00 by construction; a looser second metric would be
  a weaker truth (same decision as run 1).
- One repetition per cell. No statistical test, no holdout. A direction, not an effect.

## Decision

**No default is promoted.** `explore.defaultContent` stays `code`, `features.knowledgeRetrieval`
stays off and the knowledge index stays unbuilt. Nothing in this run measured a policy difference,
and a shipped default cannot rest on a knob that was never turned.
