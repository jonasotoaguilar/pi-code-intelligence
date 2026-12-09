/**
 * Knowledge discovery (TECHNICAL_SPEC §3.2, ADR-0011): candidate locations from the authorized
 * read roots, bounded and deterministic, never a body, never outside scope and never through a
 * symlink.
 */

import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { test } from "node:test";

import { createKnowledgeProvider } from "../../../../lib/providers/knowledge/index.ts";
import { contextFor, itemsOf, limitsOf, makeTempTree, pathsOf, valued } from "./support.ts";

test("discovery returns eligible documentation and configuration candidates, sorted, with exact sizes", async () => {
  const tree = makeTempTree("pi-knowledge-discovery-");
  try {
    const files: Record<string, string> = {
      "README.md": "# Widgets\n\nRetries are documented here.\n",
      "docs/guide.md": "# Guide\n",
      "config/settings.json": '{\n  "retries": 3\n}\n',
      "config/values.yaml": "retries: 3\n",
      "config/pyproject.toml": "[service]\nretries = 3\n",
      "notes.txt": "Retries.\n",
      "src/index.ts": "export const RETRIES = 3;\n",
    };
    for (const [relativePath, content] of Object.entries(files)) {
      tree.write(relativePath, content);
    }

    const provider = createKnowledgeProvider();
    const outcome = await provider.discover(contextFor(tree.root), { terms: [], kinds: [] });

    assert.equal(outcome.status, "ok");
    assert.deepEqual(
      itemsOf(outcome).map((candidate) => [
        candidate.relativePath,
        candidate.contentKind,
        candidate.discoveredBy,
      ]),
      [
        ["README.md", "docs", "filesystem"],
        ["config/pyproject.toml", "config", "filesystem"],
        ["config/settings.json", "config", "filesystem"],
        ["config/values.yaml", "config", "filesystem"],
        ["docs/guide.md", "docs", "filesystem"],
        ["notes.txt", "unknown", "filesystem"],
      ],
    );
    for (const candidate of itemsOf(outcome)) {
      const content = files[candidate.relativePath];
      assert.ok(content !== undefined);
      assert.equal(candidate.sizeBytes, Buffer.byteLength(content), candidate.relativePath);
    }
  } finally {
    tree.cleanup();
  }
});

test("an extensionless file is classified by its content, not only by its name", async () => {
  const tree = makeTempTree("pi-knowledge-sniff-");
  try {
    tree.write("settings", '{\n  "retries": 3\n}\n');
    tree.write("Makefile", "build:\n\techo hi\n");
    const provider = createKnowledgeProvider();
    const ctx = contextFor(tree.root);

    const outcome = await provider.discover(ctx, { terms: [], kinds: [] });
    assert.deepEqual(
      itemsOf(outcome).map((candidate) => [candidate.relativePath, candidate.contentKind]),
      [
        ["Makefile", "config"],
        ["settings", "config"],
      ],
    );

    const extracted = await provider.extract(ctx, {
      relativePath: "settings",
      selector: { propertyPath: "/retries" },
    });
    assert.equal(extracted.status, "ok");
    assert.equal((itemsOf(extracted)[0] as { text: string }).text, "3");
  } finally {
    tree.cleanup();
  }
});

test("an explicit kind filter narrows discovery to that kind", async () => {
  const tree = makeTempTree("pi-knowledge-kinds-");
  try {
    tree.write("README.md", "# Widgets\n");
    tree.write("config/settings.json", "{}\n");
    const provider = createKnowledgeProvider();
    const outcome = await provider.discover(contextFor(tree.root), { terms: [], kinds: ["config"] });
    assert.deepEqual(pathsOf(outcome), ["config/settings.json"]);
  } finally {
    tree.cleanup();
  }
});

test("terms match a candidate by path or by bounded content", async () => {
  const tree = makeTempTree("pi-knowledge-terms-");
  try {
    tree.write("README.md", "# Widgets\n\nRetries are documented here.\n");
    tree.write("docs/guide.md", "# Guide\n\nSomething else.\n");
    tree.write("config/retries.json", '{\n  "value": 1\n}\n');
    const provider = createKnowledgeProvider();
    const outcome = await provider.discover(contextFor(tree.root), { terms: ["retries"], kinds: [] });
    assert.deepEqual(pathsOf(outcome), ["README.md", "config/retries.json"]);
  } finally {
    tree.cleanup();
  }
});

test("discovery skips ignored directories, sensitive files, binaries and oversized files", async () => {
  const tree = makeTempTree("pi-knowledge-ignore-");
  try {
    tree.write("README.md", "# Widgets\n");
    tree.write("node_modules/dep/README.md", "# Dependency\n");
    tree.write(".git/HEAD", "ref: refs/heads/main\n");
    tree.write("dist/app.json", "{}\n");
    tree.write(".env", "SECRET=1\n");
    tree.write("secrets.pem", "-----BEGIN PRIVATE KEY-----\n");
    tree.write("data.bin", "\u0000binary payload\n");
    tree.write("large.md", `# Large\n\n${"x".repeat(200)}\n`);

    const provider = createKnowledgeProvider({ limits: { maxFileBytes: 128 } });
    const outcome = await provider.discover(contextFor(tree.root), { terms: [], kinds: [] });
    assert.deepEqual(pathsOf(outcome), ["README.md"]);
  } finally {
    tree.cleanup();
  }
});

test("discovery is bounded and reports the cut instead of hiding it", async () => {
  const tree = makeTempTree("pi-knowledge-bounded-");
  try {
    for (const name of ["a.md", "b.md", "c.md", "d.md"]) {
      tree.write(name, `# ${name}\n`);
    }
    const provider = createKnowledgeProvider({ limits: { maxCandidates: 2 } });
    const outcome = await provider.discover(contextFor(tree.root), { terms: [], kinds: [] });

    assert.equal(outcome.status, "partial");
    assert.deepEqual(pathsOf(outcome), ["a.md", "b.md"]);
    assert.deepEqual([...limitsOf(outcome)], ["max-candidates:2"]);
    assert.equal(valued(outcome).value.completeness, "partial");
  } finally {
    tree.cleanup();
  }
});

test("an explicit path bypasses the ignore policy but never the scope guard", async () => {
  const tree = makeTempTree("pi-knowledge-explicit-");
  try {
    tree.write("node_modules/dep/README.md", "# Dependency\n");
    const provider = createKnowledgeProvider();
    const outcome = await provider.discover(contextFor(tree.root), {
      terms: [],
      kinds: [],
      paths: ["node_modules/dep/README.md"],
    });

    assert.equal(outcome.status, "ok");
    assert.deepEqual(
      itemsOf(outcome).map((candidate) => [candidate.relativePath, candidate.discoveredBy]),
      [["node_modules/dep/README.md", "explicit-path"]],
    );
  } finally {
    tree.cleanup();
  }
});

test("a read root only authorizes its own tree", async () => {
  const tree = makeTempTree("pi-knowledge-scope-");
  const other = makeTempTree("pi-knowledge-other-");
  try {
    tree.write("README.md", "# Here\n");
    other.write("secret.md", "# Elsewhere\n");
    const provider = createKnowledgeProvider();
    const ctx = contextFor(tree.root, { readRoots: [tree.root] });

    assert.deepEqual(pathsOf(await provider.discover(ctx, { terms: [], kinds: [] })), ["README.md"]);

    const denied = await provider.discover(ctx, { terms: [], kinds: [], paths: [other.path("secret.md")] });
    assert.equal(denied.status, "denied");
    assert.equal(denied.status === "denied" ? denied.reason : undefined, "outside-scope");
  } finally {
    tree.cleanup();
    other.cleanup();
  }
});

test("a `..` path and a symlink out of the root are denied, never walked", async () => {
  const tree = makeTempTree("pi-knowledge-escape-");
  const outside = makeTempTree("pi-knowledge-outside-");
  try {
    tree.write("README.md", "# Here\n");
    outside.write("secret.md", "# Secret\n");
    symlinkSync(outside.root, tree.path("linked"), "dir");

    const provider = createKnowledgeProvider();
    const ctx = contextFor(tree.root, { readRoots: [tree.root] });

    // The walk sees the symlink entry and never follows it.
    assert.deepEqual(pathsOf(await provider.discover(ctx, { terms: [], kinds: [] })), ["README.md"]);

    const escaped = await provider.discover(ctx, { terms: [], kinds: [], paths: ["../outside/secret.md"] });
    assert.equal(escaped.status, "denied");
    assert.equal(escaped.status === "denied" ? escaped.reason : undefined, "path-escape");

    const linked = await provider.discover(ctx, { terms: [], kinds: [], paths: ["linked/secret.md"] });
    assert.equal(linked.status, "denied");
    assert.equal(linked.status === "denied" ? linked.reason : undefined, "symlink-escape");
  } finally {
    tree.cleanup();
    outside.cleanup();
  }
});

test("an aborted call is cancelled and an empty scope is denied", async () => {
  const tree = makeTempTree("pi-knowledge-cancel-");
  try {
    tree.write("README.md", "# Here\n");
    const provider = createKnowledgeProvider();

    const controller = new AbortController();
    controller.abort();
    const cancelled = await provider.discover(contextFor(tree.root, { signal: controller.signal }), {
      terms: [],
      kinds: [],
    });
    assert.equal(cancelled.status, "cancelled");

    const denied = await provider.discover(contextFor(tree.root, { readRoots: [] }), { terms: [], kinds: [] });
    assert.equal(denied.status, "denied");
    assert.equal(denied.status === "denied" ? denied.reason : undefined, "unknown-scope");
  } finally {
    tree.cleanup();
  }
});

test("a tree with no eligible resource reports no matches, not an empty success", async () => {
  const tree = makeTempTree("pi-knowledge-empty-");
  try {
    tree.write("src/index.ts", "export const x = 1;\n");
    const provider = createKnowledgeProvider();
    const outcome = await provider.discover(contextFor(tree.root), { terms: [], kinds: [] });
    assert.equal(outcome.status, "no-matches");
    assert.deepEqual([...itemsOf(outcome)], []);
  } finally {
    tree.cleanup();
  }
});
