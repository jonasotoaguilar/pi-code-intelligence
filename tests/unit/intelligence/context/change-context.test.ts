import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { CommandResult } from "../../../../contracts/ports.ts";
import type { SyntaxFileFacts } from "../../../../lib/code-intelligence/syntax.ts";
import type { ChangedFile, DiffSummaryValue, ProjectContextOutcome } from "../../../../lib/intelligence/context/project.ts";
import {
  compareStructuralChanges,
  createChangeContextProvider,
  renderChangeContext,
  type DependentRef,
  type StructuralFactsProvider,
} from "../../../../lib/intelligence/context/change-context.ts";
import { commandResult, contextFor, makeTempTree, scriptedRunner } from "../../workspace/support.ts";

// Minimal hand-built CIE facts (shape mirrors SyntaxFileFacts).
function facts(path: string, decls: ReadonlyArray<{ name: string; kind: string; signature?: string }>): SyntaxFileFacts {
  const range = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 10, startByte: 0, endByte: 9 };
  return {
    path,
    grammar: "typescript",
    parseStatus: "ok",
    provenance: "verified-syntax",
    confidence: "verified-syntax",
    errors: [],
    truncated: false,
    limitReasons: [],
    source: { byteLength: 100, utf16Length: 100, lineCount: 5 },
    statements: [],
    imports: [],
    exports: [],
    declarations: decls.map((d) => ({
      name: d.name,
      kind: d.kind as never,
      exported: true,
      isDefault: false,
      ambient: false,
      signature: d.signature ?? `function ${d.name}()`,
      text: d.signature ?? `function ${d.name}()`,
      range,
    })),
    calls: [],
  } as unknown as SyntaxFileFacts;
}

const changed: ChangedFile[] = [
  { path: "src/a.ts", status: "modified", rawStatus: "M" },
  { path: "src/new.ts", status: "added", rawStatus: "A" },
  { path: "src/old.ts", status: "deleted", rawStatus: "D" },
  { path: "src/moved.ts", status: "renamed", rawStatus: "R100", previousPath: "src/orig.ts" },
  { path: "docs/note.md", status: "modified", rawStatus: "M" },
];

function provider(): StructuralFactsProvider {
  const before = new Map([
    ["src/a.ts", facts("src/a.ts", [{ name: "keep", kind: "function" }, { name: "changeMe", kind: "function", signature: "function changeMe(x: number)" }, { name: "gone", kind: "function" }, { name: "oldName", kind: "function", signature: "function oldName(count: number)" }])],
    ["src/orig.ts", facts("src/orig.ts", [{ name: "movedFn", kind: "function" }])],
  ]);
  const after = new Map([
    ["src/a.ts", facts("src/a.ts", [{ name: "keep", kind: "function" }, { name: "changeMe", kind: "function", signature: "function changeMe(x: string)" }, { name: "fresh", kind: "function" }, { name: "newName", kind: "function", signature: "function newName(count: number)" }])],
    ["src/new.ts", facts("src/new.ts", [{ name: "brandNew", kind: "function" }])],
    ["src/moved.ts", facts("src/moved.ts", [{ name: "movedFn", kind: "function" }])],
  ]);
  return {
    beforeByPath: before,
    afterByPath: after,
    tierForPath: (p) => (p.endsWith(".md") ? "textual-partial" : "verified-syntax"),
    dependentsOf: (input): DependentRef[] => {
      if (input.path !== "src/a.ts") return [];
      return [
        { file: "src/consumer.ts", relation: "importer", exportedName: "changeMe", provenance: "cie:resolved-import" },
        { file: "src/a.test.ts", relation: "test-candidate", exportedName: "changeMe", provenance: "cie:resolved-import" },
      ];
    },
  };
}

describe("structural change comparison (pure, injected CIE facts)", () => {
  test("added/removed/modified symbols, file rename structural, dependents and candidate tests labelled", () => {
    const value = compareStructuralChanges(changed, { facts: provider() });
    const a = value.files.find((f) => f.path === "src/a.ts");
    assert.equal(a?.mode, "structural");
    assert.deepEqual(a?.addedSymbols.map((s) => s.name), ["fresh", "newName"]);
    // oldName->newName same signature shape: candidate rename, not a claim
    assert.ok(a?.renamedSymbolCandidates.some((r) => r.from === "oldName" && r.to === "newName"));
    assert.ok(a?.removedSymbols.some((s) => s.name === "gone"));
    assert.deepEqual(a?.modifiedSymbols.map((s) => s.name), ["changeMe"]);
    assert.deepEqual(a?.keptSymbols.map((s) => s.name), ["keep"]);
    assert.ok(a?.affectedDependents.some((d) => d.file === "src/consumer.ts"));
    const moved = value.files.find((f) => f.path === "src/moved.ts");
    assert.equal(moved?.fileChange, "renamed");
    assert.equal(moved?.previousPath, "src/orig.ts");
    assert.equal(moved?.mode, "structural");
    assert.deepEqual(value.candidateTests, ["src/a.test.ts"]);
    assert.ok(value.summary.structuralFiles >= 3);
    assert.ok(!JSON.stringify(value).includes("semantic-equivalence"));
    const rendered = renderChangeContext(value, { maxBytes: 4096 });
    assert.ok(rendered.includes("textual diff remains authoritative") || rendered.toLowerCase().includes("authoritative"));
    assert.ok(rendered.toLowerCase().includes("never claimed") || rendered.includes("no behaviour equivalence"));
    assert.ok(rendered.includes("candidate"));
  });

  test("honest textual fallback where facts/tier absent; never claims symbol identity", () => {
    const value = compareStructuralChanges(changed, {});
    assert.ok(value.files.every((f) => f.mode === "textual-fallback"));
    assert.ok(value.files.every((f) => f.addedSymbols.length === 0 && f.removedSymbols.length === 0));
    assert.ok(value.limits.some((l) => l.includes("textual-fallback")));
    assert.equal(value.summary.textualFallbackFiles, changed.length);
    const docs = compareStructuralChanges(changed, { facts: provider() }).files.find((f) => f.path === "docs/note.md");
    assert.equal(docs?.mode, "textual-fallback");
  });

  test("caps bound symbols/dependents/files with named limits; empty change is honest no-change", () => {
    const value = compareStructuralChanges(changed, { facts: provider(), maxSymbolsPerFile: 1, maxFiles: 2 });
    assert.equal(value.files.length, 2);
    assert.ok(value.limits.some((l) => l.startsWith("max-files")));
    const a = value.files.find((f) => f.path === "src/a.ts");
    assert.ok((a?.addedSymbols.length ?? 99) <= 1);
    assert.ok(value.limits.some((l) => l.startsWith("max-symbols-per-file")));
    const empty = compareStructuralChanges([], {});
    assert.equal(empty.summary.totalFiles, 0);
    assert.equal(empty.status, "no-changes");
  });

  test("dependent provider failure degrades to a named limit, not a crash or fabricated impact", () => {
    const p = provider();
    const value = compareStructuralChanges(changed, {
      facts: { ...p, dependentsOf: () => { throw new Error("cie unavailable"); } },
    });
    assert.ok(value.limits.some((l) => l.includes("dependents-unavailable")));
    assert.deepEqual(value.candidateTests, []);
  });
});

describe("change context provider (injected git diff)", () => {
  function diffProvider(outcome: ProjectContextOutcome<DiffSummaryValue>) {
    return {
      async diffSummary(): Promise<ProjectContextOutcome<DiffSummaryValue>> { return outcome; },
      async recentCommits() { throw new Error("unused"); },
      async blame() { throw new Error("unused"); },
      async coChange() { throw new Error("unused"); },
      async discoverProjectRules() { throw new Error("unused"); },
    } as never;
  }

  test("compares refs through diffSummary and enriches with facts; unsafe refs rejected before git", async () => {
    const tree = makeTempTree();
    try {
      const ctx = contextFor(tree.root);
      const ok: ProjectContextOutcome<DiffSummaryValue> = { status: "ok", value: { files: changed, patchTruncated: false } };
      const provider2 = createChangeContextProvider({ diffProvider: diffProvider(ok), facts: provider() });
      const out = await provider2.compare(ctx, { fromRef: "main", toRef: "HEAD" });
      // Some fixture files have no CIE facts, so the honest outcome is partial (textual-fallback limits named).
      assert.equal(out.status, "partial");
      if (out.status !== "partial") return;
      assert.ok(out.value.files.some((f) => f.mode === "structural"));
      assert.equal(out.value.baseLabel, "main");
      assert.equal(out.value.headLabel, "HEAD");

      const bad = await provider2.compare(ctx, { fromRef: "--upload-pack=touch x", toRef: "HEAD" });
      assert.equal(bad.status, "invalid");
    } finally {
      tree.cleanup();
    }
  });

  test("missing ref maps to invalid-ref (not empty diff); not-a-repo passes through", async () => {
    const tree = makeTempTree();
    try {
      const ctx = contextFor(tree.root);
      const missing: ProjectContextOutcome<DiffSummaryValue> = {
        status: "command-failure", detail: "fatal: ambiguous argument 'nope': unknown revision or path not in the working tree.", exitCode: 128, stderr: "",
      };
      const p1 = createChangeContextProvider({ diffProvider: diffProvider(missing) });
      const out1 = await p1.compare(ctx, { fromRef: "nope", toRef: "HEAD" });
      assert.equal(out1.status, "invalid-ref");
      const notRepo: ProjectContextOutcome<DiffSummaryValue> = { status: "not-a-git-repo", detail: "fatal: not a git repository" };
      const out2 = await createChangeContextProvider({ diffProvider: diffProvider(notRepo) }).compare(ctx, {});
      assert.equal(out2.status, "not-a-git-repo");
    } finally {
      tree.cleanup();
    }
  });

  test("stale base (resolved ref differs from expected) is labelled partial, never fresh", async () => {
    const tree = makeTempTree();
    try {
      const ctx = contextFor(tree.root);
      const ok: ProjectContextOutcome<DiffSummaryValue> = { status: "ok", value: { files: changed.slice(0, 1), patchTruncated: false } };
      const p = createChangeContextProvider({
        diffProvider: diffProvider(ok),
        facts: provider(),
        resolveRef: async () => "f".repeat(40),
      });
      const out = await p.compare(ctx, { fromRef: "main", toRef: "HEAD", expectedFromHash: "a".repeat(40) });
      assert.equal(out.status, "partial");
      if (out.status !== "partial") return;
      assert.ok(out.limits.some((l) => l.startsWith("stale-base-ref")));
    } finally {
      tree.cleanup();
    }
  });

  test("real temp git repo: structural diff through scripted runner shapes", async () => {
    // Uses the real exec runner against a temp repo to prove argv plumbing end-to-end.
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { createCommandRunner } = await import("../../../../lib/providers/exec.ts");
    const run = promisify(execFile);
    const tree = makeTempTree();
    try {
      await run("git", ["init", "-q"], { cwd: tree.root });
      await run("git", ["config", "user.email", "t@example.com"], { cwd: tree.root });
      await run("git", ["config", "user.name", "T"], { cwd: tree.root });
      tree.write("src/a.ts", "export function keep() {}\nexport function gone() {}\n");
      await run("git", ["add", "-A"], { cwd: tree.root });
      await run("git", ["commit", "-qm", "base"], { cwd: tree.root });
      tree.write("src/a.ts", "export function keep() {}\nexport function fresh() {}\n");
      const { createProjectContextProvider } = await import("../../../../lib/intelligence/context/project.ts");
      const runner = createCommandRunner();
      const p = createChangeContextProvider({
        diffProvider: createProjectContextProvider(runner as never),
        facts: { tierForPath: () => "verified-syntax" as const, beforeByPath: new Map([["src/a.ts", facts("src/a.ts", [{ name: "keep", kind: "function" }, { name: "gone", kind: "function" }])]]), afterByPath: new Map([["src/a.ts", facts("src/a.ts", [{ name: "keep", kind: "function" }, { name: "fresh", kind: "function" }])]]) },
      });
      const out = await p.compare(contextFor(tree.root), {});
      assert.ok(out.status === "ok" || out.status === "partial", `unexpected ${out.status}`);
      if (out.status !== "ok" && out.status !== "partial") return;
      const a = out.value.files.find((f) => f.path === "src/a.ts");
      assert.equal(a?.mode, "structural");
      assert.deepEqual(a?.addedSymbols.map((s) => s.name), ["fresh"]);
      assert.ok(a?.removedSymbols.some((s) => s.name === "gone"));
    } finally {
      tree.cleanup();
    }
  });
});

// keep support imports exercised (argv capture pattern available to callers)
void scriptedRunner;
void commandResult;
void (null as unknown as CommandResult);
