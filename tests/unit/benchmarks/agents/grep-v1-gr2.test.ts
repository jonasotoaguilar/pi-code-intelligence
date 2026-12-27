import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { createGrepToolDefinition, type ToolDefinition } from "@earendil-works/pi-coding-agent";

import {
  createGrepV1ToolHandle,
  createMemoryHotSnapshot,
  type GrepV1Deps,
  type HotSnapshotAccessor,
} from "../../../../benchmarks/agents/extensions/grep-v1.ts";
import { modeGuide } from "../../../../benchmarks/agents/variants/grep-v1.ts";
import type { SymbolLocation } from "../../../../lib/intelligence/retrieval/symbol-service.ts";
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
    symbol: "parseConfig",
    ...extra,
  };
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

/** Fake native grep: real native shape/metadata, canned execute result. */
function fakeNative(result: unknown): (cwd: string) => ToolDefinition {
  return (cwd: string) => {
    const base = createGrepToolDefinition(cwd) as unknown as ToolLike;
    return {
      ...base,
      execute: async () => result,
    } as unknown as ToolDefinition;
  };
}

const HIT_RESULT = {
  content: [{ type: "text", text: "src/app.ts:42: const cfg = parseConfig();" }],
  details: undefined,
};

function gr2Handle(deps: GrepV1Deps) {
  return createGrepV1ToolHandle("GR2", { createNativeGrep: fakeNative(HIT_RESULT), ...deps });
}

describe("GR2 profiles", () => {
  test("GR2 effective profile is identical to native GR0 (schema, description, snippet, guidelines)", () => {
    const dir = mkdtempSync(join(tmpdir(), "grep-v1-gr2-profile-"));
    try {
      writeFileSync(join(dir, "config.ts"), "export function parseConfig() { return 1; }\n");
      const native = createGrepToolDefinition(dir) as unknown as ToolLike;
      const gr2 = asTool(createGrepV1ToolHandle("GR2"));
      assert.deepEqual(Object.keys(gr2.parameters.properties ?? {}), NATIVE_FIELDS);
      assert.deepEqual(gr2.parameters, native.parameters, "GR2 parameters identical to native");
      assert.equal(gr2.description, native.description);
      assert.equal(gr2.promptSnippet, native.promptSnippet);
      assert.deepEqual(gr2.promptGuidelines, native.promptGuidelines);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("GR5 effective profile is GR3E schema + modeGuide", () => {
    const gr5 = asTool(createGrepV1ToolHandle("GR5"));
    const gr3e = asTool(createGrepV1ToolHandle("GR3E"));
    assert.deepEqual(Object.keys(gr5.parameters.properties ?? {}), [...NATIVE_FIELDS, "mode"]);
    assert.deepEqual(gr5.parameters, gr3e.parameters, "GR5 schema identical to GR3E");
    assert.equal(gr5.description, gr3e.description);
    assert.equal(gr5.promptSnippet, gr3e.promptSnippet);
    assert.deepEqual(gr5.promptGuidelines, [modeGuide]);
  });
});

describe("GR2 enrichment on a warm snapshot", () => {
  test("appending the exact definition line within the 180-byte budget; one delegation, no second search", async () => {
    const snapshot = createMemoryHotSnapshot([loc("src/config.ts", 18, 31)]);
    let nativeCalls = 0;
    const handle = createGrepV1ToolHandle("GR2", {
      hotSnapshot: snapshot,
      createNativeGrep: (cwd) => {
        const base = createGrepToolDefinition(cwd) as unknown as ToolLike;
        return {
          ...base,
          execute: async () => {
            nativeCalls += 1;
            return HIT_RESULT;
          },
        } as unknown as ToolDefinition;
      },
    });
    const result = await asTool(handle).execute("c1", { pattern: "parseConfig" }, undefined, undefined, { cwd: "/ws" });
    const expected = "src/app.ts:42: const cfg = parseConfig();\nDefinition: src/config.ts:18-31";
    assert.equal(textOf(result), expected);
    assert.ok(Buffer.byteLength("\nDefinition: src/config.ts:18-31", "utf8") <= 180);
    assert.equal(nativeCalls, 1, "exactly one native delegation and zero second searches");
    assert.equal(handle.delegations(), 1);
    assert.equal(snapshot.calls, 1, "one hot-snapshot read");
    const counters = handle.gr2Counters();
    assert.equal(counters.attempts, 1);
    assert.equal(counters.activations, 1);
    assert.deepEqual(counters.skips, {
      no_hit: 0, unobservable: 0, not_identifier: 0, ignorecase: 0, no_snapshot: 0,
      stale: 0, ambiguous: 0, already_present: 0, timeout: 0, error: 0, budget_bytes: 0,
    });
  });

  test("literal:true with a non-identifier pattern still qualifies", async () => {
    const snapshot = createMemoryHotSnapshot([loc("src/config.ts", 3, 3)]);
    const handle = gr2Handle({ hotSnapshot: snapshot });
    const result = await asTool(handle).execute("c1", { pattern: "parse.config", literal: true }, undefined, undefined, { cwd: "/ws" });
    assert.ok(textOf(result).endsWith("\nDefinition: src/config.ts:3-3"), textOf(result));
    assert.equal(handle.gr2Counters().activations, 1);
  });
});

describe("GR2 skip reasons keep the original result byte-preserved", async () => {
  async function expectSkip(
    deps: GrepV1Deps,
    params: Record<string, unknown>,
    reason: keyof ReturnType<ReturnType<typeof gr2Handle>["gr2Counters"]>["skips"],
    nativeResult: unknown = HIT_RESULT,
  ): Promise<void> {
    const handle = createGrepV1ToolHandle("GR2", { createNativeGrep: fakeNative(nativeResult), ...deps });
    const before = JSON.stringify(nativeResult);
    const result = await asTool(handle).execute("c1", params, undefined, undefined, { cwd: "/ws" });
    assert.equal(JSON.stringify(result), before, `${reason}: original result byte-preserved`);
    const counters = handle.gr2Counters();
    assert.equal(counters.attempts, 1, `${reason}: one attempt`);
    assert.equal(counters.activations, 0, `${reason}: no activation`);
    assert.equal(counters.skips[reason], 1, `${reason}: exact skip reason, got ${JSON.stringify(counters.skips)}`);
    const totalSkips = Object.values(counters.skips).reduce((a, b) => a + b, 0);
    assert.equal(totalSkips, 1, `${reason}: exactly one skip reason counted`);
  }

  test("no_snapshot when no accessor is configured, and no snapshot work happens", async () => {
    await expectSkip({}, { pattern: "parseConfig" }, "no_snapshot");
  });

  test("no_snapshot when the accessor reports none; zero scan/refresh lookups beyond it", async () => {
    let calls = 0;
    const accessor: HotSnapshotAccessor = async () => {
      calls += 1;
      return { status: "none" };
    };
    await expectSkip({ hotSnapshot: accessor }, { pattern: "parseConfig" }, "no_snapshot");
    assert.equal(calls, 1, "the injected accessor is the only work performed");
  });

  test("stale snapshot skips", async () => {
    const snapshot = createMemoryHotSnapshot([loc("src/config.ts", 18, 31)], { freshness: "stale" });
    await expectSkip({ hotSnapshot: snapshot }, { pattern: "parseConfig" }, "stale");
  });

  test("no_hit when the native result reports no matches", async () => {
    const result = { content: [{ type: "text", text: "No matches found" }] };
    await expectSkip(
      { hotSnapshot: createMemoryHotSnapshot([loc("src/config.ts", 18, 31)]) },
      { pattern: "parseConfig" },
      "no_hit",
      result,
    );
  });

  test("unobservable when the native result is truncated (matchLimitReached)", async () => {
    const result = {
      content: [{ type: "text", text: "src/app.ts:42: parseConfig\n\n[2 matches limit reached. Use limit=4 for more, or refine pattern]" }],
      details: { matchLimitReached: 2 },
    };
    await expectSkip(
      { hotSnapshot: createMemoryHotSnapshot([loc("src/config.ts", 18, 31)]) },
      { pattern: "parseConfig", limit: 2 },
      "unobservable",
      result,
    );
  });

  test("unobservable when context lines make the hit format ambiguous", async () => {
    await expectSkip(
      { hotSnapshot: createMemoryHotSnapshot([loc("src/config.ts", 18, 31)]) },
      { pattern: "parseConfig", context: 2 },
      "unobservable",
    );
  });

  test("not_identifier for a regex pattern without literal:true", async () => {
    await expectSkip(
      { hotSnapshot: createMemoryHotSnapshot([loc("src/config.ts", 18, 31)]) },
      { pattern: "parse.*" },
      "not_identifier",
    );
  });

  test("ignorecase when ignoreCase is on", async () => {
    await expectSkip(
      { hotSnapshot: createMemoryHotSnapshot([loc("src/config.ts", 18, 31)]) },
      { pattern: "parseConfig", ignoreCase: true },
      "ignorecase",
    );
  });

  test("ambiguous when the snapshot holds more than one definition", async () => {
    const snapshot = createMemoryHotSnapshot([loc("src/a.ts", 1, 2), loc("src/b.ts", 3, 4)]);
    await expectSkip({ hotSnapshot: snapshot }, { pattern: "parseConfig" }, "ambiguous");
  });

  test("ambiguous when no definition is verifiable (unverified confidence)", async () => {
    const snapshot = createMemoryHotSnapshot([loc("src/config.ts", 18, 31, { confidence: "inferred" as never })]);
    await expectSkip({ hotSnapshot: snapshot }, { pattern: "parseConfig" }, "ambiguous");
  });

  test("ambiguous when the original path filter excludes the definition", async () => {
    const snapshot = createMemoryHotSnapshot([loc("other/config.ts", 18, 31)]);
    await expectSkip({ hotSnapshot: snapshot }, { pattern: "parseConfig", path: "src" }, "ambiguous");
  });

  test("already_present when the definition location already appears in the result", async () => {
    const result = { content: [{ type: "text", text: "src/config.ts:18: export function parseConfig() {}" }] };
    await expectSkip(
      { hotSnapshot: createMemoryHotSnapshot([loc("src/config.ts", 18, 31)]) },
      { pattern: "parseConfig" },
      "already_present",
      result,
    );
  });

  test("timeout when the snapshot read exceeds the 20 ms budget", async () => {
    const accessor: HotSnapshotAccessor = (req) =>
      new Promise((resolvePromise) => {
        const timer = setTimeout(() => resolvePromise({ status: "available", definitions: [loc("src/config.ts", 18, 31)] }), 80);
        req.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      });
    await expectSkip({ hotSnapshot: accessor }, { pattern: "parseConfig" }, "timeout");
  });

  test("error when the snapshot read throws", async () => {
    const accessor: HotSnapshotAccessor = async () => {
      throw new Error("store exploded");
    };
    await expectSkip({ hotSnapshot: accessor }, { pattern: "parseConfig" }, "error");
  });

  test("budget_bytes when the definition line would exceed 180 UTF-8 bytes including the newline", async () => {
    const longPath = `src/${"á".repeat(120)}.ts`;
    const snapshot = createMemoryHotSnapshot([loc(longPath, 18, 31)]);
    await expectSkip({ hotSnapshot: snapshot }, { pattern: "parseConfig" }, "budget_bytes");
  });
});

describe("GR2 with the real native grep", () => {
  test("real native hit + warm snapshot enriches; without a snapshot the text is byte-identical to native", async () => {
    const dir = mkdtempSync(join(tmpdir(), "grep-v1-gr2-real-"));
    try {
      writeFileSync(join(dir, "app.ts"), "const cfg = parseConfig();\n");
      const ctx = { cwd: dir };
      const native = createGrepToolDefinition(dir) as unknown as ToolLike;
      const viaNative = await native.execute("c1", { pattern: "parseConfig" }, undefined, undefined, ctx);

      const cold = createGrepV1ToolHandle("GR2");
      const viaCold = await asTool(cold).execute("c1", { pattern: "parseConfig" }, undefined, undefined, ctx);
      assert.deepEqual(viaCold, viaNative, "cold/natural GR2 without a prepared snapshot is byte-identical to native");
      assert.equal(cold.gr2Counters().skips.no_snapshot, 1);
      assert.equal(cold.gr2Counters().snapshotLookups, 0, "no snapshot lookup, scan, refresh or DB open without an accessor");

      const warm = createGrepV1ToolHandle("GR2", {
        hotSnapshot: createMemoryHotSnapshot([loc("src/config.ts", 18, 31)]),
      });
      const viaWarm = await asTool(warm).execute("c1", { pattern: "parseConfig" }, undefined, undefined, ctx);
      assert.equal(textOf(viaWarm), `${textOf(viaNative)}\nDefinition: src/config.ts:18-31`);
      assert.equal(warm.delegations(), 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// GR5: GR3E schema/guide; textual calls enrich, structural calls resolve as GR3E
// ---------------------------------------------------------------------------

let fixture: Fixture;
let hashes: Record<string, string>;

before(async () => {
  fixture = await createFixture();
  hashes = { "src/session.ts": await fixture.hash("src/session.ts") };
});

after(async () => {
  await fixture.cleanup();
});

function workspaceId(): string {
  return sha256(`workspace:${fixture.root}`);
}

function structuralToolContext(): unknown {
  return {
    cwd: fixture.root,
    sessionManager: { getSessionId: () => "session-gr5", getLeafId: () => "leaf-gr5" },
    isProjectTrusted: () => false,
    signal: undefined,
  };
}

function gr5Deps(snapshot: HotSnapshotAccessor) {
  const structural = fakeStructural({
    search: (query) =>
      evidenceResult(
        query.term === "refreshSession"
          ? [
              {
                id: "codegraph:src/session.ts:refreshSession",
                kind: "symbol",
                provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
                confidence: "verified",
                freshness: "current",
                refs: [refTo(workspaceId(), hashes["src/session.ts"] ?? "", "src/session.ts", 10, 12, "refreshSession")],
                name: "refreshSession",
                symbolKind: "function",
              } as never,
            ]
          : [],
      ),
  });
  return {
    hotSnapshot: snapshot,
    resolveWorkspace: async (cwd: string) => ({
      status: "resolved" as const,
      workspace: { id: workspaceId(), root: cwd },
    }),
    retrieveDeps: { structural, textual: fakeTextual(() => evidenceResult([])) },
  };
}

describe("GR5", () => {
  test("textual calls enrich like GR2; structural calls resolve via CIE as GR3E without enrichment counters", async () => {
    const snapshot = createMemoryHotSnapshot([loc("src/config.ts", 18, 31)]);
    const handle = createGrepV1ToolHandle("GR5", {
      ...gr5Deps(snapshot),
      createNativeGrep: fakeNative(HIT_RESULT),
    });
    // Textual path (absent mode and explicit text): GR2 enrichment applies.
    const textual = await asTool(handle).execute("t1", { pattern: "parseConfig" }, undefined, undefined, { cwd: "/ws" });
    assert.equal(textOf(textual), "src/app.ts:42: const cfg = parseConfig();\nDefinition: src/config.ts:18-31");
    const countersAfterText = handle.gr2Counters();
    assert.equal(countersAfterText.activations, 1);

    // Structural path: resolves through the symbol service, never touches GR2.
    const structuralResult = await asTool(handle).execute(
      "s1",
      { pattern: "refreshSession", mode: "definition" },
      undefined,
      undefined,
      structuralToolContext(),
    );
    const text = textOf(structuralResult);
    assert.ok(text.startsWith("definition | complete within indexed scope | 1"), text);
    assert.equal(text.includes("Definition:"), false, "no GR2 line on the structural path");
    assert.equal(handle.structuralResolutions(), 1);
    assert.deepEqual(handle.gr2Counters(), countersAfterText, "structural calls do not count as GR2 attempts");
  });
});
