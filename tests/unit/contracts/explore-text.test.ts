import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  EXPLORE_TOOL_DESCRIPTION,
  EXPLORE_TOOL_DESCRIPTION_WITH_CONTENT,
  ExploreInputSchema,
  ExploreInputWithContentSchema,
} from "../../../contracts/tools.ts";
import { EXPLORE_PROMPT_GUIDELINES, EXPLORE_PROMPT_SNIPPET } from "../../../lib/pi/tools/explore.ts";

/**
 * The explore model-facing text: the contract quotes the shipped bytes, the schema carries a
 * description for every parameter, and the text stays inside the budget the contract states.
 */

const CONTRACT = readFileSync(new URL("../../../contracts/TOOL_CONTRACTS.md", import.meta.url), "utf8");

function exploreSection(): string {
  const start = CONTRACT.indexOf("### explore\n");
  const end = CONTRACT.indexOf("### read\n");
  assert.ok(start !== -1 && end > start, "the contract carries the explore section");
  return CONTRACT.slice(start, end);
}

const EXAMPLE_CALL = 'explore({query:"who calls refreshSession"})';
const EXAMPLE_RESULT = "Caller: src/middleware.ts:3-5 — requireSession → refreshSession";

describe("the explore text contract", () => {
  test("quotes the shipped description, snippet, guidelines and worked example verbatim", () => {
    const section = exploreSection();
    assert.ok(section.includes(EXPLORE_TOOL_DESCRIPTION), "the contract quotes the shipped description");
    assert.ok(section.includes(EXPLORE_PROMPT_SNIPPET), "the contract quotes the shipped snippet");
    for (const guideline of EXPLORE_PROMPT_GUIDELINES) {
      assert.ok(section.includes(guideline), `the contract quotes the guideline: ${guideline}`);
    }
    assert.ok(section.includes(EXAMPLE_CALL), "the contract carries the worked call");
    assert.ok(section.includes(EXAMPLE_RESULT), "the contract carries the sample result line");
    assert.match(section, /worked example/i, "the contract notes the example");
    assert.match(EXPLORE_TOOL_DESCRIPTION, /Example:/, "the description carries exactly one worked example");
    assert.equal(EXPLORE_TOOL_DESCRIPTION.split("Example:").length - 1, 1, "one worked example, not a list");
  });

  test("states the byte budget the suite enforces", () => {
    const section = exploreSection();
    for (const budget of ["1600", "160", "512", "2400"]) {
      assert.ok(section.includes(budget), `the contract states the ${budget}-byte budget`);
    }
  });

  test("every published parameter carries a non-empty description, including the gated selector", () => {
    for (const schema of [ExploreInputSchema, ExploreInputWithContentSchema]) {
      const properties = (JSON.parse(JSON.stringify(schema)) as {
        properties: Record<string, { description?: string }>;
      }).properties;
      for (const [name, property] of Object.entries(properties)) {
        assert.equal(typeof property.description, "string", `${name} carries a description`);
        assert.ok((property.description ?? "").trim().length > 0, `${name} description is non-empty`);
      }
    }
  });

  test("the gated selector and description stay inside the same byte budget", () => {
    const bytes = (text: string): number => Buffer.byteLength(text, "utf8");
    const properties = (JSON.parse(JSON.stringify(ExploreInputWithContentSchema)) as {
      properties: Record<string, { description?: string }>;
    }).properties;
    const parameterDescriptions = Object.values(properties).map((property) => property.description ?? "");
    assert.ok(bytes(parameterDescriptions.join("\n")) <= 512, "gated parameter descriptions fit");
    assert.ok(
      bytes(EXPLORE_TOOL_DESCRIPTION_WITH_CONTENT) <= 1600,
      `gated description is ${String(bytes(EXPLORE_TOOL_DESCRIPTION_WITH_CONTENT))} bytes`,
    );
  });
});
