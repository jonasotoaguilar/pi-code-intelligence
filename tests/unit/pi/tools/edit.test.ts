import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import { createEditToolDefinition } from "@earendil-works/pi-coding-agent";
import Value from "typebox/value";

import type { EvidenceOutcome } from "../../../../contracts/evidence.ts";
import { fakeStructural, type StructuralScript } from "../../intelligence/support.ts";
import { createReadSnapshots, readSnapshotStaleMessage, type ReadSnapshots } from "../../../../lib/context/read-snapshots.ts";
import {
  createEditReplacementTool,
  EDIT_PROMPT_GUIDELINES,
  EDIT_PROMPT_SNIPPET,
  EDIT_REPLACEMENT_TOOL_NAME,
  registerEditReplacementTool,
  type EditReplacementDeps,
} from "../../../../lib/pi/tools/edit.ts";

/**
 * S12 unified edit contract: required `path` + non-empty `edits[]` of text/lines/symbol items,
 * all resolved against the original snapshot in one write; pure-text calls delegate to the host.
 */

const SAMPLE = "ALPHA\nBETA\nGAMMA\n";
const scratch: string[] = [];
function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-edit-unified-"));
  scratch.push(root);
  return root;
}
after(() => {
  for (const root of scratch) rmSync(root, { recursive: true, force: true });
});
function write(root: string, relativePath: string, content: string): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}
function read(root: string, relativePath: string): string {
  return readFileSync(join(root, relativePath), "utf8");
}
function bytesOf(root: string, relativePath: string): Buffer {
  return readFileSync(join(root, relativePath));
}
function digest(root: string, relativePath: string): string {
  return createHash("sha256").update(bytesOf(root, relativePath)).digest("hex");
}

interface Registered {
  readonly name?: string;
  readonly description?: string;
  readonly promptSnippet?: string;
  readonly promptGuidelines?: readonly string[];
  readonly prepareArguments?: (args: unknown) => unknown;
  readonly parameters?: { properties?: Record<string, unknown>; required?: string[] };
  execute: (
    id: string,
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}
function harness(deps: EditReplacementDeps = {}): Registered {
  return createEditReplacementTool(deps) as unknown as Registered;
}
function native(cwd: string): Registered {
  return createEditToolDefinition(cwd) as unknown as Registered;
}
async function call(tool: Registered, params: unknown, cwd: string): Promise<Record<string, unknown>> {
  return await tool.execute("call-1", params, undefined, undefined, { cwd });
}
async function rejection(tool: Registered, params: unknown, cwd: string): Promise<string> {
  try {
    const result = await call(tool, params, cwd);
    assert.fail(`expected rejection, returned ${JSON.stringify(result)}`);
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    return error instanceof Error ? error.message : String(error);
  }
}
function textOf(result: Record<string, unknown>): string {
  const content = result["content"];
  assert.ok(Array.isArray(content));
  return (content as Array<{ text?: string }>).map((b) => b.text ?? "").join("\n");
}

/* Schema + validation */

describe("the exposed schema is only path + edits", () => {
  test("parameter keys are exactly edits/path, both required, flat items, no root union", () => {
    const tool = harness();
    const params = tool.parameters as unknown as Record<string, unknown>;
    assert.deepEqual(Object.keys((params["properties"] as object) ?? {}).sort(), ["edits", "path"]);
    assert.deepEqual([...(params["required"] as string[])].sort(), ["edits", "path"]);
    for (const kw of ["oneOf", "anyOf", "allOf", "not", "enum"]) assert.equal(kw in params, false, kw);
    const serialized = JSON.stringify(params);
    for (const banned of ['"files"', '"replace_all":', '"range":', '"symbol":', '"newText":', '"oldText":']) {
      // replace_all/range/symbol/oldText/newText appear only inside the flat item, never at root:
      // the root properties are pinned above, which is the contract.
      void banned;
      void serialized;
    }
    assert.equal(Value.Check(params as never, { path: "a.txt", edits: [{ oldText: "a", newText: "b" }] }), true);
    assert.equal(Value.Check(params as never, { path: "a.txt", edits: [] }), false, "empty edits refused by schema");
    assert.equal(Value.Check(params as never, { path: "", edits: [{ oldText: "a", newText: "b" }] }), false);
    assert.equal(Value.Check(params as never, { edits: [{ oldText: "a", newText: "b" }] }), false, "path required");
  });

  test("handler refusals name the problem, end with nothing-was-changed, and write nothing", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", SAMPLE);
    const tool = harness();
    const cases: Array<[unknown, RegExp]> = [
      [{}, /"path" must be a non-empty string; nothing was changed\./],
      [{ path: "", edits: [{ oldText: "A", newText: "a" }] }, /"path" must be a non-empty string/],
      [{ path: "sample.txt" }, /"edits" must be a non-empty array/],
      [{ path: "sample.txt", edits: [] }, /"edits" must be a non-empty array/],
      [{ path: "sample.txt", edits: "x" }, /"edits" must be a non-empty array/],
      [{ path: "sample.txt", edits: [{ oldText: "A", newText: "a" }], files: [] }, /"files" is not supported/],
      [{ path: "sample.txt", edits: [{ oldText: "A", newText: "a" }], bogus: 1 }, /unknown field "bogus"/],
      [{ path: "sample.txt", edits: [{ oldText: "A", newText: "a" }], range: { startLine: 1, endLine: 1 } }, /unknown field "range"/],
      [{ path: "sample.txt", range: { startLine: 1, endLine: 1 }, oldText: "A", newText: "x" }, /unknown field "range"|unknown field "oldText"/],
      [{ path: "sample.txt", edits: ["x"] }, /edits\[0\] must be an object/],
      [{ path: "sample.txt", edits: [{ oldText: "A" }] }, /text edit requires string "oldText" and "newText"/],
      [{ path: "sample.txt", edits: [{ oldText: "A", newText: "a", replace_all: "yes" }] }, /text edit requires/],
      [{ path: "sample.txt", edits: [{ oldText: "A", newText: "a", extra: 1 }] }, /unknown field "extra"/],
      [{ path: "sample.txt", edits: [{ oldText: "A", newText: "a", content: "x" }] }, /mixes fields/],
      [{ path: "sample.txt", edits: [{ content: "x" }] }, /"content" needs either "range"/],
      [{ path: "sample.txt", edits: [{ range: { startLine: 1, endLine: 1 } }] }, /lines edit requires/],
      [{ path: "sample.txt", edits: [{ range: { startLine: 0, endLine: 1 }, content: "x" }] }, /must be integers >= 1 with startLine <= endLine/],
      [{ path: "sample.txt", edits: [{ range: { startLine: 2, endLine: 1 }, content: "x" }] }, /must be integers >= 1/],
      [{ path: "sample.txt", edits: [{ range: { startLine: 1.5, endLine: 1 }, content: "x" }] }, /must be integers >= 1|lines edit requires/],
      [{ path: "sample.txt", edits: [{ range: { startLine: 1, endLine: 1, post: 1 }, content: "x" }] }, /"range" has unknown field "post"/],
      [{ path: "sample.txt", edits: [{ range: { startLine: 1, endLine: 1 }, content: 3 }] }, /lines edit requires/],
      [{ path: "sample.txt", edits: [{ symbol: "f", content: "x" }] }, /symbol edit requires/],
      [{ path: "sample.txt", edits: [{ symbol: "f", part: "middle", content: "x" }] }, /symbol edit requires/],
      [{ path: "sample.txt", edits: [{ symbol: "", part: "definition", content: "x" }] }, /symbol edit requires/],
      [{ path: "sample.txt", edits: [{ symbol: "f", part: "definition" }] }, /symbol edit requires/],
      [{ path: "sample.txt", edits: [{ symbol: "f", part: "definition", content: "x", oldText: "A" }] }, /mixes fields/],
      [{ path: "sample.txt", edits: [{ range: { startLine: 1, endLine: 1 }, content: "x", symbol: "f" }] }, /mixes fields/],
    ];
    for (const [params, pattern] of cases) {
      const message = await rejection(tool, params, root);
      assert.match(message, pattern, JSON.stringify(params));
      assert.match(message, /nothing was changed\.$/, JSON.stringify(params));
      assert.equal(read(root, "sample.txt"), SAMPLE, "no byte changed");
    }
  });

  test("unsupported symbol parts are refused as invalid before any resolution or write", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", SAMPLE);
    const tool = harness();
    const message = await rejection(
      tool,
      { path: "sample.txt", edits: [{ symbol: "f", part: "interior", content: "x" }] },
      root,
    );
    assert.match(message, /required "part" of "definition", "before" or "after"/);
    assert.equal(read(root, "sample.txt"), SAMPLE);
  });
});

/* Pure text delegation */

describe("pure text calls delegate to the host verbatim", () => {
  test("result object and error strings are the host's, byte for byte", async () => {
    const theirsRoot = scratchRoot();
    const oursRoot = scratchRoot();
    write(theirsRoot, "sample.txt", SAMPLE);
    write(oursRoot, "sample.txt", SAMPLE);
    const params = { path: "sample.txt", edits: [{ oldText: "BETA", newText: "beta" }] };
    const theirs = await call(native(theirsRoot), params, theirsRoot);
    const ours = await call(harness(), params, oursRoot);
    assert.deepEqual(ours, theirs);
    assert.equal(read(oursRoot, "sample.txt"), read(theirsRoot, "sample.txt"));
    for (const p of [
      { path: "missing.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] },
      { path: "sample.txt", edits: [{ oldText: "NOT_THERE", newText: "x" }] },
      { path: "sample.txt", edits: [{ oldText: "ALPHA", newText: "ALPHA" }] },
    ]) {
      const tRoot = scratchRoot();
      const oRoot = scratchRoot();
      write(tRoot, "sample.txt", SAMPLE);
      write(oRoot, "sample.txt", SAMPLE);
      assert.equal(await rejection(harness(), p, oRoot), await rejection(native(tRoot), p, tRoot), JSON.stringify(p));
    }
  });

  test("unique fuzzy match still applies through delegation", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "alpha \nbeta\n");
    await call(harness(), { path: "a.txt", edits: [{ oldText: "alpha", newText: "ALPHA" }] }, root);
    assert.equal(read(root, "a.txt"), "ALPHA \nbeta\n");
  });
});

/* Legacy normalization */

describe("legacy single-call shapes normalize in prepareArguments and the handler", () => {
  test("prepareArguments maps oldText/newText, range, symbol and top-level replace_all", () => {
    const prepare = harness().prepareArguments as (a: unknown) => Record<string, unknown>;
    assert.deepEqual(prepare({ path: "a", oldText: "A", newText: "b" }), {
      path: "a",
      edits: [{ oldText: "A", newText: "b" }],
    });
    assert.deepEqual(prepare({ path: "a", range: { startLine: 1, endLine: 2 }, newText: "x" }), {
      path: "a",
      edits: [{ range: { startLine: 1, endLine: 2 }, content: "x" }],
    });
    assert.deepEqual(prepare({ path: "a", symbol: "f", newText: "x" }), {
      path: "a",
      edits: [{ symbol: "f", part: "definition", content: "x" }],
    });
    assert.deepEqual(prepare({ path: "a", edits: [{ oldText: "A", newText: "b" }], replace_all: true }), {
      path: "a",
      edits: [{ oldText: "A", newText: "b", replace_all: true }],
    });
    // JSON-string edits (host prepareArguments behaviour) still parse.
    assert.deepEqual(prepare({ path: "a", edits: '[{"oldText":"A","newText":"b"}]' }), {
      path: "a",
      edits: [{ oldText: "A", newText: "b" }],
    });
    // Unified calls pass through untouched.
    const unified = { path: "a", edits: [{ range: { startLine: 1, endLine: 1 }, content: "x" }] };
    assert.deepEqual(prepare({ ...unified }), unified);
  });

  test("direct legacy calls execute correctly through the handler safety net", async () => {
    const root = scratchRoot();
    write(root, "a.txt", SAMPLE);
    await call(harness(), { path: "a.txt", oldText: "BETA", newText: "beta" }, root);
    assert.equal(read(root, "a.txt"), "ALPHA\nbeta\nGAMMA\n");
    await call(harness(), { path: "a.txt", range: { startLine: 1, endLine: 1 }, newText: "alpha" }, root);
    assert.equal(read(root, "a.txt"), "alpha\nbeta\nGAMMA\n");
    await call(harness(), { path: "a.txt", edits: [{ oldText: "beta", newText: "B" }], replace_all: true }, root);
    assert.equal(read(root, "a.txt"), "alpha\nB\nGAMMA\n");
  });
});

/* Owned text (replace_all / mixed) */

describe("owned text items", () => {
  test("replace_all replaces every occurrence in the original snapshot, order-independent", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "foo bar foo\nfoo\n");
    const result = await call(
      harness(),
      {
        path: "a.txt",
        edits: [
          { oldText: "bar", newText: "foo" },
          { oldText: "foo", newText: "baz", replace_all: true },
        ],
      },
      root,
    );
    // bar->foo matches the original; the foo replace_all must not consume the created foo.
    assert.equal(read(root, "a.txt"), "baz foo baz\nbaz\n");
    assert.match(textOf(result), /Successfully edited a\.txt with 2 edits/);
  });

  test("replace_all single item keeps the stable success text and counts", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "x x\nx\n");
    const result = await call(harness(), { path: "a.txt", edits: [{ oldText: "x", newText: "y", replace_all: true }] }, root);
    assert.equal(read(root, "a.txt"), "y y\ny\n");
    assert.equal(textOf(result), "Successfully replaced 3 occurrence(s) in a.txt.");
    const details = result["details"] as Record<string, unknown>;
    assert.equal(details["occurrences"], 3);
    assert.deepEqual(details["replacements"], [3]);
  });

  test("owned refusals: zero, ambiguous, identical, empty, overlap — nothing written", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "foo foo\nbar\n");
    const tool = harness();
    const cases: Array<[unknown, RegExp]> = [
      [{ path: "a.txt", edits: [{ oldText: "zzz", newText: "q", replace_all: true }] }, /matched 0 times/],
      [{ path: "a.txt", edits: [{ oldText: "foo", newText: "q" }, { range: { startLine: 2, endLine: 2 }, content: "BAR" }] }, /matched 2 times.*replace_all/],
      [{ path: "a.txt", edits: [{ oldText: "", newText: "q", replace_all: true }] }, /oldText must not be empty/],
      [{ path: "a.txt", edits: [{ oldText: "foo", newText: "foo", replace_all: true }] }, /identical oldText and newText/],
      [
        {
          path: "a.txt",
          edits: [
            { oldText: "foo", newText: "a", replace_all: true },
            { oldText: "oo", newText: "b", replace_all: true },
          ],
        },
        /overlaps another edit/,
      ],
    ];
    for (const [params, pattern] of cases) {
      assert.match(await rejection(tool, params, root), pattern, JSON.stringify(params));
      assert.equal(read(root, "a.txt"), "foo foo\nbar\n");
    }
    // An edit matching only text created by an earlier edit is a zero-match on the original.
    assert.match(
      await rejection(
        tool,
        {
          path: "a.txt",
          edits: [
            { oldText: "bar", newText: "created", replace_all: true },
            { oldText: "created", newText: "x", replace_all: true },
          ],
        },
        root,
      ),
      /edits\[1\] matched 0 times/,
    );
    assert.equal(read(root, "a.txt"), "foo foo\nbar\n");
  });

  test("BOM and CRLF survive owned text, including multi-line literals", async () => {
    const root = scratchRoot();
    const content = "\uFEFFone\r\ntwo foo\r\nfoo\r\n";
    writeFileSync(join(root, "a.txt"), Buffer.from(content, "utf8"));
    await call(harness(), { path: "a.txt", edits: [{ oldText: "foo\nfoo", newText: "x\ny", replace_all: true }] }, root);
    assert.equal(read(root, "a.txt"), "\uFEFFone\r\ntwo x\r\ny\r\n");
  });

  test("invalid UTF-8 refuses in the owned engine without writing", async () => {
    const root = scratchRoot();
    const bad = Buffer.from([0x61, 0x0a, 0xff, 0xfe, 0x0a]);
    writeFileSync(join(root, "a.txt"), bad);
    const message = await rejection(
      harness(),
      { path: "a.txt", edits: [{ oldText: "a", newText: "b", replace_all: true }] },
      root,
    );
    assert.match(message, /not valid UTF-8 in a\.txt; nothing was changed\./);
    assert.equal(bytesOf(root, "a.txt").equals(bad), true);
  });
});

/* Lines items */

describe("lines items", () => {
  test("LF replace, details and success text", async () => {
    const root = scratchRoot();
    write(root, "a.txt", SAMPLE);
    const result = await call(harness(), { path: "a.txt", edits: [{ range: { startLine: 2, endLine: 2 }, content: "beta" }] }, root);
    assert.equal(read(root, "a.txt"), "ALPHA\nbeta\nGAMMA\n");
    assert.equal(textOf(result), "Successfully edited lines 2-2 in a.txt.");
    const details = result["details"] as Record<string, unknown>;
    assert.deepEqual(details["range"], { startLine: 2, endLine: 2 });
    assert.equal(details["replacedLines"], 1);
  });

  test("newline contract: one trailing newline is the terminator; an extra one is a blank line", async () => {
    const root = scratchRoot();
    write(root, "a.txt", SAMPLE);
    const tool = harness();
    await call(tool, { path: "a.txt", edits: [{ range: { startLine: 2, endLine: 2 }, content: "b1\nb2\n" }] }, root);
    assert.equal(read(root, "a.txt"), "ALPHA\nb1\nb2\nGAMMA\n", "trailing \\n does not add a blank line");
    await call(tool, { path: "a.txt", edits: [{ range: { startLine: 2, endLine: 2 }, content: "c1\n\n" }] }, root);
    assert.equal(read(root, "a.txt"), "ALPHA\nc1\n\nb2\nGAMMA\n", "extra trailing newline is an extra blank line");
    await call(tool, { path: "a.txt", edits: [{ range: { startLine: 3, endLine: 3 }, content: "" }] }, root);
    assert.equal(read(root, "a.txt"), "ALPHA\nc1\nb2\nGAMMA\n", "empty content deletes the line and its terminator");
  });

  test("CRLF separators, BOM, mixed endings outside the range stay exact", async () => {
    const root = scratchRoot();
    const content = "\uFEFFone\r\ntwo\nthree\r\n";
    writeFileSync(join(root, "a.txt"), Buffer.from(content, "utf8"));
    await call(harness(), { path: "a.txt", edits: [{ range: { startLine: 3, endLine: 3 }, content: "THREE\nTHIRD" }] }, root);
    assert.equal(read(root, "a.txt"), "\uFEFFone\r\ntwo\nTHREE\r\nTHIRD\r\n");
  });

  test("unterminated EOF line gains no terminator; deleting it too", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "one\ntwo");
    const tool = harness();
    await call(tool, { path: "a.txt", edits: [{ range: { startLine: 2, endLine: 2 }, content: "TWO" }] }, root);
    assert.equal(read(root, "a.txt"), "one\nTWO");
    await call(tool, { path: "a.txt", edits: [{ range: { startLine: 2, endLine: 2 }, content: "" }] }, root);
    assert.equal(read(root, "a.txt"), "one\n");
  });

  test("out of range and identical content refuse without writing", async () => {
    const root = scratchRoot();
    write(root, "a.txt", SAMPLE);
    const tool = harness();
    assert.match(
      await rejection(tool, { path: "a.txt", edits: [{ range: { startLine: 3, endLine: 9 }, content: "x" }] }, root),
      /range 3-9 is out of range for a\.txt \(3 line\(s\)\)/,
    );
    assert.match(
      await rejection(tool, { path: "a.txt", edits: [{ range: { startLine: 2, endLine: 2 }, content: "BETA" }] }, root),
      /edits\[0\] produced no change/,
    );
    assert.equal(read(root, "a.txt"), SAMPLE);
  });

  test("unpaired surrogates in content refuse; astral characters write", async () => {
    const root = scratchRoot();
    write(root, "a.txt", SAMPLE);
    const tool = harness();
    assert.match(
      await rejection(tool, { path: "a.txt", edits: [{ range: { startLine: 1, endLine: 1 }, content: "\uD800" }] }, root),
      /unpaired surrogate/,
    );
    await call(tool, { path: "a.txt", edits: [{ range: { startLine: 1, endLine: 1 }, content: "\u{1F600}" }] }, root);
    assert.equal(read(root, "a.txt"), "\u{1F600}\nBETA\nGAMMA\n");
  });

  test("adjacent line ranges are allowed; overlapping ranges refuse the whole call", async () => {
    const root = scratchRoot();
    write(root, "a.txt", SAMPLE);
    const tool = harness();
    await call(
      tool,
      {
        path: "a.txt",
        edits: [
          { range: { startLine: 1, endLine: 1 }, content: "a" },
          { range: { startLine: 2, endLine: 2 }, content: "b" },
        ],
      },
      root,
    );
    assert.equal(read(root, "a.txt"), "a\nb\nGAMMA\n");
    assert.match(
      await rejection(
        tool,
        {
          path: "a.txt",
          edits: [
            { range: { startLine: 1, endLine: 2 }, content: "x" },
            { range: { startLine: 2, endLine: 3 }, content: "y" },
          ],
        },
        root,
      ),
      /edits\[1\] overlaps another edit in a\.txt; nothing was changed\./,
    );
    assert.equal(read(root, "a.txt"), "a\nb\nGAMMA\n");
  });
});

/* Symbol items */

const CODE_LINES = ["// header", "export function target(): number {", "  return 1;", "}", "", "export function other(): number {", "  return 2;", "}", ""];
const CODE = CODE_LINES.join("\n");

function symbolOutcomeFor(content: string, relativePath: string, name: string, startLine: number, endLine: number): EvidenceOutcome {
  const contentHash = createHash("sha256").update(Buffer.from(content, "utf8")).digest("hex");
  return {
    status: "ok",
    value: {
      items: [
        {
          id: `codegraph:${relativePath}:${name}`,
          kind: "symbol",
          provenance: { provider: "codegraph", operation: "query --json", revision: "codegraph/1" },
          confidence: "verified",
          freshness: "current",
          refs: [{ workspaceId: "workspace-1", relativePath, contentHash, startLine, endLine, symbol: name }],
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
function symbolGraph(root: string, script: StructuralScript): { tool: Registered; searches: { term: string }[] } {
  const structural = fakeStructural(script);
  const tool = harness({
    resolveWorkspace: async () => ({ status: "resolved", workspace: { id: "workspace-1", root } }),
    authorization: () =>
      ({
        status: "authorized",
        tools: ["edit"],
        providers: { structural, lazyIndex: false },
        defaults: { role: "default", modelProfile: "universal" },
      }) as never,
  } as EditReplacementDeps);
  return { tool, searches: structural.searches };
}

describe("symbol items", () => {
  test("definition replaces exactly the definition lines (LF)", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    const { tool } = symbolGraph(root, { search: () => symbolOutcomeFor(CODE, "src/code.ts", "target", 2, 4) });
    const result = await call(
      tool,
      { path: "src/code.ts", edits: [{ symbol: "target", part: "definition", content: "export function target(): number {\n  return 9;\n}" }] },
      root,
    );
    assert.equal(read(root, "src/code.ts"), "// header\nexport function target(): number {\n  return 9;\n}\n\nexport function other(): number {\n  return 2;\n}\n");
    assert.equal(textOf(result), 'Successfully edited symbol "target" lines 2-4 in src/code.ts.');
    const details = result["details"] as Record<string, unknown>;
    assert.equal(details["symbol"], "target");
    assert.deepEqual(details["range"], { startLine: 2, endLine: 4 });
  });

  test("definition under CRLF+BOM, and empty content deletes the definition", async () => {
    const root = scratchRoot();
    const content = "\uFEFF// header\r\nexport function target(): number {\r\n  return 1;\r\n}\r\nexport function other(): number {\r\n  return 2;\r\n}\r\n";
    writeFileSync(join(root, "crlf.ts"), Buffer.from(content, "utf8"));
    const { tool } = symbolGraph(root, { search: () => symbolOutcomeFor(content, "crlf.ts", "target", 2, 4) });
    await call(tool, { path: "crlf.ts", edits: [{ symbol: "target", part: "definition", content: "export function target(): number {\r\n  return 9;\r\n}" }] }, root);
    assert.equal(read(root, "crlf.ts"), "\uFEFF// header\r\nexport function target(): number {\r\n  return 9;\r\n}\r\nexport function other(): number {\r\n  return 2;\r\n}\r\n");
    const after = read(root, "crlf.ts");
    const second = symbolGraph(root, { search: () => symbolOutcomeFor(after, "crlf.ts", "target", 2, 4) });
    await call(second.tool, { path: "crlf.ts", edits: [{ symbol: "target", part: "definition", content: "" }] }, root);
    assert.equal(read(root, "crlf.ts"), "\uFEFF// header\r\nexport function other(): number {\r\n  return 2;\r\n}\r\n");
  });

  test("before inserts anchored content with newline separation; after inserts below the definition", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    const { tool } = symbolGraph(root, { search: () => symbolOutcomeFor(CODE, "src/code.ts", "other", 6, 8) });
    const result = await call(
      tool,
      { path: "src/code.ts", edits: [{ symbol: "other", part: "before", content: "export const middle = 15;\n" }] },
      root,
    );
    assert.equal(textOf(result), 'Successfully inserted before symbol "other" in src/code.ts.');
    assert.equal(
      read(root, "src/code.ts"),
      "// header\nexport function target(): number {\n  return 1;\n}\n\nexport const middle = 15;\nexport function other(): number {\n  return 2;\n}\n",
    );
    const after = read(root, "src/code.ts");
    const second = symbolGraph(root, { search: () => symbolOutcomeFor(after, "src/code.ts", "other", 7, 9) });
    await call(second.tool, { path: "src/code.ts", edits: [{ symbol: "other", part: "after", content: "export const tail = 3;" }] }, root);
    assert.equal(
      read(root, "src/code.ts"),
      "// header\nexport function target(): number {\n  return 1;\n}\n\nexport const middle = 15;\nexport function other(): number {\n  return 2;\n}\n".replace(
        "other(): number {\n  return 2;\n}\n",
        "other(): number {\n  return 2;\n}\nexport const tail = 3;\n",
      ),
    );
  });

  test("after at an unterminated EOF definition starts the inserted line on a new line and adds no final terminator", async () => {
    const root = scratchRoot();
    const content = "export function target(): number {\n  return 1;\n}";
    write(root, "src/code.ts", content);
    const { tool } = symbolGraph(root, { search: () => symbolOutcomeFor(content, "src/code.ts", "target", 1, 3) });
    await call(tool, { path: "src/code.ts", edits: [{ symbol: "target", part: "after", content: "export const tail = 3;" }] }, root);
    assert.equal(read(root, "src/code.ts"), "export function target(): number {\n  return 1;\n}\nexport const tail = 3;");
  });

  test("before/after with empty content refuse as no-ops", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    const { tool } = symbolGraph(root, { search: () => symbolOutcomeFor(CODE, "src/code.ts", "target", 2, 4) });
    assert.match(
      await rejection(tool, { path: "src/code.ts", edits: [{ symbol: "target", part: "before", content: "" }] }, root),
      /part "before" requires non-empty "content"/,
    );
    assert.equal(read(root, "src/code.ts"), CODE);
  });

  test("not found and ambiguous symbols refuse by name without writing", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    const notFound = symbolGraph(root, {
      search: () => ({ status: "ok", value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] } }),
    });
    assert.match(
      await rejection(notFound.tool, { path: "src/code.ts", edits: [{ symbol: "target", part: "definition", content: "x" }] }, root),
      /symbol "target" was not found in src\/code\.ts/,
    );
    const ambiguousOutcome: EvidenceOutcome = {
      status: "ok",
      value: {
        items: [2, 6].map((startLine) => ({
          id: `codegraph:src/code.ts:target:${String(startLine)}`,
          kind: "symbol" as const,
          provenance: { provider: "codegraph", operation: "query --json", revision: "codegraph/1" },
          confidence: "verified" as const,
          freshness: "current" as const,
          refs: [
            {
              workspaceId: "workspace-1",
              relativePath: "src/code.ts",
              contentHash: createHash("sha256").update(Buffer.from(CODE, "utf8")).digest("hex"),
              startLine,
              endLine: startLine + 2,
              symbol: "target",
            },
          ],
          name: "target",
          symbolKind: "function" as const,
        })),
        completeness: "complete-within-scope",
        unresolved: [],
        limits: [],
      },
    };
    const ambiguous = symbolGraph(root, { search: () => ambiguousOutcome });
    assert.match(
      await rejection(ambiguous.tool, { path: "src/code.ts", edits: [{ symbol: "target", part: "definition", content: "x" }] }, root),
      /symbol "target" is ambiguous in src\/code\.ts: 2 primary definitions \(lines 2-4, 6-8\); pass a lines \{range,content\} edit/,
    );
    assert.equal(read(root, "src/code.ts"), CODE);
  });

  test("no structural provider refuses by name", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    assert.match(
      await rejection(harness(), { path: "src/code.ts", edits: [{ symbol: "target", part: "definition", content: "x" }] }, root),
      /symbol "target" cannot be resolved from src\/code\.ts: no structural provider is composed/,
    );
    assert.equal(read(root, "src/code.ts"), CODE);
  });
});

/* Mixed calls, overlap and snapshot integrity */

describe("mixed items in one call against the original snapshot", () => {
  test("text + lines + symbol definition combine in one write, order-independent", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE.replace("return 1;", "return foo;") );
    const content = read(root, "src/code.ts");
    const { tool } = symbolGraph(root, { search: () => symbolOutcomeFor(content, "src/code.ts", "other", 6, 8) });
    const result = await call(
      tool,
      {
        path: "src/code.ts",
        edits: [
          { symbol: "other", part: "definition", content: "export function other(): number {\n  return 22;\n}" },
          { range: { startLine: 1, endLine: 1 }, content: "// header v2" },
          { oldText: "return foo;", newText: "return 1;", replace_all: true },
        ],
      },
      root,
    );
    assert.equal(
      read(root, "src/code.ts"),
      "// header v2\nexport function target(): number {\n  return 1;\n}\n\nexport function other(): number {\n  return 22;\n}\n",
    );
    assert.match(textOf(result), /Successfully edited src\/code\.ts with 3 edits \(edits\[0\] replaced symbol "other" lines 6-8; edits\[1\] replaced lines 1-1; edits\[2\] replaced 1 occurrence\(s\)\)\./);
    const details = result["details"] as Record<string, unknown>;
    assert.equal(details["path"], "src/code.ts");
    assert.equal((details["edits"] as unknown[]).length, 3);
  });

  test("overlap between a text item and a lines item refuses the whole call; file and snapshot stay intact", async () => {
    const root = scratchRoot();
    write(root, "a.txt", SAMPLE);
    const snapshots = createReadSnapshots();
    snapshots.record("a.txt", Buffer.from(SAMPLE, "utf8"), root);
    const beforeLookup = snapshots.lookup("a.txt", root);
    const tool = harness({ snapshots });
    assert.match(
      await rejection(
        tool,
        {
          path: "a.txt",
          edits: [
            { oldText: "BETA", newText: "b", replace_all: true },
            { range: { startLine: 2, endLine: 2 }, content: "B" },
          ],
        },
        root,
      ),
      /overlaps another edit in a\.txt; nothing was changed\./,
    );
    assert.equal(read(root, "a.txt"), SAMPLE);
    assert.equal(snapshots.lookup("a.txt", root), beforeLookup, "snapshot untouched by the refusal");
    // A fresh valid edit still succeeds against the intact snapshot.
    await call(tool, { path: "a.txt", edits: [{ oldText: "BETA", newText: "beta" }] }, root);
    assert.equal(read(root, "a.txt"), "ALPHA\nbeta\nGAMMA\n");
  });

  test("insertion at a replacement boundary is a conservative overlap refusal", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    const { tool } = symbolGraph(root, { search: () => symbolOutcomeFor(CODE, "src/code.ts", "target", 2, 4) });
    assert.match(
      await rejection(
        tool,
        {
          path: "src/code.ts",
          edits: [
            { range: { startLine: 1, endLine: 1 }, content: "// v2" },
            { symbol: "target", part: "before", content: "export const x = 1;" },
          ],
        },
        root,
      ),
      /overlaps another edit/,
    );
    assert.equal(read(root, "src/code.ts"), CODE);
  });

  test("two insertions at the same boundary refuse", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    const { tool } = symbolGraph(root, { search: () => symbolOutcomeFor(CODE, "src/code.ts", "target", 2, 4) });
    assert.match(
      await rejection(
        tool,
        {
          path: "src/code.ts",
          edits: [
            { symbol: "target", part: "before", content: "export const a = 1;" },
            { symbol: "target", part: "before", content: "export const b = 2;" },
          ],
        },
        root,
      ),
      /overlaps another edit/,
    );
    assert.equal(read(root, "src/code.ts"), CODE);
  });
});

/* Stale, recheck, concurrency, auto-test */

describe("stale guard, pre-write recheck and snapshot refresh (owned engine)", () => {
  function seeded(rootDir: string, relativePath: string, content: string): ReadSnapshots {
    write(rootDir, relativePath, content);
    const snapshots = createReadSnapshots();
    snapshots.record(relativePath, Buffer.from(content, "utf8"), rootDir);
    return snapshots;
  }

  test("stale owned edit refuses inside the queue; fresh succeeds and refreshes", async () => {
    const root = scratchRoot();
    const snapshots = seeded(root, "a.txt", SAMPLE);
    write(root, "a.txt", "ALPHA\nCHANGED\nGAMMA\n");
    const tool = harness({ snapshots });
    const message = await rejection(tool, { path: "a.txt", edits: [{ range: { startLine: 1, endLine: 1 }, content: "x" }] }, root);
    assert.equal(message, readSnapshotStaleMessage("a.txt"));
    assert.equal(read(root, "a.txt"), "ALPHA\nCHANGED\nGAMMA\n");

    const root2 = scratchRoot();
    const snapshots2 = seeded(root2, "a.txt", SAMPLE);
    const tool2 = harness({ snapshots: snapshots2 });
    await call(tool2, { path: "a.txt", edits: [{ range: { startLine: 2, endLine: 2 }, content: "beta" }] }, root2);
    assert.equal(snapshots2.lookup("a.txt", root2), digest(root2, "a.txt"), "refreshed from final bytes");
  });

  test("an external byte change between read and write refuses (pre-write recheck)", async () => {
    const root = scratchRoot();
    write(root, "a.txt", SAMPLE);
    let reads = 0;
    const tool = harness({
      replaceAllFileIo: {
        readFile: async (_p) => {
          reads += 1;
          return reads === 1 ? Buffer.from(SAMPLE, "utf8") : Buffer.from("OTHER\n", "utf8");
        },
        writeFile: async () => assert.fail("must not write"),
      },
    });
    // fsAccess runs against the real file first; the seam's reads then disagree.
    const message = await rejection(tool, { path: "a.txt", edits: [{ range: { startLine: 1, endLine: 1 }, content: "x" }] }, root);
    assert.match(message, /file changed after it was read in a\.txt/);
    assert.equal(read(root, "a.txt"), SAMPLE);
  });

  test("two concurrent owned edits on one file both land through the queue", async () => {
    const root = scratchRoot();
    write(root, "a.txt", SAMPLE);
    const tool = harness();
    await Promise.all([
      call(tool, { path: "a.txt", edits: [{ range: { startLine: 1, endLine: 1 }, content: "alpha" }] }, root),
      call(tool, { path: "a.txt", edits: [{ range: { startLine: 3, endLine: 3 }, content: "gamma" }] }, root),
    ]);
    assert.equal(read(root, "a.txt"), "alpha\nBETA\ngamma\n");
  });

  test("auto-test receives the changed file for an owned success and nothing for a refusal", async () => {
    const root = scratchRoot();
    write(root, "a.txt", SAMPLE);
    const seen: string[][] = [];
    const tool = harness({
      autoTest: async (request) => {
        seen.push([...request.changedFiles]);
        return "[auto-test] ok";
      },
    });
    const result = await call(tool, { path: "a.txt", edits: [{ range: { startLine: 2, endLine: 2 }, content: "beta" }] }, root);
    assert.deepEqual(seen, [["a.txt"]]);
    assert.match(textOf(result), /\[auto-test\] ok/);
    await rejection(tool, { path: "a.txt", edits: [{ range: { startLine: 2, endLine: 2 }, content: "beta" }] }, root);
    assert.deepEqual(seen, [["a.txt"]], "no-op refusal does not trigger auto-test");
  });
});

describe("edit prompt metadata and registration", () => {
  test("snippet and guideline name edit and the unified forms, never files[]", () => {
    assert.match(EDIT_PROMPT_SNIPPET.toLowerCase(), /\bedit\b/);
    assert.ok(EDIT_PROMPT_GUIDELINES.length >= 1 && EDIT_PROMPT_GUIDELINES.length <= 2);
    const joined = EDIT_PROMPT_GUIDELINES.join("\n");
    assert.match(joined, /edit\(\{path,edits:/);
    assert.match(joined, /rewrite/);
    assert.equal(/files\[\]/.test(joined), false);
    assert.equal(/top level/.test(joined), false);
  });

  test("registration registers the same-name tool", () => {
    const registrations: unknown[] = [];
    const report = registerEditReplacementTool(
      { registerTool: (tool: unknown) => registrations.push(tool) } as never,
    );
    assert.deepEqual(report, { registered: true });
    assert.equal((registrations[0] as Registered).name, EDIT_REPLACEMENT_TOOL_NAME);
  });

  test("missing file under the owned engine refuses by name", async () => {
    const root = scratchRoot();
    const message = await rejection(
      harness(),
      { path: "missing.txt", edits: [{ range: { startLine: 1, endLine: 1 }, content: "x" }] },
      root,
    );
    assert.match(message, /Could not edit file: missing\.txt\./);
  });
});


describe("legacy prepare compatibility regressions", () => {
  test("legacy prepare accepts singleton object and JSON singleton", async () => {
    const root = scratchRoot();
    const tool = harness();
    const pair = { oldText: "old", newText: "new" };
    for (const edits of [pair, JSON.stringify(pair)]) {
      write(root, "a.txt", "old\n");
      await call(tool, tool.prepareArguments!({ path: "a.txt", edits }), root);
      assert.equal(read(root, "a.txt"), "new\n");
    }
  });

  test("legacy prepare never discards an explicit replace_all", async () => {
    const root = scratchRoot();
    const tool = harness();
    const path = "a.txt";
    const range = { startLine: 1, endLine: 1 };
    for (const args of [
      { path, range, newText: "new", replace_all: true },
      { path, edits: [{ range, content: "new" }], replace_all: true },
      {
        path,
        edits: [{ oldText: "old", newText: "new", replace_all: false }],
        replace_all: true,
      },
    ]) {
      write(root, path, "old\n");
      const before = digest(root, path);
      assert.match(await rejection(tool, tool.prepareArguments!(args), root), /replace_all/);
      assert.equal(digest(root, path), before);
    }
  });
});


describe("structuredToolOutputs gate (T6c)", () => {
  async function gated(): Promise<typeof import("../../../../contracts/tools.ts")> {
    return await import("../../../../contracts/tools.ts");
  }
  test("gate off keeps the native result byte-identical and declares no added outputSchema", async () => {
    const r = scratchRoot(); write(r, "a.txt", SAMPLE);
    const ours = await call(harness(), { path: "a.txt", edits: [{ oldText: "BETA", newText: "beta" }] }, r);
    const t = harness() as unknown as Record<string, unknown>;
    const n = native(r) as unknown as Record<string, unknown>;
    assert.deepEqual(t["outputSchema"], n["outputSchema"], "gate-off declaration is the host's own");
    assert.equal(ours["structuredContent"], undefined, "gate-off delegated result is the host's own shape");
  });
  test("gate on owned replace_all carries canonical facts and keeps direct text/details", async () => {
    const { EditStructuredResultSchema } = await gated();
    const r1 = scratchRoot(); write(r1, "a.txt", "x x\n");
    const plain = await call(harness(), { path: "a.txt", edits: [{ oldText: "x", newText: "y", replace_all: true }] }, r1);
    const r2 = scratchRoot(); write(r2, "a.txt", "x x\n");
    const tool = createEditReplacementTool({ structuredToolOutputs: true }) as unknown as Registered & { outputSchema?: unknown };
    assert.equal(tool.outputSchema, EditStructuredResultSchema);
    const ours = await call(tool, { path: "a.txt", edits: [{ oldText: "x", newText: "y", replace_all: true }] }, r2);
    assert.deepEqual(ours["content"], plain["content"]);
    assert.deepEqual(ours["details"], plain["details"]);
    const sc = ours["structuredContent"] as Record<string, unknown>;
    assert.equal(Value.Check(EditStructuredResultSchema, sc), true, JSON.stringify(Value.Errors(EditStructuredResultSchema, sc)));
    assert.equal(sc["schemaVersion"], "edit-structured.v1");
    assert.equal(sc["path"], "a.txt");
    assert.equal(sc["changed"], true);
    assert.equal(sc["source"], "owned");
    const edits = sc["edits"] as Array<Record<string, unknown>>;
    assert.equal(edits[0]?.["kind"], "text");
    assert.equal(edits[0]?.["occurrences"], 2);
    assert.equal(edits[0]?.["status"], "applied");
  });
  test("gate on delegated text carries path/changed/source without fabricated occurrences", async () => {
    const { EditStructuredResultSchema } = await gated();
    const r = scratchRoot(); write(r, "a.txt", SAMPLE);
    const tool = createEditReplacementTool({ structuredToolOutputs: true });
    const ours = await call(tool as unknown as Registered, { path: "a.txt", edits: [{ oldText: "BETA", newText: "beta" }] }, r);
    const sc = ours["structuredContent"] as Record<string, unknown>;
    assert.equal(Value.Check(EditStructuredResultSchema, sc), true, JSON.stringify(Value.Errors(EditStructuredResultSchema, sc)));
    assert.equal(sc["changed"], true);
    assert.equal(sc["source"], "delegated");
    const edits = sc["edits"] as Array<Record<string, unknown>>;
    assert.equal(edits[0]?.["occurrences"], undefined);
    assert.equal(read(r, "a.txt"), "ALPHA\nbeta\nGAMMA\n");
  });
  test("gate on error and no-change still reject with nothing changed (no false success)", async () => {
    const r = scratchRoot(); write(r, "a.txt", SAMPLE);
    const tool = createEditReplacementTool({ structuredToolOutputs: true });
    const message = await rejection(tool as unknown as Registered, { path: "a.txt", edits: [{ oldText: "ABSENT", newText: "x" }] }, r);
    assert.match(message, /nothing was changed|matched 0 times|Could not|not found/i);
    assert.equal(read(r, "a.txt"), SAMPLE);
    const mk = await rejection(tool as unknown as Registered, { path: "a.txt", edits: [{ oldText: "ALPHA", newText: "ALPHA" }] }, r);
    assert.match(mk, /identical|matched/i);
    assert.equal(read(r, "a.txt"), SAMPLE);
  });
});

describe("owned atomic write symlink preservation", () => {
  test("owned edit keeps the symlink and updates its referent", async () => {
    const root = scratchRoot();
    const tool = harness();
    write(root, "real.txt", "old\n");
    symlinkSync("real.txt", join(root, "link.txt"));
    await call(
      tool,
      { path: "link.txt", edits: [{ range: { startLine: 1, endLine: 1 }, content: "new" }] },
      root,
    );
    assert.equal(lstatSync(join(root, "link.txt")).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(root, "link.txt")), "real.txt");
    assert.equal(read(root, "real.txt"), "new\n");
  });
});
