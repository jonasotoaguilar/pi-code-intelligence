# Targeted line-range edit

Branch: `feat/edit-range-targeting`; baseline `63b3f75`. Local commits; no benchmarks/publication unless separately authorized.
Verification: deterministic unit/integration tests; pinned Pi scripts when relevant.

## Specs

- S1. “Y mejorar edit ara hacer algo similar pero solo en ese archivo, editar lineas especificas o por coincidencias/patrón, etc.”
- S2. “Hash en edit, entre otros varios para tools nativa o nuevas tools. Agregamos reemplace de tools pero podrían ser mas o mejorar esa, o meterle opciones o modos a las nativas como read para leer el outilne, por símbolo o linea”
- S3. “por el momento no hagas mas bench”

## Tasks

- T1 — S1–S3. Done (`5de5562` + `eef79d1`; independent recheck met on `eef79d1`). Add one single-file line-range form to the existing `edit` replacement: optional `range: { startLine, endLine }` plus `newText`, 1-based inclusive lines, mutually exclusive with `edits`, `replace_all` and `files`; strict UTF-8/UTF-16 well-formedness, BOM/CRLF preservation, exact bytes outside the range, host per-file mutation queue with pre-write byte recheck, stale read-snapshot guard/refresh, and unchanged native behavior when the new fields are absent. Independent evidence: 94/94 focused, 613/613 tools+contracts, 30/30 pinned (1 Gentle Shell skip), probes 9/9 + 11/11, typecheck 0, boundaries 531/0; S1/S2/S3/Risk 1 & 3 met; residual pre-write recheck is not atomic against an external writer after the check and post-write fault injection was not done. Route: bounded writer + independent verifier. Risk: items 1 and 3 (file mutation safety and existing edit contract).
- T2 — S1–S3. Pending. Symbol-targeted edit and broader error next-step guidance; only with contracts/tests and no benchmark.

## Log

L1 — Owner request:

> Y mejorar edit ara hacer algo similar pero solo en ese archivo, editar lineas especificas o por coincidencias/patrón, etc.

L2 — Parent scope decision: first slice is line-range targeting only; symbol targeting stays T2. Existing `{path, edits}`, `{path, edits, replace_all:true}`, `{files}` and `rewrite` contracts remain unchanged. The new form accepts one file (`path`, `range`, `newText`) and refuses mixed form fields before any write. The replacement is strictly lexical over raw bytes: line numbering is 1-based inclusive, BOM is preserved, `newText` uses the selected range's existing line-ending style (CRLF when the range terminator is CRLF, otherwise LF), bytes outside the selected lines stay identical, and `newText` replaces the selected line bodies including the final terminator when the range includes one. Invalid UTF-8, invalid/out-of-bounds ranges and external byte changes before write refuse without writing; a successful range edit refreshes the session read snapshot. No host schema/parameter breakage for calls without the new form; no benchmark.

L3 — Implementation evidence (writer, before independent verification):

- TDD: RED observed first — 58 tests, 45 pass / 13 fail (the 12 new range tests plus the schema-keys pin), each range call reaching the host's `edits must contain at least one replacement`. GREEN after implementation: `tests/unit/pi/tools/edit.test.ts` 59/59.
- Focused suites: edit + contracts (`edit`, `tool-payload`, `tool-descriptions`) 84/84; `read-snapshots` + edit 65/65; typecheck clean; `check:boundaries` 531 files, 0 violations; `git diff --check` clean.
- Pinned host (1.10.0): `replacement-mode`, `same-name-replacement` and `replacement-surface` integration suites 30/30, with `range`/`newText` in the declared edit parameter keys.
- Semantics pinned by tests: LF/CRLF normalization to the range's ending terminator, BOM preserved with numbering after it, exact bytes outside the range (mixed endings, CJK/Unicode), whole-file 1..N, empty `newText` deletes lines with their terminators, final unterminated line gains no terminator, no-op and out-of-range refusals, malformed/mixed forms refused before any IO (reads/writes counted at 0), invalid UTF-8 and injected external byte change leave bytes untouched, stale snapshot refuses inside the queue and success refreshes from final bytes, no snapshot fails open, over-cap (2.2 MB) refresh forgets, concurrent range edits serialise through `withFileMutationQueue`, details carry `{range, replacedLines}` with no digest.
- Prompt cost: no new guideline/global text; the edit declared-plus-prompt delta rose 765 -> 1193 bytes (the two schema properties and one description sentence), total budget raised 1950 -> 2400 in `tool-payload.test.ts` with the arithmetic recorded there.
- Covers S1 (line-specific editing of one file through `edit`), S2 (improving the native `edit` in place rather than a new tool), and S3 (no benchmark or model call was run).

L4 — Verifier blockers fixed on `5de5562` (pending recheck):

- Blocker 1 (surrogates): `newText` is now refused before any IO when it is not well-formed UTF-16 (`String.isWellFormed`, ES2024 target / Node >=22 floor, same check already used by `rewrite`): `edit: "newText" contains an unpaired surrogate and is not well-formed UTF-16; pass valid text instead.` No more silent U+FFFD write. Tests: lone high/low, multi-line, and paired-then-lone inputs refuse with bytes and digest unchanged and IO counters at 0; a paired astral character still writes its exact UTF-8 bytes.
- Blocker 2 (host boundary): `prepareArguments` is now the host's own function wrapped by a range bypass — a raw call carrying `range` is returned untouched, so the inherited legacy `oldText`->`edits` rewrite cannot hide a legacy `oldText` beside `range`; every call without `range` (legacy pair, `edits` as JSON string) is still prepared by the host's function byte-identically (unit-asserted against the native definition). Pinned-host regression in `replacement-mode.test.ts`: `{path:"seed.txt",range:{1,1},newText:"must not write",oldText:"ALPHA"}` is an error with exactly `edit: unknown field "oldText" beside "range"; pass only "path", "range" and "newText".` and the seed bytes unchanged; mixed `range`+`edits` still gets its mutual-exclusion refusal; the same legacy pair without `range` edits successfully.
- Doc: `TOOL_CONTRACTS.md` now says the three forms are exclusive in the handler (was "two forms" contradicting the three-branch `EditCall`), and documents both fixes above; README had no two-forms claim.
- Evidence: RED first — unit 61 tests 59 pass / 2 fail (surrogate, prepareArguments) and the pinned-host test failing with the mutual-exclusion message instead of the unknown-field one. GREEN: edit+contracts+read-snapshots 82/82; tools+contracts sweep 613/613; pinned `replacement-mode`/`same-name-replacement`/`replacement-surface` 31/31 on host 1.10.0; typecheck clean; boundaries 531 files 0 violations; `git diff --check` clean. No schema/description bytes changed, so the payload pin is untouched.

L5 — Independent recheck on `eef79d1`: both blockers and doc contradiction resolved, no remaining in-scope defects. S1/Risk 1 met (surrogate refuses pre-IO exact error, bytes/digest unchanged; paired astral multiline writes exact UTF-8; byte/snapshot/queue/symlink/concurrency/over-cap probes pass); S2/Risk 3 met (host reports exact unknown-field `oldText` error and preserves bytes; legacy calls match baseline/native bytes/arguments/results; contract lists three forms; payload 2353/2400); S3 met (no benchmarks/model). Commands: parity probe 9/9, range probe 11/11, focused 94/94, tools+contracts 613/613, pinned 30/30 + 1 Gentle Shell skip, typecheck 0, boundaries 531/0, clean workspace/scratch. Residual: in-place write after final recheck not atomic against an external writer; post-write faults not fault-injected. T1 closes; T2 remains pending.

L6 — Final package gates job-25 on `b53e905` exit 0: typecheck 0, boundaries 531/0, unit 3326/3326, integration 282/282, zero skips, `smoke:pack: ok`. No benchmarks/model calls/publication on this branch.
