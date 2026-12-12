# ADR-0004 — Bash capture through hooks on Pi 1.8.0

**Summary:** hook-only capture; `tool_result` plus `tool_execution_end` deliver enough to state the shell status and the capture completeness honestly, so P0 needs no owned `bash` wrapper.

Status: accepted for SPIKE-03. Observed on the installed host: `pi` 1.8.0 (`~/.pi/agent/install/releases/1.8.0`), Node 26.8.1, Linux x64, `/bin/bash` backend. Date: 2026-12-07. Covers §S1, §S2, §S4, §S5.

## Context

[SHELL_EXECUTION §3.2](../SHELL_EXECUTION.md) defines a capture hierarchy: use the original host result first, fall back to an explicitly owned same-name wrapper, and otherwise mark the result partial or unknown. [ADR-0003](./0003-pi-1-8-host-contract.md) decision 6 states from declarations alone that `exit_code`, `wall_time_seconds`, `truncated` and `full_output_path` live in the native structured output, that `tool_result` carries `structuredContent`, and that timeout, abort or transport failures may not reach `tool_result` with those fields. That is a reading of type declarations.

This record replaces it with runtime evidence for the cases the plan names, and decides per case whether an owned wrapper is needed.

Constraints from the plan: no paid model runs, no credentials in the test suite, no network. Real-host probes must therefore drive the native tool without calling a model (§S4); the shell script must reach the tool unchanged and run exactly once, with no injected markers, `set -e`, `pipefail`, traps or extra commands (§S5); the acceptance fixtures must prove status and completeness, execution count and side effects against native `/bin/bash` (§S2).

## Method

The probe registers a **faux provider** (`pi.registerProvider`, provider `faux`, model `faux-1`, API `faux`, no base URL, no key, no network) whose scripted assistant messages request tool calls. The host's own agent loop then executes those calls through the **real native `bash` tool** — the tool inventory reported at `session_start` names it `sourceInfo.path = "builtin:bash"`. The extension's `tool_result` and `tool_execution_end` handlers are observers: they return `undefined` and append one JSON line per event. A fixture that must be interrupted is aborted from `tool_execution_update` once the command has produced output, so cancellation is observed mid-flight rather than before the spawn.

Host invocation, per fixture (all flags literal):

```
pi -e tests/integration/shell/probe-extension.ts --agent-dir <temp> --no-session --no-mcp
   --no-skills --no-prompt-templates --no-context-files --no-themes --offline -na
   --provider faux --model faux-1 --tools +codemode -p "spike probe" --mode text
```

Each fixture also runs through plain `/bin/bash -c <same script>` in a sibling directory with the same environment, and the two sides are compared: exit status, output bytes, truncation totals, spill file contents, files created, and **execution count** (each script starts with a marker line that appends its case id to `.executions.log`; the tool must run that line exactly once, and the marker is part of the script we write, never something the tool injects). `tool_execution_start.args.command` and `tool_result.input.command` are compared byte for byte with the script we sent, which is the §S5 proof.

Fixtures live in `tests/integration/shell/fixtures.ts`, the driver in `host-probe.ts`, the assertions in `bash-capture.test.ts` (`node --test tests/integration/shell/`, 22 cases). The suite skips with a diagnostic when `pi --version` cannot run.

## Observed contract

| Fact | Observation |
|---|---|
| Events per call | `tool_execution_start` → zero or more `tool_execution_update` → `tool_result` → `tool_execution_end`. A nested call made by `codemode` gets id `<parent>/<n>` and sets `parentToolCallId` on all four. |
| `tool_result` fires for every outcome | including timeout and abort, not only for successful calls. |
| `tool_result` fields | `content` (model-facing text), `details` (`BashToolDetails`), `structuredContent` (`BashToolOutput`), `isError`, `input.command`. |
| `tool_execution_end` fields | `result = { content, details, structuredContent? }`, `isError`, `durationMs`. The **event's** `isError` is authoritative; the result object itself carries `isError` only when the call failed (`resultKeys` = `content,details,structuredContent` on success, `content,details,isError,structuredContent` on a non-zero exit, `content,details` on interruption). |
| Exit status | `structuredContent.exit_code` is present and correct for every completed command, including 1, 127 and a `pipefail` pipeline. It is **absent** exactly when the tool threw (timeout, abort). |
| `structuredContent.output` | the combined stdout+stderr bytes: complete below 1 MiB, otherwise first 512 KiB + `[... N bytes omitted ...]` + last 512 KiB with `truncated: true`. It never carries the display decoration `content` has (no `Command exited with code N` suffix, no `(no output)`). |
| Display truncation is not data loss | the 2000 line / 50 KB cut applies to `content` only. `details.truncation` reports `truncatedBy`, `totalLines`, `totalBytes`, `outputLines`, `outputBytes`; `structuredContent.truncated` stays `false` and `structuredContent.output` is still complete. |
| Spill paths | `details.fullOutputPath` names the spill file whenever the display payload is truncated. `structuredContent.full_output_path` appears **only** when the structured payload itself is truncated (> 1 MiB) and the file was saved. Both are host-owned paths in the OS temp directory. |
| Spill failure | `details.fullOutputError` (and, when the structured payload is truncated too, `structuredContent.full_output_error`) carry the OS error; `content` says `Could not save the full output: <error>`. The command still runs and completes normally. |
| Timeout | `isError: true`, `content` = output produced so far + `Command timed out after <n> seconds`, `details` present but **empty**, no `structuredContent`. `end.durationMs` ≈ the deadline (1018 ms for `timeout: 1`). The process tree is killed. |
| Cancellation | same shape as timeout, with `content` ending in `Command aborted`; the command's later side effects never happen (`abort.log` held only the pre-abort write). |
| Streams | stdout and stderr are merged into one payload read from two pipes; in the mixed fixture the delivered order was `o1,o2,e1,e2` while the script wrote `o1,e1,o2,e2`. Byte count is preserved; cross-stream ordering is not a contract. |
| Empty output | `content` = `(no output)`, `structuredContent.output` = `""`. |
| Unicode | 14 UTF-16 code units / 23 UTF-8 bytes for the multi-byte fixture, byte-identical to the native run. |
| Shell semantics | `false; true` → 0; `false && true` → 1; `false \| true` → 0; `set -o pipefail; false \| true` → 1; `condition & wait` → 0 with interleaved output. No `set -e`, no `pipefail`, no marker injection: the script text the tool received equals the script we wrote, and each marker line appeared exactly once. |
| Side effects | the file set and contents in the working directory matched the native `/bin/bash` run in every fixture, including redirect-plus-tail and the two concurrent calls. |
| Concurrency | two calls issued in one assistant message ran concurrently (both ≈106 ms against a 100 ms sleep), each with its own id, `structuredContent` and spill path. |
| Codemode | a `codemode` script calling `tools.bash` produced a nested `bash` observation with full `structuredContent` (exit 3). `codemode`'s own result has no `structuredContent`; the bash value arrives inside the script's text output and in `details.calls`. |

## Observed per case

Native = plain `/bin/bash -c` of the identical script. "sc" = `structuredContent`. Bytes are the delivered payload; "—" = field absent.

| Case | native exit | native bytes | sc.exit_code | sc.truncated | sc bytes | details.truncation | details spill | content bytes | isError (result / end) |
|---|---|---|---|---|---|---|---|---|---|
| exit-0 | 0 | 3 | 0 | false | 3 | — | — | 3 | false / false |
| exit-1 | 1 | 8 | 1 | false | 8 | — | — | 36 | true / true |
| exit-127 | 127 | 66 | 127 | false | 66 | — | — | 96 | true / true |
| no-output | 0 | 0 | 0 | false | 0 | — | — | 11 (`(no output)`) | false / false |
| mixed-streams | 0 | 24 | 0 | false | 24 | — | — | 24 | false / false |
| under-display-limit (1900 lines) | 0 | 8 393 | 0 | false | 8 393 | — | — | 8 393 | false / false |
| over-display-lines (`seq 1 10000`) | 0 | 48 894 | 0 | false | 48 894 | lines 10 000 L / 48 894 B | saved | 10 103 | false / false |
| over-display-bytes (1 500 × 64 B) | 0 | 96 000 | 0 | false | 96 000 | bytes 1 500 L / 96 000 B | saved | 51 314 | false / false |
| over-structured-limit (`seq 1 200000`) | 0 | 1 288 895 | 0 | **true** | 1 048 610 | lines 200 000 L / 1 288 895 B | saved | 14 106 | false / false |
| spill-failure (display) | 0 | 48 894 | 0 | false | 48 894 | lines 10 000 L / 48 894 B | **error** | 10 205 | false / false |
| spill-failure-structured | 0 | 1 288 895 | 0 | **true** | 162 524 | lines 200 000 L / 1 288 895 B | **error** | 14 219 | false / false |
| timeout (`timeout: 1`) | killed | 7 | — | — | — | — | — | 42 | true / true |
| abort (mid-flight) | killed | 6 | — | — | — | — | — | 23 | true / true |
| list-semicolon (`false; true`) | 0 | 0 | 0 | false | 0 | — | — | 11 | false / false |
| list-and (`false && true`) | 1 | 0 | 1 | false | 0 | — | — | 39 | true / true |
| pipeline-default (`false \| true`) | 0 | 0 | 0 | false | 0 | — | — | 11 | false / false |
| pipeline-pipefail | 1 | 0 | 1 | false | 0 | — | — | 39 | true / true |
| redirect-tail | 0 | 4 | 0 | false | 4 | — | — | 4 | false / false |
| background-wait | 0 | 13 | 0 | false | 13 | — | — | 13 | false / false |
| unicode | 0 | 23 | 0 | false | 23 | — | — | 23 | false / false |
| parallel (2 calls) | 0 | 4 | 0 each | false | 2 each | — | — | 2 each | false / false |
| codemode-nested (inner `exit 3`) | 3 | 11 | 3 | false | 11 | — | — | 39 | true / true |

The `command not found` text is locale-dependent (this run inherited a Spanish locale: `orden no encontrada`), so its byte count is not a contract; the exit status is.

Structured bytes for the failed-spill structured case depend on where the accumulator last trimmed its retained tail; it is far below 1 MiB and starts with the omission marker, so only the retained end of the output survives.

## Decision

**Hook-only capture; no owned bash wrapper in P0.** For every case the plan names, `tool_result` plus `tool_execution_end` deliver enough to state the shell status and the capture completeness honestly. A same-name wrapper would add execution risk (a second shell invocation path, its own timeout/cancellation behaviour) without adding a signal we need, and §S5 argues against anything that touches the script.

Per case, what the adapter may claim:

| Case | Exit status | Completeness | Basis |
|---|---|---|---|
| exit-0 / exit-1 / exit-127 | **known** (`exit_code`) | **complete** | `structuredContent.truncated === false`; bytes equal the native run |
| no-output | known | **complete** (empty) | `structuredContent.output === ""` |
| mixed stdout+stderr | known | **complete** bytes, **partial** ordering | merged pipes; cross-stream order is not preserved |
| under the display limits | known | complete | same as above |
| over the display limits, ≤ 1 MiB | known | **complete** via `structuredContent`; `content` is a tail | `truncated === false` while `details.truncation` is set — display truncation must not be reported as data loss |
| over 1 MiB | known | **complete only if the spill file is read**; otherwise **partial** | `truncated === true` + `full_output_path`; without reading it, the model-facing and structured payloads are both cut |
| spill failure | known | **partial**, explicitly | `fullOutputError` / `full_output_error`; never claim full output |
| timeout | **unknown** | **partial** (output before the deadline) | no `structuredContent`; `content` names the timeout |
| abort | **unknown** | **partial** | no `structuredContent`; `content` ends with `Command aborted` |
| multi-command lists | known, and it is the **aggregate** status of the last command only | complete bytes, **unknown** per-command statuses | `false; true` → 0 although a command failed; `false && true` → 1 |
| pipelines | known (`pipefail` on/off is the script's own business) | complete bytes | both variants matched `/bin/bash` exactly |
| redirect + tail | known | **partial**: only what reached the terminal | the file the script wrote is a side effect, not captured output |
| background / `&` + `wait` | known | complete bytes, **unknown** child statuses | interleaving is real; `wait` status is not all child statuses |
| concurrent calls | known per call | complete per call | each call has its own id, structured output and spill path |
| codemode nested bash | known per inner call | complete per inner call | same events with `parentToolCallId`; the outer `codemode` result has no `structuredContent` |

Rules this fixes for the future adapter:

1. Read `structuredContent` first; `content` second. Only `structuredContent` and `details` are structured; `content` is decorated text and must not be parsed for status.
2. Report `exit_code` only when the field is a number. An interrupted call has no exit status; say `unknown`, and use the status line in `content` to name timeout versus abort.
3. Distinguish **display truncation** (`details.truncation`) from **capture incompleteness** (`structuredContent.truncated`, `fullOutputError`). The first is a rendering limit, the second is data the adapter does not have.
4. Trust a spill path only when the host named it (`details.fullOutputPath`, `structuredContent.full_output_path`), never a path a command printed, and report the failure when `fullOutputError` is set.
5. Never derive per-command or per-child status from a composite script; the host reports one aggregate status.

## Consequences

- `lib/shell/capture` can be pure: no wrapper, no second execution path, no shell mutation, and the same data Codemode scripts already receive (`codemode`'s `tools.bash()` resolves to the identical `BashToolOutput`).
- Output above 1 MiB needs an explicit bounded spill read to claim completeness; below 1 MiB the structured payload is authoritative and the display payload is not.
- Not available from hooks: separated stdout and stderr, cross-stream ordering, per-command or per-child exit codes, real process ids, an exit code for an interrupted call, and `wall_time_seconds` finer than 0.1 s. Anything that needs those needs a different mechanism, not a different hook.
- The 50 KB / 2000 line display cut and the 1 MiB structured cut are host constants; an adapter must not hard-code them twice, and should read `details.truncation.maxLines`/`maxBytes` when it needs the numbers.
- `tool_execution_end` must be used as the completion boundary: it fires even when `tool_result` carries no structured content, and its `isError` is authoritative where the result object has no `isError`.

## Not verified

- Non-bash native tools, `user_bash` (`!`/`!!`), and Codemode calls that are not a single nested `bash`; only the bash tool was probed.
- Stream interleaving stability: one observation of the mixed fixture is not a guarantee of ordering, and the merged order differed from program order.
- A single over-long line above 50 KB/1 MiB (`lastLinePartial`, `firstLineExceedsLimit`) was not driven; only multi-line overflows were.
- Reading a spill file that the host or another process removed between `tool_result` and the read (the path is not reserved for us) was not tested.
- `wall_time_seconds` precision beyond the observed 0.1 s resolution and its behaviour for sub-100 ms commands (observed value `0`).
- Windows (`powershell` tool, Git Bash command transport), a settings `shellPath` override, and shells other than `/bin/bash`.
- Any Pi version other than the installed 1.8.0; the pinned host is the compatibility target.

## Alternatives

- **Owned wrapper via `createBashToolDefinition`/`createBashTool`** (same code the host runs, so semantics would match): rejected for P0 because it adds an execution path we must validate for timeout, cancellation and process-tree cleanup, and because it would need to be registered as a same-name replacement, which ADR-0003 shows happens silently and can collide with another extension. Revisit only if separated streams, per-segment attribution or a status for interrupted calls become required.
- **Read `content` only**: simplest, but loses the exit code's machine field (it survives only as prose), loses the undecorated bytes, and cannot distinguish display truncation from capture incompleteness.
- **Instrument the script** (markers, `trap`, `set -e`/`pipefail`): rejected by §S5 and by SHELL_EXECUTION §2; it changes the script that runs and can change its status and output.
- **Always read the spill file and ignore structured output**: reintroduces a filesystem dependency for the common case and fails when no spill file is written (below the limits, or when the disk rejects it). The observed rules above use it only above 1 MiB.
- **Drive the probe with a real provider**: rejected by §S4; the faux provider proves the same thing without credentials, cost or network.
