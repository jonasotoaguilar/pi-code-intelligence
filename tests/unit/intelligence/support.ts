import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type {
  Evidence,
  EvidenceOutcome,
  EvidenceResult,
  ExtractRequest,
  IndexStatus,
  Outcome,
  ProviderOpenResult,
  RelationQuery,
  ResourceCandidate,
  ResourceQuery,
  SourceRef,
  SymbolQuery,
  TextSearchQuery,
} from "../../../contracts/evidence.ts";
import type { KnowledgeProvider, StructuralProvider, TextSearchProvider } from "../../../contracts/ports.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";

/**
 * Fixtures and provider doubles for the `explore` unit suites: a disposable workspace whose files
 * are real (so source verification reads actual bytes), plus scripted providers that record what
 * the retrieval pipeline asked them and answer with the evidence shapes T5 produces.
 */

export interface Fixture {
  readonly root: string;
  read(relativePath: string): Promise<string>;
  write(relativePath: string, content: string): Promise<void>;
  hash(relativePath: string): Promise<string>;
  cleanup(): Promise<void>;
}

export const SESSION_SOURCE = [
  "export interface SessionState {",
  "  id: string;",
  "  expiresAt: number;",
  "}",
  "",
  "export function validateSession(state: SessionState): boolean {",
  "  return state.expiresAt > Date.now();",
  "}",
  "",
  "export function refreshSession(state: SessionState): SessionState {",
  "  return { ...state, expiresAt: Date.now() + 60_000 };",
  "}",
  "",
].join("\n");

export const MIDDLEWARE_SOURCE = [
  'import { refreshSession, type SessionState } from "./session.ts";',
  "",
  "export function requireSession(state: SessionState): SessionState {",
  "  return refreshSession(state);",
  "}",
  "",
].join("\n");

export const TEST_SOURCE = [
  'import { refreshSession } from "../src/session.ts";',
  "",
  "export function testRefresh(): void {",
  '  refreshSession({ id: "a", expiresAt: 0 });',
  "}",
  "",
].join("\n");

export const TYPES_SOURCE = [
  "export interface SessionResult {",
  "  ok: boolean;",
  "}",
  "",
].join("\n");

export const LITERAL_SOURCE = [
  'import { refreshSession } from "./session.ts";',
  "",
  'export const ROUTING_CONFIG = "x-service/1.2";',
  "",
  "export interface GatewayConfig {",
  "  retryBudget: number;",
  "}",
  "",
].join("\n");

/** A configuration file the graph does not index: only a text search can reach this line. */
export const GATEWAY_CONFIG_SOURCE = ['{', '  "retryBudget": 3', '}', ''].join("\n");

export async function createFixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "pi-explore-unit-"));
  const write = async (relativePath: string, content: string): Promise<void> => {
    const target = join(root, relativePath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  };
  await write("src/session.ts", SESSION_SOURCE);
  await write("src/middleware.ts", MIDDLEWARE_SOURCE);
  await write("src/types.ts", TYPES_SOURCE);
  await write("src/config.ts", LITERAL_SOURCE);
  await write("config/gateway.json", GATEWAY_CONFIG_SOURCE);
  await write("tests/session.test.ts", TEST_SOURCE);
  return {
    root,
    read: async (relativePath) => await readFile(join(root, relativePath), "utf8"),
    write,
    hash: async (relativePath) =>
      createHash("sha256")
        .update(await readFile(join(root, relativePath)))
        .digest("hex"),
    cleanup: async () => {
      await rm(root, { recursive: true, force: true });
    },
  };
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** A verified reference to a range of a fixture file, hashed from its real bytes. */
export function refTo(
  workspaceId: string,
  contentHash: string,
  relativePath: string,
  startLine: number,
  endLine: number,
  symbol?: string,
): SourceRef {
  return {
    workspaceId,
    relativePath,
    contentHash,
    startLine,
    endLine,
    ...(symbol === undefined ? {} : { symbol }),
  };
}

export interface StructuralScript {
  open?: ProviderOpenResult;
  search?: (query: SymbolQuery) => EvidenceOutcome;
  relationships?: (query: RelationQuery) => EvidenceOutcome;
}

export interface RecordingStructural extends StructuralProvider {
  readonly opens: RequestContext[];
  readonly searches: SymbolQuery[];
  readonly relations: RelationQuery[];
}

export interface RecordingTextual extends TextSearchProvider {
  readonly searches: TextSearchQuery[];
}

const EMPTY: EvidenceOutcome = {
  status: "no-matches",
  value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] },
};

export function evidenceResult(items: readonly Evidence[], limits: readonly string[] = []): EvidenceOutcome {
  return {
    status: limits.length === 0 ? "ok" : "partial",
    value: {
      items: [...items],
      completeness: limits.length === 0 ? "complete-within-scope" : "partial",
      unresolved: [],
      limits: [...limits],
    },
    ...(limits.length === 0 ? {} : { limits: [...limits] }),
  } as EvidenceOutcome;
}

export function fakeStructural(script: StructuralScript = {}): RecordingStructural {
  const opens: RequestContext[] = [];
  const searches: SymbolQuery[] = [];
  const relations: RelationQuery[] = [];
  const index: IndexStatus = {
    initialized: true,
    state: "ready",
    pendingChanges: { added: 0, modified: 0, removed: 0 },
    rebuildInProgress: false,
    reindexRecommended: false,
    parseErrors: 0,
    languages: ["typescript"],
    root: "/fixture",
  };
  const provider: RecordingStructural = {
    opens,
    searches,
    relations,
    capabilities: () => ({
      search: true,
      inspect: true,
      relationships: true,
      impact: true,
      sync: true,
      consistentSnapshot: false,
      cancellation: true,
      languages: ["typescript"],
    }),
    async open(ctx) {
      opens.push(ctx);
      return script.open ?? { status: "ready", index };
    },
    async search(_ctx, query) {
      searches.push(query);
      return script.search?.(query) ?? EMPTY;
    },
    async relationships(_ctx, query) {
      relations.push(query);
      return script.relationships?.(query) ?? EMPTY;
    },
    async inspect() {
      return EMPTY;
    },
    async impact() {
      return EMPTY as never;
    },
    async status() {
      return { status: "ok", value: index };
    },
    async synchronize() {
      return { status: "ok", value: { pendingBefore: index.pendingChanges, pendingAfter: index.pendingChanges } };
    },
    async snapshot() {
      return { status: "unsupported", capability: "consistentSnapshot", detail: "fixture" };
    },
    async close() {},
  };
  return provider;
}

export function fakeTextual(
  handler: (query: TextSearchQuery) => EvidenceOutcome = () => EMPTY,
): RecordingTextual {
  const searches: TextSearchQuery[] = [];
  return {
    searches,
    capabilities: () => ({ literal: true, regex: true, cancellation: true }),
    async search(_ctx, query) {
      searches.push(query);
      return handler(query);
    },
    async close() {},
  };
}

/* -------------------------------------------------------------------------- */
/* Knowledge provider double                                                  */
/* -------------------------------------------------------------------------- */

export type KnowledgeDiscover = (
  query: ResourceQuery,
) => Outcome<EvidenceResult<ResourceCandidate>> | Promise<Outcome<EvidenceResult<ResourceCandidate>>>;

export interface KnowledgeScript {
  discover?: KnowledgeDiscover;
  extract?: (request: ExtractRequest) => EvidenceOutcome;
}

export interface RecordingKnowledge extends KnowledgeProvider {
  /** Every discovery query the pipeline asked for; empty proves the provider was never reached. */
  readonly discovers: ResourceQuery[];
  /** Every extraction request, in call order. */
  readonly extracts: ExtractRequest[];
}

const NO_RESOURCES: Outcome<EvidenceResult<ResourceCandidate>> = {
  status: "no-matches",
  value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] },
};

const NO_UNITS: EvidenceOutcome = {
  status: "no-matches",
  value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] },
};

/** A scripted knowledge provider that records what the pipeline asked it, like the others here. */
export function fakeKnowledge(script: KnowledgeScript = {}): RecordingKnowledge {
  const discovers: ResourceQuery[] = [];
  const extracts: ExtractRequest[] = [];
  return {
    discovers,
    extracts,
    capabilities: () => ({
      kinds: ["docs", "config"],
      structuredFormats: ["markdown", "json", "yaml", "toml"],
      lineFallback: true,
      cancellation: true,
      index: false,
    }),
    async discover(_ctx, query) {
      discovers.push(query);
      return await (script.discover?.(query) ?? NO_RESOURCES);
    },
    async extract(_ctx, request) {
      extracts.push(request);
      return script.extract?.(request) ?? NO_UNITS;
    },
    async close() {},
  };
}

export function contextFor(root: string, overrides: Partial<RequestContext> = {}): RequestContext {
  return {
    workspace: { id: sha256(`workspace:${root}`), root },
    sessionId: "session-explore",
    branchId: "branch-explore",
    callId: "call-explore",
    role: "worker",
    modelProfile: "universal",
    authorizedScope: { readRoots: [root], allowedTools: ["read", "grep"], policyVersion: "unit-1" },
    deadlineMs: 30_000,
    signal: new AbortController().signal,
    ...overrides,
  };
}
