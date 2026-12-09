/**
 * Driver for the real-host `explore` tests: one Pi process per run with an isolated `--agent-dir`,
 * an offline faux provider, and a fresh scratch root the caller removes.
 *
 * Nothing here contacts a network or a model; the fixture worktree is disposable and every
 * external command runs with an explicit cwd inside the OS temp directory.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { OUT_ENV, PLAN_ENV, PROBE_MODEL, PROBE_PROVIDER, WIRING_ENV, type ExploreProbePlan, type ProbeRecord } from "./probe-extension.ts";

export const PROBE_EXTENSION = fileURLToPath(new URL("./probe-extension.ts", import.meta.url));

const HOST_TIMEOUT_MS = 240_000;

export interface ProcessOutcome {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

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
}

export interface HostRun {
  outcome: ProcessOutcome;
  records: ProbeRecord[];
}

function run(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<ProcessOutcome> {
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

/**
 * Absolute path of the installed `pi`, so a run whose `PATH` deliberately lacks a backend still
 * starts the host (the child shell would otherwise resolve `pi` through that filtered PATH).
 */
export async function findPi(binary = process.env["PI_SPIKE_PI_BIN"]): Promise<string | undefined> {
  const candidates = binary === undefined ? pathCandidates("pi") : [binary];
  for (const candidate of candidates) {
    try {
      const outcome = await run(candidate, ["--version"], { cwd: tmpdir(), env: process.env, timeoutMs: 30_000 });
      if (outcome.exitCode === 0 && !outcome.timedOut) {
        return candidate;
      }
    } catch {
      continue;
    }
  }
  return undefined;
}

function pathCandidates(name: string): string[] {
  const found: string[] = [];
  for (const entry of (process.env["PATH"] ?? "").split(":")) {
    if (entry.length === 0) continue;
    const candidate = join(entry, name);
    if (existsSync(candidate)) found.push(candidate);
  }
  return found;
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
    ...(input.pathOverride === undefined ? {} : { PATH: input.pathOverride }),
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
      "explore probe",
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

export interface CaseRoots {
  root: string;
  agentDir: string;
  scratch: string;
}

export async function createCaseRoots(label: string): Promise<CaseRoots> {
  const root = await mkdtemp(join(tmpdir(), `pi-explore-case-${label}-`));
  const roots: CaseRoots = {
    root,
    agentDir: join(root, "agent"),
    scratch: join(root, "scratch"),
  };
  await mkdir(roots.agentDir, { recursive: true });
  await mkdir(roots.scratch, { recursive: true });
  return roots;
}

export async function disposeCaseRoot(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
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
