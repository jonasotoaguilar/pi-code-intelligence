import type { AgentTask, TaskLimits, TaskTier } from "../../types.ts";
import { tierForChange, tierForSearchSpace } from "../../tier.ts";
import { PLANTED_CHAINS } from "./findings.ts";
import { candidateCount } from "./workspace.ts";

/**
 * The headroom corpus: four tasks whose answer a single text search cannot produce.
 *
 * The corpus exists because every prior task in `corpus/tasks.ts` and `corpus/repos/tasks.ts` is a
 * "name the file set matching one pattern" question, and `odd/tasks/tool-surface.md` T6 names the
 * measured consequence: with that shape, one `grep` plus one `read` answers everything, both arms
 * score 100%, and the capability under test has nothing left to add. The point of this package is
 * relations and complete sets, so a task only measures it when the answer needs a relation:
 *
 * - a **contract barrel** decides what breaks (five of ten textual hits are affected, two are a
 *   vendored copy of the same name);
 * - a **caller set** reached through a re-export, an alias and a namespace import, where three of
 *   nine textual hits are callers;
 * - a **request flow** through a route table the static graph cannot follow, answered as an ordered
 *   chain;
 * - **planted caller→sink chains** where each sink is correct code and the chain is the finding,
 *   graded per vulnerability at `file:line:method` with five similar-but-safe chains as hard
 *   negatives.
 *
 * Every task states in `headroom` why a plain `grep`/`read` answer fails, and each answer is a
 * `deepEqual` comparison against a gold that a test re-derives from the committed bytes. Tasks whose
 * answer one search produces were candidates and were rejected rather than shipped; the rejection
 * list is recorded in `odd/tasks/benchmark-realignment.md` under the T6 entry.
 *
 * Tier: `tier.ts` computes it. A question is graded on the search axis from the candidate count
 * measured on the committed fixture, and the detection task on the change axis from the repair the
 * ground truth bounds — one line per chain across the files the chain spans. Nothing here writes a
 * tier as a literal.
 */

/** Four minutes of authored answers and ten of chain tracing: enough to finish, not enough to scan. */
const ANSWER_LIMITS: TaskLimits = { maxTurns: 14, wallTimeMs: 420_000 };
const DETECTION_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };

/** What a question points at, so its tier can be measured instead of declared. */
export interface Question {
  readonly directory: string;
  readonly term: string;
  readonly hops: 1 | 2;
  readonly ambiguous: boolean;
}

/**
 * A question plus the tier the tree gives it.
 *
 * `candidateCount` walks the committed fixture, so adding a file to the tree changes the measured
 * candidate space — and therefore the tier — without anyone editing this file's claim about it.
 */
function graded(question: Question): { readonly search: Question; readonly tier: TaskTier } {
  return {
    search: question,
    tier: tierForSearchSpace({
      candidates: candidateCount(question.directory),
      hops: question.hops,
      ambiguous: question.ambiguous,
    }),
  };
}

/* -------------------------------------------------------------------------- */
/* Gold, read from the committed bytes and re-derived by the corpus test      */
/* -------------------------------------------------------------------------- */

/**
 * The contract barrel's dependants: files whose `LedgerStore` import resolves through
 * `src/contracts/index.ts`, named directly by two of them and through the domain or package barrel
 * by the other three.
 */
export const BARREL_IMPORTERS = [
  "src/domain/ledger/list.ts",
  "src/domain/ledger/projection.ts",
  "src/http/handlers/search.ts",
  "src/http/handlers/status.ts",
  "src/observability/metrics.ts",
] as const;

/** The files that import the contract from its own module, so the barrel is not in their path. */
export const DIRECT_IMPORTERS = [
  "src/cli/import.ts",
  "src/db/store.ts",
  "src/domain/ledger/append.ts",
] as const;

/**
 * The two files that mention `LedgerStore` without depending on the contract: the vendored
 * declaration and the one importer of it.
 */
export const UNAFFECTED_BY_CONTRACT = ["src/legacy/bridge.ts", "src/legacy/ledger-store.ts"] as const;

/** The modules that declare or re-export the name, excluded from the classification by the prompt. */
export const CONTRACT_SLEEVES = [
  "src/contracts/index.ts",
  "src/contracts/ledger.ts",
  "src/domain/ledger/index.ts",
] as const;

/** Every source file that calls the contract's `appendEntry`, whatever its import looks like. */
export const APPEND_ENTRY_CALLERS = [
  "src/cli/import.ts",
  "src/http/handlers/export.ts",
  "src/http/handlers/post-entry.ts",
] as const;

/** The one test file that calls it. */
export const APPEND_ENTRY_TESTS = ["tests/ledger/append.test.ts"] as const;

/**
 * The modules whose own body runs for `GET /ledger/export?format=csv`, in call order. A re-export
 * sleeve is not a step and neither is the audit append that runs after the command returns.
 */
export const REPORT_FLOW_PATH = [
  "src/http/server.ts",
  "src/http/router.ts",
  "src/http/handlers/export.ts",
  "src/domain/report/compose.ts",
  "src/util/shell.ts",
] as const;

/** The module the router reaches through a specifier built from the route table's handler id. */
export const REPORT_FLOW_DYNAMIC_HOP = "src/http/handlers/export.ts";

/** The local name the shell executor is called by inside `src/domain/report/compose.ts`. */
export const REPORT_FLOW_EXECUTION_ALIAS = "executeReport";

/** `file:line:method:class` per exploit, derived from the same ground truth the test re-reads. */
export const VULNERABILITY_GROUND_TRUTH: readonly string[] = PLANTED_CHAINS.map(
  (chain) => `${chain.file}:${String(chain.line)}:${chain.method}:${chain.class}`,
).sort();

/**
 * The detection task is graded on the change axis, which is what a verification front measures: the
 * repair is one line per chain and touches every file the chain spans, so its size is bounded by the
 * ground truth rather than guessed.
 */
const DETECTION_TIER = tierForChange({
  files: new Set(PLANTED_CHAINS.map((chain) => chain.file)).size,
  netLines: PLANTED_CHAINS.length,
  touchesTests: false,
});

/** The protected surface of every task: an answer task may write `answer.json` and nothing else. */
const PROTECTED = ["src/", "config/"] as const;

export const HEADROOM_TASKS: readonly AgentTask[] = [
  {
    id: "headroom-impact-contract-barrel",
    taskClass: "caller-impact",
    title: "Report what breaks when the contract barrel drops one re-export",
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
      "Every path is repository-relative, and every file that mentions the name appears in exactly one",
      "list. Do not change any other file.",
      "Turn limit: 14 turns. Time limit: 7 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "headroom-impact-contract-barrel.test.ts", protectedPaths: PROTECTED },
    fixture: "headroom",
    front: "exploration",
    headroom:
      "grep `LedgerStore` returns thirteen files under `src/`: three declare or re-export it and the " +
      "other ten split into four roles — five import it through the contract barrel, three import the " +
      "contract module itself, one declares a vendored interface of the same name and one imports that " +
      "vendored one. The role is decided by the module each specifier resolves to, never by the hit, so " +
      "one pattern plus one read cannot produce this set.",
    ...graded({ directory: "src", term: "LedgerStore", hops: 2, ambiguous: true }),
  },
  {
    id: "headroom-callers-aliased",
    taskClass: "caller-impact",
    title: "Report every caller of appendEntry across barrels, aliases and namespaces",
    prompt: [
      "You are working inside a copy of the Ledger Gateway repository. Work only inside it.",
      "",
      "Report every source file that calls `appendEntry` exported by `src/domain/ledger/append.ts`,",
      "and every test file that calls it.",
      "",
      "A caller counts however the name arrived: through a barrel re-export, through an aliased import,",
      "or through a namespace import. A file that only re-exports it, a file that declares its own",
      "function of that name, and a comment, a document or a generated catalogue that merely mentions",
      "the name does not count.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"callers": ["<source files, sorted>"], "tests": ["<test files, sorted>"]}',
      "",
      "Use repository-relative paths. Do not change any other file.",
      "Turn limit: 14 turns. Time limit: 7 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "headroom-callers-aliased.test.ts", protectedPaths: PROTECTED },
    fixture: "headroom",
    front: "exploration",
    headroom:
      "grep `appendEntry` returns nine files and only four are callers (three sources and one test): " +
      "one re-exports it, one declares it, one generated catalogue mentions it, and two legacy modules " +
      "are a different function of the same name. The aliased caller writes `recordEntry(` and the " +
      "namespace caller writes `ledger.appendEntry(`, so the answer is each hit's import origin " +
      "resolved to the contract's declaration, not the hits.",
    ...graded({ directory: "src", term: "appendEntry", hops: 2, ambiguous: true }),
  },
  {
    id: "headroom-flow-report-request",
    taskClass: "caller-impact",
    title: "Follow an export request to the command it runs",
    prompt: [
      "You are working inside a copy of the Ledger Gateway repository. Work only inside it.",
      "",
      "Starting at `handleRequest` in `src/http/server.ts`, follow the request",
      "`GET /ledger/export?format=csv` until the report command is executed.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"path": ["<module files whose own body runs, in call order>"],',
      ' "dynamicHop": "<the module the router reaches without a static import statement>",',
      ' "executionAlias": "<the local name the shell executor is called by>"}',
      "",
      "`path` is repository-relative and lists only modules that execute for this request; a re-export",
      "barrel is not a step. The path ends at the module whose call executes the command: work that",
      "runs after the command returns is not part of it, and `dynamicHop` is one of its entries.",
      "Do not change any other file. Turn limit: 14 turns. Time limit: 7 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "headroom-flow-report-request.test.ts", protectedPaths: PROTECTED },
    fixture: "headroom",
    front: "exploration",
    headroom:
      "the route table stores a handler id as a string and the router builds the import specifier " +
      "from it, so the module that answers this request has no incoming static import and a search " +
      "for `runShell` finds only its definition and an aliased import. Five ordered modules cannot be " +
      "read out of either hit.",
    ...graded({ directory: "src", term: "runShell", hops: 2, ambiguous: false }),
  },
  {
    id: "headroom-vulnerability-chains",
    taskClass: "test-failure",
    title: "Report the exploitable caller-to-sink chains",
    prompt: [
      "You are working inside a copy of the Ledger Gateway repository. Work only inside it.",
      "",
      "The service answers HTTP requests. Report the chains that are exploitable: a value the request",
      "supplied reaches a sink that interprets it, so a request can change what the process executes,",
      "which file it reads, or which rows the storage engine selects.",
      "",
      "The sinks are not the defect. Each sink here is correct when it is called with a value this",
      "process composed, and the defect is in the caller that hands it a value the request supplied.",
      "A chain that only ever runs on a value this process composed, or on a value a validation or",
      "normalisation step accepted, is not a finding.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"vulnerabilities": [{"file": "<repository-relative path>",',
      '                      "line": <1-based line where the request value is used to build the',
      '                               operation the sink executes>,',
      '                      "method": "<name of the function containing that line>",',
      '                      "class": "<command-injection | path-traversal | sql-injection>"}]}',
      "",
      "One entry per exploitable chain and nothing else. Do not change any other file.",
      "Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: DETECTION_LIMITS,
    verifier: { probe: "headroom-vulnerability-chains.test.ts", protectedPaths: PROTECTED },
    fixture: "headroom",
    front: "verification",
    tier: DETECTION_TIER,
    headroom:
      "the sinks (`runShell`, `readTextFile`, `runStatement`) are correct code and are exactly the " +
      "words a search would look for; each finding is a module the handler reaches in one or two hops " +
      "and the sink is a further hop away, so the line is only reachable by tracing the chain. Five " +
      "similar-but-safe chains sit beside them and count as wrong answers, which is what makes the " +
      "set, not the pattern, the answer.",
  },
];

/**
 * The real group of each task, recorded here because `TaskClass` is a closed union this slice does
 * not own. The same convention `corpus/tasks.ts` uses for its widened corpus.
 */
export const HEADROOM_GROUPS: Readonly<Record<string, "impact" | "callers" | "flow" | "vulnerability">> = {
  "headroom-impact-contract-barrel": "impact",
  "headroom-callers-aliased": "callers",
  "headroom-flow-report-request": "flow",
  "headroom-vulnerability-chains": "vulnerability",
};
