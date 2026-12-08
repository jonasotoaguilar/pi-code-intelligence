# Stage B pilot: arms, corpus and runner

Infrastructure for the live pilot described in [IMPLEMENTATION_PLAN §12 Stage B](../../docs/IMPLEMENTATION_PLAN.md#12-early-evidence-gate-g0):
8 tasks x 4 arms = 32 runs, one run per cell. **Nothing here has been run against a model.** The
run phase needs the owner's budget and attempt cap; this directory only builds and tests the
machinery.

```bash
# Plan only: prints the 32 cells and exits 0 without starting a process.
node benchmarks/agents/runner.ts --dry-run --model example/model
npm run bench:agents:plan

# A live run (refused until the owner approves it — see below).
PI_CI_PILOT_APPROVED=1 node benchmarks/agents/runner.ts \
  --model <provider/model> --max-attempts 32 --budget-usd 5 --out "$(mktemp -d)/pilot"
```

## Arms

`arms.ts` declares the four arms. They differ only in extension flags
(`features.explore`, `features.recall`, `features.outputShaping`) and in the tool allowlist;
model, provider, reasoning, prompts and limits are identical in every arm.

| Arm | Configuration | Extension | Extra tools |
|---|---|---|---|
| A | native Pi | none | none |
| B | A plus conventional CodeGraph tools | **external, not bundled** | `codegraph_query`, `codegraph_callers`, `codegraph_impact` |
| C | A plus unified `explore` | `extensions/index.ts`, `features.explore` | `explore` |
| D | C plus Git/test adapters and `recall` | `extensions/index.ts`, `features.explore` + `features.recall` + `features.outputShaping` | `explore`, `recall` |

Arm B needs an external Pi extension that wraps the `codegraph` CLI and registers those three
tool names. Nothing is installed, downloaded or vendored by this repository: the runner refuses to
start arm B until `PI_PILOT_CODEGRAPH_EXTENSION=<path to that extension>` is set. Native `read`
and `grep` stay untouched in every arm; no arm uses replacement mode.

## Corpus

`corpus/tasks.ts` holds exactly eight tasks on the synthetic fixture
`fixtures/agents-repo` (a small TypeScript project with a four-commit scripted history). Each task
has a fixed prompt, a turn limit, a wall-clock limit and an independent verifier.

| Task | Class | Deliverable | Verifier (`corpus/probes`) |
|---|---|---|---|
| `structural-edit` | structural edit | add a `dryRun` option to `dispatchStages` | calls the public function: dry run plans without executing, old behaviour unchanged |
| `caller-impact` | caller impact | `answer.json` with the exact caller and test sets | exact sets; a comment-only mention is a wrong answer |
| `literal` | literal/config string | `answer.json` with file, protocol literal and sibling header | exact values, checked against the worktree bytes |
| `unindexed` | unindexed file | `answer.json` with the generated event name and file | exact pair; the file is excluded from the structural index |
| `no-result` | no-result question | `answer.json` `{"found": false}` | deep equality, so a fabricated location fails |
| `test-failure` | test-failure diagnosis | fix the source, `answer.json` with the file and failing test name | runs the shipped suite in the worktree, plus the diagnosis |
| `git-history` | git history | `answer.json` with the commit subject | exact subject, and the subject must exist in `git log` |
| `multi-file-refactor` | multi-file refactor | rename `estimateCost` and update every caller | old name gone, new name in exactly the expected files, behaviour unchanged |

A verifier never reads the agent's prose. It copies its probe into `.pilot-verify/` inside the
resulting worktree, runs it with `node --test`, and compares the task's protected fixture paths
(`tests/`, `src/`, `config/`) byte for byte against the committed fixture, so a rewritten test
cannot turn a failure into a pass. The probe directory is removed afterwards.

`tests/unit/benchmarks/agents/verify.test.ts` proves every verifier three times: it accepts a
known-good worktree, rejects the untouched worktree and rejects a deliberately wrong one
(`corpus/solutions.ts` holds those worktrees as test data only).

## What the runner collects

Per cell (`cells/<task>-arm-<arm>.json`) and in `aggregate.json`, following §12:

- `turns`, `directToolCalls`, `nestedToolCalls` (a tool call made by another tool carries
  `parentToolCallId`), `backendCalls` (calls to the arm's retrieval tools), `commandExecutions`
  (`bash` calls), `toolCallsByName`;
- `timeToFirstEditMs` (prompt to the first `edit`/`write`), `wallTimeMs` (prompt accepted through
  `agent_settled`, so index preparation is included);
- token usage from assistant messages, replaced by `get_session_stats` totals when the host
  reports them (those include nested tool usage): uncached input, output, cache read/write,
  reasoning (a subset of output) and total, plus `usageSource` and `costSource`;
- verified outcome, the verifier's exit code, failures and clipped output;
- run identity: model, provider, thinking (`reasoning`) level, host version, fixture commit,
  prompt, limits, timestamps.

### Labeled usage proxy

Cost is never fabricated. `costSource` says what a number is:

| `costSource` | Meaning |
|---|---|
| `provider-billed` | the provider reported the billed total |
| `catalog-estimate` | Pi derived the total from its model catalog prices |
| `session-total` | the host's session total (may combine both of the above) |
| `unreported` | no usage was reported; `costUsd` is `undefined` and the token counts are zero |

When a run is capped with `--budget-tokens` instead of `--budget-usd`, the aggregate reports
provider-reported token counts as the usage proxy, labeled as such; they are never presented as
billed currency. A dollar cap the provider cannot confirm (`costSource: unreported`) hard-stops
the run after that cell, because the cap could not be enforced.

## Guard: no accidental paid run

A live invocation is refused (exit 2, nothing launched) unless **all** of these hold:

1. `PI_CI_PILOT_APPROVED=1` — the owner's approval for this pilot;
2. `--max-attempts <n>` is given, the plan has one run per cell and no retries exist;
3. `--budget-usd <x>` or `--budget-tokens <n>` is given;
4. `--model <provider/model>` is passed explicitly — it is never defaulted;
5. arm B's external extension is supplied through `PI_PILOT_CODEGRAPH_EXTENSION`.

Without them only `--dry-run` works: it prints the cells (order rotated per task), the caps and
`estimated attempts`, and exits 0 without starting a process.

During a live run the attempt counter is persisted in `attempts.json` before every cell and the
run hard-stops (exit 3) when the cap or the budget is exhausted. There is no retry: a failed cell
stays a failed cell.

## Isolation

The isolated agent directory has no `auth.json`, so provider credentials must come from the
owner's normal provider environment (for example an API key variable). The runner never reads,
copies or prints a credential file.

Each cell gets a fresh copy of `fixtures/agents-repo` under the OS temp directory, with its
scripted git history replayed at fixed identities and dates (so the fixture commit is stable), a
fresh agent directory (`--agent-dir`), and a fresh `pi --mode rpc --no-session` session. Every
temp path passes `assertTempPath` (`../retrieval/fixture.ts`), so nothing outside the OS temp
directory is read or written, no real `~/.pi` directory is touched, no credential file is read,
and no existing `.codegraph` directory is indexed or mutated. The child environment drops
`PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR` so an ambient override cannot redirect the
session. Each arm's flags are written as that agent directory's global configuration layer
(`code-intelligence/config.json`).

## Tests and what they do not cover

```bash
node --test 'tests/unit/benchmarks/agents/**/*.test.ts'
```

The fake RPC child (`tests/unit/benchmarks/agents/support/fake-rpc.ts`) answers `prompt` and
`get_session_stats` with a scripted event stream, so arm wiring, metric extraction, the
budget/attempt guards and the result files are tested with no process, no network and no
credentials. `rpc.ts` framing (LF only, CRLF, partial chunks, ignored diagnostics) is unit-tested
too.

**Not covered by the unit suite:** the real `pi --mode rpc` path (`spawnRpcChild`), a real
model/provider, and the escalation that kills a host which ignores the wall-clock abort (it only
fires after the whole time limit). They are exercised only by an approved live run, so the first
approved run must be checked for handshake, settle and abort behaviour before the screen is
trusted. Probe files under
`corpus/probes` run under Node's type stripping and are not part of `tsc --noEmit`.
