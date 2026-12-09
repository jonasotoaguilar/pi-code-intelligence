/**
 * Failure, fallback and bound states of the knowledge provider (TECHNICAL_SPEC §3.5): a missing
 * file, a changed hash, an escape, an unsupported format, a labelled fallback, a bound cut and a
 * cancellation are all distinct reported outcomes and no malformed document throws.
 */

import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { test } from "node:test";

import { createKnowledgeProvider } from "../../../../lib/providers/knowledge/index.ts";
import {
  HANDBOOK,
  contextFor,
  itemsOf,
  limitsOf,
  makeTempTree,
  sha256Hex,
  sliceRange,
} from "./support.ts";

test("capabilities advertise the structured formats, the fallback and no index", async () => {
  const provider = createKnowledgeProvider();
  assert.deepEqual(provider.capabilities(), {
    kinds: ["docs", "config", "unknown"],
    structuredFormats: ["markdown", "json", "yaml", "toml"],
    lineFallback: true,
    cancellation: true,
    index: false,
  });
  await provider.close();
});

test("a missing file is stale with path-missing", async () => {
  const tree = makeTempTree("pi-knowledge-missing-");
  try {
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), { relativePath: "docs/absent.md" });
    assert.equal(outcome.status, "stale");
    assert.ok(outcome.status === "stale");
    assert.equal(outcome.stale[0]?.reason, "path-missing");
    assert.deepEqual([...itemsOf(outcome)], []);
  } finally {
    tree.cleanup();
  }
});

test("a hash mismatch is stale and returns no span", async () => {
  const tree = makeTempTree("pi-knowledge-stale-");
  try {
    tree.write("docs/guide.md", "# Guide\n");
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), {
      relativePath: "docs/guide.md",
      expectedContentHash: "0".repeat(64),
      selector: { section: "Guide" },
    });
    assert.equal(outcome.status, "stale");
    assert.ok(outcome.status === "stale");
    assert.equal(outcome.stale[0]?.reason, "content-changed");
    assert.deepEqual([...itemsOf(outcome)], []);

    const current = await provider.extract(contextFor(tree.root), {
      relativePath: "docs/guide.md",
      expectedContentHash: sha256Hex("# Guide\n"),
      selector: { section: "Guide" },
    });
    assert.equal(current.status, "ok");
  } finally {
    tree.cleanup();
  }
});

test("a symlink out of the root and a `..` path are denied, never read", async () => {
  const tree = makeTempTree("pi-knowledge-extract-escape-");
  const outside = makeTempTree("pi-knowledge-extract-outside-");
  try {
    outside.write("secret.md", "# Secret\n");
    tree.write("docs/guide.md", "# Guide\n");
    symlinkSync(outside.path("secret.md"), tree.path("docs/linked.md"));
    const provider = createKnowledgeProvider();
    const ctx = contextFor(tree.root, { readRoots: [tree.root] });

    const linked = await provider.extract(ctx, { relativePath: "docs/linked.md" });
    assert.equal(linked.status, "denied");
    assert.equal(linked.status === "denied" ? linked.reason : undefined, "symlink-escape");

    const parent = await provider.extract(ctx, { relativePath: "../outside/secret.md" });
    assert.equal(parent.status, "denied");
    assert.equal(parent.status === "denied" ? parent.reason : undefined, "path-escape");
  } finally {
    tree.cleanup();
    outside.cleanup();
  }
});

test("a code file and an unparsed format are unsupported instead of coerced", async () => {
  const tree = makeTempTree("pi-knowledge-unsupported-");
  try {
    tree.write("src/index.ts", "export const RETRIES = 3;\n");
    const provider = createKnowledgeProvider();
    const code = await provider.extract(contextFor(tree.root), { relativePath: "src/index.ts" });
    assert.equal(code.status, "unsupported");
    assert.equal(code.status === "unsupported" ? code.capability : undefined, "knowledge:format");
  } finally {
    tree.cleanup();
  }
});

test("an eligible text format stays an exact line fallback and claims no structure", async () => {
  const tree = makeTempTree("pi-knowledge-text-");
  try {
    const mdx = "# Page\n\n<Callout>Retries are capped.</Callout>\n";
    tree.write("docs/page.mdx", mdx);
    const provider = createKnowledgeProvider();
    const ctx = contextFor(tree.root);

    const whole = await provider.extract(ctx, { relativePath: "docs/page.mdx" });
    assert.equal(whole.status, "ok");
    const item = itemsOf(whole)[0];
    assert.ok(item !== undefined);
    assert.equal(item.refs[0]?.contentKind, "docs");
    assert.equal(item.refs[0]?.unit?.extraction, "line-fallback");
    assert.equal((item as { text: string }).text, mdx);

    const section = await provider.extract(ctx, {
      relativePath: "docs/page.mdx",
      selector: { section: "Page" },
    });
    assert.equal(section.status, "unsupported");
    assert.equal(section.status === "unsupported" ? section.capability : undefined, "knowledge:section");

    const property = await provider.extract(ctx, {
      relativePath: "docs/page.mdx",
      selector: { propertyPath: "retries" },
    });
    assert.equal(property.status, "unsupported");
    assert.equal(property.status === "unsupported" ? property.capability : undefined, "knowledge:property-path");
  } finally {
    tree.cleanup();
  }
});

test("a section that cannot hold both selectors is unsupported", async () => {
  const tree = makeTempTree("pi-knowledge-selector-");
  try {
    tree.write("docs/HANDBOOK.md", HANDBOOK);
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), {
      relativePath: "docs/HANDBOOK.md",
      selector: { section: "Project handbook", propertyPath: "/anything" },
    });
    assert.equal(outcome.status, "unsupported");
    assert.equal(outcome.status === "unsupported" ? outcome.capability : undefined, "knowledge:selector");
  } finally {
    tree.cleanup();
  }
});

test("a unit over the line bound is cut at a line and marked truncated", async () => {
  const tree = makeTempTree("pi-knowledge-max-lines-");
  try {
    tree.write("docs/HANDBOOK.md", HANDBOOK);
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), {
      relativePath: "docs/HANDBOOK.md",
      selector: { section: "Project handbook > Configuration > Nested limits" },
      maxLines: 2,
    });

    assert.equal(outcome.status, "partial");
    assert.deepEqual([...limitsOf(outcome)], ["max-lines:2"]);
    const item = itemsOf(outcome)[0];
    assert.ok(item !== undefined);
    assert.equal(item.refs[0]?.unit?.truncated, true);
    assert.deepEqual([item.refs[0]?.startLine, item.refs[0]?.endLine], [19, 20]);
    assert.equal((item as { text: string }).text, sliceRange(HANDBOOK, 19, 20));
  } finally {
    tree.cleanup();
  }
});

test("a unit over the byte bound is cut at a line and marked truncated", async () => {
  const tree = makeTempTree("pi-knowledge-max-bytes-");
  try {
    tree.write("docs/HANDBOOK.md", HANDBOOK);
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), {
      relativePath: "docs/HANDBOOK.md",
      maxBytes: 40,
    });

    assert.equal(outcome.status, "partial");
    assert.deepEqual([...limitsOf(outcome)], ["max-bytes:40"]);
    const item = itemsOf(outcome)[0];
    assert.ok(item !== undefined);
    const text = (item as { text: string }).text;
    assert.equal(text, sliceRange(HANDBOOK, 1, 3));
    assert.ok(Buffer.byteLength(text) <= 40);
    assert.equal(item.refs[0]?.unit?.truncated, true);
  } finally {
    tree.cleanup();
  }
});

test("a file over the size bound is refused before it is loaded", async () => {
  const tree = makeTempTree("pi-knowledge-too-large-");
  try {
    tree.write("docs/large.md", `# Large\n\n${"x".repeat(200)}\n`);
    const provider = createKnowledgeProvider({ limits: { maxFileBytes: 64 } });
    const outcome = await provider.extract(contextFor(tree.root), { relativePath: "docs/large.md" });
    assert.equal(outcome.status, "unsupported");
    assert.equal(
      outcome.status === "unsupported" ? outcome.capability : undefined,
      "knowledge:resource-too-large",
    );
  } finally {
    tree.cleanup();
  }
});

test("an aborted call is cancelled before any read", async () => {
  const tree = makeTempTree("pi-knowledge-extract-cancel-");
  try {
    tree.write("docs/HANDBOOK.md", HANDBOOK);
    const controller = new AbortController();
    controller.abort();
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root, { signal: controller.signal }), {
      relativePath: "docs/HANDBOOK.md",
    });
    assert.equal(outcome.status, "cancelled");
  } finally {
    tree.cleanup();
  }
});
