import assert from "node:assert/strict";
import { test } from "node:test";

import {
  composePromptSections,
  formatPromptDiagnostics,
  buildPromptDiagnostics,
  MAX_PROMPT_SECTION_BYTES,
  PROMPT_SECTION_ID,
  type ComposeInput,
} from "../../../lib/policy/compose.ts";

const capabilities = {
  features: { explore: true, recall: true, prefetch: true, outputShaping: true, knowledgeRetrieval: true },
  tools: ["read", "grep", "bash", "edit", "write", "explore", "recall"],
};

function loaded(text: string): { status: "loaded"; text: string } {
  return { status: "loaded", text };
}

function input(overrides: Partial<ComposeInput> = {}): ComposeInput {
  return {
    sections: {
      global: loaded("Use explore and recall. Reuse current evidence."),
      role: loaded("Investigate flows. Treat static impact as a lead."),
      model: loaded("Read execution status separately. Use recall references."),
    },
    capabilities,
    ...overrides,
  };
}

test("sections are appended in the fixed global, role, model order", () => {
  const composition = composePromptSections(input());
  assert.equal(
    composition.content,
    [
      "Use explore and recall. Reuse current evidence.",
      "Investigate flows. Treat static impact as a lead.",
      "Read execution status separately. Use recall references.",
    ].join("\n\n"),
  );
  assert.equal(composition.applied, true);
  assert.deepEqual(
    composition.sections.map((section) => [section.name, section.status]),
    [
      ["global", "applied"],
      ["role", "applied"],
      ["model", "applied"],
    ],
  );
});

test("the same inputs produce byte-identical content across calls", () => {
  const first = composePromptSections(input());
  const second = composePromptSections(input());
  assert.equal(first.content, second.content);
  assert.deepEqual(first.sections, second.sections);
  assert.equal(first.totalBytes, second.totalBytes);
});

test("a clause naming a disabled feature or inactive tool is omitted", () => {
  const composition = composePromptSections(
    input({
      sections: {
        global: loaded("Use explore and recall. Reuse current evidence."),
        role: loaded("Investigate flows. Treat static impact as a lead."),
        model: loaded("Read execution status separately. Use recall references."),
      },
      capabilities: { features: { explore: true, recall: false }, tools: ["explore"] },
    }),
  );
  assert.equal(
    composition.content,
    "Reuse current evidence.\n\nInvestigate flows. Treat static impact as a lead.\n\nRead execution status separately.",
  );
  assert.equal(composition.sections[0]?.omittedClauses, 1);
});

test("a sentence naming an inactive tool is omitted without rewriting the kept sentences", () => {
  const composition = composePromptSections(
    input({
      sections: {
        global: loaded("Use grep and bash. Reuse current evidence."),
      },
      capabilities: { features: {}, tools: ["grep"] },
    }),
  );
  assert.equal(composition.content, "Reuse current evidence.");
  assert.equal(composition.sections[1]?.status, "omitted");
});

test("flag-disabled sections are omitted and reported without content", () => {
  const composition = composePromptSections(
    input({
      sections: {
        global: { status: "skipped", reason: "prompts.globalGuidelines is off" },
        role: { status: "skipped", reason: "prompts.roleGuidelines is off" },
        model: loaded("Read execution status separately."),
      },
    }),
  );
  assert.equal(composition.content, "Read execution status separately.");
  assert.deepEqual(
    composition.sections.map((section) => [section.name, section.status, section.reason]),
    [
      ["global", "omitted", "prompts.globalGuidelines is off"],
      ["role", "omitted", "prompts.roleGuidelines is off"],
      ["model", "applied", undefined],
    ],
  );
});

test("with every section off nothing is applied", () => {
  const composition = composePromptSections(
    input({
      sections: {
        global: { status: "skipped", reason: "prompts.globalGuidelines is off" },
        role: { status: "skipped", reason: "prompts.roleGuidelines is off" },
        model: { status: "skipped", reason: "universal profile adds no model section" },
      },
    }),
  );
  assert.equal(composition.content, "");
  assert.equal(composition.applied, false);
  assert.equal(composition.totalBytes, 0);
});

test("a missing or unreadable section is omitted, reported and never fails composition", () => {
  const composition = composePromptSections(
    input({
      sections: {
        global: { status: "missing", reason: 'no asset for role "custom"' },
        role: loaded("Investigate flows."),
        model: { status: "unreadable", reason: "EACCES" },
      },
    }),
  );
  assert.equal(composition.content, "Investigate flows.");
  assert.equal(composition.sections[0]?.status, "omitted");
  assert.equal(composition.sections[0]?.reason, 'no asset for role "custom"');
  assert.equal(composition.sections[2]?.status, "omitted");
  assert.equal(composition.sections[2]?.reason, "EACCES");
});

test("a section over its byte bound is omitted rather than truncated", () => {
  const oversized = "a".repeat(MAX_PROMPT_SECTION_BYTES.model + 1);
  const composition = composePromptSections(
    input({
      sections: {
        global: loaded("Reuse current evidence."),
        role: loaded("Investigate flows."),
        model: loaded(oversized),
      },
    }),
  );
  assert.equal(composition.content, "Reuse current evidence.\n\nInvestigate flows.");
  const model = composition.sections[2];
  assert.equal(model?.status, "omitted");
  assert.equal(model?.bytes, oversized.length);
  assert.match(model?.reason ?? "", /exceeds the 2048-byte section bound/);
});

test("diagnostics report sizes, role, profile and reasons but never prompt text", () => {
  const composition = composePromptSections(input());
  const diagnostics = buildPromptDiagnostics({
    composition,
    changed: true,
    role: { role: "explorer", source: "routing", resolved: true, reason: 'routing entry for agent "explorer"' },
    modelProfile: { profile: "explicit", source: "routing", resolved: true, reason: 'routing entry for model "example/model-a"' },
  });
  assert.equal(diagnostics.sectionId, PROMPT_SECTION_ID);
  assert.equal(diagnostics.totalBytes, composition.totalBytes);

  const formatted = formatPromptDiagnostics(diagnostics);
  assert.match(formatted, /prompt composition: applied 3 sections \(/);
  assert.match(formatted, /section: pi_code_intelligence/);
  assert.match(formatted, /role: explorer \(routing\)/);
  assert.match(formatted, /model profile: explicit \(routing\)/);
  assert.match(formatted, /global: applied [0-9]+ bytes/);
  assert.doesNotMatch(formatted, /Reuse current evidence/);
  assert.doesNotMatch(formatted, /Investigate flows/);
});
