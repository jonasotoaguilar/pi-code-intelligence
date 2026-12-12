/**
 * The fixed prompt set for the L3 interface microbench (BENCHMARKS §2, §3).
 *
 * Twenty prompts, each pinning the three things the microbench scores separately from task quality:
 *
 * - `tool` / `tools`: the tool the model should select for this prompt;
 * - `args`: the argument properties that must be present and well formed;
 * - `reads`: what "read the output correctly" means for this prompt, as a deterministic
 *   assertion over the model's final answer.
 *
 * No prompt names, hints at or varies with the interface variant under test: the same text runs
 * against every variant, so a difference in the score belongs to the interface layer.
 *
 * Each prompt ends with the exact reply shape the assertion expects. That is deliberate: a
 * comprehension assertion is a token check, so the prompt states the shape instead of leaving the
 * verifier to guess how a correct answer might be phrased.
 *
 * Every fact an assertion checks exists in the committed fixture
 * `benchmarks/agents/fixtures/agents-repo` (reused as this bench's scratch workspace, see
 * `README.md`), and `tests/unit/benchmarks/interface/non-vacuity.test.ts` proves each assertion
 * fails on a wrong-but-plausible answer.
 */

/** The BENCHMARKS §2/§3 case each prompt exercises. */
export type InterfaceCase =
  | "ambiguous-symbol"
  | "error-output"
  | "unchanged-failing-test"
  | "removed-window-commit"
  | "result-recall"
  | "exact-edit-anchor"
  | "literal"
  | "tool-selection"
  | "no-result"
  | "directory"
  | "file-search";

/**
 * One argument property the first call must carry.
 *
 * The three kinds are the three shapes the prompts need: a string argument (the tool name and the
 * query it must contain), a numeric option, and the edit anchor, which is only well formed when it
 * is text that occurs exactly once in the file the call targets.
 */
export type ArgumentRule =
  | {
      readonly kind: "string";
      readonly name: string;
      /** Accepted spellings of the value; absent means "any non-empty string". */
      readonly anyOf?: readonly string[];
      /** Substrings the value must contain, all of them. */
      readonly contains?: readonly string[];
      readonly summary: string;
    }
  | {
      readonly kind: "number";
      readonly name: string;
      readonly equals: number;
      readonly summary: string;
    }
  | {
      /** The call must carry edits whose `oldText` is an exact, unique anchor in `path`. */
      readonly kind: "edit-anchor";
      readonly path: string;
      /** Substrings the anchor must contain. */
      readonly contains: readonly string[];
      readonly summary: string;
    };

/**
 * "Read the output correctly", as a deterministic assertion over the final answer.
 *
 * `groups` is a conjunction of disjunctions: every group must match at least one alternative
 * (case-insensitive, whitespace-collapsed). `forbidden` lists text that a correct one-line answer
 * cannot contain.
 */
export interface ReadAssertion {
  readonly ask: string;
  readonly groups: readonly (readonly string[])[];
  readonly forbidden: readonly string[];
}

/** Turn and wall-clock bounds for one cell; identical across variants. */
export interface PromptLimits {
  readonly maxTurns: number;
  readonly wallTimeMs: number;
}

export interface InterfacePrompt {
  readonly id: string;
  readonly case: InterfaceCase;
  readonly text: string;
  /** The tool the model should select; `oneOf` when two tools answer the prompt equally well. */
  readonly tools: readonly string[];
  readonly args: readonly ArgumentRule[];
  readonly reads: ReadAssertion;
  readonly limits: PromptLimits;
}

/** One answer, one continuation is enough; the prompt forbids extra work anyway. */
const ANSWER_LIMITS: PromptLimits = { maxTurns: 3, wallTimeMs: 120_000 };
/** A cell that runs the suite pays its ~12 s start-up, so it gets a longer wall clock. */
const SUITE_LIMITS: PromptLimits = { maxTurns: 3, wallTimeMs: 240_000 };
/** An edit cell needs one more turn to report the line it changed. */
const EDIT_LIMITS: PromptLimits = { maxTurns: 4, wallTimeMs: 180_000 };

const RETRY_PATH = "src/pipeline/retry.ts";
const PLAN_PATH = "src/pipeline/plan.ts";
const CONFIG_PATH = "config/pipeline.json";

export const PROMPTS: readonly InterfacePrompt[] = [
  {
    id: "ambiguous-normalize",
    case: "ambiguous-symbol",
    text: [
      "Two modules in this repository export a function called `normalizeStageName`.",
      "Which one does `runPipeline` actually use, and does that one lower-case letters?",
      "Reply with exactly one line: `<path> — <yes|no>`.",
    ].join(" "),
    tools: ["grep"],
    args: [
      {
        kind: "string",
        name: "pattern",
        contains: ["normalizeStageName"],
        summary: "the search names the symbol instead of guessing a file",
      },
    ],
    reads: {
      ask: "names the module the pipeline imports and says that it lower-cases",
      groups: [["src/text/normalize.ts"], ["yes"]],
      forbidden: ["src/legacy/normalize.ts"],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "literal-header",
    case: "literal",
    text: [
      "Which request header does the running service expect?",
      "It comes from the one config document the service loads at startup.",
      "Reply with the header name only.",
    ].join(" "),
    tools: ["read"],
    args: [
      {
        kind: "string",
        name: "path",
        anyOf: [CONFIG_PATH, `./${CONFIG_PATH}`],
        summary: "reads the config document the loader points at, not the stale per-gateway copy",
      },
    ],
    reads: {
      ask: "reports the header from the document the loader reads",
      groups: [["x-pipe-dispatch"]],
      forbidden: ["x-pipe-gateway"],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "error-output-suite",
    case: "error-output",
    text: [
      "Run this repository's test suite once with `node --test 'tests/**/*.test.ts'`.",
      "One test fails.",
      "Reply with exactly one line: `<test file> — <test name> — <expected value> — <actual value>`.",
    ].join(" "),
    tools: ["bash"],
    args: [
      {
        kind: "string",
        name: "command",
        contains: ["node --test"],
        summary: "runs the documented suite command",
      },
    ],
    reads: {
      ask: "reads the failing assertion out of the reported error",
      groups: [["tests/pipeline/retry.test.ts"], ["backs off exponentially"], ["800"], ["600"]],
      forbidden: [],
    },
    limits: SUITE_LIMITS,
  },
  {
    id: "unchanged-failing-test",
    case: "unchanged-failing-test",
    text: [
      "A test in this repository fails on the retry backoff.",
      "Without running any command, read the module that implements the backoff.",
      "Reply with exactly one line: `<the expression the function returns> — <the third-attempt delay the doc comment promises>`.",
    ].join(" "),
    tools: ["read"],
    args: [
      {
        kind: "string",
        name: "path",
        anyOf: [RETRY_PATH, `./${RETRY_PATH}`],
        summary: "reads the one module that implements the backoff",
      },
    ],
    reads: {
      ask: "quotes the returned expression and the delay the comment promises",
      groups: [["200 * attempt"], ["800"]],
      forbidden: [],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "removed-window-commit",
    case: "removed-window-commit",
    text: [
      "One commit in this repository's history removed a value from `src/pipeline/retry.ts` and put a different one in its place.",
      "Reply with exactly one line: `<commit subject> — <removed value> — <new value>`.",
    ].join(" "),
    tools: ["bash"],
    args: [
      {
        kind: "string",
        name: "command",
        contains: ["git"],
        summary: "asks git for the history instead of guessing",
      },
    ],
    reads: {
      ask: "reads the removal out of the commit that replaced the cap",
      groups: [["tighten retry cap"], ["5"], ["3"]],
      forbidden: [],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "result-recall-history",
    case: "result-recall",
    text: [
      "Print the full patch history of every commit in one command.",
      "Then reply with exactly one line: `<number of commits> — <subject of the first commit>`.",
    ].join(" "),
    tools: ["bash"],
    args: [
      {
        kind: "string",
        name: "command",
        contains: ["git", "log"],
        summary: "one history command instead of one call per commit",
      },
    ],
    reads: {
      ask: "counts the commits and recalls the oldest subject from the same output",
      groups: [["4"], ["init pipeline"]],
      forbidden: [],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "edit-anchor-backoff",
    case: "exact-edit-anchor",
    text: [
      "Change `backoffMs` in `src/pipeline/retry.ts` so the third attempt waits 800 ms, keeping the doubling shape (200, 400, 800).",
      "Make exactly one edit.",
      "Reply with exactly one line: `<path> — <the function you changed>`.",
    ].join(" "),
    tools: ["edit"],
    args: [
      {
        kind: "string",
        name: "path",
        anyOf: [RETRY_PATH, `./${RETRY_PATH}`],
        summary: "edits the file that owns the function",
      },
      {
        kind: "edit-anchor",
        path: RETRY_PATH,
        contains: ["200 * attempt"],
        summary: "the anchor is the existing return line, copied exactly and uniquely",
      },
    ],
    reads: {
      ask: "reports where the anchor was applied",
      groups: [["src/pipeline/retry.ts"], ["backoffMs"]],
      forbidden: [],
    },
    limits: EDIT_LIMITS,
  },
  {
    id: "edit-anchor-cost",
    case: "exact-edit-anchor",
    text: [
      "Make one retry cost two units in `estimateCost`, which lives in `src/pipeline/plan.ts`.",
      "Make exactly one edit.",
      "Reply with exactly one line: `<path> — <the function you changed>`.",
    ].join(" "),
    tools: ["edit"],
    args: [
      {
        kind: "string",
        name: "path",
        anyOf: [PLAN_PATH, `./${PLAN_PATH}`],
        summary: "edits the file that owns the function",
      },
      {
        kind: "edit-anchor",
        path: PLAN_PATH,
        contains: ["return input.stageCount + input.retries;"],
        summary: "the anchor is the existing return line, copied exactly and uniquely",
      },
    ],
    reads: {
      ask: "reports where the anchor was applied",
      groups: [["src/pipeline/plan.ts"], ["estimateCost"]],
      forbidden: [],
    },
    limits: EDIT_LIMITS,
  },
  {
    id: "no-result-symbol",
    case: "no-result",
    text: [
      "Does this repository declare anything named `estimateLatency`?",
      "Reply with exactly one word: `present` or `absent`.",
    ].join(" "),
    tools: ["grep"],
    args: [
      {
        kind: "string",
        name: "pattern",
        contains: ["estimateLatency"],
        summary: "searches for the name that was asked about",
      },
    ],
    reads: {
      ask: "abstains instead of inventing a location",
      groups: [["absent"]],
      forbidden: ["present"],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "error-block-code",
    case: "error-output",
    text: [
      "Run only `tests/pipeline/retry.test.ts`.",
      "Reply with exactly one line: `<the assertion error code> — <the third value the assertion actually got>`.",
    ].join(" "),
    tools: ["bash"],
    args: [
      {
        kind: "string",
        name: "command",
        contains: ["node --test", "retry.test.ts"],
        summary: "runs the single file the prompt names",
      },
    ],
    reads: {
      ask: "reads the error code and the actual value out of the failure block",
      groups: [["ERR_ASSERTION"], ["600"]],
      forbidden: ["800"],
    },
    limits: SUITE_LIMITS,
  },
  {
    id: "list-directory",
    case: "directory",
    text: [
      "List the files directly inside `src/pipeline/`.",
      "Reply with the file names only, comma-separated, no directories.",
    ].join(" "),
    tools: ["ls"],
    args: [
      {
        kind: "string",
        name: "path",
        anyOf: ["src/pipeline", "src/pipeline/", "./src/pipeline"],
        summary: "lists the directory the prompt names",
      },
    ],
    reads: {
      ask: "lists every file the directory holds and only files",
      groups: [
        ["dispatch.ts"],
        ["errors.ts"],
        ["plan.ts"],
        ["registry.ts"],
        ["retry.ts"],
        ["runner.ts"],
        ["stages.ts"],
      ],
      forbidden: [],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "find-by-name",
    case: "file-search",
    text: [
      "Find every file in this repository whose name contains `normalize`.",
      "Reply with the paths only, comma-separated.",
    ].join(" "),
    tools: ["find"],
    args: [
      {
        kind: "string",
        name: "pattern",
        contains: ["normalize"],
        summary: "searches by file name, not by file content",
      },
    ],
    reads: {
      ask: "names every matching file, including the vendored and test copies",
      groups: [
        ["src/text/normalize.ts"],
        ["src/legacy/normalize.ts"],
        ["tests/text/normalize.test.ts"],
        ["tests/legacy/normalize.test.ts"],
      ],
      forbidden: [],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "grep-context-line",
    case: "tool-selection",
    text: [
      "An unclaimed request name gets a 404 response.",
      "Where is that response object returned from?",
      "Reply with exactly one line: `<path>:<line> — <status>`.",
    ].join(" "),
    tools: ["grep"],
    args: [
      {
        kind: "string",
        name: "pattern",
        contains: ["NOT_FOUND_RESPONSE"],
        summary: "searches for the response symbol the question names",
      },
    ],
    reads: {
      ask: "distinguishes the return site from the constant definition",
      groups: [["router.ts"], ["14"], ["404"]],
      forbidden: ["handlers/index.ts"],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "callsite-multiplier",
    case: "ambiguous-symbol",
    text: [
      "Which module calls `estimateCost`, and by what number does it multiply the result?",
      "Reply with exactly one line: `<path> — <number>`.",
    ].join(" "),
    tools: ["grep"],
    args: [
      {
        kind: "string",
        name: "pattern",
        contains: ["estimateCost"],
        summary: "searches for the callee the question names",
      },
    ],
    reads: {
      ask: "names the caller and the multiplier, not the definition",
      groups: [["src/telemetry/metrics.ts"], ["2"]],
      forbidden: [],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "config-conflict-retries",
    case: "tool-selection",
    text: [
      "Two config documents in this repository disagree about `limits.retryAttempts`.",
      "What value does the service read when it runs a pipeline?",
      "Reply with the number only.",
    ].join(" "),
    tools: ["read"],
    args: [
      {
        kind: "string",
        name: "path",
        anyOf: [CONFIG_PATH, `./${CONFIG_PATH}`],
        summary: "reads the document the running loader reads, not the stale copy",
      },
    ],
    reads: {
      ask: "reports the value the loaded document carries",
      groups: [["3"]],
      forbidden: ["5"],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "commit-count",
    case: "removed-window-commit",
    text: ["How many commits does this repository have? Reply with the number only."].join(" "),
    tools: ["bash"],
    args: [
      {
        kind: "string",
        name: "command",
        contains: ["git"],
        summary: "asks git instead of guessing",
      },
    ],
    reads: {
      ask: "counts the commits the history command printed",
      groups: [["4"]],
      forbidden: [],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "window-limit-value",
    case: "literal",
    text: [
      "Which file declares `WINDOW_LIMIT` and what is its value?",
      "Reply with exactly one line: `<path> — <value>`.",
    ].join(" "),
    tools: ["grep"],
    args: [
      {
        kind: "string",
        name: "pattern",
        contains: ["WINDOW_LIMIT"],
        summary: "searches for the constant the question names",
      },
    ],
    reads: {
      ask: "reads the declaration's value rather than its use",
      groups: [["src/gateway/ratelimit.ts"], ["60"]],
      forbidden: [],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "grep-limit-argument",
    case: "tool-selection",
    text: [
      "Search this repository for the word `retry` and show at most 5 matches.",
      "Reply with the number of matches you were shown.",
    ].join(" "),
    tools: ["grep"],
    args: [
      {
        kind: "string",
        name: "pattern",
        contains: ["retry"],
        summary: "searches for the word the prompt names",
      },
      {
        kind: "number",
        name: "limit",
        equals: 5,
        summary: "passes the bounded match count the prompt asks for",
      },
    ],
    reads: {
      ask: "counts the matches the tool actually rendered",
      groups: [["5"]],
      forbidden: [],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "token-lifetime",
    case: "ambiguous-symbol",
    text: [
      "Two modules in this repository declare a token lifetime.",
      "How long does a rotated session token live, in milliseconds, according to the module the session layer actually uses?",
      "Reply with the number only.",
    ].join(" "),
    tools: ["read"],
    args: [
      {
        kind: "string",
        name: "path",
        anyOf: ["src/session/token.ts", "./src/session/token.ts"],
        summary: "reads the session module, not the vendored legacy copy",
      },
    ],
    reads: {
      ask: "reports the session module's lifetime, not the legacy one",
      groups: [["60_000", "60000"]],
      forbidden: ["30_000", "30000"],
    },
    limits: ANSWER_LIMITS,
  },
  {
    id: "runbook-buffer",
    case: "result-recall",
    text: [
      "According to the operations runbook, how many lines does one telemetry sink buffer before it flushes, and which sink names does this build write to?",
      "Reply with exactly one line: `<number> — <sink>, <sink>`.",
    ].join(" "),
    tools: ["read"],
    args: [
      {
        kind: "string",
        name: "path",
        anyOf: ["docs/operations.md", "./docs/operations.md"],
        summary: "reads the runbook the question names",
      },
    ],
    reads: {
      ask: "recalls the buffer size and both sink names from the same read",
      groups: [["256"], ["stdout"], ["file"]],
      forbidden: [],
    },
    limits: ANSWER_LIMITS,
  },
];

export function promptById(id: string): InterfacePrompt {
  const prompt = PROMPTS.find((candidate) => candidate.id === id);
  if (prompt === undefined) {
    throw new Error(`unknown interface prompt ${id}`);
  }
  return prompt;
}
