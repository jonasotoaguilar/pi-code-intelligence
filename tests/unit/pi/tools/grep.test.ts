import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { createGrepToolDefinition } from "@earendil-works/pi-coding-agent";

import type { Evidence, EvidenceOutcome } from "../../../../contracts/evidence.ts";
import {
  GREP_ENRICHMENT_BLOCK_END,
  GREP_ENRICHMENT_BLOCK_START,
  GREP_ENRICHMENT_MAX_CALLERS,
  GREP_ENRICHMENT_MAX_HITS,
  GREP_ENRICHMENT_MAX_TESTS,
  GREP_TOOL_NAME,
} from "../../../../contracts/tools.ts";
import type { ExplorePlan } from "../../../../lib/pi/tools/explore.ts";
import type { GrepReplacementDeps } from "../../../../lib/pi/tools/grep.ts";
import {
  createGrepReplacementTool,
  GREP_REPLACEMENT_TOOL_NAME,
  registerGrepReplacementTool,
} from "../../../../lib/pi/tools/grep.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";
import {
  createFixture,
  evidenceResult,
  fakeStructural,
  fakeTextual,
  refTo,
  type Fixture,
} from "../../intelligence/support.ts";

/**
 * The `grep` same-name replacement (S3): the host's own matches, byte for byte, plus a delimited,
 * bounded structural block per matched symbol.
 *
 * The plain half is compared against the host's own definition for the same call, so a divergence
 * in the matches it returns today cannot pass. The structural half is asserted through the
 * published text only: the bounds (pattern shape, hit count, per-category caps) are the contract,
 * and a refusal must still leave the model with today's matches and one line naming `explore`.
 */

const WORKSPACE_ID = "ws-grep";
const NO_MATCHES: EvidenceOutcome = {
  status: "no-matches",
  value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] },
};

/** One file, so two ripgrep runs order their matches identically and "unchanged" is assertable. */
const SCOPED = { pattern: "refreshSession", path: "src/session.ts" } as const;

let fixture: Fixture;

before(async () => {
  fixture = await createFixture();
  await fixture.write(
    "tests/refresh.test.ts",
    ['import { refreshSession } from "../src/session.ts";', "", "export function testAgain(): void {", "  refreshSession({ id: \"b\", expiresAt: 1 });", "}", ""].join("\n"),
  );
  await fixture.write(
    "tests/middleware.test.ts",
    ['import { requireSession } from "../src/middleware.ts";', "", "export function testRequire(): void {", "  requireSession({ id: \"c\", expiresAt: 2 });", "}", ""].join("\n"),
  );
});

after(async () => {
  await fixture.cleanup();
});

interface Registered {
  name: string;
  label: string;
  description: string;
  promptSnippet?: string;
  exposure?: string;
  promptGuidelines?: readonly string[];
  parameters: { required?: readonly string[]; properties?: Record<string, unknown> };
  execute: (
    id: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

function toolContext(cwd = fixture.root): unknown {
  return {
    cwd,
    sessionManager: { getSessionId: () => "session-grep", getLeafId: () => "leaf-grep" },
    isProjectTrusted: () => false,
  };
}

function host(): { tools: Registered[]; registerTool: (tool: Registered) => void } {
  const tools: Registered[] = [];
  return {
    tools,
    registerTool(tool: Registered) {
      tools.push(tool);
    },
  };
}

function textOf(result: Record<string, unknown>): string {
  const content = result["content"] as Array<{ type: string; text: string }> | undefined;
  return (content ?? []).map((block) => block.text).join("\n");
}

/* -------------------------------------------------------------------------- */
/* Evidence doubles                                                          */
/* -------------------------------------------------------------------------- */

async function hit(relativePath: string, line: number, preview: string): Promise<Evidence> {
  const contentHash = await fixture.hash(relativePath);
  return {
    id: `rg:${relativePath}:${String(line)}`,
    kind: "text-match",
    provenance: { provider: "ripgrep", operation: "rg --json", revision: contentHash },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(WORKSPACE_ID, contentHash, relativePath, line, line)],
    mode: "regex",
    line,
    preview,
  };
}

async function definition(): Promise<Evidence> {
  const contentHash = await fixture.hash("src/session.ts");
  return {
    id: "cg:symbol:refreshSession",
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: contentHash },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(WORKSPACE_ID, contentHash, "src/session.ts", 10, 12, "refreshSession")],
    name: "refreshSession",
    symbolKind: "function",
    signature: "function refreshSession(state: SessionState): SessionState",
  };
}

async function caller(line: number): Promise<Evidence> {
  const contentHash = await fixture.hash("src/middleware.ts");
  return {
    id: `cg:relation:refreshSession:${String(line)}`,
    kind: "relation",
    provenance: { provider: "codegraph", operation: "callers --json", revision: contentHash },
    confidence: "inferred",
    freshness: "current",
    refs: [refTo(WORKSPACE_ID, contentHash, "src/middleware.ts", line, line)],
    relation: "calls",
    from: `caller${String(line)}`,
    to: "refreshSession",
  };
}

/** The three hits a real search for `refreshSession` returns in the fixture. */
async function matchedHits(): Promise<Evidence[]> {
  return [
    await hit("src/session.ts", 10, "export function refreshSession(state: SessionState): SessionState {"),
    await hit("src/middleware.ts", 4, "  return refreshSession(state);"),
    await hit("tests/session.test.ts", 4, '  refreshSession({ id: "a", expiresAt: 0 });'),
  ];
}

interface Doubles {
  structural: ReturnType<typeof fakeStructural>;
  textual: ReturnType<typeof fakeTextual>;
}

/** Providers that must never be reached: every script answers nothing. */
function idleDoubles(): Doubles {
  return { structural: fakeStructural(), textual: fakeTextual(() => NO_MATCHES) };
}

function deps(doubles: Doubles, overrides: Partial<GrepReplacementDeps> = {}): GrepReplacementDeps {
  return {
    providers: () => ({ structural: doubles.structural, textual: doubles.textual }),
    resolveWorkspace: async (cwd: string): Promise<WorkspaceResolution> => ({
      status: "resolved",
      workspace: { id: WORKSPACE_ID, root: cwd },
    }),
    allowedTools: () => ["read", "grep", "explore"],
    defaults: () => ({ role: "worker", modelProfile: "universal" }),
    ...overrides,
  };
}

function harness(options: { doubles: Doubles; deps?: Partial<GrepReplacementDeps> }): Registered {
  return createGrepReplacementTool(deps(options.doubles, options.deps)) as unknown as Registered;
}

/** Scripted structural answers: one definition of the matched name and `callers` call sites. */
async function structuralWith(callers: number): Promise<ReturnType<typeof fakeStructural>> {
  const symbol = await definition();
  const relations: Evidence[] = [];
  for (let line = 1; line <= callers; line += 1) {
    relations.push(await caller(line));
  }
  return fakeStructural({
    search: () => evidenceResult([symbol]),
    relationships: () => evidenceResult(relations),
  });
}

async function nativeGrep(cwd: string): Promise<Registered> {
  return createGrepToolDefinition(cwd) as unknown as Registered;
}

/* -------------------------------------------------------------------------- */
/* Registration and published surface                                        */
/* -------------------------------------------------------------------------- */

describe("grep replacement: registration and surface", () => {
  test("registers under the host's own grep name, snippet and grep-compatible input", async () => {
    const pi = host();
    const doubles = idleDoubles();
    assert.equal(registerGrepReplacementTool(pi as never, deps(doubles)).registered, true);
    assert.equal(pi.tools.length, 1);
    const tool = pi.tools[0];
    const native = await nativeGrep(fixture.root);
    assert.equal(tool?.name, GREP_TOOL_NAME);
    assert.equal(tool?.name, GREP_REPLACEMENT_TOOL_NAME);
    // A replaced built-in inherits neither snippet nor guidelines, and the host builds the
    // `<tools>` prompt section from `promptSnippet` alone: both must be declared here or the tool
    // disappears from the system prompt entirely (the defect this feature exists to fix).
    assert.equal(typeof tool?.promptSnippet, "string");
    assert.ok((tool?.promptSnippet ?? "").toLowerCase().includes("grep"), "the snippet names the tool");
    const guidelines = tool?.promptGuidelines ?? [];
    assert.ok(guidelines.length >= 1 && guidelines.length <= 2, "at most two short bullets are declared");
    for (const line of guidelines) {
      assert.match(line.toLowerCase(), /\bgrep\b/, `a guideline bullet names the tool explicitly: ${line}`);
    }
    assert.notEqual(tool?.promptSnippet, native.promptSnippet, "the snippet is ours, not an inherited one");
    assert.deepEqual(tool?.parameters.required, ["pattern"]);
    // The familiar input stays: every field the host publishes is accepted, none is invented.
    for (const field of ["pattern", "path", "glob", "ignoreCase", "literal", "context", "limit"]) {
      assert.ok(
        Object.keys(tool?.parameters.properties ?? {}).includes(field),
        `the host's ${field} parameter stays available`,
      );
    }
    assert.equal(tool?.description, native.description, "the description is the host's own, byte for byte");
    assert.equal(tool?.exposure, undefined, "the active replacement stays direct by default");
  });

  test("the hidden form carries exposure hidden and still delegates the host's matches", async () => {
    const doubles = idleDoubles();
    const tool = harness({ doubles, deps: { exposure: "hidden" } });
    assert.equal(tool.name, "grep");
    assert.equal(tool.exposure, "hidden");
    const native = await nativeGrep(fixture.root);
    const expected = await native.execute("call-hidden", SCOPED, undefined, undefined, toolContext());
    const actual = await tool.execute("call-hidden", SCOPED, undefined, undefined, toolContext());
    assert.deepEqual(
      [(actual["content"] as Array<{ text?: string }>).map((b) => b.text ?? "").join(""), actual["details"]],
      [(expected["content"] as Array<{ text?: string }>).map((b) => b.text ?? "").join(""), expected["details"]],
      "the hidden definition returns the host's own bytes and details (no enrichment block)",
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Enrichment                                                               */
/* -------------------------------------------------------------------------- */

describe("grep replacement: structural enrichment", () => {
  test("a symbol pattern adds a delimited definition, callers and tests per matched symbol", async () => {
    const hitsCache = await matchedHits();
    const doubles: Doubles = { structural: await structuralWith(1), textual: fakeTextual(() => evidenceResult(hitsCache)) };
    const native = await nativeGrep(fixture.root);
    const nativeResult = await native.execute("call-1", SCOPED, undefined, undefined, toolContext());
    const tool = harness({ doubles });
    const result = await tool.execute("call-1", SCOPED, undefined, undefined, toolContext());
    const text = textOf(result);

    // Today's matches are still the leading bytes, unchanged.
    assert.ok(text.startsWith(textOf(nativeResult)), "the plain matches are returned unchanged");
    // The structural block is delimited, so it can never be read as a match.
    assert.ok(text.includes(GREP_ENRICHMENT_BLOCK_START));
    assert.ok(text.includes(GREP_ENRICHMENT_BLOCK_END));
    assert.match(text, /^Symbol: refreshSession$/m);
    assert.match(text, /definition: src\/session\.ts:10-12/);
    assert.match(text, /caller: src\/middleware\.ts:1-1/);
    assert.match(text, /test: tests\/session\.test\.ts:4-4/);
  });

  test("each category is capped: at most 2 callers and 1 test per symbol", async () => {
    const hits = [
      ...(await matchedHits()),
      await hit("tests/session.test.ts", 3, "export function testRefresh(): void {"),
      await hit("tests/refresh.test.ts", 4, '  refreshSession({ id: "b", expiresAt: 1 });'),
    ];
    const doubles: Doubles = { structural: await structuralWith(5), textual: fakeTextual(() => evidenceResult(hits)) };
    const tool = harness({ doubles });
    const text = textOf(await tool.execute("call-1", { pattern: "refreshSession" }, undefined, undefined, toolContext()));

    const callers = text.split("\n").filter((line) => line.trimStart().startsWith("caller:")).length;
    const tests = text.split("\n").filter((line) => line.trimStart().startsWith("test:")).length;
    assert.equal(callers, 2);
    assert.equal(tests, 1);
    assert.equal(callers, GREP_ENRICHMENT_MAX_CALLERS);
    assert.equal(tests, GREP_ENRICHMENT_MAX_TESTS);
  });

  test("a non-identifier pattern never reaches a provider and states the alternative", async () => {
    const doubles = idleDoubles();
    const tool = harness({ doubles });
    const result = await tool.execute("call-1", { pattern: "refresh.*" }, undefined, undefined, toolContext());
    const text = textOf(result);

    assert.equal(doubles.structural.opens.length, 0, "no structural call for a non-identifier pattern");
    assert.equal(doubles.textual.searches.length, 0, "no text call for a non-identifier pattern");
    assert.ok(!text.includes(GREP_ENRICHMENT_BLOCK_START));
    assert.match(text, /enrichment skipped: the pattern is not one identifier/);
    assert.match(text, /explore/);
  });

  test("more than 20 matches never reaches the graph and states the alternative", async () => {
    const many: Evidence[] = [];
    for (let index = 0; index < 21; index += 1) {
      many.push(await hit("src/session.ts", 10, `refreshSession ${String(index)}`));
    }
    const doubles: Doubles = { structural: await structuralWith(1), textual: fakeTextual(() => evidenceResult(many)) };
    const tool = harness({ doubles });
    const text = textOf(await tool.execute("call-1", { pattern: "refreshSession" }, undefined, undefined, toolContext()));

    assert.equal(doubles.structural.opens.length, 0, "no structural call when the bound is exceeded");
    assert.ok(!text.includes(GREP_ENRICHMENT_BLOCK_START));
    assert.match(text, new RegExp(`more than ${String(GREP_ENRICHMENT_MAX_HITS)} matches`));
    assert.match(text, /explore/);
  });
});

/* -------------------------------------------------------------------------- */
/* Bounds and preserved behaviour                                            */
/* -------------------------------------------------------------------------- */

describe("grep replacement: bounds and preserved behaviour", () => {
  test("a glob disables enrichment: the block cannot honour the caller's scope", async () => {
    const hits = await matchedHits();
    const doubles: Doubles = { structural: await structuralWith(1), textual: fakeTextual(() => evidenceResult(hits)) };
    const native = await nativeGrep(fixture.root);
    const params = { ...SCOPED, glob: "*.ts" };
    const nativeResult = await native.execute("call-1", params, undefined, undefined, toolContext());
    const tool = harness({ doubles });
    const result = await tool.execute("call-1", params, undefined, undefined, toolContext());
    const text = textOf(result);

    assert.equal(doubles.structural.opens.length, 0, "no structural call for a globbed search");
    assert.equal(doubles.textual.searches.length, 0, "no text call for a globbed search");
    assert.ok(!text.includes(GREP_ENRICHMENT_BLOCK_START));
    assert.match(text, /enrichment skipped: the search is filtered by glob/);
    assert.match(text, /explore/);
    assert.ok(text.startsWith(textOf(nativeResult)), "the host's own matches lead, unchanged");
    assert.deepEqual(result["details"], nativeResult["details"]);
  });

  test("a workspace without an index has none created and returns the host's own result", async () => {
    const structural = fakeStructural({
      open: { status: "missing", detail: "CodeGraph index is not initialized for the fixture" },
    });
    let synchronizeCalls = 0;
    const synchronize = structural.synchronize.bind(structural);
    structural.synchronize = async (ctx) => {
      synchronizeCalls += 1;
      return await synchronize(ctx);
    };
    const hits = await matchedHits();
    const doubles: Doubles = { structural, textual: fakeTextual(() => evidenceResult(hits)) };
    const native = await nativeGrep(fixture.root);
    const nativeResult = await native.execute("call-1", SCOPED, undefined, undefined, toolContext());
    const tool = harness({ doubles });
    const result = await tool.execute("call-1", SCOPED, undefined, undefined, toolContext());
    const text = textOf(result);

    assert.equal(synchronizeCalls, 0, "grep never asks for an index build");
    assert.equal(structural.searches.length, 0, "a missing index answers no graph query");
    assert.equal(structural.relations.length, 0);
    assert.ok(!text.includes(GREP_ENRICHMENT_BLOCK_START));
    assert.match(text, /explore/);
    assert.ok(text.startsWith(textOf(nativeResult)), "the host's own result is returned");
    assert.deepEqual(result["details"], nativeResult["details"]);
  });

  test("a plain pattern with no matched symbol returns exactly the host's own result", async () => {
    const doubles: Doubles = { structural: await structuralWith(1), textual: fakeTextual(() => NO_MATCHES) };
    const native = await nativeGrep(fixture.root);
    const nativeResult = await native.execute("call-1", SCOPED, undefined, undefined, toolContext());
    const tool = harness({ doubles });
    const result = await tool.execute("call-1", SCOPED, undefined, undefined, toolContext());

    assert.equal(textOf(result), textOf(nativeResult), "the plain answer is byte-identical");
    assert.deepEqual(result["details"], nativeResult["details"]);
  });

  test("details keep the host's GrepToolDetails shape while the text carries enrichment", async () => {
    const hitsForDetails = await matchedHits();
    const doubles: Doubles = { structural: await structuralWith(1), textual: fakeTextual(() => evidenceResult(hitsForDetails)) };
    const native = await nativeGrep(fixture.root);
    const limited = { pattern: "Session", path: "src/session.ts", limit: 1 } as const;
    const nativeResult = await native.execute("call-1", limited, undefined, undefined, toolContext());
    const tool = harness({ doubles });
    const result = await tool.execute("call-1", limited, undefined, undefined, toolContext());

    assert.ok(textOf(result).includes(GREP_ENRICHMENT_BLOCK_START), "the text does carry the block");
    assert.deepEqual(result["details"], nativeResult["details"], "details are the host's own");
    assert.equal((result["details"] as { matchLimitReached?: number }).matchLimitReached, 1);
    assert.equal(result["structuredContent"], nativeResult["structuredContent"]);
    assert.equal(result["isError"], undefined);
  });

  test("a text provider timeout leaves a usable plain result plus one line", async () => {
    const doubles: Doubles = {
      structural: await structuralWith(1),
      textual: fakeTextual(() => ({ status: "timeout", deadlineMs: 10 })),
    };
    const native = await nativeGrep(fixture.root);
    const nativeResult = await native.execute("call-1", SCOPED, undefined, undefined, toolContext());
    const tool = harness({ doubles });
    const result = await tool.execute("call-1", SCOPED, undefined, undefined, toolContext());
    const text = textOf(result);

    assert.ok(text.startsWith(textOf(nativeResult)));
    assert.match(text, /enrichment skipped: .*timed out/);
    assert.match(text, /explore/);
    assert.equal(result["details"], nativeResult["details"]);
  });

  test("a denied authorization leaves a usable plain result plus one line", async () => {
    const doubles = idleDoubles();
    const denied: ExplorePlan = {
      status: "denied",
      denial: { code: "authorization-unknown", reason: "the host did not report the active tool set" },
    };
    const tool = harness({ doubles, deps: { authorization: () => denied } });
    const native = await nativeGrep(fixture.root);
    const nativeResult = await native.execute("call-1", SCOPED, undefined, undefined, toolContext());
    const result = await tool.execute("call-1", SCOPED, undefined, undefined, toolContext());
    const text = textOf(result);

    assert.equal(doubles.structural.opens.length, 0);
    assert.equal(doubles.textual.searches.length, 0);
    assert.ok(text.startsWith(textOf(nativeResult)));
    assert.match(text, /enrichment skipped: .*the host did not report the active tool set/);
    assert.match(text, /explore/);
  });
});
