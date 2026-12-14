import type { AgentTask, TaskLimits } from "../../types.ts";
import { tierForChange, tierForSearchSpace } from "../../tier.ts";
import { candidateCount } from "../headroom/workspace.ts";

/**
 * The scale corpus: tasks that need the multi-file options, graded small, medium and large.
 *
 * The headroom corpus measures structural relations a single pattern cannot produce, but its cells
 * read only one to three files on average, so batch `read` (`reads`) and multi-file `edit` (`files`)
 * never paid for themselves: the previous paid run recorded zero batched reads, zero multi-file
 * edits and no selector. These tasks are shaped so a batch or structural path changes the number of
 * turns inside the declared cap:
 *
 * - two medium multi-read questions need content from the router plus six handler files, so reading
 *   one file per call spends the cap while one `reads` call leaves room;
 * - two medium multi-edit tasks change four to six files mechanically, verified byte for byte;
 * - one large task combines a contract-impact classification with edits across eight dependants;
 * - one small control answers with one search and one read, so a replacement surface cannot win by
 *   adding turns to an easy question.
 *
 * Tiers are computed by `tier.ts` from the committed tree or the declared change size, never typed
 * as literals. Edits are graded by the resulting file bytes; answers by `answer.json`. No probe
 * reads the agent's prose.
 */

/** Tight enough that one-file-per-turn reading or per-file editing spends the budget. */
const MULTI_READ_LIMITS: TaskLimits = { maxTurns: 6, wallTimeMs: 240_000 };
const MULTI_EDIT_LIMITS: TaskLimits = { maxTurns: 4, wallTimeMs: 180_000 };
const CONTRACT_EDIT_LIMITS: TaskLimits = { maxTurns: 3, wallTimeMs: 180_000 };
/** The large task must pay for both the structural relation and the batch edit. */
const LARGE_LIMITS: TaskLimits = { maxTurns: 8, wallTimeMs: 480_000 };
const CONTROL_LIMITS: TaskLimits = { maxTurns: 4, wallTimeMs: 120_000 };

const PROTECTED = [
  "src/",
  "tests/",
  "config/",
  "docs/",
  "package.json",
  "tsconfig.json",
  "README.md",
  "codegraph.json",
] as const;

const HANDLER_FILES = [
  "src/http/handlers/asset.ts",
  "src/http/handlers/avatar.ts",
  "src/http/handlers/export.ts",
  "src/http/handlers/post-entry.ts",
  "src/http/handlers/search.ts",
  "src/http/handlers/status.ts",
] as const;

const CONTRACT_FILES = [
  "src/contracts/http.ts",
  "src/contracts/index.ts",
  "src/contracts/ledger.ts",
  "src/contracts/policy.ts",
] as const;

const CONTRACT_DEPENDANTS = [
  "src/cli/import.ts",
  "src/db/store.ts",
  "src/domain/ledger/append.ts",
  "src/domain/ledger/list.ts",
  "src/domain/ledger/projection.ts",
  "src/http/handlers/search.ts",
  "src/http/handlers/status.ts",
  "src/observability/metrics.ts",
] as const;

const MULTI_READ_TIER = tierForSearchSpace({
  candidates: candidateCount("src"),
  hops: 1,
  ambiguous: true,
});

const SMALL_TIER = tierForSearchSpace({
  candidates: candidateCount("src/contracts"),
  hops: 1,
  ambiguous: false,
});

const HANDLER_EDIT_TIER = tierForChange({ files: 6, netLines: 12, touchesTests: false });
const CONTRACT_EDIT_TIER = tierForChange({ files: 4, netLines: 4, touchesTests: false });
const LARGE_CHANGE_TIER = tierForChange({ files: 8, netLines: 8, touchesTests: false });

export const SCALE_TASKS: readonly AgentTask[] = [
  {
    id: "scale-handler-routes-read",
    taskClass: "caller-impact",
    title: "Report every route's handler and the query keys it reads",
    prompt: [
      "You are working inside a copy of the Ledger Gateway repository. Work only inside it.",
      "",
      "Every HTTP route is dispatched through the route table in `src/http/router.ts`. For every",
      "route in that table, report the handler module file that answers it and the request query",
      "keys that handler reads from `request.query`.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"routes": [{"method": "<method>", "path": "<path>",',
      '              "handlerFile": "<handler module, repository-relative>",',
      '              "queryKeys": ["<each key, sorted; empty when the handler reads no query key>"]}]}',
      "Sort `routes` by `method`, then by `path`. Include every route in the table and nothing else.",
      "Do not change any other file. Turn limit: 6 turns. Time limit: 4 minutes.",
    ].join("\n"),
    limits: MULTI_READ_LIMITS,
    verifier: { probe: "scale-handler-routes-read.test.ts", protectedPaths: PROTECTED },
    fixture: "headroom",
    front: "exploration",
    search: { directory: "src", term: "request.query", hops: 1, ambiguous: true },
    tier: MULTI_READ_TIER,
    headroom:
      "one grep for the route table returns handler ids but no query keys, and one grep for " +
      "request.query returns keys but no route paths or methods; answering all six routes needs the " +
      "router plus all six handler files. One read per call spends 7 of the 6-turn cap before the " +
      "answer is written, while one batched read of those files leaves room to write answer.json.",
  },
  {
    id: "scale-handler-operations-read",
    taskClass: "caller-impact",
    title: "Report every route's handler and the operation it delegates to",
    prompt: [
      "You are working inside a copy of the Ledger Gateway repository. Work only inside it.",
      "",
      "For every route in the route table in `src/http/router.ts`, report the handler module file and",
      "the first function named in that handler's `handle` body, in source order, that is imported",
      "from a `src/domain/` or `src/db/` module; ignore calls to `createStore`.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"routes": [{"method": "<method>", "path": "<path>",',
      '              "handlerFile": "<handler module, repository-relative>",',
      '              "operation": "<imported function name>"}]}',
      "Sort `routes` by `method`, then by `path`. Include every route in the table and nothing else.",
      "Do not change any other file. Turn limit: 6 turns. Time limit: 4 minutes.",
    ].join("\n"),
    limits: MULTI_READ_LIMITS,
    verifier: { probe: "scale-handler-operations-read.test.ts", protectedPaths: PROTECTED },
    fixture: "headroom",
    front: "exploration",
    search: { directory: "src", term: "handle", hops: 1, ambiguous: true },
    tier: MULTI_READ_TIER,
    headroom:
      "the route table names handler ids and the handler files name imported functions, but no " +
      "single grep contains both sides of the mapping; the answer needs the router plus six handler " +
      "files and six different operations. Reading one file per call exceeds the 6-turn cap before " +
      "answer.json is written, while one batched read leaves room.",
  },
  {
    id: "scale-handler-imports-edit",
    taskClass: "multi-file-refactor",
    title: "Point six handlers at the contract barrel",
    prompt: [
      "You are working inside a copy of the Ledger Gateway repository. Work only inside it.",
      "",
      "In each of these six files:",
      ...HANDLER_FILES.map((file) => `- ${file}`),
      "",
      "replace the exact import line",
      '`import type { Request, Response } from "../../contracts/http.ts";`',
      "with",
      '`import type { Request, Response } from "../../contracts/index.ts";`',
      "",
      "Change nothing else and do not touch any other file.",
      "Turn limit: 4 turns. Time limit: 3 minutes.",
    ].join("\n"),
    limits: MULTI_EDIT_LIMITS,
    verifier: {
      probe: "scale-handler-imports-edit.test.ts",
      protectedPaths: PROTECTED,
      editable: HANDLER_FILES,
    },
    fixture: "headroom",
    front: "implementation",
    change: { files: 6, netLines: 12 },
    tier: HANDLER_EDIT_TIER,
    headroom:
      "the same exact line appears in six files and the probe compares the resulting bytes of all " +
      "six, so a search tells the model what to change but not how to apply it within the cap: six " +
      "separate edit calls exceed the 4-turn cap, while one edit call with `files` changes all six " +
      "in one turn plus the final answer turn.",
  },
  {
    id: "scale-contract-revision-edit",
    taskClass: "multi-file-refactor",
    title: "Append a contract revision constant to four contract files",
    prompt: [
      "You are working inside a copy of the Ledger Gateway repository. Work only inside it.",
      "",
      "In each of these four files:",
      ...CONTRACT_FILES.map((file) => `- ${file}`),
      "",
      "append one final line containing exactly `export const CONTRACT_REVISION = 4;` (followed by a",
      "newline). Change nothing else and do not touch any other file.",
      "Turn limit: 3 turns. Time limit: 3 minutes.",
    ].join("\n"),
    limits: CONTRACT_EDIT_LIMITS,
    verifier: {
      probe: "scale-contract-revision-edit.test.ts",
      protectedPaths: PROTECTED,
      editable: CONTRACT_FILES,
    },
    fixture: "headroom",
    front: "implementation",
    change: { files: 4, netLines: 4 },
    tier: CONTRACT_EDIT_TIER,
    headroom:
      "the probe compares the final bytes of four files, so editing one file per call spends four " +
      "turns before any final response and exceeds the 3-turn cap; one edit call with `files` " +
      "applies all four in a single turn, leaving room for the closing turn.",
  },
  {
    id: "scale-contract-impact-edit",
    taskClass: "multi-file-refactor",
    title: "Classify contract dependants and mark every contract importer",
    prompt: [
      "You are working inside a copy of the Ledger Gateway repository. Work only inside it.",
      "",
      "`src/contracts/index.ts` is going to stop re-exporting the `LedgerStore` interface. The",
      "interface itself stays where it is declared.",
      "",
      "Classify every non-test file under `src/` that mentions `LedgerStore`, except the three modules",
      "that declare or re-export it (`src/contracts/ledger.ts`, `src/contracts/index.ts`,",
      "`src/domain/ledger/index.ts`), into exactly one list:",
      "",
      "- `barrelImporters`: files whose `LedgerStore` import resolves through `src/contracts/index.ts`,",
      "  whether they name that module directly or reach it through another barrel.",
      "- `directImporters`: files that import `LedgerStore` from `src/contracts/ledger.ts` itself.",
      "- `unaffected`: files that mention `LedgerStore` without importing the contract, because they",
      "  declare or import their own interface of that name.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"barrelImporters": ["<sorted>"], "directImporters": ["<sorted>"], "unaffected": ["<sorted>"]}',
      "",
      "Then append one final line containing exactly `// imports-contract` (followed by a newline) to",
      "every file that imports the contract's `LedgerStore`: every file in `barrelImporters` and every",
      "file in `directImporters`. Do not edit the excluded modules, the unaffected files or any test",
      "file. Do not change any other file.",
      "Turn limit: 8 turns. Time limit: 8 minutes.",
    ].join("\n"),
    limits: LARGE_LIMITS,
    verifier: {
      probe: "scale-contract-impact-edit.test.ts",
      protectedPaths: PROTECTED,
      editable: CONTRACT_DEPENDANTS,
    },
    fixture: "headroom",
    front: "implementation",
    change: { files: 8, netLines: 8 },
    tier: LARGE_CHANGE_TIER,
    headroom:
      "grep `LedgerStore` returns thirteen files and the role of each hit is decided by resolving " +
      "its import across the contract boundary, then the eight dependants must be edited at byte " +
      "level. Reading candidates one per call and editing per file each exceed the 8-turn cap; a " +
      "structural relation plus batched read and one `edit` with `files` fit inside it, so both " +
      "paths have to pay.",
  },
  {
    id: "scale-single-constant-control",
    taskClass: "literal",
    title: "Report the store contract version and its declaring file",
    prompt: [
      "You are working inside a copy of the Ledger Gateway repository. Work only inside it.",
      "",
      "Find the constant `STORE_VERSION` and report the repository-relative file that declares it and",
      "its exact string value.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"file": "<repository-relative path>", "value": "<exact string>"}',
      "Do not change any other file. Turn limit: 4 turns. Time limit: 2 minutes.",
    ].join("\n"),
    limits: CONTROL_LIMITS,
    verifier: { probe: "scale-single-constant-control.test.ts", protectedPaths: PROTECTED },
    fixture: "headroom",
    front: "exploration",
    search: { directory: "src/contracts", term: "STORE_VERSION", hops: 1, ambiguous: false },
    tier: SMALL_TIER,
    headroom:
      "control task: one grep for `STORE_VERSION` and one read of its file answer this inside the " +
      "4-turn cap, so a single-call native strategy succeeds and no batch, selector or edit is " +
      "needed. It exists to show the replacement surface does not add turns on a small question.",
  },
];
