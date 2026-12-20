# Base-surface guidance and single-design cleanup

Branch: `fix/base-surface-guidance`; baseline `63b197c` (main after PR #103). Local work; no benchmarks/model calls; publication authorized by owner's continue/PR-merge instruction.
Verification: deterministic unit/contracts tests and pinned Pi 1.10 scripted probes.

## Specs

- S1. “Trabajo entonces los pendiente y residuales. Y revista awue más asumiste más, nose porque tan conservador si ya establecimos nuestro díselo y tools base, el diseño es que estarán siempre, nada de que no estarán o apagadas por defecto o caso en los que no estuvieran. Es un solo diseño”
- S2. “deja todo pr y mergeado y termina lo pendiente te pedi”
- S3. “por el momento no hagas mas bench”

## Tasks

- T1 — S1–S3. Done (local; parent PR/merge is T3). Apply the single base-surface design: remove loadout neighbor withholding for base tools, restore explicit positive edit/write guidance naming base tools, restore explicit base-tool references in edit/read/bash guidance, replace dynamic absent-tool stripping in Bash result guidance with unconditional published text under the base contract; keep genuine authorization/security guards and feature arm semantics. Update docs/contracts/payload/neighbor tests and add deterministic/pinned coverage.
- T2 — S1–S3. Pending. Reconcile blocked/backlog items and residuals under the single design: #1 conditional click guidance superseded by unconditional base guidance; #2 hidden-index mutation fixed then superseded by bounded freshness backstop; document #9 transitive caller-closure residual and other technical limits without weakening evidence claims; update ODD ledgers/tracking/memory.
- T3 — S1–S3. Pending. Run focused/full gates, open PR and merge to `main` with the owner's authorization; no benchmarks.

## Log

L1 — Owner request:

> Trabajo entonces los pendiente y residuales. Y revista awue más asumiste más, nose porque tan conservador si ya establecimos nuestro díselo y tools base, el diseño es que estarán siempre, nada de que no estarán o apagadas por defecto o caso en los que no estuvieran. Es un solo diseño

L3 — T1 implementation evidence (local, uncommitted; T2/T3 remain parent-owned): RED — updated tests first, focused run 244 tests (222 pass / 22 fail) on unchanged source. GREEN — `LOADOUT_DESCRIPTION_NEIGHBORS` and the `neighbors.every(...)` gate deleted from `contracts/tools.ts`; each loadout line is added whenever its target is declared and `features.augmentation` is on (idempotent `includes` dedupe, carrier/fallback hiding and arm-off byte-identity preserved). Exact texts: `WRITE_DESCRIPTION_LINE` “Use write to create a new file or replace the whole file; use edit for targeted changes.” (88 bytes, +1 joining space; loadout total 54+83+87+89=313 ≤ 512); owned `edit` guideline prepends “Use `write` for a new whole file or full replacement; use `edit` for targeted changes. ” and stale/range hints say “use `read` to re-read the file …”; `SYMBOL_RESOLUTION_NEXT_STEP` “use `read` with offset/limit or `search` for the identifier”; `BASH_PURPOSE_CLAUSE` “Use bash for builds, tests, Git, programs; use `read`, `search` and `edit` for files.” (85 bytes). `lib/pi/hooks/bash-result.ts`: `knownActiveTools`/`alternativeOf`/`activeTools` dep and absent-tool fallbacks removed; the four published `BASH_*_ALTERNATIVE` constants are emitted unconditionally, with the guidance latch, augmentation gating and the authorization-denied graph-query gate (no query, skipped detail, `lazyIndex: false`) intact. Payload: read 663 + grep 54 + edit 1476 (+87 positive sentence, +14 stale wording) + bash 460 (+17 purpose clause) = 2653; total budget raised minimally 2600→2700 for this named addition. Verification: focused unit/contracts/hooks/prompts/index/verifier run 374/374 pass; pinned `descriptions-request` + `loadout-metadata` 9/9 and `bash-prompt-metadata` + `replacement-mode` + `replacement-surface` 32/32; `npm run typecheck` exit 0; boundaries 533 files / 0 violations; `git diff --check` exit 0; repo-wide grep finds no `LOADOUT_DESCRIPTION_NEIGHBORS`/`availableTools`/`knownActiveTools`/`alternativeOf` or old tool-agnostic strings outside this ledger. No benchmarks, model calls or commits.

L2 — Audit decision: base tools (`read`, `edit`, `write`, `bash`, `search`, `grep`, `find`, `ls`) are always declared in the product design. Remove prompt/description logic that assumes they may be absent/hidden: drop `LOADOUT_DESCRIPTION_NEIGHBORS` withholding, make `write` guidance name `edit` and add positive whole-file/edit guidance on the owned `edit` surface, restore `read`/`search` names in edit/read/bash guidance, and replace runtime active-set stripping in Bash result guidance with the published unconditional wording. Keep authorization/scope/tool-selection enforcement, security gates, feature flags, and non-base optional capabilities intact. Update tests, contract quotes, payload budgets and pinned-host probes accordingly; no artificial hidden-neighbor requirement.
