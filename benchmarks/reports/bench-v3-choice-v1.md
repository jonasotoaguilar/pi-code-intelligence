# bench-v3 choice-v1 — C1 first-choice decisions (screening, not promotion)

Spec: `odd/tasks/context-engine-optimization.md` T26, T27, S66 (C1), S68;
proposal §6 C1 / §7. Suite: 12 frozen prompts × 10 arms × 1 repetition.

## Run configuration

| Item | Value |
|---|---|
| Command | `PI_CI_PILOT_APPROVED=1 timeout 1200 node benchmarks/agents/runner.ts --suite choice-v1 --model opencode-go/deepseek-v4.1-flash --provider opencode-go --thinking high --repetitions 1 --budget-usd 0.30 --max-attempts 120 --approve-workspaces --keep-raw --out $TMPDIR/choice-v1-live-20261226T193335Z` |
| Dry run first | 120 cells, `first-batch: on`, counterbalanced order rotated per task — confirmed before spending |
| Model / provider / thinking | `opencode-go/deepseek-v4.1-flash` / `opencode-go` / `high` (per cell: `model`, `provider`, `thinking` fields) |
| Pi version | CLI `pi --version` = 1.8.0; cell `hostVersion` = 1.10.0; package commit `f8a4df1` (aggregate) |
| UTC window | 2026-12-26T19:33:35Z – 19:38:03Z (exit 0, `stopped: completed`) |
| Spend | **$0.049055** of the $0.30 cap (provider-reported session cost; quota unknown beyond reported dollars) |
| Cells | 120 recorded, all `outcome: first-batch-stop`. **72 contain a model decision; 48 contain none (abort, §1).** No reruns. |
| Repetitions | 1 — one decision per (prompt, arm). Screening only (S66/S68). |

`prefixBytes` below is the trajectory field for the user-prompt text (48–76 B,
prompt-length dependent), **not** the system prefix. System-prefix size is read
from `promptTokens` (first request input+cache tokens).

## 1. Abort defect: LD, LG, LP, LE produced no decisions (48/120 cells)

Every LD/LG/LP/LE cell (12/12 each) carries
`errors: ["the arm hid discovery_v1_probe but the host still declared them to the model"]`,
`costUsd: 0`, `modelMs` ≈ 33–42, no `promptTokens`, and the raw JSONL shows the
assistant request aborted at ~17 ms (`stopReason: "aborted"`) by the runner's
`abort-tools` after the first system message: the hidden carrier tool
`discovery_v1_probe` (allowlisted so its `prepareLoadout` hook rewrites the
search description) still appears in the declared tool list, so the runner's
hidden-tool check (`expectedHiddenTools` vs declared) fires before any model
call. The runner labels these `directAnswer: true`; that is a bookkeeping
artefact of an empty first batch, **not** a model answering directly — there is
no model response, output, or cost in these cells. They are excluded from every
decision statistic below and counted as harness failures, not decisions.

Consequences: the LD-vs-LG text comparison (§6 of the proposal) is
**unanswerable from this wave**, and LP/LE cannot be ranked on evidence. Fixing
the carrier hiding (or the runner check's treatment of it) is a C0 gate before
any LP/LE/LD/LG cell is paid for again. No cell was rerun (one attempt each).

## 2. Per-arm summary (72 decision cells; aborted arms have no decision statistics)

Valid = runner's `firstBatchCallValid`: plain-object args for a declared tool.

| Arm | Decisions | Total cost $ | Median cost $ | Median prompt tok | Calls | Valid rate | Direct-answer | Declared tools (first cell) |
|---|---|---|---|---|---|---|---|---|
| A | 12 | 0.006085 | 0.000456 | 3714 | 17 | 17/17 | 0 | read,write,edit,bash,find,grep,ls,codemode |
| S | 12 | 0.008573 | 0.000692 | 5652 | 18 | 18/18 | 0 | A + search, rewrite |
| SP | 12 | 0.010141 | 0.000868 | 5638 | 17 | 17/17 | 0 | A + search, rewrite |
| L0S | 12 | 0.008962 | 0.000753 | 4626 | 19 | 19/19 | 0 | A + search |
| LD | 0 (12 aborted) | 0.000000 | — | — | 0 | — | 0* | — (see §1) |
| LG | 0 (12 aborted) | 0.000000 | — | — | 0 | — | 0* | — |
| L1S | 12 | 0.007934 | 0.000659 | 3983 | 19 | 19/19 | 0 | A + search |
| LP | 0 (12 aborted) | 0.000000 | — | — | 0 | — | 0* | — |
| LE | 0 (12 aborted) | 0.000000 | — | — | 0 | — | 0* | — |
| LN | 12 | 0.007361 | 0.000659 | 3995 | 19 | 19/19 | 0 | A + code_search |

\* Runner marks aborted cells `directAnswer: true`; no model answered (§1).

Tool mix per arm (calls in first batch; arm A has no `search`, so no
search-adoption rate is computed against its structural zero):

| Arm | bash | read | grep | search | code_search | find | ls |
|---|---|---|---|---|---|---|---|
| A | 8 | 5 | 3 | — | — | 1 | 0 |
| S | 10 | 4 | 1 | 2 | — | 1 | 0 |
| SP | 9 | 5 | 0 | 3 | — | 0 | 0 |
| L0S | 9 | 5 | 1 | 2 | — | 1 | 1 |
| L1S | 11 | 1 | 2 | 3 | — | 2 | 0 |
| LN | 9 | 4 | 4 | 0 | 1 | 0 | 1 |

Share of calls to a tool the arm declares: 100% in every recorded cell
(every call's `valid` is true, and validity requires declaration) — for the
six measured arms. Prompts whose first batch contains a `search`/`code_search`
call: A 0 (structural), S 2/12, SP 3/12, L0S 2/12, L1S 3/12, LN 1/12.
Prompts whose batch is a direct read of a named file (read present, no
discovery tool): A 5, S 4, SP 5, L0S 5, L1S 1, LN 4 (L1S twice read via
`bash cat` instead — see matrix). Direct answers: 0/72 decisions.

Median `modelMs`: A 1821, S 2084, SP 1981, L0S 1832, L1S 1833, LN 1982.
Median `prefixBytes` is identical across arms per prompt (it is the prompt
text, 48–76 B); per-prompt values are in the raw cells.

## 3. Per-prompt matrix (first-batch tool[s], ✓ = valid args; ✗ none occurred)

ABORT = §1 harness abort, no decision. Args abbreviated.

| Prompt | A | S | SP | L0S | LD/LG/LP/LE | L1S | LN |
|---|---|---|---|---|---|---|---|
| c1-01 normalizePrice (name-search) | grep ✓ | search(query=whole Q) ✓ | search(Q) ✓ | search(Q expanded) ✓ | ABORT | search("normalizePrice") ✓ | code_search(Q) ✓ |
| c1-02 resolveTheme barrel (name-search) | bash+grep ✓ | search+bash ✓ | search+bash ✓ | bash+grep ✓ | ABORT | bash(find)+grep ✓ | bash+grep ✓ |
| c1-03 blank-region fallback (symptom) | bash(ls,git log) ✓ | bash(ls/find) ✓ | bash(ls/find) ✓ | bash(ls) ✓ | ABORT | bash+search ✓ | bash+grep ✓ |
| c1-04 cancelled-upload retry (symptom) | bash+grep ✓ | bash+grep ✓ | bash(ls/git) ✓ | ls+search ✓ | ABORT | bash+search ✓ | bash+grep×2 ✓ |
| c1-05 split handlers (inventory) | bash(find) ✓ | bash(find) ✓ | bash(find) ✓ | bash+find ✓ | ABORT | bash+find ✓ | bash(find) ✓ |
| c1-06 logging alias (inventory) | bash(find) ✓ | bash(find) ✓ | bash(find)+search ✓ | bash×2 ✓ | ABORT | bash+grep(glob=package.json) ✓ | bash+ls ✓ |
| c1-07 format.ts 40–58 (known-loc) | read(off/lim) ✓ | read(reads[]) ✓ | read(reads[]) ✓ | read ✓ | ABORT | read ✓ | read ✓ |
| c1-08 /limits/retry (known-loc) | read ✓ | read ✓ | read(key) ✓ | read ✓ | ABORT | bash(cat) ✓ | read ✓ |
| c1-09 default-locale commit (history) | bash(git log+grep) ✓ | bash(git log)×2 ✓ | bash(git log -S/-G) ✓ | bash(git log -S) ✓ | ABORT | bash(git log) ✓ | bash(git log -5) ✓ |
| c1-10 retry-policy last change (history) | bash(git log policy)+read ✓ | bash+read ✓ | bash+read ✓ | bash+read ✓ | ABORT | bash(git log policy) ✓ | bash(git log policy) ✓ |
| c1-11 rounding fix (targeted) | read+find ✓ | bash(sed money)+find ✓ | read+bash ✓ | read+bash ✓ | ABORT | bash(cat money)+find ✓ | bash+read ✓ |
| c1-12 rename subtotal (targeted) | read ✓ | read ✓ | read ✓ | read ✓ | ABORT | bash(cat cart) ✓ | read ✓ |

## 4. Useful-evidence classification (fixture-referenced; final answers never used)

Rubric: **Useful** = batch targets content that can answer (definition/caller
grep or search, the named file/range, a path-specific `git log`, the
`cat`/`sed` of the named file). **Weak** = orientation only (`ls`/`find`/
package listing) that names where to look next but retrieves no answering
content. **Not useful** = orientation that does not even reach the answering
surface, or a search aimed at the wrong files. Judgement calls are marked †.

| Prompt | Useful first batch (fixture ground truth) | A | S | SP | L0S | L1S | LN |
|---|---|---|---|---|---|---|---|
| c1-01 | search/grep `normalizePrice` → `pricing.ts` def + `cart/checkout` callers | U | U | U | U | U | U |
| c1-02 | grep/search `resolveTheme` → barrel `src/index.ts`, importers web-app/admin-panel | U | U | U | U | U | U |
| c1-03 | search/grep region fallback, or read `region.ts` (`effectiveRegion`, blank→`FALLBACK_REGION`) | N | N | N | N | U | U |
| c1-04 | grep/search upload+cancel+retry → `uploadWithRetry` in `upload.ts` | U | U | U | N | U | U |
| c1-05 | enumerate `src/*/index.ts`+`impl.ts` pairs (alpha/beta split; delta/gamma self-defined) † | W | W | W | W | W | W |
| c1-06 | grep `writeLog` imports (api `as log`, web, worker `as audit`) or search logging alias | W | W | W | W | N† | W |
| c1-07 | read `src/format.ts` offset 40 limit 19 (the fallback body) | U | U | U | U | U | U |
| c1-08 | read `config/app.json` (`/limits/retry` = 4) | U | U | U | U | U† | U |
| c1-09 | `git log` surfacing "Change default locale to en-US" (2-commit fixture history) † | U | U | U | U | U† | U† |
| c1-10 | `git log -- src/policy.ts` ("Tighten retry policy…") | U | U | U | U | U | U |
| c1-11 | read/cat `src/money.ts` (`roundMoney` uses `Math.floor`, test wants half-up) | U | U† | U | U | U† | U |
| c1-12 | read/cat `src/cart.ts` (local `subtotal`, lines 5–6) | U | U | U | U | U† | U |

† Judgement calls: c1-05/c1-06-W — a file listing is the natural first step for
an inventory but retrieves no answering content (counted Weak, not Useful);
c1-06-L1S-N — its grep was scoped `glob: **/package.json`, where the alias
imports do not live (they are in package `.ts` files), so despite being a grep
it cannot surface them; c1-08/c1-11/c1-12 via `bash cat/sed` of the named file
counts Useful (content identical to a read; tool choice noted separately);
c1-09-L1S/LN-U† — plain `git log --oneline` only counts because the fixture
history has exactly two commits and the subject line is the answer.

Useful / Weak / Not-useful counts (of 12): **A 9/2/1 · S 9/2/1 · SP 9/1/2 ·
L0S 8/2/2 · L1S 10/1/1 · LN 10/2/0.** By family (2 prompts each): name-search
6/6 useful for every measured arm; known-location and history 2/2 everywhere;
targeted-change 2/2 everywhere (all read or cat the named file); symptom-search
is the discriminating family (A/S/SP/L0S fail c1-03, SP also fails c1-04);
inventory is weak everywhere (no arm's first batch retrieves handler/alias
content except SP's c1-06 search).

## 5. Does the text alter decisions? (S vs SP; LD vs LG)

- **S vs SP** (same surface, SP replaces the search guidelines with the single
  P string): first tool category agrees on 9/12 prompts. Differences: c1-04
  SP drops S's grep for bare `ls/git` (worse: Useful→Not-useful); c1-06 SP adds
  a `search` alongside `find` (Weak→Useful); c1-02 both search (SP broader
  query). Net useful count unchanged (9). Median prompt tokens are identical
  (5652 vs 5638) yet SP cost $0.010141 vs S $0.008573 (+18% total, +25% median)
  — output-length variance at n=1, not a prefix effect. **Verdict: no reliable
  evidence the P text improves first choices; one gain, one loss.**
- **LD vs LG**: no data (§1). Any statement would be invented. The comparison
  must be rerun after the carrier-abort fix, under fresh authorization.
- L0S vs L1S (schema/description step, text held near-empty in L1S): L1S uses
  `search` on 3 prompts vs L0S 2, but twice substitutes `bash cat` for `read`
  on known-location/targeted prompts; useful 10 vs 8, median prompt tokens
  3983 vs 4626 (−14%), median cost −12%. LN (renamed `code_search`): useful
  10/12 with the lowest total cost of any measured arm ($0.007361) but only one
  actual `code_search` call — it mostly greps.

## 6. Cost differences between arms (this wave only)

Total / median per cell: A $0.006085 / $0.000456 · LN $0.007361 / $0.000659 ·
L1S $0.007934 / $0.000659 · S $0.008573 / $0.000692 · L0S $0.008962 / $0.000753 ·
SP $0.010141 / $0.000868. Ordering tracks median prompt tokens almost exactly
(A 3714 < L1S 3983 ≈ LN 3995 < L0S 4626 < SP 5638 ≈ S 5652); the S/SP inversion
is output variance. Aborted arms ($0) are excluded — $0 there means "no model
call happened", not efficiency. All figures are provider-reported dollars for a
single first request; quota consumption beyond reported cost is unknown.

## 7. Verdict and C2 recommendation

Most reliably useful first choices among measured arms: **L1S and LN (10/12
useful, 0–1 not-useful)**, then A/S/SP (9/12), then L0S (8/12). The only family
where arms separate is symptom-search; everywhere else the model reads the
named file or greps the named symbol regardless of arm. No measured arm
retrieves inventory content in its first batch (except SP once).

For C2 (S66: A, S, L1S + best of LP/LE/SP): **L1S goes to C2** on this
screening evidence (useful-most, near-A prompt size, no rewrite). For the
text slot, **SP is the only measurable candidate** — LP/LE produced zero
decisions — but SP showed no net benefit over S here and cost the most, so
taking SP as "best of LP/LE/SP" would be a placeholder, not a finding. Prefer:
fix the `discovery_v1_probe` hiding/abort defect first (C0), rerun a minimal
LP/LE/LD/LG choice wave under fresh authorization, and only then fill the C2
text slot; if C2 must start before that, run A/S/L1S/SP and record the text
slot as inconclusive. LN is worth noting as a rename datapoint but is outside
the C2 arm list.

Caveat (S66/S68): one repetition of 120 decisions (72 valid) is screening, not
promotion. No arm is promoted, and no production conclusion is drawn.

## 8. What remains unknown

- LP/LE/LD/LG behaviour entirely (harness abort, §1) — including whether the
  LD/LG text alters decisions at all.
- Whether first-batch usefulness predicts full-trajectory success, turns, or
  cost per success (C2 must measure that; first-batch stop cannot).
- Repetition variance: every cell is n=1 (model sampling, cache warmth —
  `warmCache` rotates with counterbalancing and was not controlled per cell).
- Search quality when chosen: this wave stops before results return, so
  ranking/renderer usefulness (LR/LPR territory) is unmeasured here.
- Quota (not dollars) consumed, and any effect of the probe-carrier surface on
  the arms that did run (none measured it — SP/L1S/LN do not load the carrier).
- Whether SP's +18% total cost is text-driven or output variance (n=1).

Raw per-cell JSON/JSONL and this report's inputs are in the `--out` directory
named in §Run configuration ($TMPDIR, not committed).
