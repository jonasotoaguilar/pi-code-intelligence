import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

import {
  TEST_EVIDENCE_NOTE,
  TEST_EVIDENCE_TOOL_DESCRIPTION,
  TEST_EVIDENCE_TOOL_NAME,
  TestEvidenceInputSchema,
  TestEvidenceResultSchema,
  parseTestEvidenceRef,
  type RecallLine,
  type TestEvidenceInput,
  type TestEvidencePage,
  type TestEvidenceRecord,
  type TestEvidenceResult,
} from "../../../contracts/tools.ts";
import type { AutotestStore, RunDetailRecord } from "../../autotest/store.ts";

/**
 * The `test_evidence` tool (T4/A6): a read-only lookup of one stored auto-test run detail by the
 * ref appended to an edit/write summary. It never reruns a test, never reads another workspace's
 * row, and returns explicit states instead of throwing into the host loop.
 */

export const TEST_EVIDENCE_LABEL = "Test evidence";

export interface TestEvidenceToolDeps {
  /** Re-read on every call so a flag turned off or a closed store answers unavailable. */
  enabled(): boolean;
  store(): AutotestStore | undefined;
  workspaceId(): string | undefined;
}

const DEFAULT_LINES = 200;
const MAX_LINES = 2_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const ERROR_STATES: ReadonlySet<TestEvidenceResult["status"]> = new Set(["not-found", "unavailable"]);

function failure(
  status: "not-found" | "unavailable",
  ref: string,
  message: string,
): TestEvidenceResult {
  return { status, ref, message, note: TEST_EVIDENCE_NOTE };
}

function splitLines(output: string): { lines: RecallLine[]; byteLengths: number[]; totalBytes: number } {
  const parts = output.split("\n");
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return {
    lines: parts.map((text, index) => ({ number: index + 1, text })),
    byteLengths: parts.map((line) => Buffer.byteLength(line, "utf8") + 1),
    totalBytes: Buffer.byteLength(output, "utf8"),
  };
}

function pageOf(
  split: { lines: RecallLine[]; byteLengths: number[]; totalBytes: number },
  request: { offset?: number; limit?: number },
): { lines: RecallLine[]; page: TestEvidencePage } {
  const limit = Math.max(1, Math.min(request.limit ?? DEFAULT_LINES, MAX_LINES));
  const offset = Math.max(1, request.offset ?? 1);
  const total = split.lines.length;
  const returned: RecallLine[] = [];
  let returnedBytes = 0;
  let limitedByBytes = false;
  for (const line of split.lines.slice(offset - 1, offset - 1 + limit)) {
    const cost = split.byteLengths[line.number - 1] ?? Buffer.byteLength(line.text, "utf8");
    if (returned.length > 0 && returnedBytes + cost > MAX_RESPONSE_BYTES) {
      limitedByBytes = true;
      break;
    }
    returned.push(line);
    returnedBytes += cost;
  }
  const first = returned[0]?.number;
  const last = returned[returned.length - 1]?.number;
  const omittedBefore =
    first === undefined
      ? total > 0
        ? { from: 1, to: total }
        : undefined
      : first > 1
        ? { from: 1, to: first - 1 }
        : undefined;
  const omittedAfter = last !== undefined && last < total ? { from: last + 1, to: total } : undefined;
  return {
    lines: returned,
    page: {
      offset,
      limit,
      returned: returned.length,
      totalLines: total,
      totalBytes: split.totalBytes,
      omittedLines: total - returned.length,
      omittedBytes: Math.max(0, split.totalBytes - returnedBytes),
      ...(omittedBefore === undefined ? {} : { omittedBefore }),
      ...(omittedAfter === undefined ? {} : { omittedAfter }),
      ...(limitedByBytes ? { limitedByBytes } : {}),
    },
  };
}

function recordOf(detail: RunDetailRecord): TestEvidenceRecord {
  return {
    ref: `AT-${String(detail.runId)}`,
    runId: detail.runId,
    command: detail.command,
    runner: detail.runner,
    adapterVersion: detail.adapterVersion,
    complete: detail.complete,
    filtered: detail.filtered,
    ...(detail.exitCode === null ? {} : { exitCode: detail.exitCode }),
    recordedAt: detail.recordedAt,
    truncated: detail.truncated,
    ...(detail.reason === undefined ? {} : { reason: detail.reason }),
  };
}

function formatResult(result: TestEvidenceResult): string {
  if (result.status === "not-found" || result.status === "unavailable") {
    const label = result.status === "not-found" ? "Not found" : "Unavailable";
    return [`Test evidence: ${result.ref}`, `${label}: ${result.message}`, `Note: ${result.note}`].join("\n");
  }
  const lines: string[] = [`Test evidence: ${result.ref}`];
  lines.push(`Recorded: ${new Date(result.record.recordedAt).toISOString()}`);
  lines.push(`Command: ${result.record.command}`);
  const exit = result.record.exitCode === undefined ? "exit unknown" : `exit ${String(result.record.exitCode)}`;
  lines.push(
    `Run: ${result.record.runner} (${exit}, complete ${String(result.record.complete)}, filtered ${String(result.record.filtered)})`,
  );
  lines.push(
    `Capture: ${String(result.page.totalLines)} lines, ${String(result.page.totalBytes)} bytes stored; truncated ${String(result.record.truncated)}`,
  );
  if (result.record.reason !== undefined) lines.push(`Reason: ${result.record.reason}`);
  if (result.lines.length === 0) {
    lines.push(`Lines: none at offset ${String(result.page.offset)} (${String(result.page.totalLines)} stored lines).`);
  } else {
    const first = result.lines[0]?.number ?? result.page.offset;
    const last = result.lines[result.lines.length - 1]?.number ?? first;
    lines.push(`Lines ${String(first)}-${String(last)} of ${String(result.page.totalLines)} (${String(result.lines.length)} shown):`);
    for (const line of result.lines) lines.push(`  ${String(line.number)} | ${line.text}`);
  }
  if (result.page.omittedBefore !== undefined) {
    lines.push(
      `Omitted before: lines ${String(result.page.omittedBefore.from)}-${String(result.page.omittedBefore.to)}.`,
    );
  }
  if (result.page.omittedAfter !== undefined) {
    lines.push(
      `Omitted after: lines ${String(result.page.omittedAfter.from)}-${String(result.page.omittedAfter.to)} (${String(result.page.omittedBytes)} bytes); continue with offset=${String(result.page.omittedAfter.from)}.`,
    );
  }
  if (result.page.limitedByBytes === true) {
    lines.push("Partial page: the response byte cap ended this page; continue with a lower limit or a later offset.");
  }
  lines.push(`Note: ${result.note}`);
  return lines.join("\n");
}

function outcomeOf(deps: TestEvidenceToolDeps, params: TestEvidenceInput): TestEvidenceResult {
  try {
    if (!deps.enabled()) {
      return failure("unavailable", params.ref, "the auto-test feature is off in this session; no stored detail was read");
    }
    const store = deps.store();
    if (store === undefined) {
      return failure("unavailable", params.ref, "the auto-test store is not open in this session; no stored detail was read");
    }
    const workspaceId = deps.workspaceId();
    if (workspaceId === undefined) {
      return failure("unavailable", params.ref, "this session has no explicit workspace for auto-test detail");
    }
    const runId = parseTestEvidenceRef(params.ref);
    if (runId === undefined) {
      return failure("not-found", params.ref, `"${params.ref}" is not a valid auto-test detail ref`);
    }
    const read = store.readRunDetail({ workspaceId, runId });
    if (read.status !== "found") {
      if (read.status === "invalid" && read.reason === "run-detail-not-found") {
        return failure("not-found", params.ref, `no stored auto-test detail has ref "${params.ref}" in this workspace`);
      }
      return failure(
        "unavailable",
        params.ref,
        `the auto-test store could not read ref "${params.ref}": ${read.reason}`,
      );
    }
    const split = splitLines(read.value.output);
    const { lines, page } = pageOf(split, {
      ...(params.offset === undefined ? {} : { offset: params.offset }),
      ...(params.limit === undefined ? {} : { limit: params.limit }),
    });
    const status: TestEvidenceResult["status"] = read.value.truncated ? "partial" : "found";
    const record = recordOf(read.value);
    return {
      status,
      ref: record.ref,
      runId: read.value.runId,
      record,
      page,
      lines,
      note: TEST_EVIDENCE_NOTE,
    };
  } catch {
    return failure("unavailable", params.ref, "the auto-test detail could not be read");
  }
}

export function createTestEvidenceTool(
  deps: TestEvidenceToolDeps,
): ToolDefinition<typeof TestEvidenceInputSchema, { status: string }> {
  return {
    name: TEST_EVIDENCE_TOOL_NAME,
    label: TEST_EVIDENCE_LABEL,
    description: TEST_EVIDENCE_TOOL_DESCRIPTION,
    parameters: TestEvidenceInputSchema,
    outputSchema: TestEvidenceResultSchema,
    async execute(_toolCallId, params) {
      const result = outcomeOf(deps, params);
      return {
        content: [{ type: "text", text: formatResult(result) }],
        details: { status: result.status },
        structuredContent: result,
        ...(ERROR_STATES.has(result.status) ? { isError: true } : {}),
      };
    },
  };
}

export function registerTestEvidenceTool(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: TestEvidenceToolDeps,
): { registered: boolean } {
  if (!deps.enabled() || deps.store() === undefined) return { registered: false };
  pi.registerTool(createTestEvidenceTool(deps));
  return { registered: true };
}
