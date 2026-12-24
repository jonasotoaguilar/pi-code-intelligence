---
title: Architecture — modular Pi extension
owner: jonasotoaguilar
sources:
  - package.json
  - tsconfig.json
  - extensions/index.ts
  - lib/**
  - contracts/*.ts
  - scripts/check-boundaries.ts
verified: 727549a
status: draft
---

# Architecture — modular Pi extension

This document defines the proposed architecture of the Pi Code Intelligence extension: one installable Pi package with a host-independent intelligence core behind one composition root. It is written for implementers and reviewers who must place a module, confirm an allowed dependency, or judge whether a change fits the design. What is built and what is still pending is tracked in [Plan §11](IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections); the accepted decisions are recorded in [`adrs/`](adrs/).

## Where to look

| If you need to… | Read |
|---|---|
| the language, package and manifest rules | [§1](#1-packaging-references-and-decisions), [§4](#4-package-discovery-and-build-contract) |
| where a module belongs and what it may import | [§2](#2-target-repository-tree), [§3](#3-runtime-component-model) |
| where documentation and configuration retrieval fits | [§3.1](#31-provider-and-resource-kind-routing) |
| how sessions, leases and concurrency work | [§5](#5-lifetime-and-concurrency) |
| how a result travels from a tool call to the model | [§6](#6-result-data-flow-and-trust-boundaries) |
| how an architectural decision is changed | [§7](#7-architectural-decisions-and-evolution) |

Status: proposed normative architecture. All first-party executable implementation, tests, and benchmark runners are TypeScript (`.ts`) by default. Optional measured Rust hot cores are allowed under ADR-0014 (prebuilt optional platform artifacts with TS/text fallback, benchmark-gated). JSON configuration, SQL embedded in TypeScript migrations, Markdown assets and documentation are data, not additional implementation languages. A future language change still requires an ADR and user approval.

## 1. Packaging references and decisions

Pi discovers extension entry points from its package manifest and supports TypeScript extension factories. Follow the pinned [Pi package documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md) and [extension API](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md). Pi does not mandate this application's folder structure.

Choose a **modular monolith with ports and adapters**. One installable package and one composition root; multiple cohesive modules behind it. No microservices or separate npm packages initially. The module boundaries make a future service extraction possible without paying for it now. Use dependency injection at module boundaries, not a global service locator. Avoid ceremonial interfaces for pure functions and single-use internals.

## 2. Target repository tree

This tree is a blueprint, not a requirement to create empty placeholders. Implement modules as their work items become active. Runtime folders exist for the gate slice (`extensions/`, `lib/`, `contracts/`, `tests/`); the rest of the tree lands with its work items.

```text
pi-code-intelligence/
├── PRD.md
├── README.md
├── package.json
├── tsconfig.json
├── assets/
│   └── prompts/
│       ├── global.md
│       ├── roles/{default,orchestrator,explorer,worker,verify}.md
│       └── models/{explicit,concise}.md
├── contracts/
│   ├── TOOL_CONTRACTS.md
│   ├── DATA_CONTRACTS.md
│   ├── tools.ts                 # runtime TypeBox schemas, derived types
│   ├── evidence.ts              # discriminated evidence types
│   ├── shell.ts                 # script observations and attribution
│   ├── operations.ts            # normalized operations and outcomes
│   ├── results.ts               # snapshots, delta and recall contracts
│   ├── workspace.ts
│   ├── profiles.ts
│   ├── config.ts                # runtime validated configuration
│   ├── ports.ts                 # narrow provider/host/storage ports
│   └── index.ts                 # explicit public exports
├── extensions/
│   └── index.ts                 # ONLY auto-loaded entry point; default factory
├── lib/
│   ├── application/             # composition and orchestration
│   │   ├── create-runtime.ts
│   │   ├── runtime.ts
│   │   └── lifecycle.ts
│   ├── pi/                      # host adapter; only module importing Pi APIs
│   │   ├── tools/{explore,recall,read,grep,bash,edit,write}.ts
│   │   ├── hooks/{lifecycle,tool-events,context,prompts}.ts
│   │   ├── loadout/{metadata,exposure,ownership}.ts
│   │   ├── host/{capabilities,execution,permissions}.ts
│   │   ├── commands/{settings,doctor,metrics}.ts
│   │   ├── ui/
│   │   ├── compat/               # integration mode, session provenance, role mapping (shipped)
│   │   └── compatibility/gentle-shell/
│   ├── intelligence/
│   │   ├── intent/              # query and resource-kind routing
│   │   ├── retrieval/
│   │   ├── ranking/
│   │   ├── prefetch/
│   │   ├── augmentation/
│   │   ├── failures/
│   │   ├── changes/
│   │   └── architecture/
│   ├── shell/                   # advisory AST, capture and mixed output attribution
│   │   ├── {analysis,classification,capture,segmentation,adapters,integrity}/
│   ├── output/
│   │   ├── classification/
│   │   ├── adapters/{git,tests,compiler,search,logs,filesystem,json}/
│   │   ├── normalization/
│   │   ├── rendering/
│   │   ├── integrity/
│   │   └── pipeline.ts
│   ├── context/
│   │   ├── fingerprints/
│   │   ├── registry/
│   │   ├── visibility/
│   │   ├── deltas/
│   │   ├── references/
│   │   ├── recovery/
│   │   ├── handoff/
│   │   └── budgets/
│   ├── providers/
│   │   ├── code-intelligence/
│   │   ├── ripgrep/
│   │   ├── knowledge/           # documentation and configuration retrieval
│   │   │   ├── discovery/
│   │   │   ├── documents/
│   │   │   ├── configuration/
│   │   │   ├── parsing/
│   │   │   └── index/           # EXP: only if profiling justifies it
│   │   ├── git/
│   │   └── filesystem/
│   ├── workspace/
│   │   ├── identity/
│   │   ├── indexing/
│   │   ├── freshness/
│   │   ├── concurrency/
│   │   └── cache/
│   ├── profiles/{resolution,policies,prompt-composer}.ts
│   ├── configuration/{load,validate,merge}.ts
│   ├── storage/{sqlite,migrations,blobs,repositories}/
│   ├── telemetry/
│   └── shared/                  # narrowly shared pure utilities only
├── tests/
│   ├── unit/{intelligence,shell,output,context,workspace,profiles}/
│   ├── contract/{tools,providers,storage}/
│   ├── integration/{pi,shell,git,worktrees,compatibility}/
│   ├── e2e/{rpc,package,permissions}/
│   ├── fixtures/{repositories,outputs,transcripts,profiles}/
│   └── support/
├── benchmarks/
│   ├── infrastructure/
│   ├── retrieval/
│   ├── interface/
│   ├── agents/
│   ├── multi-agent/
│   ├── replay/
│   └── fixtures/
├── scripts/                     # TypeScript release / pack / checks
└── docs/
    ├── README.md
    ├── ARCHITECTURE.md
    ├── SHELL_EXECUTION.md
    ├── TECHNICAL_SPEC.md
    ├── METHODOLOGY.md
    ├── IMPLEMENTATION_PLAN.md
    ├── BENCHMARKS.md
    └── adrs/
```

Prefer `lib/` over a second `src/` tree to match the package layout. Use `tests/` rather than `test/` consistently. Each module exposes a small API; tests mirror those module boundaries. Avoid folders containing only one trivial file until complexity warrants grouping. If a module grows, split by responsibility rather than by generic `utils`, `helpers`, or `services` names.

Prompt fragments in `assets/` are loaded by this extension, not registered as Pi user prompt templates or skills; they must not be accidentally injected by resource discovery. `contracts/` contains both human-readable specifications and the runtime schemas/types; do not implement duplicate schema definitions in tool wrappers.

## 3. Runtime component model

```mermaid
flowchart TB
    Pi[Pi host / optional external harness] --> Entry[extensions/index.ts]
    Entry --> Host[lib/pi: tools, hooks, loadout, UI]
    Entry --> App[Application runtime / composition root]
    Host --> App
    App --> Policy[Profiles and configuration]
    App --> Evidence[Adaptive Evidence Engine]
    Evidence --> Router[Resource-kind routing: code, docs, config]
    App --> Shell[Shell analysis and capture policy]
    Shell --> Output[Output Engine]
    App --> Output
    App --> Context[Context services]
    App --> Workspace[Workspace services]
    Evidence --> Ports[Provider contracts]
    Ports --> CG[CIE adapter]
    Ports --> RG[Ripgrep adapter]
    Ports --> KN[Knowledge provider: docs and config]
    Ports --> Git[Git adapter]
    Ports --> FS[Filesystem adapter]
    Output --> Context
    Context --> Store[Storage ports / SQLite and blobs]
    Workspace --> Ports
    Workspace --> Store
    App --> Telemetry[Local telemetry]
    Tests[Tests and benchmark runners] --> App
```

### Dependency rules

| Layer | Allowed dependencies | Forbidden dependencies |
|---|---|---|
| contracts | TypeBox or chosen validation library, standard types | Pi, database, process management |
| core intelligence/shell/output/context | contracts, narrow ports, pure utilities | Pi, direct provider implementation or UI |
| workspace/profiles | contracts, injected ports | Pi session globals or direct tool registration |
| providers/storage | contracts, runtime libraries, external programs through controlled adapters | Pi, UI, higher-level policy |
| application | all modules needed for composition | circular imports or hidden singletons |
| lib/pi | application interfaces, contracts and public Pi APIs | direct access to a structural index DB or unscoped filesystem |
| extensions | composition root and Pi adapter | business rules, duplicated hook logic |
| tests/benchmarks | public contracts/modules, test support | production code importing test fixtures |

Core functions accept a `RequestContext` with authorized workspace scope, deadline, cancellation and provenance, rather than a Pi context. Adapters translate host signals. Prefer pure parsers, comparators and ranking functions; keep IO behind narrow interfaces.

Enforce dependency direction through an import-boundary check, `scripts/check-boundaries.ts` (`npm run check:boundaries`); wiring that check into CI is an open question (§8). One runtime per Pi session, not one global mutable runtime for all repositories.

### 3.1 Provider and resource-kind routing

Documentation and configuration retrieval is part of the Adaptive Evidence Engine, not a second system ([ADR-0008](adrs/0008-document-and-configuration-retrieval.md)). It adds one provider and one routing step inside the existing modules; no new top-level engine, agent-facing tool or graph is created.

| Concern | Module (existing unless marked) | Boundary rule |
|---|---|---|
| Resource-kind routing | `lib/intelligence/intent/` (extend the existing pure resolver with resource signals) | contracts and pure utilities only; no IO, no provider call |
| Orchestration, pool separation, budgets | `lib/intelligence/retrieval/` (extend the current pipeline) | depends on provider ports, not on a provider implementation |
| Fusion and reserved slots | `lib/intelligence/ranking/` (`rrf.ts`, `select.ts`) | pure; rank positions only, never raw provider scores |
| Documentation and configuration retrieval | `lib/providers/knowledge/**` (**new provider**) | contracts, controlled process/file adapters; returns evidence, never renders or calls Pi |
| Scope, canonical paths, byte verification | `lib/workspace/scope.ts`, `lib/workspace/source.ts` | unchanged; the knowledge provider goes through them |
| Freshness, visibility, telemetry | `lib/workspace/source.ts` (byte verification), `lib/context/recall/` (session store), `lib/storage/repositories/telemetry.ts` | reused; the provider reports content hashes and never owns freshness |

```mermaid
flowchart LR
    Q[Explore or augmented tool request] --> S[Explicit content selection]
    S --> D[Deterministic resource signals]
    D --> E{Bounded preliminary evidence?}
    E -- ambiguous --> P[Provider choice from retrieved candidates]
    E -- sufficient --> K[Selected providers]
    P --> K
    K --> Pool[Separate candidate pool per content kind]
    Pool --> F[Existing fusion, reserved slots, budgets]
    F --> X[Adaptive expansion on observable signals]
```

The knowledge provider is a peer of the CIE and ripgrep adapters behind the same port style, not a wrapper around them: it discovers eligible non-code resources, extracts exact spans on demand, and reports `no-matches`, `unsupported`, `denied`, `timeout`, `partial` and `stale` the same way the existing adapters do. Code, documentation and configuration candidates stay in separate pools until composition, so a long README cannot outrank an implementation and a code-heavy repository cannot bury a direct documentation answer.

Discovery and extraction use the existing scope guard and ignore policy; nothing in this provider starts a daemon, fetches a URL or evaluates repository content. The provider's discovery, extraction and per-format rules are owned by [Technical spec §3.2](TECHNICAL_SPEC.md#32-non-code-resources-classification-discovery-and-extraction); this section fixes only the module and its boundary.

### 3.2 Auto-test module (implemented, off by default)

Status: **implemented behind `features.autoTest` (default off)**. Code lives in `lib/autotest/` with hooks in `lib/pi/hooks/auto-test.ts`, the gated `test_evidence` retrieval tool, and oracle/agent benchmarks under `benchmarks/autotest/` and `benchmarks/agents/`. Measured: synthetic oracle 54/54 cases with zero escaped failures; real-repository validation on Go, Rust and JS repos passed 17/17 mutation cases with zero escaped failures and saved 3,198 of 17,109 tests; scoped-gap/incremental map fixes cut incremental map updates from 50-956 ms to 8-94 ms; an agent paired suite with normal/TDD prompts and policy variants found no policy beating bare Pi on wall/cost (TDD prompts added turns without pass gain; no-rerun guidance cut duplicate test runs), so the flag stays off and the guidance variant is the best opt-in. Design and results are in [STUDIES](STUDIES.md#transitive-test-selection-module-design-oracle-and-measured-effect).

The module is a new layer inside this package, not a separate service or tool family. After an `edit` (and `write` where owned), a hook resolves the tests that transitively depend on the changed symbols — direct tests plus tests of symbols that call them, bounded in depth and count with widening to file, package or workspace — runs them immediately, and appends a short deterministic summary to the tool result (`Transitive tests 13/14 PASSED, detail in <ref>`). Full detail stays in a bounded per-workspace store for retrieval. A test-file edit runs the changed tests themselves. Unit and component tests may be selected by symbol or module; integration tests by import or measured coverage; end-to-end tests never by symbol and only by route/config widening or CI.

The store records every hook or shell test run with content-addressed dependency sets and an environment fingerprint. Recycling is conservative: a pass is recycled only from a complete, unfiltered, hermetic run over identical inputs; failures, errors, skips, flaky, new, changed and unknown tests always re-run; a partial-suite pass never becomes a full-suite pass; runner config, lockfile, environment, dynamic-boundary, generated-file or parse-gap changes widen to the whole suite. Soundness outranks savings: when the graph cannot prove a test unaffected, the test runs.

**Read-only engine, own layer.** The structural engine (CIE, the shipped default since T22) is used read-only through its public API and is never patched or modified. Capabilities it lacks are built in our own layer: same-file and runner-config-driven test classification, dynamic `import(expr)`/`require(expr)`, anonymous default exports and higher-order wrappers, Python doctests, per-symbol test mapping, and one runner adapter per test-runner family (file or test-name selection where supported, otherwise the file). An optional language-server sidecar is the precision escalation, not a dependency. Because engine index build and per-query CLI startup are too slow for an edit hook, the module keeps the engine in-process or in a warm worker and keeps a precomputed test-to-dependency table in its own store; the warm selection budget is 100 ms with a 500 ms hard timeout and a fallback to the edited file's tests. Selection latency is benchmarked separately from runner latency, against whole-file and whole-suite baselines.

## 4. Package discovery and build contract

Use a single explicit manifest entry to prevent helpers from being interpreted as extension factories. The tracked `package.json` follows this shape (the block below is the initial sketch; the pinned versions live in the manifest and its lockfile):

```json
{
  "name": "pi-code-intelligence",
  "version": "0.1.0",
  "type": "module",
  "keywords": ["pi-package", "pi-coding-agent"],
  "pi": { "extensions": ["./extensions/index.ts"] },
  "files": ["extensions/", "lib/", "contracts/", "assets/", "docs/README.md", "docs/ARCHITECTURE.md", "docs/SHELL_EXECUTION.md", "docs/TECHNICAL_SPEC.md", "docs/METHODOLOGY.md", "docs/IMPLEMENTATION_PLAN.md", "docs/BENCHMARKS.md", "docs/adrs/", "PRD.md", "README.md", "LICENSE"],
  "scripts": {
    "typecheck": "tsc --noEmit",
    "test": "node --test --experimental-strip-types tests/**/*.test.ts"
  }
}
```

SPIKE-01 resolved the toolchain against the actual loader: Node `>=22.19.0`, TypeBox `typebox` 1.3.27 (the host's version) and TypeScript 7.0.2, recorded in the manifest and the lockfile ([ADR-0003](adrs/0003-pi-1-8-host-contract.md), plan §11). This block stays a sketch of the manifest, not a copy of it.

Prefer the host-provided Pi packages as peer dependencies, dev dependencies for typecheck/testing; do not bundle a second Pi instance. Confirm the exact test runner glob behavior on the chosen Node version or implement a TypeScript test discovery runner. Strict TypeScript, ESM, explicit module exports, no generated JS source checked in. Choose a package manager and commit its lockfile; do not silently add installation-time shell scripts.

Use `npm pack --dry-run` and an isolated install/RPC smoke test to prove assets and imports resolve. Verify that the packed artifact contains only intended release files from the explicit allowlist. Resolve bundled assets relative to `import.meta.url`, not the user's cwd. Development with explicit extension path or package install is verified against the pinned Pi docs.

If adding multiple entry points later, each must be independent, register disjoint names and share services via documented contracts. Prefer one entry point until there is a concrete loadout or release need. The host's extension discovery and load order are not an internal dependency-injection mechanism.

## 5. Lifetime and concurrency

```mermaid
sequenceDiagram
    participant P as Pi host
    participant R as Extension runtime
    participant W as Workspace manager
    participant B as Structural provider
    participant S as Local store
    P->>R: Register factories and hooks
    P->>R: session_start
    R->>W: Resolve canonical checkout and lease
    W->>S: Acquire scoped state/lock
    W->>B: Validate or lazily prepare index
    P->>R: before_agent_start
    R->>W: Verify scope and freshness
    R-->>P: Optional guidance + task evidence
    P->>R: Tool invocation
    R->>B: Bounded structural query if relevant
    R-->>P: Validated model-facing result
    P->>R: session_shutdown
    R->>W: Release lease and cancel owned work
    W->>S: Flush bounded pending writes
```

The extension factory registers handlers only; no daemon or watcher at import time. Use the actual tool execution root, not a presumed session cwd. Each workspace lease is keyed by canonical checkout and common Git directory. Cross-process coordination uses SQLite transactions and bounded locks; an independent service is not required initially.

**CIE worktree indexes.** CIE keeps its own content-addressed store (`PI_CIE_INDEX_STORE`, else `${XDG_CACHE_HOME:-~/.cache}/pi-code-intelligence/cie-index.db`), with per-worktree manifests and facts shared across worktrees of the same repository. No external index binary is spawned; a terminal CIE outcome is reported honestly and textual fallback answers from there. Multi-language facts persist in the same `blob_facts` store (slice 4; parser/version/kind carry grammar + honesty tier, grammar-unavailable/textual-candidate fallbacks never persisted, corrupt/over-large payloads named with reparse fallback) and are reused without reparse — see `CIE_WORKSPACE_SCENARIOS.md`.

**Context Engine gates and telemetry (slices 0–7 implemented, 8 deferred).** Eleven default-off gates in `contracts/config.ts`, all tighten-only in project layers and never inherited from another feature: `features.plannerBudgets` (planner budget narrowing inside shipped ceilings, tier-aware expansion), `features.projectContext` (project/git provider wiring in `project-wiring.ts`, stable-prefix delivery of rules + detected ecosystem commands + `textual-fallback`-labelled changed files in the prompt path, fingerprint-keyed in-memory session cache over HEAD + status + bounded dirty-content hash + workspace root; untracked directories are expanded to individual files, so edits under a collapsed `?? dir/` entry move the fingerprint, porcelain records are shape-validated and `-z`-framed (every record NUL-terminated unless output is empty; an unterminated trailing record counts `malformed-records:1`, invalid XY pairs likewise), and truncated/malformed/over-cap probes are incomplete and uncacheable; rule discovery includes nested `AGENTS.md`/`CLAUDE.md` via a bounded walk (shared scan budget, default depth 4 with named limit, ignored/dot/sensitive/symlink-skipping; bounded-discovery limits are surfaced in the prompt whenever discovery is partial, including an empty bounded walk, which is `partial` with empty items and named limits rather than a clean no-matches)), `features.staticAnalysis` (diagnostics producer in `static-wiring.ts` from captured output, plus the detected lint command only when `projectContext` is also on and the workspace is host-trusted (an untrusted workspace never executes a detected/configured lint command) — detected only when a `lint` script is present in `package.json` and a lockfile names the package manager, never from a lockfile alone. JS detection is per-manifest: a script binds to its own manifest's directory (a root script carries no `cwd` and never inherits another manifest's directory; a nested-manifest script such as `packages/ui/package.json` runs in its own package directory via the detected command's relative `cwd`, never at the root), and its package manager is the nearest lockfile at or above that manifest's directory (its own directory wins over an ancestor/root lockfile; an unrelated sibling directory's lockfile never leaks into another manifest's command). Gradle `./gradlew` binds only to a `build.gradle` in the wrapper's own directory — a root wrapper serves the root build, while a nested build without its own wrapper keeps the system `gradle` command in its directory; the clean-checkout walk returns a nested `gradlew` beside its build manifest (`a/build.gradle` + `a/gradlew` ⇒ `./gradlew build`/`test` with `cwd` `a`; a root wrapper alone never binds to `a`). Production inspects scripts in at most 8 `package.json` manifests (`max-package-script-manifests:8`); uninspected manifests are named in the prompt as incomplete package-script discovery and are never reported as script-absent; likewise any incomplete nested-manifest walk (named depth/scan/count caps) makes a missing script unknown-incomplete with those limits — never `no <kind> script in package.json`, since an incomplete walk cannot establish absence — and the root listing cap (500 entries, `max-root-entries:500`) is likewise named when exceeded; committed nested manifests are discovered even in clean checkouts by a bounded deterministic walk (`discoverNestedManifestPaths`, sorted entries, default depth 6 / 2,000 scan entries / 64 paths with named caps `max-nested-manifest-depth:<n>` / `max-manifest-scan-entries:<n>` / `max-nested-manifests:<n>` surfaced as incomplete discovery in the prompt, ignored/hidden/sensitive/symlink-skipping), and generic nested detected commands bind to their manifest directory the same way; a truncated capture (including the native Bash truncation flags forwarded by the hook) is `partial` with a named limit and incomplete rendered counts, never a clean complete zero, with static vs executed-test labels preserved — + widened labelled-claim gate), `features.memoryContext` (injected-only advisory memory boundary; no shipped client, writes forced off), and `features.handoffContext` (host-supplied bundle re-verified against worktree identity + HEAD/dirty-content fingerprint, same-worktree mismatch re-retrieves fresh spans with sender spans withheld (a span without a content hash is never accepted as verified — withheld as stale into `partial` beside verified spans or full re-retrieve via the injected/built-in retriever) — the built-in reread resolves realpaths, withholds-and-never-reads any span whose file resolves via symlink outside the workspace root (a realpath inside the root may be read), and verifies range and recorded symbol against current bytes at an ECMAScript identifier boundary (Unicode `ID_Continue` plus `$`/ZWNJ/ZWJ, so U+203F and accented continuations withhold the old name) and withholds deleted/renamed symbols (honest re-retrieve, nothing delivered), while a host-injected retriever's fresh spans are used as supplied; cross-worktree rejected outright, labels preserved and never upgraded). Telemetry gains additive `tokenLedger` entries (slice 5) summarized as `aggregate.ledger` and printed by `doctor`; ledger totals are reported, never enforced. A further group of default-off, tighten-only gates exists in the same contract (all byte-identical while off): `features.contextReuse` (ADR-0016) wires the session evidence registry (`lib/context/evidence/registry.ts`, ≤512 entries, cleared on compaction/session start/`session_tree`) to hash-verified cross-tool whole-block `read` reuse and one constant sufficiency prompt clause, leaving the shipped search→read reuse unchanged while off; `features.fieldedLexical` (ADR-0018) wires the CIE provider's `fieldedLexical` option to the in-memory fielded lexical index (`lib/intelligence/retrieval/fielded-lexical.ts`) and tier-honest comment extraction (`lib/code-intelligence/comment-index.ts`) for explanatory queries only; gate-on with an index manager present, comment/documentation facts persist in the existing content-addressed `blob_facts` store (parser `cie-comments`/`v1`, kind `comments:<language>:<lexer|textual-partial>`, validated and rebound to the current path for warm reuse without re-extraction, corrupt/wrong-tier/oversize payloads named `comment-fact-unusable:<path>` / `comment-fact-not-cached:<path>:<reason>` with re-extraction fallback) while the fielded index stays in-memory rebuilt from them — no schema bump, FTS/full-text table or new dependency, and gate-off performs no comment-fact lookup or write; and `features.repositoryActivity` (ADR-0019) enables the local commit index, optional host-injected structured adapter (`RegisterOptions.activityStructuredProvider`/`activityCutoff`) and the experimental `activity_search`/`activity_get` tools (`lib/pi/tools/activity.ts`), registered at `session_start` only while on. Under `features.projectContext`, prompt delivery additionally uses the in-memory project documentation index with the turn's task text, the deterministic Rules Resolver, and textual-fallback structural change context (no CIE facts are built per prompt turn). Three further default-off, tighten-only gates complete the set (`features.testIntelligence` ADR-0020, `features.verificationContext` ADR-0021, `features.semanticIntelligence` ADR-0022): the composition in `lib/pi/index.ts` reads each flag — test/semantic ride the structural-provider seam into retrieval, which appends bounded labels/hints to the provider report detail only (evidence, selection, completeness and limits unchanged; nothing executed, no server started); verification context is an infallible observer on the existing bash-result hook recording into a bounded session store cleared on compaction/`session_tree`/start/shutdown. Gate-off for all three: nothing computed or recorded, shipped behaviour byte-identical, no new tool registered.

Never stop an unrelated daemon. Handle reload, abnormal termination, stale leases and cancellation. A provider may own its own shared daemon; do not duplicate it by default.

## 6. Result data flow and trust boundaries

```mermaid
flowchart LR
    Call[Validated tool call] --> Auth[Host policy + scoped authorization]
    Auth --> Exec[Native or owned execution]
    Exec --> Raw[Captured or received result]
    Raw --> Normalize[Typed normalization]
    Normalize --> Aug[Optional evidence enrichment]
    Aug --> Delta[Context visibility and delta]
    Delta --> Render[Model-facing rendering]
    Render --> Check[Integrity / schema validation]
    Check --> Model[Agent]
    Raw --> Store[(Bounded local store)]
    Store --> Recall[Authorized recall]
    Recall --> Check
    Check -- optimizer fails --> Fallback[Available original result]
    Fallback --> Model
```

Authorization is fail-closed; optimization is fail-safe. Repository contents, output and project configuration are untrusted. Never execute a pattern or filter from a repository without explicit trust. Store raw data only according to policy; raw capture is not guaranteed when the host already truncated. Tool output never becomes instructions. Programmatic structured output remains truthful and schema-valid. Deduplication occurs only after proving the model has a reconstructible baseline.

## 7. Architectural decisions and evolution

Accepted decisions are recorded as ADRs in [`adrs/`](adrs/); the initial design decisions are [ADR-0001](adrs/0001-typescript-modular-extension.md) and [ADR-0002](adrs/0002-native-shell-semantics.md). Use one ADR per significant departure, including alternatives, actual evidence, risks and reversibility.

- If CIE exposes insufficient evidence, report the gap honestly and use textual fallback; expand CIE coverage behind a documented benchmark and explicit scope approval.
- A TypeScript service/worker may be introduced for process isolation if measured; it is not the initial architecture.
- Rust is deliberately excluded from this implementation handoff.
- [ADR-0008](adrs/0008-document-and-configuration-retrieval.md) records the non-code retrieval decision: one tool with a content selector, an internal provider, on-demand extraction first and a conditional per-checkout index.

Shell is a host-independent advisory subsystem; see [Shell execution](SHELL_EXECUTION.md). Never turn a parsed script into separate processes.

The Pi adapter executes once; shell observations feed evidence and output engines through contracts.

## 8. Open questions

- **CI enforcement.** Resolved: `.github/workflows/ci.yml` runs `typecheck`, `check:boundaries`, unit and integration on Node 22 for every push to `main` and every pull request. Branch-protection enforcement of that check is still a repository setting (owner: jonasotoaguilar).
- **Document status.** This document says `proposed normative architecture` while [ADR-0001](adrs/0001-typescript-modular-extension.md) records the design direction as accepted; whether this wording should change is the owner's call. TBD (owner: jonasotoaguilar).
- **Blueprint tree (§2).** Modules such as `contracts/operations.ts`, `contracts/profiles.ts` and `contracts/index.ts` do not exist yet, so the tree, the packed-file allowlist in `package.json` and the real layout must be kept in step as they land. TBD (owner: jonasotoaguilar).
