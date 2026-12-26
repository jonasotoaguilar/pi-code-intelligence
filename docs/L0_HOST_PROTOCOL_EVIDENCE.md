# L0 Host/Protocol Evidence (S13-L0, S12; task T6)

Status: L0 closed for the six inventoried items. One bounded deterministic test file
(`tests/integration/l0-host-protocol.test.ts`, 3 tests, offline, no host process, no model calls)
fills the gaps found; the rest was already covered and is cited, not duplicated (at most one test
per gap, per the delegation budget). Governing spec: `odd/tasks/context-engine-optimization.md`
S13 (L0 = "the harness itself is correct before any engine claim") and S12 (keep the useful runner
capabilities); level definition and reuse inventory: `docs/BENCHMARK_DESIGN_V3.md` sections 1-2.

## Coverage table

| # | L0 item | Covered by | Gap? |
|---|---|---|---|
| 1a | Tool registration (host sees each replaced name once, ours) | `tests/integration/request-surface/replacement-surface.test.ts` (a)-(g) with negative controls; `tests/integration/compat/same-name-replacement.test.ts` | No |
| 1b | Exposed tool schema property names | Root shape only: `tests/unit/pi/tools/schemas-root.test.ts` (plain object, no root union; exact names only for `edit`); payload bytes: `tests/unit/contracts/tool-payload.test.ts` | **Yes -> new test 1** |
| 2 | CodeMode/programmatic contract equality with the direct call | `tests/integration/compat/codemode-parity.test.ts` (real host: parallel reads, structural search, multi-file edit, failure, gate-on canonical objects, annotation route difference) | No |
| 3a | `prepareArguments` legacy normalization behaviour | `tests/unit/pi/tools/read-batch.test.ts:406`, `tests/unit/pi/tools/edit.test.ts:206` (oldText/newText, range, symbol, top-level replace_all); host route: `tests/integration/compat/replacement-mode.test.ts:405` | No |
| 3b | Which tools expose the shim at all | Nothing pinned the set; a silent gain/loss on another tool would pass every test above | **Yes -> new test 2** |
| 4 | Permission/scope refusal | `tests/unit/pi/tools/search.test.ts` (escaping scope, symlink escape, path query, include patterns refused before any provider runs); scope-state isolation: `tests/unit/cie-scope-isolation.test.ts` | No |
| 5 | Freshness wiring | `tests/unit/cie-provider-freshness.test.ts` (unchanged/added/modified/deleted detection); host freshness value: `tests/integration/explore/explore-host.test.ts` (`freshness: "current"`) | No |
| 6 | Instrumentation cost | Behaviour only: `tests/unit/telemetry/recorder.test.ts`, `tests/unit/pi/tools/explore-telemetry.test.ts` (byte-identical output telemetry on/off). Cost never measured | **Yes -> new test 3** |

## What the new test adds

`tests/integration/l0-host-protocol.test.ts` (run: `timeout 120 node --test
tests/integration/l0-host-protocol.test.ts`):

1. **Gap 1 — exact top-level schema property names and required sets** for every registered
   surface, built through the same factories `lib/pi/index.ts` calls (plus the host bash
   definition it spreads): read `{path, reads}`/`[path]`, grep (7 props)/`[pattern]`,
   edit `{edits, path}`/`[edits, path]`, bash `{command, timeout}`/`[command]`,
   explore `{query, scope}` vs knowledge variant `{content, query, scope}`,
   search query-first (11 props) vs operations `{queries, scope, workdir}`,
   recall `{id, limit, offset, query}`/`[id]`, test_evidence `{limit, offset, ref}`/`[ref]`,
   rewrite (6 props, none required). This catches a renamed, dropped, or silently added
   top-level field on any tool — the class of defect `schemas-root` cannot see because it only
   asserts non-emptiness outside `edit`.
2. **Gap 2 — the `prepareArguments` surface set is exactly `{edit, read}`.** Legacy normalization
   behaviour is already tested per tool; what was unpinned is that no other registered surface
   grows (or loses) the shim, which changes what the host does to arguments before validation
   and what direct/CodeMode calls must tolerate.
3. **Gap 3 — measured instrumentation cost** (below), asserting completeness (2,000 parent+child
   spans -> 4,000 sink events, `flush()` reporting 0/0/0 because spans write synchronously on
   parent end) under a generous 5,000 ms guard that only trips on a pathological regression;
   the measured value is emitted as a test diagnostic, not asserted as a tight bound.

Observed run: 3 tests, 3 pass, 0 fail (~3.4 s wall including factory construction).

## Measured instrumentation cost

From the test diagnostic (this machine, one run; rerun to confirm magnitude):

```
telemetry recorder: 2000 spans (parent+child) in 85.89 ms (0.0429 ms/span, 42.9 us/span);
sinkEvents=4000 flushWritten=0 dropped=0 failed=0
```

Interpretation: ~43 us per recorded span (parent + one child + synchronous sink write to an
in-memory sink) at a fixed injected clock (`now: () => 0`, so no timestamp cost is included and
no wall-clock variance enters the assertion). This is the recorder-core cost only; it excludes
JSONL/file sink I/O and the event-construction cost of tool-specific fields (shaping, recall,
token ledger), which existing telemetry tests already bound structurally (bounded event size,
bounded queue, redaction). The standing schema/description payload cost is separately pinned by
`tests/unit/contracts/tool-payload.test.ts` and is not re-measured here.

## What L0 cannot cover here, and why

- **Real host RPC envelope fidelity and variant application at request level** (BENCHMARK_DESIGN_V3
  §2 L0 "Measures"): the existing host-level suites (`replacement-surface`, `codemode-parity`,
  `replacement-mode`) already drive a real Pi process, which is heavy and outside this task's
  ~15-call / <30 s deterministic budget; they remain the authority for that part of L0.
- **Worktree/session isolation, cleanup, and timeout/inactivity/turn-limit classification**: these
  need live sessions and scripted providers (`benchmarks/interface/probe.ts`, `benchmarks/replay/`,
  runner `--dry-run` per §2 Reuse). The offline factory-level file built here cannot observe them;
  classification behaviour is runner territory (S12), not plugin-factory territory.
- **Provider-side schema rejection** (Anthropic/OpenAI/Gemini root-union rules): `schemas-root`
  covers the structural rule; only a live provider request proves acceptance, which is quota-spending
  and explicitly excluded from L0's zero-quota definition.
- **Model-facing comprehension of the results these contracts produce**: that is L2 by design
  (BENCHMARK_DESIGN_V3 §2); a deterministic offline test can pin names and shapes, never whether a
  model picks the right tool. Nothing here should be read as an L2 claim.
- **Freshness under concurrent external mutation during a live session** (watcher races, S48/F08):
  the provider-level freshness tests use controlled changes; cross-process races belong to the
  multi-process integration matrix (S57), not to this file.

## Verification

- `timeout 120 node --test tests/integration/l0-host-protocol.test.ts`: 3 pass, 0 fail.
- `timeout 180 npm run typecheck`: see task handoff for the observed result.
- No production code changed; no existing test modified (S12: historical suites and results untouched).
