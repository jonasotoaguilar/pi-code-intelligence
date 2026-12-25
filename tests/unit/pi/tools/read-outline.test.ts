import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";

import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";

import type { EvidenceOutcome } from "../../../../contracts/evidence.ts";
import {
  createDeliveredFunctions,
  fingerprintDeliveredLines,
  splitDeliveredLines,
  type DeliveredFunctions,
} from "../../../../lib/context/delivered-functions.ts";
import {
  createReadReplacementTool,
  readOutlineGrammarUnavailableMessage,
  type ReadReplacementInput,
} from "../../../../lib/pi/tools/read.ts";
import { createReadSnapshots, READ_SNAPSHOT_MAX_BYTES, type ReadSnapshots } from "../../../../lib/context/read-snapshots.ts";
import {
  buildExplicitReadOutline,
  buildReadOutlineFooter,
  capturedBytes,
  extractSymbols,
  extractSymbolsDetailed,
  createReadCapture,
  langForReadPath,
  READ_OUTLINE_MARKER,
  READ_OUTLINE_MAX_CAPTURE_BYTES,
  teeReadChunks,
} from "../../../../lib/pi/tools/read-outline.ts";
import * as explicitOutlineModule from "../../../../lib/pi/tools/read-outline.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";
import { fakeStructural, type StructuralScript } from "../../intelligence/support.ts";

/**
 * Bounded continuation for a truncated plain read (S1–S3, T1): when the host itself truncates a
 * full-file direct read of a supported TS/JS file, the model text gains a compact structural map
 * of the omitted tail computed from the exact bytes the host streamed. Every other shape — small,
 * paged, selector, batch, nested, unsupported, over-cap, undecodable, unparseable — is the host's
 * result byte for byte, details and structuredContent included.
 */

let root = "";

before(() => {
  root = mkdtempSync(join(tmpdir(), "pi-read-outline-"));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(relativePath: string, content: string | Buffer): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function resolved(): WorkspaceResolution {
  return { status: "resolved", workspace: { id: "workspace-1", root } };
}

function toolContext(extra: Record<string, unknown> = {}): unknown {
  return {
    cwd: root,
    sessionManager: { getSessionId: () => "session-outline", getLeafId: () => "leaf-outline" },
    isProjectTrusted: () => false,
    ...extra,
  };
}

interface Registered {
  execute: (
    id: string,
    params: ReadReplacementInput,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

function harness(authorization?: () => never, delivered?: DeliveredFunctions, snapshots?: ReadSnapshots): Registered {
  return createReadReplacementTool({
    resolveWorkspace: async () => resolved(),
    ...(authorization === undefined ? {} : { authorization: authorization as never }),
    ...(delivered === undefined ? {} : { delivered }),
    ...(snapshots === undefined ? {} : { snapshots }),
  }) as unknown as Registered;
}

async function call(
  tool: Registered,
  params: ReadReplacementInput,
  ctx: unknown = toolContext(),
): Promise<Record<string, unknown>> {
  return await tool.execute("call-1", params, undefined, undefined, ctx);
}

function textOf(result: Record<string, unknown>): string {
  const content = result["content"];
  assert.ok(Array.isArray(content), "the result carries content blocks");
  return (content as Array<{ text?: string }>).map((block) => block.text ?? "").join("\n");
}

async function nativeCall(params: ReadReplacementInput): Promise<Record<string, unknown>> {
  const native = createReadToolDefinition(root);
  return (await native.execute("call-1", params as never, undefined, undefined, toolContext() as never)) as unknown as Record<
    string,
    unknown
  >;
}

/** A symbol the fixture declares after the host's 2000-line cap, with its exact lines (1-based). */
interface KnownSymbol {
  readonly name: string;
  readonly kind: string;
  readonly startLine: number;
  readonly endLine: number;
}

/**
 * A 2100-line file: an early symbol, one straddling the shown window (starts inside it, ends past
 * it), and several wholly in the omitted tail. Filler is comments, so indices are exact.
 */
function largeSource(): { text: string; symbols: KnownSymbol[] } {
  const total = 2100;
  const lines: string[] = Array.from({ length: total }, (_line, index) => `// filler ${String(index + 1)}`);
  const symbols: KnownSymbol[] = [];
  const place = (start: number, body: string[], kind: string, name: string): void => {
    body.forEach((line, offset) => {
      lines[start - 1 + offset] = line;
    });
    symbols.push({ name, kind, startLine: start, endLine: start + body.length - 1 });
  };
  place(10, ["export function earlyShown(): number {", "  return 1;", "}"], "function", "earlyShown");
  place(
    1998,
    [
      "export function straddlingTail(value: number): number {",
      "  // inside the shown window at its start",
      "  return value + 1;",
      "  // past the window begins at line 2001",
      "  return value + 2;",
      "}",
    ],
    "function",
    "straddlingTail",
  );
  place(2010, ["export interface TailInterface {", "  readonly id: string;", "}"], "interface", "TailInterface");
  place(
    2020,
    [
      "export class TailClass {",
      "  // a class in the tail",
      "  tailMethod(input: string): string {",
      "    return input;",
      "  }",
      "}",
    ],
    "class",
    "TailClass",
  );
  symbols.push({ name: "tailMethod", kind: "method", startLine: 2022, endLine: 2024 });
  place(2035, ["export type TailType = {", "  readonly value: string;", "};"], "type", "TailType");
  place(2040, ["export enum TailEnum {", "  Alpha,", "  Beta,", "}"], "enum", "TailEnum");
  place(2050, ["export const tailArrow = (value: number): number => value + 1;"], "function", "tailArrow");
  place(
    2060,
    ["export const tailFn = function (value: number): number {", "  return value;", "};"],
    "function",
    "tailFn",
  );
  return { text: `${lines.join("\n")}\n`, symbols };
}

/** The same shape in plain JavaScript, for the `.mjs` grammar: no types, no interfaces. */
function jsLargeSource(): string {
  const lines: string[] = Array.from({ length: 2100 }, (_line, index) => `// filler ${String(index + 1)}`);
  const put = (start: number, body: string[]): void => {
    body.forEach((line, offset) => {
      lines[start - 1 + offset] = line;
    });
  };
  put(1998, [
    "export function straddlingTail(value) {",
    "  // inside the shown window at its start",
    "  return value + 1;",
    "  // past the window begins at line 2001",
    "  return value + 2;",
    "}",
  ]);
  put(2050, ["export const tailArrow = (value) => value + 1;"]);
  return `${lines.join("\n")}\n`;
}

function entryLine(symbol: KnownSymbol): string {
  return `- ${String(symbol.startLine)}-${String(symbol.endLine)} ${symbol.kind} ${symbol.name}`;
}

const SMALL = "export function smallShown(): number {\n  return 42;\n}\n";

describe("a truncated plain direct read gains a bounded structural continuation", () => {
  before(() => {
    const { text } = largeSource();
    write("big.ts", text);
    write("big.mjs", jsLargeSource());
    write("big.txt", text);
    write("small.ts", SMALL);
  });

  test("the omitted tail is mapped with exact ranges after the host notice, details stay native", async () => {
    const { symbols } = largeSource();
    const ours = await call(harness(), { path: "big.ts" });
    const theirs = await nativeCall({ path: "big.ts" });
    const oursText = textOf(ours);
    const nativeTextValue = textOf(theirs);
    assert.equal((theirs["details"] as { truncation?: { truncated?: unknown } }).truncation?.truncated, true);
    assert.match(nativeTextValue, /Use offset=2001 to continue\./);
    // The host bytes come first, untouched; the map follows them.
    assert.equal(oursText.startsWith(nativeTextValue), true, "the map rewrote the host bytes");
    const footer = oursText.slice(nativeTextValue.length);
    assert.match(footer, new RegExp(READ_OUTLINE_MARKER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    for (const symbol of symbols.filter((entry) => entry.name !== "earlyShown")) {
      assert.ok(footer.includes(entryLine(symbol)), `missing ${entryLine(symbol)} in:\n${footer}`);
    }
    assert.equal(footer.includes("earlyShown"), false, "a wholly shown symbol was mapped");
    assert.match(footer, /next offset=2001/);
    // Programmatic surface is the host's own, byte for byte.
    assert.deepEqual(ours["details"], theirs["details"]);
    assert.deepEqual(ours["structuredContent"], theirs["structuredContent"]);
    assert.equal(ours["isError"], theirs["isError"]);
  });

  test("a .mjs file maps through the JavaScript grammar", async () => {
    const text = textOf(await call(harness(), { path: "big.mjs" }));
    assert.ok(text.includes(entryLine({ name: "straddlingTail", kind: "function", startLine: 1998, endLine: 2003 })), text.slice(-800));
    assert.match(text, /next offset=2001/);
  });

  test("every supported extension maps through its grammar", async () => {
    const tsText = largeSource().text;
    const jsText = jsLargeSource();
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["big.mts", tsText],
      ["big.cts", tsText],
      ["big.tsx", tsText],
      ["big.jsx", jsText],
      ["big.js", jsText],
      ["big.cjs", jsText],
    ];
    for (const [name, source] of cases) {
      write(name, source);
      const text = textOf(await call(harness(), { path: name }));
      assert.ok(text.includes(READ_OUTLINE_MARKER), `${name}: no outline in ${text.slice(-300)}`);
      assert.ok(
        text.includes(entryLine({ name: "straddlingTail", kind: "function", startLine: 1998, endLine: 2003 })),
        `${name}: straddling symbol missing`,
      );
      assert.match(text, /next offset=2001/, name);
    }
  });

  test("a byte-cap truncation maps the tail after the shown lines", async () => {
    const wide = `// ${"x".repeat(1300)}`;
    const lines: string[] = ["// wide head", ...Array.from({ length: 60 }, () => wide)];
    lines.push("export function afterByteCap(): void {", "  // tail", "}");
    write("wide.ts", `${lines.join("\n")}\n`);
    const ours = await call(harness(), { path: "wide.ts" });
    const theirs = await nativeCall({ path: "wide.ts" });
    const truncation = (theirs["details"] as { truncation: { truncatedBy: string; outputLines: number } }).truncation;
    assert.equal(truncation.truncatedBy, "bytes");
    const text = textOf(ours);
    assert.ok(text.startsWith(textOf(theirs)), "the byte-capped host bytes were rewritten");
    assert.ok(text.includes(`- 62-64 function afterByteCap(): void`), text.slice(-500));
    assert.ok(text.includes(`next offset=${String(truncation.outputLines + 1)}`), text.slice(-500));
    assert.deepEqual(ours["details"], theirs["details"]);
    assert.deepEqual(ours["structuredContent"], theirs["structuredContent"]);
  });

  test("delivered-block elision composes: marker in the body, outline after the notice", async () => {
    const { text } = largeSource();
    const fileLines = splitDeliveredLines(text);
    const delivered = createDeliveredFunctions();
    delivered.record(root, "big.ts", {
      startLine: 100,
      endLine: 102,
      symbol: "fillerBlock",
      fingerprint: fingerprintDeliveredLines(fileLines.slice(99, 102)),
    });
    const ours = textOf(await call(harness(undefined, delivered), { path: "big.ts" }));
    assert.ok(ours.includes("[lines 100-102: fillerBlock unchanged since delivered by search]"), ours.slice(0, 400));
    assert.ok(ours.includes(READ_OUTLINE_MARKER), "the outline was lost under elision");
    assert.ok(
      ours.indexOf(READ_OUTLINE_MARKER) > ours.indexOf("Use offset=2001 to continue."),
      "the outline does not follow the host notice",
    );
    assert.ok(ours.includes(entryLine({ name: "TailInterface", kind: "interface", startLine: 2010, endLine: 2012 })));
  });

  test("CRLF line endings keep the exact symbol lines", async () => {
    const { text } = largeSource();
    write("big-crlf.ts", text.replaceAll("\n", "\r\n"));
    const ours = textOf(await call(harness(), { path: "big-crlf.ts" }));
    assert.ok(ours.includes(entryLine({ name: "TailInterface", kind: "interface", startLine: 2010, endLine: 2012 })), ours.slice(-800));
    assert.ok(ours.includes(entryLine({ name: "tailArrow", kind: "function", startLine: 2050, endLine: 2050 })), ours.slice(-800));
    assert.match(ours, /next offset=2001/);
  });

  test("a non-truncated file is byte-identical to the native read", async () => {
    assert.deepEqual(await call(harness(), { path: "small.ts" }), await nativeCall({ path: "small.ts" }));
  });

  test("an offset or limit read carries no map and stays native", async () => {
    for (const params of [{ path: "big.ts", offset: 2001 }, { path: "big.ts", limit: 10 }, { path: "big.ts", offset: 1, limit: 2000 }]) {
      const ours = await call(harness(), params);
      assert.equal(textOf(ours).includes(READ_OUTLINE_MARKER), false, JSON.stringify(params));
      assert.deepEqual(ours, await nativeCall(params), JSON.stringify(params));
    }
  });

  test("an unsupported extension carries no map and stays native", async () => {
    const ours = await call(harness(), { path: "big.txt" });
    assert.equal(textOf(ours).includes(READ_OUTLINE_MARKER), false);
    assert.deepEqual(ours, await nativeCall({ path: "big.txt" }));
  });

  test("a nested codemode call (parent marker) carries no map and stays native", async () => {
    const ctx = toolContext({ parentToolCallId: "parent-call-1" });
    const ours = await call(harness(), { path: "big.ts" }, ctx);
    assert.equal(textOf(ours).includes(READ_OUTLINE_MARKER), false);
    assert.deepEqual(ours, await nativeCall({ path: "big.ts" }));
  });

  test("a reads item carries no automatic map", async () => {
    const ours = await call(harness(), {
      path: "big.ts",
      reads: [
        { offset: 1, limit: 100 },
        { offset: 101, limit: 5 },
      ],
    });
    assert.equal(textOf(ours).includes(READ_OUTLINE_MARKER), false);
    assert.match(textOf(ours), /\[read 1\/2: big\.ts\]/);
    // The host bytes of the item are still there, header aside.
    assert.ok(textOf(ours).includes("// filler 100"));
  });
});

describe("the map is omitted rather than guessed when its inputs are not intact", () => {
  test("over the capture cap the host result is returned unchanged", async () => {
    const wide = `// ${"x".repeat(600)}`;
    const lines: string[] = Array.from({ length: 2100 }, () => wide);
    lines[2099] = "export function beyondCap(): void {}";
    const text = `${lines.join("\n")}\n`;
    assert.ok(Buffer.byteLength(text, "utf8") > 1_048_576, "the fixture must exceed the capture cap");
    write("huge.ts", text);
    const ours = await call(harness(), { path: "huge.ts" });
    assert.equal(textOf(ours).includes(READ_OUTLINE_MARKER), false);
    assert.deepEqual(ours, await nativeCall({ path: "huge.ts" }));
  });

  test("invalid UTF-8 in the captured bytes omits the map", async () => {
    const { text } = largeSource();
    const bytes = Buffer.from(text, "utf8");
    const poisoned = Buffer.concat([bytes.subarray(0, 40_000), Buffer.from([0xff, 0xfe, 0xfd]), bytes.subarray(40_000)]);
    write("invalid.ts", poisoned);
    const ours = await call(harness(), { path: "invalid.ts" });
    assert.equal(textOf(ours).includes(READ_OUTLINE_MARKER), false);
    assert.deepEqual(ours, await nativeCall({ path: "invalid.ts" }));
  });

  test("a syntax error in the tail omits the map instead of estimating ranges", async () => {
    const { text } = largeSource();
    const broken = text.replace("export function straddlingTail(value: number): number {", "export function broken( {");
    write("broken.ts", broken);
    const ours = await call(harness(), { path: "broken.ts" });
    assert.equal(textOf(ours).includes(READ_OUTLINE_MARKER), false);
    assert.deepEqual(ours, await nativeCall({ path: "broken.ts" }));
  });
});

describe("the footer is bounded", () => {
  test("more tail symbols than the bound are clipped with an explicit omitted count", async () => {
    const lines: string[] = Array.from({ length: 2100 }, (_line, index) => `// filler ${String(index + 1)}`);
    for (let index = 0; index < 20; index += 1) {
      lines[2009 + index] = `export function tailFn${String(index)}(): number { return ${String(index)}; }`;
    }
    write("many.ts", `${lines.join("\n")}\n`);
    const ours = textOf(await call(harness(), { path: "many.ts" }));
    const markerAt = ours.indexOf(READ_OUTLINE_MARKER);
    assert.notEqual(markerAt, -1, ours.slice(-400));
    const footer = ours.slice(markerAt);
    assert.ok(Buffer.byteLength(footer, "utf8") <= 2048, `footer is ${String(Buffer.byteLength(footer, "utf8"))} bytes`);
    const entries = footer.split("\n").filter((line) => line.startsWith("- "));
    assert.ok(entries.length <= 12, `${String(entries.length)} entries exceed the symbol bound`);
    assert.ok(entries.length >= 2, "the bound clipped everything");
    assert.match(footer, /8 more symbols omitted/);
    assert.match(footer, /next offset=2001/);
    assert.ok(footer.includes("tailFn0"), footer);
  });
});

/* -------------------------------------------------------------------------- */
/* Multi-language coverage (T2, S4): every installed registry grammar maps    */
/* through the public read execute; unsupported extensions refuse honestly.   */
/* -------------------------------------------------------------------------- */

interface ExpectedEntry {
  readonly kind: string;
  readonly name: string;
  readonly at: number;
  readonly lineOffset?: number;
  readonly endOffset?: number;
  readonly signature?: string;
}

interface Placement {
  readonly at: number;
  readonly lines: readonly string[];
  readonly expected: readonly ExpectedEntry[];
}

/** A >2000-line source of blank filler with declaration blocks placed at exact lines. */
function buildLarge(placements: readonly Placement[], total = 2120): { text: string; expected: string[] } {
  const lines: string[] = Array.from({ length: total }, () => "");
  const expected: string[] = [];
  for (const placement of placements) {
    placement.lines.forEach((line, offset) => {
      lines[placement.at - 1 + offset] = line;
    });
    for (const entry of placement.expected) {
      const start = entry.at + (entry.lineOffset ?? 0);
      const end = entry.at + (entry.endOffset ?? placement.lines.length - 1);
      expected.push(`- ${String(start)}-${String(end)} ${entry.kind} ${entry.name}${entry.signature ?? ""}`);
    }
  }
  return { text: `${lines.join("\n")}\n`, expected };
}

function pythonFixture(): { text: string; expected: string[] } {
  return buildLarge([
    {
      at: 2010,
      lines: ["def tail_func(a: int, b=2) -> int:", "    return a + b"],
      expected: [{ kind: "function", name: "tail_func", at: 2010, endOffset: 1, signature: "(a: int, b=2) -> int" }],
    },
    {
      at: 2020,
      lines: [
        "class TailClass(Base):",
        "    def method_one(self, y):",
        "        return y",
        "    @property",
        "    def prop(self):",
        "        return 1",
      ],
      expected: [
        { kind: "class", name: "TailClass", at: 2020, endOffset: 5 },
        { kind: "method", name: "method_one", at: 2020, lineOffset: 1, endOffset: 2, signature: "(self, y)" },
        { kind: "method", name: "prop", at: 2020, lineOffset: 3, endOffset: 5, signature: "(self)" },
      ],
    },
    {
      at: 2035,
      lines: ["async def tail_async(x):", "    return x"],
      expected: [{ kind: "function", name: "tail_async", at: 2035, endOffset: 1, signature: "(x)" }],
    },
    {
      at: 2045,
      lines: [
        "def outer_func():",
        "    lam = lambda q: q + 1",
        "    def inner_func():",
        "        pass",
        "    return lam",
      ],
      expected: [
        { kind: "function", name: "outer_func", at: 2045, endOffset: 4, signature: "()" },
        { kind: "function", name: "lam", at: 2045, lineOffset: 1, endOffset: 1 },
        { kind: "function", name: "inner_func", at: 2045, lineOffset: 2, endOffset: 3, signature: "()" },
      ],
    },
    {
      at: 2055,
      lines: ["tail_lambda = lambda z: z * 2"],
      expected: [{ kind: "function", name: "tail_lambda", at: 2055, endOffset: 0 }],
    },
    {
      at: 2060,
      lines: ["def café_func():", "    return 1"],
      expected: [{ kind: "function", name: "café_func", at: 2060, endOffset: 1, signature: "()" }],
    },
  ]);
}

function rustFixture(): { text: string; expected: string[] } {
  return buildLarge([
    {
      at: 2010,
      lines: ["pub fn tail_func(a: i32) -> i32 {", "    a + 1", "}"],
      expected: [{ kind: "function", name: "tail_func", at: 2010, endOffset: 2, signature: "(a: i32) -> i32" }],
    },
    {
      at: 2020,
      lines: ["pub struct TailStruct {", "    x: i32,", "}"],
      expected: [{ kind: "struct", name: "TailStruct", at: 2020, endOffset: 2 }],
    },
    {
      at: 2030,
      lines: ["pub enum TailEnum {", "    A,", "    B,", "}"],
      expected: [{ kind: "enum", name: "TailEnum", at: 2030, endOffset: 3 }],
    },
    {
      at: 2040,
      lines: ["pub trait TailTrait {", "    fn trait_method(&self);", "}"],
      expected: [
        { kind: "trait", name: "TailTrait", at: 2040, endOffset: 2 },
        { kind: "method", name: "trait_method", at: 2040, lineOffset: 1, endOffset: 1, signature: "(&self)" },
      ],
    },
    {
      at: 2050,
      lines: [
        "impl TailStruct {",
        "    pub fn method_one(&self, y: i32) -> i32 { y }",
        "    fn helper(&self) {}",
        "}",
      ],
      expected: [
        { kind: "impl", name: "TailStruct", at: 2050, endOffset: 3 },
        { kind: "method", name: "method_one", at: 2050, lineOffset: 1, endOffset: 1, signature: "(&self, y: i32) -> i32" },
        { kind: "method", name: "helper", at: 2050, lineOffset: 2, endOffset: 2, signature: "(&self)" },
      ],
    },
    {
      at: 2060,
      lines: ["pub type TailAlias = i32;"],
      expected: [{ kind: "type", name: "TailAlias", at: 2060, endOffset: 0 }],
    },
    {
      at: 2070,
      lines: ["pub mod tailmod {", "    pub fn inner_func() {}", "}"],
      expected: [
        { kind: "module", name: "tailmod", at: 2070, endOffset: 2 },
        { kind: "function", name: "inner_func", at: 2070, lineOffset: 1, endOffset: 1, signature: "()" },
      ],
    },
    {
      at: 2080,
      lines: ["pub union TailUnion { a: i32, b: u32 }"],
      expected: [{ kind: "union", name: "TailUnion", at: 2080, endOffset: 0 }],
    },
  ]);
}

function goFixture(): { text: string; expected: string[] } {
  const { text, expected } = buildLarge([
    {
      at: 2010,
      lines: ["func TailFunc(a int) int {", "    return a", "}"],
      expected: [{ kind: "function", name: "TailFunc", at: 2010, endOffset: 2, signature: "(a int) int" }],
    },
    {
      at: 2020,
      lines: ["type TailStruct struct {", "    X int", "}"],
      expected: [{ kind: "struct", name: "TailStruct", at: 2020, endOffset: 2 }],
    },
    {
      at: 2030,
      lines: ["type TailInterface interface {", "    Method() int", "}"],
      expected: [
        { kind: "interface", name: "TailInterface", at: 2030, endOffset: 2 },
        { kind: "method", name: "Method", at: 2030, lineOffset: 1, endOffset: 1 },
      ],
    },
    {
      at: 2040,
      lines: ["type TailAlias = int"],
      expected: [{ kind: "type", name: "TailAlias", at: 2040, endOffset: 0 }],
    },
    {
      at: 2050,
      lines: ["type HandlerFunc func(int) int"],
      expected: [{ kind: "type", name: "HandlerFunc", at: 2050, endOffset: 0 }],
    },
    {
      at: 2060,
      lines: ["func (s *TailStruct) Method(y int) int { return y }"],
      expected: [{ kind: "method", name: "Method", at: 2060, endOffset: 0, signature: "(y int) int" }],
    },
    {
      at: 2070,
      lines: ["var TailLambda = func(z int) int { return z }"],
      expected: [{ kind: "function", name: "TailLambda", at: 2070, endOffset: 0, signature: "(z int) int" }],
    },
    {
      at: 2080,
      lines: ["type (", "    GroupedStruct struct { X int }", "    GroupedInt int", ")"],
      expected: [
        { kind: "struct", name: "GroupedStruct", at: 2080, lineOffset: 1, endOffset: 1 },
        { kind: "type", name: "GroupedInt", at: 2080, lineOffset: 2, endOffset: 2 },
      ],
    },
  ]);
  // Line 1 is blank filler in buildLarge; the package clause takes that line so offsets hold.
  return { text: text.replace(/^\n/, "package demo\n"), expected };
}

function javaFixture(): { text: string; expected: string[] } {
  return buildLarge([
    {
      at: 2010,
      lines: [
        "public class TailClass {",
        "    public int method(String s) {",
        "        return 1;",
        "    }",
        "    public TailClass(int x) { }",
        "}",
      ],
      expected: [
        { kind: "class", name: "TailClass", at: 2010, endOffset: 5 },
        { kind: "method", name: "method", at: 2010, lineOffset: 1, endOffset: 3, signature: "(String s)" },
        { kind: "method", name: "TailClass", at: 2010, lineOffset: 4, endOffset: 4, signature: "(int x)" },
      ],
    },
    {
      at: 2020,
      lines: ["interface TailInterface {", "    void iface_method();", "}"],
      expected: [
        { kind: "interface", name: "TailInterface", at: 2020, endOffset: 2 },
        { kind: "method", name: "iface_method", at: 2020, lineOffset: 1, endOffset: 1, signature: "()" },
      ],
    },
    {
      at: 2030,
      lines: ["enum TailEnum {", "    A,", "    B,", "}"],
      expected: [{ kind: "enum", name: "TailEnum", at: 2030, endOffset: 3 }],
    },
    {
      at: 2040,
      lines: ["record TailRecord(int x) { }"],
      expected: [{ kind: "record", name: "TailRecord", at: 2040, endOffset: 0 }],
    },
    {
      at: 2050,
      lines: ["abstract class TailAbstract {", "    abstract void abs_method();", "}"],
      expected: [
        { kind: "class", name: "TailAbstract", at: 2050, endOffset: 2 },
        { kind: "method", name: "abs_method", at: 2050, lineOffset: 1, endOffset: 1, signature: "()" },
      ],
    },
  ]);
}

function cFixture(): { text: string; expected: string[] } {
  return buildLarge([
    {
      at: 2010,
      lines: ["struct TailStruct {", "    int x;", "};"],
      expected: [{ kind: "struct", name: "TailStruct", at: 2010, endOffset: 2 }],
    },
    {
      at: 2020,
      lines: ["union TailUnion {", "    int a;", "};"],
      expected: [{ kind: "union", name: "TailUnion", at: 2020, endOffset: 2 }],
    },
    {
      at: 2030,
      lines: ["enum TailEnum {", "    A,", "    B,", "};"],
      expected: [{ kind: "enum", name: "TailEnum", at: 2030, endOffset: 3 }],
    },
    {
      at: 2040,
      lines: ["typedef int TailAlias;"],
      expected: [{ kind: "type", name: "TailAlias", at: 2040, endOffset: 0 }],
    },
    {
      at: 2050,
      lines: ["int tail_func(int a) {", "    return a;", "}"],
      expected: [{ kind: "function", name: "tail_func", at: 2050, endOffset: 2, signature: "(int a)" }],
    },
    {
      at: 2060,
      lines: ["void tail_proto(int x);"],
      expected: [{ kind: "function", name: "tail_proto", at: 2060, endOffset: 0, signature: "(int x)" }],
    },
    {
      at: 2070,
      lines: ["typedef struct {", "    int y;", "} AnonStruct;"],
      expected: [{ kind: "type", name: "AnonStruct", at: 2070, endOffset: 2 }],
    },
  ]);
}

function cppFixture(): { text: string; expected: string[] } {
  return buildLarge([
    {
      at: 2010,
      lines: [
        "namespace tailns {",
        "class TailClass {",
        "public:",
        "    int method(int y) { return y; }",
        "    void helper();",
        "};",
        "}",
      ],
      expected: [
        { kind: "namespace", name: "tailns", at: 2010, endOffset: 6 },
        { kind: "class", name: "TailClass", at: 2010, lineOffset: 1, endOffset: 5 },
        { kind: "method", name: "method", at: 2010, lineOffset: 3, endOffset: 3, signature: "(int y)" },
        { kind: "method", name: "helper", at: 2010, lineOffset: 4, endOffset: 4, signature: "()" },
      ],
    },
    {
      at: 2020,
      lines: ["struct TailStruct {", "    int x;", "};"],
      expected: [{ kind: "struct", name: "TailStruct", at: 2020, endOffset: 2 }],
    },
    {
      at: 2030,
      lines: ["enum class TailEnum {", "    A,", "    B,", "};"],
      expected: [{ kind: "enum", name: "TailEnum", at: 2030, endOffset: 3 }],
    },
    {
      at: 2040,
      lines: ["using TailAlias = int;"],
      expected: [{ kind: "type", name: "TailAlias", at: 2040, endOffset: 0 }],
    },
    {
      at: 2060,
      lines: ["int tail_func(int a) {", "    return a;", "}"],
      expected: [{ kind: "function", name: "tail_func", at: 2060, endOffset: 2, signature: "(int a)" }],
    },
    {
      at: 2070,
      lines: ["template<typename T> T templ_func(T t) { return t; }"],
      expected: [{ kind: "function", name: "templ_func", at: 2070, endOffset: 0, signature: "(T t)" }],
    },
    {
      at: 2080,
      lines: ["class Outer {", "public:", "    class Inner { };", "};"],
      expected: [
        { kind: "class", name: "Outer", at: 2080, endOffset: 3 },
        { kind: "class", name: "Inner", at: 2080, lineOffset: 2, endOffset: 2 },
      ],
    },
    {
      at: 2090,
      lines: ["auto tail_lambda = [](int q) { return q; };"],
      expected: [{ kind: "function", name: "tail_lambda", at: 2090, endOffset: 0, signature: "(int q)" }],
    },
  ]);
}

function csharpFixture(blockNamespace = true): { text: string; expected: string[] } {
  if (!blockNamespace) {
    return buildLarge([
      {
        at: 2010,
        lines: ["public class TailClass {", "    public int Method(string s) { return 1; }", "}"],
        expected: [
          { kind: "class", name: "TailClass", at: 2010, endOffset: 2 },
          { kind: "method", name: "Method", at: 2010, lineOffset: 1, endOffset: 1, signature: "(string s)" },
        ],
      },
    ]);
  }
  return buildLarge([
    {
      at: 2010,
      lines: [
        "namespace TailNs {",
        "    public class TailClass {",
        "        public int Method(string s) { return 1; }",
        "        public TailClass() { }",
        "        private void Helper() { }",
        "    }",
        "    public interface TailInterface { void IfaceMethod(); }",
        "    public enum TailEnum { A, B }",
        "    public struct TailStruct { public int X; }",
        "    public record TailRecord(int X);",
        "    public delegate int TailDelegate(int x);",
        "}",
      ],
      expected: [
        { kind: "namespace", name: "TailNs", at: 2010, endOffset: 11 },
        { kind: "class", name: "TailClass", at: 2010, lineOffset: 1, endOffset: 5 },
        { kind: "method", name: "Method", at: 2010, lineOffset: 2, endOffset: 2, signature: "(string s)" },
        { kind: "method", name: "TailClass", at: 2010, lineOffset: 3, endOffset: 3, signature: "()" },
        { kind: "method", name: "Helper", at: 2010, lineOffset: 4, endOffset: 4, signature: "()" },
        { kind: "interface", name: "TailInterface", at: 2010, lineOffset: 6, endOffset: 6 },
        { kind: "method", name: "IfaceMethod", at: 2010, lineOffset: 6, endOffset: 6, signature: "()" },
        { kind: "enum", name: "TailEnum", at: 2010, lineOffset: 7, endOffset: 7 },
        { kind: "struct", name: "TailStruct", at: 2010, lineOffset: 8, endOffset: 8 },
        { kind: "record", name: "TailRecord", at: 2010, lineOffset: 9, endOffset: 9 },
        { kind: "type", name: "TailDelegate", at: 2010, lineOffset: 10, endOffset: 10, signature: "(int x)" },
      ],
    },
  ]);
}

function rubyFixture(): { text: string; expected: string[] } {
  return buildLarge([
    {
      at: 2010,
      lines: ["def tail_func(x, y=1)", "  x + y", "end"],
      expected: [{ kind: "function", name: "tail_func", at: 2010, endOffset: 2, signature: "(x, y=1)" }],
    },
    {
      at: 2020,
      lines: [
        "class TailClass < Base",
        "  def method_one(a)",
        "    a",
        "  end",
        "  def self.class_method",
        "  end",
        "end",
      ],
      expected: [
        { kind: "class", name: "TailClass", at: 2020, endOffset: 6 },
        { kind: "method", name: "method_one", at: 2020, lineOffset: 1, endOffset: 3, signature: "(a)" },
        { kind: "method", name: "class_method", at: 2020, lineOffset: 4, endOffset: 5 },
      ],
    },
    {
      at: 2030,
      lines: ["module TailModule", "  def mod_method", "  end", "end"],
      expected: [
        { kind: "module", name: "TailModule", at: 2030, endOffset: 3 },
        { kind: "method", name: "mod_method", at: 2030, lineOffset: 1, endOffset: 2 },
      ],
    },
    {
      at: 2040,
      lines: ["tail_lambda = ->(q) { q + 1 }"],
      expected: [{ kind: "function", name: "tail_lambda", at: 2040, endOffset: 0, signature: "(q)" }],
    },
    {
      at: 2050,
      lines: ["other_lambda = lambda { |z| z }"],
      expected: [{ kind: "function", name: "other_lambda", at: 2050, endOffset: 0 }],
    },
    {
      at: 2060,
      lines: ["class Outer", "  class Inner", "  end", "end"],
      expected: [
        { kind: "class", name: "Outer", at: 2060, endOffset: 3 },
        { kind: "class", name: "Inner", at: 2060, lineOffset: 1, endOffset: 2 },
      ],
    },
  ]);
}

function luaFixture(): { text: string; expected: string[] } {
  return buildLarge([
    {
      at: 2010,
      lines: ["local function tail_func(a, b)", "  return a + b", "end"],
      expected: [{ kind: "function", name: "tail_func", at: 2010, endOffset: 2, signature: "(a, b)" }],
    },
    {
      at: 2020,
      lines: ["function global_func(x)", "  return x", "end"],
      expected: [{ kind: "function", name: "global_func", at: 2020, endOffset: 2, signature: "(x)" }],
    },
    {
      at: 2030,
      lines: [
        "local TailTable = {}",
        "function TailTable.method(self, y)",
        "  return y",
        "end",
        "function TailTable:colon_method(z)",
        "  return z",
        "end",
      ],
      expected: [
        { kind: "function", name: "TailTable.method", at: 2030, lineOffset: 1, endOffset: 3, signature: "(self, y)" },
        { kind: "method", name: "TailTable:colon_method", at: 2030, lineOffset: 4, endOffset: 6, signature: "(z)" },
      ],
    },
    {
      at: 2040,
      lines: ["local tail_lambda = function(q) return q end"],
      expected: [{ kind: "function", name: "tail_lambda", at: 2040, endOffset: 0, signature: "(q)" }],
    },
    {
      at: 2050,
      lines: ["tail_global = function(w) return w end"],
      expected: [{ kind: "function", name: "tail_global", at: 2050, endOffset: 0, signature: "(w)" }],
    },
    {
      at: 2060,
      lines: ["local t = { f = function(v) return v end }"],
      expected: [{ kind: "function", name: "f", at: 2060, endOffset: 0, signature: "(v)" }],
    },
  ]);
}

function bashFixture(): { text: string; expected: string[] } {
  return buildLarge([
    {
      at: 2010,
      lines: ["top_func() {", "  echo hi", "}"],
      expected: [{ kind: "function", name: "top_func", at: 2010, endOffset: 2 }],
    },
    {
      at: 2020,
      lines: ["function other_func {", "  echo there", "}"],
      expected: [{ kind: "function", name: "other_func", at: 2020, endOffset: 2 }],
    },
    {
      at: 2030,
      lines: ["function third_func() ( echo subshell )"],
      expected: [{ kind: "function", name: "third_func", at: 2030, endOffset: 0 }],
    },
  ]);
}

function jsonFixture(): { text: string; expected: string[] } {
  // One straddling filler pair (an array of numbers carries no keys) so the tail keys are
  // inside the 12-symbol bound instead of queued behind two thousand filler keys.
  const lines: string[] = ["{", '  "filler": ['];
  for (let index = 3; index <= 2038; index += 1) {
    lines.push(index < 2038 ? "    0," : "    0");
  }
  lines.push("  ],");
  lines.push('  "tailObject": {');
  lines.push('    "inner": 1,');
  lines.push('    "deep": { "x": 2 }');
  lines.push("  },");
  lines.push('  "tailNum": 42');
  lines.push("}");
  const expected = [
    "- 2-2039 key filler",
    "- 2040-2043 key tailObject",
    "- 2041-2041 key inner",
    "- 2042-2042 key deep",
    "- 2042-2042 key x",
    "- 2044-2044 key tailNum",
  ];
  return { text: `${lines.join("\n")}\n`, expected };
}

function yamlFixture(): { text: string; expected: string[] } {
  // One straddling filler pair (a sequence carries no keys), as in the JSON fixture.
  const lines: string[] = ["filler:"];
  for (let index = 2; index <= 2039; index += 1) {
    lines.push("  - 0");
  }
  // The next line is 2040.
  lines.push("tailSection:");
  lines.push("  inner: 1");
  lines.push("  deep:");
  lines.push("    x: 2");
  lines.push("tailNum: 42");
  lines.push("tailFlow: {a: 1, b: 2}");
  const expected = [
    "- 1-2039 key filler",
    "- 2040-2043 key tailSection",
    "- 2041-2041 key inner",
    "- 2042-2043 key deep",
    "- 2043-2043 key x",
    "- 2044-2044 key tailNum",
    "- 2045-2045 key tailFlow",
    "- 2045-2045 key a",
    "- 2045-2045 key b",
  ];
  return { text: `${lines.join("\n")}\n`, expected };
}

const LANG_FIXTURES: ReadonlyArray<readonly [string, () => { text: string; expected: string[] }]> = [
  ["big.py", pythonFixture],
  ["big.rs", rustFixture],
  ["big.go", goFixture],
  ["big.java", javaFixture],
  ["big.c", cFixture],
  ["big.cpp", cppFixture],
  ["big.cs", csharpFixture],
  ["big.rb", rubyFixture],
  ["big.lua", luaFixture],
  ["big.sh", bashFixture],
  ["big.json", jsonFixture],
  ["big.yaml", yamlFixture],
];

async function assertLanguageMaps(fileName: string, expected: readonly string[]): Promise<void> {
  const ours = await call(harness(), { path: fileName });
  const theirs = await nativeCall({ path: fileName });
  const oursText = textOf(ours);
  assert.equal((theirs["details"] as { truncation?: { truncated?: unknown } }).truncation?.truncated, true, fileName);
  assert.ok(oursText.startsWith(textOf(theirs)), `${fileName}: host bytes were rewritten`);
  const footer = oursText.slice(textOf(theirs).length);
  assert.ok(footer.includes(READ_OUTLINE_MARKER), `${fileName}: no outline in:\n${footer}`);
  for (const entry of expected) {
    assert.ok(footer.includes(entry), `${fileName}: missing ${entry} in:\n${footer}`);
  }
  assert.deepEqual(ours["details"], theirs["details"], fileName);
  assert.deepEqual(ours["structuredContent"], theirs["structuredContent"], fileName);
}

describe("every supported installed language maps its omitted tail", () => {
  before(() => {
    for (const [name, make] of LANG_FIXTURES) {
      write(name, make().text);
    }
    const fs = csharpFixture(false);
    write("big-file-scoped.cs", `namespace TailFs;\n${fs.text}`);
  });

  for (const [name, make] of LANG_FIXTURES) {
    test(`${name} maps declarations, lambdas and exported/public shapes`, async () => {
      const { expected } = make();
      await assertLanguageMaps(name, expected);
    });
  }

  test("a file-scoped C# namespace maps its tail class", async () => {
    const { expected } = csharpFixture(false);
    // The namespace line shifts every fixture line by one.
    const ours = textOf(await call(harness(), { path: "big-file-scoped.cs" }));
    assert.ok(ours.includes(READ_OUTLINE_MARKER), ours.slice(-400));
    for (const entry of expected) {
      const shifted = entry.replace(/^- (\d+)-(\d+)/u, (_m, a: string, b: string) =>
        `- ${String(Number(a) + 1)}-${String(Number(b) + 1)}`,
      );
      assert.ok(ours.includes(shifted), `missing ${shifted} in:\n${ours.slice(-800)}`);
    }
  });

  test("every registry extension alias maps through its grammar", async () => {
    const aliases: ReadonlyArray<readonly [string, string, string]> = [
      ["big.pyi", "big.py", "pythonFixture"],
      ["big.h", "big.c", "cFixture"],
      ["big.cc", "big.cpp", "cppFixture"],
      ["big.cxx", "big.cpp", "cppFixture"],
      ["big.hpp", "big.cpp", "cppFixture"],
      ["big.hh", "big.cpp", "cppFixture"],
      ["big.hxx", "big.cpp", "cppFixture"],
      ["big.bash", "big.sh", "bashFixture"],
      ["big.yml", "big.yaml", "yamlFixture"],
    ];
    const byName = new Map(LANG_FIXTURES);
    for (const [alias, source, label] of aliases) {
      const make = byName.get(source);
      assert.ok(make !== undefined, label);
      const { text, expected } = make();
      write(alias, text);
      const ours = textOf(await call(harness(), { path: alias }));
      assert.ok(ours.includes(READ_OUTLINE_MARKER), `${alias}: no outline`);
      assert.ok(ours.includes(expected[0] as string), `${alias}: missing ${expected[0] as string}`);
    }
  });

  test("CRLF and BOM keep exact python lines", async () => {
    const { text, expected } = pythonFixture();
    write("bom-crlf.py", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text.replaceAll("\n", "\r\n"), "utf8")]));
    const ours = textOf(await call(harness(), { path: "bom-crlf.py" }));
    assert.ok(ours.includes(READ_OUTLINE_MARKER), ours.slice(-400));
    for (const entry of expected) {
      assert.ok(ours.includes(entry), `missing ${entry} in:\n${ours.slice(-800)}`);
    }
  });

  test("a python syntax error in the tail omits the map", async () => {
    const { text } = pythonFixture();
    write("broken.py", text.replace("def tail_func(a: int, b=2) -> int:", "def broken(:"));
    const ours = await call(harness(), { path: "broken.py" });
    assert.equal(textOf(ours).includes(READ_OUTLINE_MARKER), false);
    assert.deepEqual(ours, await nativeCall({ path: "broken.py" }));
  });

  test("python fallbacks: offset, batch and nested carry no map", async () => {
    for (const params of [{ path: "big.py", offset: 2001 }, { path: "big.py", limit: 5 }] as const) {
      const ours = await call(harness(), params);
      assert.equal(textOf(ours).includes(READ_OUTLINE_MARKER), false, JSON.stringify(params));
      assert.deepEqual(ours, await nativeCall(params), JSON.stringify(params));
    }
    const batch = await call(harness(), { path: "big.py", reads: [{ offset: 1, limit: 2 }, { offset: 3, limit: 2 }] });
    assert.equal(textOf(batch).includes(READ_OUTLINE_MARKER), false);
    const nested = await call(harness(), { path: "big.py" }, toolContext({ parentToolCallId: "parent-1" }));
    assert.equal(textOf(nested).includes(READ_OUTLINE_MARKER), false);
    assert.deepEqual(nested, await nativeCall({ path: "big.py" }));
  });

  test("the footer bound clips a python tail with an explicit omitted count", async () => {
    const clean: string[] = Array.from({ length: 2120 }, () => "");
    for (let index = 0; index < 20; index += 1) {
      clean[2009 + index * 2] = `def tail_fn_${String(index)}():`;
      clean[2010 + index * 2] = "    pass";
    }
    write("many.py", `${clean.join("\n")}\n`);
    const ours = textOf(await call(harness(), { path: "many.py" }));
    const markerAt = ours.indexOf(READ_OUTLINE_MARKER);
    assert.notEqual(markerAt, -1, ours.slice(-400));
    const footer = ours.slice(markerAt);
    assert.ok(Buffer.byteLength(footer, "utf8") <= 2048);
    const entries = footer.split("\n").filter((line) => line.startsWith("- "));
    assert.ok(entries.length <= 12);
    assert.match(footer, /8 more symbols omitted/);
  });

  test("php and vue are unsupported: no map, byte-identical native result", async () => {
    const { text } = pythonFixture();
    for (const name of ["big.php", "big.vue", "big.jsonc"] as const) {
      write(name, text);
      const ours = await call(harness(), { path: name });
      assert.equal(textOf(ours).includes(READ_OUTLINE_MARKER), false, name);
      assert.deepEqual(ours, await nativeCall({ path: name }), name);
      assert.equal(langForReadPath(name), undefined, name);
    }
  });

  test("the footer builder refuses unsupported and unknown extensions directly", async () => {
    const bytes = Buffer.from("def f():\n    pass\n", "utf8");
    for (const path of ["x.php", "x.vue", "x.unknown", "noext"] as const) {
      const footer = await buildReadOutlineFooter({ path, bytes, complete: true, shownLines: 1, nextOffset: 2 });
      assert.equal(footer, undefined, path);
    }
  });

  test("over the capture cap a python read carries no map", async () => {
    const wide = `# ${"x".repeat(600)}`;
    const lines: string[] = Array.from({ length: 2100 }, () => wide);
    lines[2099] = "def beyond_cap():";
    const text = `${lines.join("\n")}\n    pass\n`;
    assert.ok(Buffer.byteLength(text, "utf8") > 1_048_576);
    write("huge.py", text);
    const ours = await call(harness(), { path: "huge.py" });
    assert.equal(textOf(ours).includes(READ_OUTLINE_MARKER), false);
    assert.deepEqual(ours, await nativeCall({ path: "huge.py" }));
  });
});

describe("a symbol selector read carries no map", () => {
  const SOURCE = [
    "export interface SessionState {",
    "  id: string;",
    "}",
    "",
    "export function validateSession(state: SessionState): boolean {",
    '  return state.id !== "";',
    "}",
    "",
  ].join("\n");

  function symbolOutcome(name: string, startLine: number, endLine: number): EvidenceOutcome {
    const contentHash = createHash("sha256").update(SOURCE).digest("hex");
    return {
      status: "ok",
      value: {
        items: [
          {
            id: `codegraph:src/session-outline.ts:${name}`,
            kind: "symbol",
            provenance: { provider: "codegraph", operation: "query --json", revision: "codegraph/1" },
            confidence: "verified",
            freshness: "current",
            refs: [
              {
                workspaceId: "workspace-1",
                relativePath: "src/session-outline.ts",
                contentHash,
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

  test("the verified definition range is returned without an outline footer", async () => {
    write("src/session-outline.ts", SOURCE);
    const script: StructuralScript = { search: () => symbolOutcome("validateSession", 5, 7) };
    const structural = fakeStructural(script);
    const tool = harness(
      () =>
        ({
          status: "authorized",
          tools: ["read"],
          providers: { structural, lazyIndex: false },
          defaults: { role: "default", modelProfile: "universal" },
        }) as never,
    );
    const result = await call(tool, { path: "src/session-outline.ts", symbol: "validateSession" });
    assert.equal(textOf(result).includes(READ_OUTLINE_MARKER), false);
    assert.match(textOf(result), /export function validateSession/);
  });
});

describe("snapshot capture cap beside the outline cap (T1)", () => {
  async function* chunkSource(parts: readonly Uint8Array[]): AsyncGenerator<Uint8Array> {
    for (const part of parts) yield part;
  }

  test("createReadCapture(cap) bounds at the given cap; the default stays the outline cap", async () => {
    const raised = createReadCapture(READ_SNAPSHOT_MAX_BYTES);
    const payload = Buffer.alloc(READ_OUTLINE_MAX_CAPTURE_BYTES + 16, 0x61);
    for await (const _chunk of teeReadChunks(raised, chunkSource([payload]))) { /* drain */ }
    assert.equal(raised.complete, true);
    assert.equal(raised.overCap, false);
    assert.equal(capturedBytes(raised).byteLength, payload.byteLength);
    const overRaised = createReadCapture(READ_SNAPSHOT_MAX_BYTES);
    for await (const _chunk of teeReadChunks(overRaised, chunkSource([Buffer.alloc(READ_SNAPSHOT_MAX_BYTES + 1, 0x62)]))) { /* drain */ }
    assert.equal(overRaised.overCap, true);
    assert.equal(overRaised.complete, false);
  });

  test("the outline footer still refuses bytes past its own 1 MiB cap even when captured for a snapshot", async () => {
    const bytes = Buffer.from("export const x = 1;\n".repeat(60_000), "utf8");
    assert.ok(bytes.byteLength > READ_OUTLINE_MAX_CAPTURE_BYTES);
    assert.ok(bytes.byteLength <= READ_SNAPSHOT_MAX_BYTES);
    const footer = await buildReadOutlineFooter({ path: "big.ts", bytes, complete: true, shownLines: 2000, nextOffset: 2001 });
    assert.equal(footer, undefined);
  });

  test("a 1-2 MiB truncated .ts read records a snapshot, omits the footer, and matches native bytes", async () => {
    const line = `// ${"x".repeat(500)}\n`;
    const content = line.repeat(2600); // ~1.3 MiB, >2000 lines so the host truncates display
    const bytes = Buffer.from(content, "utf8");
    assert.ok(bytes.byteLength > READ_OUTLINE_MAX_CAPTURE_BYTES && bytes.byteLength <= READ_SNAPSHOT_MAX_BYTES, String(bytes.byteLength));
    write("big-snap.ts", bytes);
    const snapshots = createReadSnapshots();
    const ours = await call(harness(undefined, undefined, snapshots), { path: "big-snap.ts" });
    const theirs = await nativeCall({ path: "big-snap.ts" });
    assert.equal(textOf(ours), textOf(theirs), "outline/snapshot wiring changed no output bytes");
    assert.equal(textOf(ours).includes(READ_OUTLINE_MARKER), false);
    assert.equal(snapshots.lookup(join(root, "big-snap.ts")), createHash("sha256").update(bytes).digest("hex"));
  });
});

/* ------------------------------------------------------------------ */
/* Explicit outline: read({path, outline:true})                        */
/* ------------------------------------------------------------------ */

async function rejectionOf(tool: Registered, params: ReadReplacementInput): Promise<string> {
  try {
    const result = await call(tool, params);
    assert.fail(`expected rejection, got ${JSON.stringify(result)}`);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const EXPLICIT_SOURCE = [
  "// export function fakeInComment(): void {}",
  "export interface WidgetState {",
  "  readonly id: string;",
  "}",
  "",
  "export class WidgetCatalog {",
  "  fetchOne(id: string): string {",
  '    return "BODY_SECRET_fetchOne";',
  "  }",
  "}",
  "",
  "export function validateWidget(state: WidgetState): boolean {",
  '  return state.id !== ""; // BODY_SECRET_validate',
  "}",
  "",
  "export const widgetArrow = (value: number): number => value + 1;",
  "export type WidgetId = string;",
  "export enum WidgetKind {",
  "  Alpha,",
  "  Beta,",
  "}",
  'const NOTE = "BODY_SECRET_note";',
  "",
].join("\n");

const EXPLICIT_SYMBOLS = [
  { kind: "interface", name: "WidgetState", signature: "", startLine: 2, endLine: 4 },
  { kind: "class", name: "WidgetCatalog", signature: "", startLine: 6, endLine: 10 },
  { kind: "method", name: "fetchOne", signature: "(id: string): string", startLine: 7, endLine: 9 },
  { kind: "function", name: "validateWidget", signature: "(state: WidgetState): boolean", startLine: 12, endLine: 14 },
  { kind: "function", name: "widgetArrow", signature: "(value: number): number", startLine: 16, endLine: 16 },
  { kind: "type", name: "WidgetId", signature: "", startLine: 17, endLine: 17 },
  { kind: "enum", name: "WidgetKind", signature: "", startLine: 18, endLine: 21 },
];

describe("explicit outline returns a bounded symbol listing with no file body", () => {
  before(() => {
    write("explicit.ts", EXPLICIT_SOURCE);
  });

  test("the listing carries ranges, kinds, names and signatures and no body bytes or digest", async () => {
    const result = await call(harness(), { path: "explicit.ts", outline: true });
    const text = textOf(result);
    assert.ok(text.startsWith("[read outline: explicit.ts]\n"), text);
    for (const symbol of EXPLICIT_SYMBOLS) {
      assert.ok(
        text.includes(`- ${symbol.startLine}-${symbol.endLine} ${symbol.kind} ${symbol.name}${symbol.signature}`),
        `${symbol.name} missing in:\n${text}`,
      );
    }
    assert.equal(text.includes("BODY_SECRET"), false, "no body text leaks into the outline");
    assert.equal(text.includes("fakeInComment"), false, "commented declarations are not symbols");
    assert.equal(text.includes("omitted tail"), false, "the automatic footer is not the explicit outline");
    assert.equal(result["structuredContent"], text);
    assert.equal(/[0-9a-f]{64}/.test(JSON.stringify(result)), false, "no digest anywhere");
    const details = result["details"] as Record<string, unknown>;
    assert.deepEqual(Object.keys(details).sort(), ["omitted", "path", "selector", "symbols"]);
    assert.equal(details["selector"], "outline");
    assert.equal(details["path"], "explicit.ts");
    assert.equal(details["omitted"], 0);
    assert.deepEqual(details["symbols"], EXPLICIT_SYMBOLS);
  });

  test("outline lists function-valued member/export assignments (CommonJS/prototype style)", async () => {
    write(
      "assigned.js",
      [
        "const x = 1;",
        "",
        "exports.validateTimeout = function validateTimeout(value) {",
        "  return value;",
        "};",
        "",
        "res.links = function (links) {",
        "  return links;",
        "};",
        "",
        "app.helper = (item) => item + 1;",
      ].join("\n"),
    );
    const result = await call(harness(), { path: "assigned.js", outline: true });
    const text = textOf(result);
    assert.match(text, /- 3-5 function exports\.validateTimeout\(value\)/, text);
    assert.match(text, /- 7-9 function res\.links\(links\)/, text);
    assert.match(text, /- 11-11 function app\.helper\(item\)/, text);
    assert.equal(text.includes("return value"), false, "no body text leaks into the outline");
  });

  test("CRLF, BOM and Unicode content keep exact ranges and leak no body", async () => {
    const source = EXPLICIT_SOURCE.replace("return state.id", "return \"café € 😀\" === state.id ? true : state.id");
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(source.replaceAll("\n", "\r\n"), "utf8"),
    ]);
    writeFileSync(join(root, "explicit-uni.ts"), bytes);
    const result = await call(harness(), { path: "explicit-uni.ts", outline: true });
    const details = result["details"] as Record<string, unknown>;
    assert.deepEqual(details["symbols"], EXPLICIT_SYMBOLS);
    assert.equal(textOf(result).includes("café"), false, "unicode body text leaked");
  });

  test("representative registry languages list their symbols", async () => {
    const cases: ReadonlyArray<readonly [string, string, readonly string[]]> = [
      ["o.py", "def alpha(x):\n    return 'BODY_py'\n\nclass Beta:\n    def method(self):\n        pass\n", ["alpha", "Beta", "method"]],
      ["o.go", "package demo\n\nfunc Alpha() {}\n\ntype Beta struct {\n  ID int\n}\n", ["Alpha", "Beta"]],
      ["o.rs", "pub fn alpha() {}\n\npub struct Beta {\n    pub id: u32,\n}\n", ["alpha", "Beta"]],
      ["o.java", "class Beta {\n  void alpha() {}\n}\n", ["Beta", "alpha"]],
      ["o.c", "int alpha(void) { return 1; }\nstruct Beta { int id; };\n", ["alpha", "Beta"]],
      ["o.cpp", "int alpha() { return 1; }\nclass Beta {\n public:\n  int m() { return 2; }\n};\n", ["alpha", "Beta", "m"]],
      ["o.cs", "class Beta {\n  void Alpha() {}\n}\n", ["Beta", "Alpha"]],
      ["o.rb", "def alpha\n  1\nend\n", ["alpha"]],
      ["o.lua", "function alpha()\nend\n", ["alpha"]],
      ["o.sh", "alpha() {\n  echo hi\n}\n", ["alpha"]],
      ["o.json", "{\"alpha\": {\"beta\": 1}}\n", ["alpha", "beta"]],
      ["o.yaml", "alpha:\n  beta: 1\n", ["alpha", "beta"]],
      ["o.mjs", "export function alpha() { return 'BODY_js'; }\n", ["alpha"]],
    ];
    for (const [name, source, expected] of cases) {
      write(name, source);
      const result = await call(harness(), { path: name, outline: true });
      const details = result["details"] as Record<string, unknown>;
      const names = (details["symbols"] as Array<{ name: string }>).map((symbol) => symbol.name);
      for (const want of expected) {
        assert.ok(names.includes(want), `${name}: ${want} missing from ${JSON.stringify(names)}`);
      }
      assert.equal(textOf(result).includes("BODY_"), false, `${name}: body leaked`);
    }
  });

  test("a file with no mapped symbols lists none, honestly", async () => {
    write("empty.ts", "export const answer = 42;\n");
    const result = await call(harness(), { path: "empty.ts", outline: true });
    const details = result["details"] as Record<string, unknown>;
    assert.deepEqual(details["symbols"], []);
    assert.equal(details["omitted"], 0);
    assert.match(textOf(result), /\(no symbols\)/);
  });

  test("php and vue are refused as unsupported-language before any file access", async () => {
    const unsupported = (path: string): string =>
      `read: outline is not supported for ${path} (unsupported-language: no registered grammar for this extension); use a plain read with offset/limit or search for the identifier.`;
    assert.equal(await rejectionOf(harness(), { path: "absent.php", outline: true }), unsupported("absent.php"));
    write("page.vue", "<template><div/></template>\n");
    assert.equal(await rejectionOf(harness(), { path: "page.vue", outline: true }), unsupported("page.vue"));
    write("code.php", "<?php function alpha() {}\n");
    assert.equal(await rejectionOf(harness(), { path: "code.php", outline: true }), unsupported("code.php"));
  });

  test("invalid UTF-8, over-cap and parser failures are named refusals", async () => {
    writeFileSync(join(root, "bad-utf8.ts"), Buffer.from([0x65, 0x78, 0x70, 0x6f, 0x72, 0x74, 0x20, 0xff, 0x0a]));
    assert.equal(
      await rejectionOf(harness(), { path: "bad-utf8.ts", outline: true }),
      "read: outline for bad-utf8.ts was refused: the captured bytes are not valid UTF-8.",
    );
    const wide = `// ${"x".repeat(600)}`;
    write("huge-explicit.ts", `${Array.from({ length: 2100 }, () => wide).join("\n")}\nexport function beyondCap(): void {}\n`);
    assert.equal(
      await rejectionOf(harness(), { path: "huge-explicit.ts", outline: true }),
      `read: outline for huge-explicit.ts exceeds the ${String(READ_OUTLINE_MAX_CAPTURE_BYTES)}-byte capture cap and was refused; use a plain read with offset/limit instead.`,
    );
    write("broken-explicit.py", "def broken(:\n    pass\n");
    assert.equal(
      await rejectionOf(harness(), { path: "broken-explicit.py", outline: true }),
      "read: outline for broken-explicit.py was refused: parser failure (the file does not parse under its registered grammar).",
    );
  });

  test("a missing file is a named read failure and an aborted call is cancelled", async () => {
    const message = await rejectionOf(harness(), { path: "absent.ts", outline: true });
    assert.match(message, /^read: outline for absent\.ts could not be read: ENOENT/);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(async () => await harness().execute("c", { path: "explicit.ts", outline: true }, controller.signal, undefined, toolContext()), /Operation aborted/);
  });

  test("outline never records or refreshes a read snapshot", async () => {
    const snapshots = createReadSnapshots();
    const tool = harness(undefined, undefined, snapshots);
    await call(tool, { path: "explicit.ts", outline: true });
    assert.equal(snapshots.lookup(join(root, "explicit.ts")), undefined, "outline-only recorded a snapshot");
    await call(tool, { path: "explicit.ts" });
    const recorded = snapshots.lookup(join(root, "explicit.ts"));
    assert.ok(recorded !== undefined);
    write("explicit.ts", `${EXPLICIT_SOURCE}// changed after the plain read\n`);
    await call(tool, { path: "explicit.ts", outline: true });
    assert.equal(snapshots.lookup(join(root, "explicit.ts")), recorded, "outline refreshed the snapshot");
    write("explicit.ts", EXPLICIT_SOURCE);
  });

  test("explicit outline of the big fixture lists head symbols the tail footer omits, and vice versa no footer shows", async () => {
    const { text } = largeSource();
    write("big-explicit.ts", text);
    const outlined = textOf(await call(harness(), { path: "big-explicit.ts", outline: true }));
    assert.ok(outlined.includes("- 10-12 function earlyShown(): number"), outlined.slice(0, 400));
    assert.ok(outlined.includes("- 2010-2012 interface TailInterface"), outlined.slice(-400));
    assert.equal(outlined.includes("omitted tail"), false);
    // The automatic footer contract is unchanged beside it.
    const plain = textOf(await call(harness(), { path: "big-explicit.ts" }));
    assert.ok(plain.includes(READ_OUTLINE_MARKER));
    // The host body shows earlyShown (it is within the shown window); its footer must not list it.
    assert.equal(plain.slice(plain.indexOf(READ_OUTLINE_MARKER)).includes("earlyShown"), false, "the footer grew to whole-file coverage");
  });
});

describe("explicit outline formatting caps and dedup (shared helper)", () => {
  const format = (explicitOutlineModule as Record<string, unknown>)["formatExplicitReadOutline"] as
    | ((path: string, symbols: readonly Record<string, unknown>[]) => { text: string; symbols: readonly Record<string, unknown>[]; omitted: number })
    | undefined;
  const build = (explicitOutlineModule as Record<string, unknown>)["buildExplicitReadOutline"] as
    | ((request: { path: string; bytes: Buffer; complete: boolean }) => Promise<unknown>)
    | undefined;

  test("the caps constants are the documented 100 symbols / 8192 bytes", () => {
    assert.equal((explicitOutlineModule as Record<string, unknown>)["READ_EXPLICIT_OUTLINE_MAX_SYMBOLS"], 100);
    assert.equal((explicitOutlineModule as Record<string, unknown>)["READ_EXPLICIT_OUTLINE_MAX_BYTES"], 8192);
  });

  test("exact duplicates collapse before counting, and ranges are stated once", () => {
    assert.ok(format !== undefined, "formatExplicitReadOutline is exported");
    const dup = { kind: "function", name: "alpha", signature: "()", startLine: 1, endLine: 2 };
    const other = { kind: "function", name: "beta", signature: "()", startLine: 4, endLine: 5 };
    const out = format("x.ts", [dup, dup, other]);
    assert.equal(out.symbols.length, 2);
    assert.equal(out.omitted, 0);
    assert.equal(out.text.split("alpha()").length - 1, 1);
  });

  test("the listing is clipped at 100 symbols and 8192 bytes with an exact omitted count", () => {
    assert.ok(format !== undefined);
    const many = Array.from({ length: 150 }, (_entry, index) => ({
      kind: "function",
      name: `fn${String(index)}`,
      signature: `(${ "x".repeat(200) })`,
      startLine: index * 2 + 1,
      endLine: index * 2 + 2,
    }));
    const out = format("x.ts", many);
    assert.ok(out.symbols.length <= 100);
    assert.equal(out.symbols.length + out.omitted, 150);
    assert.ok(Buffer.byteLength(out.text, "utf8") <= 8192, String(Buffer.byteLength(out.text, "utf8")));
    assert.match(out.text, /more symbols omitted/);
  });

  test("the builder names unsupported, incomplete, over-cap, invalid-UTF-8 and parser states", async () => {
    assert.ok(build !== undefined, "buildExplicitReadOutline is exported");
    const bytes = Buffer.from("export function alpha() {}\n", "utf8");
    assert.deepEqual(await build({ path: "x.php", bytes, complete: true }), { status: "unsupported-language" });
    assert.deepEqual(await build({ path: "x.ts", bytes, complete: false }), { status: "incomplete" });
    assert.deepEqual(
      await build({ path: "x.ts", bytes: Buffer.alloc(READ_OUTLINE_MAX_CAPTURE_BYTES + 1, 0x61), complete: true }),
      { status: "over-cap" },
    );
    assert.deepEqual(await build({ path: "x.ts", bytes: Buffer.from([0xff, 0xfe]), complete: true }), { status: "invalid-utf8" });
    assert.equal(((await build({ path: "x.py", bytes: Buffer.from("def broken(:\n", "utf8"), complete: true })) as { status: string }).status, "parser-failure");
  });
});

describe("verifier blockers: empty or comment-only valid trees list no symbols", () => {
  const emptyCases: ReadonlyArray<readonly [string, string]> = [
    ["empty.py", ""],
    ["empty.rs", ""],
    ["empty.go", ""],
    ["empty.lua", ""],
    ["empty.yaml", ""],
    ["empty.json", ""],
    ["blank.py", "  \n\n"],
    ["blank.rs", "   \n"],
    ["comment.py", "# only a comment\n"],
    ["comment.rs", "// only a comment\n"],
    ["comment.lua", "-- only a comment\n"],
    ["comment.yaml", "# only a comment\n"],
  ];

  test("the direct helper returns an ok (no symbols) listing for empty/blank/comment-only files", async () => {
    for (const [path, source] of emptyCases) {
      const result = await buildExplicitReadOutline({ path, bytes: Buffer.from(source, "utf8"), complete: true });
      assert.deepEqual(
        result,
        { status: "ok", text: `[read outline: ${path}]\n(no symbols)`, symbols: [], omitted: 0 },
        path,
      );
    }
  });

  test("the read tool returns the (no symbols) listing in text, details and structuredContent", async () => {
    write("empty.py", "");
    const result = await call(harness(), { path: "empty.py", outline: true });
    const text = textOf(result);
    assert.equal(text, "[read outline: empty.py]\n(no symbols)");
    assert.equal(result["structuredContent"], text);
    assert.deepEqual(result["details"], { selector: "outline", path: "empty.py", symbols: [], omitted: 0 });
    write("blank.py", "  \n\n");
    assert.equal(textOf(await call(harness(), { path: "blank.py", outline: true })), "[read outline: blank.py]\n(no symbols)");
    write("comment.py", "# only a comment\n");
    assert.equal(textOf(await call(harness(), { path: "comment.py", outline: true })), "[read outline: comment.py]\n(no symbols)");
  });

  test("a missing grammar/backend is grammar-unavailable for valid source, distinct from parser failure", async () => {
    const missingGrammar = {
      parse: (): never => {
        throw new Error("grammar not registered");
      },
      pattern: (): never => {
        throw new Error("grammar not registered");
      },
      ensureLanguage: async (): Promise<boolean> => false,
    } as never;
    const validPython = Buffer.from("def alpha():\n    pass\n", "utf8");
    assert.deepEqual(
      await buildExplicitReadOutline({ path: "valid.py", bytes: validPython, complete: true }, { backend: missingGrammar }),
      { status: "grammar-unavailable" },
      "valid Python with an unavailable grammar must not be diagnosed as a parse failure",
    );
    assert.deepEqual(
      await buildExplicitReadOutline({ path: "valid.py", bytes: validPython, complete: true }, { backend: null }),
      { status: "grammar-unavailable" },
      "a missing native backend is backend-unavailable, not a parse failure",
    );
    assert.deepEqual(await extractSymbolsDetailed("python", "def alpha():\n    pass\n", missingGrammar), {
      status: "grammar-unavailable",
    });
    assert.equal(
      readOutlineGrammarUnavailableMessage("valid.py"),
      "read: outline for valid.py was refused: grammar unavailable (grammar-unavailable: the optional parser " +
        "grammar/backend for this extension could not be loaded); use a plain read with offset/limit or search for the identifier.",
    );
    // The same valid source parses when the grammar is present, and real malformed source still fails as a parse.
    assert.equal(((await buildExplicitReadOutline({ path: "valid.py", bytes: validPython, complete: true })) as { status: string }).status, "ok");
    assert.deepEqual(
      await buildExplicitReadOutline({ path: "broken.py", bytes: Buffer.from("def broken(:\n    pass\n", "utf8"), complete: true }),
      { status: "parser-failure" },
    );
    assert.deepEqual(await extractSymbolsDetailed("python", "def broken(:\n    pass\n"), { status: "parser-failure" });
  });

  test("an abort raised while the grammar resolves cancels instead of returning a listing", async () => {
    const controller = new AbortController();
    const slowGrammar = {
      parse: (): never => {
        throw new Error("unreachable: the abort must land first");
      },
      pattern: (): never => {
        throw new Error("unreachable: the abort must land first");
      },
      ensureLanguage: async (): Promise<boolean> => {
        controller.abort();
        return true;
      },
    } as never;
    await assert.rejects(
      async () =>
        await buildExplicitReadOutline(
          { path: "valid.py", bytes: Buffer.from("def alpha():\n    pass\n", "utf8"), complete: true },
          { backend: slowGrammar, signal: controller.signal },
        ),
      /Operation aborted/,
    );
    // A signal aborted before the call rejects the same way, before any grammar work.
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      async () =>
        await buildExplicitReadOutline(
          { path: "valid.py", bytes: Buffer.from("def alpha():\n    pass\n", "utf8"), complete: true },
          { signal: preAborted.signal },
        ),
      /Operation aborted/,
    );
  });

  test("a real malformed parse is still a parser failure, not an empty listing", async () => {
    const broken = await buildExplicitReadOutline({
      path: "broken.py",
      bytes: Buffer.from("def broken(:\n    pass\n", "utf8"),
      complete: true,
    });
    assert.deepEqual(broken, { status: "parser-failure" });
    const truncatedJson = await buildExplicitReadOutline({
      path: "broken.json",
      bytes: Buffer.from("{\n", "utf8"),
      complete: true,
    });
    assert.deepEqual(truncatedJson, { status: "parser-failure" });
    // A nonempty Python file still lists its symbols beside the empty cases.
    const live = await extractSymbols("python", "def alpha():\n    pass\n");
    assert.deepEqual(live?.map((symbol) => symbol.name), ["alpha"]);
  });
});

describe("verifier blockers: signatures never carry nested executable bodies", () => {
  async function signatureOf(language: Parameters<typeof extractSymbols>[0], source: string, name: string): Promise<string> {
    const symbols = await extractSymbols(language, source);
    assert.ok(symbols !== undefined, `${language}: parse refused for ${source}`);
    const symbol = symbols.find((entry) => entry.name === name);
    assert.ok(symbol !== undefined, `${language}: ${name} missing from ${JSON.stringify(symbols)}`);
    return symbol.signature;
  }

  test("a TS default arrow-function body never reaches the signature, helper or tool output", async () => {
    const source = 'function f(x = () => { return "BODY_IN_DEFAULT"; }) { return 1; }\n';
    assert.equal(await signatureOf("TypeScript", source, "f"), "(x = () => {\u2026})");
    write("leak.ts", source);
    const result = await call(harness(), { path: "leak.ts", outline: true });
    const text = textOf(result);
    assert.ok(text.includes("- 1-1 function f(x = () => {\u2026})"), text);
    assert.equal(text.includes("BODY_IN_DEFAULT"), false, "body leaked into outline text");
    assert.equal(JSON.stringify(result["details"]).includes("BODY_IN_DEFAULT"), false, "body leaked into details");
    assert.equal(String(result["structuredContent"]).includes("BODY_IN_DEFAULT"), false, "body leaked into structuredContent");
  });

  test("the automatic tail footer keeps the legacy raw signature byte for byte, explicit stays sanitized", async () => {
    const lines: string[] = Array.from({ length: 2100 }, (_line, index) => `// filler ${String(index + 1)}`);
    lines[2049] = 'function f(x = () => { return "BODY_IN_DEFAULT"; }) {';
    lines[2050] = "  return 1;";
    lines[2051] = "}";
    write("leak-tail.ts", `${lines.join("\n")}\n`);
    // Baseline footer, byte for byte: the automatic map quotes the declaration's raw signature.
    const expectedFooter =
      "[read outline: symbols in the omitted tail of leak-tail.ts; next offset=2001]\n" +
      '- 2050-2052 function f(x = () => { return "BODY_IN_DEFAULT"; })';
    const footer = await buildReadOutlineFooter({
      path: "leak-tail.ts",
      bytes: Buffer.from(`${lines.join("\n")}\n`, "utf8"),
      complete: true,
      shownLines: 2000,
      nextOffset: 2001,
    });
    assert.equal(footer, expectedFooter);
    assert.equal(Buffer.byteLength(footer ?? "", "utf8"), Buffer.byteLength(expectedFooter, "utf8"));
    const plain = textOf(await call(harness(), { path: "leak-tail.ts" }));
    assert.equal(plain.slice(plain.indexOf(READ_OUTLINE_MARKER)), expectedFooter, plain.slice(-400));
    // The explicit listing of the very same file remains body-free in every output surface.
    const explicit = await call(harness(), { path: "leak-tail.ts", outline: true });
    assert.ok(textOf(explicit).includes("- 2050-2052 function f(x = () => {\u2026})"), textOf(explicit));
    assert.equal(JSON.stringify(explicit).includes("BODY_IN_DEFAULT"), false, "explicit outline leaked the nested body");
  });

  test("TS defaults: expression bodies, callbacks, objects, methods and class methods are body-free", async () => {
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ['function f(x = () => "BODY_EXPR") {}\n', "f", "(x = () => \u2026)"],
      ['function f(x = register(() => "BODY_CALL")) {}\n', "f", "(x = register(() => \u2026))"],
      ['function f(opts = { cb: () => "BODY_OBJ" }) {}\n', "f", "(opts = { cb: () => \u2026 })"],
      ['function f(opts = { m() { return "BODY_OBJ_METHOD"; } }) {}\n', "f", "(opts = { m() {\u2026} })"],
      ['const h = (x = () => "BODY_ARROW_DEF") => x;\n', "h", "(x = () => \u2026)"],
    ];
    for (const [source, name, expected] of cases) {
      assert.equal(await signatureOf("TypeScript", source, name), expected, source);
    }
    assert.equal(
      await signatureOf("TypeScript", 'class C { m(x = () => { return "BODY_METHOD"; }) { return x; } }\n', "m"),
      "(x = () => {\u2026})",
    );
    const classSig = await signatureOf("TypeScript", 'function f(x = class { m() { return "BODY_CLASS"; } }) {}\n', "f");
    assert.ok(classSig.includes("class"), classSig);
    assert.equal(classSig.includes("BODY_CLASS"), false, classSig);
    const nested = await signatureOf("TypeScript", 'function f(x = () => () => "BODY_NESTED") {}\n', "f");
    assert.equal(nested.includes("BODY_NESTED"), false, nested);
  });

  test("meaningful TS signature detail is retained: simple defaults and callback types", async () => {
    const signature = await signatureOf(
      "TypeScript",
      'function g(a = 1, b = "keep_str", cb: (x: number) => number = (y) => y + 1) { return a; }\n',
      "g",
    );
    assert.equal(signature, '(a = 1, b = "keep_str", cb: (x: number) => number = (y) => \u2026)');
  });

  test("Python lambda defaults are body-free while simple defaults survive", async () => {
    assert.equal(await signatureOf("python", "def f(cb=lambda: 'BODY_PY'):\n    pass\n", "f"), "(cb=lambda: \u2026)");
    assert.equal(await signatureOf("python", "def g(a=1, b='keep'):\n    pass\n", "g"), "(a=1, b='keep')");
    assert.equal(
      await signatureOf("python", "class C:\n    def m(self, cb=lambda: 'BODY_PY_M'):\n        pass\n", "m"),
      "(self, cb=lambda: \u2026)",
    );
    assert.equal(
      await signatureOf("python", "lam = lambda cb=lambda: 'BODY_PY_LAM': cb()\n", "lam"),
      "(cb=lambda: \u2026)",
    );
  });

  test("other grammars: callback/lambda defaults are body-free, callback types are retained", async () => {
    const ruby = await signatureOf("ruby", "def f(cb = ->(q) { 'BODY_RB' })\n  nil\nend\n", "f");
    assert.ok(ruby.includes("->(q) {\u2026}"), ruby);
    assert.equal(ruby.includes("BODY_RB"), false, ruby);
    const rubyCall = await signatureOf("ruby", "def f(cb = lambda { 'BODY_RB2' })\n  nil\nend\n", "f");
    assert.ok(rubyCall.includes("lambda {\u2026}"), rubyCall);
    assert.equal(rubyCall.includes("BODY_RB2"), false, rubyCall);
    assert.equal(
      await signatureOf("cpp", "int g(int x = []{ return 42; }()) { return x; }\n", "g"),
      "(int x = []{\u2026}())",
    );
    const csharp = await signatureOf(
      "csharp",
      "class C { void M(System.Func<int> f = () => 42) { } }\n",
      "M",
    );
    assert.ok(csharp.includes("() => \u2026"), csharp);
    assert.equal(csharp.includes("42"), false, csharp);
    // Callback/function types carry no executable body and stay exact.
    assert.equal(
      await signatureOf("rust", "pub fn f(cb: impl Fn(i32) -> i32) -> i32 { cb(1) }\n", "f"),
      "(cb: impl Fn(i32) -> i32) -> i32",
    );
    assert.equal(
      await signatureOf("rust", "pub fn g(f: fn(i32) -> i32) {}\n", "g"),
      "(f: fn(i32) -> i32)",
    );
    assert.equal(
      await signatureOf("go", "package p\nfunc F(cb func(int) int) int { return cb(1) }\n", "F"),
      "(cb func(int) int) int",
    );
    assert.equal(
      await signatureOf("java", "class C { int m(java.util.function.Supplier<Integer> s) { return 1; } }\n", "m"),
      "(java.util.function.Supplier<Integer> s)",
    );
    assert.equal(
      await signatureOf("c", "int f(int (*cb)(int)) { return cb(1); }\n", "f"),
      "(int (*cb)(int))",
    );
    assert.equal(
      await signatureOf("lua", "local function f(cb) return cb() end\n", "f"),
      "(cb)",
    );
  });
});

describe("one reads batch reads several symbols or ranges of the same file", () => {
  const MULTI_SOURCE = [
    "export function alphaFn(): number {",
    '  return 1; // RANGE_ALPHA_BODY',
    "}",
    "",
    "export function betaFn(): number {",
    '  return 2; // RANGE_BETA_BODY',
    "}",
    "",
  ].join("\n");

  function multiOutcome(name: string, startLine: number, endLine: number): EvidenceOutcome {
    return {
      status: "ok",
      value: {
        items: [
          {
            id: `codegraph:multi.ts:${name}`,
            kind: "symbol",
            provenance: { provider: "codegraph", operation: "query --json", revision: "codegraph/1" },
            confidence: "verified",
            freshness: "current",
            refs: [
              {
                workspaceId: "workspace-1",
                relativePath: "multi.ts",
                contentHash: createHash("sha256").update(MULTI_SOURCE).digest("hex"),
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

  before(() => {
    write("multi.ts", MULTI_SOURCE);
  });

  test("outline-derived offset/limit ranges ride the one reads call", async () => {
    const result = await call(harness(), {
      path: "multi.ts",
      reads: [
        { offset: 1, limit: 3 },
        { offset: 5, limit: 3 },
      ],
    });
    const text = textOf(result);
    assert.match(text, /\[read 1\/2: multi\.ts\]/);
    assert.match(text, /\[read 2\/2: multi\.ts\]/);
    assert.ok(text.includes("RANGE_ALPHA_BODY"));
    assert.ok(text.includes("RANGE_BETA_BODY"));
    const details = result["details"] as { items: Array<Record<string, unknown>>; omitted: number };
    assert.deepEqual(details.items.map((item) => item["status"]), ["read", "read"]);
    assert.equal(details.omitted, 0);
  });

  test("the outline-first workflow needs no structural provider; symbol items name the missing provider", async () => {
    // No authorization is composed here, so no structural provider exists: outline-derived
    // offset/limit ranges must still work, in one reads call, with no graph involved.
    const outlined = await call(harness(), { path: "multi.ts", outline: true });
    const outlineText = textOf(outlined);
    assert.ok(outlineText.includes("- 1-3 function alphaFn(): number"), outlineText);
    assert.ok(outlineText.includes("- 5-7 function betaFn(): number"), outlineText);
    const ranged = await call(harness(), {
      path: "multi.ts",
      reads: [
        { offset: 1, limit: 3 },
        { offset: 5, limit: 3 },
      ],
    });
    assert.ok(textOf(ranged).includes("RANGE_ALPHA_BODY"), textOf(ranged));
    assert.ok(textOf(ranged).includes("RANGE_BETA_BODY"), textOf(ranged));
    assert.deepEqual(
      (ranged["details"] as { items: Array<Record<string, unknown>> }).items.map((item) => item["status"]),
      ["read", "read"],
    );
    // A mixed batch whose first item asks by symbol refuses that item by name (no provider composed),
    // while the outline-derived range item beside it still reads.
    const mixed = await call(harness(), {
      path: "multi.ts",
      reads: [{ symbol: "alphaFn" }, { offset: 5, limit: 3 }],
    });
    const mixedText = textOf(mixed);
    const symbolError =
      'read: symbol "alphaFn" cannot be resolved from multi.ts: no structural provider is composed; ' +
      "use `read` with offset/limit or `search` for the identifier";
    assert.ok(mixedText.includes(symbolError), mixedText);
    assert.ok(mixedText.includes("RANGE_BETA_BODY"), mixedText);
    const mixedDetails = mixed["details"] as { items: Array<Record<string, unknown>> };
    assert.equal(mixedDetails.items[0]?.["status"], "error");
    assert.equal(mixedDetails.items[0]?.["error"], symbolError);
    assert.equal(mixedDetails.items[1]?.["status"], "read");
  });

  test("two {path,symbol} items of one file in one reads call both return their bodies", async () => {
    const script: StructuralScript = {
      search: (query) =>
        query.term === "alphaFn"
          ? multiOutcome("alphaFn", 1, 3)
          : multiOutcome("betaFn", 5, 7),
    };
    const structural = fakeStructural(script);
    const tool = harness(
      () =>
        ({
          status: "authorized",
          tools: ["read"],
          providers: { structural, lazyIndex: false },
          defaults: { role: "default", modelProfile: "universal" },
        }) as never,
    );
    const result = await call(tool, {
      path: "multi.ts",
      reads: [{ symbol: "alphaFn" }, { symbol: "betaFn" }],
    });
    const text = textOf(result);
    assert.ok(text.includes("RANGE_ALPHA_BODY"), text);
    assert.ok(text.includes("RANGE_BETA_BODY"), text);
    const details = result["details"] as { items: Array<Record<string, unknown>>; omitted: number };
    assert.deepEqual(
      details.items.map((item) => [item["status"], item["selector"], item["value"], item["startLine"], item["endLine"]]),
      [
        ["read", "symbol", "alphaFn", 1, 3],
        ["read", "symbol", "betaFn", 5, 7],
      ],
    );
    assert.deepEqual(structural.searches.map((query) => query.term), ["alphaFn", "betaFn"]);
  });

  test("an outline item rides reads, alone and beside a range; a per-item path is refused by name", async () => {
    const alone = await call(harness(), { path: "multi.ts", reads: [{ outline: true }] });
    assert.ok(textOf(alone).includes("- 1-3 function alphaFn(): number"), textOf(alone));
    assert.ok(textOf(alone).includes("- 5-7 function betaFn(): number"), textOf(alone));
    const beside = await call(harness(), {
      path: "multi.ts",
      reads: [{ outline: true }, { offset: 5, limit: 3 }],
    });
    assert.match(textOf(beside), /\[read 1\/2: multi\.ts \(outline\)\]/);
    assert.ok(textOf(beside).includes("- 1-3 function alphaFn(): number"), textOf(beside));
    assert.ok(textOf(beside).includes("RANGE_BETA_BODY"), textOf(beside));
    assert.equal(
      await rejectionOf(harness(), { path: "multi.ts", reads: [{ path: "other.ts", offset: 1 }] as never }),
      'read: "reads" item 1: "path" is not allowed inside "reads"; one call reads one file — ' +
        "make a separate read call (or Code Mode call) per file.",
    );
  });

  test("a range outline lists only the symbols intersecting its window, with no source text", async () => {
    const result = await call(harness(), {
      path: "multi.ts",
      reads: [{ offset: 5, limit: 3, outline: true }],
    });
    const text = textOf(result);
    assert.equal(text.includes("RANGE_BETA_BODY"), false, text);
    assert.ok(text.includes("- 5-7 function betaFn(): number"), text);
    assert.equal(text.includes("alphaFn"), false, text);
    const details = result["details"] as Record<string, unknown>;
    assert.equal(details["selector"], "outline");
    assert.equal((details["symbols"] as unknown[]).length, 1);
  });
});
