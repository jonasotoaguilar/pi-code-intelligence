import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";

import {
  buildProjectDocIndex,
  chunkDocumentation,
  createProjectDocIndexCache,
  discoverProjectDocFiles,
  isProjectDocIndexFresh,
  renderResolvedRules,
  resolveProjectRules,
  resolveProjectRulesFromDocs,
  searchProjectDocIndex,
  tokenizeLexical,
} from "../../../../lib/intelligence/context/project-index.ts";
import { contextFor, makeTempTree } from "../../workspace/support.ts";

const MD = [
  "# Alpha Guide",
  "",
  "Alpha intro paragraph about widgets.",
  "",
  "## Install Steps",
  "",
  "Run the installer for widgets.",
  "",
  "| Command | Result |",
  "| --- | --- |",
  "| make | built |",
  "",
  "```sh",
  "make widget-install",
  "```",
  "",
].join("\n");

describe("documentation chunking", () => {
  test("markdown: headings, paragraphs, tables and fenced code keep line ranges and heading path", () => {
    const { chunks, limits } = chunkDocumentation(MD, { path: "docs/guide.md" });
    assert.deepEqual(limits, []);
    const kinds = chunks.map((c) => c.kind);
    assert.ok(kinds.includes("heading"));
    assert.ok(kinds.includes("paragraph"));
    assert.ok(kinds.includes("table"));
    const code = chunks.find((c) => c.kind === "code-block");
    assert.equal(code?.language, "sh");
    assert.deepEqual(code?.headingPath, ["Alpha Guide", "Install Steps"]);
    assert.equal(code?.startLine, 13);
    const table = chunks.find((c) => c.kind === "table");
    assert.equal(table?.startLine, 9);
    assert.ok(table?.text.includes("make"));
    assert.ok(chunks.every((c) => /^[0-9a-f]{64}$/.test(c.contentHash)));
  });

  test("rst underline headings and asciidoc headings are recognized", () => {
    const rst = chunkDocumentation("Title Here\n==========\n\nBody text here.\n", { path: "docs/a.rst" });
    assert.equal(rst.chunks[0]?.kind, "heading");
    assert.equal(rst.chunks[0]?.text, "Title Here");
    const adoc = chunkDocumentation("= Doc Title\n\n== Section One\n\nBody.\n", { path: "docs/b.adoc" });
    assert.deepEqual(adoc.chunks.map((c) => c.text).slice(0, 2), ["Doc Title", "Section One"]);
  });

  test("chunk caps are named and oversized paragraphs split by lines", () => {
    const many = Array.from({ length: 20 }, (_, i) => `Para ${i} unique${i} words follow.`);
    const { chunks, limits } = chunkDocumentation(many.join("\n\n"), { path: "x.md", maxChunks: 3 });
    assert.ok(chunks.length <= 3);
    assert.ok(limits.some((l) => l.startsWith("max-chunks")));
    const big = chunkDocumentation("word ".repeat(50) + "\nsecond line here\n", { path: "x.md", maxChunkBytes: 40 });
    assert.ok(big.chunks.length > 1);
    assert.ok(big.limits.some((l) => l.startsWith("max-chunk-bytes")));
  });

  test("tokenization splits camel/snake/kebab and lowercases", () => {
    assert.deepEqual(tokenizeLexical("installWidget fast_install-widget"), ["install", "widget", "fast", "install", "widget"]);
  });
});

describe("project doc index", () => {
  test("content-hash dedupe: identical files indexed once, identical chunks counted", () => {
    const idx = buildProjectDocIndex([
      { path: "docs/a.md", text: MD },
      { path: "docs/b.md", text: MD },
      { path: "docs/c.md", text: "# Other\n\nSame boilerplate sentence here.\n" },
      { path: "docs/d.md", text: "# Other2\n\nSame boilerplate sentence here.\n" },
    ]);
    assert.equal(idx.stats.duplicateFiles, 1);
    assert.ok(idx.chunks.every((c) => c.path !== "docs/b.md"));
    assert.ok(idx.files.some((f) => f.path === "docs/b.md" && f.duplicateOf === "docs/a.md"));
    assert.ok(idx.stats.duplicateChunks >= 1);
  });

  test("lexical search: heading/path/body fields, deterministic order, labelled hits", () => {
    const idx = buildProjectDocIndex([
      { path: "docs/guide.md", text: MD },
      { path: "docs/unrelated.md", text: "# Cooking\n\nBoil pasta slowly.\n" },
    ], { fingerprint: "fp-1" });
    const hits = searchProjectDocIndex(idx, "installer widgets");
    assert.ok(hits.length >= 1);
    assert.equal(hits[0]?.path, "docs/guide.md");
    assert.ok((hits[0]?.score ?? 0) > 0);
    assert.ok(hits[0]?.matchedTerms.includes("installer"));
    assert.equal(hits[0]?.provenance, "project-docs:lexical-index");
    assert.equal(hits[0]?.indexFingerprint, "fp-1");
    assert.ok((hits[0]?.endLine ?? 0) >= (hits[0]?.startLine ?? 0));
    // deterministic: repeated search identical ids/score order
    assert.deepEqual(searchProjectDocIndex(idx, "installer widgets").map((h) => h.chunkId), hits.map((h) => h.chunkId));
    // heading-only term finds the heading chunk
    assert.ok(searchProjectDocIndex(idx, "install steps").some((h) => h.chunkKind === "heading"));
    // no terms -> no hits, never invented
    assert.deepEqual(searchProjectDocIndex(idx, "   "), []);
    assert.deepEqual(searchProjectDocIndex(idx, "nonexistenttermzz"), []);
  });

  test("caps exclude files/chunks with named limits; freshness + bounded cache", () => {
    const idx = buildProjectDocIndex([
      { path: "docs/a.md", text: MD },
      { path: "docs/b.md", text: "# B\n\nbody\n" },
    ], { fingerprint: "fp-a", maxFiles: 1 });
    assert.ok(idx.limits.some((l) => l.startsWith("max-files")));
    assert.equal(isProjectDocIndexFresh(idx, "fp-a"), true);
    assert.equal(isProjectDocIndexFresh(idx, "fp-b"), false);
    const cache = createProjectDocIndexCache(1);
    cache.set("ws", "fp-a", idx);
    assert.equal(cache.get("ws", "fp-a"), idx);
    assert.equal(cache.get("ws", "other"), undefined);
    cache.set("ws", "fp-b", idx);
    assert.equal(cache.size, 1);
  });
});

describe("discovery guards (temp tree)", () => {
  test("discovers md/rst/adoc, skips dot/ignored/symlink/sensitive/binary with names, honours exclusions and caps", async () => {
    const tree = makeTempTree();
    try {
      const write = (rel: string, content: string) => {
        const target = join(tree.root, rel);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content);
      };
      write("README.md", "# Root\n\nWidgets overview.\n");
      write("docs/guide.rst", "Guide\n=====\n\nWidgets in rst.\n");
      write("docs/note.adoc", "= Note\n\nWidgets in adoc.\n");
      write("docs/skip-me.md", "# Skip\n\nExcluded widgets.\n");
      write(".hidden/secret.md", "# Secret\n\nhidden widgets\n");
      write("node_modules/pkg/README.md", "# Pkg\n\nvendored widgets\n");
      write("secrets.md", "# Sensitive name file starts with secrets.\n"); // basename 'secrets.md' is sensitive
      write("docs/blob.md", "\u0000\u0001 binary-ish");
      symlinkSync(join(tree.root, "docs/guide.rst"), join(tree.root, "docs/link.md"));
      const ctx = contextFor(tree.root);
      const out = await discoverProjectDocFiles(ctx, { excludePaths: ["docs/skip-me.md"] });
      assert.equal(out.status, "ok");
      if (out.status !== "ok") return;
      const paths = out.value.files.map((f) => f.path);
      assert.ok(paths.includes("README.md"));
      assert.ok(paths.includes("docs/guide.rst"));
      assert.ok(paths.includes("docs/note.adoc"));
      assert.ok(!paths.includes("docs/skip-me.md"));
      assert.ok(!paths.some((p) => p.includes(".hidden") || p.includes("node_modules") || p.includes("link.md") || p.includes("secrets")));
      assert.ok(out.value.unresolved.some((u) => u.includes("symlink-skipped")));
      assert.ok(out.value.unresolved.some((u) => u.includes("sensitive-skipped")));

      const capped = await discoverProjectDocFiles(ctx, { maxFiles: 1 });
      assert.equal(capped.status, "partial");
      if (capped.status === "partial") assert.ok(capped.limits.some((l) => l.startsWith("max-files")));
    } finally {
      tree.cleanup();
    }
  });

  test("empty scope is denied, never a guessed root", async () => {
    const tree = makeTempTree();
    try {
      const ctx = contextFor(tree.root, { readRoots: [] });
      const out = await discoverProjectDocFiles(ctx);
      assert.equal(out.status, "denied");
    } finally {
      tree.cleanup();
    }
  });
});

describe("deterministic rules resolver", () => {
  const files = [
    { path: "AGENTS.md", text: "# Agent Rules\n\nAlways run tests.\n" },
    { path: "README.md", text: "# Project\n\nDescriptive overview only.\n" },
    { path: "packages/ui/AGENTS.md", text: "# UI Rules\n\nUse tokens for colors.\n" },
    { path: "packages/api/AGENTS.md", text: "# API Rules\n\nOther package rules.\n" },
    { path: "docs/adrs/0001-x.md", text: "# Decision\n\nDescriptive decision.\n" },
  ];

  test("nearest scope wins for a target; non-ancestor scopes excluded; descriptive docs are not mandatory rules", () => {
    const res = resolveProjectRulesFromDocs(files, { targetPath: "packages/ui/src/widget.ts" });
    assert.ok(res.rules.length >= 2);
    assert.equal(res.rules[0]?.path, "packages/ui/AGENTS.md");
    assert.equal(res.rules[0]?.authority, "explicit-instruction");
    assert.ok(res.rules.some((r) => r.path === "AGENTS.md"));
    assert.ok(!res.rules.some((r) => r.path === "packages/api/AGENTS.md"));
    assert.ok(!res.rules.some((r) => r.path === "README.md" || r.path.includes("adrs")));
    assert.ok(res.unresolved.some((u) => u.includes("packages/api/AGENTS.md")));
    // deterministic
    assert.deepEqual(
      resolveProjectRulesFromDocs(files, { targetPath: "packages/ui/src/widget.ts" }).rules.map((r) => r.path),
      res.rules.map((r) => r.path),
    );
  });

  test("descriptive documents never rank ahead of explicit instructions", () => {
    const res = resolveProjectRulesFromDocs([
      { path: "AGENTS.md", text: "# Root\n\nroot rule\n" },
      { path: "packages/ui/README.md", text: "# UI\n\ndescriptive\n" },
    ], { targetPath: "packages/ui/src/a.ts", includeDescriptiveDocuments: true });
    const firstDescriptive = res.rules.findIndex((r) => r.authority === "descriptive-document");
    const lastExplicit = res.rules.map((r) => r.authority).lastIndexOf("explicit-instruction");
    assert.ok(lastExplicit >= 0 && firstDescriptive >= 0);
    assert.ok(lastExplicit < firstDescriptive);
  });

  test("same scope tie-break AGENTS before CLAUDE; prompt budget caps rendered rules", () => {
    const res = resolveProjectRulesFromDocs([
      { path: "CLAUDE.md", text: "# Claude\n\nClaude rule body.\n" },
      { path: "AGENTS.md", text: "# Agents\n\nAgents rule body.\n" },
    ], {});
    const paths = [...new Set(res.rules.map((r) => r.path))];
    assert.equal(paths[0], "AGENTS.md");
    const rendered = renderResolvedRules(res, { maxBytes: 200 });
    assert.ok(Buffer.byteLength(rendered, "utf8") <= 200 + 40);
    assert.ok(rendered.includes("does not override host"));
    const empty = renderResolvedRules(resolveProjectRulesFromDocs([], {}));
    assert.ok(empty.includes("unknown"));
  });

  test("async resolver over workspace agrees with pure resolver", async () => {
    const tree = makeTempTree();
    try {
      tree.write("AGENTS.md", "# Root Rules\n\nRoot rule body.\n");
      tree.write("sub/AGENTS.md", "# Sub Rules\n\nSub rule body.\n");
      const out = await resolveProjectRules(contextFor(tree.root), { targetPath: "sub/code.ts" });
      assert.equal(out.status, "ok");
      if (out.status !== "ok") return;
      assert.equal(out.value.rules[0]?.path, "sub/AGENTS.md");
    } finally {
      tree.cleanup();
    }
  });
});
