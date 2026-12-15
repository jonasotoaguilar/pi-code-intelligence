import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createBashToolDefinition,
  createEditToolDefinition,
  createGrepToolDefinition,
  createReadToolDefinition,
} from "@earendil-works/pi-coding-agent";

import { BASH_DESCRIPTION_LINE } from "../../../contracts/tools.ts";
import { createBashReplacementTool } from "../../../lib/pi/tools/bash.ts";
import { createEditReplacementTool } from "../../../lib/pi/tools/edit.ts";
import { createGrepReplacementTool } from "../../../lib/pi/tools/grep.ts";
import { createReadReplacementTool } from "../../../lib/pi/tools/read.ts";

/**
 * The standing cost of the replacement surface (S17, run 13): every request pays for the declared
 * description, the input schema and the prompt metadata whether or not the model calls the tool.
 * The budget is declared-plus-prompt bytes over the host's own four definitions, including the
 * loadout line that reaches `bash` while the arm is on.
 */

interface Surface {
  readonly description?: string;
  readonly parameters?: unknown;
  readonly promptSnippet?: string;
  readonly promptGuidelines?: readonly string[];
}

function bytesOf(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function payloadBytes(surface: Surface): number {
  return (
    bytesOf(surface.description ?? "") +
    bytesOf(JSON.stringify(surface.parameters ?? {})) +
    bytesOf(surface.promptSnippet ?? "") +
    bytesOf((surface.promptGuidelines ?? []).join("\n"))
  );
}

describe("the declared-plus-prompt payload budget", () => {
  test("the four replaced tools stay within 800 bytes over the native definitions", () => {
    const cwd = process.cwd();
    const native: Record<string, Surface> = {
      read: createReadToolDefinition(cwd) as unknown as Surface,
      grep: createGrepToolDefinition(cwd) as unknown as Surface,
      edit: createEditToolDefinition(cwd) as unknown as Surface,
      bash: createBashToolDefinition(cwd) as unknown as Surface,
    };
    const replacement: Record<string, Surface> = {
      read: createReadReplacementTool({
        resolveWorkspace: async (root) => ({ status: "resolved", workspace: { id: "ws", root } }),
      }) as unknown as Surface,
      grep: createGrepReplacementTool({
        resolveWorkspace: async (root) => ({ status: "resolved", workspace: { id: "ws", root } }),
      }) as unknown as Surface,
      edit: createEditReplacementTool({}) as unknown as Surface,
      bash: createBashReplacementTool({ shellSettings: () => ({}) }) as unknown as Surface,
    };

    const deltas: Record<string, number> = {};
    let total = 0;
    for (const name of ["read", "grep", "edit", "bash"] as const) {
      const ours = replacement[name] as Surface;
      const theirs = native[name] as Surface;
      // The loadout seam appends the bash line while the augmentation arm is on.
      const loadout = name === "bash" ? bytesOf(` ${BASH_DESCRIPTION_LINE}`) : 0;
      const delta = payloadBytes(ours) + loadout - payloadBytes(theirs);
      deltas[name] = delta;
      total += delta;
    }

    assert.ok(
      total <= 800,
      `declared-plus-prompt delta is ${String(total)} bytes, over the 800-byte budget: ${JSON.stringify(deltas)}`,
    );
  });
});
