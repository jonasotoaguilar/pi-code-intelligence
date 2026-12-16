import { readFileSync } from "node:fs";

import { createDefaultAdapters, type Adapter, type ParsedReport } from "./adapters/index.ts";
import { classifyBashTestCommand } from "./bash-command.ts";
import { activeTestAdapters, computeAdapterConfigFingerprint } from "./execution.ts";
import { captureEnvFingerprint } from "./fingerprints.ts";
import { canonicalWorkspaceRoot, confineWorkspacePath } from "./paths.ts";
import { buildResultInputsForTargets, safeTestFileDigest } from "./result-mapping.ts";
import type { AutotestStore, TestResultInput, WorkspaceRef } from "./store.ts";
import { isTestOutcome, type TestOutcome } from "./types.ts";

/**
 * Observes one bash test command/result pair (T5, S6/S7).
 *
 * Pure observation: no runner is spawned, no result is rewritten. Recognised single test commands
 * are classified as complete/unfiltered or filtered; only a complete unfiltered hermetic run whose
 * parse is complete and whose tests match the complete current test map may record recyclable
 * PASSes. Everything else records at most a non-recyclable observation (or nothing for unknown
 * command shapes), and any parsed failure/skip/flaky is still recorded so an older PASS cannot be
 * recycled over it.
 */

export const AUTOTEST_REPORT_FILE_MAX_BYTES = 4 * 1_048_576;

export interface BashTestObservationInput {
  readonly store: AutotestStore;
  readonly workspace: WorkspaceRef;
  readonly command: string;
  readonly output: string;
  readonly outputComplete: boolean;
  readonly exitCode?: number | null;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  readonly now?: () => number;
  readonly adapters?: readonly Adapter[];
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export type BashTestObservationOutcome =
  | {
      readonly status: "recorded";
      readonly runId: number;
      readonly complete: boolean;
      readonly filtered: boolean;
      readonly hermetic: boolean;
      readonly recordedTests: number;
      readonly adapterId: string;
    }
  | { readonly status: "ignored"; readonly reason: string }
  | { readonly status: "unavailable"; readonly reason: string; readonly detail?: string };

function readReportFile(root: string, relativePath: string): string | undefined {
  const confined = confineWorkspacePath(root, relativePath);
  if (confined.status !== "accepted") return undefined;
  try {
    const text = readFileSync(confined.absolutePath, "utf8");
    if (Buffer.byteLength(text, "utf8") > AUTOTEST_REPORT_FILE_MAX_BYTES) return undefined;
    return text;
  } catch {
    return undefined;
  }
}

export function observeBashTestRun(input: BashTestObservationInput): BashTestObservationOutcome {
  try {
    const command = typeof input.command === "string" ? input.command.trim() : "";
    const assessment = classifyBashTestCommand(command);
    if (!assessment.recognized || assessment.adapterId === undefined) {
      return { status: "ignored", reason: assessment.reason ?? "unknown-command" };
    }
    const adapters = input.adapters ?? createDefaultAdapters();
    const adapter = adapters.find((candidate) => candidate.id === assessment.adapterId);
    if (adapter === undefined) return { status: "ignored", reason: "adapter-unavailable" };

    const canonicalRoot = canonicalWorkspaceRoot(input.workspace.root);
    if (canonicalRoot === undefined) return { status: "ignored", reason: "invalid-workspace" };
    const workspace: WorkspaceRef = { id: input.workspace.id, root: canonicalRoot };
    if (typeof workspace.id !== "string" || workspace.id.length === 0) {
      return { status: "ignored", reason: "invalid-workspace" };
    }

    const now = input.now ?? (() => Date.now());
    const startedAt = Math.trunc(input.startedAt ?? now());
    const finishedAt = Math.max(startedAt, Math.trunc(input.finishedAt ?? now()));
    const envFingerprint = captureEnvFingerprint(input.env === undefined ? {} : { env: input.env });
    const active = activeTestAdapters(canonicalRoot, adapters);
    const configFingerprint = computeAdapterConfigFingerprint(
      canonicalRoot,
      active.length > 0 ? active : adapters,
    );

    const metadataResult = input.store.readTestMapMetadata({ workspaceId: workspace.id });
    const metadata = metadataResult.status === "found" ? metadataResult.value : undefined;
    const mapUsable =
      metadata !== undefined &&
      metadata.complete === true &&
      (metadata.envFingerprint === undefined || metadata.envFingerprint === envFingerprint);
    const recordsResult =
      mapUsable && input.store.readTestMapTestRecords !== undefined
        ? input.store.readTestMapTestRecords({ workspaceId: workspace.id })
        : undefined;
    const mapTargets = recordsResult !== undefined && recordsResult.status === "found" ? recordsResult.value : [];
    const uncertainTargetIds = new Set(
      mapTargets.filter((target) => target.uncertain === true).map((target) => target.testId),
    );

    const nodeCompleteFiles =
      adapter.id === "node-test" &&
      mapUsable &&
      assessment.complete === true &&
      assessment.filtered !== true &&
      mapTargets.length > 0
        ? [
            ...new Set(
              mapTargets
                .filter((target) => target.adapterId === adapter.id)
                .map((target) => target.file),
            ),
          ].sort((left, right) => left.localeCompare(right))
        : [];

    let parsed: ParsedReport | undefined;
    let reportText: string | undefined;
    if (input.outputComplete === true && typeof input.output === "string") {
      if (assessment.reportFile !== undefined) {
        reportText = readReportFile(canonicalRoot, assessment.reportFile);
      }
      const outputText = input.output;
      if (reportText === undefined && /^\s*<(?:testsuite|testsuites|\?xml)\b/.test(outputText)) {
        reportText = outputText;
      }
      try {
        parsed = adapter.parseReport({
          stdout: reportText ?? outputText,
          stderr: "",
          ...(reportText === undefined ? {} : { reportText }),
          workspaceRoot: canonicalRoot,
          ...(nodeCompleteFiles.length > 0
            ? { selection: { root: canonicalRoot, files: nodeCompleteFiles } }
            : {}),
          ...(input.exitCode === undefined || input.exitCode === null ? {} : { exitCode: input.exitCode }),
          timedOut: false,
          durationMs: Math.max(0, finishedAt - startedAt),
        });
      } catch {
        parsed = undefined;
      }
    }

    const parseOk =
      parsed !== undefined &&
      parsed.recognized &&
      parsed.complete &&
      parsed.completeness === "complete" &&
      parsed.errors.length === 0 &&
      parsed.buildFailures.length === 0 &&
      !parsed.timedOut &&
      !parsed.noTests &&
      parsed.tests.length > 0 &&
      parsed.unmatchedFilters.length === 0;

    let resultInputs: readonly TestResultInput[] = [];
    let allParsedMapped = false;
    let coveredMapAdapterTargets = false;
    if (parseOk && parsed !== undefined) {
      const built = buildResultInputsForTargets(canonicalRoot, parsed.tests, mapTargets, {
        root: canonicalRoot,
      });
      const inputs: TestResultInput[] = [...built.inputs];
      allParsedMapped = built.mappedParsedCount === parsed.tests.length;
      const adapterTargets = mapTargets.filter((target) => target.adapterId === adapter.id);
      const mappedIds = new Set(built.mappedTargetIds);
      // Only known-clean closures may seed a recyclable PASS; uncertain closures are skipped
      // (non-pass observations for them are still kept so an older PASS can never recycle).
      coveredMapAdapterTargets = adapterTargets
        .filter((target) => !uncertainTargetIds.has(target.testId))
        .every((target) => mappedIds.has(target.testId));
      // A non-pass result that could not be attributed to one file must still invalidate every
      // candidate target for this adapter, so an older complete PASS can never be recycled over it.
      const severity: Readonly<Record<TestOutcome, number>> = { pass: 0, skip: 1, flaky: 2, error: 3, fail: 4 };
      let blocking: TestOutcome | undefined;
      for (const test of built.unmapped) {
        const outcome: TestOutcome = isTestOutcome(test.outcome) ? test.outcome : "error";
        if (outcome === "pass") continue;
        if (blocking === undefined || severity[outcome] > severity[blocking]) blocking = outcome;
      }
      if (blocking !== undefined) {
        for (const target of adapterTargets) {
          if (mappedIds.has(target.testId)) continue;
          const safe = safeTestFileDigest(canonicalRoot, target.file);
          inputs.push({
            testId: target.testId,
            file: safe.path,
            name: target.name,
            ...(typeof target.symbol === "string" ? { symbol: target.symbol } : {}),
            kind: target.kind,
            outcome: blocking,
            durationMs: 0,
            testFileDigest: safe.digest,
            dependencyDigest: target.dependencyDigest,
            ...(target.dependencies.length === 0 ? {} : { dependencies: [...target.dependencies] }),
          });
        }
      }
      resultInputs = inputs.filter(
        (input) => !(uncertainTargetIds.has(input.testId) && input.outcome === "pass"),
      );
    }

    const mapMatchedAll = mapUsable && allParsedMapped && coveredMapAdapterTargets;
    const filtered = assessment.filtered === true;
    const filter = filtered ? assessment.filter : null;
    const runComplete = filtered ? false : assessment.complete === true;
    const complete =
      parseOk &&
      runComplete &&
      assessment.hermetic === true &&
      mapMatchedAll;

    const recordedRun = input.store.recordRun({
      workspace,
      complete,
      filtered,
      hermetic: assessment.hermetic,
      command: assessment.command,
      ...(assessment.variantCommand === undefined
        ? {}
        : { runnerFingerprintCommand: assessment.variantCommand }),
      runner: adapter.id,
      adapterVersion: adapter.version,
      filter,
      envFingerprint,
      configFingerprint,
      startedAt,
      finishedAt,
      exitCode: input.exitCode ?? null,
    });
    if (recordedRun.status !== "found") {
      return { status: "unavailable", reason: recordedRun.reason };
    }
    const runId = recordedRun.value.runId;
    if (resultInputs.length > 0) {
      const recorded = input.store.recordTestResults(runId, resultInputs);
      if (recorded.status !== "found") {
        return { status: "unavailable", reason: recorded.reason };
      }
    }
    return {
      status: "recorded",
      runId,
      complete,
      filtered,
      hermetic: assessment.hermetic,
      recordedTests: resultInputs.length,
      adapterId: adapter.id,
    };
  } catch (error) {
    return {
      status: "unavailable",
      reason: "unexpected-error",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
