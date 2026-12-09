/**
 * Markdown extraction (TECHNICAL_SPEC §3.2, ADR-0011 (b-i)): sections addressed by heading
 * ancestry, frontmatter, fences, CRLF, heading-free files and the labelled line fallback. Every
 * returned span is checked against the fixture bytes.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Evidence, ExtractedUnit, SourceRef } from "../../../../contracts/evidence.ts";
import { createKnowledgeProvider } from "../../../../lib/providers/knowledge/index.ts";
import { HANDBOOK, contextFor, itemsOf, limitsOf, makeTempTree, sha256Hex, sliceRange, unresolvedOf } from "./support.ts";

function firstRef(item: Evidence): SourceRef {
  const ref = item.refs[0];
  assert.ok(ref !== undefined, "evidence carries no ref");
  return ref;
}

function firstUnit(item: Evidence): ExtractedUnit {
  const unit = firstRef(item).unit;
  assert.ok(unit !== undefined, "ref carries no unit");
  return unit;
}

test("a section selected by its heading ancestry is the exact source span", async () => {
  const tree = makeTempTree("pi-knowledge-md-");
  try {
    tree.write("docs/HANDBOOK.md", HANDBOOK);
    const provider = createKnowledgeProvider();

    const outcome = await provider.extract(contextFor(tree.root), {
      relativePath: "docs/HANDBOOK.md",
      selector: { section: "Project handbook > Configuration > Nested limits" },
    });

    assert.equal(outcome.status, "ok");
    const [item] = itemsOf(outcome);
    assert.ok(item !== undefined);
    assert.equal(item.kind, "document-section");
    assert.ok(item.kind === "document-section");
    assert.equal(item.text, sliceRange(HANDBOOK, 19, 22));
    assert.equal(item.freshness, "current");
    assert.equal(item.confidence, "verified");
    assert.equal(item.provenance.provider, "knowledge");
    assert.equal(item.provenance.extraction, "markdown-headings/1");

    const ref = firstRef(item);
    assert.equal(ref.relativePath, "docs/HANDBOOK.md");
    assert.equal(ref.contentHash, sha256Hex(HANDBOOK));
    assert.equal(ref.contentKind, "docs");
    assert.deepEqual([ref.startLine, ref.endLine], [19, 22]);
    assert.deepEqual(firstUnit(item), {
      kind: "section",
      headingAncestry: ["Project handbook", "Configuration", "Nested limits"],
      extraction: "structured",
      parser: "markdown/1",
      truncated: false,
    });
  } finally {
    tree.cleanup();
  }
});

test("a unique nested heading resolves without its ancestry, and a Setext heading is a section", async () => {
  const tree = makeTempTree("pi-knowledge-md-nested-");
  try {
    tree.write("docs/HANDBOOK.md", HANDBOOK);
    const provider = createKnowledgeProvider();
    const ctx = contextFor(tree.root);

    const nested = await provider.extract(ctx, {
      relativePath: "docs/HANDBOOK.md",
      selector: { section: "Nested limits" },
    });
    assert.equal(nested.status, "ok");
    const nestedItem = itemsOf(nested)[0];
    assert.ok(nestedItem !== undefined);
    assert.deepEqual(firstUnit(nestedItem).headingAncestry, [
      "Project handbook",
      "Configuration",
      "Nested limits",
    ]);
    assert.equal(firstRef(nestedItem).startLine, 19);

    const setext = await provider.extract(ctx, {
      relativePath: "docs/HANDBOOK.md",
      selector: { section: "Setext title" },
    });
    assert.equal(setext.status, "ok");
    const setextItem = itemsOf(setext)[0];
    assert.ok(setextItem !== undefined);
    assert.equal(firstRef(setextItem).startLine, 27);
    assert.equal(firstRef(setextItem).endLine, 33);
    assert.equal((setextItem as { text: string }).text, sliceRange(HANDBOOK, 27, 33));
  } finally {
    tree.cleanup();
  }
});

test("duplicate headings are reported with both ranges, never resolved to one", async () => {
  const tree = makeTempTree("pi-knowledge-md-dup-");
  try {
    tree.write("docs/HANDBOOK.md", HANDBOOK);
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), {
      relativePath: "docs/HANDBOOK.md",
      selector: { section: "Configuration" },
    });

    assert.equal(outcome.status, "partial");
    const items = itemsOf(outcome);
    assert.deepEqual(
      items.map((item) => [firstRef(item).startLine, firstRef(item).endLine]),
      [
        [10, 22],
        [23, 26],
      ],
    );
    assert.deepEqual(
      items.map((item) => item.confidence),
      ["ambiguous", "ambiguous"],
    );
    assert.deepEqual(
      items.map((item) => item.refs[0]?.unit?.headingAncestry?.join(" > ")),
      ["Project handbook > Configuration", "Project handbook > Configuration"],
    );
    assert.deepEqual([...limitsOf(outcome)], ["duplicate-heading-path:Project handbook > Configuration"]);
    assert.deepEqual([...unresolvedOf(outcome)], ["duplicate-heading-path:Project handbook > Configuration"]);
  } finally {
    tree.cleanup();
  }
});

test("fenced and indented code is never a heading, and stays inside its section", async () => {
  const tree = makeTempTree("pi-knowledge-md-code-");
  try {
    tree.write("docs/HANDBOOK.md", HANDBOOK);
    const provider = createKnowledgeProvider();
    const ctx = contextFor(tree.root);

    for (const title of ["not a heading", "indented code, not a heading"]) {
      const outcome = await provider.extract(ctx, {
        relativePath: "docs/HANDBOOK.md",
        selector: { section: title },
      });
      assert.equal(outcome.status, "no-matches", title);
    }

    const configuration = await provider.extract(ctx, {
      relativePath: "docs/HANDBOOK.md",
      selector: { section: "Project handbook > Configuration" },
    });
    const item = itemsOf(configuration)[0];
    assert.ok(item !== undefined);
    assert.ok((item as { text: string }).text.includes("# not a heading"));
  } finally {
    tree.cleanup();
  }
});

test("frontmatter is a leading unit, not a Setext heading", async () => {
  const tree = makeTempTree("pi-knowledge-md-frontmatter-");
  try {
    tree.write("docs/HANDBOOK.md", HANDBOOK);
    const provider = createKnowledgeProvider();
    const ctx = contextFor(tree.root);

    const handbook = await provider.extract(ctx, {
      relativePath: "docs/HANDBOOK.md",
      selector: { section: "Project handbook" },
    });
    assert.equal(handbook.status, "ok");
    const item = itemsOf(handbook)[0];
    assert.ok(item !== undefined);
    assert.equal(firstRef(item).startLine, 6);
    assert.equal(firstRef(item).endLine, 44);

    const frontmatter = await provider.extract(ctx, {
      relativePath: "docs/HANDBOOK.md",
      selector: { lines: { from: 1, to: 5 } },
    });
    assert.equal(frontmatter.status, "ok");
    const unit = firstUnit(itemsOf(frontmatter)[0] as Evidence);
    assert.equal(unit.extraction, "line-fallback");
    assert.equal(unit.parser, "lines/1");
    assert.equal((itemsOf(frontmatter)[0] as { text: string }).text, sliceRange(HANDBOOK, 1, 5));
  } finally {
    tree.cleanup();
  }
});

test("a CRLF copy yields the same line ranges and keeps its own bytes", async () => {
  const tree = makeTempTree("pi-knowledge-md-crlf-");
  try {
    const crlf = HANDBOOK.replaceAll("\n", "\r\n");
    tree.write("docs/HANDBOOK.md", HANDBOOK);
    tree.write("docs/HANDBOOK.crlf.md", crlf);
    const provider = createKnowledgeProvider();
    const ctx = contextFor(tree.root);

    const lf = await provider.extract(ctx, {
      relativePath: "docs/HANDBOOK.md",
      selector: { section: "Setext title" },
    });
    const crlfOutcome = await provider.extract(ctx, {
      relativePath: "docs/HANDBOOK.crlf.md",
      selector: { section: "Setext title" },
    });

    assert.equal(lf.status, "ok");
    assert.equal(crlfOutcome.status, "ok");
    const lfItem = itemsOf(lf)[0] as Evidence;
    const crlfItem = itemsOf(crlfOutcome)[0] as Evidence;
    assert.deepEqual(
      [firstRef(lfItem).startLine, firstRef(lfItem).endLine],
      [firstRef(crlfItem).startLine, firstRef(crlfItem).endLine],
    );
    assert.equal((crlfItem as { text: string }).text, sliceRange(crlf, 27, 33));
    assert.ok((crlfItem as { text: string }).text.includes("\r\n"));
  } finally {
    tree.cleanup();
  }
});

test("a heading-free document is one labelled fallback unit, and cannot answer a section", async () => {
  const tree = makeTempTree("pi-knowledge-md-heading-free-");
  try {
    const source = "A paragraph.\n\nMore text.\n";
    tree.write("docs/notes.md", source);
    const provider = createKnowledgeProvider();
    const ctx = contextFor(tree.root);

    const whole = await provider.extract(ctx, { relativePath: "docs/notes.md" });
    assert.equal(whole.status, "partial");
    assert.deepEqual([...limitsOf(whole)], ["heading-free"]);
    const item = itemsOf(whole)[0];
    assert.ok(item !== undefined);
    assert.equal(item.provenance.extraction, "lines/1");
    assert.equal(firstUnit(item).extraction, "line-fallback");
    assert.equal((item as { text: string }).text, source);

    const section = await provider.extract(ctx, {
      relativePath: "docs/notes.md",
      selector: { section: "Anything" },
    });
    assert.equal(section.status, "no-matches");
  } finally {
    tree.cleanup();
  }
});

test("an unclosed fence is reported and bounds the section at end of file", async () => {
  const tree = makeTempTree("pi-knowledge-md-fence-");
  try {
    const source = "# Title\n\n```bash\necho a\n## not a heading\ntail\n";
    tree.write("docs/broken.md", source);
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), {
      relativePath: "docs/broken.md",
      selector: { section: "Title" },
    });

    assert.equal(outcome.status, "partial");
    assert.deepEqual([...limitsOf(outcome)], ["unterminated-fence:3"]);
    const item = itemsOf(outcome)[0];
    assert.ok(item !== undefined);
    assert.deepEqual([firstRef(item).startLine, firstRef(item).endLine], [1, 6]);
    assert.equal((item as { text: string }).text, source);
  } finally {
    tree.cleanup();
  }
});

test("the whole document is a labelled line fallback when no selector is given", async () => {
  const tree = makeTempTree("pi-knowledge-md-whole-");
  try {
    tree.write("docs/HANDBOOK.md", HANDBOOK);
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), { relativePath: "docs/HANDBOOK.md" });

    assert.equal(outcome.status, "ok");
    const item = itemsOf(outcome)[0];
    assert.ok(item !== undefined);
    assert.equal(item.kind, "source");
    assert.equal(item.provenance.extraction, "lines/1");
    assert.deepEqual([firstRef(item).startLine, firstRef(item).endLine], [1, 44]);
    assert.equal(firstUnit(item).extraction, "line-fallback");
  } finally {
    tree.cleanup();
  }
});

test("a line range out of bounds is stale with the current hash", async () => {
  const tree = makeTempTree("pi-knowledge-md-range-");
  try {
    tree.write("docs/HANDBOOK.md", HANDBOOK);
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), {
      relativePath: "docs/HANDBOOK.md",
      selector: { lines: { from: 40, to: 999 } },
    });

    assert.equal(outcome.status, "stale");
    assert.ok(outcome.status === "stale");
    assert.equal(outcome.stale[0]?.reason, "range-out-of-bounds");
    assert.equal(outcome.stale[0]?.detail.includes("44"), true);
  } finally {
    tree.cleanup();
  }
});
