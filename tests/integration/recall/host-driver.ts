/**
 * Driver for the real-host recall tests: one Pi process per run, one native `/bin/bash` run for
 * comparison, and every scratch path inside a fresh `mkdtemp` root the caller removes.
 *
 * Nothing here contacts a network or a model: the probe extension's faux provider scripts the
 * tool calls, and `pi` runs with an isolated `--agent-dir` so the user's configuration is never
 * read or written.
 */

import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

/** How long one host run may take before the driver kills it. */
const HOST_TIMEOUT_MS = 120_000;

export interface ProcessOutcome {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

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

function run(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<ProcessOutcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    let settled = false;
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    }, options.timeoutMs);
    const settle = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode,
        signal,
        timedOut,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    };
    child.once("error", (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => settle(code, signal));
  });
}

/** The installed `pi` binary, or undefined when it cannot run (the documented skip condition). */
export async function findPi(binary = process.env["PI_SPIKE_PI_BIN"] ?? "pi"): Promise<string | undefined> {
  try {
    const outcome = await run(binary, ["--version"], { cwd: tmpdir(), env: process.env, timeoutMs: 30_000 });
    return outcome.exitCode === 0 && !outcome.timedOut ? binary : undefined;
  } catch {
    return undefined;
  }
}

export async function runHost(input: HostRunInput): Promise<HostRun> {
  await mkdir(input.scratchDir, { recursive: true });
  const planPath = join(input.scratchDir, "plan.json");
  const outPath = join(input.scratchDir, "observations.jsonl");
  await writeFile(planPath, JSON.stringify(input.plan), "utf8");
  await writeFile(outPath, "", "utf8");

  if (input.config !== undefined) {
    const configDirectory = join(input.agentDir, "code-intelligence");
    await mkdir(configDirectory, { recursive: true });
    await writeFile(join(configDirectory, "config.json"), JSON.stringify(input.config), "utf8");
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    [PLAN_ENV]: planPath,
    [OUT_ENV]: outPath,
    [WIRING_ENV]: input.wiring ? "1" : "0",
    PI_OFFLINE: "1",
  };

  const outcome = await run(
    input.binary,
    [
      "-e",
      PROBE_EXTENSION,
      "--agent-dir",
      input.agentDir,
      "--no-session",
      "--no-mcp",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--no-themes",
      "--offline",
      "-na",
      "--provider",
      PROBE_PROVIDER,
      "--model",
      PROBE_MODEL,
      "-p",
      "recall probe",
      "--mode",
      "text",
    ],
    { cwd: input.workDir, env, timeoutMs: HOST_TIMEOUT_MS },
  );

  const raw = await readFile(outPath, "utf8");
  const records = raw
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as ProbeRecord);

  return { outcome, records };
}

/** Runs the same script through plain `/bin/bash -c` in its own directory. */
export async function runNative(workDir: string, script: string): Promise<ProcessOutcome> {
  return run("/bin/bash", ["-c", script], { cwd: workDir, env: { ...process.env }, timeoutMs: 30_000 });
}

export interface CaseRoots {
  root: string;
  agentDir: string;
  workDir: string;
  nativeDir: string;
}

/** A fresh scratch root with the three directories one case needs. */
export async function createRoots(label: string): Promise<CaseRoots> {
  const root = await mkdtemp(join(tmpdir(), `pi-recall-${label}-`));
  const roots: CaseRoots = {
    root,
    agentDir: join(root, "agent"),
    workDir: join(root, "work"),
    nativeDir: join(root, "native"),
  };
  for (const directory of [roots.agentDir, roots.workDir, roots.nativeDir]) {
    await mkdir(directory, { recursive: true });
  }
  return roots;
}

export async function disposeRoot(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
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
