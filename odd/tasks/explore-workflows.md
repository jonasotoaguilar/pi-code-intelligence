# Explore workflows and hard-scenario cycle

Cycle opened after runs 17-18 closed the "rewrite the explore description/position" line: the separate tool was declared first with triggers, a worked example and three guidelines and was still called 0/30 (arch small repos) and 1/30 (arch vitest). The owner's correction: the cycle only varied the same wording and never tried genuinely different mechanisms (system-prompt workflows, merged/unified tools, aliasing into existing tool names, forced exploration, related-context retrieval) or hard scenarios (vulnerability hunting, large multi-file refactor) on medium and large codebases. Research inventory: `~/dev/upstream/{codegraph,codegraph-mcp,deepseek-harness-prompts,claude-code-system-prompts,gemini-cli,codex-src,fff-pi,pi-lens,GitNexus,ContextFlux,codebase-memory-mcp,agent-retrieval-bench}` and Pi extension docs (`before_agent_start` system prompt, `tool_call` hook, same-name `registerTool`, `promptSnippet`/`promptGuidelines`).

## Specs

S1. A **unified search tool named `search`** replaces `grep`, `find`, `ls` and `explore` in its arm: one declared tool with a `mode` selector — `auto`, `text` (grep), `path` (find/ls), `symbol` (definition), `callers`, `impact`, `flow`, and `related` (one call returning the context of a file or symbol: definition/references/callers/tests/imports) — over the package's existing retrieval and ripgrep/find. Wider description than any single old tool. No change to the other arms' tool lists or payload tests for them.

S2. A **workflow playbook arm** injects one compact system-prompt section before the first turn (`before_agent_start`, never mid-session so the prompt cache holds): tool-vs-tool negative rules and an explore-first workflow in the style of CodeGraph MCP `initialize.instructions` and the DeepSeek Harness prompt (for example "Use search instead of bash grep/cat for discovery", "Trust the result, do not re-verify with grep", "For callers/impact/flow ask once before reading files"). The section is a bench prompt file under `benchmarks/agents/prompts/`, selected by env, and must not change when the arm does not ask for it.

S3. An **alias arm `F`** keeps the native name `find` but backs it with the structural/explore pipeline (its pattern accepts a symbol, identifier or question and falls back to path matching); the model-facing name stays `find` so the native habit is reused. Other tools stay as in the replacement arm.

S4. A **hard suite `hard`** with deterministic probes (no LLM judge), covering at least: (a) vulnerability detection in a pinned medium/large codebase or seeded fixture where the answer names the exact vulnerable `path:line:symbol` set with decoys (false positives scored), and (b) a multi-file refactor across a pinned medium/large codebase where the probe checks every required call site/export moved, decoys untouched, and the old binding gone. Each task carries literal gold, a `node --test` probe, and a static re-derivation test where a pinned clone is cached.

S5. Arms and suites: existing arms A, B, C, D, P, R, K0-K3 and existing suite cell counts stay unchanged. New arms `U` (unified search, S1), `W` (explore + playbook, S2), `UW` (unified search + playbook, S1+S2 combined) and `F` (S3) are planned on `arch` and `hard` (and `repos` where the arm surface applies). `--suite arch --arms A,R,U,W,UW,F --repetitions 5` and every `--dry-run` plan count correctly.

S6. Every new mechanism has a RED test first, then GREEN; `npm test`, `npx tsc --noEmit`, `npm run check:boundaries` pass; workers do not commit, push or spend the paid budget.

S7. Verdicts follow `odd/tasks/bench-cycle.md`: each mechanism is run separately against A and R (one variant per run), then the combination (`UW`) gets its own run; a variant needs a decision-metric improvement without a pass regression; reverts are recorded. Hard tasks are judged on verified pass/partial score, not only tokens.

## Tasks

T1 — Unified `search` tool extension (modes text/path/symbol/callers/impact/flow/related/auto) and arm `U`, plus alias `find` extension and arm `F`; tests pin the tool surface and fallback behaviour. (S1, S3, S5)
T2 — Workflow playbook extension (`before_agent_start` section from a prompt file selected by env) and arms `W` and `UW`; tests pin zero change when unselected and prompt stability across turns. (S2, S5)
T3 — Hard suite corpus `hard` (vuln + refactor tasks), probes, gold and static re-derivation/non-vacuity tests; parent registers the suite in the plan. (S4, S5)
T4 — Plan/runner/README registration of `U`, `W`, `UW`, `F` and `hard`; suite tests pin existing counts and the new dry-run totals. (S5)
T5 — Paid runs: unified search vs A/R on `arch` (and `hard` when ready); playbook vs C/R; combined `UW`; adjust or revert per ledger, keep records. (S6, S7)
T6 — Ledger and versioned docs update with runs 19+. (S7)

## Log

L1 — "Tenés razón en la crítica: probé variaciones de texto/posición de la misma tool, no enfoques distintos (workflow en system prompt, `explore` forzado/embebido en `find`/`grep`, guías de uso por tipo de tarea, escenarios duros como vulnerabilidades o refactor grande)." and "Puedes hasta quizás una tool todo en uno con grep, find y explore, con modos, quizás así la usa al ser menos tools y con descip mas amplia. Con un modo al quizás para obtener todo el contexto relazionsdo d euan, son ideas. Hay muchas masa, piensa en algunas igual, no copies solo, innova tienes mucha doc y conocimiento al respecto para hacerlo" and "Para cada cosa que pruebes, investiga como, ve ejemplos, corres bench y ajustas, después de algunas ciclos pasas a otras. Pruebas varios enfoques juntos y separados, hay que testear, te queda mucho presupuesto todavía".

L2 — Run 19 (`arch`, 108 cells, 6 tasks x arms A,R,U,W,UW,F x 3 reps). A/R/U/F/W all 18/18, UW 16/18 (2 verified-fail), McNemar p=1 on all 18-pair comparisons. First mechanism to move selection: the system-prompt playbook (`W` explore calls 0/1 -> 20; `UW` search calls 7 -> 59). But W cost +0.61 turns CI [0.22,0.89] and +18,707 tokens CI [6,025,27,819] vs A; UW lost two tasks. `U` unified search: 18/18, 7 calls (text 41, symbol 17, path 8; callers/impact/flow/related 0), turns -0.17 and tokens -429 vs A (CI crosses 0), cost/pass $0.00355 vs A $0.00358, R $0.00392. `F` alias find: 0 find calls, 18/18, tokens +12,164 vs R significantly worse [5,000,19,734]. Next: hard suite with the six arms; adjust playbook (verification rule, shorter) and search mode routing (auto/relational description) after hard data.
