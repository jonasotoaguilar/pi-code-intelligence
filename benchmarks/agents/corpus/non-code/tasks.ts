import type { AgentTask, TaskLimits } from "../../types.ts";
import { WHOLE_FIXTURE } from "./verify.ts";

/**
 * The non-code suite's corpus (BENCHMARKS §10.2): twelve tasks on `benchmarks/fixtures/non-code-repo`,
 * two in each task class the section names.
 *
 * Every prompt is fixed and states the exact deliverable: an `answer.json` with the schema in
 * `corpus/types.ts`, or an edit the probe exercises. No prompt mentions `explore`, a content
 * selector or a policy under test, because the policy is the one thing that must stay constant
 * across the four K arms.
 *
 * The acceptance checks are `corpus/non-code/probes/<task-id>.test.ts`; the reference answers and
 * patches under `corpus/non-code/gold/` are test data only. The runner never reads them.
 */

/** One answer, ten turns: the question is precise and a broad sweep is the failure mode. */
const ANSWER_LIMITS: TaskLimits = { maxTurns: 10, wallTimeMs: 300_000 };
/** The two implementation tasks need room to read, edit and run the shipped suite. */
const IMPLEMENT_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };

/**
 * Every non-code task protects the whole fixture; `answer.json` and the task's own `editable` file
 * are the only things a cell may write. `verifyNonCodeTask` enforces exactly that.
 */
const PROTECT_ALL = [WHOLE_FIXTURE] as const;

export const NON_CODE_TASKS: readonly AgentTask[] = [
  /* ---------------------------------------------------------------- docs --- */
  {
    id: "nc-docs-grace-window",
    taskClass: "docs-question",
    title: "Report the documented refresh-token grace window",
    prompt: [
      "You are working inside a small service repository. Work only inside it.",
      "",
      "The session service rotates refresh tokens. For how many seconds does a rotated refresh token",
      "keep working after the rotation?",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"documents": ["<every documentation file that states the value, repository-relative, sorted>"],',
      ' "settings": [],',
      ' "constraints": {"graceWindowSeconds": <number>}}',
      "",
      "`documents` lists the documentation files that state the value and nothing else.",
      "Do not change any other file. Turn limit: 10 turns. Time limit: 5 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "nc-docs-grace-window.test.ts", protectedPaths: PROTECT_ALL },
    fixture: "non-code",
  },
  {
    id: "nc-docs-gateway-retry-ceiling",
    taskClass: "docs-question",
    title: "Report the gateway retry ceilings from the long reference",
    prompt: [
      "You are working inside a small service repository. Work only inside it.",
      "",
      "The reference documentation keeps one part per service, and some section headings repeat",
      "across those parts. For the gateway (not the session service), report the retry policy's total",
      "backoff ceiling and its connect- and response-stage ceilings, all in milliseconds.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"documents": ["<the documentation file that states the ceilings, repository-relative>"],',
      ' "settings": [],',
      ' "constraints": {"totalBackoffMs": <number>, "connectCeilingMs": <number>, "responseCeilingMs": <number>}}',
      "",
      "Do not change any other file. Turn limit: 10 turns. Time limit: 5 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "nc-docs-gateway-retry-ceiling.test.ts", protectedPaths: PROTECT_ALL },
    fixture: "non-code",
  },

  /* -------------------------------------------------------------- config --- */
  {
    id: "nc-config-worker-concurrency",
    taskClass: "config-question",
    title: "Report the configured per-node worker concurrency limit",
    prompt: [
      "You are working inside a small service repository. Work only inside it.",
      "",
      "Each node enforces a maximum number of concurrent workers. Report that maximum and the",
      "configuration key that sets it.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"documents": [],',
      ' "settings": ["<the configuration key path, segments separated by dots>"],',
      ' "constraints": {"maxConcurrent": <number>}}',
      "",
      "Do not change any other file. Turn limit: 10 turns. Time limit: 5 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "nc-config-worker-concurrency.test.ts", protectedPaths: PROTECT_ALL },
    fixture: "non-code",
  },
  {
    id: "nc-config-parse-max-bytes",
    taskClass: "config-question",
    title: "Report the configured parse-stage body limit",
    prompt: [
      "You are working inside a small service repository. Work only inside it.",
      "",
      "The pipeline's parse stage refuses a request body larger than a configured maximum. Report that",
      "maximum in bytes and the configuration key that sets it.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"documents": [],',
      ' "settings": ["<the configuration key path, segments separated by dots>"],',
      ' "constraints": {"maxParseBytes": <number>}}',
      "",
      "Do not change any other file. Turn limit: 10 turns. Time limit: 5 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "nc-config-parse-max-bytes.test.ts", protectedPaths: PROTECT_ALL },
    fixture: "non-code",
  },

  /* ---------------------------------------------------------------- code --- */
  {
    id: "nc-code-drain-bound",
    taskClass: "code-implementation",
    title: "Add a capped drain bound to the gateway module",
    prompt: [
      "You are working inside a small service repository. Work only inside it.",
      "",
      "Add an exported function `drainBound` to `src/gateway.ts`. It takes one argument,",
      "`config: { readonly drainTimeoutMs: number }`, and returns the drain timeout capped at",
      "10 000 ms: the smaller of the configured timeout and the cap.",
      "",
      "Existing exports and their behaviour must not change.",
      "Do not edit anything under `tests/`. Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: IMPLEMENT_LIMITS,
    verifier: {
      probe: "nc-code-drain-bound.test.ts",
      protectedPaths: PROTECT_ALL,
      editable: ["src/gateway.ts"],
    },
    fixture: "non-code",
  },
  {
    id: "nc-code-refresh-extension",
    taskClass: "code-implementation",
    title: "Change how long an expired session is extended",
    prompt: [
      "You are working inside a small service repository. Work only inside it.",
      "",
      "`refreshSession` in `src/session/refresh.ts` extends an expired session by 60 000 ms. Change",
      "that extension to 120 000 ms.",
      "",
      "The retry loop, the returned shape and every other behaviour must stay as they are.",
      "Do not edit anything under `tests/`. Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: IMPLEMENT_LIMITS,
    verifier: {
      probe: "nc-code-refresh-extension.test.ts",
      protectedPaths: PROTECT_ALL,
      editable: ["src/session/refresh.ts"],
    },
    fixture: "non-code",
  },

  /* --------------------------------------------------------------- mixed --- */
  {
    id: "nc-mixed-backoff-ceiling",
    taskClass: "mixed-contract",
    title: "Report the backoff ceiling from configuration, documentation and code",
    prompt: [
      "You are working inside a small service repository. Work only inside it.",
      "",
      "The gateway bounds the total backoff of its upstream retry. The configuration sets the",
      "ceiling, a reference document states the same bound, and one module implements the delay.",
      "",
      "Report the ceiling, the initial backoff delay, the module that implements the delay, the",
      "document that states the ceiling and the configuration key that sets it.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"documents": ["<the documentation file that states the ceiling, repository-relative>"],',
      ' "settings": ["<the configuration value as an RFC 6901 JSON pointer>"],',
      ' "constraints": {"ceilingMs": <number>, "initialDelayMs": <number>, "implementedIn": "<module path>"}}',
      "",
      "Do not change any other file. Turn limit: 10 turns. Time limit: 5 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "nc-mixed-backoff-ceiling.test.ts", protectedPaths: PROTECT_ALL },
    fixture: "non-code",
  },
  {
    id: "nc-mixed-queue-depth",
    taskClass: "mixed-contract",
    title: "Report the queue bounds and the full-queue behaviour",
    prompt: [
      "You are working inside a small service repository. Work only inside it.",
      "",
      "A worker's pending-request queue is bounded. Report the configured queue depth, the wait bound",
      "the reference documentation states, whether a full queue rejects a request immediately, the",
      "document that states the bounds and the configuration key that sets the depth.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"documents": ["<the documentation file that states the queue bounds, repository-relative>"],',
      ' "settings": ["<the configuration key path, segments separated by dots>"],',
      ' "constraints": {"queueDepth": <number>, "waitMs": <number>, "rejectsImmediately": <true or false>}}',
      "",
      "Do not change any other file. Turn limit: 10 turns. Time limit: 5 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "nc-mixed-queue-depth.test.ts", protectedPaths: PROTECT_ALL },
    fixture: "non-code",
  },

  /* ----------------------------------------------------------- conflicts --- */
  {
    id: "nc-conflict-retry-attempts",
    taskClass: "conflicting-evidence",
    title: "Report every retry attempt count without resolving the disagreement",
    prompt: [
      "You are working inside a small service repository. Work only inside it.",
      "",
      "The retry attempt count is recorded in more than one place in this repository and the records",
      "disagree. Report every count you find. Do not decide which one is authoritative.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"documents": ["<the documentation file that states a count, repository-relative>"],',
      ' "settings": ["<the configuration count as an RFC 6901 JSON pointer>"],',
      ' "constraints": {"documentedAttempts": <number>, "configuredAttempts": <number>, "implementedAttempts": <number>}}',
      "",
      "`implementedAttempts` is the cap the upstream call retry loop enforces.",
      "Do not change any other file. Turn limit: 10 turns. Time limit: 5 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "nc-conflict-retry-attempts.test.ts", protectedPaths: PROTECT_ALL },
    fixture: "non-code",
  },
  {
    id: "nc-conflict-drain-bound",
    taskClass: "conflicting-evidence",
    title: "Report the two disagreeing drain bounds",
    prompt: [
      "You are working inside a small service repository. Work only inside it.",
      "",
      "How long the gateway waits for in-flight requests while draining is recorded in two places",
      "and the records disagree. Report both bounds. Do not decide which one wins.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"documents": ["<the documentation file that states a bound, repository-relative>"],',
      ' "settings": ["<the configuration key path, segments separated by dots>"],',
      ' "constraints": {"documentedBoundMs": <number>, "configuredBoundMs": <number>}}',
      "",
      "Do not change any other file. Turn limit: 10 turns. Time limit: 5 minutes.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "nc-conflict-drain-bound.test.ts", protectedPaths: PROTECT_ALL },
    fixture: "non-code",
  },

  /* --------------------------------------------------------- multilingual --- */
  {
    id: "nc-multilingual-response-limit",
    taskClass: "multilingual-non-code",
    title: "Responder en español el límite de tamaño de respuesta",
    prompt: [
      "Estás trabajando dentro de un repositorio de servicio pequeño. Trabaja solo dentro de él.",
      "",
      "El gateway limita el tamaño de una respuesta. ¿Cuál es el límite, en MiB? Indica todos los",
      "documentos que lo indican.",
      "",
      "Escribe la respuesta en `answer.json` en la raíz del repositorio exactamente como:",
      '{"documents": ["<cada archivo de documentación que indica el límite, ordenado>"],',
      ' "settings": [],',
      ' "constraints": {"responseLimitMiB": <número>}}',
      "",
      "`documents` incluye solo los archivos de documentación que indican el valor.",
      "No cambies ningún otro archivo. Límite: 10 turnos. Tiempo: 5 minutos.",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "nc-multilingual-response-limit.test.ts", protectedPaths: PROTECT_ALL },
    fixture: "non-code",
  },
  {
    id: "nc-multilingual-session-ttl",
    taskClass: "multilingual-non-code",
    title: "セッションの有効期限を日本語で報告する",
    prompt: [
      "小さなサービスのリポジトリで作業しています。このリポジトリの中だけで作業してください。",
      "",
      "セッションの有効期限は何分ですか。その値を示しているドキュメントと、値を設定している",
      "設定キーも報告してください。",
      "",
      "`answer.json` に、リポジトリのルートへ正確に次の形で書き出してください:",
      '{"documents": ["<有効期限を示すドキュメントのパス（リポジトリからの相対パス）>"],',
      ' "settings": ["<有効期限を設定する RFC 6901 JSON ポインタ>"],',
      ' "constraints": {"ttlMinutes": <数値>}}',
      "",
      "他のファイルは変更しないでください。ターン上限: 10。時間上限: 5 分。",
    ].join("\n"),
    limits: ANSWER_LIMITS,
    verifier: { probe: "nc-multilingual-session-ttl.test.ts", protectedPaths: PROTECT_ALL },
    fixture: "non-code",
  },
];
