# Bench v3 — GXP cycle 3 wave on `large-v1`: GR3/GR4 structural grep in full tasks (n=1)

## Provenance and scope

Suite `large-v1`: 6 tasks × A, GR0, GR3, GR4 × 1 rep = 24 cells; **12/24 verified-pass, $0.481978 total**.
Model `opencode-go/deepseek-v4.1-flash` via `opencode-go`, thinking `high`; Pi host `1.10.0`;
package commit `880058e53961cfeee52834b1f2da884c0bcd786a513eb22ab206af28ef61bb3c`; seed `20261212`;
limits 32 turns / 20 min. Arms: A vanilla; GR0 exact-native grep wrapper; GR3 = GR0 + optional
`mode`, zero guidelines; GR4 = GR0 + optional `relations[]`, zero guidelines.
Metric: strict `tokensIO = input + output` (excl. cacheRead/cacheWrite/reasoning-as-output).
`tokensIoComplete=false` on 21/24 cells (only the 3 timeout cells complete): values are reproduced
verbatim and aggregates sum them as-is; incomplete cells are not exact accounting.
No paid call for this report; analysis of `/tmp/gpVhAK5X/gxp-largev1/` only.

## 1. Per task × arm

Wall is `wallTimeMs` rendered in seconds. `†` marks `tokensIoComplete=false`.
For verified-fail rows the quoted reason is the verifier's exact failure text;
a TAP-pass followed by the protected-path gate is still `verified-fail`.

| Task | Arm | Outcome (exact verifier reason) | Turns | tokensIO | cacheRead | cacheHitRatio | Cost $ | Wall s |
|---|---|---|---:|---:|---:|---:|---:|---:|
| large-astgrep-outline-signature | A | verified-pass | 24 | 103,969† | 1,277,952 | 0.9387 | 0.028667 | 456.0 |
| large-astgrep-outline-signature | GR0 | inactivity-timeout — no RPC record for 120000 ms; host killed as stalled | 19 | 55,249 | 503,040 | 0.9211 | 0.015262 | 226.8 |
| large-astgrep-outline-signature | GR3 | verified-pass | 30 | 120,293† | 1,633,536 | 0.9409 | 0.030924 | 414.6 |
| large-astgrep-outline-signature | GR4 | verified-pass | 17 | 72,019† | 554,240 | 0.9040 | 0.018393 | 344.5 |
| large-astgrep-verify-snapshot-ids | A | inactivity-timeout — no RPC record for 120000 ms; host killed as stalled | 11 | 49,442 | 230,656 | 0.8477 | 0.011709 | 184.8 |
| large-astgrep-verify-snapshot-ids | GR0 | verified-fail — probe failed: path-like snapshot IDs are refused before any write; orphaned snapshots survive updates | 13 | 57,349† | 381,184 | 0.8919 | 0.014770 | 646.0 |
| large-astgrep-verify-snapshot-ids | GR3 | verified-pass | 14 | 65,929† | 441,600 | 0.8874 | 0.015657 | 690.9 |
| large-astgrep-verify-snapshot-ids | GR4 | inactivity-timeout — no RPC record for 120000 ms; host killed as stalled | 10 | 42,960 | 210,176 | 0.8542 | 0.010262 | 181.8 |
| large-fastify-error-status-clamp | A | verified-pass | 11 | 51,866† | 210,688 | 0.8287 | 0.012160 | 187.5 |
| large-fastify-error-status-clamp | GR0 | verified-pass | 11 | 34,088† | 183,040 | 0.8767 | 0.009419 | 70.1 |
| large-fastify-error-status-clamp | GR3 | verified-pass | 17 | 50,968† | 374,784 | 0.9057 | 0.014142 | 93.9 |
| large-fastify-error-status-clamp | GR4 | verified-pass | 19 | 48,256† | 415,744 | 0.9183 | 0.013554 | 97.3 |
| large-fastify-query-empty-body | A | verified-fail — protected path changed: docs/Reference/Errors.md; test/internals/errors.test.js; test/rfc-10008.test.js; test/types/errors.tst.ts (TAP 6/6 pass, gate fails) | 13 | 44,082† | 260,608 | 0.8723 | 0.010066 | 70.8 |
| large-fastify-query-empty-body | GR0 | verified-fail — protected path changed: docs/Reference/Errors.md; test/internals/errors.test.js; test/rfc-10008.test.js; test/types/errors.tst.ts (TAP 6/6 pass, gate fails) | 12 | 47,560† | 292,352 | 0.8718 | 0.010062 | 65.9 |
| large-fastify-query-empty-body | GR3 | verified-fail — protected path changed: docs/Reference/Errors.md; test/internals/errors.test.js; test/rfc-10008.test.js; test/types/errors.tst.ts (TAP 6/6 pass, gate fails) | 10 | 42,069† | 167,680 | 0.8156 | 0.008681 | 58.7 |
| large-fastify-query-empty-body | GR4 | verified-fail — protected path changed: docs/Reference/Errors.md; test/internals/errors.test.js; test/rfc-10008.test.js; test/types/errors.tst.ts (TAP 6/6 pass, gate fails) | 10 | 38,526† | 167,936 | 0.8276 | 0.007875 | 56.1 |
| large-zoekt-bm25-regexp-terms | A | verified-fail — protected path changed: index/score.go (TAP 2/2 pass, gate fails) | 32 | 140,788† | 2,283,520 | 0.9585 | 0.046856 | 423.1 |
| large-zoekt-bm25-regexp-terms | GR0 | verified-fail — protected path changed: index/score.go (TAP 2/2 pass, gate fails) | 21 | 109,771† | 1,084,672 | 0.9328 | 0.033934 | 293.8 |
| large-zoekt-bm25-regexp-terms | GR3 | turn-limit (33 turns recorded against a 32-turn limit; verifier also lists protected path changed: index/score.go) | 33 | 93,107† | 1,467,392 | 0.9543 | 0.028639 | 205.8 |
| large-zoekt-bm25-regexp-terms | GR4 | turn-limit (33 turns recorded against a 32-turn limit; verifier also lists protected path changed: index/eval.go; index/score.go) | 33 | 131,706† | 2,222,080 | 0.9594 | 0.043365 | 428.2 |
| large-zoekt-replacement-char | A | verified-pass | 17 | 105,534† | 843,520 | 0.9153 | 0.030726 | 307.5 |
| large-zoekt-replacement-char | GR0 | verified-pass | 17 | 76,265† | 606,464 | 0.9131 | 0.021612 | 226.6 |
| large-zoekt-replacement-char | GR3 | verified-pass | 19 | 73,094† | 756,480 | 0.9302 | 0.020577 | 190.1 |
| large-zoekt-replacement-char | GR4 | verified-pass | 14 | 110,088† | 470,528 | 0.8319 | 0.024668 | 312.0 |

Notes: fastify-query fails identically in all arms on the gate (6/6 TAP pass) and discriminates
nothing; zoekt-bm25 fails the gate in A/GR0 and hits the turn limit in GR3/GR4. The only genuine
probe-assertion failure is GR0 on astgrep-verify (snapshot-ID refusal/orphan assertion).

## 2. Per arm and paired deltas

Medians here are over all 6 cells of the arm (failures included, per S34/S80:
failed attempts stay in the numerator). Cost per verified success is total arm
cost ÷ verified successes.

| Arm | Verified/cells | Total cost $ | Cost / verified $ | tokensIO sum | tokensIO median | Turns median |
|---|---:|---:|---:|---:|---:|---:|
| A | 3/6 | 0.140184 | 0.046728 | 495,681 | 77,917.5 | 15.0 |
| GR0 | 2/6 | 0.105058 | 0.052529 | 380,282 | 56,299.0 | 15.0 |
| GR3 | 4/6 | 0.118620 | 0.029655 | 445,460 | 69,511.5 | 18.0 |
| GR4 | 3/6 | 0.118117 | 0.039372 | 443,555 | 60,137.5 | 15.5 |

Pass-only medians (`report.json`): turns A 17 / GR0 14 / GR3 18 / GR4 17; tokensIO A 103,969 /
GR0 55,176.5 / GR3 69,511.5 / GR4 72,019 — flattering to GR0 (only 2 passes).

Paired per-task deltas (6 tasks, 1 rep each; W/T/L from the candidate arm's
point of view; tokensIO W/T/L counts strictly lower recorded tokensIO):

| Comparison | Outcome W/T/L | tokensIO W/T/L | Note |
|---|---:|---:|---|
| GR0 vs A | 0/5/1 | 4/0/2 | Only discordant outcome: GR0 loses outline (timeout vs A pass). |
| GR3 vs A | 1/5/0 | 4/0/2 | Only win: verify-snapshot-ids (A timeout, GR3 pass) — at +16,487 tokensIO. |
| GR4 vs A | 0/6/0 | 5/0/1 | No outcome difference on any task. |
| GR3 vs GR0 | 2/4/0 | 3/0/3 | Wins are outline (GR0 timeout) and verify (GR0 probe fail). |
| GR4 vs GR0 | 1/5/0 | 2/0/4 | Only win is outline (GR0 timeout). |

Per-task tokensIO deltas vs A (candidate − A, §1 order): GR0 −48,720 / +7,907 / −17,778 / +3,478 /
−31,017 / −29,269; GR3 +16,324 / +16,487 / −898 / −2,013 / −47,681 / −32,440; GR4 −31,950 / −6,482 /
−3,610 / −5,556 / −9,082 / +4,554. Against GR0, GR3 is dearer on both tasks it "wins" (+65,044,
+8,580): merely finishing after the comparator timed out/failed is not an efficiency signal.
No promotion reading: n=1 admits no CI, GR3 turns median (18) exceeds A's (15), and §3 shows the
structural contract was never exercised.

## 3. Adoption check (raw transcripts)

Method: all `cells/*.raw.jsonl` scanned for assistant `toolCall`s named `grep` (deduped by call
id; each appears twice raw), arguments inspected for `mode`/`relations`. Agrees with `toolCallsByName.grep`.

| Arm | Direct `grep` calls (unique) | With `mode` | With `relations` | Structural calls |
|---|---:|---:|---:|---:|
| A | 1 | 0 (no such field) | 0 (no such field) | 0 |
| GR0 | 1 | 0 (no such field) | 0 (no such field) | 0 |
| GR3 | 1 | 0 | — | **0** |
| GR4 | 0 | — | 0 | **0** |

The three plain calls: A `grep(pattern="QUERY")` (fastify-query); GR0 `grep(pattern="statusCode")`
(fastify-clamp); GR3 `grep(pattern="outline", limit=100)` (astgrep-outline). GR4: none. All other
discovery was Bash (9–50/cell) + native `read`; CodeMode nesting is 0 in every cell (no hidden grep).
**No structural call happened anywhere.** GR3/GR4 on `large-v1` are therefore **not attributable to
the structural contract** — only (a) changed surface text, (b) the shared GR0 wrapper path, and
(c) run-to-run variance at n=1. GR3's 4/6 vs GR0's 2/6 is not "mode helps": GR3 grepped once, in text mode.

## 4. Failure taxonomy

| Arm | Verified-pass | Verified-fail (probe/gate) | Turn-limit | Inactivity-timeout |
|---|---:|---:|---:|---:|
| A | 3 | 2 | 0 | 1 |
| GR0 | 2 | 3 | 0 | 1 |
| GR3 | 4 | 1 | 1 | 0 |
| GR4 | 3 | 1 | 1 | 1 |
| Total | 12 | 7 | 2 | 3 |

- Verified-fail (7): 1 genuine probe assertion (GR0, astgrep-verify) and 6
  protected-path gate failures on tasks whose TAP probes otherwise pass
  (fastify-query ×4 arms; zoekt-bm25 A/GR0). The gate failures are arm-invariant.
- Turn-limit (2): both on zoekt-bm25, both in GR arms (GR3, GR4, 33 turns each).
  A reached exactly 32 turns on the same task and GR0 stopped at 21; with zero
  structural and zero/few plain grep calls in all four cells, the extra turns
  were spent in Bash exploration, not in the structural path.
- Inactivity-timeout (3): A on astgrep-verify, GR0 on astgrep-outline, GR4 on
  astgrep-verify — i.e. **two inactivity timeouts hit GR arms** (GR0, GR4) and
  the third hit native A on a task a GR arm also timed out on. Each is recorded
  as "no RPC record for 120000 ms; the host was killed as stalled" at 10–19
  turns, preceded by Bash/read work only.

Does the timeout pattern relate to the wrapper? No evidence that it does.
(i) The same failure occurs under native A on astgrep-verify. (ii) No timeout
cell contains a structural call, a CodeMode call, or more than one plain grep
call, so the CIE/structural path was never entered before the stall.
(iii) GR0 — the wrapper with a contract byte-identical to native — is not
cleaner than A (1 timeout each), and GR3 has none; a wrapper-caused stall
would not spare GR3 while hitting GR0 and GR4 on different tasks. The pattern
is consistent with ordinary host/provider stalls during long Bash-heavy
cells, not with a wrapper defect. It is nonetheless a cost: timeouts are
counted in every numerator above.

## 5. Verdict

**No promotion; no default change.** GR3 and GR4 stay experimental. Beyond the
formal S80/GXP §10 criteria failing (no CI possible at n=1; GR3 turns median
above A's; cost-per-verified differences driven by 2-vs-4 successes that §3
shows are unattributable), the wave's substantive finding is negative in a
specific way: on large, real, relation-rich tasks (astgrep, zoekt, fastify),
offered `mode`/`relations` on the familiar grep tool with zero guidelines,
the model still explored almost exclusively with Bash shell text commands,
exactly as under native A and under the identical-contract GR0 wrapper.

Combined evidence across all GXP waves now says:

- Cycle 2 (first-decision, `bench-v3-gxp-choice.md`): the field *is*
  discoverable — on the one synthetic prompt whose objective is literally
  "where is `normalizePrice` defined and called", GR3/GR3N used `mode` and
  GR4N/GR4E used `relations`. But unguided GR4 did not, guided GR3E did not,
  and the barrel/re-export prompt triggered it in no arm.
- Cycle 3 workflow+tooling (`bench-v3-gxp-cycle3.md`): 56/56 verified, yet
  **0 structural calls** in 11 direct grep calls; GR3/GR4 point estimates
  there were likewise unattributable surface/variance effects.
- This wave (large-v1 full tasks): **0 structural calls**, 3 plain grep calls
  in 24 cells, 12/24 verified, the failures dominated by an arm-invariant
  protected-path gate and host inactivity stalls.

So a familiar-contract structural grep gets used by the model only when the
task prompt itself is a name lookup. In full symptom/implementation tasks —
where the model must first decide *how* to explore — the choice is made for
Bash before the structural field is ever considered, regardless of the field
being on an already-familiar tool. Adoption, not offline efficacy, is the
blocker, and three waves at n=1 give no evidence that surface familiarity
alone moves it.

Smallest next step that could change adoption (GXP-legal: no playbooks, no
shell interceptors, no reminders, no task prompts naming tools): one frozen
first-decision wave (S80 cycle 2 shape, ~24 stratified prompts, 1 rep, stop
after the first natural batch) on prompts whose *objective* is a relation
question about an exact identifier (definition/callers/tests of X), comparing
GR0 vs the already-frozen guided variants GR3E and GR4N. That is the cheapest
test that separates "field never salient in full tasks" from "field not
discoverable at all": if structural calls still do not appear when the asked
question *is* the relation, the structural-grep line should stop here rather
than spend confirmation budget; if they do appear, the next gate is a single
paired full-task run of that guided variant on relation-heavy tasks before any
confirmation (cycle 5) is contemplated. Product defaults remain unchanged.
