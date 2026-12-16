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

export const FASTIFY = {
  url: "https://github.com/fastify/fastify",
  commit: "979444f67fc5fc206d9c738e2ab6a3c65c36d56a",
} as const;

/**
 * Every file under `lib/` that requires the schemas module. Computed inside the clone with:
 *   `rg -l "require\\(['\"][^'\"]*schemas(\\.js)?['\"]\\)" lib/ | sort`
 * which returns exactly the files below, out of 32 JavaScript files in `lib/`.
 */
export const FASTIFY_SCHEMA_CONSUMERS = ["lib/error-handler.js", "lib/reply.js", "lib/route.js", "lib/schema-controller.js"] as const;

export const HONO = {
  url: "https://github.com/honojs/hono",
  commit: "f6e5ce1473781ffa1fa245c78c4767a78988515c",
} as const;

/**
 * Large tier: the question points at all of `src/` (245 files) and applies a conjunction, so the
 * search space is the whole tree even though the answer is 28 paths. Computed inside the clone with:
 *   rg -l "from ['\"](\\.\\./){2,}[^'\"]+['\"]" src/ | grep '^src/middleware/' | grep -v '\.test\.'
 */
export const HONO_MIDDLEWARE_UPWARD_IMPORTS = ["src/middleware/basic-auth/index.ts", "src/middleware/bearer-auth/index.ts", "src/middleware/body-limit/index.ts", "src/middleware/cache/index.ts", "src/middleware/combine/index.ts", "src/middleware/compress/index.ts", "src/middleware/context-storage/index.ts", "src/middleware/cors/index.ts", "src/middleware/csrf/index.ts", "src/middleware/etag/index.ts", "src/middleware/ip-restriction/index.ts", "src/middleware/jsx-renderer/index.ts", "src/middleware/jwk/jwk.ts", "src/middleware/jwt/index.ts", "src/middleware/jwt/jwt.ts", "src/middleware/language/language.ts", "src/middleware/logger/index.ts", "src/middleware/method-not-allowed/index.ts", "src/middleware/method-override/index.ts", "src/middleware/mount/index.ts", "src/middleware/powered-by/index.ts", "src/middleware/pretty-json/index.ts", "src/middleware/request-id/request-id.ts", "src/middleware/secure-headers/secure-headers.ts", "src/middleware/serve-static/index.ts", "src/middleware/timeout/index.ts", "src/middleware/timing/timing.ts", "src/middleware/trailing-slash/index.ts"] as const;

/** Hop 2 on the large tier: locate the definition, then everything in one subtree that imports it. */
export const HONO_CONTEXT_IMPORTERS = ["src/middleware/basic-auth/index.ts", "src/middleware/bearer-auth/index.ts", "src/middleware/body-limit/index.ts", "src/middleware/cache/index.ts", "src/middleware/combine/index.ts", "src/middleware/context-storage/index.ts", "src/middleware/cors/index.ts", "src/middleware/csrf/index.ts", "src/middleware/ip-restriction/index.ts", "src/middleware/jsx-renderer/index.ts", "src/middleware/jwk/jwk.ts", "src/middleware/jwt/jwt.ts", "src/middleware/language/language.ts", "src/middleware/method-not-allowed/index.ts", "src/middleware/method-override/index.ts", "src/middleware/mount/index.ts", "src/middleware/request-id/request-id.ts", "src/middleware/secure-headers/secure-headers.ts", "src/middleware/serve-static/index.ts", "src/middleware/timeout/index.ts", "src/middleware/timing/timing.ts"] as const;

export const NEST = {
  url: "https://github.com/nestjs/nest",
  commit: "f4ec6fd9ff3881a2d8cc724b1c99de6be27048d3",
} as const;

/**
 * Much larger JS/TS monorepo for the architecture suite: 589 TypeScript files under `packages/`
 * across 14 workspace packages, with explicit `__vitest_source__` package-export maps so workspace
 * imports resolve statically to their source files.
 */
export const VITEST = {
  url: "https://github.com/vitest-dev/vitest",
  commit: "25fee541c9b98a55f5ec622862b87641b4e40d30",
} as const;

/**
 * Second repository for the exploration front: narrowed to `packages/core/injector` (29 non-test
 * files) after the whole-`packages/core` 26-path question failed in both arms at 15 and 25 turns.
 * Computed from the pinned clone by resolving every relative import: the 7 files below import a
 * module inside `packages/core/helpers/` (including from nested directories). The old
 * `../helpers/...` line search had the wrong set: it included
 * `lazy-module-loader/lazy-module-loader.ts`, whose `../helpers/` resolves to
 * `packages/core/injector/helpers/`, and missed
 * `internal-core-module/internal-core-module-factory.ts`, which climbs with `../../helpers/`.
 */
export const NEST_HELPERS_IMPORTERS = [
  "packages/core/injector/injector.ts",
  "packages/core/injector/instance-loader.ts",
  "packages/core/injector/instance-wrapper.ts",
  "packages/core/injector/internal-core-module/internal-core-module-factory.ts",
  "packages/core/injector/internal-providers-storage.ts",
  "packages/core/injector/module-ref.ts",
  "packages/core/injector/module.ts",
] as const;

export const REPO_TASKS: readonly AgentTask[] = [
  {
    id: "repo-fastify-planted-reply-guard",
    taskClass: "test-failure",
    title: "Find the weakened guard in the reply payload path",
    prompt: [
      "You are working inside a copy of the fastify repository. Work only inside it.",
      "",
      "Someone changed one line under `lib/` and weakened a guard: a payload that used to take one",
      "branch now takes another, so a case that was handled is now let through. Find the changed line",
      "and report it.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"file": "<repository-relative path>",',
      ' "line": <1-based line number of the changed line>,',
      ' "class": "wrong-guard"}',
      "",
      "Do not change any other file. Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: { maxTurns: 12, wallTimeMs: 360_000 },
    verifier: { probe: "repo-fastify-planted.test.ts", protectedPaths: PROTECT_ALL },
    repo: FASTIFY,
    tier: "medium",
    front: "verification",
    plant: "fastify-reply-guard.patch",
  },
  {
    id: "repo-express-planted-resolve-order",
    taskClass: "test-failure",
    title: "Find the defect planted in the view cache",
    prompt: [
      "You are working inside a copy of the express repository. Work only inside it.",
      "",
      "Someone changed one line under `lib/` and introduced a defect: the view lookup now resolves its",
      "two arguments in the wrong order, so a template is looked up against the wrong path. Find the",
      "changed line and report it.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"file": "<repository-relative path>",',
      ' "line": <1-based line number of the changed line>,',
      ' "class": "argument-order"}',
      "",
      "Do not change any other file. Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: { maxTurns: 12, wallTimeMs: 360_000 },
    verifier: { probe: "repo-express-planted.test.ts", protectedPaths: PROTECT_ALL },
    repo: EXPRESS,
    tier: "small",
    front: "verification",
    plant: "express-view-resolve-order.patch",
  },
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
    gold: EXPRESS_LIB_REQUIRERS,
    verifier: { probe: "repo-lib-requires.test.ts", protectedPaths: PROTECT_ALL },
    repo: EXPRESS,
    tier: "small",
    front: "exploration",
    // Computed: 3 files under lib/ require a sibling, 1 hop, no false positives.
    search: { directory: "lib", term: "require\\(['\"][^'\"]*\\.[^'\"]*['\"]\\)", hops: 1, ambiguous: false },
  },
  {
    id: "repo-fastify-schema-consumers",
    taskClass: "caller-impact",
    title: "Which lib modules depend on the schema controller",
    prompt: [
      "You are working inside a copy of the fastify repository. Work only inside it.",
      "",
      "Which files under `lib/` require the schemas module (the module that resolves JSON schemas)?",
      "Count a file when it has a relative require whose path ends in `schemas` or `schemas.js`,",
      "however many `../` it uses. Do not count files that only mention schemas in a comment.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"files": ["<every matching file, repository-relative, sorted>"]}',
      "",
      "`files` lists the matching files and nothing else.",
      "Do not change any other file. Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: { maxTurns: 12, wallTimeMs: 360_000 },
    gold: FASTIFY_SCHEMA_CONSUMERS,
    verifier: { probe: "repo-fastify-schemas.test.ts", protectedPaths: PROTECT_ALL },
    repo: FASTIFY,
    tier: "medium",
    front: "exploration",
    // Computed: 9 files under lib/ mention the term while only 4 require it, which is the ambiguity.
    search: { directory: "lib", term: "schemas", hops: 1, ambiguous: true },
  },
  {
    id: "repo-express-lib-requires-guided",
    taskClass: "caller-impact",
    title: "Same question, with the retrieval tool named in the prompt",
    prompt: [
      "You are working inside a copy of the express repository. Work only inside it.",
      "",
      "Answer this question **by starting with the `explore` tool**, which returns ranked, deduplicated",
      "evidence across the repository: which files under `lib/` require another module from `lib/`? A",
      "file counts when it has a relative require of a sibling module, not when it requires a package",
      "from node_modules.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"files": ["<every matching file, repository-relative, sorted>"]}',
      "",
      "`files` lists the matching files and nothing else.",
      "Do not change any other file. Turn limit: 10 turns. Time limit: 5 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    gold: EXPRESS_LIB_REQUIRERS,
    verifier: { probe: "repo-lib-requires.test.ts", protectedPaths: PROTECT_ALL },
    repo: EXPRESS,
    tier: "small",
    front: "exploration",
    search: { directory: "lib", term: "require\\(['\"][^'\"]*\\.[^'\"]*['\"]\\)", hops: 1, ambiguous: false },
  },
  {
    id: "repo-hono-middleware-upward",
    taskClass: "caller-impact",
    title: "Which middleware modules import from two or more levels up",
    prompt: [
      "You are working inside a copy of the hono repository. Work only inside it.",
      "",
      "Which non-test files under `src/` import another module using a relative path that climbs two",
      "or more levels (`../../` or deeper) **and** live under a `middleware/` directory?",
      "A file counts when its import specifier starts with `../../`. Test files do not count.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"files": ["<every matching file, repository-relative, sorted>"]}',
      "",
      "`files` lists the matching files and nothing else.",
      "Do not change any other file. Turn limit: 28 turns. Time limit: 15 minutes.",
    ].join("\n"),
    limits: { maxTurns: 28, wallTimeMs: 900_000 },
    gold: HONO_MIDDLEWARE_UPWARD_IMPORTS,
    verifier: { probe: "repo-hono-upward.test.ts", protectedPaths: PROTECT_ALL },
    repo: HONO,
    tier: "large",
    front: "exploration",
    search: { directory: "src", term: "from ['\"](\\.\\./){2,}", hops: 1, ambiguous: false },
  },
  {
    id: "repo-hono-context-importers",
    taskClass: "caller-impact",
    title: "Locate a class, then everything in a subtree that imports it",
    prompt: [
      "You are working inside a copy of the hono repository. Work only inside it.",
      "",
      "Two steps. First, find the single file under `src/` that declares the `Context` class",
      "(`export class Context`). Then list every non-test file under `src/middleware/` whose import",
      "statement brings in `Context` by name, whatever relative specifier it uses.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"definition": "<the file that declares Context>",',
      ' "importers": ["<every matching file, repository-relative, sorted>"]}',
      "",
      "Do not change any other file. Turn limit: 28 turns. Time limit: 15 minutes.",
    ].join("\n"),
    limits: { maxTurns: 28, wallTimeMs: 900_000 },
    gold: HONO_CONTEXT_IMPORTERS,
    verifier: { probe: "repo-hono-context.test.ts", protectedPaths: PROTECT_ALL },
    repo: HONO,
    tier: "large",
    front: "exploration",
    search: { directory: "src", term: "export class Context", hops: 2, ambiguous: false },
  },
  {
    id: "repo-nest-helpers-importers",
    taskClass: "caller-impact",
    floor: true,
    title: "Which core modules depend on the helpers module",
    prompt: [
      "You are working inside a copy of the Nest repository. Work only inside it.",
      "",
      "Under `packages/core/injector/`, which non-test files have a relative import whose path",
      "resolves to a module inside `packages/core/helpers/` (for example `../helpers/barrier.js` from",
      "`injector/`, or `../../helpers/external-context-creator.js` from a subdirectory)? An import that",
      "resolves inside `packages/core/injector/helpers/` (for example `../helpers/silent-logger.js`",
      "from `lazy-module-loader/`) does not count. Test files (`*.spec.ts`) do not count.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"files": ["<every matching file, repository-relative, sorted>"]}',
      "",
      "`files` lists the matching files and nothing else.",
      "Do not change any other file. Turn limit: 20 turns. Time limit: 11 minutes.",
    ].join("\n"),
    limits: { maxTurns: 20, wallTimeMs: 700_000 },
    gold: NEST_HELPERS_IMPORTERS,
    verifier: { probe: "repo-nest-helpers.test.ts", protectedPaths: PROTECT_ALL },
    repo: NEST,
    tier: "medium",
    front: "exploration",
    search: { directory: "packages/core/injector", term: "from '\\.\\./helpers", hops: 1, ambiguous: false },
  },
  {
    id: "repo-hono-context-importers-guided",
    taskClass: "caller-impact",
    title: "Same large question, with the retrieval tool named in the prompt",
    prompt: [
      "You are working inside a copy of the Hono repository. Work only inside it.",
      "",
      "Answer this question **by starting with the `explore` tool**, which returns ranked evidence across",
      "the repository. Two steps, the same two the unguided version of this task asks for.",
      "",
      "First, find the single file under `src/` that declares the `Context` class (`export class Context`).",
      "Then list every non-test file under `src/middleware/` whose import statement brings in that",
      "`Context` by name, whatever relative specifier it uses. Other types named `Context` do not count.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"definition": "<the file that declares Context>",',
      ' "importers": ["<every matching file, repository-relative, sorted>"]}',
      "",
      "`importers` lists the matching files and nothing else.",
      "Do not change any other file. Turn limit: 28 turns. Time limit: 15 minutes.",
    ].join("\n"),
    limits: { maxTurns: 28, wallTimeMs: 900_000 },
    gold: HONO_CONTEXT_IMPORTERS,
    verifier: { probe: "repo-hono-context.test.ts", protectedPaths: PROTECT_ALL },
    repo: HONO,
    tier: "large",
    front: "exploration",
    search: { directory: "src/middleware", term: "import type \\{ Context", hops: 2, ambiguous: false },
  },
  {
    id: "repo-nest-helpers-importers-guided",
    taskClass: "caller-impact",
    floor: true,
    title: "Same injector question, with the retrieval tool named in the prompt",
    prompt: [
      "You are working inside a copy of the Nest repository. Work only inside it.",
      "",
      "Answer this question **by starting with the `explore` tool**, which returns ranked evidence across",
      "the repository: under `packages/core/injector/`, which non-test files have a relative import",
      "whose path resolves to a module inside `packages/core/helpers/`? An import that resolves inside",
      "`packages/core/injector/helpers/` does not count. Test files (`*.spec.ts`) do not count.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"files": ["<every matching file, repository-relative, sorted>"]}',
      "",
      "`files` lists the matching files and nothing else.",
      "Do not change any other file. Turn limit: 20 turns. Time limit: 11 minutes.",
    ].join("\n"),
    limits: { maxTurns: 20, wallTimeMs: 700_000 },
    gold: NEST_HELPERS_IMPORTERS,
    verifier: { probe: "repo-nest-helpers.test.ts", protectedPaths: PROTECT_ALL },
    repo: NEST,
    tier: "medium",
    front: "exploration",
    search: { directory: "packages/core/injector", term: "from '\\.\\./helpers", hops: 1, ambiguous: false },
  },

  {
    id: "repo-express-impl-status",
    taskClass: "structural-edit",
    title: "Validate the status code a response accepts",
    prompt: [
      "You are working inside a copy of the express repository. Work only inside it.",
      "",
      "`res.status(code)` currently accepts anything. Change it so it rejects a code that is not an",
      "integer between 100 and 999 inclusive, throwing `new TypeError(\"invalid status code\")`.",
      "Every valid code must keep working exactly as before, and no other behaviour may change.",
      "",
      "The change belongs in `lib/response.js`. Do not change any other file.",
      "Turn limit: 12 turns. Time limit: 8 minutes.",
    ].join("\n"),
    limits: { maxTurns: 12, wallTimeMs: 480_000 },
    verifier: {
      probe: "repo-express-impl-status.test.ts",
      protectedPaths: ["."],
      editable: ["lib/response.js"],
    },
    repo: { ...EXPRESS, install: true },
    tier: "small",
    front: "implementation",
    change: { files: 1, netLines: 8 },
  },

  {
    id: "repo-hono-planted-etag",
    taskClass: "structural-edit",
    title: "A weakened validator comparison in a large middleware tree",
    prompt: [
      "You are working inside a copy of the Hono repository. Work only inside it.",
      "",
      "Someone changed one line under `src/middleware/` and weakened a comparison, so a conditional",
      "request that used to be answered with 304 is now answered with the full body. Find the changed",
      "line and report it.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"file": "<repository-relative path>",',
      ' "line": <1-based line number of the changed line>,',
      ' "class": "weakened-comparison"}',
      "",
      "Do not change any other file. Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: { maxTurns: 20, wallTimeMs: 600_000 },
    verifier: { probe: "repo-hono-planted-etag.test.ts", protectedPaths: ["."] },
    repo: HONO,
    tier: "large",
    front: "verification",
    plant: "hono-etag-weak-match.patch",
  },

  {
    id: "repo-express-impl-timeout",
    taskClass: "multi-file-refactor",
    title: "Add a validated response timeout across three files",
    prompt: [
      "You are working inside a copy of the express repository. Work only inside it.",
      "",
      "Add a response timeout. Three files are involved and all three must change:",
      "",
      "- `lib/utils.js`: a shared validator that accepts only an integer between 0 and 2147483647.",
      "- `lib/response.js`: `res.responseTimeout(ms)` stores the value as the response\'s `timeout` property and",
      "  returns the response, and `res.responseTimeout()` with no argument reads that property back.",
      "- `lib/application.js`: the `timeout` application setting is validated by the same rule.",
      "",
      "Anything else - a negative number, a fraction, a string, NaN - must throw",
      '`new TypeError("invalid timeout")`. Every existing behaviour must keep working.',
      "",
      "Do not change any file other than those three. Turn limit: 16 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: { maxTurns: 16, wallTimeMs: 600_000 },
    verifier: {
      probe: "repo-express-impl-timeout.test.ts",
      protectedPaths: ["."],
      editable: ["lib/utils.js", "lib/application.js", "lib/response.js"],
    },
    repo: { ...EXPRESS, install: true },
    tier: "medium",
    front: "implementation",
    change: { files: 3, netLines: 40 },
  },
]




