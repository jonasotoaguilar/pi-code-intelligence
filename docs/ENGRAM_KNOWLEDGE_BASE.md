# Engram — Knowledge Base / memory backend for the Context Engine

Status: **owner decision recorded** (2026-12-20). Engram is the designated
**Knowledge Base / memory pillar** of our Context Engine. CIE remains the
first-party **Code Graph / code-evidence pillar**. Engram is **not bundled into
`pi-code-intelligence`** as a hidden dependency; it is an external prerequisite for the
knowledge/memory front, compatible with Pi's native `mem_*` tools, MCP and CLI. If Engram is
absent, the package must keep working and report the knowledge front as unavailable/fallback,
never fabricate memory.

Official references (reviewed 2026-12-20):

- Repository/README: <https://github.com/Gentleman-Programming/engram>
- Installation: <https://github.com/Gentleman-Programming/engram/blob/main/docs/INSTALLATION.md>
- Agent setup (Pi section): <https://github.com/Gentleman-Programming/engram/blob/main/docs/AGENT-SETUP.md>
- Pi plug-in notes: <https://github.com/Gentleman-Programming/engram/blob/main/plugin/pi/README.md>
- Pi package: <https://pi.dev/packages/gentle-engram> (`npm:gentle-engram`)

## 1. What Engram is, and its boundary with CIE

- **Engram** is a local-first Go binary with SQLite + FTS5, CLI/HTTP/MCP/TUI, and the Pi-native
  `gentle-engram` extension exposing `mem_*` tools. It stores durable, curated knowledge across
  sessions and projects: architecture decisions/rationale, conventions, learnings, repository
  knowledge, session summaries/handoffs, and topic-keyed observations; supports project/scope
  filters, full-text search, update/history/judging, and optional cloud sync (off unless
  explicitly configured).
- **CIE (Code Intelligence Engine)** is deterministic code evidence: syntax/statements/imports/
  exports, import-origin/reexport resolution, callers/tests/impact/flow, verified current bytes
  and hashes, content-addressed worktree index, with CodeGraph/ripgrep fallback.
- **Together:** Engram answers “what did we decide/learn/convention apply?”; CIE answers “what does
  the code currently say, where, and with what provenance?”. A knowledge assertion about code is
  advisory until verified against current CIE/source bytes; conflicts are labeled, not silently
  resolved. The package's existing session **recall** store is ephemeral/workspace/session-scoped
  and does not replace Engram's durable knowledge base.
- **Not a model-facing new tool by default:** in Pi, `gentle-engram` already supplies the native
  `mem_*` tools. Our package's `search` stays the code-evidence tool; Context Plan/Planner and
  internal Knowledge provider may consume Engram through the host/tools/provider boundary. Do not
  register duplicate `mem_*`/Engram tools or require Engram for `search` defaults.

## 2. Current environment status

Verified in this environment on 2026-12-20 (no memory contents or private data read):

```sh
engram --version        # engram 3.8.0
# Pi-native extension present: gentle-engram 0.9.0, pi-engram executable present
```

Engram is already installed/active here, so the `mem_*` knowledge/memory front is available in Pi.
For new environments/other users, install it separately using §3.

## 3. Install / enable for a new environment

### 3.1 Core Engram binary (required for knowledge base)

Choose one; no runtime dependencies beyond the binary (SQLite is embedded via pure Go):

```sh
# macOS / Linux (Homebrew)
brew install gentleman-programming/tap/engram

# Or with Go 1.26+ (current v3 line)
go install github.com/Gentleman-Programming/engram/v3/cmd/engram@latest

# Or download the platform binary from GitHub Releases:
# https://github.com/Gentleman-Programming/engram/releases
```

Verify:

```sh
engram --version
# optional local health/diagnostics (no secrets/config dump):
engram doctor
```

Data defaults to `~/.engram/engram.db` (Windows `%USERPROFILE%\.engram`). Override with
`ENGRAM_DATA_DIR`; use a local filesystem (WAL/network-FS safety is documented upstream). No cloud
account/hosted service is required for the local path; do not commit `engram.db`, credentials or
memory dumps.

### 3.2 Pi-native integration (`gentle-engram` + `mem_*` tools)

With the core binary on PATH, either run the official setup:

```sh
engram setup pi
```

or install the Pi package/variant manually and initialize it:

```sh
pi install npm:gentle-engram@0.9.0
pi-engram init
```

Then **restart Pi** and verify the native `mem_*` tools are available (for example `mem_context`
or `mem_search` in a normal Pi session). Official setup pins the matching package version and
preserves custom package entries; if an older Engram MCP entry remains and you want native-only
writes, remove `mcpServers.engram` and restart (keep other MCP servers). For other agents, upstream
documents `engram setup <agent>` / `--mcp-only`; that is outside this Pi package's scope.

Prerequisites/notes from upstream: Pi `>=` versions supported by current gentle-engram; Node/npm
for the Pi extension; Engram binary and `gentle-engram` should be a validated pair (core 3.8.0 /
gentle-engram 0.9.0 in this environment). If a project pins a plain npm package, upgrade locally
with `pi install --local npm:gentle-engram@0.9.0` from that project.

## 4. How the Context Engine uses Engram

When the knowledge front is wired (Context Plan / Knowledge provider phase):

- **Reads:** use Pi-native tools when exposed: `mem_context` for session/relevant context,
  `mem_search` (project/scope/type/query), then `mem_get_observation` to read full observations
  before relying on them. Never rely on search snippets alone; MCP/CLI equivalents are available
  for other hosts (`engram mcp --tools=core`/`engram search ...` per upstream docs).
- **Writes:** only explicit/curated saves, respecting the canonical Engram workflow: search first,
  read candidates, update the same topic via `mem_update` preserving still-valid facts, save new
  topics with deliberate project/topic_key, and never duplicate across projects. Do not write
  automatic noisy tool dumps or secrets/private data.
- **Scopes:** project/workspace/session/scope isolation is part of the contract; do not merge
  observations across projects. Knowledge retrieved must carry provenance/age/source and be
  labeled as knowledge (not code truth), with conflicts/unresolved surfaced.
- **Context selection:** Knowledge results compete in ranking/novelty/budgets with CIE code
  evidence, docs/knowledge discovery and static analysis; planner may include project conventions/
  decisions for a task, but code facts (paths/ranges/origins/freshness) always come from CIE/source
  verification.
- **Retention/privacy:** local SQLite/FTS5 by default; no automatic cloud sync; no secrets,
  credentials, private prompts or raw sensitive dumps in observations; respect user/project
  retention/delete controls; report unavailable/uninitialized Engram as a named limitation rather
  than inventing memory. Optional remote/cloud/team mode is opt-in and out of default scope.
- **Observability:** count knowledge hits/misses, source/topic, stale/conflict/verified-against-code
  outcomes; never print observation contents in logs/telemetry.

## 5. Verification checklist

1. `engram --version` succeeds and points to the intended binary.
2. `engram doctor` (or upstream health check) reports the local store usable; data dir is local.
3. In Pi after restart, native `mem_*` tools are exposed (`mem_context`/`mem_search` respond; do
   not paste private observations into docs/repo).
4. CIE/`search` still works if Engram is absent (fallback, no dependency for package load); with
   Engram present, the future knowledge provider can query/save via the host tools.
5. No `engram.db`, credentials, secrets or private observations are committed; no cloud enabled
   implicitly.

## 6. Troubleshooting / upgrades

- Core binary missing/old: reinstall from §3.1, verify `engram --version`; upgrading a running
  serve process requires restarting that process (see upstream `INSTALLATION.md#after-upgrading`).
- Pi package stale/mismatched: run `engram setup pi` with the current core, or
  `pi install npm:gentle-engram@0.9.0`; restart Pi. Do not edit the upstream plug-in cache manually.
- If Pi already has an Engram MCP entry and native writes/tools conflict/misbehave, follow
  upstream `AGENT-SETUP.md`: remove only `mcpServers.engram` for native-only mode; keep other MCP
  servers.
- Engram unavailable at runtime: CIE/code exploration continues; knowledge provider reports
  `engram-unavailable`/fallback and does not fabricate memory.
