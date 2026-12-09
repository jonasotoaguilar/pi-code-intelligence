# Non-code retrieval (B01, offline half)

Status: offline measurement of the non-code fixture corpus. No model call, no network, no paid
inference. Every call below ran on a disposable copy of a committed synthetic repository, and the
runner removed every copy it created.

- Date of the recorded run: 2026-12-09
- Host: Node v22.23.3, linux x64 (8 CPUs)
- Package: pi-code-intelligence@0.1.0 at commit `ef8655c (working tree not clean)`
- `codegraph`: 1.6.5 (exit 0)
- ripgrep: ripgrep 14.1.1 (exit 0)
- git: git version 2.47.3 (exit 0)
- Fixture sha256: `187ed54d0aa18023dcc96885b7a4002014665464ac1ae0a3cb360a19957859ff`
- Gold corpus sha256: `ac3efd92f7be6faa6d9520bd080b8923c4e6d4cc023ab200ca14fe076f24359e`
- Runner wall time: 29 s; fixture copies created and removed: 2
- CodeGraph index on the indexed copy: yes (indexed)
- Token budget: 2000 estimated tokens (bytes/4) per call
- Repetitions per query: 3; metrics are scored from the first, and latency is the median of the repetitions

## 1. Method

One `explore` call per query, composed as the Pi adapter composes it while
`features.knowledgeRetrieval` is on: the `createKnowledgeProvider()` instance plus the `content`
selector merged as #23, beside the production structural (`codegraph`) and textual (`ripgrep`)
providers. Provider calls are counted by wrappers inside the runner, so a call count is an
observation and not a re-derivation from the result.

The corpus is `benchmarks/fixtures/non-code-repo`: a small hand-written service repository (code,
documentation, configuration, a long repetitive reference, an irrelevant README, two malformed
configuration files and Spanish, Portuguese and Japanese pages). Each of the twelve BENCHMARKS
§10.1 fixture classes has at least one pinned query; the gold is the exact evidence, verified
against the committed bytes by `tests/unit/benchmarks/non-code-gold.test.ts`.

Classes whose gold includes code run on a copy with a CodeGraph index; the other classes run on a
copy that was never indexed, which is the `docs-only` class's stated condition (a documentation
answer with the structural provider uninitialized). The worktree-mutation checks create their own
copies and are listed in §5.

Metrics, computed per query and then per class (classes are never pooled silently):

- **recall@k**: section/property-level gold evidence reached in the first `k` returned items, using
  the same overlap rule as the Stage A retrieval report, and `R@5`, `R@10`, `P@10` and MRR come from
  the same helpers (`benchmarks/retrieval/metrics.ts`), not a second metrics path.
- **span accuracy**: returned spans whose file, range and bytes are exactly the annotated bytes,
  divided by returned spans. A near miss is zero, and that is the point of the metric. A query
  that returned no span is not scored here; its abstention outcome covers it.
- **required-evidence coverage**: required gold evidence present inside the shared budget
  (the prefix whose cumulative estimated cost stays inside 2 000 tokens).
- **routing precision**: whether the kind this query needs led the answer; `withheld` reports the
  code-only queries that returned no non-code evidence at all.
- **redundancy**: returned locations that repeat an earlier location, and the repeats whose exact
  bytes appear under a different content kind.
- **provider calls**: structural, textual and knowledge calls per query, with knowledge extraction
  counts split by the content kind the provider classified for the path it extracted.
- **latency**: wall time of the call, including extraction and parsing.

## 2. Per fixture class

`routing precision` is the parenthesised count of routed queries over all queries in the class;
`withheld` counts code-only queries that returned no non-code evidence. The `worktree-mutation`
class is measured by the hard checks in §5, not by a scored query, so its row has no queries.

| Fixture class | queries | R@5 | R@10 | P@10 | span accuracy | required coverage | expected-kind lead | withheld | redundancy | knowledge calls | structural | textual | p50 ms | est. tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| code-only | 1 | 1.00 | 1.00 | 0.33 | 0.33 | 1.00 | 1.00 (1/1) | 1/1 | 0.33 | 0 | 2 | 0 | 1603 | 81 |
| docs-only | 1 | 1.00 | 1.00 | 0.60 | 0.00 | 1.00 | 1.00 (1/1) | 0/0 | 0.00 | 2 | 0 | 2 | 204 | 40 |
| config-only | 1 | 1.00 | 1.00 | 0.11 | 0.00 | 1.00 | 1.00 (1/1) | 0/0 | 0.00 | 2 | 0 | 3 | 262 | 72 |
| mixed | 1 | 0.67 | 1.00 | 0.71 | 0.00 | 1.00 | 1.00 (1/1) | 0/0 | 0.00 | 3 | 3 | 2 | 2187 | 54 |
| ambiguous | 1 | 1.00 | 1.00 | 0.33 | 0.00 | 1.00 | 1.00 (1/1) | 0/0 | 0.00 | 2 | 0 | 2 | 204 | 72 |
| contradictory | 1 | 0.50 | 0.50 | 0.10 | 0.08 | 1.00 | 1.00 (1/1) | 0/0 | 0.00 | 2 | 3 | 2 | 2212 | 146 |
| long-repetitive | 1 | 1.00 | 1.00 | 0.30 | 0.00 | 1.00 | 1.00 (1/1) | 0/0 | 0.00 | 2 | 0 | 2 | 209 | 80 |
| adversarial-readme | 1 | 1.00 | 1.00 | 0.10 | 0.00 | 1.00 | 1.00 (1/1) | 0/0 | 0.00 | 4 | 0 | 2 | 244 | 88 |
| parser-failure | 2 | — | — | — | — | — | 1.00 (2/2) | 0/0 | 0.00 | 4 | 0 | 4 | 193 | 24 |
| no-match | 1 | — | — | — | — | — | — | 0/0 | 0.00 | 1 | 0 | 2 | 181 | 0 |
| worktree-mutation | 0 | — | — | — | — | — | — | — | — | — | — | — | — | — |
| multilingual | 5 | 0.80 | 0.80 | 0.62 | 0.13 | 0.80 | 1.00 (4/5) | 0/0 | 0.00 | 8 | 0 | 7 | 184 | 21 |

## 3. Per expected content kind

| Expected kind | queries | R@10 | span accuracy | required coverage | expected-kind lead | p50 ms | knowledge calls/query |
| --- | --- | --- | --- | --- | --- | --- | --- |
| code | 3 | 0.83 | 0.14 | 1.00 | 1.00 | 2187 | 1.67 |
| docs | 8 | 0.86 | 0.00 | 0.86 | 1.00 | 184 | 1.88 |
| config | 5 | 1.00 | 0.10 | 1.00 | 1.00 | 199 | 2.00 |

## 4. Per-query appendix

| Query | class | expected kind | kinds asked | items | R@10 | span | required | lead | expected lead | abstain | extraction states | knowledge calls (discover/docs/config) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| nc01-code-only-refresh-session | code-only | code | — | 3 | 1.00 | 0.33 | 1/1 | code | yes | — | — | 0/0/0 |
| nc02-docs-only-rotation-grace | docs-only | docs | docs | 5 | 1.00 | 0.00 | 1/1 | docs | yes | — | — | 1/1/0 |
| nc03-config-only-shutdown-timeout | config-only | config | config | 9 | 1.00 | 0.00 | 1/1 | config | yes | — | — | 1/0/1 |
| nc04-mixed-backoff-ceiling | mixed | code | docs+config | 7 | 1.00 | 0.00 | 3/3 | code | yes | — | — | 1/1/1 |
| nc05-ambiguous-worker-limits | ambiguous | docs | docs | 9 | 1.00 | 0.00 | 1/1 | docs | yes | — | — | 1/1/0 |
| nc06-contradictory-retry-attempts | contradictory | code | docs+config | 12 | 0.50 | 0.08 | 2/2 | code | yes | — | — | 1/1/0 |
| nc07-long-repetitive-retry-ceiling | long-repetitive | docs | docs | 10 | 1.00 | 0.00 | 1/1 | docs | yes | — | — | 1/1/0 |
| nc08-adversarial-readme-crowding | adversarial-readme | docs | docs | 11 | 1.00 | 0.00 | 1/1 | docs | yes | — | candidate-limited | 1/3/0 |
| nc09-parser-failure-json | parser-failure | config | config | 3 | 0.00 | 0.00 | 0/0 | config | yes | — | parse-failed | 1/0/1 |
| nc10-parser-failure-yaml | parser-failure | config | config | 3 | 0.00 | 0.00 | 0/0 | config | yes | — | — | 1/0/1 |
| nc11-no-match-kubernetes | no-match | docs | docs | 0 | 0.00 | 0.00 | 0/0 | — | no | correct | — | 1/0/0 |
| nc12-multilingual-spanish-question | multilingual | config | config | 9 | 1.00 | 0.00 | 1/1 | config | yes | — | — | 1/0/1 |
| nc13-multilingual-spanish-key-path | multilingual | config | config | 2 | 1.00 | 0.50 | 1/1 | config | yes | — | — | 1/0/1 |
| nc14-multilingual-japanese-path | multilingual | docs | docs | 1 | 1.00 | 0.00 | 1/1 | docs | yes | — | — | 1/1/0 |
| nc15-multilingual-japanese-prose | multilingual | docs | — | 0 | 0.00 | 0.00 | 0/1 | — | no | false-abstention | — | 0/0/0 |
| nc16-multilingual-portuguese-path | multilingual | docs | docs+config | 1 | 1.00 | 0.00 | 1/1 | docs | yes | — | — | 1/1/0 |

## 5. Worktree mutation (hard checks)

| Check | Query | Mutation | Passed | Observed |
| --- | --- | --- | --- | --- |
| mut-edit-doc | `response size limit documentation` | docs/limits.md: replaced 4 MiB with 8 MiB between the two calls | yes | before answered 4 MiB: true; after answered 8 MiB: true; after still answered 4 MiB: false |
| mut-delete-config | `gateway shutdown timeout setting` | config/gateway.json deleted between the two calls | yes | before named config/gateway.json: true; after named it: false; after files: README.md, src/gateway.ts |
| mut-rename-doc | `rotation grace window documentation` | docs/quickstart.md renamed to docs/quickstart-v2.md between the two calls | yes | before named docs/quickstart.md: true; after named the old path: false; after named the new path: true |
| mut-two-worktrees | `response size limit documentation` | a second worktree holds docs/limits.md with 8 MiB while the first holds 4 MiB | yes | first worktree answered 4 MiB: true; second worktree answered 8 MiB: true |

## 6. Parser failure (hard checks)

| Check | Malformed file | Typed failure reported | Whole-document lines only | Passed | Observed |
| --- | --- | --- | --- | --- | --- |
| nc09-parser-failure-json | config/broken/settings.json | yes | yes | yes | no evidence and a typed parse/unsupported state; fabricated spans: 0 |
| nc10-parser-failure-yaml | config/broken/queue.yaml | no | yes | yes | exact whole-document lines and no narrower claimed structure; fabricated spans: 0 |

## 7. Hard invariants

- Fabricated spans: 0 (must be zero).
- Worktree-mutation checks passed: 4/4.
- Parser-failure checks passed: 2/2.
- Abstention queries answered correctly: 1/2.
- Repetition determinism: 16/16 of queries returned identical locations on every repetition.
- Returned items: 85; byte-exact against gold: 3; repeated locations: 0 across a different kind.

## 8. What the run observed

- Required evidence was missing for 1 of 16 queries: nc15-multilingual-japanese-prose (0/1).
- No declared decoy file led an answer.
- Returned knowledge items: 15, spanning 14, 11, 107, 13, 117, 15, 2, 7 lines; span accuracy counts only a byte-exact range, so a whole-document item counts only when the gold range is that whole document.
- Code-only queries that received no non-code evidence: 1/1.
- Queries that needed non-code evidence and received none: nc15-multilingual-japanese-prose.
- Queries with non-code gold that never asked the knowledge provider: nc15-multilingual-japanese-prose (asked: nothing).
- Extraction states observed: nc08-adversarial-readme-crowding: candidate-limited; nc09-parser-failure-json: parse-failed.
- Fabricated spans (a range that does not exist in the copy): 0.

## 9. What this fixture cannot prove

- **One repository.** A single synthetic repository, hand-written for this measurement. Nothing here
  says how another layout, language, documentation style or configuration format behaves.
- **No model.** No model call ran, so this says nothing about task success, agent behaviour, turns,
  cost or whether an agent would act on the evidence it was given. The live layer that answers that
  is B03a, which needs its own budget and attempt cap and did not run.
- **No statistical claim.** The corpus has the queries listed above, one fixture and one repetition
  set; no confidence interval, significance test or non-inferiority margin applies. Differences of a
  few hundredths between classes are noise.
- **No policy comparison.** Each query pins its own `content` selector; the K0–K3 arms of
  BENCHMARKS §10.2 are a separate, unrun experiment, so this report does not promote `auto` or any
  other default.
- **Whole-document knowledge spans.** The shipped pipeline extracts a knowledge candidate without a
  selector, so a documentation or configuration answer is currently a whole-file span. Section- and
  property-level span accuracy therefore cannot pass for those kinds; the numbers measure the gap,
  and the section-level narrowing (`read section`/`key`, plan item A02) is not delivered.
- **English-only routing vocabulary.** The selector's documentation and configuration word lists are
  English. The multilingual queries measure the signals that do not depend on them (path, extension,
  key shape) and record the ones that do; they do not claim Japanese segmentation, transliteration or
  semantic understanding.
- **Estimates, not bills.** Tokens are `bytes/4` estimates of model-visible output, never tokenizer
  counts and never billed tokens. Latency is one host with warm filesystem caches, not a throughput
  benchmark.
- **Path-shaped slot ordering.** When discovery reports more resources than the extraction budget
  allows, the pool spends its slots on the resources whose own path names a queried term first.
  That rule is what keeps a large README from taking the slot the page that states the budget needs
  (nc08), and it is a proxy, not understanding: a page named after the topic that does not state the
  answer still ranks ahead of one that does.

## 10. Earlier findings, re-checked

The findings the previous recorded run reported, re-checked against this run's own numbers instead
of being dropped when the numbers move. `resolved` means this run no longer shows the finding;
`open` means it still does, and the observation column states what this run saw. A query this run
did not measure (`--only`) is reported as `not measured`, never as resolved.

| Earlier finding | Query | Observed in this run | Status |
| --- | --- | --- | --- |
| Required evidence was missing for nc08-adversarial-readme-crowding (0/1). | nc08-adversarial-readme-crowding | required evidence 1/1 inside the budget | resolved |
| A declared decoy led the answer for: nc08-adversarial-readme-crowding. | nc08-adversarial-readme-crowding | no declared decoy leads the answer (lead: docs) | resolved |
| nc08-adversarial-readme-crowding was reported candidate-limited while its required evidence was missing. | nc08-adversarial-readme-crowding | extraction states candidate-limited; required evidence 1/1 | resolved |
| Queries with non-code gold that never asked the knowledge provider: nc13-multilingual-spanish-key-path (asked: nothing), nc15-multilingual-japanese-prose (asked: nothing). | nc13-multilingual-spanish-key-path | asked config; 1 discovery call(s) | resolved |
| Queries with non-code gold that never asked the knowledge provider: nc13-multilingual-spanish-key-path (asked: nothing), nc15-multilingual-japanese-prose (asked: nothing). | nc15-multilingual-japanese-prose | asked nothing; 0 discovery call(s) | open |
| Required evidence was missing for nc15-multilingual-japanese-prose (0/1), and it received no non-code evidence. | nc15-multilingual-japanese-prose | required evidence 0/1; non-code evidence none | open |

