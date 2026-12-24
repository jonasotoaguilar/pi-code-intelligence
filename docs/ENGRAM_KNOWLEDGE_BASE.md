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
  and hashes, content-addressed worktree index, with ripgrep fallback.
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
- **Writes (this package):** never. The Context Engine memory boundary (slice 6) is read-only: `features.memoryContext` (default off) gates advisory reads through a client the host injects at registration (`RegisterOptions.memoryClient`); no Engram client is shipped or loaded by this package, gate-off or no-client reads answer honestly `off`/`unavailable`, and writes stay off unconditionally (`allowWrites:false` is forced at the boundary even if a caller asks). Curated writes remain the host plugin's `mem_*` tools.
- **Writes (host/plugin workflow):** only explicit/curated saves, respecting the canonical Engram workflow: search first,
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

## 7. Coexistence with `gentle-engram` (Pi plugin) and Gentle Shell

There is **one Engram core/store/server**, with layered ownership:

| Componente | Qué posee | Qué NO debe hacer |
|---|---|---|
| **Engram Go core** (`engram`, `engram serve/run`, SQLite+FTS5, HTTP/MCP/CLI) | Binario, DB, HTTP/CLI/MCP endpoints, project/session storage | No es parte de `pi-code-intelligence`; no se empaqueta acá |
| **`gentle-engram` Pi plugin** (`npm:gentle-engram`) | Registra las 25 tools nativas `mem_*` (con `exposure:"deferred"` para algunas), inyecta Memory Protocol en `before_agent_start`, maneja `session_start/shutdown/compact`, captura prompts/tool activity redacted, registra sesión/proyecto vía HTTP, y posee el spawn/conexión al core (`ENGRAM_URL` default `http://127.0.0.1:7437`, `ENGRAM_BIN`, modos compartido/session-owned, single-flight) | No duplicar tools/protocolo a mano; no agregar otra entrada MCP `engram` mientras el plugin nativo esté activo (colisiona `mem_*`) |
| **Gentle Shell** (entorno/launcher compatible) | Provisiona/verifica el binario core y el paquete `npm:gentle-engram` si falta; reutiliza o inicia el server compartido tras verificar compatibilidad; pasa `ENGRAM_URL`/`ENGRAM_BIN=guard`/`ENGRAM_STARTUP_POLICY` al child Pi; **no** registra tools `mem_*`; elimina el bloque de protocolo file-based duplicado porque `gentle-engram` ya inyecta `MEMORY_INSTRUCTIONS`; usa provenance/active `mem_*` para permisos de escritura; respeta selección explícita de env y falla cerrado con su guard | No asumir que puede spawnear/reiniciar el core por su cuenta; no pisar `ENGRAM_BIN`/`ENGRAM_URL`; no duplicar instrucciones |
| **`pi-code-intelligence` (nosotros)** | CIE/code evidence, tools `search`/`read`/etc. El adapter `lib/intelligence/context/engram.ts` es **contrato interno de librería** para el Context Engine | **No** registra tools `mem_*`, **no** inyecta Memory Protocol, **no** abre DB/spawnea servidor, **no** agrega MCP Engram; si Engram no está no inventa memoria; writes sólo por tools nativas del plugin |

**Flujo cuando están los tres activos:** Gentle Shell lanza Pi con el server Engram verificado/guardado; `gentle-engram` conecta por HTTP y expone `mem_*` + instrucciones; Gentle Shell adapta compatibilidad/quiet-tools y no registra memoria; `pi-code-intelligence` sigue siendo sólo code-intelligence (el `EngramKnowledgeProvider` queda inerte hasta wiring opt-in). Todos comparten el mismo store/DB (`~/.engram/engram.db` o `ENGRAM_DATA_DIR`), no hay tres bases distintas.

**Wiring implementado (slice 6, detrás de `features.memoryContext`, default off):**

- Cliente **read-only** inyectado en `lib/pi/index.ts`/Context Engine (`RegisterOptions.memoryClient`, vía `lib/intelligence/context/memory-boundary.ts`), detrás del gate `features.memoryContext`: con el gate apagado no se consulta ningún cliente y el prompt no cambia; sin cliente inyectado toda lectura responde `unavailable` honestamente. **No se envía ningún cliente**: el host inyecta el suyo al registrar; este paquete nunca hace spawn ni usa `ENGRAM_BIN` propio ni abre la DB. Las lecturas son **advisory** (etiquetadas `advisory`/nunca verdad de código) y el contenido se redacta (secret-like) en el borde antes de renderizar, con techo de bytes. Escrituras: **off incondicionalmente** — el boundary fuerza `allowWrites:false` aunque un caller lo pida; las escrituras curadas siguen siendo responsabilidad del plugin (`mem_*`).
- Resolver `project` server-side (`GET /project/current?cwd=...`) en vez de inventar basename; respetar `ENGRAM_STARTUP_POLICY` (ausente/`allow` según contrato del plugin) y devolver `unavailable` si está deshabilitado, en guard, o en modo session-owned con token interno inaccesible; nunca fallar ni abrir el DB directamente.
- Mantener `allowWrites:false` en runtime: las escrituras curadas siguen siendo responsabilidad de las tools `mem_*` del plugin (con su classifier/provenance/session registration), no de nuestro adapter.
- No duplicar `MEMORY_INSTRUCTIONS` ni un `engram` MCP entry; el plugin y Gentle Shell ya son dueños de esas superficies.
- Si se necesita compartir sesión/identidad con más precisión, preferir un contrato/bridge oficial de `gentle-engram` antes que una segunda conexión independiente.
