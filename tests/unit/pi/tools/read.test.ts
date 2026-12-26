import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";

import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";
import Value from "typebox/value";

import type { EvidenceOutcome, ExtractRequest, SymbolQuery } from "../../../../contracts/evidence.ts";
import type { KnowledgeProvider } from "../../../../contracts/ports.ts";
import type { RequestContext } from "../../../../contracts/workspace.ts";
import { createKnowledgeProvider } from "../../../../lib/providers/knowledge/index.ts";
import type { ExplorePlan } from "../../../../lib/pi/tools/explore.ts";
import {
  createReadReplacementTool,
  normalizeLegacyReadArguments,
  prepareReadReplacementArguments,
  READ_BATCH_EMPTY_MESSAGE,
  READ_PATH_REQUIRED_MESSAGE,
  READ_REPLACEMENT_TOOL_NAME,
  readBatchFieldMessage,
  readItemPathMessage,
  registerReadReplacementTool,
  type ReadReplacementInput,
} from "../../../../lib/pi/tools/read.ts";
import { createReadSnapshots, READ_SNAPSHOT_MAX_BYTES, type ReadSnapshots } from "../../../../lib/context/read-snapshots.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";
import { fakeStructural, type StructuralScript } from "../../intelligence/support.ts";

/**
 * The `read` replacement (A02): a strict superset of the host's own contract.
 *
 * The native half is compared against the host's own definition for the same call, so a divergence
 * cannot pass: the host does not compare a replacement's output with the tool it replaced
 * (ADR-0012, decision 4). The selector half goes through the knowledge provider's public surface;
 * the injected provider exists only for the refusal states the real provider cannot be made to
 * produce on demand (stale spans, cuts, ambiguity), and each one is reported as a state, never as
 * current bytes.
 */

const HANDBOOK = [
  "# Project handbook",
  "",
  "Intro paragraph.",
  "",
  "## Configuration",
  "",
  "Outer retries.",
  "",
  "## Usage",
  "",
  "### Configuration",
  "",
  "Inner usage retries.",
  "",
  "## Setup",
  "",
  "Setup body.",
  "",
].join("\n");

const SETTINGS_JSON = ['{', '  "service": {', '    "name": "widget-service",', '    "a/b": 1', "  }", "}", ""].join("\n");

const VALUES_YAML = ["service:", "  name: widget-service", "  limits:", "    retries: 2", ""].join("\n");

const PYPROJECT_TOML = ["[service]", 'name = "widget-service"', "retries = 3", ""].join("\n");

const CODE = ["export const answer = 42;", ""].join("\n");

const SAMPLE_TEXT = "ALPHA\nBETA_MARKER\nGAMMA\n";

let root = "";

before(() => {
  root = mkdtempSync(join(tmpdir(), "pi-read-replacement-"));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(relativePath: string, content: string): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

/** Resolved lazily: the fixture root only exists once the suite's first hook has run. */
function resolved(): WorkspaceResolution {
  return { status: "resolved", workspace: { id: "workspace-1", root } };
}

function toolContext(cwd = root): unknown {
  return {
    cwd,
    sessionManager: { getSessionId: () => "session-read", getLeafId: () => "leaf-read" },
    isProjectTrusted: () => false,
  };
}

interface Registered {
  name: string;
  description: string;
  parameters: { properties?: Record<string, unknown>; required?: readonly string[] };
  promptSnippet?: string;
  promptGuidelines?: readonly string[];
  outputSchema?: unknown;
  execute: (
    id: string,
    params: ReadReplacementInput,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

interface HarnessOptions {
  readonly knowledge?: () => KnowledgeProvider;
  readonly resolveWorkspace?: (cwd: string) => Promise<WorkspaceResolution>;
  readonly authorization?: () => ExplorePlan;
  readonly snapshots?: ReadSnapshots;
}

function harness(options: HarnessOptions = {}): Registered {
  return createReadReplacementTool({
    resolveWorkspace: options.resolveWorkspace ?? (async () => resolved()),
    ...(options.knowledge === undefined ? {} : { knowledge: options.knowledge }),
    ...(options.authorization === undefined ? {} : { authorization: options.authorization }),
    ...(options.snapshots === undefined ? {} : { snapshots: options.snapshots }),
  }) as unknown as Registered;
}

async function call(
  tool: Registered,
  params: ReadReplacementInput,
  options: { signal?: AbortSignal; cwd?: string } = {},
): Promise<Record<string, unknown>> {
  return await tool.execute("call-1", params, options.signal, undefined, toolContext(options.cwd ?? root));
}

function textOf(result: Record<string, unknown>): string {
  const content = result["content"];
  assert.ok(Array.isArray(content), "the result carries content blocks");
  return (content as Array<{ text?: string }>).map((block) => block.text ?? "").join("\n");
}

/** A provider that answers one fixed outcome; used only for states real bytes cannot produce. */
function fixedProvider(outcome: EvidenceOutcome, seen?: ExtractRequest[]): () => KnowledgeProvider {
  const provider: KnowledgeProvider = {
    capabilities: () => ({
      kinds: ["docs", "config", "unknown"],
      structuredFormats: ["markdown", "json", "yaml", "toml"],
      lineFallback: true,
      cancellation: true,
      index: false,
    }),
    discover: async () => ({ status: "no-matches", value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] } }),
    extract: async (_ctx: RequestContext, request: ExtractRequest) => {
      seen?.push(request);
      return outcome;
    },
    close: async () => undefined,
  };
  return () => provider;
}

function unitItem(
  overrides: Record<string, unknown> = {},
  unitOverrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "knowledge:doc.md:1-2:unit",
    kind: "document-section",
    text: "# Heading\n\nbody\n",
    provenance: { provider: "knowledge", operation: "extract", revision: "knowledge/1", extraction: "markdown-headings/1" },
    confidence: "verified",
    freshness: "current",
    refs: [
      {
        workspaceId: "workspace-1",
        relativePath: "doc.md",
        contentHash: "a".repeat(64),
        startLine: 1,
        endLine: 2,
        contentKind: "docs",
        unit: {
          kind: "section",
          headingAncestry: ["Heading"],
          extraction: "structured",
          parser: "markdown/1",
          truncated: false,
          ...unitOverrides,
        },
      },
    ],
    ...overrides,
  };
}

/** Every selector refusal is an error in the host loop: the call throws, the host renders it. */
async function rejection(tool: Registered, params: ReadReplacementInput): Promise<string> {
  try {
    const result = await call(tool, params);
    assert.fail(`the call was expected to be rejected, it returned ${JSON.stringify(result)}`);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe("the plain read is the host's own contract", () => {
  before(() => {
    write("sample.txt", SAMPLE_TEXT);
  });

  test("the declared surface is only path (required) and reads (optional, 1-10)", () => {
    const tool = harness();
    const native = createReadToolDefinition(root) as unknown as Registered;
    assert.equal(tool.name, READ_REPLACEMENT_TOOL_NAME);
    assert.deepEqual(Object.keys(tool.parameters.properties ?? {}).sort(), ["path", "reads"]);
    assert.deepEqual(tool.parameters.required, ["path"], "path is the one required field; reads stays optional");
    for (const removed of ["offset", "limit", "outline", "section", "key", "symbol", "symbols"]) {
      assert.equal(removed in (tool.parameters.properties ?? {}), false, `no duplicated top-level ${removed}`);
    }
    const readsProperty = tool.parameters.properties?.["reads"] as Record<string, unknown>;
    assert.equal(readsProperty["minItems"], 1);
    assert.equal(readsProperty["maxItems"], 10);
    assert.equal(String(readsProperty["description"]), "Same-file `reads` items (omit for whole file): range, `outline:true`, `symbol`, `key` or `section` — one nonempty form per item; forms/examples in guidelines.");
    const hostPath = native.parameters.properties?.["path"] as { type?: unknown; description?: string };
    const ourPath = tool.parameters.properties?.["path"] as { type?: unknown; description?: string };
    assert.equal(ourPath.type, hostPath.type, "path keeps the host's type");
    assert.equal(
      ourPath.description?.startsWith(String(hostPath.description)),
      true,
      "path keeps the host's own description and adds the form sentence after it",
    );
    assert.match(String(ourPath.description), /one file/);
    assert.match(String(ourPath.description), /reads/);
    assert.deepEqual(tool.outputSchema, native.outputSchema);
    assert.equal(tool.description, native.description, "the description is the host's own, byte for byte");
  });

  /**
   * T34/L46: the form rule is the handler's, because the root of the input schema carries nothing
   * the providers refuse to parse. The observable outcome is unchanged — the call fails, no file is
   * read, and the single-file form is refused in the host's own words.
   */
  test("a call without a path is refused in the host's own words, after legacy normalization", async () => {
    const tool = harness();
    for (const params of [{ offset: 2 }, { limit: 1 }, { section: "Intro" }, { symbol: "validateSession" }] as ReadReplacementInput[]) {
      // The exposed schema requires path, so on the host these fail validation outright; a
      // direct call is refused by the handler in the host's own missing-path words, over the
      // normalized arguments it actually judged.
      assert.equal(Value.Check(tool.parameters as never, params), false, JSON.stringify(params));
      const normalized = normalizeLegacyReadArguments(params);
      assert.equal(
        await rejection(tool, params),
        `Validation failed for tool "read":\n  - path: missing\n\nReceived arguments:\n${JSON.stringify(normalized, null, 2)}`,
        JSON.stringify(params),
      );
    }
    // An argument-less call names the one file it must pass.
    assert.equal(await rejection(tool, {}), READ_PATH_REQUIRED_MESSAGE);
  });

  test("reads is optional for the whole file and non-empty when present", async () => {
    const tool = harness();
    const ours = tool.parameters as never;
    assert.equal(Value.Check(ours, { path: "sample.txt" }), true, "omitted reads = whole file");
    assert.equal(Value.Check(ours, { path: "sample.txt", reads: [{ offset: 1, limit: 2 }] }), true);
    assert.equal(Value.Check(ours, { reads: [{ offset: 1 }] }), false, "path is required even with reads");
    assert.equal(Value.Check(ours, { path: "sample.txt", reads: [] }), false, "minItems: 1");
    assert.equal(
      Value.Check(ours, { path: "sample.txt", reads: Array.from({ length: 11 }, () => ({ offset: 1 })) }),
      false,
      "maxItems: 10",
    );
    // The item schema is compact and the handler owns item validation: malformed items reach it.
    assert.equal(Value.Check(ours, { path: "sample.txt", reads: [{ section: 7 }] }), true);
    assert.equal(Value.Check(ours, { path: "sample.txt", reads: ["not an object"] }), true);
    // Direct calls bypass host validation, so the handler refuses each shape by name.
    assert.equal(await rejection(tool, { path: "sample.txt", reads: [] }), READ_BATCH_EMPTY_MESSAGE);
    assert.match(
      await rejection(tool, { path: "sample.txt", outline: true, reads: [] }),
      /top-level "outline" cannot be combined with "reads"/,
    );
    assert.equal(
      await rejection(tool, { path: "sample.txt", reads: [{ path: "sample.txt" }] } as unknown as ReadReplacementInput),
      readItemPathMessage(1),
    );
    assert.equal(
      await rejection(tool, { path: "sample.txt", offset: 2, reads: [{ offset: 1, limit: 1 }] }),
      readBatchFieldMessage("offset"),
    );
    // prepareArguments turns legacy forms into the canonical schema before validation.
    for (const legacy of [
      { path: "sample.txt" },
      { path: "sample.txt", offset: 2, limit: 1 },
      { path: "sample.txt", section: "Intro" },
      { path: "sample.txt", outline: true },
    ]) {
      assert.equal(
        Value.Check(ours, prepareReadReplacementArguments(legacy) as never),
        true,
        JSON.stringify(legacy),
      );
    }
  });

  /**
   * S11: the host builds the `<tools>` section from `promptSnippet` alone and inherits neither field
   * from the built-in it replaced, so a replacement that drops them disappears from the prompt with
   * no runtime error. Both are declared here and the snippet names the tool.
   */
  test("the registration declares a snippet and guidelines that name read", () => {
    const tool = harness();
    const snippet = tool.promptSnippet ?? "";
    assert.notEqual(snippet.trim(), "", "a missing promptSnippet removes the tool from the system prompt");
    assert.match(snippet.toLowerCase(), /\bread\b/);
    const guidelines = tool.promptGuidelines ?? [];
    assert.ok(guidelines.length > 0, "the declaration carries guidelines");
    assert.ok(guidelines.length <= 2, "the prompt metadata is at most two short bullets per tool");
    for (const guideline of guidelines) {
      assert.match(guideline.toLowerCase(), /\bread\b/, `the bullet names the tool: ${guideline}`);
    }
    // The host's own guideline is restated, not dropped: it is the rule the model already follows.
    assert.ok(guidelines.includes("Use read instead of cat or sed."));
  });

  test("the guidelines carry concrete whole-file, range, multi-operation, selector, outline and automatic-outline forms (T2)", () => {
    const tool = harness();
    const guidelines = tool.promptGuidelines ?? [];
    const joined = guidelines.join("\n");
    for (const example of [
      "`read({path})`",
      '`read({path:"big.ts",reads:[{outline:true}]})`',
      "`read({path,reads:[{offset:10,limit:20},{offset:40,limit:5}]})`",
      "`symbol` (definition, needs the structural graph)",
      "max 10 items / 51200 bytes",
      "`section` (heading)",
      "`key` (JSON Pointer)",
      "one form per item",
      "repeat items for several selectors",
      "parallel separate `read({path,...})` calls (one per file)",
      "one Codemode script",
      "never cross-file `reads[]`",
    ]) {
      assert.ok(joined.includes(example), `guideline carries: ${example}`);
    }
    assert.equal(joined.includes("automatic tail-outline footer"), false, "low-value tail-outline footer sentence removed from guideline");
    assert.ok(Buffer.byteLength(joined, "utf8") <= 600, "guidelines stay inside the 600-byte budget");
    assert.equal(Buffer.byteLength(joined, "utf8"), 581, "exact joined guideline bytes after multi-file trim");
    const properties = (
      JSON.parse(JSON.stringify(tool.parameters)) as { properties: Record<string, { description?: string }> }
    ).properties;
    assert.deepEqual(Object.keys(properties).sort(), ["path", "reads"], "no top-level selector/outline parameters");
    assert.match(String(properties["reads"]?.description), /outline:true/);
    assert.match(String(properties["reads"]?.description), /symbol/);
  });

  test("legacy outline:false follows the normal read byte for byte", async () => {
    const tool = harness();
    const native = createReadToolDefinition(root);
    const ours = await call(tool, { path: "sample.txt", outline: false });
    const theirs = await native.execute("call-1", { path: "sample.txt" }, undefined, undefined, toolContext() as never);
    assert.deepEqual(ours, theirs as unknown as Record<string, unknown>);
    const pagedOurs = await call(tool, { path: "sample.txt", outline: false, offset: 2, limit: 1 });
    const pagedTheirs = await native.execute(
      "call-1",
      { path: "sample.txt", offset: 2, limit: 1 },
      undefined,
      undefined,
      toolContext() as never,
    );
    assert.deepEqual(pagedOurs, pagedTheirs as unknown as Record<string, unknown>);
  });

  test("legacy outline:true beside a selector is refused by name; beside paging it becomes a range outline", async () => {
    const tool = harness();
    const conflict = (field: string): string =>
      `read: "outline" cannot be combined with "${field}"; outline lists a whole file's symbols without reading its contents.`;
    for (const params of [
      { path: "sample.txt", outline: true, section: "Intro" }, { path: "sample.txt", outline: true, key: "/a" },
      { path: "sample.txt", outline: true, symbol: "f" },
    ] as ReadReplacementInput[]) {
      const field = ["section", "key", "symbol"].find((name) => (params as Record<string, unknown>)[name] !== undefined) ?? "";
      assert.equal(await rejection(tool, params), conflict(field), field);
    }
    // Top-level outline beside an explicit reads list is refused by name, before any read.
    assert.match(
      await rejection(tool, { path: "sample.txt", outline: true, reads: [{ offset: 1, limit: 1 }] }),
      /top-level "outline" cannot be combined with "reads"/,
    );
    assert.match(
      await rejection(tool, { path: "missing.ts", outline: true, reads: [{ offset: 1 }] }),
      /top-level "outline" cannot be combined with "reads"/,
      "conflict precedes file access",
    );
  });

  test("outline:true without a path is refused in the host's own missing-path words (after normalization)", async () => {
    const tool = harness();
    assert.equal(
      await rejection(tool, { outline: true }),
      'Validation failed for tool "read":\n  - path: missing\n\nReceived arguments:\n{\n  "reads": [\n    {\n      "outline": true\n    }\n  ]\n}',
    );
  });

  test("a whole-file read returns the native bytes and shape", async () => {
    const tool = harness();
    const native = createReadToolDefinition(root);
    const ours = await call(tool, { path: "sample.txt" });
    const theirs = await native.execute("call-1", { path: "sample.txt" }, undefined, undefined, toolContext() as never);
    assert.deepEqual(ours, theirs);
    assert.equal(textOf(ours), SAMPLE_TEXT);
  });

  test("offset and limit keep the native semantics, notice included", async () => {
    const tool = harness();
    const native = createReadToolDefinition(root);
    const params = { path: "sample.txt", offset: 2, limit: 1 };
    const ours = await call(tool, params);
    const theirs = await native.execute("call-1", params, undefined, undefined, toolContext() as never);
    assert.deepEqual(ours, theirs);
    assert.match(textOf(ours), /^BETA_MARKER/);
    assert.match(textOf(ours), /2 more lines in file\. Use offset=3 to continue\./);
  });

  test("an out-of-range offset fails with the native message", async () => {
    const tool = harness();
    const native = createReadToolDefinition(root);
    const params = { path: "sample.txt", offset: 9 };
    const ours = await rejection(tool, params);
    const theirs = await native
      .execute("call-1", params, undefined, undefined, toolContext() as never)
      .then(
        () => "no error",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
    assert.equal(ours, theirs);
    assert.equal(ours, "Offset 9 is beyond end of file (4 lines total)");
  });

  test("a missing file fails with the native message", async () => {
    const tool = harness();
    const native = createReadToolDefinition(root);
    const params = { path: "absent.txt" };
    const ours = await rejection(tool, params);
    const theirs = await native
      .execute("call-1", params, undefined, undefined, toolContext() as never)
      .then(
        () => "no error",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
    assert.equal(ours, theirs);
    assert.match(ours, /^ENOENT: no such file or directory, access '/);
  });
});

describe("contradictory selectors are rejected and the message names the conflict", () => {
  before(() => {
    write("docs/handbook.md", HANDBOOK);
    write("settings.json", SETTINGS_JSON);
    write("src/code.ts", CODE);
  });

  test("section and key together", async () => {
    assert.equal(
      await rejection(harness(), { path: "docs/handbook.md", section: "Intro paragraph.", key: "/a" }),
      'read: "section" and "key" are mutually exclusive; pass exactly one of them.',
    );
  });

  test("a selector with offset names offset", async () => {
    assert.equal(
      await rejection(harness(), { path: "docs/handbook.md", section: "Project handbook", offset: 2 }),
      'read: "section" cannot be combined with "offset"; a selector returns one whole current span, ' +
        "and offset/limit page a plain read only.",
    );
  });

  test("a selector with limit names limit", async () => {
    assert.equal(
      await rejection(harness(), { path: "settings.json", key: "/service", limit: 2 }),
      'read: "key" cannot be combined with "limit"; a selector returns one whole current span, ' +
        "and offset/limit page a plain read only.",
    );
  });

  test("a selector with both paging parameters names both", async () => {
    assert.equal(
      await rejection(harness(), { path: "settings.json", key: "/service", offset: 1, limit: 2 }),
      'read: "key" cannot be combined with "offset" and "limit"; a selector returns one whole ' +
        "current span, and offset/limit page a plain read only.",
    );
  });

  test("a section on a non-Markdown document reports the format conflict", async () => {
    assert.equal(
      await rejection(harness(), { path: "settings.json", section: "Configuration" }),
      'read: section "Configuration" cannot be resolved from settings.json: sections are ' +
        "addressable only in Markdown; settings.json is classified as json",
    );
  });

  test("a key on code reports that code has no key path", async () => {
    assert.equal(
      await rejection(harness(), { path: "src/code.ts", key: "/answer" }),
      'read: key "/answer" cannot be resolved from src/code.ts: src/code.ts is a code or binary ' +
        "format; the knowledge provider parses documentation and configuration only",
    );
  });

  test("a path outside the workspace is denied instead of read", async () => {
    assert.match(
      await rejection(harness(), { path: "../outside.md", section: "Intro" }),
      /^read: section "Intro" cannot be resolved from \.\.\/outside\.md: the path is outside the authorized read roots/,
    );
  });

  test("an unresolvable workspace is reported, not guessed", async () => {
    const tool = harness({
      resolveWorkspace: async () => ({ status: "unresolved", reason: "cwd-unresolvable", detail: "cannot resolve /nowhere" }),
    });
    assert.equal(
      await rejection(tool, { path: "docs/handbook.md", section: "Intro" }),
      "read: the workspace of " + root + " cannot be resolved (cwd-unresolvable): cannot resolve /nowhere",
    );
  });
});

describe("selectors return exact current bytes through the knowledge provider", () => {
  before(() => {
    write("docs/handbook.md", HANDBOOK);
    write("settings.json", SETTINGS_JSON);
    write("values.yaml", VALUES_YAML);
    write("pyproject.toml", PYPROJECT_TOML);
  });

  /** The provider's own verified text for the same selector: the tool must not add or cut bytes. */
  async function providerText(relativePath: string, selector: { section?: string; propertyPath?: string }): Promise<string> {
    const provider = createKnowledgeProvider();
    const ctx: RequestContext = {
      workspace: { id: "workspace-1", root },
      sessionId: "session-read",
      branchId: "leaf-read",
      callId: "provider-call",
      role: "default",
      modelProfile: "universal",
      authorizedScope: { readRoots: [root], allowedTools: ["read"], policyVersion: "unit" },
      deadlineMs: 5_000,
      signal: new AbortController().signal,
    };
    const outcome = await provider.extract(ctx, { relativePath, selector });
    if (outcome.status !== "ok" && outcome.status !== "partial") {
      assert.fail(`expected a valued outcome, the provider answered ${outcome.status}`);
    }
    const item = outcome.value.items[0];
    assert.ok(item);
    assert.ok(item.kind === "source" || item.kind === "document-section" || item.kind === "configuration");
    return item.text;
  }

  test("a unique Markdown section returns the file's own bytes", async () => {
    const params = { path: "docs/handbook.md", section: "Project handbook" };
    const result = await call(harness(), params);
    assert.equal(textOf(result), HANDBOOK);
    assert.equal(textOf(result), await providerText("docs/handbook.md", { section: "Project handbook" }));
    // The structured content is the same text, exactly like the native read's string output.
    assert.equal(result["structuredContent"], HANDBOOK);
    const details = result["details"] as Record<string, unknown>;
    assert.equal(details["selector"], "section");
    assert.equal(details["value"], "Project handbook");
    assert.equal(details["relativePath"], "docs/handbook.md");
    assert.deepEqual(details["headingAncestry"], ["Project handbook"]);
    assert.match(String(details["contentHash"]), /^[0-9a-f]{64}$/);
  });

  test("a duplicate heading is addressed by its ancestry", async () => {
    const qualified = "Project handbook > Usage > Configuration";
    const result = await call(harness(), { path: "docs/handbook.md", section: qualified });
    assert.equal(textOf(result), "### Configuration\n\nInner usage retries.\n\n");
    assert.equal(textOf(result), await providerText("docs/handbook.md", { section: qualified }));
    assert.deepEqual((result["details"] as Record<string, unknown>)["headingAncestry"], [
      "Project handbook",
      "Usage",
      "Configuration",
    ]);
  });

  test("a bare duplicate title is rejected and lists the ancestry-qualified candidates", async () => {
    const message = await rejection(harness(), { path: "docs/handbook.md", section: "Configuration" });
    assert.equal(
      message,
      'read: section "Configuration" is ambiguous in docs/handbook.md: 2 headings share that title; ' +
        'address one by ancestry: "Project handbook > Configuration", ' +
        '"Project handbook > Usage > Configuration"',
    );
  });

  test("a heading that matches nothing is refused with the label the provider could not resolve", async () => {
    assert.equal(
      await rejection(harness(), { path: "docs/handbook.md", section: "Absent heading" }),
      'read: section "Absent heading" was not found in docs/handbook.md (section-not-found:Absent heading)',
    );
  });

  test("a JSON pointer returns the value's own bytes", async () => {
    const result = await call(harness(), { path: "settings.json", key: "/service/name" });
    assert.equal(textOf(result), '"widget-service"');
    assert.equal(textOf(result), await providerText("settings.json", { propertyPath: "/service/name" }));
    const details = result["details"] as Record<string, unknown>;
    assert.equal(details["propertyPath"], "/service/name");
    assert.equal(details["parser"], "json/1");
  });

  test("an escaped JSON pointer segment addresses the literal key", async () => {
    assert.equal(textOf(await call(harness(), { path: "settings.json", key: "/service/a~1b" })), "1");
  });

  test("the empty pointer is the document root", async () => {
    // The root value's own bytes: the value ends where the document ends, the trailing newline
    // after it is not part of the value.
    assert.equal(textOf(await call(harness(), { path: "settings.json", key: "" })), SETTINGS_JSON.slice(0, -1));
  });

  test("a YAML key path returns the mapped value's bytes", async () => {
    const result = await call(harness(), { path: "values.yaml", key: "service.limits.retries" });
    assert.equal(textOf(result), await providerText("values.yaml", { propertyPath: "service.limits.retries" }));
    assert.match(textOf(result), /retries: 2/);
    assert.equal((result["details"] as Record<string, unknown>)["parser"], "yaml-keys/1");
  });

  test("a TOML key path returns the mapped value's bytes", async () => {
    const result = await call(harness(), { path: "pyproject.toml", key: "service.retries" });
    assert.equal(textOf(result), await providerText("pyproject.toml", { propertyPath: "service.retries" }));
    assert.match(textOf(result), /retries = 3/);
    assert.equal((result["details"] as Record<string, unknown>)["parser"], "toml-keys/1");
  });

  test("a selector resolves its path against the call cwd, not the workspace root", async () => {
    const nested = join(root, "docs");
    assert.equal(textOf(await call(harness(), { path: "handbook.md", section: "Project handbook" }, { cwd: nested })), HANDBOOK);
  });

  test("a missing path is reported as stale, never as current bytes", async () => {
    assert.equal(
      await rejection(harness(), { path: "docs/absent.md", section: "Intro" }),
      "read: section \"Intro\" does not verify against the current bytes of docs/absent.md: " +
        "path-missing (the file no longer exists)",
    );
  });

  test("a key that is not a pointer is refused by the provider and reported", async () => {
    assert.equal(
      await rejection(harness(), { path: "settings.json", key: "service/name" }),
      'read: key "service/name" cannot be resolved from settings.json: "service/name" is not an ' +
        "RFC 6901 JSON Pointer (it must be \"\" or start with \"/\", with ~0/~1 escapes)",
    );
  });

  test("a key that names nothing reports the provider's unresolved label", async () => {
    assert.equal(
      await rejection(harness(), { path: "settings.json", key: "/service/absent" }),
      'read: key "/service/absent" was not found in settings.json (pointer-not-found:/service/absent)',
    );
  });

  test("an aborted call is cancelled with the native abort message", async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      async () => await call(harness(), { path: "docs/handbook.md", section: "Project handbook" }, { signal: controller.signal }),
      /Operation aborted/,
    );
  });
});

describe("a span that does not verify is a reported state, never current bytes", () => {
  const staleSpan: EvidenceOutcome = {
    status: "partial",
    value: {
      items: [unitItem() as never],
      completeness: "partial",
      unresolved: [],
      limits: ["span-mismatch:1"],
    },
    limits: ["span-mismatch:1"],
  };

  test("a mismatched span is reported as stale", async () => {
    assert.equal(
      await rejection(harness({ knowledge: fixedProvider(staleSpan) }), { path: "doc.md", section: "Heading" }),
      'read: section "Heading" in doc.md did not verify against the current bytes (span-mismatch:1); ' +
        "the span is reported as stale, not returned as current",
    );
  });

  test("a stale outcome is reported with its reasons", async () => {
    const outcome: EvidenceOutcome = {
      status: "stale",
      value: { items: [], completeness: "unknown", unresolved: ["content changed"], limits: [] },
      stale: [{ relativePath: "doc.md", startLine: 1, endLine: 2, reason: "content-changed", detail: "the file hash changed" }],
    };
    assert.equal(
      await rejection(harness({ knowledge: fixedProvider(outcome) }), { path: "doc.md", section: "Heading" }),
      'read: section "Heading" does not verify against the current bytes of doc.md: ' +
        "content-changed (the file hash changed)",
    );
  });

  test("a cut span is refused instead of returning inexact bytes", async () => {
    const outcome: EvidenceOutcome = {
      status: "partial",
      value: {
        items: [unitItem({}, { truncated: true }) as never],
        completeness: "partial",
        unresolved: [],
        limits: ["max-lines:2000"],
      },
      limits: ["max-lines:2000"],
    };
    assert.equal(
      await rejection(harness({ knowledge: fixedProvider(outcome) }), { path: "doc.md", section: "Heading" }),
      'read: the section "Heading" in doc.md is larger than the knowledge provider bound ' +
        "(max-lines:2000); it is not returned as exact current bytes, use a plain read with offset/limit",
    );
  });

  test("an ambiguous provider answer is rejected with the reported units", async () => {
    const outcome: EvidenceOutcome = {
      status: "partial",
      value: {
        items: [
          unitItem({ confidence: "ambiguous" }) as never,
          unitItem({ confidence: "ambiguous" }) as never,
        ],
        completeness: "partial",
        unresolved: ["duplicate-key:/a"],
        limits: ["duplicate-key:/a"],
      },
      limits: ["duplicate-key:/a"],
    };
    assert.equal(
      await rejection(harness({ knowledge: fixedProvider(outcome) }), { path: "doc.md", key: "/a" }),
      'read: key "/a" is ambiguous in doc.md: 2 units report that path (lines 1, 1); the provider ' +
        "does not choose between duplicates",
    );
  });

  test("a denied path keeps the denial reason", async () => {
    const outcome: EvidenceOutcome = { status: "denied", reason: "outside-scope", detail: "not below a read root" };
    assert.equal(
      await rejection(harness({ knowledge: fixedProvider(outcome) }), { path: "doc.md", section: "Heading" }),
      'read: section "Heading" cannot be resolved from doc.md: the path is outside the authorized ' +
        "read roots (outside-scope): not below a read root",
    );
  });

  test("a cancelled provider call surfaces as the native abort error", async () => {
    await assert.rejects(
      async () =>
        await call(harness({ knowledge: fixedProvider({ status: "cancelled" }) }), {
          path: "doc.md",
          section: "Heading",
        }),
      /Operation aborted/,
    );
  });

  test("an unsupported capability keeps the provider's own explanation", async () => {
    assert.equal(
      await rejection(
        harness({
          knowledge: fixedProvider({ status: "unsupported", capability: "knowledge:format", detail: "no knowledge representation" }),
        }),
        { path: "doc.md", section: "Heading" },
      ),
      'read: section "Heading" cannot be resolved from doc.md: no knowledge representation',
    );
  });

  test("the selector request is the provider's own shape, without a second parser", async () => {
    const seen: ExtractRequest[] = [];
    const outcome: EvidenceOutcome = {
      status: "ok",
      value: { items: [unitItem() as never], completeness: "complete-within-scope", unresolved: [], limits: [] },
    };
    const result = await call(harness({ knowledge: fixedProvider(outcome, seen) }), {
      path: "doc.md",
      section: "Heading",
    });
    assert.deepEqual(seen, [{ relativePath: "doc.md", selector: { section: "Heading" } }]);
    assert.equal(textOf(result), "# Heading\n\nbody\n");
  });
});

describe("a symbol resolves to its verified definition range", () => {
  const SYMBOL_SOURCE = [
    "export interface SessionState {",
    "  id: string;",
    "}",
    "",
    "export function validateSession(state: SessionState): boolean {",
    '  return state.id !== "";',
    "}",
    "",
  ].join("\n");

  before(() => {
    write("src/session.ts", SYMBOL_SOURCE);
  });

  /** The graph's own answer for one definition: the range is verified against those bytes. */
  function symbolOutcome(name: string, startLine: number, endLine: number): EvidenceOutcome {
    const contentHash = createHash("sha256").update(SYMBOL_SOURCE).digest("hex");
    return {
      status: "ok",
      value: {
        items: [
          {
            id: `codegraph:src/session.ts:${name}`,
            kind: "symbol",
            provenance: { provider: "codegraph", operation: "query --json", revision: "codegraph/1" },
            confidence: "verified",
            freshness: "current",
            refs: [
              {
                workspaceId: "workspace-1",
                relativePath: "src/session.ts",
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

  function graph(script: StructuralScript): {
    readonly tool: Registered;
    readonly searches: SymbolQuery[];
    readonly opens: RequestContext[];
  } {
    const structural = fakeStructural(script);
    return {
      tool: harness({
        authorization: () => ({
          status: "authorized",
          tools: ["read"],
          providers: { structural, lazyIndex: false },
          defaults: { role: "default", modelProfile: "universal" },
        }),
      }),
      searches: structural.searches,
      opens: structural.opens,
    };
  }

  test("the definition range is the graph's verified answer, returned as exact bytes", async () => {
    const { tool, searches } = graph({ search: () => symbolOutcome("validateSession", 5, 7) });
    const result = await call(tool, { path: "src/session.ts", symbol: "validateSession" });
    const text = textOf(result);
    assert.match(text, /^\[read: src\/session\.ts:5-7 \(symbol "validateSession"\)\]\n/);
    assert.match(text, /export function validateSession\(state: SessionState\): boolean \{/);
    assert.match(text, /\n  return state\.id !== "";\n/);
    // The bytes are the host's own read of the range, so its paging notice is the native one.
    assert.match(text, /\n\}\n\n\[1 more lines in file\. Use offset=8 to continue\.\]$/);
    // The bytes come from the host's own read of the range: the interface above it is not returned.
    assert.doesNotMatch(text, /export interface SessionState/);
    const details = result["details"] as Record<string, unknown>;
    assert.equal(details["selector"], "symbol");
    assert.equal(details["symbol"], "validateSession");
    assert.equal(details["relativePath"], "src/session.ts");
    assert.equal(details["startLine"], 5);
    assert.equal(details["endLine"], 7);
    // One graph query, through the pipeline `explore` uses, and no second retrieval path.
    assert.deepEqual(searches.map((query) => query.term), ["validateSession"]);
  });

  test("a symbol the graph cannot find is a named message, never a guessed range", async () => {
    const { tool } = graph({});
    assert.equal(
      await rejection(tool, { path: "src/session.ts", symbol: "absentSession" }),
      'read: symbol "absentSession" was not found in src/session.ts; use `read` with offset/limit or `search` for the identifier',
    );
  });

  test("an index that is not built says so in one line", async () => {
    const { tool } = graph({
      open: { status: "missing", detail: "CodeGraph index is not initialized for /fixture" },
    });
    assert.equal(
      await rejection(tool, { path: "src/session.ts", symbol: "validateSession" }),
      'read: symbol "validateSession" cannot be resolved from src/session.ts: the structural provider ' +
        "not-initialized: CodeGraph index is not initialized for /fixture; use `read` with offset/limit or `search` for the identifier",
    );
  });

  test("a session with no graph composed says so instead of reading a range", async () => {
    assert.equal(
      await rejection(harness(), { path: "src/session.ts", symbol: "validateSession" }),
      'read: symbol "validateSession" cannot be resolved from src/session.ts: no structural provider is composed; use `read` with offset/limit or `search` for the identifier',
    );
  });

  test("a symbol cannot be combined with paging", async () => {
    assert.equal(
      await rejection(harness(), { path: "src/session.ts", symbol: "validateSession", offset: 2 }),
      'read: "symbol" cannot be combined with "offset"; a symbol returns its verified definition ' +
        "range, and offset/limit page a plain read only.",
    );
  });

  test("a symbol and a documentation selector are mutually exclusive", async () => {
    assert.equal(
      await rejection(harness(), { path: "src/session.ts", symbol: "validateSession", section: "Usage" }),
      'read: "symbol" and "section" are mutually exclusive; pass exactly one of them.',
    );
  });
});

describe("read snapshots (T1): exact host-stream bytes, internal only", () => {
  const shaOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

  test("a plain direct full read records exact raw bytes incl. BOM/CRLF/unicode; output stays native and digest-free", async () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("héllo €😀\r\nsecond\r\n", "utf8")]);
    writeFileSync(join(root, "snap.txt"), bytes);
    const snapshots = createReadSnapshots();
    const tool = harness({ snapshots });
    const ours = await call(tool, { path: "snap.txt" });
    const native = createReadToolDefinition(root);
    const theirs = await native.execute("call-1", { path: "snap.txt" }, undefined, undefined, toolContext(root) as never);
    assert.deepEqual(ours, theirs as unknown as Record<string, unknown>, "output byte-for-byte native");
    assert.equal(snapshots.lookup(join(root, "snap.txt")), shaOf(bytes));
    assert.equal(/[0-9a-f]{64}/.test(JSON.stringify(ours)), false, "no digest in output");
    assert.equal(/[0-9a-f]{64}/.test(JSON.stringify(tool.parameters)), false, "no digest in schema");
  });

  test("a truncated display still records the whole streamed file", async () => {
    const lines = Array.from({ length: 2100 }, (_l, i) => `line ${String(i + 1)}`);
    const content = `${lines.join("\n")}\n`;
    write("snap-big.txt", content);
    const snapshots = createReadSnapshots();
    const result = await call(harness({ snapshots }), { path: "snap-big.txt" });
    assert.ok(textOf(result).includes("Showing lines") || textOf(result).includes("more lines"), textOf(result).slice(-300));
    assert.equal(snapshots.lookup(join(root, "snap-big.txt")), shaOf(Buffer.from(content, "utf8")));
  });

  test("paged, selector and nested codemode reads record nothing", async () => {
    write("docs/handbook.md", HANDBOOK);
    write("sample.txt", SAMPLE_TEXT);
    const snapshots = createReadSnapshots();
    const tool = harness({ snapshots });
    await call(tool, { path: "sample.txt", offset: 2 });
    assert.equal(snapshots.lookup(join(root, "sample.txt")), undefined, "paged excluded");
    await call(tool, { path: "docs/handbook.md", section: "Project handbook" });
    assert.equal(snapshots.lookup(join(root, "docs/handbook.md")), undefined, "selector excluded");
    const nestedCtx = { ...(toolContext(root) as Record<string, unknown>), parentToolCallId: "parent-1" };
    await tool.execute("call-2", { path: "sample.txt" }, undefined, undefined, nestedCtx);
    assert.equal(snapshots.lookup(join(root, "sample.txt")), undefined, "nested excluded");
    // A failed read records nothing either.
    await rejection(tool, { path: "docs/handbook.md", section: "Absent heading" });
    assert.equal(snapshots.lookup(join(root, "docs/handbook.md")), undefined);
  });

  test("a file over the 2 MiB snapshot cap is not recorded (and forgets a prior snapshot)", async () => {
    write("snap-over.txt", "small\n");
    const snapshots = createReadSnapshots();
    const tool = harness({ snapshots });
    await call(tool, { path: "snap-over.txt" });
    assert.ok(snapshots.lookup(join(root, "snap-over.txt")) !== undefined);
    writeFileSync(join(root, "snap-over.txt"), Buffer.alloc(READ_SNAPSHOT_MAX_BYTES + 1, 0x61));
    await call(tool, { path: "snap-over.txt" });
    assert.equal(snapshots.lookup(join(root, "snap-over.txt")), undefined);
  });
});

describe("structuredToolOutputs gate (T6c)", () => {
  function gatedHarness(): Registered {
    return createReadReplacementTool({
      resolveWorkspace: async () => resolved(),
      structuredToolOutputs: true,
    }) as unknown as Registered;
  }
  test("gate off keeps the native outputSchema and string structuredContent", async () => {
    const tool = harness();
    const native = createReadToolDefinition(root) as unknown as Registered;
    assert.deepEqual(tool.outputSchema, native.outputSchema);
    const result = await call(tool, { path: "sample.txt" });
    assert.equal(typeof result["structuredContent"], "string");
  });
  test("gate on declares the canonical schema and wraps a plain read without changing direct text/details", async () => {
    const { ReadStructuredResultSchema } = await import("../../../../contracts/tools.ts");
    const tool = gatedHarness();
    assert.equal(tool.outputSchema, ReadStructuredResultSchema);
    const plain = await call(harness(), { path: "sample.txt" });
    const gated = await call(tool, { path: "sample.txt" });
    assert.deepEqual(gated["content"], plain["content"]);
    assert.deepEqual(gated["details"], plain["details"]);
    const sc = gated["structuredContent"] as Record<string, unknown>;
    assert.equal(Value.Check(ReadStructuredResultSchema, sc), true, JSON.stringify(Value.Errors(ReadStructuredResultSchema, sc)));
    assert.equal(sc["schemaVersion"], "read-structured.v1");
    assert.equal(sc["path"], "sample.txt");
    const ops = sc["operations"] as Array<Record<string, unknown>>;
    assert.equal(ops.length, 1);
    assert.equal(ops[0]?.["kind"], "file");
    assert.equal(ops[0]?.["status"], "read");
    assert.match(String(ops[0]?.["text"]), /ALPHA/);
    assert.equal(ops[0]?.["startLine"], 1);
  });
  test("gate on: ranged reads[] and selector keep exact text and honest ranges", async () => {
    const { ReadStructuredResultSchema } = await import("../../../../contracts/tools.ts");
    const tool = gatedHarness();
    const ranged = await call(tool, { path: "sample.txt", reads: [{ offset: 2, limit: 1 }] });
    const sc = ranged["structuredContent"] as { operations: Array<Record<string, unknown>> };
    assert.equal(Value.Check(ReadStructuredResultSchema, ranged["structuredContent"]), true);
    assert.equal(sc.operations[0]?.["kind"], "range");
    assert.equal(sc.operations[0]?.["startLine"], 2);
    assert.equal(sc.operations[0]?.["endLine"], 2);
    assert.match(String(sc.operations[0]?.["text"]), /BETA_MARKER/);
    const sel = await call(tool, { path: "docs/handbook.md", section: "Setup" });
    const selSc = sel["structuredContent"] as { operations: Array<Record<string, unknown>> };
    assert.equal(Value.Check(ReadStructuredResultSchema, sel["structuredContent"]), true);
    assert.equal(selSc.operations[0]?.["kind"], "section");
    assert.equal(selSc.operations[0]?.["selector"], "section");
    assert.equal(selSc.operations[0]?.["value"], "Setup");
    assert.equal(typeof selSc.operations[0]?.["startLine"], "number");
  });
  test("gate on: multi reads[] operations carry per-item status incl. error and omitted keeps", async () => {
    const { ReadStructuredResultSchema } = await import("../../../../contracts/tools.ts");
    const tool = gatedHarness();
    const result = await call(tool, {
      path: "sample.txt",
      reads: [{ offset: 1, limit: 1 }, { section: "Nope" }, { offset: 3, limit: 1 }],
    });
    assert.equal(Value.Check(ReadStructuredResultSchema, result["structuredContent"]), true, JSON.stringify(Value.Errors(ReadStructuredResultSchema, result["structuredContent"])));
    const sc = result["structuredContent"] as { operations: Array<Record<string, unknown>>; omitted: number };
    // reads[] items obtain annotate=true internally; a section miss on a txt file is a per-item error.
    assert.equal(sc.operations.length, 3);
    assert.equal(sc.operations[0]?.["status"], "read");
    assert.equal(sc.operations[2]?.["status"], "read");
    assert.ok(["error", "read"].includes(String(sc.operations[1]?.["status"])));
    if (sc.operations[1]?.["status"] === "error") assert.match(String(sc.operations[1]?.["error"]), /section/);
  });
});

describe("registration", () => {
  test("exactly one tool named read is registered", () => {
    const tools: Registered[] = [];
    const host = { registerTool: (tool: Registered) => tools.push(tool) };
    assert.deepEqual(registerReadReplacementTool(host as never, { resolveWorkspace: async () => resolved() }), {
      registered: true,
    });
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.name, READ_REPLACEMENT_TOOL_NAME);
  });
});
