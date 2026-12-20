import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import {
  aggregateSessions,
  classifyTestCommand,
  discoverSessionFiles,
  parseSessionFile,
  renderMarkdown,
  runAnalysis,
} from "./analyze.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, "fixtures", "synthetic");

describe("conservative real-command classifier", () => {
  it("classifies full suite invocations across runners and wrappers", () => {
    for (const command of [
      "npm test",
      "npm run test:ci",
      "pnpm test",
      "yarn test",
      "node --test",
      "npx vitest run",
      "npx jest --ci",
      "pytest",
      "python -m pytest -q",
      "uv run pytest -q",
      "go test ./...",
      "cargo test",
      "cargo nextest run",
      "mocha",
      "make test",
      "cd /tmp/work && npm test",
      "CI=1 timeout 60 pnpm test",
      "npx vitest run | tail -20",
    ]) {
      const result = classifyTestCommand(command);
      assert.equal(result.isTest, true, command);
      assert.equal(result.category, "full", command);
      assert.equal(result.testRun, true, command);
    }
  });

  it("classifies filtered selections", () => {
    for (const command of [
      "npx vitest run tests/a.test.ts",
      "npx jest src/a.spec.ts",
      "pytest tests/test_a.py",
      "pytest -k fast",
      "poetry run pytest -k fast",
      "go test ./pkg/a",
      "cargo test some_name",
      "node --test tests/a.test.mjs",
      "mocha --grep fast",
      "npm run test:unit",
      "npm test -- --testNamePattern=fast",
    ]) {
      const result = classifyTestCommand(command);
      assert.equal(result.isTest, true, command);
      assert.equal(result.category, "filtered", command);
    }
  });

  it("separates watch, collect-only and build-only modes from test runs", () => {
    const watch = classifyTestCommand("npx vitest --watch");
    assert.equal(watch.category, "watch");
    assert.equal(watch.testRun, false);
    const collect = classifyTestCommand("pytest --collect-only");
    assert.equal(collect.category, "collect-only");
    assert.equal(collect.testRun, false);
    const build = classifyTestCommand("cargo test --no-run");
    assert.equal(build.category, "build-only");
    assert.equal(build.testRun, false);
  });

  it("ignores non-test commands and keeps normalized patterns secret-free", () => {
    for (const command of [
      "npm run lint",
      "npm run typecheck",
      "git diff tests/a.test.ts",
      "cat tests/a.test.ts",
      "echo npm test",
      "grep -R \"vitest\" src",
    ]) {
      const result = classifyTestCommand(command);
      assert.equal(result.isTest, false, command);
      assert.equal(result.testRun, false, command);
    }
    const pattern = classifyTestCommand("npx vitest run /home/alice/secret/token-123.spec.ts");
    assert.equal(pattern.pattern, "vitest run <selection>");
    assert.ok(!String(pattern.pattern).includes("alice"));
    assert.ok(!String(pattern.pattern).includes("token"));
    const script = classifyTestCommand("bash scripts/test-secret-token.sh");
    assert.equal(script.isTest, true);
    assert.equal(script.category, "unknown");
    assert.equal(script.pattern, "script <test-script>");
    const directScript = classifyTestCommand("./scripts/test-secret-token.sh");
    assert.equal(directScript.isTest, true);
    assert.equal(directScript.category, "unknown");
    assert.equal(directScript.pattern, "script <test-script>");
  });
});

describe("robust session parsing on synthetic fixtures", () => {
  it("parses pi-style records, tool timing, concurrent test intervals and malformed lines", async () => {
    const parsed = await parseSessionFile(path.join(FIXTURES, "basic.jsonl"), {
      harness: "synthetic",
      fileId: "basic",
    });
    assert.equal(parsed.malformedLines, 1);
    assert.equal(parsed.project, "project-demo");
    assert.equal(parsed.wallMs, 10_000);
    assert.equal(parsed.assistantMessages, 4);
    assert.equal(parsed.userMessages, 1);
    assert.equal(parsed.bashCalls, 4);
    assert.equal(parsed.editCalls, 2);
    assert.equal(parsed.codeEditCalls, 2);
    assert.equal(parsed.testCommands.length, 4);
    assert.equal(parsed.usageMessages, 4);
    assert.equal(parsed.usage.totalTokens, 627);
    assert.equal(parsed.usage.input, 570);
    assert.equal(parsed.usage.output, 57);
    assert.equal(parsed.testCommandTimeSumMs, 3000);
    assert.equal(parsed.testWallUnionMs, 2500);
    assert.equal(parsed.testOverlapMs, 500);
    const categories = parsed.testCommands.map((command) => command.category);
    assert.deepEqual(categories, ["full", "filtered", "full", "full"]);
    assert.ok(parsed.testCommands.every((command) => command.pattern === "npm test" || command.pattern === "vitest run <selection>" || command.pattern === "node --test"));
  });

  it("handles missing fields, malformed arguments and explicit execution events", async () => {
    const parsed = await parseSessionFile(path.join(FIXTURES, "missing-fields.jsonl"), {
      harness: "synthetic",
      fileId: "missing",
    });
    assert.equal(parsed.malformedLines, 1);
    assert.equal(parsed.project, "<unknown>");
    assert.equal(parsed.testCommands.length, 2);
    const explicit = parsed.testCommands.find((command) => command.id === "t-explicit");
    assert.ok(explicit);
    assert.equal(explicit.durationMs, 1500);
    assert.equal(explicit.startMs, 1767312005000);
    assert.equal(explicit.endMs, 1767312006500);
    const untimed = parsed.testCommands.find((command) => command.id === "t-untimed");
    assert.ok(untimed);
    assert.equal(untimed.durationMs, null);
    assert.equal(parsed.usageMessages, 0);
  });

  it("handles alternate flat and tool_use/openai-style schemas", async () => {
    const parsed = await parseSessionFile(path.join(HERE, "fixtures", "alternate", "alternate.jsonl"), {
      harness: "synthetic",
      fileId: "alternate",
    });
    assert.equal(parsed.project, "alt-repo");
    assert.equal(parsed.assistantMessages, 2);
    assert.equal(parsed.userMessages, 1);
    assert.equal(parsed.toolCalls, 3);
    assert.equal(parsed.editCalls, 1);
    assert.equal(parsed.codeEditCalls, 1);
    assert.equal(parsed.usageMessages, 1);
    assert.equal(parsed.usageMissingAssistantMessages, 1);
    assert.equal(parsed.usage.totalTokens, 15);
    assert.equal(parsed.testCommands.length, 2);
    assert.deepEqual(parsed.testCommands.map((command: { category: string }) => command.category), ["full", "filtered"]);
  });
});

describe("aggregation, behavior classification and hook modeling", () => {
  it("computes timing-relative-to-edits, token shares, repeats and hook estimates", async () => {
    const parsed = await Promise.all(
      ["basic.jsonl", "final-only.jsonl", "missing-fields.jsonl"].map(async (name) => {
        return parseSessionFile(path.join(FIXTURES, name), {
          harness: "synthetic",
          fileId: name.replace(".jsonl", ""),
        });
      }),
    );
    const report = aggregateSessions(parsed, {
      sources: {
        roots: [{ label: "synthetic", kind: "fixture", files: 3 }],
        discoveredFiles: 3,
        analyzedFiles: 3,
        malformedLines: 2,
        sampling: { enabled: false, analyzed: 3, discovered: 3, method: "all" },
      },
      generatedAt: "2026-01-03T00:00:00.000Z",
    });
    assert.equal(report.totals.sessionsParsed, 3);
    assert.equal(report.totals.sessionsWithTests, 3);
    assert.equal(report.totals.testCommands, 8);
    assert.equal(report.totals.testCategories.full, 4);
    assert.equal(report.totals.testCategories.filtered, 3);
    assert.equal(report.totals.testCategories.unknown, 1);
    assert.equal(report.totals.toolCalls, 12);
    assert.equal(report.totals.bashCalls, 9);
    assert.equal(report.totals.toolCalls > 0, true);
    assert.equal(report.behavior.relativeToEdits.afterEditSameAssistantTurn, 1);
    assert.equal(report.behavior.relativeToEdits.afterEditLaterAssistantTurnSameUserTurn, 5);
    assert.equal(report.behavior.relativeToEdits.beforeAnyEdit, 2);
    assert.equal(report.behavior.testsAfterLastEdit, 3);
    assert.equal(report.behavior.consecutiveTestsWithoutInterveningEdit, 4);
    assert.equal(report.behavior.maxConsecutiveTestStreak, 3);
    assert.deepEqual(report.behavior.testsPerEditDistribution, { zero: 0, one: 1, twoOrMore: 2 });
    assert.equal(report.behavior.behaviorLabels.iterative, 1);
    assert.equal(report.behavior.behaviorLabels["final-suite-only"], 1);
    assert.equal(report.behavior.behaviorLabels["tests-without-edits"], 1);
    assert.ok(report.cost.testTurnTokenShare.totalTokens > 0);
    assert.ok(report.cost.testTurnTokenShare.input > 0);
    assert.equal(report.cost.repeatedIdentical.sessionsWithRepeats, 1);
    assert.equal(report.cost.repeatedIdentical.repeatExtraInvocations, 1);
    assert.equal(report.hookModel.totalCodeEdits, 3);
    assert.equal(report.hookModel.totalEstimatedHookRuns, 3);
    assert.equal(report.hookModel.medianFocusedDurationMs, 600);
    assert.equal(report.hookModel.estimatedAddedWallMs, 1800);
  });

  it("writes privacy-safe JSON/MD reports and renders limitations", async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "session-analyze-test-"));
    try {
      const report = await runAnalysis({
        roots: [{ label: "synthetic", kind: "fixture", dir: FIXTURES }],
        outDir,
      });
      const json = JSON.parse(fs.readFileSync(path.join(outDir, "session-test-behavior.json"), "utf8"));
      const md = fs.readFileSync(path.join(outDir, "session-test-behavior.md"), "utf8");
      assert.equal(json.totals.sessionsParsed, 3);
      assert.equal(md, renderMarkdown(report));
      assert.ok(md.includes("## Key findings"));
      assert.ok(md.includes("## Limitations"));
      const combined = `${JSON.stringify(json)}\n${md}`;
      assert.ok(!combined.includes("SYNTHETIC PROMPT"));
      assert.ok(!combined.includes("/home/example"));
      assert.ok(!combined.includes("secret-token"));
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("counts conservative cross-response missed action batches and excludes non-candidates", async () => {
    const batchFixtures = path.join(HERE, "fixtures", "action-batches");
    const parse = async (name: string) =>
      parseSessionFile(path.join(batchFixtures, name), { harness: "synthetic", fileId: name.replace(".jsonl", "") });
    const qualifying = await parse("qualifying.jsonl");
    const boundary = await parse("boundary.jsonl");
    const excluded = await parse("excluded.jsonl");
    // Three sequential single-action responses, same user turn, disjoint known paths, ok results.
    assert.equal(qualifying.missedActionBatchRuns, 1);
    assert.equal(qualifying.missedActionBatchCalls, 3);
    // A user boundary flushes the first singleton; only the post-boundary pair counts.
    assert.equal(boundary.missedActionBatchRuns, 1);
    assert.equal(boundary.missedActionBatchCalls, 2);
    // Same-response siblings, error/missing results, read/test breaks, opaque codemode,
    // missing path and same/ancestor overlapping paths are never proven misses.
    assert.equal(excluded.missedActionBatchRuns, 0);
    assert.equal(excluded.missedActionBatchCalls, 0);
    assert.equal(excluded.codemodeCalls, 1);
    // Pre-existing fixtures keep their previous (zero) candidate result.
    const basic = await parseSessionFile(path.join(FIXTURES, "basic.jsonl"), { harness: "synthetic", fileId: "basic" });
    assert.equal(basic.missedActionBatchRuns, 0);
    assert.equal(basic.missedActionBatchCalls, 0);

    const report = aggregateSessions([qualifying, boundary, excluded], {
      sources: {
        roots: [{ label: "synthetic", kind: "fixture", files: 3 }],
        discoveredFiles: 3,
        analyzedFiles: 3,
        malformedLines: 0,
        sampling: { enabled: false, analyzed: 3, discovered: 3, method: "all" },
      },
      generatedAt: "2026-01-04T00:00:00.000Z",
    });
    assert.equal(report.totals.missedActionBatchRuns, 2);
    assert.equal(report.totals.missedActionBatchCalls, 5);
    const batching = report.behavior.missedActionBatching as Record<string, any>;
    assert.equal(batching.missedActionBatchRuns, 2);
    assert.equal(batching.missedActionBatchCalls, 5);
    assert.equal(batching.sessionsWithMissedActionBatchRuns, 2);
    assert.equal(batching.denominators.nativeActionCalls, report.totals.editCalls);
    assert.equal(batching.denominators.sessionsParsed, 3);
    assert.equal(batching.shareOfNativeActionCalls, 5 / (report.totals.editCalls as number));
    assert.equal(batching.codemodeCallsNotInspected, 1);
    assert.equal(batching.sameResponseGroupedActionCalls, 2);
    const combined = `${JSON.stringify(report)}\n${renderMarkdown(report)}`;
    assert.ok(combined.includes("missedActionBatchRuns"));
    assert.ok(!combined.includes("src/a.ts"));
    assert.ok(!combined.includes("secret-token-nested"));
    assert.ok(!combined.includes("secret-token-codemode"));
  });

  it("discovers JSONL files in scoped roots only", async () => {
    const files = await discoverSessionFiles([{ label: "synthetic", kind: "fixture", dir: FIXTURES }]);
    assert.equal(files.length, 3);
    assert.ok(files.every((file) => file.path.endsWith(".jsonl")));
  });
});
