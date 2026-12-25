# Context/tooling experiments wave 2: product fixes, rejected mechanisms and transversal outline audit

Date: 2026-12-25. Branch `feat/context-compaction-affordances` from `a715fe0` (after PR #119). Model/provider `opencode-go/deepseek-v4.1-flash` / `opencode-go`, thinking high, host 1.10.0, `--approve-workspaces --keep-raw`. Native `A` remains the fixed saved baseline and was not rerun. This cycle followed two owner corrections: (1) no benchmark-only prompt/language patches and (2) any tool defect must be solved transversally for all supported languages, not for one grammar/benchmark.

## Shipped fixes

### 1. Transversal outline extraction for function-valued bindings (all supported grammars)

Trace defect: `read({path,outline:true})` missed CommonJS/prototype assignments (`res.links = function…`). Auditing every supported grammar found analogous gaps and one signature leak:

| Language(s) | Added/confirmed coverage | Tests |
|---|---|---|
| JS/TS | CommonJS/prototype assignments (`exports.foo = …`, `module.exports = …`), class fields (`handler = (x) => x`), TS public fields, object literal arrow/function properties (`{ method: (x) => x }`) | `read-outline.test.ts`, `read-outline-languages.test.ts` |
| Python | function/async defs, methods, module/nested lambda assignments | existing + cross-language test |
| Go | funcs, methods, `var`/`:=` func literals | existing + cross-language test |
| Ruby | defs/classes/modules, lambda/proc assignments | existing |
| Lua | defs, function assignments, table fields, nested `local` function bindings; fixed empty-body signature leaking `end` (`() end` → `()`) | existing + cross-language test |
| Java | field lambdas/method references and local variable lambda bindings | new cross-language test |
| C# | field/local lambda (`Func<int,int> F = x => x`) bindings | new cross-language test |
| C/C++ | function-pointer declarations (`int (*fp)(int) = foo`), C++ field `std::function = [](...){}` lambdas, plus existing functions/classes/lambdas | new cross-language test |
| Rust | `const`/`static`/`let` closure bindings with pipe-aware signatures | new cross-language test |

- Implementation: `lib/pi/tools/read-outline.ts`; `genericSignature` now stops before Lua body terminators (`end`/`do`); C/C++ declarator unwrapping handles parenthesized/pointer chains; closure signature helper added.
- Tests: `tests/unit/pi/tools/read-outline-languages.test.ts` (7 language groups) + all existing `read-outline.test.ts` fixtures; 76/76 read-outline tests pass.
- Contracts updated in `contracts/TOOL_CONTRACTS.md`.
- Limitation: outline lists declarations/bindings only; imports are references (not listed), as documented.

### 2. Rejected/reverted in follow-up: `search path` alias

An arch CFQ trace showed 7 rejected calls because the model sent grep-style `path`; a temporary `path`→`scope` alias was added in #120, then removed after design review: two names for one root duplicated the contract, added validation/schema bytes and contradicted the no-patch rule. `scope` remains the sole canonical field; `path` is rejected like other unknown fields. The root issue is vocabulary drift, not a second field.

### 3. Existing prior-cycle fixes kept

- `read({outline:true})` now lists JS/TS function-valued assignments (PR #118).
- `search` literal empty result with regex syntax appends a `regex:true` hint (PR #118).
- Task-intent English keyword router from PR #118 was reverted in PR #119; no language-specific prompt classifier exists in the codebase.

## Rejected experiments (implemented, tested, removed)

All were real product gates default-off implemented with unit/integration tests and selectable benchmark arms; removed after evidence showed no robust benefit or harms.

### A. Cache-aware context compaction (`features.contextCompaction`)

- Design: `context` hook replaced older large tool results with deterministic receipts naming tool/args/size and re-fetch instructions; pre-mutation candidates or batched old candidates; no LLM, disk archive or deps.
- Screens:
  - Workflow screen 1 (1 rep; read/bash candidates compacted): SCP 660,324 tok/$0.042286/45t **3/4 pass** (Hono hit turn-limit); QAC 541,949/41t 3/4. Raw simulation showed large read/bash results pruned, causing re-read/re-explore loops.
  - Hardened: protect authoritative `read` and `bash` outputs; compact only reproducible query outputs (search/grep/find/activity). Workflow screen 2: SCP 280,486 tok/$0.012184/26t 4/4; all arms passed.
  - Arch screen (8 tasks): S 914,654/$0.041648/49t vs SCP 914,713/$0.043924/49t — no token gain and slightly higher cost; read/bash protection left too little compactable output to matter on normal tasks.
- Conclusion: deterministic receipts without summarization do not preserve enough value; retroactive pruning risks cache invalidation and re-reading. Removed code/config/arms/tests.

### B. Passive tool affordances (`features.toolAffordances`)

- Design: `tool_result` hook appended one factual capability observation on successful owned results: literal search across ≥2 paths (mentions rewrite/edit availability if an edit is intended), large full-file read (outline/reads available), large read-only Bash exploration (search/read alternatives). Never blocked/retried/replaced content; preserved details/structuredContent.
- Screens: workflow screen 1 SAF 389,807/31t vs CFQ 289,316/26t; screen 2 SAF 428,560/27t vs CFQ 369,063/27t; arch SAF 989,523/$0.051885/48t **7/8** (verifier fail on `vitest-stringify-relations`; 15 hints emitted) vs S 914,654 and CFQ 996,781. QAR combo 952,953/46t 8/8 was slightly below CFQ but no clear causal signal; the failure is a reminder that advisory hints can distract or coincide with worse behavior.
- Conclusion: no robust gain; failure risk; removed gate/code/arms/tests. Matches owner caution against deterministic/strong next-step steering.

### C. Read budget auto-outline (`features.readBudget`)

- Design: a plain full-file read of a supported file >12,000 bytes returned its bounded outline plus explicit budget notice; explicit `offset`/`limit`/selectors/`reads` bypassed; unsupported grammars/failures fell back to native read.
- Results: workflow screen 2 SRB (readBudget alone) 572,803 tok/$0.020063/34t vs CFQ 369,063/27t; Express triggered budget twice and spent 195,743 tok/11t (vs CFQ 192,891/11t); arch screen SRB had 0 budget triggers in 8 tasks (models used search/bash there). It increased turns/tokens in the short workflow task where it fired; no evidence of a win.
- Conclusion: not shipped; removed gate/code/tests. Default behavior stays: model/user chooses outline/selectors/reads.

### D. Mechanical Bash guard and prompt-language task-intent routing

- Guard: two screens (v1/v2) showed no token win and made outcomes worse by redirecting shell exploration into longer ls/read/search/codemode loops; removed earlier in cycle.
- Task-intent English keyword classifier: reverted in PR #119; language-specific patch, not general.

## Validation and metrics

- Focused unit tests: read-outline + languages 76/76; search + contracts 178/178 before arch run; typecheck pass; boundaries pass.
- Arch validation with outline fixes + temporary alias (CFQ, 1 rep, 8 tasks, 8/8 verified): 943,713 tokens / 48 turns / $0.048659; prior CFQ arch 996,781 / 52 turns / $0.048714. The alias was subsequently reverted as a design correction; outline fixes remain.
- Historical comparison context: fixed native workflow baseline 8/8 499,569 tok/$0.025587/52t/212.8s; tooling baseline 6/6 144,065/$0.007512/27t/66.3s. Arch has no separate fixed native baseline; the same-cycle S/CFQ readings above are descriptive (1 rep, high variance).
- Honest limit: no new token-cost breakthrough was found in this wave; the durable result is one general tool-defect fix (cross-language outline extraction) plus documented negative evidence for compaction/affordances/readBudget/guard. Remaining token gap requires language-neutral capabilities/state/IO-level changes not yet shown to work; prompt-only and retroactive-pruning shortcuts did not.
