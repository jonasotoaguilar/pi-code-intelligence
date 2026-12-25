import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";

import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";

import type { EvidenceOutcome } from "../../../../contracts/evidence.ts";
import type { ExplorePlan } from "../../../../lib/pi/tools/explore.ts";
import {
  createReadReplacementTool,
  normalizeLegacyReadArguments,
  prepareReadReplacementArguments,
  READ_BATCH_EMPTY_MESSAGE,
  READ_BATCH_MAX_BYTES,
  READ_BATCH_MAX_ITEMS,
  readBatchFieldMessage,
  readBatchTooManyMessage,
  readItemEmptyMessage,
  readItemPathMessage,
  type ReadReplacementInput,
} from "../../../../lib/pi/tools/read.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";
import { fakeStructural } from "../../intelligence/support.ts";

/**
 * Same-file multi-operation `reads` (S13/L7): one call names one `path` and 1–10 operations on
 * it. Several ranges, symbols, keys or sections ride one call in the requested order under the
 * 51,200-byte budget; one operation behaves exactly like the corresponding single read; shape,
 * mixed-form, legacy-beside-`reads` and cross-file (`path` inside an item) refusals happen
 * before anything is read, while runtime failures stay per-item outcomes.
 */

const LINES = Array.from({ length: 40 }, (_l, i) => `line ${String(i + 1)}`).join("\n") + "\n";

const SYMBOLS = [
  "export function x(): number {",
  "  return 1; // BODY_X",
  "}",
  "",
  "export function y(): number {",
  "  return 2; // BODY_Y",
  "}",
  "",
  "export function z(): number {",
  "  return 3; // BODY_Z",
  "}",
  "",
].join("\n");

const HANDBOOK = ["# Handbook", "", "## Alpha", "", "alpha body", "", "## Beta", "", "beta body", "",].join("\n");
const SETTINGS = ['{', '  "service": {', '    "name": "widget-service",', '    "retries": 2', "  }", "}", ""].join("\n");

const PADDING_LINE_BYTES = 150;
function padding(lines: number): string {
  return `${"x".repeat(PADDING_LINE_BYTES)}\n`.repeat(lines);
}

let root = "";

before(() => {
  root = mkdtempSync(join(tmpdir(), "pi-read-batch-"));
  write("sample.txt", LINES);
  write("symbols.ts", SYMBOLS);
  write("docs/handbook.md", HANDBOOK);
  write("settings.json", SETTINGS);
  write("big.txt", padding(400));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(relativePath: string, content: string): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

function resolved(): WorkspaceResolution {
  return { status: "resolved", workspace: { id: "workspace-1", root } };
}

interface Registered {
  execute: (
    id: string,
    params: ReadReplacementInput,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
  prepareArguments?: (input: unknown) => unknown;
}

interface HarnessOptions {
  readonly authorization?: () => ExplorePlan;
}

function harness(options: HarnessOptions = {}): Registered {
  return createReadReplacementTool({
    resolveWorkspace: async () => resolved(),
    ...(options.authorization === undefined ? {} : { authorization: options.authorization }),
  }) as unknown as Registered;
}

function toolContext(): unknown {
  return {
    cwd: root,
    sessionManager: { getSessionId: () => "session-batch", getLeafId: () => "leaf-batch" },
    isProjectTrusted: () => false,
  };
}

async function call(tool: Registered, params: ReadReplacementInput): Promise<Record<string, unknown>> {
  return await tool.execute("call-1", params, undefined, undefined, toolContext());
}

function textOf(result: Record<string, unknown>): string {
  const content = result["content"];
  assert.ok(Array.isArray(content), "the result carries content blocks");
  return (content as Array<{ text?: string }>).map((block) => block.text ?? "").join("\n");
}

async function rejection(tool: Registered, params: ReadReplacementInput): Promise<string> {
  try {
    const result = await call(tool, params);
    assert.fail(`the call was expected to be rejected, it returned ${JSON.stringify(result)}`);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function symbolOutcome(name: string, startLine: number, endLine: number): EvidenceOutcome {
  return {
    status: "ok",
    value: {
      items: [
        {
          id: `codegraph:symbols.ts:${name}`,
          kind: "symbol",
          provenance: { provider: "codegraph", operation: "query --json", revision: "codegraph/1" },
          confidence: "verified",
          freshness: "current",
          refs: [
            {
              workspaceId: "workspace-1",
              relativePath: "symbols.ts",
              contentHash: createHash("sha256").update(SYMBOLS).digest("hex"),
              startLine,
              endLine,
              symbol: name,
            },
          ],
          name,
          symbolKind: "function",
        },
      ],
      completeness: "complete-within-scope",
      unresolved: [],
      limits: [],
    },
  };
}

describe("several operations on one file in one call, in the requested order", () => {
  test("two ranges are labelled and ordered as requested", async () => {
    const result = await call(harness(), {
      path: "sample.txt",
      reads: [
        { offset: 10, limit: 3 },
        { offset: 20, limit: 13 },
      ],
    });
    const text = textOf(result);
    assert.match(text, /^\[read 1\/2: sample\.txt\]\nline 10\nline 11\nline 12/);
    assert.match(text, /\[read 2\/2: sample\.txt\]\nline 20\nline 21/);
    assert.ok(text.indexOf("line 10") < text.indexOf("line 20"), "the requested order is the reading order");
    const details = result["details"] as Record<string, unknown>;
    const items = details["items"] as Array<Record<string, unknown>>;
    assert.deepEqual(
      items.map((item) => [item["path"], item["status"]]),
      [
        ["sample.txt", "read"],
        ["sample.txt", "read"],
      ],
    );
    assert.equal(details["omitted"], 0);
  });

  test("three symbols of one file return their labelled bodies in order", async () => {
    const ranges: Record<string, readonly [number, number]> = { x: [1, 3], y: [5, 7], z: [9, 11] };
    const structural = fakeStructural({ search: (query) => symbolOutcome(query.term, ...ranges[query.term]!) });
    const tool = harness({
      authorization: () =>
        ({
          status: "authorized",
          tools: ["read"],
          providers: { structural, lazyIndex: false },
          defaults: { role: "default", modelProfile: "universal" },
        }) as never,
    });
    const result = await call(tool, {
      path: "symbols.ts",
      reads: [{ symbol: "x" }, { symbol: "y" }, { symbol: "z" }],
    });
    const text = textOf(result);
    assert.ok(text.indexOf("BODY_X") < text.indexOf("BODY_Y") && text.indexOf("BODY_Y") < text.indexOf("BODY_Z"), text);
    assert.match(text, /\[read 1\/3: symbols\.ts:1-3 \(symbol "x"\)\]/);
    assert.match(text, /\[read 3\/3: symbols\.ts:9-11 \(symbol "z"\)\]/);
    const details = result["details"] as { items: Array<Record<string, unknown>> };
    assert.deepEqual(
      details.items.map((item) => [item["status"], item["selector"], item["value"], item["startLine"], item["endLine"]]),
      [
        ["read", "symbol", "x", 1, 3],
        ["read", "symbol", "y", 5, 7],
        ["read", "symbol", "z", 9, 11],
      ],
    );
    assert.deepEqual(structural.searches.map((query) => query.term), ["x", "y", "z"]);
  });

  test("two JSON keys and two Markdown sections ride one call each", async () => {
    const keys = await call(harness(), {
      path: "settings.json",
      reads: [{ key: "/service/name" }, { key: "/service/retries" }],
    });
    const keyText = textOf(keys);
    assert.match(keyText, /\[read 1\/2: settings\.json \(key "\/service\/name"\)\]\n"widget-service"/);
    assert.match(keyText, /\[read 2\/2: settings\.json \(key "\/service\/retries"\)\]\n2/);
    const sections = await call(harness(), {
      path: "docs/handbook.md",
      reads: [{ section: "Alpha" }, { section: "Beta" }],
    });
    const sectionText = textOf(sections);
    assert.match(sectionText, /\[read 1\/2: docs\/handbook\.md \(section "Alpha"\)\]/);
    assert.ok(sectionText.includes("alpha body") && sectionText.includes("beta body"), sectionText);
    assert.ok(sectionText.indexOf("alpha body") < sectionText.indexOf("beta body"));
  });

  test("one operation behaves exactly like the corresponding single read", async () => {
    const tool = harness();
    const native = createReadToolDefinition(root);
    const ranged = await call(tool, { path: "sample.txt", reads: [{ offset: 10, limit: 3 }] });
    const theirs = await native.execute(
      "call-1",
      { path: "sample.txt", offset: 10, limit: 3 },
      undefined,
      undefined,
      toolContext() as never,
    );
    assert.deepEqual(ranged, theirs as unknown as Record<string, unknown>);
    // A selector in reads:[one] is byte-identical to the legacy top-level selector call.
    const viaReads = await call(tool, { path: "settings.json", reads: [{ key: "/service/name" }] });
    const viaLegacy = await call(tool, { path: "settings.json", key: "/service/name" });
    assert.deepEqual(viaReads, viaLegacy);
  });

  test("a runtime failure is one named item line, not a failed call", async () => {
    const text = textOf(
      await call(harness(), {
        path: "sample.txt",
        reads: [{ offset: 1, limit: 2 }, { offset: 99, limit: 1 }, { offset: 5, limit: 1 }],
      }),
    );
    assert.match(text, /\[read 1\/3: sample\.txt\]\nline 1/);
    assert.match(text, /\[read 2\/3: sample\.txt — not read: Offset 99 is beyond end of file/);
    assert.match(text, /\[read 3\/3: sample\.txt\]\nline 5/);
  });
});

describe("the multi-operation budget", () => {
  test("the byte budget omits whole later operations with a marked notice", async () => {
    const result = await call(harness(), {
      path: "big.txt",
      reads: [
        { offset: 1, limit: 200 },
        { offset: 201, limit: 200 },
      ],
    });
    const text = textOf(result);
    assert.match(text, /^\[read 1\/2: big\.txt\]/);
    assert.ok(
      text.includes(
        `[read: the batch budget of ${String(READ_BATCH_MAX_BYTES)} bytes was reached after 1 of 2 items; ` +
          "the rest was not returned. Call read again for the omitted operations.]",
      ),
      text.slice(-400),
    );
    assert.equal(text.includes("[read 2/2: big.txt]"), false, "nothing is cut mid-item");
    const details = result["details"] as Record<string, unknown>;
    assert.deepEqual(
      (details["items"] as Array<Record<string, unknown>>).map((item) => item["status"]),
      ["read", "not-read"],
    );
    assert.equal(details["omitted"], 1);
  });

  test("the first operation is returned even when its own block crosses the budget", async () => {
    const result = await call(harness(), {
      path: "big.txt",
      reads: [
        { offset: 1, limit: 400 },
        { offset: 1, limit: 1 },
      ],
    });
    const text = textOf(result);
    assert.match(text, /^\[read 1\/2: big\.txt\]/);
    assert.ok(Buffer.byteLength(text, "utf8") > READ_BATCH_MAX_BYTES, "one item alone may cross the budget");
    const details = result["details"] as Record<string, unknown>;
    assert.deepEqual(
      (details["items"] as Array<Record<string, unknown>>).map((item) => item["status"]),
      ["read", "not-read"],
    );
  });
});

describe("shape is validated before anything is read", () => {
  test("an empty reads list and an empty item say how to read the whole file", async () => {
    assert.equal(await rejection(harness(), { path: "sample.txt", reads: [] }), READ_BATCH_EMPTY_MESSAGE);
    assert.equal(await rejection(harness(), { path: "sample.txt", reads: [{}] }), readItemEmptyMessage(1));
    assert.equal(
      await rejection(harness(), { path: "sample.txt", reads: [{ outline: false }] }),
      readItemEmptyMessage(1),
    );
  });

  test("more than ten operations", async () => {
    const reads = Array.from({ length: READ_BATCH_MAX_ITEMS + 1 }, () => ({ offset: 1, limit: 1 }));
    assert.equal(await rejection(harness(), { path: "sample.txt", reads }), readBatchTooManyMessage());
  });

  test("a per-item path is the retired cross-file batch, refused by name", async () => {
    assert.equal(
      await rejection(harness(), {
        path: "sample.txt",
        reads: [{ path: "other.txt", offset: 1 }],
      } as unknown as ReadReplacementInput),
      readItemPathMessage(1),
    );
    assert.equal(
      await rejection(harness(), { reads: [{ path: "other.txt" }] } as unknown as ReadReplacementInput),
      readItemPathMessage(1),
      "even with no top-level path, the item path is named before the missing-path refusal",
    );
  });

  test("a legacy top-level field beside reads is refused by name, never merged or dropped", async () => {
    for (const field of ["offset", "limit", "section", "key", "symbol"] as const) {
      const params = { path: "sample.txt", reads: [{ offset: 1, limit: 1 }], [field]: field === "offset" ? 2 : "x" } as unknown as ReadReplacementInput;
      assert.equal(await rejection(harness(), params), readBatchFieldMessage(field), field);
    }
    assert.match(
      await rejection(harness(), { path: "sample.txt", reads: [{ offset: 1 }], outline: true }),
      /top-level "outline" cannot be combined with "reads"/,
    );
  });

  test("mixed forms, unknown fields and wrong types are whole-call refusals by name", async () => {
    const cases: Array<[string, unknown, string]> = [
      [
        "two selectors",
        [{ symbol: "x", section: "Alpha" }],
        'read: "symbol" and "section" are mutually exclusive; pass exactly one of them.',
      ],
      [
        "selector with paging",
        [{ key: "/service", limit: 2 }],
        'read: "key" cannot be combined with "limit"; a selector returns one whole current span, and offset/limit page a plain read only.',
      ],
      [
        "selector with outline",
        [{ section: "Alpha", outline: true }],
        'read: "reads" item 1: "outline" cannot be combined with "section"',
      ],
      ["unknown field", [{ offset: 1, units: "lines" }], 'read: "reads" item 1: unknown field "units"'],
      ["non-object item", ["sample.txt"], 'read: "reads" item 1 must be an object naming one operation.'],
      ["section empty", [{ section: "" }], 'read: "reads" item 1: "section" must be a non-empty string.'],
      ["key number", [{ key: 2 }], 'read: "reads" item 1: "key" must be a string.'],
      ["offset string", [{ offset: "2" }], 'read: "reads" item 1: "offset" must be a number.'],
      ["outline string", [{ outline: "yes" }], 'read: "reads" item 1: "outline" must be a boolean.'],
    ];
    for (const [label, reads, expected] of cases) {
      const params = { path: "sample.txt", reads } as unknown as ReadReplacementInput;
      const message = await rejection(harness(), params);
      assert.ok(message.startsWith(expected), `${label}: ${message}`);
    }
    // A valid first item does not save a call whose second item is mixed: nothing was read.
    assert.match(
      await rejection(harness(), {
        path: "sample.txt",
        reads: [{ offset: 1, limit: 1 }, { symbol: "x", key: "/a" }],
      }),
      /mutually exclusive/,
    );
  });

  test("reads without a path is refused in the host's missing-path words", async () => {
    const message = await rejection(harness(), { reads: [{ offset: 1, limit: 1 }] });
    assert.match(message, /^Validation failed for tool "read":\n  - path: missing/);
  });
});

describe("legacy normalization", () => {
  test("prepareArguments folds legacy top-level forms into reads:[one item] and leaves {path} alone", () => {
    assert.deepEqual(prepareReadReplacementArguments({ path: "a.ts" }), { path: "a.ts" });
    assert.deepEqual(prepareReadReplacementArguments({ path: "a.ts", offset: 10, limit: 3 }), {
      path: "a.ts",
      reads: [{ offset: 10, limit: 3 }],
    });
    assert.deepEqual(prepareReadReplacementArguments({ path: "a.md", section: "Intro" }), {
      path: "a.md",
      reads: [{ section: "Intro" }],
    });
    assert.deepEqual(prepareReadReplacementArguments({ path: "a.ts", outline: true }), {
      path: "a.ts",
      reads: [{ outline: true }],
    });
    assert.deepEqual(prepareReadReplacementArguments({ path: "a.ts", offset: 20, limit: 101, outline: true }), {
      path: "a.ts",
      reads: [{ offset: 20, limit: 101, outline: true }],
    });
    assert.deepEqual(prepareReadReplacementArguments({ path: "a.ts", outline: false }), { path: "a.ts" });
    // Mixed legacy and already-canonical forms are left for the handler to refuse by name.
    assert.deepEqual(prepareReadReplacementArguments({ path: "a.ts", section: "Intro", key: "/a" }), {
      path: "a.ts",
      section: "Intro",
      key: "/a",
    });
    assert.deepEqual(normalizeLegacyReadArguments({ path: "a.ts", reads: [{ offset: 1 }] }), {
      path: "a.ts",
      reads: [{ offset: 1 }],
    });
    // The registered tool carries the same hook the host calls before validation.
    assert.equal(harness().prepareArguments, prepareReadReplacementArguments);
  });

  test("a legacy range-plus-outline call outlines that window's symbols only (limit is a line count)", async () => {
    const text = textOf(
      await call(harness(), { path: "symbols.ts", offset: 5, limit: 3, outline: true }),
    );
    assert.equal(text.includes("BODY_Y"), false, text);
    assert.ok(text.includes("- 5-7 function y(): number"), text);
    assert.equal(text.includes("function x"), false, text);
    // offset+limit count semantics: offset 10 limit 50 covers lines 10..59, so the y window
    // (lines 5-7) is outside while z (9-11) intersects it but x (1-3) does not.
    const counted = textOf(
      await call(harness(), { path: "symbols.ts", reads: [{ offset: 10, limit: 50, outline: true }] }),
    );
    assert.ok(counted.includes("function z"), counted);
    assert.equal(counted.includes("function y"), false, counted);
    // An empty window answers honestly instead of inventing symbols.
    const empty = textOf(
      await call(harness(), { path: "symbols.ts", reads: [{ offset: 100, limit: 5, outline: true }] }),
    );
    assert.match(empty, /\(no symbols\)/);
  });
});
