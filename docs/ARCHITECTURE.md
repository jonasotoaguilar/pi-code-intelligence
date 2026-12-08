# Architecture — modular Pi extension

Status: proposed normative architecture. All first-party executable implementation, tests, and benchmark runners are TypeScript (`.ts`). JSON configuration, SQL embedded in TypeScript migrations, Markdown assets and documentation are data, not additional implementation languages. No Rust component is in the initial scope. A future language change requires an ADR and user approval.

## 1. Packaging references and decisions

Pi discovers extension entry points from its package manifest and supports TypeScript extension factories. Follow the pinned [Pi package documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md) and [extension API](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md). Pi does not mandate this application's folder structure.

Choose a **modular monolith with ports and adapters**. One installable package and one composition root; multiple cohesive modules behind it. No microservices or separate npm packages initially. The module boundaries make a future service extraction possible without paying for it now. Use dependency injection at module boundaries, not a global service locator. Avoid ceremonial interfaces for pure functions and single-use internals.

## 2. Target repository tree

This tree is a blueprint, not a requirement to create empty placeholders. Implement modules as their work items become active. Runtime folders are not present in the documentation handoff yet.

```text
pi-code-intelligence/
├── PRD.md
├── README.md
├── CHANGELOG.md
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
│   │   ├── codegraph/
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
│   ├── integration/{pi,shell,codegraph,git,worktrees,compatibility}/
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
    ├── ARCHITECTURE.md
    ├── SHELL_EXECUTION.md
    ├── TECHNICAL_SPEC.md
    ├── METHODOLOGY.md
    ├── IMPLEMENTATION_PLAN.md
    ├── BENCHMARKS.md
    └── adrs/
```

Prefer `lib/` over a second `src/` tree to match the package layout. Use `tests/` rather than `test/` consistently. Each module exposes a small API; tests mirror those module boundaries. Avoid folders containing only one trivial file until complexity warrants grouping. If a module grows, split by responsibility rather than by generic `utils`, `helpers`, or `services` names. Prompt fragments in `assets/` are loaded by this extension, not registered as Pi user prompt templates or skills; they must not be accidentally injected by resource discovery. `contracts/` contains both human-readable specifications and the future runtime schemas/types; do not implement duplicate schema definitions in tool wrappers.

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
    Ports --> CG[CodeGraph adapter]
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
| lib/pi | application interfaces, contracts and public Pi APIs | direct access to CodeGraph DB or unscoped filesystem |
| extensions | composition root and Pi adapter | business rules, duplicated hook logic |
| tests/benchmarks | public contracts/modules, test support | production code importing test fixtures |

Core functions accept a `RequestContext` with authorized workspace scope, deadline, cancellation and provenance, rather than a Pi context. Adapters translate host signals. Prefer pure parsers, comparators and ranking functions; keep IO behind narrow interfaces. Enforce dependency direction through an import-boundary check in CI. One runtime per Pi session, not one global mutable runtime for all repositories.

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

The knowledge provider is a peer of the CodeGraph and ripgrep adapters behind the same port style, not a wrapper around them: it discovers eligible non-code resources, extracts exact spans on demand, and reports `no-matches`, `unsupported`, `denied`, `timeout`, `partial` and `stale` the same way the existing adapters do. Code, documentation and configuration candidates stay in separate pools until composition, so a long README cannot outrank an implementation and a code-heavy repository cannot bury a direct documentation answer. Discovery and extraction use the existing scope guard and ignore policy; nothing in this provider starts a daemon, fetches a URL or evaluates repository content.

## 4. Package discovery and build contract

Use a single explicit manifest entry to prevent helpers from being interpreted as extension factories. Proposed `package.json` shape (version ranges resolved during SPIKE-01):

```json
{
  "name": "pi-code-intelligence",
  "version": "0.1.0",
  "type": "module",
  "keywords": ["pi-package", "pi-coding-agent"],
  "pi": { "extensions": ["./extensions/index.ts"] },
  "files": ["extensions/", "lib/", "contracts/", "assets/", "docs/ARCHITECTURE.md", "docs/SHELL_EXECUTION.md", "docs/TECHNICAL_SPEC.md", "docs/METHODOLOGY.md", "docs/IMPLEMENTATION_PLAN.md", "docs/BENCHMARKS.md", "docs/adrs/", "PRD.md", "README.md", "CHANGELOG.md", "LICENSE"],
  "scripts": {
    "typecheck": "tsc --noEmit",
    "test": "node --test --experimental-strip-types tests/**/*.test.ts"
  }
}
```

This is a manifest sketch, not a runnable package. The agent must choose and pin a supported Node version, Pi peer dependencies, TypeBox version and TypeScript tooling against the actual loader and package installation behavior. Prefer the host-provided Pi packages as peer dependencies, dev dependencies for typecheck/testing; do not bundle a second Pi instance. Confirm the exact test runner glob behavior on the chosen Node version or implement a TypeScript test discovery runner. Strict TypeScript, ESM, explicit module exports, no generated JS source checked in. Choose a package manager and commit its lockfile; do not silently add installation-time shell scripts. Use `npm pack --dry-run` and an isolated install/RPC smoke test to prove assets and imports resolve. Verify that the packed artifact contains only intended release files from the explicit allowlist. Resolve bundled assets relative to `import.meta.url`, not the user's cwd. Development with explicit extension path or package install is verified against the pinned Pi docs.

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

The extension factory registers handlers only; no daemon or watcher at import time. Use the actual tool execution root, not a presumed session cwd. Each workspace lease is keyed by canonical checkout and common Git directory. Cross-process coordination uses SQLite transactions and bounded locks; an independent service is not required initially. Never stop an unrelated daemon. Handle reload, abnormal termination, stale leases and cancellation. A provider may own its own shared daemon; do not duplicate it by default.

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

The accepted initial decisions are in [ADR-0001](adrs/0001-typescript-modular-extension.md) and [ADR-0002](adrs/0002-native-shell-semantics.md). Use one ADR per significant departure, including alternatives, actual evidence, risks and reversibility. If CodeGraph exposes insufficient evidence, first test its programmatic API and alternate providers. Build a native structural engine only after a documented benchmark and explicit scope approval. A TypeScript service/worker may be introduced for process isolation if measured; it is not the initial architecture. Rust is deliberately excluded from this implementation handoff. [ADR-0008](adrs/0008-document-and-configuration-retrieval.md) records the non-code retrieval decision: one tool with a content selector, an internal provider, on-demand extraction first and a conditional per-checkout index.

Shell is a host-independent advisory subsystem; see [Shell execution](SHELL_EXECUTION.md). Never turn a parsed script into separate processes. The Pi adapter executes once; shell observations feed evidence and output engines through contracts.
