# Non-code retrieval pilot (B03a, first live run)


> **Correction, run 2.** Recomputing these 24 recorded cells gives `backendCalls: 0` and zero
> `explore` entries in `toolCallsByName`: the agents never called the tool whose policy the arms
> vary, and solved the tasks with `bash`, `read` and `grep`. The per-arm difference below is
> therefore about task solving, not retrieval, and it is not evidence for or against any content
> policy. See [non-code-pilot-2.md](non-code-pilot-2.md), which measured `K2` and `K3` after the
> configuration key shipped and found the same zero calls.

Status: one live paid screen of the non-code suite. Directional by construction — 12 tasks, one
repetition — and narrower than [BENCHMARKS §10.2](../../docs/BENCHMARKS.md) asks for, for a reason this
run makes concrete: two of the four policies it specifies cannot be applied by a cell.

## 1. Provenance

- Date of the recorded run: 2026-12-11, 23:18 to 23:26 (machine time)
- Repository: branch `phase/evaluation-pilots` at `5ad0cfa`; working tree clean
- Host: Pi 1.8.0, Node v22.23.3, linux x64, 8 CPUs
- Model: `opencode-go/deepseek-v4.1-flash`, thinking `high`, identical in both arms
- Caps: `--max-attempts 30`, `--budget-usd 1`. Used 24 attempts, **$0.05449**, `stopped: completed`
- Fixture: `benchmarks/fixtures/non-code-repo` as extended by this slice; per-task limits 10 turns /
  300 s for these tasks
- Output: a `mkdtemp` root under the OS temp directory, transcribed here because it is disposable

## 2. What ran, and what could not

§10.2 names four policies. Only two can be applied from a cell, and the reason is in the product,
not the harness:

| Arm | Policy | Applied by | Ran? |
|---|---|---|---|
| K0 | current `explore`, code only | `features.knowledgeRetrieval: false` | yes |
| K1 | explicit selection published, default `code` | the shipped default | yes |
| K2 | adaptive `auto` as the default | nothing | **no** |
| K3 | `all` on every call | nothing | **no** |

An omitted `content` selector resolves to `code` inside `lib/intelligence/retrieval/routing.ts`, and
no configuration key changes that default, so K2 needs a product default change. K3 would have to
force a per-call argument, and rewriting the argument from an extension measures a wrapper rather
than the policy. Both are declared `unsettable`, both refuse before launching, and every plan prints
them:

```
not measured: arm K2 (explore-adaptive-auto) — an omitted `content` currently resolves to `code`
inside routing, and no configuration key sets that default; …
not measured: arm K3 (explore-all-kinds) — `content` is a per-call argument the model chooses; …
```

Consequence, stated before the numbers: **this pilot cannot answer §10.3's promotion rule for
`auto`.** It answers a narrower question — does publishing the content selector, with the shipped
`code` default, change outcomes against keeping knowledge retrieval off.

## 3. Results

24 cells, 23 `verified-pass`.

| Arm | Verified | Cost | Turns | Turns/solved | Wall |
|---|---|---|---|---|---|
| K0 code only | 11/12 | $0.02838 | 77 | 7.0 | 229 s |
| K1 selector published | 12/12 | $0.02611 | 86 | 7.2 | 208 s |

Per task class, passes out of the cells that ran (two arms per class):

| Class | Passes |
|---|---|
| documentation question | 4/4 |
| configuration question | 4/4 |
| code implementation | 4/4 |
| mixed contract plus code | 4/4 |
| conflicting evidence | 4/4 |
| non-code question in a non-English language | 3/4 |

The single failure is `nc-multilingual-response-limit` on K0 with `outcome: turn-limit`: it used 11
turns against a 10-turn limit and cost $0.00259 — a real limit hit, not an error, and the only cell
of the run that failed.

## 4. Reading it against the pre-registered rules

- **Hard gates:** zero integrity, access, isolation, stale-span or fabricated-structure failures; no
  misread constraint observed. No cell produced a hidden failure or a false success.
- **Utility:** a paired effect on cost per verified success appears only at the granularity of 24
  cells (K1 −$0.00227 total, −$0.0001 per solved cell). One cell separates the arms. That is below
  anything this sample can attribute to the policy: with 12 tasks, the 5-point success
  non-inferiority margin is 0.6 tasks.
- **Overhead on code-only tasks:** K0 and K1 both pass the two code-implementation cells; no material
  turn or token increase appears in a sample this small.
- **Promotion:** nothing is promoted. `auto` is not the default and this run cannot make it one; the
  shipped default stays `code` and `features.knowledgeRetrieval` stays off. **The knowledge index
  stays unbuilt**, and §10.1's requirement that the index prove a measured benefit before it is
  built remains unmet rather than satisfied by a screen.

## 5. What the record does and does not contain

- §10.2 asks each run to record required-document recall, required-setting recall and incorrect
  constraint interpretation per cell. Every non-code probe asserts exact equality against the gold —
  `assert.deepEqual(answer["documents"], REQUIRED_DOCUMENTS, "required-document recall")` and the
  same for `settings` and `constraints` — so a `verified-pass` cell means **recall 1.00 by
  construction**, and a failing cell records which of the three failed in `verifier.failures`
  (`probe failed: required-document recall`) together with the TAP diff in `verifier.output`.
- What is therefore missing is a *number* per cell, not the evidence: the record carries the check,
  its name and the diff. A separate numeric recall was considered and deliberately not added: it
  would re-implement the probe's equality with a looser definition (substring matching over the
  answer text), so it would report a second, weaker truth about the same question.
- One repetition. No interval is computed and none is implied.
- K2 and K3 have zero cells, by design.
- Cost is provider-reported session accounting, not a local price table.

## 6. What would make B03a answer its own question

Either a configuration key for the default content mode — a product change with its own ledger
entry, not a benchmark convenience — or a host seam that lets a benchmark force a per-call argument
without owning the tool. Until one exists, `auto` cannot be evaluated, and a run that pretends
otherwise would measure a wrapper.
