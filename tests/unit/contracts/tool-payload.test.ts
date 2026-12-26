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
 * 1,491 bytes. T2 then added only concrete call-form examples to the same owned guidelines
 * (read +257 range/batch/selector/outline, edit +130 forms and stale retry, bash +47 workdir
 * call): read 663 + grep 54 + edit 765 + bash 443 = 1,925 bytes, under the raised 1,950-byte
 * budget. The per-tool deltas stay exact-pinned, so any further byte fails here first.
 *
 * The range form (edit-range-targeting T1) added `range`/`newText` to `edit` (+428: the two
 * schema properties and the description sentence naming them): edit 1193, total 2353.
 *
 * The symbol form (edit-range-targeting T2) added the `symbol` schema property and one
 * description sentence naming it to `edit` (+182): edit 1375, total 2535, budget raised to 2600.
 *
 * The single base-surface cleanup (base-surface-guidance T1) added the positive
 * write/edit sentence and the explicit `read` stale-retry wording to the `edit` guideline
 * (+87 +14 = +101: edit 1476) and named `read`, `search` and `edit` in the owned `bash`
 * purpose clause (+17: bash 460): read 663 + grep 54 + edit 1476 + bash 460 = 2653 bytes,
 * so the total budget is raised minimally from 2600 to 2700 for this named addition.
 *
 * The explicit outline (read-outline-selector T1) added the `outline` boolean schema
 * property (+118: its 107-byte JSON schema plus the key and comma), named `outline` in the
 * snippet (+11), rewrote the second guideline around the outline-then-ranges workflow
 * (+95 net), and after verifier fixes changed the guideline wording again (+30 net; joined
 * guidelines 504 of 512): read 917. read 917 + grep 54 + edit 1476 + bash 460 = 2907 bytes,
 * so the total budget is raised minimally from 2700 to 2910 for this named addition.
 *
 * Tool-adoption ergonomics added explicit read triggers/parameter descriptions (+227: read
 * 1144) and edit replace_all placement/bridge wording, then the payload-diet cycle trimmed the
 * edit description (-126: edit 1538).
 * read 1144 + grep 54 + edit 1538 + bash 460 = 3196; budget lowered to 3210.
 *
 * The unified edit contract (S12) replaced the top-level form soup (`files`, top-level
 * `replace_all`/`range`/`symbol`/`newText`) with required `path` + flat typed `edits[]` items
 * and shorter guidance: edit delta 1538 -> 1166 (ours 2616 vs native 1450).
 * read 1144 + grep 54 + edit 1166 + bash 460 = 2824; budget lowered to 2840. Removing unsupported symbol interior from the schema/description lowers edit to 1152.
 *
 * The single-file read contract (S13) removed the duplicated top-level
 * `offset`/`limit`/`section`/`key`/`symbol`/`outline` properties: the exposed schema is
 * required `path` plus optional `reads` (1-10 same-file operations), with legacy top-level
 * forms normalized in `prepareArguments`. read delta 1144 -> 871.
 * read 871 + grep 54 + edit 1152 + bash 460 = 2537; budget lowered to 2553.
 *
 * Prompt-surface trim (S2/S3): edit description append shortened (-204: 948), read `reads` param
 * description shrunk (-152) with guideline multi-file guidance (+62 net, tail-footer sentence removed:
 * 781), bash guideline purpose duplication removed (-25: 435).
 * read 781 + grep 54 + edit 948 + bash 435 = 2218; budget lowered to 2234.
 *
 * Prefix diet (bench-v3 screening E16/S21, measured 2026-12-26): semantic-preserving rewrites of
 * the same surfaces only — read `reads` description, snippet and guideline connective prose (-124: 657),
 * edit guideline and per-property schema descriptions dropped/shortened, item-form sentence kept
 * (-748: 200), bash `workdir` description (-60: 375 incl. loadout). No schema property, handler,
 * or contract sentence other than measured wording changed.
 * read 657 + grep 54 + edit 200 + bash 375 = 1286; budget lowered to 1303.
 *
 * Semantic restorations (S21/S28): read guideline filler trimmed (-6: 651); search description
 * honesty sentence and outline-or-ranges bridge restored with filler trims in the same
 * descriptions, keeping the prefix-diet total within its 5230-byte cap.
 * read 651 + grep 54 + edit 200 + bash 375 = 1280 (budget 1303 unchanged).
 */
const TOTAL_BUDGET_BYTES = 1303;
const EXPECTED_TOTAL_BYTES = 1280;
const EXPECTED_BASH_LOADOUT_BYTES = 54;
const EXPECTED_DELTAS = { read: 651, grep: 54, edit: 200, bash: 375 } as const;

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
    assert.equal(total, EXPECTED_TOTAL_BYTES, "651 + 54 + 200 + 375 = 1280");
    assert.ok(
      total <= TOTAL_BUDGET_BYTES,
      `declared-plus-prompt delta is ${String(total)} bytes, over the ${String(TOTAL_BUDGET_BYTES)}-byte budget: ${JSON.stringify(deltas)}`,
    );
  });
});
