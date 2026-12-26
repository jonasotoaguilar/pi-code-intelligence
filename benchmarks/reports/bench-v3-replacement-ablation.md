# Bench V3 — replacement ablation: which same-name replacement pays for its prefix?

Test of the hypothesis left by the declared-surface screen
(`bench-v3-surface-variants.md`): SMIN (arm S with `search` and `rewrite`
suppressed) still starts ~570 first-prompt tokens above native A, and that
remaining gap lives in the same-name replacement surface SMIN kept —
`read`, `edit` and `bash` replacements plus the prompt metadata each one
carries — not in search/rewrite declarations. S31 single-variable ablation:
run each replacement alone against native A, so each prefix is charged to
its own arm. Margins are the pre-set ones (S34, `docs/BENCHMARK_DESIGN_V3.md`
§5): success non-inferiority within 5 pp, cost-per-verified-success
regression limit +10%. Three selectable-only arms were added (no default
plan changed, no product code touched):

- `SRD` — vanilla Pi plus the plugin `read` replacement only
  (`integration.replaceTools: ["read"]`).
- `SED` — vanilla Pi plus the `edit` replacement only (`["edit"]`).
- `SBS` — vanilla Pi plus the `bash` replacement only (`["bash"]`).

Each arm selects exactly A's native tools, declares no backend tool, and loads only
the package extension. Its layer pins `features.search/rewrite: false` (both ship on)
plus the one replacement. Per `contracts/config.ts` and `lib/pi/index.ts`, the one
side effect a single replacement carries is its own `promptSnippet`/`promptGuidelines`,
attached to that tool only (the description loadout rides only while
`features.augmentation` is on — off here); a unit test pins layer, resolved config,
single registration and no hidden tools, and cell ownership below proves it live.

## Run configuration

| Field | Value |
|---|---|
| Date/time (UTC) | 2026-12-26; workflow 16:08:52Z–16:32:34Z, tooling 16:32:38Z–16:39:20Z |
| Model | `opencode-go/deepseek-v4.1-flash` |
| Provider / thinking | `opencode-go` / `high` (historical control, S18) |
| Pi version (`hostVersion`) | 1.10.0 |
| Package commit | `3346b469c0ee8b71cac68f3cc3cb30cc4e28b9fa9be81412265e882968da5218` (arm additions uncommitted in the working tree) |
| Arms | `A` native-pi; `SRD` read-only; `SED` edit-only; `SBS` bash-only; `SMIN` S minus search+rewrite (keeps shipped `[read, edit, bash]`) |
| Repetitions | 3 per task × arm, paired, counterbalanced, runner seed 20261212 |
| Suites / cells | `workflow` 4×5×3 = 60; `tooling` 3×5×3 = 45; total 105 cells |
| Caps | `--max-attempts` 60 / 45 (one attempt per planned cell, no reruns); `--budget-usd 1.00` per suite run |
| Spend (provider-reported `costUsd`) | **$0.262870** total of the $1.50 task cap (workflow $0.206458, tooling $0.056412) |
| Outcome | Both suites `stopped: completed`, exit 0; no budget stop, no provider error, no reruns |

Dry runs confirmed 60 + 45 cells before any spend. `--keep-raw` and `--approve-workspaces`
were used; `--out` stayed under `$TMPDIR`. Every cell's `quota` is `{provenance: "reported", field: "cost", quotaUsd = costUsd}` (S19): dollar figures are cost-equivalent, not subscription quota. Token
totals are the provider-reported `totalTokens` (`input + output + cacheRead +
cacheWrite` when that field is absent). Active wall equals wall in every
cell (reported), so one wall column serves both.

Ownership is exact in all 105 cells: each ablation arm shows its one name
`replacement` and the rest `native` in 21/21 cells; `SMIN` shows all three; `A` shows
`unknown` (no package extension) throughout.

## Per-arm results (medians over repetitions)

### workflow (12 cells per arm)

| Metric | A | SRD | SED | SBS | SMIN |
|---|---|---|---|---|---|
| Verified | 11/12 | 12/12 | 12/12 | 12/12 | 11/12 |
| Spend | $0.050784 | $0.043856 | $0.031545 | $0.039981 | $0.040292 |
| Cost / verified | $0.004617 | $0.003655 | $0.002629 | $0.003332 | $0.003663 |
| Turns (median) | 6 | 5 | 6 | 5.5 | 6 |
| Tokens (median; range) | 49,326 (14,694–432,129) | 40,614 (20,120–162,885) | 44,082 (15,216–111,658) | 49,604 (19,681–120,749) | 50,746 (22,076–174,946) |
| Cost/cell (median) | $0.002921 | $0.002742 | $0.002018 | $0.003105 | $0.001997 |
| Wall ms (median) | 18,534 | 16,936 | 15,580 | 17,291 | 16,168 |
| First-prompt tok (median) | 3,875 | 4,052 | 4,150 | 3,992 | 4,447 |
| Search calls / discovery | 0/69 | 0/62 | 0/52 | 0/47 | 0/45 |
| Shell segments (sum) | 618 | 628 | 460 | 337 | 435 |
| Repeated results (sum) | 4 | 1 | 1 | 0 | 0 |

### tooling (9 cells per arm)

| Metric | A | SRD | SED | SBS | SMIN |
|---|---|---|---|---|---|
| Verified | 9/9 | 9/9 | 8/9 | 8/9 | 9/9 |
| Spend | $0.012362 | $0.009866 | $0.010435 | $0.012484 | $0.011264 |
| Cost / verified | $0.001374 | $0.001096 | $0.001304 | $0.001561 | $0.001252 |
| Turns (median) | 4 | 4 | 4 | 4 | 4 |
| Tokens (median; range) | 21,768 (13,495–34,171) | 19,128 (14,829–34,088) | 21,788 (15,423–29,804) | 18,791 (9,984–29,530) | 21,497 (14,747–47,451) |
| Cost/cell (median) | $0.001121 | $0.001080 | $0.001233 | $0.001176 | $0.000988 |
| Wall ms (median) | 8,132 | 8,514 | 8,394 | 9,537 | 7,806 |
| First-prompt tok (median) | 3,812 | 3,987 | 4,085 | 3,930 | 4,395 |
| Search calls / discovery | 0/19 | 0/16 | 0/17 | 0/16 | 0/11 |
| Shell segments (sum) | 98 | 78 | 76 | 35 | 66 |
| Repeated results (sum) | 0 | 0 | 0 | 0 | 0 |

### combined (21 cells per arm)

| Arm | ReplaceTools | Verified | Spend | Cost / verified | vs A | vs SMIN |
|---|---|---|---:|---:|---:|---:|
| A | — (native) | 20/21 | $0.063146 | $0.003157 | — | +22.4% |
| SRD | `[read]` | 21/21 | $0.053721 | $0.002558 | −19.0% | −0.8% |
| SED | `[edit]` | 20/21 | $0.041980 | $0.002099 | −33.5% | −18.6% |
| SBS | `[bash]` | 20/21 | $0.052465 | $0.002623 | −16.9% | +1.7% |
| SMIN | `[read, edit, bash]` | 20/21 | $0.051556 | $0.002578 | −18.3% | — |

First-prompt decomposition is mechanical and additive. Against A, the single
replacements add a median of ~177 tok (`SRD`, read), ~275 tok (`SED`, edit) and
~117 tok (`SBS`, bash); their sum (~569 tok) is SMIN's gap (~572 workflow /
~583 tooling). Each arm's first-prompt range spans <120 tok. So the prefix
price list is: read ≈ 180, edit ≈ 275, bash ≈ 120 tokens per request.

## Paired per-task deltas (median of 3 reps, variant − reference)

Cost deltas in USD; turns are median turn deltas.

### vs A

| Task | SRD Δcost | SRD Δturns | SRD Δtok | SED Δcost | SED Δturns | SED Δtok | SBS Δcost | SBS Δturns | SBS Δtok |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| autotest-tdd-fix-normal | +0.000256 | 0 | +756 | +0.000323 | +1 | +8,818 | +0.000187 | 0 | +1,161 |
| autotest-tdd-refactor-normal | +0.000613 | +1 | +5,426 | +0.000124 | 0 | +724 | +0.000910 | +1 | +8,030 |
| git-history | +0.000056 | +1 | +4,977 | −0.000102 | +1 | +5,440 | +0.000082 | +1 | +4,694 |
| repo-express-impl-timeout | +0.001116 | 0 | +11,181 | −0.000722 | −1 | −25,350 | −0.000122 | +1 | +24,021 |
| tooling-read-large | −0.000023 | 0 | −83 | +0.000145 | +1 | +8,036 | +0.000389 | 0 | +4,851 |
| tooling-rewrite-bulk | −0.000666 | 0 | −3,197 | −0.000800 | 0 | −4,776 | +0.000136 | −1 | −6,406 |
| workflow-hono-middleware-split | −0.000999 | −2 | −40,145 | −0.004559 | −1 | −106,320 | −0.004715 | −2 | −117,775 |

### vs SMIN

| Task | SRD Δcost | SRD Δturns | SRD Δtok | SED Δcost | SED Δturns | SED Δtok | SBS Δcost | SBS Δturns | SBS Δtok |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| autotest-tdd-fix-normal | −0.000318 | −2 | −14,793 | +0.000014 | −1 | −10,115 | −0.000275 | −2 | −15,140 |
| autotest-tdd-refactor-normal | +0.000491 | 0 | +710 | −0.000254 | 0 | −2,251 | +0.000289 | 0 | +216 |
| git-history | +0.000207 | +1 | +3,079 | +0.000153 | +1 | +2,823 | +0.000228 | +1 | +3,062 |
| repo-express-impl-timeout | +0.001364 | +2 | +42,118 | +0.000571 | +1 | +17,045 | −0.000108 | +2 | +3,082 |
| tooling-read-large | +0.000150 | 0 | −1,407 | +0.000251 | +1 | +7,465 | +0.000338 | 0 | +1,658 |
| tooling-rewrite-bulk | −0.000932 | −1 | −7,983 | −0.000562 | −1 | −7,911 | −0.000692 | −1 | −8,971 |
| workflow-hono-middleware-split | +0.000421 | 0 | −12,061 | −0.000311 | +1 | +12,755 | +0.001091 | +1 | +23,722 |

Paired cost signs over all 21 task×rep pairs: SRD−A positive in 12, SED−A in
11, SBS−A in 13 (median positive on 6 of 7 tasks); against SMIN, SRD positive
in 12, SED in 11, SBS in 11. No ablation arm's paired cost is consistently
negative against either reference. The combined cost-per-verified advantages
in the table above are carried by `workflow-hono-middleware-split`, whose
paired deltas swing by dollars-thousandths between reps: A itself produced
the run's largest cell there (432,129 tokens) and its one `verified-fail`,
while every ablation arm's median there is $0.0010–0.0047 below A's. Strip
that one task and each arm's median paired cost vs A is positive on most
remaining tasks — the prefix is being charged on every small task and repaid
nowhere reliably.

## Between-repetition spread (variability, S34)

- Tokens span one to two orders of magnitude within an arm (workflow to
  432,129 for A; tooling 9,984–47,451); medians move ±20% on noise alone.
- All success differences are single cells (≤1 discordant pair), so no
  non-inferiority is *established* at n = 21/arm (S34) — point values only.
- First-prompt tokens stay tight (<120 tok span/arm), so prefix prices are
  mechanical; their sum matching SMIN's ~570-tok gap confirms the gap was
  exactly these three prefixes.
- Search adoption is 0 everywhere (A 0/88 … SMIN 0/56 discovery calls).
  `SBS` cuts shell segments hardest (372 vs A's 716) with no success benefit;
  repeated results are negligible outside A's workflow cells.

## Failure causes (every non-pass cell classified)

| Cause | A | SRD | SED | SBS | SMIN |
|---|---:|---:|---:|---:|---:|
| verifier fail | 1 | 0 | 1 | 1 | 0 |
| turn limit | 0 | 0 | 0 | 0 | 0 |
| inactivity timeout | 0 | 0 | 0 | 0 | 1 |
| provider error | 0 | 0 | 0 | 0 | 0 |
| runner error | 0 | 0 | 0 | 0 | 0 |
| verified-pass | 20 | 21 | 20 | 20 | 20 |

The four failures: `workflow-hono-middleware-split` A rep 1 (verified-fail);
`repo-express-impl-timeout` SMIN rep 1 (`inactivity-timeout`, 120 s stall, host
killed); `tooling-read-large` SED rep 1 (verified-fail — a read answer, where
SED's edit replacement is not the tool in question); `tooling-rewrite-bulk` SBS
rep 2 (verified-fail, old identifier remains). Each keeps its cost in the numerator
of cost per verified success (S34). Pairs are complete (12/12 and 9/9), nothing dropped.

## Verdict per replacement arm (pre-set margins: 5 pp success, +10% cost)

Success point values are within 5 pp of both references for every arm
(combined: SRD +4.76 pp vs A/SMIN, SED and SBS equal to A), so no arm breaches
the success margin as a point value — but at one discordant cell this is
inconclusive, not established (see ceiling caveat). Cost verdicts therefore
turn on the paired pattern, not only the combined point value.

- **SRD (read, ~177 tok) — suspect.** Combined cost per verified −19.0% vs A
  and −0.8% vs SMIN, inside both margins in both suites, and the only arm at
  21/21. But paired median cost vs A is positive on 5 of 7 tasks (12/21 signs)
  and vs SMIN on 4 of 7: dropping SMIN's edit+bash prefixes (~390 tok/request)
  does not make SRD reliably cheaper than SMIN. Its edge over A rests on A's
  one failure cell and the hono swing. Not shown to repay; not shown to lose.
- **SED (edit, ~275 tok) — suspect, the strongest candidate.** Cheapest combined
  cost per verified (−33.5% vs A, −18.6% vs SMIN), inside the +10% margin in
  every suite×reference cell, and the only arm whose paired medians vs A are
  negative on a majority (4 of 7). Against that: the tooling failure above,
  paired signs split vs both references (11 positive of 21 vs each), and the
  largest prefix. Consistent with edit earning its place, and with pure noise.
  This corpus cannot separate them.
- **SBS (bash, ~117 tok) — reject.** Cheapest prefix, yet the only arm that
  breaches a margin: tooling cost per verified +13.6% vs A (over the +10% limit),
  with a verified-fail on `tooling-rewrite-bulk` rep 2 where A and SMIN pass 3/3.
  Paired median cost vs A is positive on 6 of 7 tasks (13/21 signs); its combined
  −16.9% vs A is entirely the hono swing. The `workdir` convenience is repaid by
  no measured win, and far fewer shell segments do not convert to success or cost.

**Which replacements justify their prefix? None demonstrably on this corpus.**
The prefixes are priced exactly (read ≈ 180, edit ≈ 275, bash ≈ 120 tok/request,
summing to SMIN's ~570-tok gap) and no replacement reliably repays its price in
paired cost or turns at ceiling; edit's point estimates lean positive in every cut,
bash breaches a margin. Of SMIN's ~570 tok/request over native, bash's ~120 tok
has no measured return at all.

## Ceiling caveat and the discriminating task needed

These suites ran 101/105 verified (96% of cells; 98% in the surface screen's
84 cells) — success barely varies, so a 5 pp non-inferiority margin is
untestable at 21 cells/arm and every cost-per-verified difference is one
failure cell away from flipping sign. No promotion decision can rest on this
evidence (S34: record "inconclusive" with insufficient samples). Before any
replacement is kept or dropped on success grounds, the corpus needs
discriminating tasks where success varies and each replacement's added form is
the short path (native plausibly failing or taking far more turns): (1) batch-read
— dozens of ranges across large files (`reads[]` decisive); (2) multi-file edit —
the same change in 6–10 files (one `files[]` call vs many native edits);
(3) nested-workdir shell work (per-call `workdir` vs `cd` chains, SBS's control); (4) a search-demanding task before any search-removal promotion.
Each needs enough repetitions (more than 3 if spread stays this wide) for the
paired CI to exclude the 5 pp / +10% margins, plus quota-truth (S19) and
retrieval-quality measurements, still unmeasured.

## Next hypothesis

Next single-variable test (S31): the trio minus bash — `[read, edit]` only —
against SMIN and A on the discriminating corpus above. Bash's ~120 tok/request
is the one prefix with a margin breach and no measured return; read+edit is
the combination whose prefixes (~450 tok combined) the corpus above cannot
yet justify or condemn. If `[read, edit]` matches SMIN on success at lower
paired cost on tasks where batch read and multi-file edit actually vary, drop
bash from the shipped replacement set; if it does not, the remaining
hypothesis is that none of the three prefixes pays on realistic tasks and the
shipped surface should fall back toward native tools with the replacements
kept opt-in. Quota truth (S19), retrieval quality and cache state remain
unmeasured as before.
