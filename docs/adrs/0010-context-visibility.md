# ADR-0010 — Context visibility on Pi 1.8.0

**Summary:** a visibility registry is safe only as a bounded "present in Pi's pre-request transcript at request N" claim; using it to omit repeated evidence is unsafe, so every result is delivered in full.

Status: accepted as a bounded probe result (SPIKE-04, T14). Records only what was observed on the
pinned host. Date: 2026-12-08.

Pinned host: `@earendil-works/pi-coding-agent` **1.8.0** (repository dev dependency, lockfile
pinned). Host transport under test: a scripted, credential-free provider registered by the probe
extension; no network, no credential and no paid model was involved. Pi source paths below are
relative to that package root; evidence names are the real-host integration cases in
`tests/integration/visibility/` (`context-visibility.test.ts`, `context-invalidation.test.ts`).

## Context

[SPIKE-04](../IMPLEMENTATION_PLAN.md) has to decide, from observation, whether a
visibility registry — a per-request record of which evidence is actually in the model's context —
is feasible on Pi 1.8.0, so that result deltas and repetition suppression (O04-O06, E-14
omission) can either be built on it or stay disabled. [TECHNICAL_SPEC §3.4](../TECHNICAL_SPEC.md)
already states the intended rule: a result is suppressed only when the existing registry proves
the earlier evidence is current **and** actually model-visible; otherwise it is delivered again.

The probe drives one real `pi --mode rpc` host per case with an isolated `--agent-dir`, a sanitized
environment, `PI_OFFLINE=1`, `HOME`/`TMPDIR` inside the scratch root and a scripted provider that
records, per model request, the transcript Pi hands a transport and the message list a transport
without mid-conversation system messages would send (`collapseSystemMessages`, the same helper
Pi's own transports use: `api/google-shared.js:191`, `api/bedrock-converse-stream.js:29`).

## Observed

### (a) What an extension can read about the outgoing context

| Observation | Evidence |
|---|---|
| `context` runs once per model request with the conversation **only**; Pi filters out system messages and restores the prompt and tool state after every handler (`dist/core/extensions/runner.js:1021-1049`, filter at `:1027`) | request 1 recorded roles `["user"]`, no system message |
| `context_with_system` then runs on the full transcript, leading system message included (`sections`, `toolsAdded`), and the returned list is used as returned (`runner.js:1050-1078`) | for a plain turn the recorded transcript has the same message hashes the transport received |
| The transport receives what Pi derived from that transcript: `convertToLlm` then `normalizeContext` (`pi-agent-core/dist/agent-loop.js:268-281`, `pi-ai/dist/utils/transcript.js`). Agent messages Pi invents are converted, so the role an extension sees is not always the role the model sees | a `custom` message appears as role `custom` in `context` and as a `user` message in the transport |
| Tool results carry `toolCallId` all the way to the transport, so a request can state exactly which delivered results it contains | requests after a tool call list `call-alpha` / `call-beta` |
| `before_provider_request` fires only when the transport implementation calls `options.onPayload`; the payload is that transport's own request body, so its shape is transport-specific (`runner.js:1081-1112`; built-in transports that call it: `pi-ai/dist/api/anthropic-messages.js:542`, `openai-completions.js:127`, `pi-messages.js:265`, whose body is `{model, context, options}`) | with a transport that calls `onPayload` the event fired per request with keys `["model","context"]`; with one that does not (Pi's own faux transport never calls it: `pi-ai/dist/providers/faux.js`) no event fired at all |
| The `before_provider_request` emit returns the payload it ends with even when no handler changed it (`runner.js:1110`), so a rewrite can only be detected by object identity, not by an `undefined` return | a handler returning nothing still produced a returned object; the object was identical to the input |
| A handler's replacement payload is what the transport sees | with a rewrite the transport received the marker field |
| Session entries are not a visibility signal: after compaction the active branch (`getBranch()`) still stores the tool results the request no longer carries, and `getEntries()` additionally holds abandoned branches | post-compaction request has no tool results while `branchToolCallIds` is `["call-alpha","call-beta"]` |
| A session replacement re-creates the extension runtime: `teardownCurrent` then `createRuntime` (`dist/core/agent-session-runtime.js:121,147,193`), and the extension factory runs again | after `fork` the probe's own event sequence restarted at 1 and its scripted response queue restarted; `session_shutdown` reason `fork` preceded `session_start` reason `fork` |

### (b) Additive system sections beside another extension

| Observation | Evidence |
|---|---|
| `before_agent_start` exposes mutable `systemPromptOptions.sections`; a named section is rendered as a `<name>`-wrapped block in declaration order (`dist/core/system-prompt.js:68-120`), and `preamble` is reserved | two extensions' sections appear in one prompt, in extension load order |
| Every run starts again from the base prompt options and each extension re-adds its section; additions do not accumulate across runs | the probe recorded empty custom section names on every run, and the rendered prompt did not drift |
| Cache-prefix stability is provided by the host: only changed sections become a transcript patch, and an unchanged prompt appends no system message at all (`system-prompt.js:139-153`, `agent-session.js:1411`) | the second request of turn 1 and the first request of turn 2 have one system message, an identical head hash and an identical message prefix |

### (c) Forced prompt and task-level custom message

| Observation | Evidence |
|---|---|
| A `before_agent_start` handler returning `systemPrompt` sets `systemPromptOptions.forceSystemPrompt` (`runner.js:1162`); the request head becomes exactly that text with no sections (`agent-session.js:1450-1466`), while the transcript keeps its structured sections | the transport head equals the forced text, `sections` is absent, and `context_with_system` still shows `pi_code_intelligence` |
| Detection depends on handler order. An extension loaded before the forcing handler can see `forceSystemPrompt` and skip its own section; one loaded after sees nothing and its section is silently erased from the request | both orders probed: `forcedPrompt: true, sectionSkipped: true` versus `forcedPrompt: false` with the section missing from the payload |
| A task-level custom message returned from `before_agent_start` becomes a `custom` agent message (`agent-session.js:1600-1610`), is converted to a `user` message for the model, appears exactly once per run including later internal turns, and never enters the system prompt | the evidence marker appears once in every request of the run and in the next turn, never in the prompt |

### (d) What invalidates visibility

| Observation | Evidence |
|---|---|
| Parallel tool calls: every result of the batch is delivered before the next request and all of them are in it; a result cannot appear in a request that started before it existed | one request carries both `call-alpha` and `call-beta`; the first request carries none |
| Compaction: the summarization calls go straight through the agent stream function (`dist/core/compaction/compaction.js:480-491`, `agent-session.js:2419`), so no `context`, `context_with_system` or `before_provider_request` fires for them; they carry their own prompt (`compaction/utils.js:146`) | summarization requests recorded by the transport have zero request-time extension events |
| Compaction removes delivered evidence from the next request and announces itself: `session_compact` fires (reason `manual` for RPC `compact`) before the request that reflects it, which carries the summary and none of the compacted tool results | post-compaction request: `[system, compactionSummary→user, assistant, user]`, no tool call ids |
| Branch navigation changes visibility: a `fork` at the second user message drops the other branch's tool result from every post-fork request, and `switch_session` back to the original file restores both; both are announced by `session_before_fork` / `session_before_switch` and `session_start` reasons `fork` / `resume` | post-fork request ids `["call-alpha"]`, post-switch ids `["call-alpha","call-beta"]` |
| Pruning by another extension is invisible to an earlier one: a later `context_with_system` handler that drops a tool result keeps it out of every request, while the probe's own `context` and `context_with_system` records still contain it on every turn | the transport never received `call-alpha` or its bytes on any request |

## Not observed

- Any network transport of a real provider: the payload shape, `onPayload` coverage and cache
  behaviour were observed only for the probe transport and read from Pi's source for the others.
  No provider-side prompt cache was exercised, so "identical prefix" is a statement about the
  message list Pi composes, not about a provider's cached bytes.
- Automatic (threshold) compaction, overflow/length recovery, and branch summarization through
  tree navigation. RPC mode exposes `get_tree` but no navigation command, so `/tree`-style
  navigation, `session_before_tree` and `session_tree` could not be driven offline; `clone`,
  `new_session` and a resumed process were also not driven.
- Interactive/TUI mode, Windows and macOS path handling, concurrent Pi processes sharing one
  agent directory, and MCP/background bash side channels.
- Whether a registry can ever be the last request-time mutator: event handler order is extension
  load order, and no API reports the other extensions' request-time handlers (`getAllTools` covers
  tools only).
- Compaction and branch operations that need a model beyond the scripted provider (they were run
  entirely on the scripted provider; the summary text was scripted).

## Decision

| Question | Verdict |
|---|---|
| Build a visibility **registry** from what an extension can observe | **SAFE**, bounded to these claims: what this extension delivered (from `tool_result`), what Pi's pre-request transcript contained at request N (`context_with_system`), what the transport received for this transport (recorded per request), and which lifecycle events invalidated it (`session_compact`, `session_start` reason `fork`/`resume`/`new`, `context` list no longer containing an entry). The registry must state that it observes the transcript **before** any later handler ran, and must treat extension-factory restarts (session replacement) as a full invalidation. |
| Use that registry for **delta omission** (not re-sending evidence believed visible) | **UNSAFE**. A later `context_with_system` handler can drop evidence and is unobservable at that request; a later `before_agent_start` handler can replace the prompt and erase an injected section; `before_provider_request` can rewrite the payload; compaction's own requests bypass every request-time event; and nothing tells this extension whether it was the last mutator. Presence in a request transcript is therefore not proof of presence in the model's payload. |
| Default behaviour | **Omission stays disabled and every result is delivered in full** (`FULL`/full redelivery). No result is ever rewritten to save tokens, and no "already visible" hint suppresses evidence. |

Consequences for later work:

- **O05 (visibility registry)** may rely on the observed signals above: `tool_result` for delivery,
  `context_with_system` for the pre-request transcript, `session_compact` and `session_start`
  (`fork`/`resume`/`new`) for invalidation, and `context` for what the next request carries. It
  must label its output as "present in Pi's request transcript at request N" and must not present
  it as proof of what the model received.
- **O04 (fingerprints and comparison)** is unaffected by visibility: it compares stored normalized
  records, which the probe shows is a separate question from model context.
- **O06 (incremental rendering) and E-14 (omission of repeated evidence)** may rely only on the
  full-redelivery rule. They must not ship omission while the UNSAFE verdict stands; a change of
  verdict requires a new observation, for example a documented API that proves handler order or
  exposes the final payload for the active transport.
- **E03 (prefetch)** may rely on the observed custom-message behavior: one injected task message
  per run, converted to a user message, absent from the system prompt, and erased from the model's
  view by a later forced prompt.
- **P02 (prompt composition)** may rely on additive named sections, extension-order rendering and
  the host-provided prefix stability, and must skip injection when `forceSystemPrompt` is already
  set (best effort: only possible when the forcing handler ran earlier).

## Consequences of the probe itself

- The probe costs no model call, no credential and no network: it runs only with the pinned host
  and skips cleanly when that host cannot be found.
- All new checks live in `tests/integration/visibility/` and are the executable record of these
  facts; a Pi upgrade invalidates them deliberately, because they assert one version's behaviour.
  They run as part of `npm run test:integration` (or `node --test 'tests/integration/visibility/**/*.test.ts'`),
  and every case skips with one diagnostic when the pinned host cannot run — for example with
  `PI_VIS_PI_BIN` pointing at a binary that cannot answer `--version`.
- `docs/IMPLEMENTATION_PLAN.md` §11 and the gate slice stay unchanged: this ADR records a probe
  result, it does not enable any feature. If the plan is updated, the pending entry for SPIKE-04
  is the line to change, and the gate's "deltas off" rule stands.

## Alternatives

- **Trust `before_provider_request` as the visibility signal.** Rejected: it is transport-dependent
  (never fires for a transport that ignores `onPayload`), its payload shape is transport-specific,
  and a later handler can still rewrite it.
- **Trust session entries.** Rejected: after compaction the branch still stores evidence the
  request no longer carries, and `getEntries()` includes abandoned branches.
- **Omit when the previous request contained the evidence.** Rejected: same-turn pruning by a later
  handler, prompt replacement and payload rewriting all happen after the observation point.
- **Disable everything until Pi exposes a final-payload signal.** Not needed: the registry's
  bounded claims and the full-redelivery default are honest today, so observation can proceed
  while omission stays off.
