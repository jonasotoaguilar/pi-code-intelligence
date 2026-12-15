import type { AgentTask, TaskLimits } from "../../types.ts";
import { FASTIFY, HONO, NEST } from "../repos/tasks.ts";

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
 * re-derives it from those clones when the cache is warm.
 */

const FLOW_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };
const IMPACT_LIMITS: TaskLimits = { maxTurns: 24, wallTimeMs: 720_000 };
const CALLERS_LIMITS: TaskLimits = { maxTurns: 24, wallTimeMs: 720_000 };
const COMPLETE_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };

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
];

/** The shape each arch task measures, recorded so the corpus test can assert one task per shape. */
export const ARCH_GROUPS: Readonly<Record<string, "flow" | "impact" | "callers" | "complete">> = {
  "arch-fastify-request-flow": "flow",
  "arch-nest-helpers-impact": "impact",
  "arch-nest-execution-context-callers": "callers",
  "arch-hono-middleware-reexports": "complete",
};
