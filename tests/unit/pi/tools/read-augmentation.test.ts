import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";

import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";

import type { EvidenceOutcome, ExtractRequest, ResourceQuery } from "../../../../contracts/evidence.ts";
import type { KnowledgeProvider } from "../../../../contracts/ports.ts";
import type { RequestContext } from "../../../../contracts/workspace.ts";
import {
  AUGMENTATION_ANNOTATION_CLOSE,
  AUGMENTATION_ANNOTATION_OPEN,
} from "../../../../lib/intelligence/augmentation/index.ts";
import { createKnowledgeProvider } from "../../../../lib/providers/knowledge/index.ts";
import { createReadReplacementTool, type ReadReplacementInput } from "../../../../lib/pi/tools/read.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";

/**
 * E02 on the owned `read` (behind `features.augmentation`): the native bytes stay an exact prefix
 * and the annotation is one delimited block after them.
 *
 * The provider is the real one, so every claim in the block is a verified span of the fixture's
 * current bytes. What the doubles add is counting: one extract per capture per file, and never a
 * second parse of the bytes that were already resolved.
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

const VALUES_YAML = ["service:", "  name: widget-service", "  limits:", "    retries: 2", ""].join("\n");

const SETTINGS_JSON = ['{', '  "service": {', '    "name": "widget-service"', "  }", "}", ""].join("\n");

const CODE = ["export function retryPolicy() {", "  return 3;", "}", ""].join("\n");

const NAMING_DOC = ["# Service naming", "", "The service name must be lowercase.", ""].join("\n");

const RETRY_DOC = ["# Retry policy", "", "Retry attempts must stay below five.", ""].join("\n");

let root = "";

before(() => {
  root = mkdtempSync(join(tmpdir(), "pi-read-augmentation-"));
  write("docs/handbook.md", HANDBOOK);
  write("docs/NAMING.md", NAMING_DOC);
  write("docs/RETRY.md", RETRY_DOC);
  write("values.yaml", VALUES_YAML);
  write("settings.json", SETTINGS_JSON);
  write("src/retry-policy.ts", CODE);
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(relativePath: string, content: string): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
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

interface Recording {
  /** Every extract request, in call order. */
  readonly extracts: ExtractRequest[];
  /** Every discovery query, in call order. */
  readonly discoveries: ResourceQuery[];
  /** How many providers the composition constructed: zero means the arm read nothing at all. */
  readonly constructions: () => number;
}

function recordingProvider(): { provider: () => KnowledgeProvider; recording: Recording } {
  const extracts: ExtractRequest[] = [];
  const discoveries: ResourceQuery[] = [];
  let constructions = 0;
  const factory = (): KnowledgeProvider => {
    constructions += 1;
    const real = createKnowledgeProvider();
    return {
      capabilities: () => real.capabilities(),
      discover: async (ctx: RequestContext, query: ResourceQuery) => {
        discoveries.push(query);
        return await real.discover(ctx, query);
      },
      extract: async (ctx: RequestContext, request: ExtractRequest): Promise<EvidenceOutcome> => {
        extracts.push(request);
        return await real.extract(ctx, request);
      },
      close: async () => await real.close(),
    };
  };
  return { provider: factory, recording: { extracts, discoveries, constructions: () => constructions } };
}

function toolContext(): unknown {
  return {
    cwd: root,
    sessionManager: { getSessionId: () => "session-augmentation", getLeafId: () => "leaf-augmentation" },
    isProjectTrusted: () => false,
  };
}

function resolved(): WorkspaceResolution {
  return { status: "resolved", workspace: { id: "workspace-1", root } };
}

interface HarnessOptions {
  readonly augmentation?: boolean;
  readonly knowledge?: () => KnowledgeProvider;
}

function harness(options: HarnessOptions = {}): Registered {
  return createReadReplacementTool({
    resolveWorkspace: async () => resolved(),
    augmentation: () => options.augmentation ?? true,
    ...(options.knowledge === undefined ? {} : { knowledge: options.knowledge }),
  }) as unknown as Registered;
}

async function call(tool: Registered, params: ReadReplacementInput): Promise<Record<string, unknown>> {
  return await tool.execute("call-1", params, undefined, undefined, toolContext());
}

function textOf(result: Record<string, unknown>): string {
  const content = result["content"];
  assert.ok(Array.isArray(content), "the result carries content blocks");
  return (content as Array<{ text?: string }>).map((block) => block.text ?? "").join("\n");
}

const native = (params: { path: string; offset?: number; limit?: number }) =>
  createReadToolDefinition(root).execute("call-1", params, undefined, undefined, toolContext() as never);

/** The annotation block of a result, or `undefined` when the result carries none. */
function annotationOf(result: Record<string, unknown>): string | undefined {
  const text = textOf(result);
  const start = text.indexOf(AUGMENTATION_ANNOTATION_OPEN);
  if (start === -1) {
    return undefined;
  }
  assert.ok(text.endsWith(`${AUGMENTATION_ANNOTATION_CLOSE}\n`), `the block is closed: ${text.slice(start)}`);
  return text.slice(start);
}

describe("a plain read carries the verified unit it begins at", () => {
  test("a Markdown read carries its heading ancestry after the native bytes", async () => {
    const result = await call(harness(), { path: "docs/handbook.md" });
    const text = textOf(result);
    assert.equal(text.startsWith(HANDBOOK), true, "the native bytes are an exact prefix");
    const annotation = annotationOf(result);
    assert.ok(annotation);
    assert.match(annotation, /^\[pi-code-intelligence annotation\]\n/);
    assert.match(annotation, /Document docs\/handbook\.md: section "Project handbook" — verified lines 1-17/);
    assert.match(annotation, /markdown\/1, sha256:[0-9a-f]{12}\)$/m);
    // The programmatic surface keeps the exact bytes: only the model-facing text is annotated.
    assert.equal(result["structuredContent"], HANDBOOK);
  });

  test("a configuration read carries the verified key path of the value it returned", async () => {
    const result = await call(harness(), { path: "values.yaml" });
    assert.equal(textOf(result).startsWith(VALUES_YAML), true);
    assert.match(String(annotationOf(result)), /Configuration values\.yaml: key path "service" — verified lines 1-4/);
  });

  test("a read that does not begin at a verified unit is left untouched", async () => {
    // The second line is body text: the returned range starts inside the section above it, and the
    // provider's published surface resolves named selectors only, so no claim is made.
    const params = { path: "docs/handbook.md", offset: 3, limit: 2 };
    const result = await call(harness(), params);
    assert.equal(annotationOf(result), undefined);
    assert.deepEqual(result, await native(params));
  });

  test("a JSON plain read makes no key-path claim; the key selector is the documented route", async () => {
    const result = await call(harness({ knowledge: recordingProvider().provider }), { path: "settings.json" });
    assert.equal(annotationOf(result), undefined);
  });
});

describe("a selector read carries its verified unit in the model-facing text", () => {
  test("a section read names the ancestry the selector resolved", async () => {
    const result = await call(harness(), {
      path: "docs/handbook.md",
      section: "Project handbook > Usage > Configuration",
    });
    const text = textOf(result);
    const span = "### Configuration\n\nInner usage retries.\n\n";
    assert.equal(text.startsWith(span), true);
    assert.match(
      String(annotationOf(result)),
      /Document docs\/handbook\.md: section "Project handbook > Usage > Configuration" — verified lines 11-14/,
    );
    assert.equal(result["structuredContent"], span, "structured content stays the verified bytes");
    const details = result["details"] as Record<string, unknown>;
    assert.deepEqual(details["headingAncestry"], ["Project handbook", "Usage", "Configuration"]);
  });

  test("a key read names the key path and one related constraint from a document", async () => {
    const { provider, recording } = recordingProvider();
    const result = await call(harness({ knowledge: provider }), { path: "settings.json", key: "/service/name" });
    assert.equal(textOf(result).startsWith('"widget-service"\n'), true);
    const annotation = String(annotationOf(result));
    assert.match(annotation, /Configuration settings\.json: key path "\/service\/name" — verified lines 3-3/);
    assert.match(
      annotation,
      /Related constraint docs\/NAMING\.md line 3: "The service name must be lowercase\." \(sha256:[0-9a-f]{12}\)/,
    );
    assert.equal((annotation.match(/Related constraint/g) ?? []).length, 1, "at most one constraint");

    // One parse of the selector's own bytes, and one document read for the constraint.
    const ownPath = recording.extracts.filter((request) => request.relativePath === "settings.json");
    assert.equal(ownPath.length, 1, "the selector's bytes are parsed once");
    assert.deepEqual(ownPath[0]?.selector, { propertyPath: "/service/name" });
    const documents = recording.extracts.filter((request) => request.relativePath !== "settings.json");
    assert.equal(documents.length, 1, "at most one document is read for the constraint");
  });

  test("a section read carries no constraint: the document is what was returned", async () => {
    const { provider, recording } = recordingProvider();
    const result = await call(harness({ knowledge: provider }), {
      path: "docs/handbook.md",
      section: "Project handbook > Configuration",
    });
    assert.doesNotMatch(String(annotationOf(result)), /Related constraint/);
    assert.equal(recording.discoveries.length, 0, "no discovery runs for a document read");
  });
});

describe("a code read may quote one documented constraint, never more", () => {
  test("the first documented requirement about the file is quoted with its location", async () => {
    const { provider, recording } = recordingProvider();
    const result = await call(harness({ knowledge: provider }), { path: "src/retry-policy.ts" });
    assert.equal(textOf(result).startsWith(CODE), true);
    const annotation = String(annotationOf(result));
    assert.match(
      annotation,
      /Related constraint docs\/RETRY\.md line 3: "Retry attempts must stay below five\." \(sha256:[0-9a-f]{12}\)/,
    );
    assert.equal((annotation.match(/Related constraint/g) ?? []).length, 1);
    assert.deepEqual(recording.discoveries, [{ terms: ["retry", "policy"], kinds: ["docs"], maxCandidates: 4 }]);
    assert.equal(recording.extracts.length, 1, "one document, one parse");
  });

  test("a provider that fails to answer leaves the native result untouched", async () => {
    const broken: KnowledgeProvider = {
      capabilities: () => ({
        kinds: ["docs", "config", "unknown"],
        structuredFormats: ["markdown", "json", "yaml", "toml"],
        lineFallback: true,
        cancellation: true,
        index: false,
      }),
      discover: async () => {
        throw new Error("discovery exploded");
      },
      extract: async () => {
        throw new Error("extract exploded");
      },
      close: async () => undefined,
    };
    const params = { path: "src/retry-policy.ts" };
    const result = await call(harness({ knowledge: () => broken }), params);
    assert.deepEqual(result, await native(params));
  });
});

describe("with the arm off nothing is read and nothing is added", () => {
  test("every plain result is byte-identical to the host's own", async () => {
    const { provider, recording } = recordingProvider();
    const tool = harness({ augmentation: false, knowledge: provider });
    for (const params of [
      { path: "docs/handbook.md" },
      { path: "values.yaml" },
      { path: "src/retry-policy.ts" },
      { path: "docs/handbook.md", offset: 3, limit: 2 },
    ] satisfies ReadReplacementInput[]) {
      assert.deepEqual(await call(tool, params), await native(params), JSON.stringify(params));
    }
    assert.equal(recording.constructions(), 0, "the arm was never asked for a provider");
  });

  test("a selector result carries no annotation block", async () => {
    const { provider } = recordingProvider();
    const tool = harness({ augmentation: false, knowledge: provider });
    const section = await call(tool, { path: "docs/handbook.md", section: "Project handbook" });
    assert.equal(textOf(section), HANDBOOK);
    assert.equal(annotationOf(section), undefined);
    const value = await call(tool, { path: "settings.json", key: "/service/name" });
    assert.equal(textOf(value), '"widget-service"');
    assert.equal(annotationOf(value), undefined);
  });
});

/**
 * S13: annotation stays active for every same-file operation — there is no unannotated batch
 * path. Each `reads` item is annotated exactly as the corresponding single read is (one block
 * per operation, built only from that operation's verified span), and with the arm off a
 * multi-operation call adds nothing and never builds the provider.
 */
describe("reads operations are annotated per operation, exactly like single reads", () => {
  test("each range item of one file carries its own annotation block after its native bytes", async () => {
    const { provider, recording } = recordingProvider();
    const result = await call(harness({ knowledge: provider }), {
      path: "docs/handbook.md",
      reads: [
        { offset: 1, limit: 3 },
        { offset: 15, limit: 3 },
      ],
    });
    const text = textOf(result);
    assert.match(text, /\[read 1\/2: docs\/handbook\.md\]\n# Project handbook/);
    assert.match(text, /\[read 2\/2: docs\/handbook\.md\]\n## Setup/);
    assert.ok(text.includes("Intro paragraph."), "the first item's native bytes are there, unchanged");
    assert.ok(text.includes("Setup body."), "the second item's native bytes are there, unchanged");
    const blocks = text.split(AUGMENTATION_ANNOTATION_OPEN).length - 1;
    assert.equal(blocks, 2, "one verified annotation block per operation");
    assert.ok(recording.constructions() > 0, "the arm built its provider to verify each block");
  });

  test("a selector item in reads carries its verified bytes plus the single-read annotation", async () => {
    const { provider, recording } = recordingProvider();
    const result = await call(harness({ knowledge: provider }), {
      path: "docs/handbook.md",
      reads: [{ section: "Project handbook > Setup" }],
    });
    const text = textOf(result);
    assert.ok(text.includes("Setup body.\n"), text);
    assert.ok(annotationOf(result), "the selector annotation reaches a reads item as it reaches a single read");
    // One extract for the selector itself; its annotation is built from the verified details.
    assert.equal(recording.extracts.length, 1, "the selector's own lookup is the only extraction");
    // Byte-identical to the legacy top-level selector call.
    const legacy = await call(harness({ knowledge: provider }), {
      path: "docs/handbook.md",
      section: "Project handbook > Setup",
    });
    assert.deepEqual(result, legacy);
  });

  test("with the arm off a multi-operation call carries native bytes only and builds no provider", async () => {
    const { provider, recording } = recordingProvider();
    const result = await call(harness({ augmentation: false, knowledge: provider }), {
      path: "docs/handbook.md",
      reads: [
        { offset: 1, limit: 3 },
        { offset: 15, limit: 3 },
      ],
    });
    const text = textOf(result);
    assert.equal(text.includes(AUGMENTATION_ANNOTATION_OPEN), false, "no annotation block with the arm off");
    assert.match(text, /\[read 1\/2: docs\/handbook\.md\]\n# Project handbook/);
    assert.ok(text.includes("Setup body."));
    assert.equal(recording.constructions(), 0, "no provider was built with the arm off");
  });
});
