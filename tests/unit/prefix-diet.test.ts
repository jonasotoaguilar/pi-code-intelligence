import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createBashToolDefinition,
  createEditToolDefinition,
  createGrepToolDefinition,
  createReadToolDefinition,
} from "@earendil-works/pi-coding-agent";

import { BASH_DESCRIPTION_LINE } from "../../contracts/tools.ts";
import { createBashReplacementTool } from "../../lib/pi/tools/bash.ts";
import { createEditReplacementTool } from "../../lib/pi/tools/edit.ts";
import { createGrepReplacementTool } from "../../lib/pi/tools/grep.ts";
import { createReadReplacementTool } from "../../lib/pi/tools/read.ts";
import { createRewriteTool } from "../../lib/pi/tools/rewrite-tool.ts";
import { createSearchTool } from "../../lib/pi/tools/search.ts";

/**
 * Prefix diet (bench-v3 screening, E16/S21/S27/S32/S33): the plugin's own added bytes over the
 * native surface (four replacement deltas incl. the bash loadout line, plus the full payload of
 * the plugin-only search/rewrite tools) stay at or below the pre-diet total minus one third.
 * Baseline measured 2026-12-26 before the diet: added = 7846 bytes, so the cap is 5230.
 * Semantic contracts are asserted here, not byte identity: routing phrases, the edit item
 * forms, the read selectors, and the rewrite one-form rule must survive the trim.
 */

function bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}
function payload(surface: {
  readonly description?: string;
  readonly parameters?: unknown;
  readonly promptSnippet?: string;
  readonly promptGuidelines?: readonly string[];
}): number {
  return (
    bytes(surface.description ?? "") +
    bytes(JSON.stringify(surface.parameters ?? {})) +
    bytes(surface.promptSnippet ?? "") +
    bytes((surface.promptGuidelines ?? []).join("\n"))
  );
}
const unresolved = async (root: string) => ({
  status: "unresolved" as const,
  reason: "cwd-unresolvable" as const,
  detail: `${root} is not a workspace`,
});

function surfaces() {
  const cwd = process.cwd();
  return {
    read: createReadReplacementTool({ resolveWorkspace: unresolved }) as never,
    grep: createGrepReplacementTool({ resolveWorkspace: unresolved }) as never,
    edit: createEditReplacementTool({}) as never,
    bash: createBashReplacementTool({ shellSettings: () => ({}) }) as never,
    search: createSearchTool({ resolveWorkspace: unresolved }) as never,
    rewrite: createRewriteTool({ activeWorkspace: async () => undefined }).definition as never,
    nativeRead: createReadToolDefinition(cwd) as never,
    nativeGrep: createGrepToolDefinition(cwd) as never,
    nativeEdit: createEditToolDefinition(cwd) as never,
    nativeBash: createBashToolDefinition(cwd) as never,
  };
}

describe("prefix diet: added bytes cut by at least a third, contracts kept", () => {
  test("total plugin-added payload is at most 5230 bytes (baseline 7846)", () => {
    const s = surfaces();
    const added =
      payload(s.read) - payload(s.nativeRead) +
      (payload(s.grep) - payload(s.nativeGrep)) +
      (payload(s.edit) - payload(s.nativeEdit)) +
      (payload(s.bash) - payload(s.nativeBash) + bytes(` ${BASH_DESCRIPTION_LINE}`)) +
      payload(s.search) +
      payload(s.rewrite);
    assert.ok(added <= 5230, `added ${added} bytes, over the one-third cut cap 5230 (baseline 7846)`);
  });

  test("schema property names are unchanged for every tool", () => {
    const s = surfaces() as Record<string, { readonly parameters?: { readonly properties?: Record<string, unknown> } }>;
    const names = (key: string) => Object.keys(s[key]?.parameters?.properties ?? {}).sort();
    assert.deepEqual(names("read"), ["path", "reads"]);
    assert.deepEqual(names("edit"), ["edits", "path"]);
    assert.deepEqual(names("search"), ["context", "exclude", "ignoreCase", "include", "limit", "offset", "output_mode", "query", "regex", "scope", "workdir"]);
    assert.deepEqual(names("rewrite"), ["newText", "oldText", "pattern", "planRef", "replacement", "scope"]);
  });

  test("search keeps its routing contract in fewer bytes", () => {
    const s = surfaces() as unknown as { search: { description: string; promptGuidelines?: string[] } };
    const text = `${s.search.description}\n${(s.search.promptGuidelines ?? []).join("\n")}`;
    for (const phrase of [
      "start from the task",
      "who calls X, which tests cover X, what breaks if I change X",
      "direct edges only",
      "Bash stays for builds/tests/git/scripts/running",
      "ONE scoped/combined search",
      "re-export origin",
      "Tests are static candidates, not proof of coverage.",
      "read outline:true or ranges for missing bodies",
      "not proof of absence",
      "never re-grep",
    ]) {
      assert.ok(text.includes(phrase), `search keeps: ${phrase}`);
    }
    assert.ok(bytes(s.search.description) <= 1012, `search description shrank: ${bytes(s.search.description)}`);
  });

  test("edit keeps the three item forms and the rewrite boundary", () => {
    const s = surfaces() as unknown as {
      edit: { description: string; promptGuidelines?: string[]; parameters: unknown };
    };
    const text = `${s.edit.description}\n${(s.edit.promptGuidelines ?? []).join("\n")}\n${JSON.stringify(s.edit.parameters)}`;
    for (const phrase of ["oldText", "newText", "replace_all", "range", "symbol", "rewrite"]) {
      assert.ok(text.includes(phrase), `edit keeps: ${phrase}`);
    }
  });

  test("read keeps selectors and the multi-file rule; rewrite keeps the one-form rule", () => {
    const s = surfaces() as unknown as {
      read: { promptSnippet?: string; promptGuidelines?: string[] };
      rewrite: { description: string };
    };
    const readText = `${s.read.promptSnippet ?? ""}\n${(s.read.promptGuidelines ?? []).join("\n")}`;
    for (const phrase of ["outline", "symbol", "section", "key", "never cross-file `reads[]`"]) {
      assert.ok(readText.includes(phrase), `read keeps: ${phrase}`);
    }
    assert.ok(s.rewrite.description.includes("{planRef}"), "rewrite keeps planRef apply form");
    assert.ok(s.rewrite.description.includes("edit("), "rewrite keeps the edit boundary");
  });
});
