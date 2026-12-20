# Adaptive retry guidance and write loadout

Branch: `feat/adaptive-retry-guidance`; baseline `e45e3c5` (PR #102 merged). Local work; benchmarks/prohibited, publication authorized by owner message to PR+merge pending work.
Verification: deterministic unit/hook/pinned-host tests; no benchmarks or model calls.

## Specs

- S1. “y lo demas, de mejoras a read, edit, writre, como que lo que pedi en este ciclo? te dije todo, que paso con todas las otras ideas, los guardas, recordatorios, mejoras a tools nativas. Todo el trabajo investigado y analizado”
- S2. “por el momento no hagas mas bench”
- S3. “deja todo pr y mergeado y termina lo pendiente te pedi”

## Tasks

- T1 — S1–S2. Done (local; parent PR/merge is T3). Bounded one-shot adaptive retry-loop hint in `lib/pi/hooks/retry-nudge.ts`: direct Bash failures only (`readBashFacts`, numeric non-zero exit), trim-normalized single-entry streak, third consecutive identical failure arms; exactly one hidden `custom_message` (`continue: true`, no command echo, 210 chars) at a completed no-tool-results `turn_end`; resets on same-command success, any successful direct mutation, `before_agent_start`/`agent_start`, and composition session_start/session_compact/session_shutdown resets; lazy registration at `session_start` only with `features.augmentation` on, live `enabled()` inert after reload-off; tool results never modified. Episode semantics: a fired hint stays spent until a reset condition, so rotation/further failures never loop; a fresh streak after reset/mutation may fire again. Tests: `tests/unit/pi/hooks/retry-nudge.test.ts` (17 tests) + composition wiring/counts/reset in `tests/unit/pi/index.test.ts`.
- T2 — S1–S2. Done (local; parent PR/merge is T3). One neighbor-guarded `write` loadout line in `contracts/tools.ts` (`WRITE_DESCRIPTION_LINE`, `edit` neighbor required, augmentation-gated seam, no schema/execution change): exact text “Use write only to create a new file or replace the whole file; use edit for targeted changes.” — 93 bytes + 1 joining space = 94 added; loadout total 224→318 of the 512 budget. Tests for exact line, neighbor withholding, idempotence, arm-off byte-identity and owned/fallback carriers in `tool-descriptions.test.ts`/`descriptions.test.ts`; pinned host delivery in `descriptions-request.test.ts`. `contracts/TOOL_CONTRACTS.md` records the Pi 1.10 ceiling (description + hides only; snippet/params/execution/hook ordering unreachable) and that native-write snapshot refresh + auto-test hook already shipped, so no other write runtime change is safe. Parent review of the pinned replacement case: the earlier exclusion was a test-order mistake, not a dropped tool; the host declares `write` before `search`, and the corrected test includes both with the host's order.
- T3 — S1–S3. Pending. Docs/ledger reconciliation, full gates, PR and merge to `main`.

## Log

L3 — T1+T2 implementation evidence (local, uncommitted; T3 PR/merge remains parent-owned): RED — new `retry-nudge.test.ts` failed on the missing module and the T2 tests on the missing `WRITE_DESCRIPTION_LINE` export (3 files failing before implementation). GREEN — focused retry-nudge/verification-nudge/bash-result/mutation-result/index/contracts/prompts run 222/222; typecheck exit 0; boundaries 533 files/0 violations; pinned-host `descriptions-request` + `loadout-metadata` + `bash-prompt-metadata` 19/19. No benchmarks, model calls, commits, or private material. Added loadout bytes: `write` line 93 + 1 joining space = 94; seam total 318/512.

L4 — Parent review correction on `descriptions-request.test.ts`: the earlier pinned finding was not a dropped `search`; strict deepEqual failed only because the host orders native `write` before `search`. Test now keeps `write` admitted in both off/on replacement cases with the host order; targeted pinned replacement test passed (1/1, 54s), focused unit 210/210, typecheck 0, boundaries 533/0.

L1 — Owner request:

> deja todo pr y mergeado y termina lo pendiente te pedi

L2 — Parent scope decision: implement the remaining concrete backlog items — retry-loop guidance hook and the neighbor-guarded `write` loadout line — while explicitly documenting what is blocked by Pi 1.10 (deep dynamic lifecycle/snippet/parameter changes) and what is already covered for native `write` (snapshot refresh, auto-test hook, host-owned execution). No new parameters, no global prompt, no benchmark. Threshold 3 consecutive identical direct Bash non-zero exits; one hint per episode; no command text in hint. T1/T2 require deterministic tests and pinned-host checks where applicable.
