# Stage A output replay

A corpus of saved tool outputs with the facts a correct answer must still state, replayed through
`lib/output` (`shapeBashResult`) and through the real capture path (the `tool_result` hook plus a
session recall store). Nothing is executed: a replay applies parsers to saved text and reads the
store back, so an archived command is never re-run.

## Run

```bash
node benchmarks/replay/run.ts --out "$(mktemp -d)/replay"
```

The runner prints the report and writes `report.md` and `results.jsonl`. It creates its agent
directory and its throwaway workspace with `mkdtemp` under the OS temp directory (never the user's
agent dir), opens the recall store there, and removes both directories before it exits. It exits
non-zero when any invariant has a violation.

## Corpus

`corpus.ts` holds 38 cases:

- **captured** Git output from throwaway repositories (`git log --oneline`, long-format log,
  short status clean/dirty/renamed/detached, an empty repository, a quoted path), captured with
  `LC_ALL=C` so the text is English and reproducible;
- **captured** Vitest 5.1.2 output reused read-only from `tests/fixtures/outputs/vitest`
  (passing, 5-of-100 failures, two files that fail to load, duplicate test names, skipped/todo,
  nested describes);
- **hand-made** shapes: a partial capture that ends before the summary, a failed report behind
  exit 0, a timeout and an abort capture with no structured content, ANSI colour, CRLF, Unicode
  names, an unknown runner, a missing binary (127), empty output, and a list, pipeline, redirect,
  conditional and background script;
- **large** outputs past the 2000-line display limit: 2400 short-status entries and 3000 numbered
  lines. For these the corpus derives the `details.truncation` payload the host would report
  (`displayCut`) instead of hard-coding byte counts.

One case is replayed through `shapeBashResult` directly (`path: "direct"`): the hook derives the
capture level from the host payload, so only the pure entry point can express a declared
`captureLevel: "partial"` with a complete host payload.

## Invariants (all must be zero)

| Invariant | Meaning |
|---|---|
| `expected-rendering-missing` / `unexpected-rendering` | the pipeline shaped, or refused to shape, against the case |
| `lost-exit-state` | a rendered text does not state the execution status it was given |
| `unknown-exit-turned-success` | an interrupted call (no exit code) rendered as a success |
| `lost-failure` / `lost-diagnostic` | a failing test name or its exact diagnostic disappeared |
| `lost-suite-failure` | a file that failed to load disappeared |
| `wrong-counts` | exhaustive totals disagree with the captured summary |
| `claimed-exhaustive-totals` | a non-exhaustive capture claimed totals |
| `altered-opaque-output` | a compound, pipeline, redirect or unknown output changed at all |
| `phantom-recall-reference` | the text shows a recall id that points at nothing stored |
| `recall-reference-missing` | a case that must advertise stored bytes does not |
| `display-omission-missing` | a display cut was not reported, or reported wrong counts |
| `recall-bytes-mismatch` | the recovered final line, or the stored bytes, do not match exactly |

`checks.ts` is pure and is unit-tested with one deliberately broken observation per invariant
(`tests/unit/benchmarks/replay-checks.test.ts`), and every corpus case that needs no recall store
is replayed in `tests/unit/benchmarks/replay-corpus.test.ts`.

## Adding a case

Add a `ReplayCase` with the saved text (inline, a file under `captures/`, or a committed
fixture), the reported exit code and capture level, and the facts the answer must keep. If the
text is past the display limit, set `expect.recallReference` and the display cut is derived; do not
hand-write byte counts. Then run both the runner and `node --test tests/unit/benchmarks/`.
