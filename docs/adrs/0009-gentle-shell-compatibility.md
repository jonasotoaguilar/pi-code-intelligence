# ADR-0009 — Gentle Shell compatibility probe (SPIKE-05)

**Summary:** same-name replacement of native `read`/`grep` beside Gentle Shell is unsafe to adopt, because Pi 1.8.0 aborts at load time on a duplicate tool name; `augmented` stays the only supported mode through the gate.

Status: accepted for the G0 gate. Observed on Gentle Shell commit `cd91ec4714442e0c301de4238f34239aa82218b7` (`gentle-pi` 5.2.1) with the installed Pi 1.8.0, Node 26.8.1, on Linux. Date: 2026-12-08.

## Context

SPIKE-05 must answer five bounded questions before A04 may build a compatibility adapter: (a) how Gentle Shell loads and how this extension loads beside it; (b) what quiet-tools registers, the same-name collision outcome, and an approved disable/replace procedure; (c) whether this package's bash `tool_result` hook and `explore`/`recall` still work when Gentle Shell's extensions load; (d) whether extensions and environment propagate to child agents, and whether role identity and task metadata reach our configuration layers; (e) how an allowed/denied role tool set, including internal backend tools, behaves.

This is a probe, not a feature. [Section 11 note 1](../IMPLEMENTATION_PLAN.md) says native `read`/`grep` stay untouched through the gate and same-name replacement is adopted only if it proves safe, so this record decides only whether replacement may proceed and what A04 must do.

The Gentle Shell checkout is read-only. The probe copies `extensions/quiet-tools.ts` and the `lib/` and `scripts/` modules it imports into a `mkdtemp` tree before loading them in a real host; it reads the rest of the checkout as source or calls its pure modules. Every host run uses an isolated `--agent-dir`, `--offline`, `--no-mcp`, a faux provider and no model. No credentials are read and the user's `~/.pi` is never touched.

Fixtures: `tests/integration/compat/{source-contract,package-load,quiet-tools,rpc-child,tool-selection}.test.ts` with `support.ts`, `host-driver.ts` and `probe-extension.ts` in the same directory. They skip with one message when the checkout is absent, or when `GENTLE_SHELL_ROOT` points elsewhere.

## Observed

### (a) How Gentle Shell loads, and how this extension loads beside it

| Fact | Evidence |
|---|---|
| The package manifest declares one directory of extensions: `pi.extensions: ["./extensions"]`. Pi expands a directory entry into its direct `*.ts` files, one level deep. | `package.json:70-72`; `extensions/` holds 33 direct `.ts` files and no `index.ts`; fixture `package-load` loads a generated directory-manifest package and both member extensions appear in the host inventory |
| The launcher has three injection shapes. No declaration: `-e <packageRoot>` once. Declaration it accepts: no injection at all. Takeover: `--no-extensions`, then `-e` for every other settings package, then every loose extension file, then its own package root last. | `lib/gentle-shell-launcher.ts:1206-1240`; fixture `source-contract` asserts the exact argv and dedupe |
| Both injecting shapes also export the same `-e` set plus `noExtensions` in `GENTLE_SHELL_CHILD_PACKAGE_INJECTION` for child launches; every other shape deletes an inherited value. | `lib/gentle-shell-launcher.ts:1255-1260`, `lib/child-package-injection.ts:8-52`; fixture `source-contract` |
| The launcher sets `PI_CODING_AGENT_DIR`, `PI_PROGRAM_STATUS_APP=gentle-shell` and `GENTLE_PI_AGENT_HOME` for the host, so an isolated home is visible to extensions. | `lib/gentle-shell-launcher.ts:1248-1250` |
| Loose-extension discovery (`<agentDir>/extensions`, `<cwd>/.pi/extensions`) is name-sorted, skips dotfiles and `*.d.ts`, and includes `<subdir>/index.ts` or `index.js`. | `lib/gentle-shell-launcher.ts:1071-1115`; fixture `source-contract` |
| Pi loads CLI `-e` paths before settings-discovered extensions (`mergePaths` puts the CLI list first and dedupes). | Pi 1.8.0 `dist/core/resource-loader.js:803-816` |

This package is an ordinary Pi package (`pi.extensions: ["./extensions/index.ts"]`). Beside Gentle Shell it is a second extension, loaded either from the same settings list (`--link` with a declaration) or as a loose/settings package in the isolated home. Fixture `package-load` observes a directory-manifest package and this package in one host with both tool sets registered.

### (b) quiet-tools: registration, collision outcome, disable/replace

| Fact | Evidence |
|---|---|
| quiet-tools registers **same-name replacements** for `read`, `grep`, `find`, `ls`, `edit` and `write` by spreading the host's own tool definition and replacing only the renderers. | `extensions/quiet-tools.ts:34-42` (`TOOL_CREATORS`), `849-858` (`registerQuietTool`), `893-895` (registration loop); fixture `quiet-tools` observes all six owned by the copied extension path |
| `bash` is **not** replaced: only a `pi.registerToolRenderer` resolver draws it, so execution and schema stay native. | `extensions/quiet-tools.ts:898-905`; fixture `quiet-tools` observes `bash` owned by `builtin:bash` |
| It is enabled unless `GENTLE_PI_QUIET_TOOLS=0`; there is no per-tool switch. | `lib/quiet-tools-config.ts:1-6`; fixture `quiet-tools` observes all seven names back on `builtin:*` with the variable set |
| **Two extensions registering the same tool name are fatal in Pi 1.8.0.** The CLI exits `1` before any session starts and prints `Failed to load extension "<second>": Tool "read" conflicts with <first>`. Reversing the `-e` order only changes which extension is named as the second one; neither order starts a session. | Fixtures `quiet-tools` (two generated `read` extensions, and a generated `read` plus the real quiet-tools) and `rpc-child` (same collision through `--extension` in RPC mode); both observe exit 1 and zero observation records |
| Source of that outcome: the loader keeps both extensions and records the conflict as an error diagnostic, but the CLI promotes any error diagnostic to a fatal startup failure. | Pi 1.8.0 `dist/core/resource-loader.js:601-610` and `:606` (comment says load order would decide), `dist/main.js:727`, `:801`, `:837-843` (exit 1); the source comment and the observed CLI behaviour disagree, and the CLI behaviour is what the user sees |
| Gentle Shell already works around this: pi-pretty's five native tool names are removed through `PRETTY_DISABLE_TOOLS` whenever quiet-tools is enabled. Its documentation states that Pi rejects duplicate `read`, `edit` and `write` registrations. | `extensions/pi-pretty.ts:68-73`, `lib/quiet-tools-config.ts:2-13`, `docs/readme-reference.md:231` |
| **Approved disable procedure:** `GENTLE_PI_QUIET_TOOLS=0` disables every quiet-tool registration and leaves native tools untouched. **Approved replace procedure:** disable quiet-tools with that variable first, then let the replacement register; a generated `read` replacement next to the copied quiet-tools starts cleanly and owns `read` only in that configuration. | Fixture `quiet-tools`, cases `GENTLE_PI_QUIET_TOOLS=0` and `with quiet-tools disabled, an authorized replacement loads and owns read` |
| **Late registration behaves differently.** A tool registered from `session_start` (after extensions have loaded) with a name quiet-tools already owns does **not** abort the host: the host starts, the later registration silently owns the name, and no conflict is reported. Conflict detection runs only at extension load. | Fixture `quiet-tools`, case `a session_start registration overrides quiet-tools without aborting the host`: exit `0`, `getAllTools()` reports the probe extension as `read`'s owner, the call returns the late tool's marker, and stderr has no conflict line |

### (c) Bash hook and `explore`/`recall` beside quiet-tools

With a scratch copy of the real `quiet-tools.ts` loaded and this package wired in its default `augmented` mode (`features.explore` and `features.recall` on through the isolated config):

- the host starts cleanly (exit `0`), and the six quiet-tools names stay owned by the quiet-tools extension;
- the native `bash` call `seq 1 2500` still reaches this package's `tool_result` hook: the delivered text ends with the recall line `Recall: R…-… — display omitted 500 of 2500 lines`, so the hook observed the result and captured the bytes;
- the immediately following `recall` call returns `status: found` and says nothing was re-executed;
- `explore` and `recall` appear in the host inventory owned by this extension's source path and are active.

Evidence: fixture `quiet-tools`, case `the bash hook still observes results and explore/recall coexist`. In `augmented` mode this package registers no native name, so there is nothing to collide with.

### (d) Child launches: extension and environment propagation, role identity

| Fact | Evidence |
|---|---|
| A delegated child is spawned as `pi --mode rpc --session-dir <dir>`, then `--no-extensions`/`--extension <path>` from the launcher's child injection, optionally `--session`, `--model`/`--thinking`, `--tools <list>` and `--append-system-prompt <file|text>`. | `lib/agents-runner.ts:443-463`; `lib/child-package-injection.ts:43-52` |
| The child environment is the parent's plus `GENTLE_PI_AGENTS_CHILD=1`, an owned-IPC marker, `GENTLE_PI_AGENTS_REQUESTED_TOOLS`, and conditionally `GENTLE_PI_AGENTS_CHILD_JOBS` and `GENTLE_PI_AGENTS_NO_SKILLS_CATALOG`; stale verifier and selection variables are removed. | `lib/agents-runner.ts:292-308`, `:896-926` |
| The exact child flag shape really loads this package: `--mode rpc --no-extensions --extension <our index.ts>` registers the `code-intelligence` command in an isolated RPC host. | Fixture `rpc-child`, case `--no-extensions --extension loads this package into an RPC host` |
| **Role identity is not in the environment.** No variable carries the agent name or task id; the role and task arrive as `--append-system-prompt` text, and the task's session directory is an argv path. | `lib/agents-runner.ts:443-463` (no name/task env), `:923-926` (only the markers above); fixture `source-contract` lists the injected variables |
| Role tool overlays merge low to high: `<configHome>/agent-overlays.d/*.json` (name-sorted), then `<configHome>/tools.json`, then `<cwd>/.pi/gentle-ai/tools.json`; higher sources win per tool, and add/remove are applied to the agent's markdown tool list. | `lib/agent-tool-overlay.ts:5-11`, `:64-111`, `:113-117`; `lib/agents-config.ts:289-302`; fixture `source-contract` |

Consequence for our configuration layers: they can read the agent home and these environment markers, but not role identity. Role/task awareness would have to come from the append-system-prompt text or a project/session path, neither of which our current config layers read; no such layer exists today.

### (e) Allowed and denied tool sets, including internal tools

| Fact | Evidence |
|---|---|
| A child's `--tools <a,b,c>` is a plain allowlist, not an addition; the host filters the tool registry by it, so a registered but denied tool is not merely inactive — it is absent from `getAllTools()`. | Pi 1.8.0 `docs/cli.md:123-132`, `dist/core/agent-session.js:3023`; fixture `tool-selection` observes `explore` and `recall` absent with an allowlist that omits them |
| Naming `explore,recall` in `--tools` activates them for that role, and `edit` stays off because a plain list replaces the default selection. | Fixture `tool-selection`, case `naming them in --tools activates them for that role` |
| `explore` and `recall` are `direct` exposure, so they are not reachable from `codemode` when a role omits them (only `codemode`/`deferred` tools stay callable regardless of activation). | Inventory records `exposure: "direct"` in fixture `tool-selection`; Pi 1.8.0 `docs/extensions.md:1955`; `contracts/TOOL_CONTRACTS.md` default exposure |
| A role overlay can hide `explore`/`recall`: `remove` deletes the names from the agent's tool list before the child gets `--tools`, and the host then filters them out entirely. | `lib/agent-tool-overlay.ts:113-117`; fixture `source-contract` builds the three overlay sources and applies the merge to a list containing `explore` and `recall` |
| No packaged Gentle Shell agent declares `explore` or `recall`; the worker declares `read, grep, find, edit, write, bash, codemode, mem_save`, the verifier adds `bash`, the explorer has no mutation tools, and both judges start with the literal `"*": false` deny-all sentinel the runner strips. | `assets/agents/gentle-ai-worker.md`, `gentle-ai-verify.md`, `gentle-ai-explore.md`, `jd-judge-a.md`, `jd-judge-b.md`; fixture `source-contract` parses the frontmatter |

### Other observed facts

- Our commands and tools do not collide with Gentle Shell's namespace: our only command is `code-intelligence`, Gentle Shell registers `gentle:*`, `skill-registry:refresh` and other names, and neither package registers flags (`lib/pi/commands/doctor.ts:184`; Gentle Shell's `extensions/gentle-ai.ts` and `extensions/gentle-shell.ts` command registrations).
- The ADR-0003 open question about "two extensions registering the same tool name at runtime" is now answered for Pi 1.8.0: the process does not start, so there is no winner and no order dependence to exploit.

## Not observed

- **The full Gentle Shell package.** Only `quiet-tools.ts` and its library/script dependencies were copied and loaded. Interactions with the other 25 extensions (`gentle-shell.ts`, `gentle-agents.ts`, `gentle-ai.ts`, telemetry, memory and its native review stack) were not exercised; a real `gentle-shell` launch was never run because the checkout is read-only and its install/build/scripts must not be run.
- **Interactive TUI behaviour of the collision.** Print and RPC modes were observed (both exit 1). `dist/main.js:834-843` exits on any error diagnostic in every mode, but the TUI itself was not started.
- **A real model-driven child spawn.** Child argv and environment were read from the pure modules and the RPC flag shape was run; an actual `subagent_*` delegation would need a model and credentials, which were not used.
- **The declaration case end to end** (our package and a linked gentle-pi both discovered from `settings.json`): the launcher's no-injection branch is source evidence, not a run.
- **A Gentle Shell bundled Pi or Windows.** The probe used the installed Pi 1.8.0 on Linux.
- **Any Gentle Shell per-tool disable.** None was found; whether the project would accept one is a Gentle Shell decision.

## Decision

**Same-name replacement of `read`/`grep` on Gentle Shell is UNSAFE to adopt** with the runtimes observed and the implementation this package has today.

The reason is stronger than order dependence: Pi 1.8.0 refuses to start when two extensions register the same tool name at load time (observed exit 1 in print and RPC mode, in both load orders). If this package registers `read` or `grep` while Gentle Shell's quiet-tools is enabled, the user's Pi fails to start, in every launch shape the launcher has. Load order cannot rescue it, and the failure surfaces only as a startup diagnostic. There is no per-tool opt-out of quiet-tools today; only the global `GENTLE_PI_QUIET_TOOLS=0`.

A `session_start` registration is the one technically viable alternative: it starts the host and silently takes the name (observed). That is not "safe" yet, because it is a silent override of another extension's tool with no diagnostic, and it is a new registration design this package does not have. It is also not covered by any measurement that would justify it, so the gate keeps native `read`/`grep`.

**A04 must therefore:**

1. Keep `augmented` as the only supported mode on Gentle Shell and keep native `read`/`grep` untouched through the gate (section 11 note 1).
2. Never register a same-name native replacement at extension load while another extension may also register it, in any mode or launch shape. If replacement is ever implemented, register it from `session_start` only after checking `pi.getAllTools()` ownership and decline — with an explicit diagnostic — when another extension already owns the name. A load-time replacement must not exist: there is no losing state, the host aborts. A late replacement bypasses the load-time check, so the ownership gate is what stands between the user and a silent override.
3. Treat replacement as an explicit opt-in that requires `GENTLE_PI_QUIET_TOOLS=0` (or a future Gentle Shell per-tool opt-out) *and* the post-load ownership check above. Document that condition and the global rendering cost of disabling quiet tools.
4. Detect Gentle Shell generically — isolated home markers (`PI_PROGRAM_STATUS_APP=gentle-shell`, `GENTLE_PI_AGENT_HOME`, `GENTLE_SHELL_CHILD_PACKAGE_INJECTION`) — and report in `doctor`: quiet-tools ownership of the six names, which mode is effective, and whether replacement was declined. Do not infer availability from process success.
5. Keep `explore`, `recall`, `code-intelligence` and any other uniquely named surface as the coexisting integration; expose the allowed/denied role set through the existing contract, not with new names. A role allowlist removes denied tools from the registry, so ownership checks must run against tools the role actually admits.

Two follow-ups are reported, not fixed here:

- The launcher comment `lib/gentle-shell-launcher.ts:1190` says its own package root is injected last "so it wins any conflict". Observed behaviour does not resolve tool conflicts by order; the host aborts. The comment overstates what last position buys (it still wins native discovery, which is not a conflict).
- Pi's loader comment (`dist/core/resource-loader.js:606`) says conflicts are reported and precedence follows load order, while the CLI exits 1 on that same diagnostic. This ambiguity is worth pinning in a future Pi version check; A04 must not depend on either reading.

## Consequences

- The gate slice, `explore` and `recall` work unchanged beside Gentle Shell in `augmented` mode; the bash capture hook observes native results and capture stays reliable.
- Replacement-only features (`read` symbol/outline/batch, `grep` contextMode) remain unavailable on the user's runtime until the explicit opt-out and ownership check exist. That matches the plan: they are not advertised in `augmented` mode.
- A04's compatibility adapter is now bounded: no tool registration, environment detection, ownership reporting in `doctor`, and a documented disable-then-replace procedure. Any extension registration it adds must be `session_start`-time and collision-aware; a late registration is a silent override, so the ownership check and its diagnostic are part of the feature, not an optimization.
- Role metadata is not available to our configuration layers as an environment fact. If A04 needs role-aware behavior it must read the append-system-prompt/session shape or ask Gentle Shell for a contract; that is a new decision, not a compatibility probe result.
- The probe fixtures are skippable and offline, so they can run in CI beside the rest of the integration suite without Gentle Shell installed.

## Alternatives

- **Rely on load order to win the name.** Rejected: both orders abort the host; order only selects which extension the error names.
- **Register the replacement and detect later that it lost.** Rejected: there is no post-start state to detect.
- **Ship replacement with a blanket request to disable quiet tools.** Partly accepted: it is the only approved procedure found, but it must be the user's explicit opt-in because it changes every quiet tool card in their session.
- **Patch or configure Gentle Shell to stop registering read/grep.** Out of scope: the checkout is read-only and a per-tool switch does not exist.
- **Run the full Gentle Shell stack in the probe.** Rejected for now: the isolated launcher owns its own home and install, and the probe cannot run its install/build scripts against user data. The full-stack interactions stay unobserved and are listed above.
