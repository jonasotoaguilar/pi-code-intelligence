# ADR-0006 — Session recall store

**Summary:** `recall` reads a bounded, ephemeral store of the bytes the host already delivered, scoped to one workspace and one session; scope is the authorization and nothing is ever re-executed.

Status: accepted for the G0 gate (T7b). Covers S12 (recall, bounded retrieval, explicit states), S13 (observed bash capture shape) and §S6 (bounded store). Date: 2026-12-07.

## Context

[S12](../../PRD.md) asks for `recall`: bounded retrieval of stored tool output, including the details a human display omitted, **without re-executing** anything, with `unavailable`, `expired`, `partial` and `missing` states stated explicitly. [TOOL_CONTRACTS §2](../../contracts/TOOL_CONTRACTS.md) fixes the input shape and says a recall read is not evidence that the current filesystem or tests are unchanged. The config baseline says raw capture retention is off by default and a **bounded ephemeral session store** may support recall during the session, otherwise the tool reports unavailable.

[ADR-0004](./0004-bash-capture.md) settled what the host actually delivers: `structuredContent.output` is complete up to 1 MiB, `details.truncation` is a display limit only, `exit_code` is absent for interrupted calls, and a `tool_result` hook that replaces `content` must return the original `structuredContent` or it is dropped.

Open questions this record answers:

- Where do captured bytes live, and for how long?
- How is an id formed so it cannot be guessed across sessions?
- What is swept, when, and how is "only owned files" enforced?
- What does `output.retainRaw` change?
- What can a recall never claim or do?

## Decision

### 1. Two layers with one vocabulary

| Layer | Contents | Lifetime |
|---|---|---|
| SQLite rows (`lib/storage`, F04 ports) | `tool_results` row per captured call: scope, branch, call id, tool name, operation hash, execution outcome, capture level, completeness, content hash, blob id, timestamp | store lifetime; metadata only, no output bytes |
| Session blob directory | the captured bytes (`<sha256>.blob`), the command label (`labels.json`), a `session.json` marker | the session, unless retention keeps the bytes |

Layout, under the Pi agent home:

```
<agent home>/code-intelligence/recall/
  recall.db                      tool_results rows
  blobs/                         durable blob store, used only when output.retainRaw is true
  sessions/<sha256(workspace+session)>/
    session.json                 marker: proves this store created the directory
    labels.json                  recall id -> original command label
    blobs/<sha256>.blob          captured bytes
    tmp/                         atomic-write staging
```

The agent home comes from the host: `getAgentDir()` from `@earendil-works/pi-coding-agent` (it reads `PI_CODING_AGENT_DIR`, which `--agent-dir` sets). It is injected into the host-independent store, so tests never touch the user's agent home. The directory name is a hash of `workspaceId\0sessionId`, so an id is never a path segment and nothing can address a path outside the root.

### 2. Scope is the authorization

The service is constructed for exactly one `{workspaceId, sessionId}` and every read goes through the storage ports with that scope:

- `byId(scope, id)` returns `denied` for a row that belongs to another scope and the bytes are never fetched;
- the session store resolves a blob only inside `<root>/<scope hash>/blobs/`;
- a cross-workspace or cross-session id therefore yields `denied` with no bytes, and a worktree is a different workspace because the workspace id hashes the canonical checkout root.

### 3. Ids are short, opaque and unguessable

Format `R<6 base36 chars from 4 random bytes>-<3+ digit sequence>`, for example `R7k3m9-001`. The token is per session and random; the sequence keeps ids short and readable. Consequences:

- `R001` is not a valid id and is answered `not-found` before any lookup;
- an id from another session resolves to that session's row, which is `denied`, and never to a guessable successor;
- ids cannot be resolved after a new session starts, which is exactly the required scope.

### 4. Retention: `output.retainRaw`

| `retainRaw` | Bytes | Behaviour |
|---|---|---|
| `false` (default) | session directory only | purged at `session_shutdown`; a resumed session finds the row but reports `expired` |
| `true` | session directory, plus the durable store kept for `output.retentionDays` | a resumed session with the same session id can still read them; the durable sweep deletes expired, unreferenced blobs |

Either way, cross-session recall stays `denied`: retention is about how long bytes exist, not about loosening scope. `output.maxStoreMiB` bounds the session store (all session directories) and the durable store.

### 5. Sweeping: only what this store created

`session_shutdown` purges the current session directory. `session_start` sweeps before serving:

- a session directory is deleted only when it carries this store's `session.json` marker **and** the marker is older than the grace period (default one hour), so another live Pi process sharing the agent home is not touched;
- a directory without a marker is not provably ours and is left alone;
- stale temporary files in the live session's `tmp/` are removed after 60 s;
- foreign files and directories in the session root are never read, listed into, or deleted.

### 6. What a capture stores, and what it never does

`RecallService.capture` (`lib/context/recall/service.ts`) writes the bytes the host delivered, then one row. The capture level and completeness come from the observed host facts ([ADR-0004](./0004-bash-capture.md) rules 2–4):

| Host observation | captureLevel | completeness |
|---|---|---|
| `structuredContent` present, `truncated: false`, no `full_output_error`/`fullOutputError` | `host-received` | `complete` |
| structured payload truncated, or a spill failed | `partial` | `partial` |
| no `structuredContent` (timeout, abort) | `partial` (visible text only) or `none` (nothing) | `partial` |

The hook never reads a path a command printed, never trusts a spill path, never re-runs anything and never injects commands or markers.

### 7. Idempotency and failure behaviour

- A repeated `callId` in the same scope returns the stored result (`replayed`); no second blob and no second row.
- If the store cannot open, `recall` is not registered and the bash hook returns the original result unchanged.
- If a blob or row write fails, the hook returns the original result unchanged and shows no recall line.
- The bash hook catches everything: a failure is a pass-through, never a failed tool call.

### 8. What the visible result may say

When the host display was truncated (`details.truncation`) **and** the complete output was stored, the hook appends exactly one line:

```
Recall: <id> — display omitted <n> of <total> lines (<b> of <total> bytes); the complete output was captured and not re-executed. Use the recall tool with id "<id>" to read it.
```

It is appended only when the capture is complete and the blob write succeeded. No line is added otherwise: nothing is promised that was not captured ([O-06](../../PRD.md): never promise a full result that was not captured).

### 9. What `recall` returns

A bounded first page (default 200 lines, maximum 2000, plus a 64 KiB response cap), or, with a literal `query`, the exact matching lines with 1-based line numbers and N context lines (default 3, maximum 20). `offset` is 1-based: the first stored line, or the first matching line when `query` is present. Every result carries the record timestamp, the original command label, the execution state (an unknown exit stays unknown), the capture level, the completeness, the page state with omitted ranges and byte counts, and the note that a recall read is not evidence about the current workspace. Matching is literal `String.includes`: no regex, no summarizing, no reranking.

## Consequences

- Recall is honest by construction: it can only return bytes that were captured, and it says so when they are gone.
- `lib/context/recall` is host-independent and depends on the F04 ports plus a small fs store, so it is testable without Pi or a real host.
- Rows are never deleted in this slice (the F04 `tool_results` port has no delete operation). They hold metadata only: no output bytes, no prompts, no source. The data grows by one row per captured bash call per session and needs a retention sweep in a later migration; the ephemeral guarantee today covers the bytes.
- The command label lives in the session directory rather than the row, because the row has no label column. After a purge the label is gone and the row's recall would say the label was not retained; cross-session recall never reads such a row anyway.
- The store is per (workspace, session) directory; a single agent home can hold several live sessions from concurrent Pi processes without interference.

## Not verified

- Resume of a real persisted session (`--session`/`--continue`) across processes with `retainRaw: true`: the unit test covers the same-session reopen, not a host resume.
- Windows path semantics and a `settings` override of the agent home.
- Capture above 1 MiB: `structuredContent` is truncated there, so the capture is stored as `partial` and no recall line is shown; reading the host spill file is deliberately out of scope for this slice.
- Retention cleanup of `tool_results` rows (no port operation exists yet).
- Concurrent Pi processes writing to one agent home beyond the sweep grace rule; no lease is taken.

## Alternatives

- **Per-session SQLite database**: would make purge trivial but would turn every cross-session recall into `not-found`, and the contract requires `denied` (and no bytes) for a cross-scope id.
- **Store the command label in a row column**: no such column exists in the F04 ports, and editing those contracts is outside this slice; the label therefore lives with the session files.
- **Always durable (retain everything)**: rejected by the config baseline; raw retention stays opt-in.
- **Regex or fuzzy `query`**: rejected by the contract; exact matching lines are evidence, a rewritten match is not.
- **Read the host spill file to complete captures above 1 MiB**: deferred; the trust question (the path is not reserved for us) needs its own decision.
