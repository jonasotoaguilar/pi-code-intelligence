/**
 * CIE safe workspace snapshot loader (T6): real temp workspaces, containment,
 * symlinks, caps, binary/oversize/unreadable skips, determinism, cancellation,
 * and a real buildQueryWorkspace over the loaded snapshot.
 */

import assert from "node:assert/strict";
import { chmodSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

import {
  loadWorkspaceSnapshot,
  SNAPSHOT_DEFAULT_EXCLUDE_DIRS,
} from "../../../lib/code-intelligence/snapshot.ts";
import { buildQueryWorkspace, queryStatements } from "../../../lib/code-intelligence/query.ts";
import { scopeFor, workspaceFor, makeTempTree, sha256Hex } from "../workspace/support.ts";
import { loadDefaultAstGrepBackend } from "../../../lib/pi/tools/rewrite-ast.ts";
import type { SyntaxAstBackend } from "../../../lib/code-intelligence/syntax.ts";

let backendPromise: Promise<SyntaxAstBackend | null> | undefined;
function sharedBackend(): Promise<SyntaxAstBackend | null> {
  backendPromise ??= loadDefaultAstGrepBackend() as unknown as Promise<SyntaxAstBackend | null>;
  return backendPromise;
}

describe("loadWorkspaceSnapshot: loading and determinism", () => {
  test("loads nested JS/TS plus package.json/tsconfig, sorted, with hashes and stats", async () => {
    const tree = makeTempTree();
    try {
      tree.write("src/z-last.ts", "export const z = 1;\n");
      tree.write("package.json", JSON.stringify({ name: "demo", exports: { ".": "./src/a.ts" } }));
      tree.write("src/a.ts", `import { z } from "./z-last";\nexport const a = z;\n`);
      tree.write("tsconfig.json", JSON.stringify({ compilerOptions: { strict: true } }));
      tree.write("src/nested/b.tsx", "export const B = () => null;\n");
      tree.write("README.md", "# readme\n");

      const outcome = await loadWorkspaceSnapshot({ root: tree.root });
      assert.equal(outcome.status, "loaded");
      assert.ok(outcome.status === "loaded");
      const snap = outcome.snapshot;
      assert.deepEqual(
        snap.entries.map((e) => e.path),
        ["package.json", "src/a.ts", "src/nested/b.tsx", "src/z-last.ts", "tsconfig.json"],
      );
      assert.equal(snap.entries.find((e) => e.path === "src/a.ts")?.contentHash, sha256Hex(`import { z } from "./z-last";\nexport const a = z;\n`));
      assert.equal(snap.files.get("package.json"), JSON.stringify({ name: "demo", exports: { ".": "./src/a.ts" } }));
      assert.equal(snap.stats.files, 5);
      assert.ok(snap.stats.bytes > 0);
      assert.ok(snap.skipped.some((s) => s.path === "README.md" && s.reason === "unsupported-extension"));
      assert.ok(snap.limits.some((l) => l.includes("snapshot-unsupported-files:1")));
      assert.equal(snap.truncated, false);
      assert.match(snap.revision, /^[0-9a-f]{64}$/);
      // Deterministic: a second load yields the same revision and order.
      const again = await loadWorkspaceSnapshot({ root: tree.root });
      assert.ok(again.status === "loaded");
      assert.equal(again.snapshot.revision, snap.revision);
      assert.deepEqual(again.snapshot.entries.map((e) => e.path), snap.entries.map((e) => e.path));
    } finally {
      tree.cleanup();
    }
  });

  test("skips default dirs, hidden dirs, and excluded patterns; include scopes sources but configs always load", async () => {
    const tree = makeTempTree();
    try {
      tree.write("src/keep.ts", "export const keep = 1;\n");
      tree.write("src/skip-me.ts", "export const skipMe = 1;\n");
      tree.write("test/keep.test.ts", "export const t = 1;\n");
      tree.write("node_modules/pkg/index.js", "export const p = 1;\n");
      tree.write(".git/inside.ts", "export const g = 1;\n");
      tree.write("dist/out.js", "export const d = 1;\n");
      tree.write(".hidden/secret.ts", "export const s = 1;\n");
      tree.write("package.json", "{}\n");

      const outcome = await loadWorkspaceSnapshot({
        root: tree.root,
        include: ["src/**"],
        exclude: ["src/skip-me.ts"],
      });
      assert.equal(outcome.status, "loaded");
      assert.ok(outcome.status === "loaded");
      assert.deepEqual(outcome.snapshot.entries.map((e) => e.path), ["package.json", "src/keep.ts"]);
      const reasons = Object.fromEntries(outcome.snapshot.skipped.map((s) => [s.path, s.reason]));
      assert.equal(reasons["node_modules"], "excluded-dir");
      assert.equal(reasons[".git"], "excluded-dir");
      assert.equal(reasons["dist"], "excluded-dir");
      assert.equal(reasons[".hidden"], "hidden-dir");
      assert.equal(reasons["src/skip-me.ts"], "excluded");
      assert.equal(reasons["test/keep.test.ts"], "not-included");
      assert.ok(SNAPSHOT_DEFAULT_EXCLUDE_DIRS.includes("node_modules"));

      const hidden = await loadWorkspaceSnapshot({ root: tree.root, includeHidden: true });
      assert.ok(hidden.status === "loaded");
      assert.ok(hidden.snapshot.files.has(".hidden/secret.ts"));
    } finally {
      tree.cleanup();
    }
  });

  test("excludeDirs replaces the defaults when supplied", async () => {
    const tree = makeTempTree();
    try {
      tree.write("dist/out.js", "export const d = 1;\n");
      tree.write("vendor/v.ts", "export const v = 1;\n");
      const outcome = await loadWorkspaceSnapshot({ root: tree.root, excludeDirs: ["vendor"] });
      assert.ok(outcome.status === "loaded");
      assert.deepEqual(outcome.snapshot.entries.map((e) => e.path), ["dist/out.js"]);
    } finally {
      tree.cleanup();
    }
  });
});

describe("loadWorkspaceSnapshot: unsafe and imperfect content", () => {
  test("binary, oversize and unreadable files are skipped with limits, never thrown", async () => {
    const tree = makeTempTree();
    try {
      tree.write("src/good.ts", "export const good = 1;\n");
      writeFileSync(join(tree.root, "src/binary.ts"), Buffer.from([0x65, 0x00, 0x78]));
      tree.write("src/big.ts", "export const big = \"" + "x".repeat(64) + "\";\n");
      tree.write("src/unreadable.ts", "export const u = 1;\n");
      chmodSync(join(tree.root, "src/unreadable.ts"), 0o000);

      const outcome = await loadWorkspaceSnapshot({ root: tree.root, maxFileBytes: 32 });
      assert.equal(outcome.status, "loaded");
      assert.ok(outcome.status === "loaded");
      const privileged = typeof process.getuid === "function" && process.getuid() === 0;
      assert.deepEqual(
        outcome.snapshot.entries.map((e) => e.path),
        privileged ? ["src/good.ts", "src/unreadable.ts"] : ["src/good.ts"],
      );
      const byPath = Object.fromEntries(outcome.snapshot.skipped.map((s) => [s.path, s.reason]));
      assert.equal(byPath["src/binary.ts"], "binary");
      assert.equal(byPath["src/big.ts"], "oversize");
      if (!privileged) assert.equal(byPath["src/unreadable.ts"], "unreadable");
      assert.ok(outcome.snapshot.limits.some((l) => l.includes("snapshot-skipped-binary:src/binary.ts")));
      assert.ok(outcome.snapshot.limits.some((l) => l.includes("snapshot-skipped-oversize:src/big.ts")));
      assert.ok(outcome.snapshot.unresolved.some((u) => u.includes("src/binary.ts")));
      chmodSync(join(tree.root, "src/unreadable.ts"), 0o644);
    } finally {
      tree.cleanup();
    }
  });

  test("symlinked dirs and files are refused fail-closed (escape content never loads)", async () => {
    const tree = makeTempTree();
    const outside = makeTempTree();
    try {
      outside.write("secret.ts", "export const secret = 1;\n");
      tree.write("src/real.ts", "export const real = 1;\n");
      symlinkSync(join(outside.root, "secret.ts"), join(tree.root, "src/linked.ts"));
      symlinkSync(outside.root, join(tree.root, "linked-dir"));
      symlinkSync(join(tree.root, "src/real.ts"), join(tree.root, "src/inside-link.ts"));

      const outcome = await loadWorkspaceSnapshot({ root: tree.root });
      assert.ok(outcome.status === "loaded");
      assert.deepEqual(outcome.snapshot.entries.map((e) => e.path), ["src/real.ts"]);
      const reasons = Object.fromEntries(outcome.snapshot.skipped.map((s) => [s.path, s.reason]));
      assert.equal(reasons["src/linked.ts"], "symlink");
      assert.equal(reasons["linked-dir"], "symlink");
      assert.equal(reasons["src/inside-link.ts"], "symlink");
      assert.ok(outcome.snapshot.unresolved.some((u) => u.includes("linked-dir")));
    } finally {
      tree.cleanup();
      outside.cleanup();
    }
  });

  test("caps truncate deterministically with explicit limits", async () => {
    const tree = makeTempTree();
    try {
      tree.write("a.ts", "export const a = 1;\n");
      tree.write("b.ts", "export const b = 2;\n");
      tree.write("c.ts", "export const c = 3;\n");
      const byFiles = await loadWorkspaceSnapshot({ root: tree.root, maxFiles: 2 });
      assert.ok(byFiles.status === "loaded");
      assert.deepEqual(byFiles.snapshot.entries.map((e) => e.path), ["a.ts", "b.ts"]);
      assert.equal(byFiles.snapshot.truncated, true);
      assert.ok(byFiles.snapshot.limits.some((l) => l.includes("snapshot-truncated:max-files:2")));

      const byBytes = await loadWorkspaceSnapshot({ root: tree.root, maxBytes: 10 });
      assert.ok(byBytes.status === "loaded");
      assert.equal(byBytes.snapshot.truncated, true);
      assert.deepEqual(byBytes.snapshot.entries, []);
      assert.ok(byBytes.snapshot.limits.some((l) => l.includes("snapshot-truncated:max-bytes:10")));
    } finally {
      tree.cleanup();
    }
  });
});

describe("loadWorkspaceSnapshot: root/scope authorization and cancellation", () => {
  test("invalid root and scope denial are typed outcomes", async () => {
    const tree = makeTempTree();
    const other = makeTempTree();
    try {
      const missing = await loadWorkspaceSnapshot({ root: join(tree.root, "nope") });
      assert.equal(missing.status, "invalid-root");

      const fileRoot = tree.write("file.ts", "export const f = 1;\n");
      const notDir = await loadWorkspaceSnapshot({ root: fileRoot });
      assert.equal(notDir.status, "invalid-root");

      const denied = await loadWorkspaceSnapshot({
        root: tree.root,
        workspace: workspaceFor(tree.root),
        authorizedScope: scopeFor([other.root]),
      });
      assert.equal(denied.status, "denied");
      assert.ok(denied.status === "denied" && denied.reason === "outside-scope");

      const noScope = await loadWorkspaceSnapshot({
        root: tree.root,
        workspace: workspaceFor(tree.root),
        authorizedScope: scopeFor([]),
      });
      assert.equal(noScope.status, "denied");
      assert.ok(noScope.status === "denied" && noScope.reason === "unknown-scope");

      const allowed = await loadWorkspaceSnapshot({
        root: tree.root,
        workspace: workspaceFor(tree.root),
        authorizedScope: scopeFor([tree.root]),
      });
      assert.equal(allowed.status, "loaded");
    } finally {
      tree.cleanup();
      other.cleanup();
    }
  });

  test("pre-aborted signal cancels and a zero deadline times out, before any load", async () => {
    const tree = makeTempTree();
    try {
      tree.write("a.ts", "export const a = 1;\n");
      const controller = new AbortController();
      controller.abort();
      const cancelled = await loadWorkspaceSnapshot({ root: tree.root, signal: controller.signal });
      assert.deepEqual(cancelled, { status: "cancelled" });

      const timedOut = await loadWorkspaceSnapshot({ root: tree.root, deadlineMs: 0 });
      assert.deepEqual(timedOut, { status: "timeout", deadlineMs: 0 });
    } finally {
      tree.cleanup();
    }
  });
});

describe("loadWorkspaceSnapshot: multi-language grammar files", () => {
  test("includes every multilang grammar file plus resolver configs once, with observed languages and stats", async () => {
    const tree = makeTempTree();
    try {
      tree.write("app.py", "def greet_py():\n    return 1\n");
      tree.write("main.rs", "pub fn greet_rust() -> i32 { 1 }\n");
      tree.write("main.go", "package main\nfunc GreetGo() int { return 1 }\n");
      tree.write("Main.java", "public class Main {}\n");
      tree.write("main.c", "int greet_c(void) { return 1; }\n");
      tree.write("main.cpp", "int greet_cpp() { return 1; }\n");
      tree.write("Program.cs", "public class Program {}\n");
      tree.write("greeter.rb", "def greet_rb\n  1\nend\n");
      tree.write("greeter.lua", "local function greet_lua() return 1 end\n");
      tree.write("greet.sh", "greet_bash() { echo hi; }\n");
      tree.write("data.json", JSON.stringify({ key: 1 }));
      tree.write("config.yaml", "key: 1\n");
      tree.write("src/display.ts", "export const d = 1;\n");
      tree.write("package.json", JSON.stringify({ name: "demo" }));
      tree.write("tsconfig.json", JSON.stringify({ compilerOptions: {} }));
      tree.write("README.md", "# demo\n");

      const outcome = await loadWorkspaceSnapshot({ root: tree.root });
      assert.equal(outcome.status, "loaded");
      assert.ok(outcome.status === "loaded");
      const snap = outcome.snapshot;
      assert.deepEqual(snap.entries.map((e) => e.path), [
        "Main.java",
        "Program.cs",
        "app.py",
        "config.yaml",
        "data.json",
        "greet.sh",
        "greeter.lua",
        "greeter.rb",
        "main.c",
        "main.cpp",
        "main.go",
        "main.rs",
        "package.json",
        "src/display.ts",
        "tsconfig.json",
      ]);
      // package.json/tsconfig.json load exactly once even though .json is now a grammar extension.
      assert.equal(snap.entries.filter((e) => e.path === "package.json").length, 1);
      assert.equal(snap.entries.filter((e) => e.path === "tsconfig.json").length, 1);
      assert.equal(snap.stats.files, 15);
      assert.deepEqual(
        [...snap.languages].sort(),
        ["bash", "c", "cpp", "csharp", "go", "java", "json", "lua", "python", "ruby", "rust", "typescript", "yaml"],
      );
      assert.ok(snap.skipped.some((s) => s.path === "README.md" && s.reason === "unsupported-extension"));
      assert.ok(snap.limits.some((l) => l.includes("snapshot-unsupported-files:1")));
    } finally {
      tree.cleanup();
    }
  });

  test("resolver configs still bypass an include filter; non-config JSON/YAML sources do not", async () => {
    const tree = makeTempTree();
    try {
      tree.write("package.json", "{}");
      tree.write("tsconfig.json", "{}");
      tree.write("data.json", "{}");
      tree.write("other.yaml", "key: 1\n");
      tree.write("src/app.py", "def f():\n    return 1\n");
      tree.write("lib/skip.py", "def g():\n    return 1\n");
      const outcome = await loadWorkspaceSnapshot({ root: tree.root, include: ["src/**"] });
      assert.ok(outcome.status === "loaded");
      assert.deepEqual(outcome.snapshot.entries.map((e) => e.path), ["package.json", "src/app.py", "tsconfig.json"]);
      const reasons = Object.fromEntries(outcome.snapshot.skipped.map((s) => [s.path, s.reason]));
      assert.equal(reasons["data.json"], "not-included");
      assert.equal(reasons["other.yaml"], "not-included");
      assert.equal(reasons["lib/skip.py"], "not-included");
    } finally {
      tree.cleanup();
    }
  });

  test("loads .luaurc and R DESCRIPTION as resolver configs (include-bypassing, never observed languages)", async () => {
    const tree = makeTempTree();
    try {
      tree.write(".luaurc", JSON.stringify({ aliases: { Packages: "src/packages/" } }) + "\n");
      tree.write("DESCRIPTION", "Package: testpackage\nVersion: 0.1.0\n");
      tree.write("src/main.luau", "local M = require('@Packages/foo')\n");
      tree.write("R/utils.R", "create_data_frame <- function(n = 100) { n }\n");
      const outcome = await loadWorkspaceSnapshot({ root: tree.root, include: ["src/**", "R/**"] });
      assert.equal(outcome.status, "loaded");
      assert.ok(outcome.status === "loaded");
      const snap = outcome.snapshot;
      assert.deepEqual(snap.entries.map((e) => e.path), [".luaurc", "DESCRIPTION", "R/utils.R", "src/main.luau"]);
      assert.equal(snap.files.get(".luaurc"), JSON.stringify({ aliases: { Packages: "src/packages/" } }) + "\n");
      assert.equal(snap.files.get("DESCRIPTION"), "Package: testpackage\nVersion: 0.1.0\n");
      // Config basenames load as resolver inputs only: the observed languages
      // come solely from the real .luau/.R sources.
      assert.deepEqual([...snap.languages].sort(), ["luau", "r"]);
    } finally {
      tree.cleanup();
    }
  });

  test("binary, oversize, and symlinked multilang files are still refused fail-closed", async () => {
    const tree = makeTempTree();
    const outside = makeTempTree();
    try {
      tree.write("ok.py", "def ok():\n    return 1\n");
      writeFileSync(join(tree.root, "bad.rs"), Buffer.from([0x66, 0x00, 0x6e]));
      tree.write("big.go", "package main\n// " + "x".repeat(64) + "\n");
      outside.write("secret.lua", "local function secret() return 1 end\n");
      symlinkSync(join(outside.root, "secret.lua"), join(tree.root, "linked.lua"));
      const outcome = await loadWorkspaceSnapshot({ root: tree.root, maxFileBytes: 32 });
      assert.ok(outcome.status === "loaded");
      assert.deepEqual(outcome.snapshot.entries.map((e) => e.path), ["ok.py"]);
      const reasons = Object.fromEntries(outcome.snapshot.skipped.map((s) => [s.path, s.reason]));
      assert.equal(reasons["bad.rs"], "binary");
      // big.go exceeds the 32-byte per-file cap by size; ok.py is 24 bytes and loads.
      assert.equal(reasons["big.go"], "oversize");
      assert.equal(reasons["linked.lua"], "symlink");
    } finally {
      tree.cleanup();
      outside.cleanup();
    }
  });
});

describe("loadWorkspaceSnapshot: feeds the real CIE query layer", () => {
  test("buildQueryWorkspace over the snapshot yields statement facts", async () => {
    const backend = await sharedBackend();
    assert.ok(backend, "optional @ast-grep/napi backend expected in this environment");
    const tree = makeTempTree();
    try {
      tree.write("package.json", JSON.stringify({ name: "demo" }));
      tree.write("src/display.ts", "export function stringify(value: unknown): string { return String(value); }\n");
      tree.write("src/user.ts", `import { stringify as s } from "./display";\nexport const out = s({});\n`);

      const outcome = await loadWorkspaceSnapshot({ root: tree.root });
      assert.ok(outcome.status === "loaded");

      const ws = await buildQueryWorkspace(outcome.snapshot.files, { backend: backend as SyntaxAstBackend });
      const statements = queryStatements(ws, { name: "stringify" });
      assert.equal(statements.coverage, "complete-within-scope");
      assert.ok(statements.items.some((i) => i.file === "src/display.ts" && i.kind === "declaration"));
      assert.ok(statements.items.some((i) => i.file === "src/user.ts" && i.kind === "import" && i.specifier === "./display"));
      const facts = ws.factsByPath.get("src/user.ts");
      assert.equal(facts?.statements[0]?.text.includes(`from "./display"`), true);
    } finally {
      tree.cleanup();
    }
  });
});

describe("loadWorkspaceSnapshot: SFC + custom file-level grammars (T22)", () => {
  test("includes vue/svelte/astro/xml/properties/liquid/twig with observed languages", async () => {
    const tree = makeTempTree();
    try {
      tree.write("src/Comp.vue", `<script setup lang="ts">const a = 1</script>\n<template><p>x</p></template>\n`);
      tree.write("src/Page.svelte", `<script lang="ts">let b = 2</script>\n<p>y</p>\n`);
      tree.write("src/Card.astro", `---\nconst c = 3\n---\n<p>z</p>\n`);
      tree.write("conf/mapper.xml", `<mapper namespace="x"><select id="findUser"/></mapper>\n`);
      tree.write("conf/app.properties", `app.name=Demo\n`);
      tree.write("templates/page.liquid", `{% assign x = 1 %}\n`);
      tree.write("templates/base.twig", `{% block content %}{% endblock %}\n`);
      const outcome = await loadWorkspaceSnapshot({ root: tree.root });
      assert.equal(outcome.status, "loaded");
      assert.ok(outcome.status === "loaded");
      assert.deepEqual(outcome.snapshot.entries.map((e) => e.path), [
        "conf/app.properties",
        "conf/mapper.xml",
        "src/Card.astro",
        "src/Comp.vue",
        "src/Page.svelte",
        "templates/base.twig",
        "templates/page.liquid",
      ]);
      assert.deepEqual([...outcome.snapshot.languages].sort(), ["astro", "liquid", "properties", "svelte", "twig", "vue", "xml"]);
    } finally {
      tree.cleanup();
    }
  });
});

describe("loadWorkspaceSnapshot: T22 remaining-19 languages (T22b)", () => {
  test("includes ets/cshtml/swift/tf/vb/erl with observed languages", async () => {
    const tree = makeTempTree();
    try {
      tree.write("src/Ark.ets", `export function arktsMarker() { return 1 }\n`);
      tree.write("src/View.cshtml", `@code { public string RazorMarker() { return "x"; } }\n`);
      tree.write("src/Greeter.swift", `func swiftMarker() {}\n`);
      tree.write("infra/main.tf", `variable "region" {}\n`);
      tree.write("src/Greeter.vb", `Public Class GreeterVb\nEnd Class\n`);
      tree.write("src/greeter.erl", `-module(greetermod).\n`);
      const outcome = await loadWorkspaceSnapshot({ root: tree.root });
      assert.equal(outcome.status, "loaded");
      assert.ok(outcome.status === "loaded");
      const snap = outcome.snapshot;
      for (const p of ["src/Ark.ets", "src/View.cshtml", "src/Greeter.swift", "infra/main.tf", "src/Greeter.vb", "src/greeter.erl"]) {
        assert.ok(snap.files.has(p), p);
      }
      for (const lang of ["arkts", "razor", "swift", "terraform", "vbnet", "erlang"]) {
        assert.ok(snap.languages.includes(lang), `${lang}: ${snap.languages.join(",")}`);
      }
    } finally {
      tree.cleanup();
    }
  });
});
