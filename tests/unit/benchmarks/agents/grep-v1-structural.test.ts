import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { createGrepToolDefinition } from "@earendil-works/pi-coding-agent";

import type { Evidence } from "../../../../contracts/evidence.ts";
import {
  createGrepV1ToolHandle,
  renderStructuralGrep,
  sectionsFromFacts,
  type StructuralRenderSection,
} from "../../../../benchmarks/agents/extensions/grep-v1.ts";
import {
  COMMON_F_FIELD_DESCRIPTION,
  GREP_ERROR_MESSAGES,
  GR3_SURFACE,
  GR3F_SURFACE,
  GR4_SURFACE,
  GR4F_SURFACE,
  MODE_FIELD_DESCRIPTION,
  RELATIONS_FIELD_DESCRIPTION,
  GREP_ERROR_MESSAGE_UNSUPPORTED_FILTER_RELATIONS,
  modeGuide,
  neutralGuide,
  relationsGuide,
} from "../../../../benchmarks/agents/variants/grep-v1.ts";
import type { SymbolFacts, SymbolLocation } from "../../../../lib/intelligence/retrieval/symbol-service.ts";
import {
  createFixture,
  evidenceResult,
  fakeStructural,
  fakeTextual,
  refTo,
  sha256,
  type Fixture,
} from "../../intelligence/support.ts";

const NATIVE_FIELDS = ["pattern", "path", "glob", "ignoreCase", "literal", "context", "limit"];

function loc(path: string, start: number, end = start, extra: Partial<SymbolLocation> = {}): SymbolLocation {
  return {
    relativePath: path,
    startLine: start,
    endLine: end,
    confidence: "verified",
    freshness: "current",
    group: "primary",
    kind: "symbol",
    ...extra,
  };
}

function section(relation: StructuralRenderSection["relation"], locations: readonly SymbolLocation[], status: StructuralRenderSection["status"] = "found"): StructuralRenderSection {
  return { relation, status, locations };
}

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ text?: unknown }> }).content ?? [];
  return content.map((b) => (typeof b.text === "string" ? b.text : "")).join("");
}

interface ToolLike {
  description?: string;
  promptSnippet?: string;
  promptGuidelines?: readonly string[];
  parameters: { properties?: Record<string, Record<string, unknown>>; required?: string[] };
  execute: (id: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: unknown, ctx: unknown) => Promise<unknown>;
}

function asTool(handle: ReturnType<typeof createGrepV1ToolHandle>): ToolLike {
  return handle.tool as unknown as ToolLike;
}

// ---------------------------------------------------------------------------
// Per-arm effective profiles (schema, snippet, description, guidelines)
// ---------------------------------------------------------------------------

describe("structural arm profiles", () => {
  const cases: ReadonlyArray<{
    arm: "GR3" | "GR3N" | "GR3E" | "GR4" | "GR4N" | "GR4E" | "GR3F" | "GR4F";
    field: "mode" | "relations";
    description: string;
    fieldDescription: string;
    guidelines: readonly string[];
  }> = [
    { arm: "GR3", field: "mode", description: GR3_SURFACE.description, fieldDescription: MODE_FIELD_DESCRIPTION, guidelines: [] },
    { arm: "GR3N", field: "mode", description: GR3_SURFACE.description, fieldDescription: MODE_FIELD_DESCRIPTION, guidelines: [neutralGuide] },
    { arm: "GR3E", field: "mode", description: GR3_SURFACE.description, fieldDescription: MODE_FIELD_DESCRIPTION, guidelines: [modeGuide] },
    { arm: "GR4", field: "relations", description: GR4_SURFACE.description, fieldDescription: RELATIONS_FIELD_DESCRIPTION, guidelines: [] },
    { arm: "GR4N", field: "relations", description: GR4_SURFACE.description, fieldDescription: RELATIONS_FIELD_DESCRIPTION, guidelines: [neutralGuide] },
    { arm: "GR4E", field: "relations", description: GR4_SURFACE.description, fieldDescription: RELATIONS_FIELD_DESCRIPTION, guidelines: [relationsGuide] },
    { arm: "GR3F", field: "mode", description: GR3F_SURFACE.description, fieldDescription: COMMON_F_FIELD_DESCRIPTION, guidelines: [] },
    { arm: "GR4F", field: "relations", description: GR4F_SURFACE.description, fieldDescription: COMMON_F_FIELD_DESCRIPTION, guidelines: [] },
  ];

  for (const c of cases) {
    test(`${c.arm} profile: native fields + ${c.field}, frozen surface texts`, () => {
      const tool = asTool(createGrepV1ToolHandle(c.arm));
      assert.deepEqual(Object.keys(tool.parameters.properties ?? {}), [...NATIVE_FIELDS, c.field], `${c.arm} property names in order`);
      assert.deepEqual(tool.parameters.required, ["pattern"], `${c.arm} only pattern required (native optionals stay optional)`);
      assert.equal(tool.description, c.description, `${c.arm} description`);
      assert.equal(tool.promptSnippet, "Search file contents or trace a code identifier", `${c.arm} snippet`);
      assert.deepEqual([...(tool.promptGuidelines ?? [])], [...c.guidelines], `${c.arm} guidelines`);
      const fieldSchema = tool.parameters.properties?.[c.field] ?? {};
      assert.equal(fieldSchema.description, c.fieldDescription, `${c.arm} field description`);
      // Native field schemas are the host's own, byte for byte in the serialized
      // (provider-received) form; TypeBox's internal ~optional marker is not serialized.
      const native = createGrepToolDefinition(process.cwd()) as unknown as ToolLike;
      const serialized = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;
      for (const name of NATIVE_FIELDS) {
        assert.deepEqual(serialized(tool.parameters.properties?.[name]), serialized(native.parameters.properties?.[name]), `${c.arm} native ${name} schema unchanged`);
      }
      if (c.field === "mode") {
        assert.deepEqual(fieldSchema.enum, ["text", "definition", "callers", "tests", "impact"], `${c.arm} mode enum serializes as strings`);
      } else {
        assert.deepEqual(fieldSchema.items, { enum: ["definition", "callers", "tests", "impact"] }, `${c.arm} relations item enum`);
        assert.equal(fieldSchema.type, "array");
        assert.equal(fieldSchema.minItems, 1);
        assert.equal(fieldSchema.maxItems, 4);
        assert.equal(fieldSchema.uniqueItems, true);
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Renderer: exact §6 examples and frozen states
// ---------------------------------------------------------------------------

describe("structural renderer", () => {
  test("§6 example 1: callers with path renders exactly", () => {
    const text = renderStructuralGrep({
      requested: ["callers"],
      sections: [section("callers", [loc("src/app.ts", 42), loc("src/boot.ts", 81)])],
      completeness: "complete-within-scope",
      limit: 12,
    });
    assert.equal(text, "callers | complete within indexed scope | 2\nsrc/app.ts:42\nsrc/boot.ts:81");
  });

  test("§6 example 2: definition+callers+tests renders exactly", () => {
    const text = renderStructuralGrep({
      requested: ["definition", "callers", "tests"],
      sections: [
        section("tests", [loc("test/config.test.ts", 55, 55, { group: "test" })], "candidates"),
        section("definition", [loc("src/config.ts", 18, 31)]),
        section("callers", [loc("src/app.ts", 42), loc("src/boot.ts", 81)]),
      ],
      completeness: "complete-within-scope",
      limit: 12,
    });
    assert.equal(
      text,
      [
        "definition | complete within indexed scope | 1",
        "src/config.ts:18-31",
        "callers | complete within indexed scope | 2",
        "src/app.ts:42",
        "src/boot.ts:81",
        "tests | candidates | 1",
        "test/config.test.ts:55",
      ].join("\n"),
    );
  });

  test("empty tests prints candidates 0 without denying coverage", () => {
    const text = renderStructuralGrep({
      requested: ["tests"],
      sections: [section("tests", [], "candidates")],
      completeness: "complete-within-scope",
      limit: 12,
    });
    assert.equal(text, "tests | candidates | 0");
  });

  test("ambiguous header with locations and no combined relations", () => {
    const text = renderStructuralGrep({
      requested: ["definition", "callers"],
      sections: [
        section("definition", [loc("src/a.ts", 1, 3), loc("src/b.ts", 2, 4)], "ambiguous"),
        section("callers", [loc("src/c.ts", 9)]),
      ],
      completeness: "complete-within-scope",
      limit: 12,
    });
    assert.equal(text, "definition | ambiguous | narrow path to one definition\nsrc/a.ts:1-3\nsrc/b.ts:2-4");
  });

  test("scope_limited and index-unavailable unknown headers, no total", () => {
    const limited = renderStructuralGrep({
      requested: ["callers"],
      sections: [{ relation: "callers", status: "scope_limited", reason: "scope_limited", locations: [] }],
      completeness: "unknown",
      limit: 12,
    });
    assert.equal(limited, "callers | unknown | scope_limited");
    const unknown = renderStructuralGrep({
      requested: ["callers"],
      sections: [section("callers", [])],
      completeness: "unknown",
      limit: 12,
      backendUnavailable: true,
    });
    assert.equal(unknown, "callers | unknown | index unavailable");
  });

  test("complete header only when coverage is proven; otherwise partial", () => {
    const text = renderStructuralGrep({
      requested: ["callers"],
      sections: [section("callers", [loc("src/app.ts", 42)])],
      completeness: "partial",
      limit: 12,
    });
    assert.equal(text, "callers | partial | 1 shown | limit reached\nsrc/app.ts:42");
  });

  test("limit trims with partial header and round-robin sharing across relations", () => {
    const text = renderStructuralGrep({
      requested: ["definition", "callers"],
      sections: [
        section("definition", [loc("src/a1.ts", 1), loc("src/a2.ts", 2), loc("src/a3.ts", 3)]),
        section("callers", [loc("src/b1.ts", 1), loc("src/b2.ts", 2), loc("src/b3.ts", 3)]),
      ],
      completeness: "complete-within-scope",
      limit: 4,
    });
    // Rounds: definition, callers, definition, callers — not definition x4.
    assert.ok(text.startsWith("definition | partial | 2 shown | limit reached"));
    assert.ok(text.includes("callers | partial | 2 shown | limit reached"), text);
    assert.equal(text.includes("a3.ts"), false, text);
    assert.equal(text.includes("b3.ts"), false, text);
  });

  test("relation order follows the request, then path, then line", () => {
    const text = renderStructuralGrep({
      requested: ["callers", "definition"],
      sections: [
        section("definition", [loc("src/z.ts", 5)]),
        section("callers", [loc("src/b.ts", 9), loc("src/a.ts", 20), loc("src/a.ts", 3)]),
      ],
      completeness: "complete-within-scope",
      limit: 12,
    });
    const lines = text.split("\n");
    assert.equal(lines[0], "callers | complete within indexed scope | 3");
    assert.deepEqual(lines.slice(1, 4), ["src/a.ts:3", "src/a.ts:20", "src/b.ts:9"]);
    assert.ok(lines.indexOf("definition | complete within indexed scope | 1") > lines.indexOf("src/b.ts:9"));
  });

  test("dedupe within a relation keeps attribution when a location serves two roles", () => {
    const shared = loc("src/shared.ts", 7);
    const text = renderStructuralGrep({
      requested: ["callers", "tests"],
      sections: [
        section("callers", [shared, shared, loc("src/other.ts", 1)]),
        section("tests", [shared], "candidates"),
      ],
      completeness: "complete-within-scope",
      limit: 12,
    });
    assert.equal(text.split("src/shared.ts:7").length - 1, 2, `shared location attributed in both sections:\n${text}`);
    assert.ok(text.includes("callers | complete within indexed scope | 2"), text);
  });

  test("byte budget: visible text stays within 3200 UTF-8 bytes and never splits a character", () => {
    const sections: StructuralRenderSection[] = (["definition", "callers", "tests", "impact"] as const).map((relation) =>
      section(
        relation,
        Array.from({ length: 30 }, (_, i) => loc(`src/${"áéíóú".repeat(6)}-${relation}-${String(i)}.ts`, i + 1)),
        relation === "tests" ? "candidates" : "found",
      ),
    );
    const text = renderStructuralGrep({
      requested: ["definition", "callers", "tests", "impact"],
      sections,
      completeness: "complete-within-scope",
      limit: 100,
    });
    const bytes = Buffer.byteLength(text, "utf8");
    assert.ok(bytes <= 3200, `visible bytes ${bytes} <= 3200`);
    assert.equal(Buffer.from(text, "utf8").toString("utf8"), text, "valid UTF-8, no replacement characters from a split");
    assert.ok(text.includes("byte budget reached"), text.slice(0, 400));
  });

  test("sectionsFromFacts: ambiguous facts collapse to the ambiguous section only", () => {
    const facts = {
      identifier: "parseConfig",
      relations: ["definition", "callers"],
      ambiguous: [loc("src/a.ts", 1), loc("src/b.ts", 2)],
      coverage: { completeness: "complete-within-scope" },
      outcome: "found",
      engineResult: {},
      backendUnavailable: false,
    } as unknown as SymbolFacts;
    const sections = sectionsFromFacts(facts, ["definition", "callers"]);
    assert.deepEqual(sections.map((s) => [s.relation, s.status]), [["definition", "ambiguous"]]);
  });
});

// ---------------------------------------------------------------------------
// Frozen validation errors (executed, before any delegation)
// ---------------------------------------------------------------------------

describe("structural validation errors", () => {
  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "grep-v1-structural-"));
    writeFileSync(join(dir, "config.ts"), "export function parseConfig() { return 1; }\n");
    return dir;
  }

  async function expectError(arm: "GR3" | "GR4", params: Record<string, unknown>, message: string): Promise<void> {
    const dir = tempDir();
    try {
      const handle = createGrepV1ToolHandle(arm);
      const tool = asTool(handle);
      await assert.rejects(
        tool.execute("call-err", params, undefined, undefined, { cwd: dir }),
        (error: unknown) => error instanceof Error && error.message === message,
      );
      assert.equal(handle.delegations(), 0, "no native delegation on validation failure");
      assert.equal(handle.structuralResolutions(), 0, "no structural resolution on validation failure");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("regex pattern with a structural mode requires one exact identifier", async () => {
    await expectError("GR3", { pattern: "parse.*", mode: "callers" }, GREP_ERROR_MESSAGES.requires_identifier as string);
    await expectError("GR4", { pattern: "parse Config", relations: ["callers"] }, GREP_ERROR_MESSAGES.requires_identifier as string);
  });

  test("ignoreCase:true and explicit literal:false require case-sensitive matching", async () => {
    await expectError("GR3", { pattern: "parseConfig", mode: "callers", ignoreCase: true }, GREP_ERROR_MESSAGES.requires_case_sensitive as string);
    await expectError("GR4", { pattern: "parseConfig", relations: ["callers"], literal: false }, GREP_ERROR_MESSAGES.requires_case_sensitive as string);
  });

  test("context must be an integer 0..5 and limit an integer 1..100", async () => {
    await expectError("GR3", { pattern: "parseConfig", mode: "callers", context: 6 }, GREP_ERROR_MESSAGES.invalid_context as string);
    await expectError("GR4", { pattern: "parseConfig", relations: ["callers"], context: 1.5 }, GREP_ERROR_MESSAGES.invalid_context as string);
    await expectError("GR3", { pattern: "parseConfig", mode: "callers", limit: 0 }, GREP_ERROR_MESSAGES.invalid_limit as string);
    await expectError("GR4", { pattern: "parseConfig", relations: ["callers"], limit: 101 }, GREP_ERROR_MESSAGES.invalid_limit as string);
  });

  test("glob on a structural request is unsupported_filter with the per-field wording", async () => {
    await expectError("GR3", { pattern: "parseConfig", mode: "callers", glob: "*.ts" }, GREP_ERROR_MESSAGES.unsupported_filter as string);
    await expectError("GR4", { pattern: "parseConfig", relations: ["callers"], glob: "*.ts" }, GREP_ERROR_MESSAGE_UNSUPPORTED_FILTER_RELATIONS);
  });

  test("unknown fields and invalid mode/relations are rejected before executing", async () => {
    await expectError("GR3", { pattern: "parseConfig", mode: "callers", query: "x" }, 'grep: unknown field "query".');
    await expectError("GR4", { pattern: "parseConfig", relations: ["callers"], scope: "src" }, 'grep: unknown field "scope".');
    await expectError("GR3", { pattern: "parseConfig", mode: "references" }, "grep: invalid mode. Use text, definition, callers, tests or impact.");
    await expectError("GR4", { pattern: "parseConfig", relations: [] }, "grep: invalid relations. Use 1 to 4 unique values from definition, callers, tests or impact.");
    await expectError("GR4", { pattern: "parseConfig", relations: ["callers", "callers"] }, "grep: invalid relations. Use 1 to 4 unique values from definition, callers, tests or impact.");
  });
});

// ---------------------------------------------------------------------------
// Text path parity vs GR0/native
// ---------------------------------------------------------------------------

describe("text path parity", () => {
  test("GR3/GR4 text calls (absent and explicit text) are byte-identical to native and GR0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "grep-v1-text-"));
    try {
      writeFileSync(join(dir, "config.ts"), "export function parseConfig() { return 1; }\n");
      const ctx = { cwd: dir };
      const native = createGrepToolDefinition(dir) as unknown as ToolLike;
      const gr0 = asTool(createGrepV1ToolHandle("GR0"));
      const gr3 = createGrepV1ToolHandle("GR3");
      const gr4 = createGrepV1ToolHandle("GR4");
      const viaNative = await native.execute("c1", { pattern: "parseConfig" }, undefined, undefined, ctx);
      assert.deepEqual(await gr0.execute("c1", { pattern: "parseConfig" }, undefined, undefined, ctx), viaNative, "GR0 parity (control)");
      assert.deepEqual(await asTool(gr3).execute("c1", { pattern: "parseConfig" }, undefined, undefined, ctx), viaNative, "GR3 absent mode = native");
      assert.deepEqual(await asTool(gr3).execute("c2", { pattern: "parseConfig", mode: "text" }, undefined, undefined, ctx), viaNative, "GR3 explicit text = native");
      assert.deepEqual(await asTool(gr4).execute("c1", { pattern: "parseConfig" }, undefined, undefined, ctx), viaNative, "GR4 absent relations = native");
      assert.equal(gr3.delegations(), 2, "one native delegation per text call");
      assert.equal(gr3.structuralResolutions(), 0, "text path never activates CIE");
      assert.equal(gr4.delegations(), 1);
      assert.equal(gr4.structuralResolutions(), 0);
      // A regex with metacharacters is ordinary text on the text path.
      const regexResult = await asTool(gr3).execute("c3", { pattern: "parse.*" }, undefined, undefined, ctx);
      assert.ok(textOf(regexResult).includes("parseConfig"), "regex text path unchanged");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// End-to-end through the real symbol service with a scripted provider
// ---------------------------------------------------------------------------

let fixture: Fixture;
let hashes: Record<string, string>;

before(async () => {
  fixture = await createFixture();
  hashes = {
    "src/session.ts": await fixture.hash("src/session.ts"),
    "src/middleware.ts": await fixture.hash("src/middleware.ts"),
    "src/types.ts": await fixture.hash("src/types.ts"),
  };
});

after(async () => {
  await fixture.cleanup();
});

function workspaceId(): string {
  return sha256(`workspace:${fixture.root}`);
}

function refreshDefinition(): Evidence {
  return {
    id: "codegraph:src/session.ts:refreshSession",
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(workspaceId(), hashes["src/session.ts"] ?? "", "src/session.ts", 10, 12, "refreshSession")],
    name: "refreshSession",
    symbolKind: "function",
  };
}

function refreshCaller(): Evidence {
  return {
    id: "codegraph:callers:src/middleware.ts:requireSession",
    kind: "relation",
    provenance: { provider: "codegraph", operation: "callers --json", revision: "gen-1" },
    confidence: "inferred",
    freshness: "current",
    refs: [refTo(workspaceId(), hashes["src/middleware.ts"] ?? "", "src/middleware.ts", 3, 5, "requireSession")],
    relation: "calls",
    from: "requireSession",
    to: "refreshSession",
  };
}

/** An import-only reference: no call, so it must never appear as a caller. */
function importOnly(): Evidence {
  return {
    id: "codegraph:imports:src/types.ts:refreshSession",
    kind: "relation",
    provenance: { provider: "codegraph", operation: "imports --json", revision: "gen-1" },
    confidence: "inferred",
    freshness: "current",
    refs: [refTo(workspaceId(), hashes["src/types.ts"] ?? "", "src/types.ts", 1, 3, "SessionResult")],
    relation: "references",
    from: "SessionResult",
    to: "refreshSession",
  };
}

function toolContext(): unknown {
  return {
    cwd: fixture.root,
    sessionManager: { getSessionId: () => "session-grep-v1", getLeafId: () => "leaf-grep-v1" },
    isProjectTrusted: () => false,
    signal: undefined,
  };
}

function structuralDeps() {
  const structural = fakeStructural({
    search: (query) => evidenceResult(query.term === "refreshSession" ? [refreshDefinition()] : []),
    relationships: (query) => evidenceResult(query.symbol === "refreshSession" ? [refreshCaller(), importOnly()] : []),
  });
  return {
    structural,
    deps: {
      resolveWorkspace: async (cwd: string) => ({
        status: "resolved" as const,
        workspace: { id: workspaceId(), root: cwd },
      }),
      retrieveDeps: { structural, textual: fakeTextual(() => evidenceResult([])) },
    },
  };
}

describe("end-to-end structural execution through the real service", () => {
  test("GR3 definition returns the verified declaration and range, zero native delegations", async () => {
    const { structural, deps } = structuralDeps();
    const handle = createGrepV1ToolHandle("GR3", deps);
    const result = await asTool(handle).execute("e1", { pattern: "refreshSession", mode: "definition" }, undefined, undefined, toolContext());
    const text = textOf(result);
    assert.ok(text.startsWith("definition | complete within indexed scope | 1"), text);
    assert.ok(text.includes("src/session.ts:10-12"), text);
    assert.equal(handle.delegations(), 0, "structural resolves before native.execute: no textual grep");
    assert.equal(handle.structuralResolutions(), 1, "one resolution, no hidden fan-out");
    assert.ok(structural.searches.length >= 1, "the real pipeline reached the scripted provider");
    const details = (result as { details?: Record<string, unknown> }).details;
    assert.equal(details?.structural, true);
    assert.equal(JSON.stringify(details).includes("src/session.ts"), false, "structured details do not duplicate the visible location payload");
  });

  test("GR4 definition+callers: callers are bound call sites only, import-only excluded", async () => {
    const { deps } = structuralDeps();
    const handle = createGrepV1ToolHandle("GR4", deps);
    const result = await asTool(handle).execute(
      "e2",
      { pattern: "refreshSession", relations: ["definition", "callers"] },
      undefined,
      undefined,
      toolContext(),
    );
    const text = textOf(result);
    assert.ok(text.includes("definition | complete within indexed scope | 1"), text);
    assert.ok(text.includes("src/session.ts:10-12"), text);
    assert.ok(text.includes("callers |"), text);
    assert.ok(text.includes("src/middleware.ts"), text);
    assert.equal(text.includes("src/types.ts"), false, `import-only reference is not a caller:\n${text}`);
    assert.equal(handle.delegations(), 0);
    assert.equal(handle.structuralResolutions(), 1, "one resolution for the union of relations");
  });

  test("GR3 callers excludes the import-only reference as well", async () => {
    const { deps } = structuralDeps();
    const handle = createGrepV1ToolHandle("GR3", deps);
    const result = await asTool(handle).execute("e3", { pattern: "refreshSession", mode: "callers" }, undefined, undefined, toolContext());
    const text = textOf(result);
    assert.ok(text.includes("src/middleware.ts"), text);
    assert.equal(text.includes("src/types.ts"), false, text);
    assert.equal(handle.delegations(), 0);
  });

  test("path outside the workspace is scope_limited and never widens", async () => {
    const { deps } = structuralDeps();
    const handle = createGrepV1ToolHandle("GR3", deps);
    const result = await asTool(handle).execute(
      "e4",
      { pattern: "refreshSession", mode: "callers", path: "../outside" },
      undefined,
      undefined,
      toolContext(),
    );
    assert.equal(textOf(result), "callers | unknown | scope_limited");
    assert.equal(handle.delegations(), 0, "denial ends the operation; no alternative search");
  });
});
