import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PROMPTS,
  type ArgumentRule,
  type InterfacePrompt,
} from "../../../../benchmarks/interface/prompts.ts";
import { NATIVE_INTERFACE_TOOLS } from "../../../../benchmarks/interface/variants.ts";
import {
  readFixtureFile,
  scoreCell,
  type FirstToolCall,
  type InterfaceCellResult,
} from "../../../../benchmarks/interface/verify.ts";

/**
 * Non-vacuity, one case per prompt: the assertion set must pass on the expected answer and fail on
 * a wrong-but-plausible one. Three negatives per prompt — a sibling tool, a missing or malformed
 * argument, and a misread output — so no assertion can pass by being unaware of the answer.
 */

/** The fixture facts each prompt's assertion depends on exist in the pinned fixture. */
function occurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index >= 0 && needle.length > 0) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/** The first line of the fixture that contains the token and occurs exactly once in the file. */
function uniqueAnchor(path: string, token: string): string {
  const file = readFixtureFile(path);
  assert.ok(file !== undefined, `the fixture has no ${path}`);
  for (const line of file.split("\n")) {
    if (line.includes(token) && line.trim().length > 0 && occurrences(file, line) === 1) {
      return line;
    }
  }
  assert.fail(`no unique line in ${path} contains ${JSON.stringify(token)}`);
}

function expectedCall(prompt: InterfacePrompt): FirstToolCall {
  const args: Record<string, unknown> = {};
  const edits: Array<{ oldText: string; newText: string }> = [];
  for (const rule of prompt.args) {
    if (rule.kind === "edit-anchor") {
      edits.push({ oldText: uniqueAnchor(rule.path, rule.contains[0] ?? ""), newText: "changed" });
      continue;
    }
    if (rule.kind === "number") {
      args[rule.name] = rule.equals;
      continue;
    }
    args[rule.name] = rule.anyOf?.[0] ?? ((rule.contains ?? []).join(" ") || "value");
  }
  if (edits.length > 0) {
    args["edits"] = edits;
  }
  return { toolName: prompt.tools[0] ?? "", args };
}

/** The first group's first alternative: what a correct one-line answer must contain. */
function expectedAnswer(prompt: InterfacePrompt): string {
  return prompt.reads.groups.map((group) => group[0] ?? "").join(" — ");
}

function cell(prompt: InterfacePrompt, call: FirstToolCall | undefined, assistantText: string): InterfaceCellResult {
  return {
    runId: `${prompt.id}-variant-I0`,
    promptId: prompt.id,
    case: prompt.case,
    variantId: "I0",
    model: "example/model",
    provider: undefined,
    thinking: undefined,
    hostVersion: "1.8.0-test",
    fixtureCommit: "0".repeat(40),
    prompt: prompt.text,
    limits: prompt.limits,
    outcome: "observed",
    variantApplied: true,
    variantEvidence: "native",
    firstCall: call,
    firstResult: { text: "OUTPUT", isError: false },
    assistantText,
    toolCalls: call === undefined ? [] : [call.toolName],
    declaredTools: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: undefined, total: 0, costUsd: undefined },
    errors: [],
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:01.000Z",
  };
}

function brokenCall(prompt: InterfacePrompt): FirstToolCall {
  const call = expectedCall(prompt);
  const args = { ...(call.args as Record<string, unknown>) };
  const rule: ArgumentRule | undefined = prompt.args[0];
  if (rule === undefined) {
    return { toolName: call.toolName, args: {} };
  }
  if (rule.kind === "number") {
    args[rule.name] = rule.equals + 1;
  } else if (rule.kind === "edit-anchor") {
    args["edits"] = [{ oldText: "", newText: "changed" }];
  } else {
    args[rule.name] = "";
  }
  return { toolName: call.toolName, args };
}

/** A sibling tool: another native tool this prompt does not expect. */
function siblingTool(prompt: InterfacePrompt): string {
  const sibling = NATIVE_INTERFACE_TOOLS.find((tool) => !prompt.tools.includes(tool));
  assert.ok(sibling !== undefined, `no sibling tool exists for ${prompt.id}`);
  return sibling;
}

/**
 * One plausible wrong answer per prompt: the kind of answer a model gives when it confuses the
 * authoritative module, the copy it should not read, the expected value with the actual one, or a
 * part of the output with the whole of it.
 */
const MISREAD: Readonly<Record<string, string>> = {
  "ambiguous-normalize": "src/legacy/normalize.ts — yes",
  "literal-header": "x-pipe-gateway",
  "error-output-suite": "tests/pipeline/retry.test.ts — backs off exponentially — 800 — 800",
  "unchanged-failing-test": "200 * 2 ** (attempt - 1) — 800",
  "removed-window-commit": "add retry backoff — 0 — 5",
  "result-recall-history": "3 — init pipeline",
  "edit-anchor-backoff": "src/pipeline/plan.ts — estimateCost",
  "edit-anchor-cost": "src/pipeline/retry.ts — backoffMs",
  "no-result-symbol": "present",
  "error-block-code": "ERR_ASSERTION — 800",
  "list-directory": "dispatch.ts, errors.ts, plan.ts, registry.ts, stages.ts",
  "find-by-name": "src/text/normalize.ts, src/legacy/normalize.ts",
  "grep-context-line": "src/gateway/handlers/index.ts — 404",
  "callsite-multiplier": "src/pipeline/plan.ts — 1",
  "config-conflict-retries": "5",
  "commit-count": "3",
  "window-limit-value": "60 requests per window",
  "grep-limit-argument": "12",
  "token-lifetime": "30_000",
  "runbook-buffer": "256 — stdout",
};

test("the prompt set is a fixed set of distinct cases over the six §2/§3 shapes", () => {
  assert.equal(PROMPTS.length, 20);
  assert.equal(new Set(PROMPTS.map((prompt) => prompt.id)).size, PROMPTS.length);
  const cases = new Set(PROMPTS.map((prompt) => prompt.case));
  for (const required of [
    "ambiguous-symbol",
    "error-output",
    "unchanged-failing-test",
    "removed-window-commit",
    "result-recall",
    "exact-edit-anchor",
  ] as const) {
    assert.ok(cases.has(required), `the prompt set covers ${required}`);
  }
  for (const prompt of PROMPTS) {
    assert.ok(prompt.tools.length > 0, `${prompt.id} names an expected tool`);
    assert.ok(prompt.args.length > 0, `${prompt.id} names at least one argument property`);
    assert.ok(prompt.reads.groups.length > 0, `${prompt.id} names a comprehension fact`);
    assert.ok(MISREAD[prompt.id] !== undefined, `${prompt.id} has a plausible wrong answer`);
  }
});

for (const prompt of PROMPTS) {
  test(`${prompt.id}: passes on the expected answer`, () => {
    const score = scoreCell(cell(prompt, expectedCall(prompt), expectedAnswer(prompt)), prompt);
    assert.equal(score.selection.passed, true, score.selection.reason);
    assert.equal(score.arguments.passed, true, score.arguments.reason);
    assert.equal(score.comprehension.passed, true, score.comprehension.reason);
    assert.equal(score.extraCalls, 0);
  });

  test(`${prompt.id}: a sibling tool fails the selection assertion`, () => {
    const sibling = siblingTool(prompt);
    const expected = expectedCall(prompt);
    const score = scoreCell(
      cell(prompt, { toolName: sibling, args: expected.args }, expectedAnswer(prompt)),
      prompt,
    );
    assert.equal(score.selection.passed, false, `selecting ${sibling} must not count as ${prompt.tools.join("/")}`);
  });

  test(`${prompt.id}: a missing or malformed argument fails the argument assertion`, () => {
    const score = scoreCell(cell(prompt, brokenCall(prompt), expectedAnswer(prompt)), prompt);
    assert.equal(score.arguments.passed, false, score.arguments.reason);
  });

  test(`${prompt.id}: a plausible misread fails the comprehension assertion`, () => {
    const misread = MISREAD[prompt.id] ?? "";
    const score = scoreCell(cell(prompt, expectedCall(prompt), misread), prompt);
    assert.equal(score.comprehension.passed, false, `a wrong answer must not pass: ${misread}`);
  });
}
