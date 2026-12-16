import type { AgentTask, TaskLimits } from "../../types.ts";
import { FASTIFY, HONO, NEST, VITEST } from "../repos/tasks.ts";

/**
 * Architecture discovery tasks on the already pinned repository clones (S6, S7).
 *
 * Every question asks for a relation a single `grep` plus one `read` cannot produce: a chain that
 * crosses three files through callback names, a partition decided by resolving imports across a
 * package barrel, a caller set that includes re-exported names and excludes type-only decoys, and a
 * complete set decided by resolving re-export specifiers to the sibling that declares the factory.
 *
 * Each answer is a literal in a committed `node --test` probe under `corpus/probes`; the reference
 * answers under `gold/answers` repeat the same literals for the non-vacuity tests. The gold was
 * derived from the cached clones at the pinned commits, and `tests/unit/benchmarks/agents/arch-corpus.test.ts`
 * re-derives it from those clones when the cache is warm. The Vitest clone is required at
 * `~/.cache/pi-code-intelligence/bench-repos/github.com-vitest-dev-vitest` and its commit; when the
 * cache entry is absent the re-derivation test skips with that explicit reason while the committed
 * probes still pin the literal gold.
 */

const FLOW_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };
const IMPACT_LIMITS: TaskLimits = { maxTurns: 24, wallTimeMs: 720_000 };
const CALLERS_LIMITS: TaskLimits = { maxTurns: 24, wallTimeMs: 720_000 };
const COMPLETE_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };
const COMPOSITE_LIMITS: TaskLimits = { maxTurns: 28, wallTimeMs: 840_000 };

const PROTECT_ALL = ["."] as const;

/**
 * Fastify request path from a routed request to the response send, with no hooks registered.
 *
 * Derived from the pinned `fastify/fastify` clone: the function declaration lines in
 * `lib/route.js`, `lib/handle-request.js` and `lib/reply.js`, plus the call edges between them
 * (`routeHandler` -> `runPreParsing` -> `handleRequest` -> `handler` -> `preValidationCallback` ->
 * `validationCompleted` -> `preHandlerCallback` -> `preHandlerCallbackInner` -> `Reply.prototype.send`).
 */
export const FASTIFY_REQUEST_FLOW = [
  "lib/route.js:468:routeHandler",
  "lib/route.js:696:runPreParsing",
  "lib/handle-request.js:24:handleRequest",
  "lib/handle-request.js:89:handler",
  "lib/handle-request.js:106:preValidationCallback",
  "lib/handle-request.js:126:validationCompleted",
  "lib/handle-request.js:149:preHandlerCallback",
  "lib/handle-request.js:171:preHandlerCallbackInner",
  "lib/reply.js:157:Reply.prototype.send",
] as const;

/**
 * Nest helpers barrel partition: files importing `ContextIdFactory` or `HttpAdapterHost` through the
 * public `@nestjs/core` barrel versus directly from the declaration module.
 *
 * Derived from static import resolution over every non-test file under `packages/` in the pinned
 * `nestjs/nest` clone: `@nestjs/core` resolves through `packages/core/package.json` to
 * `packages/core/index.ts`, which re-exports `./helpers/index.js`; relative imports resolve straight
 * to `packages/core/helpers/context-id-factory.ts` or `http-adapter-host.ts`.
 */
export const NEST_HELPERS_AFFECTED = [
  "packages/microservices/listeners-controller.ts",
  "packages/platform-fastify/multipart/multipart/multipart-interceptor.factory.ts",
  "packages/websockets/web-sockets-controller.ts",
] as const;

export const NEST_HELPERS_UNAFFECTED = [
  "packages/core/exceptions/base-exception-filter.ts",
  "packages/core/injector/internal-core-module/internal-core-module-factory.ts",
  "packages/core/injector/internal-providers-storage.ts",
  "packages/core/inspector/serialized-graph.ts",
  "packages/core/middleware/middleware-module.ts",
  "packages/core/router/router-explorer.ts",
] as const;

/**
 * Every non-test file under `packages/` in the pinned `nestjs/nest` clone that constructs
 * `new ExecutionContextHost(...)`, whether it imports the class directly or through the
 * `@nestjs/core/internal` re-export.
 */
export const NEST_EXECUTION_CONTEXT_HOST_CALLERS = [
  "packages/core/guards/guards-consumer.ts",
  "packages/core/helpers/context-utils.ts",
  "packages/core/helpers/external-proxy.ts",
  "packages/core/interceptors/interceptors-consumer.ts",
  "packages/core/middleware/middleware-module.ts",
  "packages/core/router/router-explorer.ts",
  "packages/core/router/router-proxy.ts",
  "packages/microservices/context/rpc-proxy.ts",
  "packages/microservices/listeners-controller.ts",
  "packages/websockets/context/ws-proxy.ts",
  "packages/websockets/web-sockets-controller.ts",
] as const;

/**
 * Built-in Hono middleware directories whose `index.ts` re-exports a middleware factory from a
 * sibling implementation module in the same directory, derived from the pinned `honojs/hono` clone.
 * `compress` re-exports a constant from `utils/` and `etag`/`serve-static` import siblings without
 * re-exporting a factory, so none of those count.
 */
export const HONO_SPLIT_MIDDLEWARE = [
  "src/middleware/jwk",
  "src/middleware/jwt",
  "src/middleware/language",
  "src/middleware/request-id",
  "src/middleware/secure-headers",
  "src/middleware/timing",
] as const;


/**
 * Public-API to shared-helper chain on the pinned `vitest-dev/vitest` clone.
 *
 * The public `startVitest` API (exported by `vitest/node`) lives in `cli-api.ts`, delegates to
 * `prepareVitest` in the same file, which calls `createVitest`; that factory calls `resolveConfig`,
 * which imports and calls `deepMerge` from the `@vitest/utils/helpers` workspace export. The package
 * export map (`__vitest_source__` in `packages/utils/package.json`) resolves that specifier to
 * `packages/utils/src/helpers.ts`. Overloaded functions use their final implementation declaration;
 * the four call edges are `startVitest` -> `prepareVitest` -> `createVitest` -> `resolveConfig` ->
 * `deepMerge`.
 */
export const VITEST_FLOW = [
  "packages/vitest/src/node/cli/cli-api.ts:104:startVitest",
  "packages/vitest/src/node/cli/cli-api.ts:230:prepareVitest",
  "packages/vitest/src/node/create.ts:25:createVitest",
  "packages/vitest/src/node/config/resolveConfig.ts:1212:resolveConfig",
  "packages/utils/src/helpers.ts:364:deepMerge",
] as const;

/**
 * Non-test files under `packages/` on the pinned `vitest-dev/vitest` clone that import the
 * `stringify` binding declared in `packages/utils/src/display.ts` — directly, through a relative
 * import, or through a re-export chain (`vitest/internal/browser` maps to
 * `packages/vitest/src/public/browser.ts`, which re-exports `@vitest/utils/display`; the expect
 * matcher utils re-export it locally) — and call that binding in the same file.
 *
 * Excluded: files that only re-export it (`packages/vitest/src/public/browser.ts`), import it as a
 * type (`packages/expect/src/types.ts`), or import a different `stringify` from `flatted`.
 */
export const VITEST_STRINGIFY_CALLERS = [
  "packages/browser/src/client/tester/context.ts",
  "packages/expect/src/jest-asymmetric-matchers.ts",
  "packages/expect/src/jest-expect.ts",
  "packages/expect/src/jest-extend.ts",
  "packages/expect/src/jest-matcher-utils.ts",
  "packages/utils/src/diff/index.ts",
  "packages/vitest/src/integrations/mock/when.ts",
] as const;

/**
 * Composite gold for `arch-vitest-stringify-relations`: the defining declaration of `stringify`,
 * its callers across workspace packages (reusing the caller gold above), the ordered flow from the
 * public `processError` re-export through the diff helpers to `stringify`, and the display-module
 * test consumers under `test/unit/test/`.
 */
export const VITEST_STRINGIFY_DEFINITION = "packages/utils/src/display.ts:31:stringify" as const;

export const VITEST_STRINGIFY_FLOW = [
  "packages/utils/src/error.ts:9:processError",
  "packages/utils/src/diff/index.ts:267:printDiffOrStringify",
  "packages/utils/src/diff/index.ts:485:printReceived",
  "packages/utils/src/display.ts:31:stringify",
] as const;

export const VITEST_STRINGIFY_TESTS = [
  "test/unit/test/pretty-format.test.ts",
  "test/unit/test/utils-display.spec.ts",
] as const;

/**
 * Composite gold for `arch-nest-execution-context-relations`: the class declaration, its non-test
 * constructor callers (reusing the caller gold above), the non-test importers partitioned by
 * whether the specifier resolves through the `@nestjs/core/internal` re-export or directly to the
 * declaring module, and every `*.spec.ts` consumer under `packages/`.
 */
export const NEST_EXECUTION_CONTEXT_DEFINITION =
  "packages/core/helpers/execution-context-host.ts:9:ExecutionContextHost" as const;

export const NEST_EXECUTION_CONTEXT_VIA_REEXPORT_IMPORTERS = [
  "packages/microservices/context/rpc-context-creator.ts",
  "packages/microservices/context/rpc-proxy.ts",
  "packages/microservices/listeners-controller.ts",
  "packages/websockets/context/ws-context-creator.ts",
  "packages/websockets/context/ws-proxy.ts",
  "packages/websockets/web-sockets-controller.ts",
] as const;

export const NEST_EXECUTION_CONTEXT_DIRECT_IMPORTERS = [
  "packages/core/guards/guards-consumer.ts",
  "packages/core/helpers/context-utils.ts",
  "packages/core/helpers/external-proxy.ts",
  "packages/core/interceptors/interceptors-consumer.ts",
  "packages/core/middleware/middleware-module.ts",
  "packages/core/router/router-execution-context.ts",
  "packages/core/router/router-explorer.ts",
  "packages/core/router/router-proxy.ts",
] as const;

export const NEST_EXECUTION_CONTEXT_TEST_CONSUMERS = [
  "packages/core/test/exceptions/exceptions-handler.spec.ts",
  "packages/core/test/helpers/context-utils.spec.ts",
  "packages/core/test/helpers/execution-context-host.spec.ts",
  "packages/core/test/router/router-explorer.spec.ts",
  "packages/core/test/router/router-proxy.spec.ts",
  "packages/microservices/test/context/rpc-context-creator.spec.ts",
  "packages/microservices/test/listeners-controller.spec.ts",
  "packages/platform-express/test/multer/interceptors/any-files.interceptor.spec.ts",
  "packages/platform-express/test/multer/interceptors/file-fields.interceptor.spec.ts",
  "packages/platform-express/test/multer/interceptors/file.interceptor.spec.ts",
  "packages/platform-express/test/multer/interceptors/files.interceptor.spec.ts",
  "packages/platform-express/test/multer/interceptors/no-files.interceptor.spec.ts",
  "packages/platform-node/test/multer/interceptors/any-files.interceptor.spec.ts",
  "packages/platform-node/test/multer/interceptors/file-fields.interceptor.spec.ts",
  "packages/platform-node/test/multer/interceptors/file.interceptor.spec.ts",
  "packages/platform-node/test/multer/interceptors/files.interceptor.spec.ts",
  "packages/platform-node/test/multer/interceptors/no-files.interceptor.spec.ts",
  "packages/websockets/test/context/ws-context-creator.spec.ts",
  "packages/websockets/test/exceptions/ws-exceptions-handler.spec.ts",
] as const;

export const ARCH_TASKS: readonly AgentTask[] = [
  {
    id: "arch-fastify-request-flow",
    taskClass: "caller-impact",
    title: "Trace how a matched fastify route reaches the response send",
    prompt: [
      "You are working inside a copy of the fastify repository. Work only inside it.",
      "",
      "Trace how a request that matches a registered route reaches its user handler and then the",
      "response send, with no hooks registered and no diagnostics subscribers. Starting at",
      "`routeHandler` in `lib/route.js`, follow the calls through `runPreParsing`,`handleRequest`",
      "and the callback chain in `lib/handle-request.js`, ending at `Reply.prototype.send` in",
      "`lib/reply.js`.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"flow": ["<file>:<1-based line>:<function>", "... in call order ..."]}',
      "",
      "Each entry is a repository-relative file, the 1-based line where that function is declared,",
      "and the function name (`Reply.prototype.send` for the response method). Include every step",
      "in the chain and nothing else.",
      "Do not change any other file. Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: FLOW_LIMITS,
    verifier: { probe: "arch-fastify-request-flow.test.ts", protectedPaths: PROTECT_ALL },
    repo: FASTIFY,
    tier: "large",
    front: "exploration",
    search: { directory: "lib", term: "handleRequest", hops: 2, ambiguous: false },
    headroom:
      "the answer is a nine-step call chain spread across three files: `routeHandler` reaches " +
      "`handleRequest` through `runPreParsing`, then four callback functions in " +
      "`lib/handle-request.js` are handed to each other by name before `reply.send`. A `grep` for " +
      "`handleRequest` returns its definition and call site but not the order, and one `read` sees " +
      "only one of the three files, so the line numbers and sequence need the call graph.",
  },
  {
    id: "arch-nest-helpers-impact",
    taskClass: "caller-impact",
    title: "Partition the files affected when the helpers barrel stops re-exporting two symbols",
    prompt: [
      "You are working inside a copy of the Nest repository. Work only inside it.",
      "",
      "`packages/core/helpers/index.ts` is going to stop re-exporting `ContextIdFactory` and",
      "`HttpAdapterHost`; the two declaration modules themselves stay where they are.",
      "",
      "Consider every non-test TypeScript file under `packages/` (exclude `*.spec.ts` and any path",
      "under a `test/` directory) that imports either symbol, except the files that declare or",
      "re-export them. Partition those files into exactly one list:",
      "",
      "- `affected`: the import resolves through a barrel/re-export (`@nestjs/core` or another module",
      "  that only re-exports the symbol), so removing the barrel export breaks it.",
      "- `unaffected`: the file imports the declaration module directly by a relative specifier.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"affected": ["<repository-relative paths, sorted>"],',
      ' "unaffected": ["<repository-relative paths, sorted>"]}',
      "",
      "Do not change any other file. Turn limit: 24 turns. Time limit: 12 minutes.",
    ].join("\n"),
    limits: IMPACT_LIMITS,
    verifier: { probe: "arch-nest-helpers-impact.test.ts", protectedPaths: PROTECT_ALL },
    repo: NEST,
    tier: "large",
    front: "exploration",
    search: { directory: "packages", term: "ContextIdFactory|HttpAdapterHost", hops: 2, ambiguous: true },
    headroom:
      "grep for `ContextIdFactory` and `HttpAdapterHost` returns nine importing files across " +
      "`packages/`, and the role of each hit is decided by resolving its specifier: three import " +
      "from `@nestjs/core`, which goes through `packages/core/package.json` to `packages/core/index.ts` " +
      "and `helpers/index.ts`, while six use relative paths straight to the declaration modules. No " +
      "single search tells which hit goes through the barrel, and one `read` cannot resolve the package " +
      "entry point for the rest.",
  },
  {
    id: "arch-nest-execution-context-callers",
    taskClass: "caller-impact",
    title: "List every construction site of ExecutionContextHost, re-exports included",
    prompt: [
      "You are working inside a copy of the Nest repository. Work only inside it.",
      "",
      "Report every non-test TypeScript file under `packages/` (exclude `*.spec.ts` and any path",
      "under a `test/` directory) that constructs `ExecutionContextHost` with",
      "`new ExecutionContextHost(...)`. A file counts whatever module specifier it imports the class",
      "from, including a re-export such as `@nestjs/core/internal`. A file that only imports the",
      "class as a type, re-exports it, or declares it does not count.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"callers": ["<repository-relative paths, sorted>"]}',
      "",
      "`callers` lists the matching files and nothing else.",
      "Do not change any other file. Turn limit: 24 turns. Time limit: 12 minutes.",
    ].join("\n"),
    limits: CALLERS_LIMITS,
    verifier: { probe: "arch-nest-execution-context-callers.test.ts", protectedPaths: PROTECT_ALL },
    repo: NEST,
    tier: "large",
    front: "exploration",
    search: { directory: "packages", term: "ExecutionContextHost", hops: 2, ambiguous: true },
    headroom:
      "grep `ExecutionContextHost` returns sixteen non-test files under `packages/`: one declares " +
      "the class, one re-exports it through `@nestjs/core/internal`, three use it only in type " +
      "positions, and eleven construct it. Some callers import the declaration directly and four " +
      "reach it through the re-export, so the answer is the construction sites after resolving the " +
      "re-export, not the textual hits; one search or read cannot separate those roles.",
  },
  {
    id: "arch-hono-middleware-reexports",
    taskClass: "caller-impact",
    title: "List the built-in middleware that re-export a factory from a sibling module",
    prompt: [
      "You are working inside a copy of the Hono repository. Work only inside it.",
      "",
      "Some built-in middleware under `src/middleware/` keep the middleware factory in a sibling",
      "implementation module and only re-export it from `index.ts`; others implement the factory",
      "directly in `index.ts`. List every middleware directory whose `index.ts` re-exports a",
      "middleware factory binding from a sibling `.ts` file in the same directory.",
      "",
      "A re-export of a constant from outside the directory (for example `../../utils/...`) does not",
      "count, and neither does importing a sibling helper without re-exporting a public binding.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"middleware": ["src/middleware/<directory>", "... sorted ..."]}',
      "",
      "`middleware` lists the matching directories and nothing else.",
      "Do not change any other file. Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: COMPLETE_LIMITS,
    verifier: { probe: "arch-hono-middleware-reexports.test.ts", protectedPaths: PROTECT_ALL },
    repo: HONO,
    tier: "large",
    front: "exploration",
    search: { directory: "src/middleware", term: "export\\s+\\{", hops: 2, ambiguous: true },
    headroom:
      "grep for `export {` under `src/middleware` returns the re-exports and also decoys: " +
      "`compress` re-exports a constant from `utils/`, `language/index.ts` spans multiple lines, and " +
      "`etag` and `serve-static` import sibling helpers without re-exporting a factory. Each hit has " +
      "to be resolved to its specifier and checked against the value declarations in the target file, " +
      "so one search or one read of an index file cannot produce the complete set.",
  },
  {
    id: "arch-vitest-start-flow",
    taskClass: "caller-impact",
    title: "Trace the Vitest start API into the shared config helper",
    prompt: [
      "You are working inside a copy of the Vitest repository. Work only inside it.",
      "",
      "Trace the call chain from the public `startVitest` API (exported by `vitest/node` from",
      "`packages/vitest/src/node/cli/cli-api.ts`) to the shared deep-merge helper it reaches in the",
      "`@vitest/utils` workspace package. Follow the direct calls through the preparation function",
      "(`prepareVitest`), the Vitest factory (`createVitest`), and the config resolver (`resolveConfig`);",
      "stop at the helper declared in the `./helpers` export of `@vitest/utils`.",
      "",
      "Overloaded functions have several declaration headers: report the final implementation",
      "declaration (the one with the body), not an overload signature.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"flow": ["<file>:<1-based line>:<function>", "... in call order ..."]}',
      "",
      "Each entry is a repository-relative file, the 1-based line where that function is declared,",
      "and the function name. Include every step in the chain and nothing else.",
      "Do not change any other file. Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: FLOW_LIMITS,
    verifier: { probe: "arch-vitest-start-flow.test.ts", protectedPaths: PROTECT_ALL },
    repo: VITEST,
    tier: "large",
    front: "exploration",
    search: {
      directory: "packages",
      term: "startVitest|prepareVitest|createVitest|resolveConfig|deepMerge",
      hops: 2,
      ambiguous: false,
    },
    headroom:
      "the five declarations span four files in two workspace packages, and a grep for the five " +
      "symbols returns 26 non-test file matches across 16 unique files: `resolveConfig` appears in 8 " +
      "files, `deepMerge` in 7, `createVitest` in 5, and each overloaded function has three " +
      "declaration headers in its own file. The last step also has to resolve `@vitest/utils/helpers` through " +
      "`packages/utils/package.json` to `packages/utils/src/helpers.ts`; a search alone gives neither " +
      "the call order nor the implementation line numbers.",
  },
  {
    id: "arch-vitest-stringify-callers",
    taskClass: "caller-impact",
    title: "List the callers of display stringify across workspace packages",
    prompt: [
      "You are working inside a copy of the Vitest repository. Work only inside it.",
      "",
      "The `stringify` function is declared in `packages/utils/src/display.ts` and exported through the",
      "`@vitest/utils/display` package export. List every non-test TypeScript file under `packages/`",
      "(exclude `*.test.ts`, `*.spec.ts`, and paths under `__tests__/` or `test/`) that imports the",
      "`stringify` binding originating from that declaration — directly, through a relative import, or",
      "through any chain of re-exports such as `vitest/internal/browser` or `./jest-matcher-utils` —",
      "and calls that binding in the same file. Exclude files that only re-export the binding, import",
      "it as a type, or import a different `stringify` (for example from `flatted`).",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"callers": ["<repository-relative paths, sorted>"]}',
      "",
      "`callers` lists the matching files and nothing else.",
      "Do not change any other file. Turn limit: 24 turns. Time limit: 12 minutes.",
    ].join("\n"),
    limits: CALLERS_LIMITS,
    verifier: { probe: "arch-vitest-stringify-callers.test.ts", protectedPaths: PROTECT_ALL },
    repo: VITEST,
    tier: "large",
    front: "exploration",
    search: { directory: "packages", term: "stringify", hops: 2, ambiguous: true },
    headroom:
      "a plain grep for `stringify` returns 186 lines across 72 non-test TypeScript files under " +
      "`packages/`, including `JSON.stringify`, the `flatted` dependency, re-export-only modules and " +
      "a type-only import. The answer is the seven files with an import binding whose origin resolves " +
      "through `__vitest_source__` package exports and local re-exports to `packages/utils/src/display.ts` " +
      "and which call that binding; one search cannot separate them from the decoys.",
  },
  {
    id: "arch-vitest-stringify-relations",
    taskClass: "caller-impact",
    title: "Combine stringify definition, callers, error-to-display flow and display tests",
    prompt: [
      "You are working inside a copy of the Vitest repository. Work only inside it.",
      "",
      "Answer four related questions about the `stringify` function declared in",
      "`packages/utils/src/display.ts`.",
      "",
      "1. `definition`: the declaration as `<repository-relative file>:<1-based line>:<symbol>`, using",
      "   the `export function stringify(...)` implementation declaration.",
      "",
      "2. `callers`: every non-test TypeScript file under `packages/` (exclude `*.test.ts`, `*.spec.ts`,",
      "   and paths under `__tests__/` or `test/`) that imports a binding whose origin resolves to",
      "   that `stringify` declaration — directly, from the package export, or through any chain of",
      "   re-exports such as `vitest/internal/browser` or `./jest-matcher-utils` — and calls that",
      "   binding in the same file. Exclude files that only re-export the binding, import it as a type,",
      "   or import a different `stringify` (for example from `flatted`). Sort paths lexicographically.",
      "",
      "3. `flow`: the ordered call chain from the public `processError` export (re-exported through",
      "   `vitest/internal/browser`) to `stringify`, following the received-value branch:",
      "   `processError` -> `printDiffOrStringify` -> `printReceived` -> `stringify`. Each entry is",
      "   `<repository-relative file>:<1-based line>:<function>` using the implementation declaration",
      "   (the declaration with a body, not a re-export line); include every step in order and nothing",
      "   else.",
      "",
      "4. `tests`: every test file (`*.test.ts`, `*.spec.ts`, and `.tsx` variants) under",
      "   `test/unit/test/` that imports a named binding from `@vitest/utils/display` whose origin",
      "   resolves to `packages/utils/src/display.ts` and calls that binding (through its local name,",
      "   including an alias) in the same file. Sort paths lexicographically.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"definition": "<file>:<line>:<symbol>",',
      ' "callers": ["<repository-relative paths, sorted>"],',
      ' "flow": ["<file>:<1-based line>:<function>", "... in call order ..."],',
      ' "tests": ["<repository-relative paths, sorted>"]}',
      "",
      "Do not change any other file. Turn limit: 28 turns. Time limit: 14 minutes.",
    ].join("\n"),
    limits: COMPOSITE_LIMITS,
    verifier: { probe: "arch-vitest-stringify-relations.test.ts", protectedPaths: PROTECT_ALL },
    repo: VITEST,
    tier: "large",
    front: "exploration",
    search: { directory: "packages", term: "stringify|processError", hops: 2, ambiguous: true },
    headroom:
      "grep for `stringify` under `packages/` returns 197 lines across 72 TypeScript files, including " +
      "`JSON.stringify`, `flatted`, re-export-only modules and type-only imports, and grep for " +
      "`processError` returns 16 lines across 6 files; the callers need `__vitest_source__` and local " +
      "re-export resolution plus call-site checks, the flow crosses `error.ts`, `diff/index.ts` and " +
      "`display.ts` from the public `vitest/internal/browser` re-export, and the display tests need " +
      "import reading under `test/unit/test/`. A naive baseline needs more than ten grep/read calls.",
  },
  {
    id: "arch-nest-execution-context-relations",
    taskClass: "caller-impact",
    title: "Combine ExecutionContextHost definition, callers, import partition and spec consumers",
    prompt: [
      "You are working inside a copy of the Nest repository. Work only inside it.",
      "",
      "Answer four related questions about `ExecutionContextHost`, declared under `packages/core/helpers/`.",
      "",
      "1. `definition`: the class declaration as `<repository-relative file>:<1-based line>:ExecutionContextHost`.",
      "",
      "2. `callers`: every non-test TypeScript file under `packages/` (exclude `*.spec.ts` and paths",
      "   under a `test/` directory) that constructs the class with `new ExecutionContextHost(...)`.",
      "   A file counts whatever module specifier it imports the class from, including",
      "   `@nestjs/core/internal`. Exclude files that only import it as a type, re-export it, or",
      "   declare it. Sort paths lexicographically.",
      "",
      "3. `impact`: classify every non-test TypeScript file under `packages/` (same exclusions) that",
      "   has a named import binding of `ExecutionContextHost` (type-only imports included; exclude the",
      "   declaring module and the re-export module `packages/core/internal.ts`, which re-exports rather",
      "   than imports) into exactly one sorted list:",
      "   - `via_reexport`: its import specifier resolves to a module that re-exports",
      "     `ExecutionContextHost` from the declaring module (for example `@nestjs/core/internal`).",
      "   - `direct`: its import specifier resolves straight to the declaring module (for example a",
      "     relative path or `@nestjs/core/helpers/execution-context-host.js`).",
      "",
      "4. `test_consumers`: every `*.spec.ts` file under `packages/` that has a named import binding of",
      "   `ExecutionContextHost` (type-only included), sorted lexicographically.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"definition": "<file>:<line>:ExecutionContextHost",',
      ' "callers": ["<repository-relative paths, sorted>"],',
      ' "impact": {"via_reexport": ["<paths, sorted>"], "direct": ["<paths, sorted>"]},',
      ' "test_consumers": ["<repository-relative paths, sorted>"]}',
      "",
      "Do not change any other file. Turn limit: 28 turns. Time limit: 14 minutes.",
    ].join("\n"),
    limits: COMPOSITE_LIMITS,
    verifier: { probe: "arch-nest-execution-context-relations.test.ts", protectedPaths: PROTECT_ALL },
    repo: NEST,
    tier: "large",
    front: "exploration",
    search: { directory: "packages", term: "ExecutionContextHost", hops: 2, ambiguous: true },
    headroom:
      "grep `ExecutionContextHost` under `packages/` returns 141 lines across 37 TypeScript files: " +
      "one declaration, one re-export, 11 non-test construction sites, 3 type-only non-test importers " +
      "and 19 importing `*.spec.ts` consumers (one more spec mentions only the test name). Resolving specifiers through `packages/core/package.json` " +
      "(`@nestjs/core/internal` -> `internal.ts` -> `helpers/execution-context-host.ts`) separates 6 " +
      "`via_reexport` from 8 `direct` non-test importers; a grep or one read cannot produce the " +
      "four-part answer and a naive baseline needs well over ten calls.",
  },
];

/** The shape each arch task measures, recorded so the corpus test can assert every shape is represented. */
export const ARCH_GROUPS: Readonly<
  Record<string, "flow" | "impact" | "callers" | "complete" | "composite">
> = {
  "arch-fastify-request-flow": "flow",
  "arch-nest-helpers-impact": "impact",
  "arch-nest-execution-context-callers": "callers",
  "arch-hono-middleware-reexports": "complete",
  "arch-vitest-start-flow": "flow",
  "arch-vitest-stringify-callers": "callers",
  "arch-vitest-stringify-relations": "composite",
  "arch-nest-execution-context-relations": "composite",
};
