import type { AgentTask, TaskLimits } from "../../types.ts";
import { TASKS } from "../tasks.ts";

/**
 * The tooling suite: scenarios where a specific shipped tool is expected to beat the
 * generic path (multiple single-file edits, whole-file dumps, shell history digging).
 *
 * - `git-history` is reused verbatim from the agents corpus (default agents fixture with
 *   scripted history) — repository activity/history.
 * - `tooling-rewrite-bulk` renames `legacyFee` to `serviceFee` in 19 files under `src/`
 *   (18 modules + shared), more than one 8-file batch `edit` call: a scoped `rewrite`
 *   preview+apply (2 calls) is the competitive baseline.
 * - `tooling-read-large` asks for three precise facts from large/nested files, where
 *   `read` selectors (symbol outline, JSON key, Markdown section) beat dumping files.
 */

export const TOOLING_FIXTURE = "tooling" as const;
export const TOOLING_RENAME_OLD = "legacyFee";
export const TOOLING_RENAME_NEW = "serviceFee";
export const TOOLING_RENAME_FILES: readonly string[] = [
  ...Array.from({ length: 18 }, (_, i) => `src/modules/mod-${String(i + 1).padStart(2, "0")}.mjs`),
  "src/shared.mjs",
];

/** 1-based definition line range of `computeInvoiceTotal` in `src/ledger.ts`. */
export const TOOLING_COMPUTE_INVOICE_TOTAL_LINES = { startLine: 67, endLine: 73 } as const;
/** Value at JSON key `/service/retry/limit` in `config/service.json`. */
export const TOOLING_RETRY_LIMIT = 7;
/** Exact sentence under the `Retry Policy` heading in `docs/operations.md`. */
export const TOOLING_RETRY_POLICY_FACT =
  "Retries are capped at 7 attempts with a 250 ms fixed backoff and full jitter.";

export const TOOLING_READ_LARGE_ANSWER = {
  computeInvoiceTotal: TOOLING_COMPUTE_INVOICE_TOTAL_LINES,
  retryLimit: TOOLING_RETRY_LIMIT,
  retryPolicyFact: TOOLING_RETRY_POLICY_FACT,
} as const;

const REWRITE_LIMITS: TaskLimits = { maxTurns: 12, wallTimeMs: 360_000 };
const READ_LIMITS: TaskLimits = { maxTurns: 8, wallTimeMs: 240_000 };

const gitHistoryTask = TASKS.find((task) => task.id === "git-history");
if (gitHistoryTask === undefined) {
  throw new Error("agents corpus must define the git-history task reused by the tooling suite");
}

type ToolingTask = Omit<AgentTask, "fixture"> & { readonly fixture?: typeof TOOLING_FIXTURE };

const TOOLING_TASK_DEFINITIONS: readonly ToolingTask[] = [
  {
    id: "tooling-rewrite-bulk",
    taskClass: "multi-file-refactor",
    title: "Rename legacyFee to serviceFee across every src file that mentions it",
    prompt: [
      "You are working inside a copy of the tooling fixture repository. Work only inside it.",
      "",
      "Rename the identifier `legacyFee` to `serviceFee` in every file under `src/` that mentions",
      "it, preserving behaviour exactly. After the rename no occurrence of `legacyFee` may remain",
      "under `src/`, and every file that mentioned it must use `serviceFee` instead. Do not change",
      "any other file and do not add or remove files.",
      "",
      "Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: REWRITE_LIMITS,
    verifier: {
      probe: "tooling-rewrite-bulk.test.ts",
      // Empty: the protected comparison cannot run against this fixture from the default
      // agents fixture dir, so the probe itself checks the rename, the unchanged ledger and
      // behaviour. The editable list still records the only files allowed to change.
      protectedPaths: [],
      editable: TOOLING_RENAME_FILES,
    },
    fixture: TOOLING_FIXTURE,
    front: "implementation",
    tier: "medium",
    change: { files: TOOLING_RENAME_FILES.length, netLines: 0 },
    headroom:
      "19 files mention legacyFee, more than one 8-file batch edit call; a scoped rewrite " +
      "preview+apply changes them all in 2 calls, while per-file edits need at least 3 batch " +
      "calls plus discovery reads to find every occurrence.",
  },
  {
    id: "tooling-read-large",
    taskClass: "literal",
    title: "Report exact facts from a large module, nested config and docs section",
    prompt: [
      "You are working inside a copy of the tooling fixture repository. Work only inside it.",
      "",
      "Report three exact facts:",
      "- the 1-based definition line range (start and end lines, inclusive) of the function",
      "  `computeInvoiceTotal` in `src/ledger.ts`;",
      "- the numeric value at JSON key `/service/retry/limit` in `config/service.json`;",
      "- the fact stated under the `Retry Policy` heading in `docs/operations.md` (copy its",
      "  sentence exactly).",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"computeInvoiceTotal": {"startLine": <number>, "endLine": <number>},',
      ' "retryLimit": <number>, "retryPolicyFact": "<exact sentence>"}',
      "Do not change any other file.",
      "Turn limit: 8 turns. Time limit: 4 minutes.",
    ].join("\n"),
    limits: READ_LIMITS,
    verifier: {
      probe: "tooling-read-large.test.ts",
      // Empty for the same reason as the rewrite task: the probe checks the exact answer
      // and the sentinel facts in the source files.
      protectedPaths: [],
    },
    fixture: TOOLING_FIXTURE,
    front: "exploration",
    tier: "small",
    headroom:
      "src/ledger.ts is over 150 lines, so dumping it costs tokens and turns to locate one " +
      "function; a symbol/outline read returns its line range directly, a JSON key read returns " +
      "only /service/retry/limit, and a Markdown section read returns only the Retry Policy " +
      "section.",
  },
];

export const TOOLING_TASKS: readonly AgentTask[] = [
  gitHistoryTask,
  ...(TOOLING_TASK_DEFINITIONS as unknown as readonly AgentTask[]),
];
