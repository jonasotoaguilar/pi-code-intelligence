/**
 * Driver for the real-host `explore` tests: one Pi process per run with an isolated `--agent-dir`,
 * an offline faux provider, and a fresh `mkdtemp` scratch root the caller removes.
 *
 * The run itself is the shared harness (`../support/host-harness.ts`): it builds the isolated
 * argument vector, bounds the run with a timeout, kills the process group on failure and writes
 * the plan and observations into the run directory. This module only names the `explore` probe's
 * extension, plan shape, provider and case roots.
 *
 * Nothing here contacts a network or a model; the fixture worktree is disposable and every
 * external command runs with an explicit cwd inside the OS temp directory.
 */

import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import {
  findRunnableBinary,
  makeScratch,
  pathCandidates,
  readRecords,
  removeRoot,
  runTextHost,
  textOutcome,
  type TextProcessOutcome,
} from "../support/host-harness.ts";
import { OUT_ENV, PLAN_ENV, PROBE_MODEL, PROBE_PROVIDER, WIRING_ENV, type ExploreProbePlan, type ProbeRecord } from "./probe-extension.ts";

export const PROBE_EXTENSION = fileURLToPath(new URL("./probe-extension.ts", import.meta.url));

/** How long one explore run may take before the harness kills it. */
const HOST_TIMEOUT_MS = 240_000;

export type ProcessOutcome = TextProcessOutcome;

export interface HostRunInput {
  binary: string;
  agentDir: string;
  /** The checkout the tools run in. */
  workDir: string;
  scratchDir: string;
  plan: ExploreProbePlan;
  wiring: boolean;
  config?: unknown;
  /** Replaces `PATH` for the host process and every child it starts. */
  pathOverride?: string;
  /** Additional environment for the host process (for example an isolated managed store). */
  env?: Readonly<Record<string, string>>;
}

export interface HostRun {
  outcome: ProcessOutcome;
  records: ProbeRecord[];
}

/**
 * Absolute path of the installed `pi`, so a run whose `PATH` deliberately lacks a backend still
 * starts the host (the child shell would otherwise resolve `pi` through that filtered PATH).
 */
export async function findPi(binary = process.env["PI_SPIKE_PI_BIN"]): Promise<string | undefined> {
  return await findRunnableBinary(binary === undefined ? pathCandidates("pi") : [binary]);
}

export async function runHost(input: HostRunInput): Promise<HostRun> {
  const { outPath, outcome } = await runTextHost({
    binary: input.binary,
    probe: PROBE_EXTENSION,
    plan: input.plan,
    planEnv: PLAN_ENV,
    outEnv: OUT_ENV,
    provider: { provider: PROBE_PROVIDER, model: PROBE_MODEL },
    agentDir: input.agentDir,
    workDir: input.workDir,
    runDir: input.scratchDir,
    prompt: "explore probe",
    timeoutMs: HOST_TIMEOUT_MS,
    ...(input.config === undefined ? {} : { config: input.config }),
    env: {
      ...(input.env ?? {}),
      [WIRING_ENV]: input.wiring ? "1" : "0",
      ...(input.pathOverride === undefined ? {} : { PATH: input.pathOverride }),
    },
  });

  return { outcome: textOutcome(outcome), records: readRecords<ProbeRecord>(outPath) };
}

export interface CaseRoots {
  root: string;
  agentDir: string;
  scratch: string;
}

export async function createCaseRoots(label: string): Promise<CaseRoots> {
  const created = makeScratch(`pi-explore-case-${label}-`);
  const roots: CaseRoots = {
    root: created.root,
    agentDir: created.path("agent"),
    scratch: created.path("scratch"),
  };
  await mkdir(roots.agentDir, { recursive: true });
  await mkdir(roots.scratch, { recursive: true });
  return roots;
}

export async function disposeCaseRoot(root: string): Promise<void> {
  await removeRoot(root);
}

/** The result the host recorded for one tool call, in event order. */
export function resultOf(records: readonly ProbeRecord[], toolCallId: string): ProbeRecord | undefined {
  return records.find((record) => record.event === "tool_result" && record.toolCallId === toolCallId);
}

export function exploreResults(run: HostRun): ProbeRecord[] {
  return run.records.filter((record) => record.event === "tool_result" && record.toolName === "explore");
}

export function sessionTools(run: HostRun): readonly string[] {
  return run.records.find((record) => record.event === "session_start")?.tools ?? [];
}
