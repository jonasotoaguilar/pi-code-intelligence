# ADR-0008 — Document and configuration retrieval

**Summary:** add one optional `explore.content` selector and one internal knowledge provider with on-demand extraction; no second tool, engine or document store, and no index in the first increment.

Status: accepted for planning as a bounded P1 capability. No code, measurement or runtime probe exists for it yet; implementation follows the core gate decision (plan §12). Covers E-12 (internal knowledge provider and classification), E-13 (four-step routing and multilingual handling), E-14 (selective inclusion, novelty and conflicts), E-15 (resource safety), the A-01/A-02/A-03 extensions (selector and selectors), E-11 (conditional index) and B-07 (evaluation). Date: 2026-12-08.

Note (2026-12-10): code and a measurement exist now. SPIKE-07 recorded the feasibility probe ([ADR-0011](0011-knowledge-retrieval-feasibility.md), `fcfc34f`), and plan §11 records the knowledge provider (W03), the `explore.content` wiring (A01) and the opt-in `read` `section`/`key` replacement (A02). Nothing is enabled by default: the knowledge flag is off and the `read` selectors require the explicit `replacement` mode. No index exists and the decision above stands unchanged.

## Context

`explore` ships today with `{query, scope?}`, a deterministic intent resolver, reciprocal rank fusion over CodeGraph and ripgrep, a workspace scope guard that fails closed, verified source ranges and a session recall store ([ADR-0007](./0007-explore-retrieval.md), [ADR-0005](./0005-codegraph-transport.md), [ADR-0006](./0006-session-recall-store.md)). Structural answers can be correct about current behavior while missing the intended contract, a deployment setting or a compatibility constraint that lives in Markdown or configuration. Agents then spend turns finding it with ordinary search and reads, or never find it.

The product constraint is that this must not become a second system: no new agent-facing tool, no second graph engine, no separate document store, no mandatory semantic layer, no extra model call for classification. [PRD](../../PRD.md) non-goals and E-12..E-15 fix that boundary, and plan §12 fixes the rollout boundary: nothing here enters the core gate slice or justifies expanding it.

Questions this record answers:

- How is non-code evidence retrieved — a new tool, a new engine, or an extension of the existing pipeline?
- Where does the provider live, and what does it own?
- Is an index built, and under which condition?
- How does routing choose content kinds without pretending to understand natural language?
- How are code and non-code candidates ranked without comparing incomparable scores?
- When is evidence repeated, withheld, or reported as a conflict?
- What is verified today, and what is only a hypothesis?

## Decision

### 1. One tool, one selector, no second evidence system

`explore` gains one optional parameter, `content: auto | code | docs | config | all`, and nothing else in the public surface changes. Documentation and configuration are reached through the tool that already exists; there is no `search_docs`, `explore_docs` or `read_config`. `read` and `grep` gain their selectors only inside the registrations this package already owns.

While `features.knowledgeRetrieval` is off, the parameter is **absent** from the schema and the description is byte-identical to the shipped one. This is not cosmetic: tool metadata is part of the model-visible prefix, so declaring a parameter that is not honoured, or advertising a capability that is disabled, would both mislead the caller and invalidate the prompt cache for a feature that cannot answer.

The augmented-mode rule from [ADR-0003](./0003-pi-1-8-host-contract.md) still holds: a loadout hook changes descriptions only, so `read` `section`/`key` and any `grep` annotation exist only in an owned replacement; in augmented mode the most a hook may do is name the precise location for an ordinary read.

### 2. Internal provider, on-demand extraction

New code lives in `lib/providers/knowledge/**` as a peer of the CodeGraph, ripgrep, Git and filesystem adapters, behind the same port style: bounded discovery, on-demand extraction of exact spans, and typed `no-matches`, `unsupported`, `denied`, `timeout`, `partial`, `stale` outcomes. It returns evidence; it never renders, never calls Pi, never owns freshness and never starts a daemon. Routing and fusion stay in `lib/intelligence/intent` and `lib/intelligence/ranking`; the scope guard, byte verification and ignore policy stay in `lib/workspace`.

Extraction is on demand: discovery proposes candidate resources (ripgrep and the filesystem adapter under the existing policy), then only the selected files are parsed. Markdown yields heading sections with ancestry and exact ranges; JSON, YAML and TOML yield property blocks whose ranges are sliced from the real source, addressed with one documented syntax (JSON Pointer, RFC 6901, for JSON); everything else falls back to exact matched lines labeled unstructured.

Classification is by content (`code`, `docs`, `config`, `unknown`, `mixed`), never by extension alone, and unknown or mixed stays unknown or mixed. No MDX or JavaScript is evaluated, no configuration is executed, no include is resolved and no URL is fetched.

### 3. No index in the first increment

The baseline is ripgrep discovery plus bounded parsing. A persistent index (SQLite FTS5 with BM25 in the existing per-checkout store) is an **EXP** option under E-11, added only if profiling shows a material discovery or quality gap, and only after SPIKE-07 verifies FTS5 availability in `node:sqlite` on the actual Node floor. FTS5 is not asserted anywhere before that probe. If built, it is per checkout, never shared across worktrees, parameterized, transactionally pruned, and its hits are candidates whose bytes are verified before rendering.

### 4. Four-step routing and no semantic claim

Routing selects evidence kinds, not meaning:

1. explicit selection (`content` or an internal hint) overrides everything;
2. deterministic analysis extracts identifiers, qualified names, paths, globs, extensions, file names, configuration property names, document references and structural operations;
3. when the kind is still ambiguous, bounded preliminary searches choose providers from the candidates actually retrieved, and that choice plus its evidence is recorded;
4. expansion happens only on an observable signal (code candidates weak or missing while a document names the queried identifier, a mentioned key with no code definition, a selected kind with no matches while an eligible resource exists), inside the shared budget and time window.

Ambiguity is recorded, never resolved into a speculative single mode. The system does not claim semantic understanding of natural language, adds no classifier model and does not depend on English keywords. The multilingual requirement is therefore a concrete adjustment, not a property the current resolver has: `lib/intelligence/intent/resolve.ts` today carries English stopwords and English question words that decide the shape of a query. The required change (plan `E01b`, validated by SPIKE-07 question (e) and the multilingual fixtures of B-07) is to extract script-agnostic signals first and demote those tables to an optional refinement of Latin-script prose, keeping any language detection as a reporting hint.

Until that lands, non-English behaviour is a documented limitation.

### 5. Pools are separate until fusion

Code, documentation and configuration candidates live in separate candidate pools. Fusion uses the existing reciprocal rank fusion over positions only — a CodeGraph match score and a ripgrep match order are not comparable, and a documentation relevance score would not be either — with reserved slots per content kind and role, so a long README cannot displace an implementation and a code-heavy repository cannot bury a direct documentation answer. Deterministic tie-breaking keeps identical provider answers identical. No confidence percentage is produced.

### 6. Selective inclusion, novelty and conflicts

Non-code evidence is included only when it adds a contract, constraint, requirement, default value or compatibility note the code evidence does not carry. Signals are observable: a match on an explicit symbol or path, a distinct configuration value, a document naming the queried identifier, exact source identity that differs from what was already delivered, and a bounded fused rank. A weak signal yields a location, not a section; no signal yields nothing. Documentation is never an automatic appendix to a code query, and a Markdown file is not authoritative because of its name.

Repetition is decided by identity — workspace, resource hash, span, plus heading ancestry or property path — and the earlier delivery is skipped only when the existing context registry proves it is current and actually visible. If visibility cannot be established (no entry, compaction, branch switch, parallel pending call, transformed payload), the evidence is delivered again; the feature works without the visibility registry and simply repeats. Delivered history is never rewritten, and no result is rewritten to save tokens.

When documentation and code disagree, the answer carries both verified locations and a conflict label, and resolves nothing. Absence of documented evidence is not proof that no constraint exists; coverage stays explicit.

### 7. Safety boundaries

Scope restricts retrieval and never grants permission. Discovery and extraction pass the existing canonical-path, traversal and symlink guards, and exclude ignored, generated, vendored, binary, oversized and sensitive files by default; an explicitly authorized read of an ignored file follows the ordinary read policy. Parser time, file size, nesting and alias expansion are bounded. Unsafe YAML tags are not evaluated, duplicate keys and ambiguous selectors are reported rather than chosen, and secret-bearing configuration is not surfaced automatically. There is no network access, no remote crawler and no execution of repository content.

### 8. Rollout

Nothing is enabled while the core gate is open. During the gate only compatible interfaces are prepared (provider port shape, pool separation in the existing ranker, config keys); none is advertised. After a positive gate the capability ships disabled, behind `features.knowledgeRetrieval`, and `auto` is not promoted to default without B-07. The live K0–K3 pilot needs its own approved budget and attempt cap; the core pilot's approval does not cover it.

## Alternatives

- **A second tool (`search_docs`, `explore_docs`)** — rejected: it duplicates routing, budgeting, provenance and result shaping, splits the agent's choice, and violates the PRD non-goal of additional agent-facing tools.
- **A document graph or a new retrieval engine** — rejected: no evidence of need, a second index to keep fresh, and a second answer model to reconcile; the existing pipeline already has the pieces.
- **Mandatory embeddings or a semantic reranker** — rejected as a baseline: it adds a model dependency, an index and a cost per query, and E-11 keeps it experimental.
- **Build the SQLite FTS5 index first** — rejected: availability is unverified, and on-demand extraction answers the same queries for bounded repositories; the index must earn its place by measurement.
- **Merge all candidate pools into one ranked list** — rejected: incomparable scores and systematic crowding of one content kind by another.
- **Omit repeated evidence by text similarity** — rejected: it can silently drop current evidence when visibility is unknown; identity plus proven visibility is the only safe condition.
- **Auto-attach documentation to every code answer** — rejected: budget, distraction and prompt-cache cost without evidence of value.
- **Resolve documentation-versus-code conflicts automatically** — rejected: the plugin has no authority to declare which source is current, and a wrong resolution is worse than a reported disagreement.

## Consequences

- The public surface grows by one optional parameter and, in an owned replacement, two selectors; every existing call stays valid and disabled means unchanged metadata.
- The provider adds a parser surface that must be bounded and tested per format; every unsupported case has an honest fallback instead of a guessed structure.
- The multilingual gap is explicit and scheduled as `E01b` rather than hidden behind an English-only heuristic.
- `auto` remains a hypothesis: the default stays `code` until B-07 reports, and the plan's gate is untouched.
- Two more config keys (`features.knowledgeRetrieval`, `features.knowledgeIndex`) join the tighten-only set a project layer cannot widen.
- Reuse is real: RRF, reserved slots, budgets, dedupe, scope guard, hashes, recall and telemetry are extended, not duplicated. No new table exists until the index is justified.

## Verified versus hypothesis

Verified on the pinned host today (ADR-0005, ADR-0007, ADR-0006, Stage A): the `explore` pipeline, RRF over two provider rankings, scope denial, range verification against current bytes, workspace identity, recall, and the config/telemetry substrate. That evidence is about code retrieval on a synthetic fixture.

Not verified, and not to be described as working: any document or configuration retrieval; CodeGraph's coverage of non-code files in 1.6.5; a Markdown parser's ranges; YAML/TOML range fidelity or dependency choice; SQLite FTS5 availability in `node:sqlite`; multilingual routing; and every utility expectation (fewer turns, better correctness, acceptable overhead), which is a hypothesis for B-07. External studies of documentation access are author-reported, are not reproduced here and are not project results.

## Not applicable yet

There is no measurement, no fixture and no code for this decision, so this record has no "Measured" section: adding one would either invent numbers or restate another project's. The plan's SPIKE-07 defines the probes that will produce the first real evidence, and B-07 defines the comparison that can promote a default.
