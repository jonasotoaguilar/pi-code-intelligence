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

/**
 * The documented budget arithmetic after the product-baseline additions (delivered-block reuse
 * guidance in `read`, `replace_all` in `edit`, owned bash purpose clause): read 406 + grep 54 +
 * edit 635 + bash 396 (including the 54-byte loadout line and joined 68-byte purpose clause) =
 * 1,491 bytes, under the 1,500-byte budget. The earlier surface measured 767 bytes (run 14)
 * before these guidance/capability lines.
 */
const TOTAL_BUDGET_BYTES = 1500;
const EXPECTED_TOTAL_BYTES = 1491;
const EXPECTED_BASH_LOADOUT_BYTES = 54;
const EXPECTED_DELTAS = { read: 406, grep: 54, edit: 635, bash: 396 } as const;

describe("the declared-plus-prompt payload budget", () => {
  test("the four replaced tools pin their per-tool deltas and stay within the total budget", () => {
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
      assert.ok(
        typeof ours.promptSnippet === "string" && ours.promptSnippet.trim().length > 0,
        `${name}: promptSnippet is non-empty`,
      );
      assert.ok(
        Array.isArray(ours.promptGuidelines) &&
          ours.promptGuidelines.some((guideline) => typeof guideline === "string" && guideline.trim().length > 0),
        `${name}: at least one promptGuideline is non-empty`,
      );
      // The loadout seam appends the bash line while the augmentation arm is on.
      const loadout = name === "bash" ? bytesOf(` ${BASH_DESCRIPTION_LINE}`) : 0;
      if (name === "bash") {
        assert.equal(loadout, EXPECTED_BASH_LOADOUT_BYTES, "the bash loadout line and its joining space");
      }
      const delta = payloadBytes(ours) + loadout - payloadBytes(theirs);
      deltas[name] = delta;
      total += delta;
    }

    assert.deepEqual(deltas, EXPECTED_DELTAS, "each tool's declared-plus-prompt delta is pinned");
    assert.equal(total, EXPECTED_TOTAL_BYTES, "406 + 54 + 635 + 396 = 1491");
    assert.ok(
      total <= TOTAL_BUDGET_BYTES,
      `declared-plus-prompt delta is ${String(total)} bytes, over the ${String(TOTAL_BUDGET_BYTES)}-byte budget: ${JSON.stringify(deltas)}`,
    );
  });
});
