# ADR-0007 — `explore` retrieval

**Summary:** `explore` runs one bounded pipeline over CodeGraph and ripgrep, fuses by rank only with reserved primary slots, re-verifies every range against current bytes before serving it, and prints a typed limitation for every gap.

Status: accepted for the G0 gate (T6). Covers S14 (one primary structural discovery tool), S15 (rank fusion, reserved primary slots, budgets), §S9 (scope denial) and §S10 (verify ranges before serving them). Measured on the installed host: Node 26.8.1, `codegraph` CLI 1.6.5, ripgrep 16.0.0, Linux x64. Date: 2026-12-08.

## Context

[PRD A-01](../../PRD.md) makes `explore` the single primary structural discovery tool: one minimal query returns actual implementations, relations and precise references, exposes missing or ambiguous evidence, and adds no public index-admin tool. [E-01..E-04](../../PRD.md) add: honest degradation to text when the graph is unavailable, literal and configuration queries preserved, evidence ranked and shaped with production/test distinctions, and bounded adaptive expansion without hidden model calls. [TOOL_CONTRACTS §2](../../contracts/TOOL_CONTRACTS.md) fixes the schema as `{query, scope?}` and the result labels, and states that an empty result is not proof of absence.

[TECHNICAL_SPEC §3](../TECHNICAL_SPEC.md) settles the mechanics: a deterministic intent resolver, rank fusion instead of combined raw scores, reserved primary slots, production before test, range verification at retrieval time, and proposed budgets of 50 initial candidates, ~2,000 model-visible tokens, expansion depth 1 then 2 only on a gap, and 1–2 s of extra retrieval time.

[ADR-0005](./0005-codegraph-transport.md) chose the CodeGraph CLI as the transport and requires `status`-driven freshness plus verification of every range against current bytes. [ADR-0006](./0006-session-recall-store.md) introduced a workspace identity that `explore` must share with `recall`.

Questions this record answers:

- Which providers answer one `explore` call, and in what order?
- What exactly does the retrieval pipeline do, and where does it stop?
- Which budgets exist, and are they enforced or advisory?
- When may `explore` write anything?
- How are candidates ranked, grouped and shaped into the model-visible answer?

## Decision

### 1. One call, two providers, explicit roles

`explore` always runs one bounded pipeline over the providers the composition root built:

| Provider | Role | When it answers |
|---|---|---|
| CodeGraph (structural, ADR-0005) | symbol definitions, relations, bounded expansion | index usable (`status` reports `complete`, no rebuild, no pending changes) |
| ripgrep (textual) | literal strings, paths, configuration and protocol values | always for literal-looking queries; for everything else when the structural provider is unavailable, unsupported or not initialized |

No second structural provider is ever started, and prose output (`codegraph explore`, `codegraph node`) is never parsed into edges. Scope is an authorization input, not a hint: a `scope` outside the authorized read roots is **denied** with no provider call and no widening (§S9).

### 2. Pipeline

```mermaid
flowchart TD
    A[query] --> B["intent: deterministic, query only"]
    B --> C["scope guard: deny or narrow the read roots"]
    C --> D["structural open/status"]
    D --> E["symbol search per term, ≤ 2 terms"]
    E --> F["textual search (literal) when the intent or the fallback requires it"]
    F --> G["bounded expansion: callers of primary definitions (depth 1)"]
    G --> H{"ambiguous edge inside the extra-time window?"}
    H -- no --> J["fuse (RRF, k = 60)"]
    H -- yes --> I["depth 2"]
    I --> J
    J --> K["dedupe (path + overlapping range)"]
    K --> L["verify every range against current bytes"]
    L --> M[group]
    M --> N[shape]
    N --> O["labels, coverage, unresolved, limits, token estimate"]
```

Every provider call is wrapped: an exception, a timeout, a cancellation, a missing backend, a missing index and an invalid payload each become a reported state (`providers[]`, `limits[]`) next to whatever evidence exists. The pipeline itself does not throw.

### 3. Intent resolution

`lib/intelligence/intent` is a pure table-driven resolver over the query only: exact identifier, qualified identifier (`Foo.bar`, `foo::bar`), file path (with optional `:line`), glob, quoted/protocol/configuration literal, stack trace, question, natural language. It returns lookup terms plus the authoritative mode:

| Shape | Mode | First terms |
|---|---|---|
| identifier / qualified identifier | structural | full name, then last segment |
| file path / stack trace | textual | path, then file name |
| glob / literal | textual | the literal itself |
| question / natural language | hybrid | identifier-like tokens (camelCase, PascalCase, snake_case, digits, qualified names) first, then ordinary keywords without stopwords; only identifier-like tokens are looked up structurally when the question names one |
| ambiguous (for example `foo/bar`, `application/json`) | **hybrid** | recorded as ambiguous |

Ambiguity is recorded (`intent.ambiguous`) and never resolved into a speculative single mode.

### 4. Index policy: one permitted automatic write

`explore` may create its own `.codegraph` index and nothing else. The composition root builds the provider with `allowLazyIndex: true` and a 20 s bound; the provider performs the `init` inside that bound, and a timeout kills the child. Then:

- index not initialized and lazy creation failed → structural evidence is unavailable, the provider state is `not-initialized`, and the answer carries `structural-index-not-initialized` plus `lazy-index-attempt:<ms>` limitations;
- index dirty or degraded → typed `status` plus a sync attempt, and the limits are reported (`index-dirty`, `index-degraded`);
- backend binary absent → provider state `unavailable` with the reason, text evidence only.

`doctor` probes the provider with `allowLazyIndex: false`, so diagnostics never create an index.

### 5. Budgets

| Bound | Default | Behaviour at the bound |
|---|---|---|
| Initial candidates per provider call | 50 | provider limit reported as a limit |
| Query terms looked up | 2 | a long question never fans out |
| Model-visible tokens | 2,000, estimated as bytes/4 and labeled an estimate | shaping stops, `truncated: true`, `token-budget:<n>` |
| Locations in the answer | 24 | `item-budget:<n>` |
| Source snippet | 40 lines, first 3 primary items | snippet marked truncated |
| Expansion targets | 2 primary definitions, 10 relations each | no further expansion |
| Expansion amount | a fixed number of candidates and edges from the ranked plan | no further expansion |
| Whole call | 30 s, further capped by the request deadline | `timeout` when nothing was found |
| Lazy index creation | 20 s | child killed, structural evidence unavailable |

Budgets are soft for an exact location and hard for expansion: a truncated answer always says what ended it. Cancellation is a real `AbortSignal` end to end; the child process is killed (ADR-0005 records the kill behaviour).

### 6. Ranking and grouping

- **Fusion**: reciprocal rank fusion with `k = 60` over provider rankings only. No raw score is combined, and no confidence percentage is ever produced.
- **Primary reservation**: up to 3 slots go to production definitions whose name matches a query term. Exact matching is case-sensitive, then case-insensitive, on the symbol name and its qualified name; a name that merely contains the term is only used when no exact match exists, and the group is then labeled `(inexact match)` so the reader knows the reservation is close rather than exact. Interfaces, types and enums are contracts, not implementations; import and file nodes are reference locations, never symbol definitions and never primary; a test match can never take a primary slot, and expansion candidates never outrank initial evidence.
- **Text-first intent**: a literal, file-path or glob query answers with its text hits first, and the structural list fills after them instead of competing with equal RRF weight.
- **Groups** in reading order: `Primary implementation`, `Contract`, `Caller`, `Dependency`, `Test candidate`, `Reference`.
- **Tests** are labeled `Test candidate` and rendered with `(static match, not coverage)`.
- **Dedupe**: one candidate per (path, overlapping range), keeping the better-ranked one. A relation edge is exempt when its range overlaps a definition or a text hit: the call site and the definition are different facts, and dropping the edge would hide a real caller.
- **Order**: an explicit total order — depth, fused position, path, line, then id. Identical provider answers give an identical selection, so two runs over the same workspace and provider state return the same answer. Expansion is bounded by amount (candidates and edges fixed by the ranked plan), never by elapsed time: wall time decides only whether the whole call still fits its deadline, and a cut for that reason is reported as `time-budget:exhausted`, never applied silently. Text candidates are ordered by path, line and id before any limit is applied, so a provider's traversal order (for example ripgrep's parallel walk) cannot decide which matches survive.

### 7. Truthfulness of the answer

Every returned range is re-verified against current bytes before shaping (`readSourceRange` with the expected whole-file hash and the exact range). A location that no longer matches is dropped and reported (`stale:<path>:<reason>`); removed code is never served as current. Only primary results carry source text, with a line-number gutter; everything else is a location with its symbol and signature. The text ends with `Coverage`, `providers`, `Limitations`, `Unresolved` and a `Budget:` estimate; an empty answer states the contract sentence verbatim.

### 8. Workspace identity

`recall` and `explore` share one identity: `lib/workspace/identity.ts` hashes the canonical checkout root with the shared Git common directory. `openRecallRuntime` now resolves it (it became asynchronous) instead of hashing `realpath(cwd)` itself, so a session and its tool calls agree on the workspace, while two linked worktrees stay two workspaces. A canonical root keeps the id it already owns: if Git becomes available (or disappears) between sessions, the stored id wins instead of orphaning the rows written for it, and an identity failure falls back to the directory instead of making the store unavailable.

## Measured

Disposable fixture: 5 TypeScript files, one JSON config, 15 nodes / 22 edges, warm index. One `explore` call = the whole pipeline including child processes.

| Case | Cold (index created by the call) | Warm p50 (n = 11) | Warm range |
|---|---|---|---|
| Flow question ("How does session refresh work?") | 1,800 ms | 1,270 ms | 1,248–1,298 ms |
| Identifier (`refreshSession`) | — | 719 ms | 708–736 ms |
| Literal (`"svc-frame/9.4"`, text path) | — | 459 ms | 443–479 ms |

Cold includes one `codegraph init` (~0.5 s on the ADR-0005 fixture) plus the first `status`/`query` calls. The theoretical budget was not binding: a flow answer used 99 of 2,000 estimated tokens and 7 of 24 locations; the whole call stayed ~1.3 s against a 30 s deadline.

Warm latency is dominated by the provider's own freshness discipline (one `status` per operation, ADR-0005), not by ranking or shaping: a flow call runs roughly five `status` calls, three `query` calls and two `callers` attempts.

## Consequences

- `explore` is honest by construction: every gap (missing index, missing binary, timeout, cancellation, partial provider, stale range, truncated budget, denied scope) has a typed state and a printed limitation, and an empty answer is an abstention, not a claim.
- Writes stay limited to the owned index: the only automatic write is one bounded `init`; a query never mutates a checkout.
- The answer stays small: primary source is bounded, tests are locations, and budget cuts are visible.
- Resolved after the first implementation: CLI 1.6.5 returns a top-level `callers`/`callees` array whose entries omit `id` (the nested ones carry it). The payload schema now treats `id` as optional, evidence ids fall back to path and name, and a relation entry without an edge is `calls` only when its own `relationships` list says so (an import-only file entry is `references`). The real-host flow case asserts the `Caller` group.
- The CLI reports file-level nodes one line past the last line (`endLine = lines + 1`, it counts the empty line after the final newline). The provider retries a `file` node once with `endLine - 1` when verification fails with `range-out-of-bounds`; any other node kind, or a range two or more lines past the end, stays stale and is reported.
- `openRecallRuntime` is asynchronous now because identity resolution reads Git metadata; the Pi session start awaits it, and the store's behaviour, scope and retention are unchanged.

## Not verified

- Latency with a large monorepo index (the fixture is 5 files); the per-operation `status` cost grows with the number of calls, not with the repository, but the index itself may slow the CLI.
- Whether `codegraph callers`/`callees` JSON shapes are stable across CLI versions; ADR-0005 pins 1.6.5 and the payload mismatch above shows the risk is real.
- Relation-quality questions (overloads, dynamic dispatch, aliased imports) beyond what ADR-0005 recorded.
- Windows and macOS path/identity behaviour, and a Git-less checkout for the identity path (unit-tested with a scripted runner only).
- Whether model-visible tokens estimated as bytes/4 match a real tokenizer for this output; the estimate is labeled everywhere it is shown.
- Expansion depth 2 for anything other than an ambiguous edge: unresolved identifiers and "definition without implementation" were not exercised against a real host.
- The adaptive value of `explore` as a working tool (Stage B pilot): only the retrieval contract is verified here.

## Alternatives

- **Graph-first for every query** — rejected by E-02: literals, configuration and generated files are not symbols, and the real host case with `codegraph` removed from `PATH` shows text evidence answering the same question.
- **Combine provider scores into one number** — rejected: a CodeGraph match score and a ripgrep match order are incomparable, and any combined score would need a confidence percentage the product forbids.
- **Always expand to depth 2** — rejected: it doubles the child processes for no evidence gain; depth 2 is entered only on an observably ambiguous edge and only inside the extra-time window.
- **Server-side or daemon-side filtering of scope** — rejected: the scope guard must deny before any provider runs, and the CodeGraph CLI has no path-scoped query, so scope is enforced by filtering verified evidence and by narrowing the textual search roots (recorded as `scope-filtered`).
- **Trust the index for freshness** — rejected by ADR-0005 and demonstrated by the file-node range above: the index is a hint until the bytes verify.
- **Parsing `codegraph explore` prose for callers while the JSON relation payload is broken** — rejected: undetectable breakage would surface as fabricated edges.
