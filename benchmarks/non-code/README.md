# Non-code retrieval benchmark (B01, offline half)

Offline measurement of the non-code retrieval capability: documentation and configuration evidence
through `explore`, with the knowledge provider (W03) and the `content` selector (A01). No model call,
no network, no paid inference.

The report this infrastructure produces is
[`benchmarks/reports/non-code-retrieval.md`](../reports/non-code-retrieval.md).

## Run

```bash
node benchmarks/non-code/run.ts --repeat 3 --out "$(mktemp -d)/non-code" \
  --report benchmarks/reports/non-code-retrieval.md
```

`--out` defaults to a fresh temp directory and receives `results.jsonl`, `manifest.json` and
`report.md`. `--report <path>` additionally writes the same markdown to an explicit path; it is
never implicit, and that is how the committed report is produced. `--only <substring>` narrows the
run to matching query ids and `--repeat <n>` sets the repetitions per query (default 3): metrics are
scored from the first repetition, latency is the median of all of them, and item-identity across
repetitions is reported.

To re-render the report of a finished run without running anything:

```bash
node benchmarks/non-code/report.ts --results <run-dir> [--out <report.md>]
```

Every call runs on a disposable copy of `benchmarks/fixtures/non-code-repo` created with
`mkdtemp` under the OS temp directory, behind `assertTempPath`. The runner never reads, indexes or
writes a real checkout, and it removes every copy it creates, including the second git worktree.

## Fixture

`benchmarks/fixtures/non-code-repo` is a small hand-written TypeScript service repository: code,
documentation, configuration, a long repetitive reference, a large irrelevant README, two malformed
configuration files, and Spanish, Portuguese and Japanese pages. One pinned query family per
fixture class of BENCHMARKS §10.1, sixteen queries in `gold.ts`:

| Class | Query | What it discriminates |
|---|---|---|
| code-only | `refreshSession` | a code answer, and the knowledge provider never called |
| docs-only | `rotation grace window documentation` | documentation answering with the structural provider uninitialized |
| config-only | `gateway shutdown timeout setting` | a property with no code definition behind it |
| mixed | `backoff ceiling` | one request needing an implementation, a documented constraint and a setting |
| ambiguous | `worker concurrency limits documentation` | a documentation signal whose authoritative number is configuration |
| contradictory | `retry attempts` | documentation that says three attempts, code that says five |
| long-repetitive | `retry ceiling documentation` | duplicate headings and repeated tables in a long reference |
| adversarial-readme | `connection pooling documentation` | a large README and three FAQ files that crowd the right document out of the extraction slots |
| parser-failure | `brokenRetryLimit setting`, `brokenQueueDepth setting` | malformed JSON and YAML: exact lines or a typed failure, never invented structure |
| no-match | `kubernetes ingress documentation` | abstention instead of a near-miss excerpt |
| worktree-mutation | four hard checks | edit, delete and rename between calls, and two worktrees with different bytes at one path |
| multilingual | Spanish question and key path, Japanese path and prose, Portuguese path | script-agnostic signals (path, extension, key shape) and the ones that are English-only |

Gold is the truth about the fixture, not a description of current behaviour: `nc15` is still
expected to miss today (a space-free prose question with no path, extension or key shape to route
on), and the report re-checks `nc08` and `nc13` — the crowded document pool and the camelCase key
path — in its own §10, where each earlier finding is stated as resolved or open instead of being
dropped.

## Gold

`gold.ts` holds the corpus. Every entry names a file, an inclusive line range and an anchor; a
configuration answer also names its key path (an RFC 6901 pointer for JSON, a dotted path for
YAML/TOML). `resolveGold` reads the exact bytes of each range from the committed fixture, so a score
compares bytes against bytes. `tests/unit/benchmarks/non-code-gold.test.ts` fails if a range leaves
its file, loses its anchor, loses a key path segment, or if a class loses its pinned query or its
deliberate defect (the duplicate heading, the malformed files, the README that sorts first).

## Metrics

Per query, then per class — never pooled across classes:

- **recall@k, P@10, MRR** — section/property level, using the Stage A helpers
  (`benchmarks/retrieval/metrics.ts`): `recallRanges`, `precisionRanges`, `reciprocalRank`,
  `budgetedPrefix`, `overlapsGold`. There is no second metrics path.
- **span accuracy** — returned spans whose file, range and bytes are exactly the annotated bytes,
  over returned spans. The denominator is returned items, so a whole-document answer cannot pass a
  section-level assertion.
- **required-evidence coverage** — required gold inside the shared 2 000 estimated-token budget.
- **routing** — whether the expected kind led the answer, plus the `withheld` count for code-only
  queries and the kinds the knowledge provider was actually asked for.
- **redundancy** — repeated locations and repeats whose bytes appear under a different content kind.
- **provider calls** — structural, textual and knowledge calls from wrappers around the real
  providers; extractions are attributed to the kind the provider classified for the path.
- **latency** — wall time of the call, including extraction and parsing.

Hard checks are not scored: fabricated spans must be zero, every worktree-mutation check must pass,
and a malformed file must answer with exact whole-document lines or a typed failure.

## Composition

Each query is one `explore` call composed as `lib/pi/index.ts` composes it while
`features.knowledgeRetrieval` is on: `createKnowledgeProvider()` plus `content`, beside the
production CodeGraph and ripgrep providers. Classes whose gold includes code run against a copy with
a CodeGraph index; the rest run against a copy that was never indexed, which is the `docs-only`
class's stated condition. Each query pins its own `content` selector, so this is not the K0–K3
policy comparison of BENCHMARKS §10.2.

## Not measured

No model is involved: nothing here says whether an agent would act on the evidence, which selector
should be the default, or what a run costs. One synthetic repository, no confidence interval, no
significance test. Tokens are `bytes/4` estimates, never tokenizer counts. Latency is one host with
warm filesystem caches.
