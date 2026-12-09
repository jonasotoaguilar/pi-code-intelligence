/**
 * Driver for the real-host recall tests: one Pi process per run, one native `/bin/bash` run for
 * comparison, and every scratch path inside a fresh `mkdtemp` root the caller removes.
 *
 * The run itself is the shared harness (`../support/host-harness.ts`): it builds the isolated
 * argument vector, bounds each run with a timeout and kills the process group on failure. This
 * module only names the recall probe's extension, plan shape, provider and case roots.
 *
 * Nothing here contacts a network or a model: the probe extension's faux provider scripts the
 * tool calls, and `pi` runs with an isolated `--agent-dir` so the user's configuration is never
 * read or written.
 */

import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import {
  findRunnableBinary,
  makeScratch,
  readRecords,
  removeRoot,
  runProcess,
  runTextHost,
  textOutcome,
  type TextProcessOutcome,
} from "../support/host-harness.ts";
import {
  OUT_ENV,
  PLAN_ENV,
  PROBE_MODEL,
  PROBE_PROVIDER,
  WIRING_ENV,
  type ProbeRecord,
  type RecallProbePlan,
} from "./probe-extension.ts";

export const PROBE_EXTENSION = fileURLToPath(new URL("./probe-extension.ts", import.meta.url));

const NATIVE_TIMEOUT_MS = 30_000;

export type ProcessOutcome = TextProcessOutcome;

export interface HostRunInput {
  binary: string;
  /** Shared agent home; two runs that must see each other's rows use the same one. */
  agentDir: string;
  /** The working directory the bash tool runs in. */
  workDir: string;
  /** Scratch directory for this run's plan and observations. */
  scratchDir: string;
  plan: RecallProbePlan;
  /** Whether the package extension is loaded at all. */
  wiring: boolean;
  /** Written to `<agentDir>/code-intelligence/config.json` when present. */
  config?: unknown;
}

export interface HostRun {
  outcome: ProcessOutcome;
  records: ProbeRecord[];
}

/** The installed `pi` binary, or undefined when it cannot run (the documented skip condition). */
export async function findPi(binary = process.env["PI_SPIKE_PI_BIN"] ?? "pi"): Promise<string | undefined> {
  return await findRunnableBinary([binary]);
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
    prompt: "recall probe",
    ...(input.config === undefined ? {} : { config: input.config }),
    env: { [WIRING_ENV]: input.wiring ? "1" : "0" },
  });

  return { outcome: textOutcome(outcome), records: readRecords<ProbeRecord>(outPath) };
}

/** Runs the same script through plain `/bin/bash -c` in its own directory. */
export async function runNative(workDir: string, script: string): Promise<ProcessOutcome> {
  const outcome = await runProcess("/bin/bash", ["-c", script], {
    cwd: workDir,
    env: { ...process.env },
    timeoutMs: NATIVE_TIMEOUT_MS,
  });
  return textOutcome(outcome);
}

export interface CaseRoots {
  root: string;
  agentDir: string;
  workDir: string;
  nativeDir: string;
}

/** A fresh scratch root with the three directories one case needs. */
export async function createRoots(label: string): Promise<CaseRoots> {
  const created = makeScratch(`pi-recall-${label}-`);
  const roots: CaseRoots = {
    root: created.root,
    agentDir: created.path("agent"),
    workDir: created.path("work"),
    nativeDir: created.path("native"),
  };
  for (const directory of [roots.agentDir, roots.workDir, roots.nativeDir]) {
    await mkdir(directory, { recursive: true });
  }
  return roots;
}

export async function disposeRoot(root: string): Promise<void> {
  await removeRoot(root);
}

/**
 * Removes the spill files this run's host named in the OS temp directory. Only the exact paths
 * the host reported, and only host-shaped `pi-bash-*.log` names, are ever touched.
 */
export async function disposeHostRun(run: HostRun): Promise<void> {
  const prefix = `${tmpdir()}/`;
  const paths = new Set<string>();
  for (const record of run.records) {
    for (const candidate of [record.details?.["fullOutputPath"], record.structuredContent?.["full_output_path"]]) {
      if (typeof candidate === "string" && candidate.startsWith(prefix) && /\/pi-bash-[0-9a-f]+\.log$/.test(candidate)) {
        paths.add(candidate);
      }
    }
  }
  for (const path of paths) {
    await rm(path, { force: true });
  }
}

/** The result the host recorded for one tool call, in event order. */
export function resultOf(records: readonly ProbeRecord[], toolCallId: string): ProbeRecord | undefined {
  return records.find((record) => record.event === "tool_result" && record.toolCallId === toolCallId);
}

export function bashResult(run: HostRun): ProbeRecord | undefined {
  return run.records.find((record) => record.event === "tool_result" && record.toolName === "bash");
}

export function recallResult(run: HostRun): ProbeRecord | undefined {
  return run.records.find((record) => record.event === "tool_result" && record.toolName === "recall");
}

/** Lines of a marker file a script appends to, so "ran exactly once" is observable. */
export async function markerLines(path: string): Promise<string[]> {
  try {
    const text = await readFile(path, "utf8");
    return text.split("\n").filter((line) => line.length > 0);
  } catch {
    return [];
  }
}
