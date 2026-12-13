# ADR-0012 — Same-name replacement of a native tool on Pi 1.8.0

**Summary:** registering `read` from one extension **works** on the pinned host: the host's own tool is
superseded silently, the call reaches the replacement, and its `structuredContent` and `details`
survive. What is fatal is a *second extension* registering the same name; the load-time abort is
therefore an extension-versus-extension property, not a property of replacing a built-in. No seam
adds a parameter to a native tool without re-registering it. Recommendation: **adopt behind opt-in
with limits** — replacement only behind the explicit `replacement` mode and only when the known
same-name registrar (Gentle Shell's quiet-tools) is disabled; the default stays `augmented`.

Status: accepted as a bounded probe result (SPIKE-05b). Supersedes the *reasoning* of
[ADR-0009](0009-gentle-shell-compatibility.md) (b) while keeping its operational conclusion.
Date: 2026-12-09.

Pinned host: `@earendil-works/pi-coding-agent` **1.8.0**, run as the installed `pi` on `PATH`
(`/home/sv-home/.local/bin/pi`, `pi --version` = `1.8.0`), Node 22.23.3 on Linux. Every host run
uses an isolated `--agent-dir`, a fresh `mkdtemp` root, `--offline`, `--no-mcp`, a scripted
credential-free provider and no model: no network, no credential, no paid inference.

Fixtures (this ADR is their evidence):

| Fixture | Cases | What it drives |
|---|---|---|
| `tests/integration/compat/same-name-replacement.test.ts` | 11 (10 run, 1 skip) | one real `pi --mode text` host per case; `read` replacement, double registration, load-time query, `tool_call`/`tool_result`/renderer seams |
| `tests/integration/visibility/loadout-metadata.test.ts` | 2 | one real `pi --mode rpc` host per case; the tool declarations a request actually carries |

Both extend the existing probe suites rather than starting a parallel one: the compat probe now also
records the registered parameter names, the arguments a `tool_call` handler saw, and the delivered
`details`/`structuredContent` keys (`tests/integration/compat/probe-extension.ts`); the visibility
probe now records the declared tools per request, resolved with Pi's own `getCurrentTools`
(`tests/integration/visibility/probe-extension.ts`), and a neighbor owns one tool of its own so its
`prepareLoadout` hook can address a name it does not own
(`tests/integration/visibility/loadout-neighbor.ts`).

## Context

[ADR-0009](0009-gentle-shell-compatibility.md) recorded "same-name replacement is unsafe to adopt"
because "Pi 1.8.0 aborts at load time on a duplicate tool name", observed with Gentle Shell's
quiet-tools. A02 (`read` `section`/`key`) and E02 (annotating `read`/`grep` results) both depend on
that verdict, and the verdict mixed three different facts: replacing a *built-in*, replacing *beside
another extension*, and *adding a parameter*. This probe separates them on a real host.

## Observed

### (1) One extension registering a native tool name

| Observation | Evidence |
|---|---|
| A single extension that registers `read` starts the host (exit `0`) and **owns** `read`: the inventory reports its path, not `builtin:read`. | case `the replacement answers the call and its structured content and details survive` |
| The host's own tool is superseded **silently**: no conflict line on stderr, no warning, no "was not loaded" notice. Source: `_refreshToolRegistry` builds the registry from the base tools and then `definitionRegistry.set(tool.definition.name, …)` for every extension tool (`dist/core/agent-session.js:3010`, `:3034`), and `detectExtensionConflicts` only compares *extensions* with each other (`dist/core/resource-loader.js:991`), so a base tool is not a conflict candidate. | same case, plus `dist/core/resource-loader.js:601-610` |
| The replacement's declared parameters are what the model gets: the inventory reports `["limit","offset","path","section"]`, versus `["limit","offset","path"]` for the untouched host tool. Replacement is therefore the **only** way this package gets its `section`/`key` parameter into a schema. | same case and its control `a native tool nobody replaces keeps the host's own parameters` |
| A replacement's `structuredContent` reaches `tool_result` unchanged, and its `details` survive as an object. Nothing filters structured content by `outputSchema` (contract: `dist/core/extensions/types.d.ts:1137-1145`; runtime: `pi-agent-core/dist/agent-loop.js:613-624`, `core/agent-session.js:450`). | same case: `structuredStatus: "replaced"`, `detailsKeys: ["marker"]` |
| A `details`-only `tool_result` handler is additive: text and `structuredContent` are untouched and the details are delivered. | case `a tool_result handler adds details additively…` |
| Replacing `content` from `tool_result` drops `structuredContent` (documented) and leaves `details` as the chain left them: the runner only sets `details` when a handler returns them (`extensions/runner.js:932-935`) and `_afterToolCall` hands that value on (`core/agent-session.js:446-453`). | same case: `structuredKeys: []`, text `ANNOTATED_CONTENT` |

### (2) What exactly collides

| Observation | Evidence |
|---|---|
| **Two extensions** that register `read` abort the host at load with exit `1` and no session: `Error: Failed to load extension "<second>": Tool "read" conflicts with <first>` followed by `Hint: Start without extensions using "pi -ne".` | case `two extensions registering read abort the host at load, naming the second one` |
| Load order changes only *which* extension is named as the second one; both orders abort. | same case, both orders |
| Source: the loader keeps every extension and pushes the conflict into `errors` (`resource-loader.js:601-610`, `:991-1010`), and the CLI promotes an error diagnostic to a failed startup. `replaceable: true` is what suppresses it, and only inline/builtin extensions can carry that flag (`resource-loader.js:85-113`, `:561`, `dist/extensions/index.js:9-11` — only `codemode`, `tool-search` and `mcp`); a third-party file extension cannot declare it. | `resource-loader.js` cited; not probed at runtime (see Not observed) |
| **One extension registering the same name twice** does not collide: the host starts, and the **second** registration answers (`FIRST_READ` is never seen). Source: `extension.tools` is a `Map` keyed by name (`loader.js:240-249`), so the last `set` wins before conflict detection runs. | case `one extension registering read twice starts, and its second registration answers` |
| **Passing the same extension path twice** (`-e X -e X`) registers it once and starts: the host starts, the path owns `read`, its payload answers, no conflict. | case `passing the same extension path twice registers it once` |
| The tool inventory is **not readable while extensions load**: `pi.getAllTools()` throws `Extension runtime not initialized. Action methods cannot be called during extension loading.` (`loader.js:110-131`), observed from a factory. A pre-registration ownership check therefore cannot exist; the only load-time guard available to an extension is its own environment/config reading. | case `the tool inventory is unavailable while extensions load, so no pre-load ownership check exists` |
| ADR-0009's late path is unchanged and still the only shape that survives beside quiet-tools: a `session_start` registration takes the name without aborting (`tests/integration/compat/quiet-tools.test.ts`, case `a session_start registration overrides quiet-tools without aborting the host`). | inherited observation |

### (3) The Gentle Shell stack

**Unobserved on this host.** The pinned checkout is absent (`GENTLE_SHELL_ROOT` unset,
`~/dev/upstream/gentle-shell` missing), so the fixture keeps the existing skip:
`quiet-tools beside a read replacement aborts the host (needs the pinned checkout)` skips with the
one shared diagnostic (`tests/integration/compat/support.ts` `SKIP_REASON`). Nothing about the full
stack — the other 32 extensions, the launcher takeover shape, quiet-tools' actual behaviour at a
later commit — was re-observed here. ADR-0009's quiet-tools observations remain the only ones.

### (4) Seams that avoid replacement

| Surface | Can | Cannot | Evidence |
|---|---|---|---|
| `ToolDefinition.prepareLoadout` | Rewrite the **model-facing description** of *any declared tool*, including one the hook does not own, and remove a declaration with `hiddenDeclarations` while leaving it active and callable. The hook is collected from every *active* tool (`agent-session.js:1264-1303`), so a tool of our own is enough to address `read`. | Change a parameter schema, execution, or validation. `ToolLoadoutChanges` is exactly `{descriptions?, hiddenDeclarations?}` (`types.d.ts:466-474`) and only those two fields are read (`agent-session.js:1279-1291`). | `loadout-metadata.test.ts`: the request declares `read` with the rewritten description and the host's own `["limit","offset","path"]`, although the hook also returned a `parameters` change; the hidden case drops the declaration and the call still runs |
| `registerToolRenderer` | Choose how a call is *drawn*: the resolver returns `Pick<ToolDefinition, "renderShell" \| "renderCall" \| "renderResult">` (`types.d.ts:546-551`, `:1309`) and runs in extension load order for the TUI (`extensions/runner.js:556-559`). | Anything on the execution path: parameters, arguments, execution, results. | compat case `a tool renderer resolver for a native name is accepted and changes no execution`: exit `0`, `read` stays `builtin:read`, the native bytes answer |
| `tool_call` hook | Mutate `event.input` **in place** with no re-validation afterwards (`types.d.ts:1007-1011`; `agent-session.js:398-418`), so a handler can translate a native call's arguments or block it. Parameters sent by the model are validated first against the *owner's* schema (`pi-agent-core/dist/agent-loop.js:497-510`), but an undeclared key is not rejected: `validateToolArguments` parses with coercion and no `additionalProperties:false` (`pi-ai/dist/utils/validation.js:49-61`). | Declare anything: the model only learns about a parameter from the owner's schema and description, and the native tool ignores keys it does not know. | compat cases `a tool_call handler patches a native call's arguments…` (offset/limit applied, line 1 skipped) and `an argument the native schema does not declare reaches the hook and is ignored by the tool` (`section` reached the hook, the whole file came back) |
| `ToolDefinition.prepareArguments` | Prepare raw arguments before validation. | Only exists on a definition this extension registers. | `agent-loop.js:465-475` |
| `tool_result` hook | Add `details` additively; rewrite content, error flag or structured content. | Annotate model-facing text without replacing content, and replacing content drops `structuredContent` (`types.d.ts:1137-1141`). | compat case `a tool_result handler adds details additively, and replacing content drops structured content` |

**Conclusion for (4):** there is no seam that adds a *parameter* to a native tool. The only ways to
get one are (a) own the tool definition (replacement), or (b) a description-level convention on top
of `prepareLoadout` plus `tool_call` translation, which leaves the declared schema lying: no
validation, no type, and an undeclared argument that only survives because nothing rejects extra
properties. `A02` must not be built on (b).

## Not observed

- **The Gentle Shell stack** (question 3): checkout absent; quiet-tools ownership, the fatal
  coexisting-replacement case and everything else in ADR-0009 stay as recorded there.
- **The interactive TUI**: all runs were `--mode text` or `--mode rpc`. A `registerToolRenderer`
  resolver is never *called* in those modes, so the drawing path itself was not exercised — only
  that registering one changes nothing about execution.
- **`replaceable` at runtime**: that a third-party extension cannot declare itself replaceable was
  read from the loader and the built-in registry, not driven. The `codemode`/`tool-search`/`mcp`
  replacement path was not run either.
- **A real provider**: the scripted provider never validates tool arguments or tool schemas. Whether
  a provider with strict/constrained sampling rejects an argument that the local schema does not
  declare — the risk that makes seam (b) unusable — was not observed.
- **Repeated registration beyond two**: exactly two extensions and exactly two registrations inside
  one extension were driven.
- **A Windows or bundled-Pi host**, and any Pi version other than 1.8.0.

## Decision

**Same-name replacement of `read`/`grep` is technically viable on the pinned host and is adopted
behind an explicit opt-in with limits.** It is not adopted as a default and not adopted for
automatic use beside Gentle Shell.

1. **`augmented` stays the default and the only mode that loads without an explicit user choice.**
   In it this package registers no native name (`tests/integration/compat/augmented-mode.test.ts`,
   A04). None of the replacement-only capabilities (`read` `section`/`key`, `read` symbol/batch,
   `grep` `contextMode`) is advertised in `augmented` mode.
2. **Replacement is registered only under `integration.mode: replacement`, at extension load, and
   only after a *pre-registration environment gate*.** The gate cannot ask the host who owns a name
   — `getAllTools()` throws during load (observed) and conflict detection runs after every factory
   has returned. It therefore declines whenever a same-name registrar is expected: Gentle Shell
   markers present (`PI_PROGRAM_STATUS_APP=gentle-shell`, `GENTLE_PI_AGENT_HOME`,
   `GENTLE_SHELL_CHILD_PACKAGE_INJECTION`) together with quiet-tools not disabled
   (`GENTLE_PI_QUIET_TOOLS` unset or not `0`). Declining prints one diagnostic naming the reason and
   the two ways to proceed (disable quiet tools, or stay augmented). This is the only shape that
   keeps the user's `pi` starting: the failure mode is a startup abort with no session, no recovery,
   and a hint to disable extensions.
3. **A late `session_start` registration is not adopted.** It is the one shape that survives beside
   quiet-tools (ADR-0009), but it silently overrides another extension's tool with no diagnostic and
   no ownership evidence, and no measurement justifies it. If it is ever revisited, it needs its own
   probe.
4. **Replacement owns the whole contract.** Because the host does not compare a replacement's
   `details`, `structuredContent` or errors with the native tool, `read`/`grep` replacement must
   keep the native shapes and be pinned by fixtures that validate valid *and* invalid native calls
   against both implementations (A02's definition of done). The host will not catch a divergence.
5. **A02 may proceed behind that opt-in**, implementing `read` `section`/`key` in the replacement and
   keeping the augmented surface unchanged. Do not implement the description-convention seam.
6. **A04's adapter needs one correction**: it may no longer assume that a configured
   `replacement` mode is either refused or harmless — it must report whether the pre-registration
   gate declined, and why. Detecting Gentle Shell stays generic (markers, not process names).
7. **`grep` is replaced under the same rule, once the rule was actually met.** The earlier
   adopt-with-limits reason — a replacement "cannot keep the host's grep bytes, notices and details
   identical yet" — is superseded by the shape that keeps them trivially: the replacement does not
   reproduce the host's grep, it **delegates matching to the host's own
   `createGrepToolDefinition`** and returns that result object unchanged, so `details` is literally
   the host's `GrepToolDetails` and `grep` still declares no `outputSchema`. Exact-hit order,
   exhaustiveness, ignore/filter/context/limit semantics, the match-limit and truncation notices and
   every error message are the host's. The replacement's contribution is **appended to `content`
   only**, delimited and bounded, so dropping it leaves the matches byte for byte. The gate's
   admission rule follows from this: a name is admitted when its replacement preserves the host's
   result object.

### Consequences for E02

E02 (`read`/`grep`/`search` result annotation "behind the augmentation arm") is **not** unblocked by
this probe for `augmented` mode: the only additive result surface is `details`, which is display-only,
and every model-facing rewrite replaces `content` and drops `structuredContent` (re-observed here).
Its viable home is the same owned replacement as A02, where the tool returns the annotated text
itself — so E02 follows A02's opt-in instead of needing a seam of its own.

### Corrections to ADR-0009

- Its decision text says replacement is unsafe because "Pi refuses to start when two extensions
  register the same tool name"; the precise statement is that a *second extension* registering the
  name is fatal, while a single extension replacing a built-in is silent and supported. Its final
  operational rule (keep `augmented`, opt-in with quiet-tools disabled, do not rely on load order)
  stands unchanged.
- Its decision item 2 proposed checking `pi.getAllTools()` ownership at `session_start`. For the
  load-time collision that check comes too late (the host has already aborted, or not), and for the
  late path it does not make the override diagnostic. The gate that matters is the pre-registration
  environment check in decision 2 above.
- Its open follow-up about the loader comment versus CLI behaviour is resolved in one direction: the
  CLI treats the conflict diagnostic as fatal in print mode (exit `1`, observed), whatever the loader
  comment says about precedence.

## Alternatives

- **Keep replacement refused everywhere (ADR-0009 as written).** Rejected: the observation that
  replacement of a built-in works, silently and with intact `structuredContent`/`details`, means A02
  and E02 are implementable with a bounded opt-in instead of waiting for a host change.
- **Adopt replacement unconditionally.** Rejected: beside quiet-tools it turns every start into
  exit `1`, and the user only sees a loader error.
- **Build `read section` as a description convention plus `tool_call` translation.** Rejected: the
  declared schema would not carry the parameter, nothing validates it, and the whole path depends on
  a provider tolerating undeclared arguments — unobserved, and the opposite of the honest-schema rule
  the contracts follow.
- **Full Gentle Shell stack run.** Still out of scope, as in ADR-0009: the checkout is absent here
  and its install/build scripts must not run.
