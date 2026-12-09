# Roles, policy resolver and prompt composition (P01, P02)

Worktree: pi-code-intelligence-worktrees/prompts-roles, branch feat/prompts-roles from main (9695d73). Offline only: no model, no network, no credentials.

## Specs

- S1: Plan items, quoted from docs/IMPLEMENTATION_PLAN.md. P01: "Role resolver, policy resolver independent of prompt, model mapping universal/explicit/concise, private asset loading." (requirements P-02..P-04). P02: "Prompt composition using safe additive sections, flag and config, effective prompt diagnostics. Tests disabled/forced/other extensions and stable cache prefix." (requirement P-01). Read PRD requirements P-01..P-05, contracts/TOOL_CONTRACTS.md section on prompt profiles, docs/TECHNICAL_SPEC.md prompt sections, docs/ARCHITECTURE.md module rules, assets/prompts/README.md and every asset under assets/prompts/.
- S2: Host facts that bind the design (read, do not re-derive): docs/adrs/0003-pi-1-8-host-contract.md (the `before_agent_start` event with mutable `systemPromptOptions`; hooks cannot be assumed to run in a given order against other extensions) and docs/adrs/0009-gentle-shell-compatibility.md (the role identity is NOT available from the environment on Gentle Shell; `--tools` allowlists hide denied tools). The resolver must therefore take the role from configuration and from explicit signals the host event exposes, never from a guessed environment variable, and must report "unresolved" with the default role rather than guess.
- S3: Behavior, all behind the existing config `prompts.enabled` (default false), `prompts.globalGuidelines`, `prompts.roleGuidelines`, `roles.default`, `roles.routing`, `modelProfiles.default`, `modelProfiles.routing` in contracts/config.ts (do not change the config schema; if a needed field is missing, report it). With `prompts.enabled` false nothing is registered, read or composed and the host event is untouched.
- S4: The policy resolver (which tools and features a role gets) is independent of prompt text: it can be tested without any asset. Prompt text never decides policy.
- S5: Prompt composition is additive and bounded: sections appended in a fixed order (global, role, model profile), each optional by flag, each size-bounded, never rewriting the host's own prompt text, with a stable prefix (same inputs give the same bytes; no timestamps, ids or per-call values inside the cacheable part). Effective-prompt diagnostics report which sections applied, their byte sizes, the resolved role and profile and why; they never print prompt text beyond what the user asked for. Assets load from the package's own assets/ directory only (private asset loading): missing or unreadable assets degrade to "section omitted, reported", never fail a session.
- S6: Tests (test-first): disabled = no change and no file read; each flag combination; role routing and default; unresolved role; model profile mapping universal/explicit/concise; other extensions present (composition is idempotent against an already-modified `systemPromptOptions`); stable prefix across two calls; size bounds; missing asset; diagnostics content; byte-identical host event when disabled.
- S7: Project rules: English only; never name the private research folder or any inspiration repository; ground statements in files and ADRs; no invented numbers (bounds come from config or are documented as TBD in the Log).

## Tasks

- T1 (S1-S7) Implement P01 and P02 test-first, including wiring into lib/pi/index.ts behind the flag. DONE, verified by parent (867 unit on Node 26 and 22.23.4; integration 179 x2; boundaries 0; typecheck 0; smoke:pack red only because of the unrelated docs/README.md packaging regression fixed in PR #8). Commit: 31e688d

## Log

- L1: created as the next P0 item in plan order after the gate slice, F05 and the knowledge interfaces.
- L2: provisional section bounds, TBD (owner: jonasotoaguilar): 4096 bytes global, 4096 bytes role, 2048 bytes model (maximum 10,244 bytes combined with separators). They are constants in lib/policy/compose.ts because contracts/config.ts has no prompt-size field; current assets are 99-362 bytes. Move them to configuration if a measured need appears.
- L3: the role identity is not available on the pinned host (ADR-0009): the hook takes an injected `agentName` or `roleHint`, so `roles.routing` is reachable only once a launcher adapter supplies one. Unresolved reports the configured default.
- L4: follow-ups for P03: a `doctor` line for effective prompt diagnostics (diagnostics reach only `onPromptDiagnostics` today) and the launcher adapter.
