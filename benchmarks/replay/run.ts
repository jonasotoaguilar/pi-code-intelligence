import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { DEFAULT_CONFIG } from "../../contracts/config.ts";
import { shapeBashResult } from "../../lib/output/pipeline.ts";
import { processBashResult } from "../../lib/pi/hooks/bash-result.ts";
import { openRecallRuntime, type RecallRuntime } from "../../lib/pi/recall/runtime.ts";
import type { RecallResult } from "../../contracts/tools.ts";
import { VIOLATIONS, checkReplay, passed, type Violation } from "./checks.ts";
import { REPLAY_CASES, effectiveExpectation, resolveCase } from "./corpus.ts";
import { assertTempPath } from "../retrieval/fixture.ts";
import type { ReplayCase } from "./types.ts";

/**
 * Stage A replay runner: saved outputs through `shapeBashResult` and through the real capture
 * path (the `tool_result` hook plus a session recall store).
 *
 * No archived script is ever executed: a replay applies parsers to saved text and reads the store
 * back. Every temp directory is created below the OS temp directory and removed at the end.
 *
 * Usage:
 *   node benchmarks/replay/run.ts [--out <dir>]
 */

const BUDGET_LABEL = "bytes/4";

interface CaseOutcome {
  readonly id: string;
  readonly command: string;
  readonly origin: string;
  readonly strategy: string;
  readonly reason: string;
  readonly hookChanged: boolean;
  readonly beforeBytes: number;
  readonly afterBytes: number;
  readonly beforeTokens: number;
  readonly afterTokens: number;
  readonly recallIdShown: string | undefined;
  readonly storedBytesMatch: boolean | undefined;
  readonly violations: readonly Violation[];
}

function parseArgs(argv: readonly string[]): { out: string } {
  let out: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--out" && argv[index + 1] !== undefined) {
      out = argv[index + 1];
      index += 1;
    }
  }
  const outDir = out === undefined ? mkdtempSync(join(tmpdir(), "pi-t8-replay-")) : resolve(out);
  assertTempPath(outDir);
  mkdirSync(outDir, { recursive: true });
  return { out: outDir };
}

function tokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

function eventFor(replayCase: ReplayCase, callId: string, text: string, visibleText: string, truncation: unknown): unknown {
  const completed = replayCase.exitCode !== undefined;
  const structured = completed ? { output: text, exit_code: replayCase.exitCode, truncated: false } : undefined;
  return {
    toolName: "bash",
    toolCallId: callId,
    input: { command: replayCase.command },
    content: [{ type: "text", text: visibleText }],
    isError: replayCase.isError,
    ...(truncation === undefined ? {} : { details: { truncation } }),
    ...(structured === undefined ? {} : { structuredContent: structured }),
  };
}

interface StoredRead {
  readonly found: boolean;
  readonly text: string;
  readonly totalLines: number;
}

/** Rebuilds the stored bytes through bounded recall pages; nothing is taken from the corpus. */
function fetchStored(runtime: RecallRuntime, id: string): StoredRead {
  const lines: string[] = [];
  let offset = 1;
  let totalLines = 0;
  for (let page = 0; page < 20; page += 1) {
    const result: RecallResult = runtime.service.recall({ id, offset, limit: 2_000 });
    if (result.status !== "found" && result.status !== "partial") {
      return { found: false, text: "", totalLines: 0 };
    }
    totalLines = result.page.totalLines;
    const chunk = result.lines ?? [];
    if (chunk.length === 0) {
      break;
    }
    for (const line of chunk) {
      lines.push(line.text);
    }
    offset = (chunk[chunk.length - 1]?.number ?? offset) + 1;
    if (offset > totalLines) {
      break;
    }
  }
  return { found: true, text: lines.join("\n"), totalLines };
}

function lastLine(text: string): string {
  const parts = text.split("\n");
  return parts[parts.length - 1] ?? "";
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const agentDir = mkdtempSync(join(tmpdir(), "pi-t8-replay-agent-"));
  const workspaceDir = mkdtempSync(join(tmpdir(), "pi-t8-replay-workspace-"));
  assertTempPath(agentDir);
  assertTempPath(workspaceDir);

  const opened = await openRecallRuntime({
    agentDir,
    cwd: workspaceDir,
    sessionId: "stage-a-replay",
    branchId: "main",
    config: DEFAULT_CONFIG,
  });
  if (opened.status !== "opened") {
    throw new Error(`the replay recall store could not open: ${opened.reason}`);
  }
  const runtime = opened.runtime;
  const outcomes: CaseOutcome[] = [];
  const processed = new Set<string>();
  const truncatedChecks: Array<{ id: string; storedLinesEqual: boolean; lastLineExact: boolean }> = [];

  try {
    for (const [index, replayCase] of REPLAY_CASES.entries()) {
      const resolved = resolveCase(replayCase);
      const expectation = effectiveExpectation(resolved);
      const direct = shapeBashResult({
        command: replayCase.command,
        outputText: resolved.text,
        ...(replayCase.exitCode === undefined ? {} : { exitCode: replayCase.exitCode }),
        captureLevel: replayCase.captureLevel,
        completeness: replayCase.completeness,
        isError: replayCase.isError,
      });

      const callId = `replay-${String(index + 1).padStart(2, "0")}-${replayCase.id}`;
      const truncated = resolved.truncation !== undefined;
      const throughHook = (replayCase.path ?? "hook") === "hook";
      const event = eventFor(replayCase, callId, resolved.text, resolved.visibleText, resolved.truncation);
      const channel = throughHook
        ? processBashResult(event, {
            features: () => ({ outputShaping: true, recall: true }),
            recallService: () => runtime.service,
            scope: () => ({
              workspaceId: runtime.scope.workspaceId,
              sessionId: runtime.scope.sessionId,
              branchId: runtime.scope.branchId,
            }),
          }, processed)
        : undefined;
      const hookText = throughHook
        ? ((channel?.content as Array<{ text: string }> | undefined)?.[0]?.text ?? resolved.visibleText)
        : direct.text;
      const hookChanged = channel !== undefined;

      const ids = [...hookText.matchAll(/Recall: (R[a-z0-9]{6}-\d+)/g)].map((match) => match[1] as string);
      const storedOutput: Record<string, string> = {};
      let storedBytesMatch: boolean | undefined;
      let recovered: { number: number; text: string; totalLines: number } | undefined;
      for (const id of ids) {
        const stored = fetchStored(runtime, id);
        if (!stored.found) {
          continue;
        }
        storedOutput[id] = stored.text;
        const expectedText = resolved.text.endsWith("\n") ? resolved.text.slice(0, -1) : resolved.text;
        storedBytesMatch = stored.text === expectedText;
        if (truncated || replayCase.expect.lastLineRecoverable === true) {
          const last = stored.text === "" ? "" : lastLine(stored.text);
          recovered = { number: stored.totalLines, text: last, totalLines: stored.totalLines };
        }
        if (truncated) {
          truncatedChecks.push({
            id,
            storedLinesEqual: storedBytesMatch,
            lastLineExact: lastLine(stored.text) === lastLine(expectedText),
          });
        }
      }

      const observation = {
        strategy: direct.strategy,
        text: hookText,
        original: throughHook ? resolved.visibleText : direct.text === resolved.text ? resolved.text : resolved.visibleText,
        ...(replayCase.exitCode === undefined ? {} : { exitCode: replayCase.exitCode }),
        completeness: replayCase.completeness,
        shownRecallIds: ids,
        storedOutput,
        ...(recovered === undefined ? {} : { recovered }),
      };
      const violations = checkReplay({ ...replayCase, expect: expectation }, observation);

      outcomes.push({
        id: replayCase.id,
        command: replayCase.command,
        origin: replayCase.origin,
        strategy: direct.strategy,
        reason: direct.reason,
        hookChanged,
        beforeBytes: Buffer.byteLength(resolved.visibleText, "utf8"),
        afterBytes: Buffer.byteLength(hookText, "utf8"),
        beforeTokens: tokens(resolved.visibleText),
        afterTokens: tokens(hookText),
        recallIdShown: ids[0],
        storedBytesMatch,
        violations,
      });
    }
  } finally {
    runtime.close();
    for (const directory of [agentDir, workspaceDir]) {
      assertTempPath(directory);
      // Only directories this run created are removed.
      const { rmSync } = await import("node:fs");
      rmSync(directory, { recursive: true, force: true });
    }
  }

  const violationsByCode = new Map<string, number>();
  for (const code of VIOLATIONS) {
    violationsByCode.set(code, 0);
  }
  for (const outcome of outcomes) {
    for (const violation of outcome.violations) {
      violationsByCode.set(violation, (violationsByCode.get(violation) ?? 0) + 1);
    }
  }
  const strategyCounts = outcomes.reduce<Record<string, number>>((counts, outcome) => {
    const key = outcome.strategy;
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});
  const reasons = outcomes.reduce<Record<string, number>>((counts, outcome) => {
    counts[outcome.reason] = (counts[outcome.reason] ?? 0) + 1;
    return counts;
  }, {});
  const beforeBytes = outcomes.reduce((sum, outcome) => sum + outcome.beforeBytes, 0);
  const afterBytes = outcomes.reduce((sum, outcome) => sum + outcome.afterBytes, 0);
  const beforeTokens = outcomes.reduce((sum, outcome) => sum + outcome.beforeTokens, 0);
  const afterTokens = outcomes.reduce((sum, outcome) => sum + outcome.afterTokens, 0);
  const failing = outcomes.filter((outcome) => !passed(outcome.violations));

  const jsonl = [
    JSON.stringify({
      type: "manifest",
      generatedAt: new Date().toISOString(),
      node: process.version,
      cases: outcomes.length,
      budgetLabel: BUDGET_LABEL,
    }),
    ...outcomes.map((outcome) => JSON.stringify({ type: "case", ...outcome })),
    JSON.stringify({
      type: "summary",
      strategyCounts,
      reasons,
      beforeBytes,
      afterBytes,
      beforeTokens,
      afterTokens,
      violations: Object.fromEntries(violationsByCode),
      truncatedChecks,
      failing: failing.map((outcome) => outcome.id),
    }),
  ].join("\n");

  const caseRows = outcomes
    .map(
      (outcome) =>
        `| ${outcome.id} | ${outcome.origin} | \`${outcome.command.replaceAll("|", "\\|")}\` | ${outcome.strategy} | ${
          outcome.hookChanged ? "reshaped" : "unchanged"
        } | ${String(outcome.beforeBytes)} → ${String(outcome.afterBytes)} | ${String(outcome.beforeTokens)} → ${String(
          outcome.afterTokens,
        )} | ${outcome.recallIdShown ?? "—"} | ${outcome.violations.length === 0 ? "pass" : outcome.violations.join(", ")} |`,
    )
    .join("\n");

  const markdown = [
    "# Stage A replay results",
    "",
    `- Generated: ${new Date().toISOString()}`,
    `- Node: ${process.version}`,
    `- Cases: ${String(outcomes.length)} saved outputs (captured Git/Vitest, plus hand-made shapes)`,
    `- Token estimates: ${BUDGET_LABEL}, labeled an estimate`,
    `- Total model-visible bytes before/after: ${String(beforeBytes)} → ${String(afterBytes)}`,
    `- Total estimated tokens before/after: ${String(beforeTokens)} → ${String(afterTokens)}`,
    "",
    "## Strategy distribution",
    "",
    "| Strategy | Cases |",
    "| --- | --- |",
    ...Object.entries(strategyCounts).map(([strategy, count]) => `| ${strategy} | ${String(count)} |`),
    "",
    "## Fallback reasons",
    "",
    "| Reason | Cases |",
    "| --- | --- |",
    ...Object.entries(reasons)
      .sort((left, right) => right[1] - left[1])
      .map(([reason, count]) => `| ${reason} | ${String(count)} |`),
    "",
    "## Hard invariants (must all be zero)",
    "",
    "| Invariant | Violations |",
    "| --- | --- |",
    ...VIOLATIONS.map((code) => `| ${code} | ${String(violationsByCode.get(code) ?? 0)} |`),
    "",
    `Cases with any violation: ${String(failing.length)}${failing.length === 0 ? "" : ` (${failing.map((outcome) => outcome.id).join(", ")})`}`,
    "",
    "## Display truncation and recovery",
    "",
    truncatedChecks.length === 0
      ? "No display-truncated case in this run."
      : "| Recall id | Stored bytes equal the captured bytes | Final line recovered exactly |\n| --- | --- | --- |\n" +
        truncatedChecks
          .map(
            (check) =>
              `| ${check.id} | ${check.storedLinesEqual ? "yes" : "no"} | ${check.lastLineExact ? "yes" : "no"} |`,
          )
          .join("\n"),
    "",
    "## Per-case appendix",
    "",
    "| Case | Origin | Command | Strategy | Hook | Bytes | Est. tokens | Recall id | Result |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    caseRows,
    "",
  ].join("\n");

  writeFileSync(join(args.out, "results.jsonl"), `${jsonl}\n`);
  writeFileSync(join(args.out, "report.md"), markdown);
  process.stdout.write(markdown);
  process.stdout.write(`\nwrote ${join(args.out, "results.jsonl")} and ${join(args.out, "report.md")}\n`);
  process.stdout.write(`temp directories removed: 2\n`);
  if (failing.length > 0) {
    process.exitCode = 1;
  }
}

await main();
