import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { FIXTURE_DIR, fixtureFileList } from "./fixture.ts";
import type { GoldQuery } from "./types.ts";

/**
 * The pinned Stage A query corpus with manually verified gold evidence.
 *
 * Every range below was read out of the fixture bytes and is re-verified by
 * `tests/unit/benchmarks/gold.test.ts` (anchor text inside the range, range inside the file).
 * Queries are sent unchanged to every arm; no arm reads this file, so the gold cannot leak into
 * a measurement. Three queries have no gold at all: the correct answer there is an abstention.
 */

const refreshSession = {
  file: "src/session/refresh.ts",
  startLine: 6,
  endLine: 12,
  anchor: "export function refreshSession(state: SessionState): SessionState {",
} as const;

const requireSession = {
  file: "src/server/middleware.ts",
  startLine: 10,
  endLine: 16,
  anchor: "export function requireSession(request: Request): SessionState {",
} as const;

const refreshHandler = {
  file: "src/gateway/handlers.ts",
  startLine: 7,
  endLine: 10,
  anchor: "export function refreshHandler(payload: unknown): unknown {",
} as const;

const rotateHandler = {
  file: "src/gateway/handlers.ts",
  startLine: 13,
  endLine: 16,
  anchor: "export function rotateHandler(payload: unknown): unknown {",
} as const;

const validateSession = {
  file: "src/session/validate.ts",
  startLine: 8,
  endLine: 10,
  anchor: "export function validateSession(state: SessionState): boolean {",
} as const;

export const QUERIES: readonly GoldQuery[] = [
  {
    id: "q01-locate-refresh-session",
    group: "locate",
    query: "refreshSession",
    rationale:
      "The implementation is the exported function in src/session/refresh.ts. The deprecated twin " +
      "(refreshSessionLegacy) and the prose mentions in README/docs are distractors, not the answer.",
    gold: [refreshSession],
    relations: [],
    distractors: ["refreshSessionLegacy"],
    expectAbstain: false,
  },
  {
    id: "q02-locate-production-vs-test",
    group: "locate",
    query: "createSession",
    rationale:
      "The production factory lives in src/session/create.ts. tests/support/harness.ts defines the " +
      "same name for tests only, so the production file is the answer and the test helper is not.",
    gold: [
      {
        file: "src/session/create.ts",
        startLine: 5,
        endLine: 7,
        anchor: "export function createSession(id: string): SessionState {",
      },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q03-locate-deprecated",
    group: "locate",
    query: "refreshSessionLegacy",
    rationale:
      "The deprecated implementation is its own symbol; a reader must be able to reach it even though " +
      "it is superseded.",
    gold: [
      {
        file: "src/session/refresh-legacy.ts",
        startLine: 6,
        endLine: 8,
        anchor: "export function refreshSessionLegacy(state: SessionState): SessionState {",
      },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q04-literal-protocol",
    group: "literal",
    query: '"x-gw/2.3"',
    rationale:
      "A protocol literal is not a symbol. Two sites are authoritative: the configuration value and " +
      "the generated constant. The generated file is excluded from the CodeGraph index, so only a " +
      "text search can reach it; the README sentence is prose, not a definition.",
    gold: [
      { file: "config/gateway.json", startLine: 2, endLine: 2, anchor: '"protocol": "x-gw/2.3",' },
      {
        file: "src/generated/protocol.generated.ts",
        startLine: 3,
        endLine: 3,
        anchor: 'export const PROTOCOL_HEADER = "x-gw/2.3";',
      },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q05-literal-route",
    group: "literal",
    query: "/v2/session/refresh",
    rationale:
      "The route is a wire string declared in the route table and repeated in the configuration; it " +
      "is not declared as a symbol anywhere.",
    gold: [
      { file: "src/routes/register.ts", startLine: 6, endLine: 6, anchor: 'refresh: "/v2/session/refresh",' },
      { file: "config/gateway.json", startLine: 3, endLine: 3, anchor: '"route": "/v2/session/refresh",' },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q06-literal-header",
    group: "literal",
    query: "x-gw-session",
    rationale:
      "The session header name is declared once in production (src/server/headers.ts). The middleware " +
      "and the test helper reference it; those are usages, not the definition.",
    gold: [
      {
        file: "src/server/headers.ts",
        startLine: 4,
        endLine: 4,
        anchor: 'export const SESSION_HEADER = "x-gw-session";',
      },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q07-string-dispatch",
    group: "literal",
    query: 'handlers["session.refresh"]',
    rationale:
      "The exact table access is the string-dispatch evidence: registration writes the wire name and " +
      "the router reads it back by the same string. Both expressions are required for the flow.",
    gold: [
      {
        file: "src/routes/register.ts",
        startLine: 13,
        endLine: 13,
        anchor: 'handlers["session.refresh"] = refreshHandler;',
      },
      { file: "src/gateway/router.ts", startLine: 39, endLine: 39, anchor: 'return handlers["session.refresh"];' },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q08-flow-natural-language",
    group: "flow",
    query: "How does a session refresh reach the token store?",
    rationale:
      "Verified call chain in order: handleRequest -> requireSession -> refreshSession -> rotateToken " +
      "-> TokenStore.put. Each hop is a real source edge; the chain is what a reader needs, not only " +
      "the refresh implementation.",
    gold: [
      { file: "src/server/http.ts", startLine: 5, endLine: 11, anchor: "export function handleRequest(" },
      requireSession,
      refreshSession,
      {
        file: "src/session/token.ts",
        startLine: 7,
        endLine: 11,
        anchor: "export function rotateToken(token: string): string {",
      },
      { file: "src/session/token-store.ts", startLine: 7, endLine: 9, anchor: "entries.set(token, token);" },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q09-impact-callers-refresh",
    group: "impact",
    query: "callers of refreshSession",
    rationale:
      "Every source-level call edge into refreshSession: middleware, the wire handler, the legacy " +
      "compatibility wrapper and the aliased import call in tests/session/refresh.test.ts (the test " +
      "imports it as `refresh`). A graph built only from direct imports can miss the aliased call.",
    gold: [requireSession, refreshHandler, { file: "src/legacy/compat.ts", startLine: 5, endLine: 7, anchor: "export function legacyRefresh(state: SessionState): SessionState {" }, { file: "tests/session/refresh.test.ts", startLine: 4, endLine: 8, anchor: 'it("refreshes a valid session", () => {' }],
    relations: [
      {
        callerFile: "src/server/middleware.ts",
        callerStartLine: 10,
        callerEndLine: 16,
        callerSymbol: "requireSession",
        calleeSymbol: "refreshSession",
      },
      {
        callerFile: "src/gateway/handlers.ts",
        callerStartLine: 7,
        callerEndLine: 10,
        callerSymbol: "refreshHandler",
        calleeSymbol: "refreshSession",
      },
      {
        callerFile: "src/legacy/compat.ts",
        callerStartLine: 5,
        callerEndLine: 7,
        callerSymbol: "legacyRefresh",
        calleeSymbol: "refreshSession",
      },
      {
        callerFile: "tests/session/refresh.test.ts",
        callerStartLine: 4,
        callerEndLine: 8,
        callerSymbol: "refreshes a valid session",
        calleeSymbol: "refreshSession",
      },
    ],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q10-impact-rename-rotate",
    group: "impact",
    query: "what breaks if I rename rotateToken?",
    rationale:
      "Two call sites: refreshSession rotates on refresh, rotateHandler rotates on the wire path. " +
      "Both are verified source edges.",
    gold: [refreshSession, rotateHandler],
    relations: [
      {
        callerFile: "src/session/refresh.ts",
        callerStartLine: 6,
        callerEndLine: 12,
        callerSymbol: "refreshSession",
        calleeSymbol: "rotateToken",
      },
      {
        callerFile: "src/gateway/handlers.ts",
        callerStartLine: 13,
        callerEndLine: 16,
        callerSymbol: "rotateHandler",
        calleeSymbol: "rotateToken",
      },
    ],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q11-code2test-validate",
    group: "code2test",
    query: "where is validateSession tested?",
    rationale:
      "Both `it` blocks in tests/session/validate.test.ts call validateSession directly. " +
      "tests/session/refresh.test.ts reuses the test name 'rejects expired sessions' but calls " +
      "refreshSession, so it is not the test of this function.",
    gold: [
      {
        file: "tests/session/validate.test.ts",
        startLine: 4,
        endLine: 6,
        anchor: 'it("accepts a fresh session", () => {',
      },
      {
        file: "tests/session/validate.test.ts",
        startLine: 8,
        endLine: 11,
        anchor: 'it("rejects expired sessions", () => {',
      },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q12-code2test-handler",
    group: "code2test",
    query: "tests for the session refresh handler",
    rationale:
      "The wire-name dispatch test and the middleware test exercise the refresh handler path; the " +
      "refresh unit test exercises refreshSession directly and is not the handler's test.",
    gold: [
      {
        file: "tests/gateway/dispatch.test.ts",
        startLine: 5,
        endLine: 11,
        anchor: 'it("dispatches the session.refresh wire name", () => {',
      },
      {
        file: "tests/server/middleware.test.ts",
        startLine: 4,
        endLine: 7,
        anchor: 'it("requires a session for a request", () => {',
      },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q13-ambiguous-symbol",
    group: "ambiguous",
    query: "normalize",
    rationale:
      "The same symbol name is defined in two modules with different meanings (session credential " +
      "trimming and text normalization), so the answer must present both and report the ambiguity.",
    gold: [
      {
        file: "src/session/normalize.ts",
        startLine: 4,
        endLine: 6,
        anchor: "export function normalize(state: SessionState): SessionState {",
      },
      {
        file: "src/text/normalize.ts",
        startLine: 2,
        endLine: 4,
        anchor: "export function normalize(value: string): string {",
      },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q14-config-key",
    group: "config",
    query: "retryBudget",
    rationale:
      "A configuration key, not a declared function: the value, the contract declaration, the " +
      "validation and the retry policy are the four authoritative sites. Wiring in src/index.ts is " +
      "related but not part of the authoritative set.",
    gold: [
      { file: "config/gateway.json", startLine: 4, endLine: 4, anchor: '"retryBudget": 3,' },
      { file: "src/config/types.ts", startLine: 5, endLine: 5, anchor: "retryBudget: number;" },
      { file: "src/config/load.ts", startLine: 7, endLine: 8, anchor: "if (parsed.retryBudget < 1) {" },
      {
        file: "src/gateway/limits.ts",
        startLine: 2,
        endLine: 2,
        anchor: "export function attemptsFor(retryBudget: number): number {",
      },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q15-stack-trace",
    group: "stack-trace",
    query: [
      "Error: session expired before refresh",
      "    at validateSession (src/session/validate.ts:9:9)",
      "    at refreshSession (src/session/refresh.ts:12:9)",
    ].join("\n"),
    rationale:
      "The trace frames name two functions; the code to read is those two definitions. The incident " +
      "document in docs/incidents quotes the same trace but is not source evidence.",
    gold: [validateSession, refreshSession],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q16-natural-language",
    group: "natural-language",
    query: "How are expired sessions rejected?",
    rationale:
      "The rejection predicate is isExpired and the guard that applies it is validateSession; " +
      "refreshSession only throws after that check has already failed.",
    gold: [
      {
        file: "src/session/validate.ts",
        startLine: 4,
        endLine: 6,
        anchor: "export function isExpired(state: SessionState, now: number): boolean {",
      },
      validateSession,
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q17-locate-dispatch",
    group: "locate",
    query: "dispatch",
    rationale:
      "The runtime string dispatch is one function; tests import it but define no production copy.",
    gold: [
      {
        file: "src/gateway/router.ts",
        startLine: 22,
        endLine: 28,
        anchor: "export function dispatch(handlers: Record<string, Handler>, name: string, payload: unknown): unknown {",
      },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "q18-no-gold-refund",
    group: "no-gold",
    query: "refundGateway settlement",
    rationale:
      "The fixture has no payment code at all, so any evidence returned here is a false positive and " +
      "the correct answer is an explicit abstention.",
    gold: [],
    relations: [],
    distractors: [],
    expectAbstain: true,
  },
  {
    id: "q19-no-gold-kafka",
    group: "no-gold",
    query: "KafkaProducer reconnectBackoff",
    rationale:
      "No messaging client exists in the fixture; abstaining is correct.",
    gold: [],
    relations: [],
    distractors: [],
    expectAbstain: true,
  },
  {
    id: "q20-no-gold-saml",
    group: "no-gold",
    query: "Is the SAML federation metadata cache warmed on startup?",
    rationale:
      "The fixture implements no federation or metadata layer; the correct answer is an abstention, " +
      "not a plausible-looking file.",
    gold: [],
    relations: [],
    distractors: [],
    expectAbstain: true,
  },
];

/**
 * Held-out corpus: five queries written after the Stage A report, never used to tune a rule.
 * They keep the same gold discipline (verified range, anchor inside the range, a rationale) and
 * a different mix of shapes from the pinned twenty, so an improvement here is not a re-fit to
 * the original corpus. The runner scores them on their own (`--group heldout`).
 */
export const HELDOUT_QUERIES: readonly GoldQuery[] = [
  {
    id: "h01-qualified-method",
    group: "locate",
    query: "TokenStore.put",
    rationale:
      "A qualified method name: the contract declares it and the in-memory store implements it in " +
      "an object literal. Both ranges are the authoritative evidence for `TokenStore.put`.",
    gold: [
      { file: "contracts/session.ts", startLine: 9, endLine: 9, anchor: "put(token: string): void;" },
      {
        file: "src/session/token-store.ts",
        startLine: 7,
        endLine: 9,
        anchor: "put(token: string): void {",
      },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "h02-identifier-in-question",
    group: "natural-language",
    query: "Within the gateway, which file defines the function rotateToken and how is it implemented?",
    rationale:
      "The question names one identifier (`rotateToken`); the answer is its definition, not the " +
      "generic words of the question and not the files that import it.",
    gold: [
      {
        file: "src/session/token.ts",
        startLine: 7,
        endLine: 11,
        anchor: "export function rotateToken(token: string): string {",
      },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "h03-literal-audit-tag",
    group: "literal",
    query: '"x-gw-audit/1"',
    rationale:
      "An on-disk wire tag with a slash and a hyphen: it is a constant, not a symbol name, and it " +
      "is declared once in src/audit/format.ts.",
    gold: [
      {
        file: "src/audit/format.ts",
        startLine: 4,
        endLine: 4,
        anchor: 'export const AUDIT_TAG = "x-gw-audit/1";',
      },
    ],
    relations: [],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "h04-caller-question-aliased",
    group: "impact",
    query: "Who calls refreshSession?",
    rationale:
      "The same four real call edges as q09: three production callers and the test that imports " +
      "the function under the alias `refresh`. The aliased call is verified source evidence even " +
      "though the graph does not resolve it.",
    gold: [
      requireSession,
      refreshHandler,
      {
        file: "src/legacy/compat.ts",
        startLine: 5,
        endLine: 7,
        anchor: "export function legacyRefresh(state: SessionState): SessionState {",
      },
      { file: "tests/session/refresh.test.ts", startLine: 4, endLine: 8, anchor: 'it("refreshes a valid session", () => {' },
    ],
    relations: [
      {
        callerFile: "src/server/middleware.ts",
        callerStartLine: 10,
        callerEndLine: 16,
        callerSymbol: "requireSession",
        calleeSymbol: "refreshSession",
      },
      {
        callerFile: "src/gateway/handlers.ts",
        callerStartLine: 7,
        callerEndLine: 10,
        callerSymbol: "refreshHandler",
        calleeSymbol: "refreshSession",
      },
      {
        callerFile: "src/legacy/compat.ts",
        callerStartLine: 5,
        callerEndLine: 7,
        callerSymbol: "legacyRefresh",
        calleeSymbol: "refreshSession",
      },
      {
        callerFile: "tests/session/refresh.test.ts",
        callerStartLine: 4,
        callerEndLine: 8,
        callerSymbol: "refreshes a valid session",
        calleeSymbol: "refreshSession",
      },
    ],
    distractors: [],
    expectAbstain: false,
  },
  {
    id: "h05-no-gold-oauth",
    group: "no-gold",
    query: "Where is the OAuth device grant implemented?",
    rationale:
      "The fixture has no OAuth or device-grant code, so any evidence returned is a false positive " +
      "and the correct answer is an explicit abstention.",
    gold: [],
    relations: [],
    distractors: [],
    expectAbstain: true,
  },
];

/** Every query the benchmark knows, pinned corpus first, held-out corpus second. */
export const ALL_QUERIES: readonly GoldQuery[] = [...QUERIES, ...HELDOUT_QUERIES];

/** Stable hash of the whole fixture: sorted relative paths plus bytes, in that order. */
export function fixtureDigest(): string {
  const hash = createHash("sha256");
  for (const relativePath of fixtureFileList()) {
    hash.update(relativePath);
    hash.update("\u0000");
    hash.update(readFileSync(join(FIXTURE_DIR, relativePath)));
    hash.update("\u0000");
  }
  return hash.digest("hex");
}

/** Stable hash of the gold corpus, so a report can name the exact evidence it scored against. */
export function goldDigest(): string {
  return createHash("sha256").update(JSON.stringify(QUERIES)).digest("hex");
}

/** Stable hash of the held-out corpus, scored separately from the pinned twenty. */
export function heldoutDigest(): string {
  return createHash("sha256").update(JSON.stringify(HELDOUT_QUERIES)).digest("hex");
}

export function queryById(id: string): GoldQuery | undefined {
  return QUERIES.find((query) => query.id === id);
}

/** Queries grouped for the report; the order inside a group is the corpus order. */
export function queriesByGroup(): Map<string, GoldQuery[]> {
  const groups = new Map<string, GoldQuery[]>();
  for (const query of QUERIES) {
    const bucket = groups.get(query.group) ?? [];
    bucket.push(query);
    groups.set(query.group, bucket);
  }
  return groups;
}
