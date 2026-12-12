import type { AgentTask } from "../../types.ts";

/**
 * Graded tasks on real, pinned repositories (BENCHMARKS §10.2, S6).
 *
 * Every gold value below was computed from the cloned repository at the pinned commit, not from
 * memory, and the command that produced it is recorded next to it. A task whose gold was guessed
 * measures the gold (see `caller-impact` in the agents suite, where an omitted test file made twelve
 * cells measure the gold and nothing else).
 *
 * Scope of this first slice: the **exploration** front on the small tier. The other two fronts are
 * named in the feature document with what blocks them, rather than shipped as a looser check:
 * - implementation on `express` needs its own test runner (mocha and installed dependencies) inside
 *   the verifier, which the current `node --test` probe cannot do;
 * - verification needs a planted defect the workspace applies, and the workspace has no patch step
 *   yet, so a "find the bug" task would score against a defect that is not there.
 */

export const EXPRESS = {
  url: "https://github.com/expressjs/express",
  commit: "43fca52d28a422c8be48fd489cbd4f2d6152bab6",
} as const;

/** Ten turns and five minutes, the same envelope the non-code suite uses, so the tiers compare. */
const ANSWER_LIMITS = { maxTurns: 10, wallTimeMs: 300_000 } as const;

const PROTECT_ALL = ["."] as const;

/**
 * Every file under `lib/` that requires another module from `lib/`.
 *
 * Computed with, inside the clone at the pinned commit:
 *   `rg -l "require\('\./" lib/ | sort`
 * which returns exactly the three files below. The answer is a set of paths, so the probe can assert
 * it with `deepEqual`: a plausible-but-wrong list fails, and a summary in prose cannot pass.
 */
export const EXPRESS_LIB_REQUIRERS = ["lib/application.js", "lib/express.js", "lib/response.js"] as const;

export const REPO_TASKS: readonly AgentTask[] = [
  {
    id: "repo-express-lib-requires",
    taskClass: "caller-impact",
    title: "Which modules inside lib/ depend on another lib module",
    prompt: [
      "You are working inside a copy of the express repository. Work only inside it.",
      "",
      "Which files under `lib/` require another module from `lib/`? A file counts when it has a",
      "relative require of a sibling module, not when it requires a package from node_modules.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"files": ["<every matching file, repository-relative, sorted>"]}',
      "",
      "`files` lists the matching files and nothing else.",
      "Do not change any other file. Turn limit: 10 turns. Time limit: 5 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "repo-lib-requires.test.ts", protectedPaths: PROTECT_ALL },
    repo: EXPRESS,
    tier: "small",
    front: "exploration",
  },
];
