/**
 * The model-free selection probe: prompts x tool-surface variants, deterministic, zero cost.
 *
 * The probe exists because the paid microbench could not answer its own question: I1 returned
 * zero cells, so nothing said whether a tool name, a description or a `promptGuidelines` bullet
 * moves the first tool choice ([S1](../odd/tasks/tool-surface.md), [S7]). This suite pins the
 * instrument, not a model:
 *
 * (b) every prompt x variant pair has a cell and reports the tool the surface steers toward, and
 *     the per-variant counts add up to the prompt count;
 * (c) a variant that changes nothing reproduces the baseline choice prompt by prompt, while a
 *     surface that does change the declarations changes at least one choice — otherwise the probe
 *     would report a number that cannot move and would measure nothing.
 *
 * No process, no provider, no credential: the declarations a capture produced are data here.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PROBE_PROMPTS,
  SURFACE_VARIANTS,
  buildProbeReport,
  formatProbeReport,
  selectFirstTool,
  type SurfaceCapture,
  type SurfaceDeclaration,
  type SurfaceVariantId,
} from "../../../../benchmarks/interface/surface.ts";
import { DESCRIPTION_REWRITES } from "../../../../benchmarks/interface/variants.ts";

/** The native declarations as a capture reports them, abbreviated but worded like the host's. */
const NATIVE: readonly SurfaceDeclaration[] = [
  {
    name: "read",
    description: "Read the contents of a file. Supports text files and images (jpg, png, gif, webp, bmp).",
    promptGuidelines: [],
  },
  {
    name: "grep",
    description:
      "Search file contents for a pattern. Returns matching lines with file paths and line numbers.",
    promptGuidelines: [],
  },
  {
    name: "find",
    description:
      "Search for files by glob pattern. Returns matching file paths relative to the search directory.",
    promptGuidelines: [],
  },
  {
    name: "ls",
    description: "List a directory's contents, one entry per line.",
    promptGuidelines: [],
  },
  {
    name: "bash",
    description: "Execute a bash command in the working directory and return its output.",
    promptGuidelines: [],
  },
  {
    name: "edit",
    description: "Edit a file by replacing an exact text anchor with new text.",
    promptGuidelines: [],
  },
  {
    name: "write",
    description: "Write content to a file, creating it when it does not exist.",
    promptGuidelines: [],
  },
];

const EXPLORE: SurfaceDeclaration = {
  name: "explore",
  description:
    "Answer structural questions a pattern cannot express: who calls a symbol, what a change affects, how a request flows, and the complete set of matches.",
  promptGuidelines: [
    "Use `explore` for callers of a symbol and for the files a change affects; use grep for a pattern you can already write.",
    "Use `explore` for how a request flows across modules and for a complete set, not a first page.",
    "`explore` takes no text pattern: for a literal or a regex, grep is the tool.",
  ],
};

function capture(variantId: SurfaceVariantId, declarations: readonly SurfaceDeclaration[]): SurfaceCapture {
  return { variantId, declarations, systemPrompt: "", hostVersion: "test" };
}

const CAPTURES: readonly SurfaceCapture[] = [
  capture("P0", NATIVE),
  capture("P1", NATIVE.map((tool) => ({ ...tool, description: DESCRIPTION_REWRITES[tool.name] ?? tool.description }))),
  capture("P2", [...NATIVE, EXPLORE]),
];

test("(b) every prompt x variant pair reports the tool the surface steers toward", () => {
  const report = buildProbeReport(PROBE_PROMPTS, CAPTURES);

  assert.equal(report.prompts.length, PROBE_PROMPTS.length);
  assert.ok(report.prompts.length >= 8, "the probe runs a real prompt set, not a handful");
  assert.equal(report.variants.length, CAPTURES.length);
  assert.equal(report.cells.length, PROBE_PROMPTS.length * CAPTURES.length);

  for (const prompt of PROBE_PROMPTS) {
    for (const variant of CAPTURES) {
      const cells = report.cells.filter(
        (cell) => cell.promptId === prompt.id && cell.variantId === variant.variantId,
      );
      assert.equal(cells.length, 1, `${prompt.id}/${variant.variantId} has exactly one cell`);
      const cell = cells[0];
      assert.ok(cell !== undefined);
      assert.ok(
        variant.declarations.some((tool) => tool.name === cell.tool),
        `${prompt.id}/${variant.variantId}: ${cell.tool} is a declared tool`,
      );
      assert.ok(cell.scores.length === variant.declarations.length, "every declaration is scored");
    }
  }

  for (const variant of CAPTURES) {
    const counts = report.counts[variant.variantId];
    assert.ok(counts !== undefined, `${variant.variantId} reports its counts`);
    const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
    assert.equal(total, PROBE_PROMPTS.length, `${variant.variantId}: one first choice per prompt`);
  }

  const lines = formatProbeReport(report).join("\n");
  for (const variant of SURFACE_VARIANTS) {
    assert.match(lines, new RegExp(`${variant.id} ${variant.title}: `), "each variant gets a summary line");
  }
  assert.match(lines, /first tool per prompt/);
});

test("(c) a variant that changes nothing reproduces the baseline choice prompt by prompt", () => {
  const baseline = buildProbeReport(PROBE_PROMPTS, [capture("P0", NATIVE)]);
  const unchanged = buildProbeReport(
    PROBE_PROMPTS,
    [capture("P0", NATIVE), capture("P1", NATIVE)],
  );

  for (const prompt of PROBE_PROMPTS) {
    const before = baseline.cells.find((cell) => cell.promptId === prompt.id);
    const after = unchanged.cells.find((cell) => cell.promptId === prompt.id && cell.variantId === "P1");
    assert.ok(before !== undefined && after !== undefined);
    assert.equal(after.tool, before.tool, `${prompt.id}: an unchanged surface keeps the baseline choice`);
    assert.deepEqual(after.scores, before.scores, `${prompt.id}: the scores match too`);
  }
});

test("(c) a surface that does change the declarations moves at least one choice", () => {
  const report = buildProbeReport(PROBE_PROMPTS, CAPTURES);
  const shifted = PROBE_PROMPTS.filter((prompt) => {
    const native = report.cells.find((cell) => cell.promptId === prompt.id && cell.variantId === "P0");
    const described = report.cells.find((cell) => cell.promptId === prompt.id && cell.variantId === "P1");
    const explored = report.cells.find((cell) => cell.promptId === prompt.id && cell.variantId === "P2");
    return native?.tool !== described?.tool || native?.tool !== explored?.tool;
  });
  assert.ok(shifted.length > 0, "the probe can report a difference, so a zero difference means something");
});

test("the probe is deterministic: the same captures produce the same report", () => {
  const first = buildProbeReport(PROBE_PROMPTS, CAPTURES);
  const second = buildProbeReport(PROBE_PROMPTS, CAPTURES);
  assert.deepEqual(second, first);
  assert.deepEqual(selectFirstTool(PROBE_PROMPTS[0]?.text ?? "", NATIVE), selectFirstTool(PROBE_PROMPTS[0]?.text ?? "", NATIVE));
});

test("the fixed prompt set is real corpus text and leaves the holdouts out", () => {
  assert.ok(PROBE_PROMPTS.length > 0);
  for (const prompt of PROBE_PROMPTS) {
    assert.equal(prompt.id.startsWith("holdout-"), false, `${prompt.id} is not held out`);
    assert.ok(prompt.text.length > 100, `${prompt.id} carries a real prompt`);
    assert.equal(prompt.text.includes("Work only inside it"), true);
  }
});
