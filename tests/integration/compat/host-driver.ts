/**
 * Driver for the Gentle Shell compatibility probe: one real Pi process per run, with an
 * isolated `--agent-dir`, an offline faux provider and a fresh scratch root.
 *
 * Every run sanitizes the parent environment first. The probe suite may itself run inside a
 * Gentle Shell child session, and an inherited `PI_CODING_AGENT_DIR`,
 * `GENTLE_SHELL_CHILD_PACKAGE_INJECTION` or child marker would silently change the host under
 * test. Only what the caller passes explicitly reaches the child.
 */

import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  OUT_ENV,
  PLAN_ENV,
  PROBE_MODEL,
  PROBE_PROVIDER,
  WIRING_ENV,
  type CompatProbePlan,
  type ProbeRecord,
} from "./probe-extension.ts";

export const PROBE_EXTENSION = fileURLToPath(new URL("./probe-extension.ts", import.meta.url));

const HOST_TIMEOUT_MS = 120_000;

/** Variables that would let this session's own harness leak into the host under test. */
const SANITIZED_ENV = [
  "PI_CODING_AGENT_DIR",
  "GENTLE_PI_AGENT_HOME",
  "GENTLE_SHELL_CONFIG_HOME",
  "GENTLE_SHELL_USER_PI_HOME",
  "GENTLE_SHELL_CHILD_PACKAGE_INJECTION",
  "GENTLE_PI_AGENTS_CHILD",
  "GENTLE_PI_AGENTS_CHILD_JOBS",
  "GENTLE_PI_AGENTS_REQUESTED_TOOLS",
  "GENTLE_PI_AGENTS_NO_SKILLS_CATALOG",
  "GENTLE_PI_AGENTS_OWNED_IPC",
  "GENTLE_PI_AGENTS_PARENT_PERMISSION_FD",
  "GENTLE_PI_SDD_REMEDIATION_PLAN",
  "GENTLE_PI_RESEARCH_SELECTION",
  "GENTLE_PI_VERIFIER_PREPARER",
  "GENTLE_PI_VERIFIER_PROBE_RUNNER",
  "GENTLE_PI_QUIET_TOOLS",
  "PRETTY_DISABLE_TOOLS",
];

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
  workDir: string;
  scratchDir: string;
  plan: CompatProbePlan;
  /** Extra `-e` paths, in the order the host must load them, after the probe extension. */
  extensionPaths?: string[];
  wiring?: boolean;
  /** Written to `<agentDir>/code-intelligence/config.json` when present. */
  config?: unknown;
  /** `--tools` value; omitted keeps Pi's default selection. */
  tools?: string;
  env?: Record<string, string | undefined>;
}

export interface HostRun {
  outcome: ProcessOutcome;
  records: ProbeRecord[];
  runDir: string;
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

/** The environment the host under test gets: the caller's, minus every harness signal. */
export function childEnvironment(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of SANITIZED_ENV) delete env[name];
  return { ...env, PI_OFFLINE: "1", ...overrides };
}

export async function runHost(input: HostRunInput): Promise<HostRun> {
  const runDir = join(input.scratchDir, "observation");
  await mkdir(runDir, { recursive: true });
  const planPath = join(runDir, "plan.json");
  const outPath = join(runDir, "observations.jsonl");
  await writeFile(planPath, JSON.stringify(input.plan), "utf8");
  await writeFile(outPath, "", "utf8");

  if (input.config !== undefined) {
    const configDirectory = join(input.agentDir, "code-intelligence");
    await mkdir(configDirectory, { recursive: true });
    await writeFile(join(configDirectory, "config.json"), JSON.stringify(input.config), "utf8");
  }

  const args = [
    "-e",
    PROBE_EXTENSION,
    ...(input.extensionPaths ?? []).flatMap((path) => ["-e", path]),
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
    ...(input.tools === undefined ? [] : ["--tools", input.tools]),
    "-p",
    "compat probe",
    "--mode",
    "text",
  ];

  const env = childEnvironment({
    [PLAN_ENV]: planPath,
    [OUT_ENV]: outPath,
    [WIRING_ENV]: input.wiring === true ? "1" : "0",
    ...input.env,
  });

  const outcome = await run(input.binary, args, {
    cwd: input.workDir,
    env,
    timeoutMs: HOST_TIMEOUT_MS,
  });

  const raw = await readFile(outPath, "utf8");
  const records = raw
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as ProbeRecord);
  return { outcome, records, runDir };
}

/** The tool inventory recorded at `session_start`, or an empty list. */
export function inventory(run: HostRun): ToolInventoryEntryList {
  return run.records.find((record) => record.event === "session_start")?.tools ?? [];
}

export type ToolInventoryEntryList = NonNullable<ProbeRecord["tools"]>;

/** The names the host declared active at `session_start`. */
export function activeTools(run: HostRun): readonly string[] {
  return run.records.find((record) => record.event === "session_start")?.activeTools ?? [];
}

/** The inventory entry that owns `name`, or `undefined` when the tool does not exist. */
export function owner(run: HostRun, name: string): ToolInventoryEntryList[number] | undefined {
  return inventory(run).find((entry) => entry.name === name);
}

export function resultOf(run: HostRun, toolCallId: string): ProbeRecord | undefined {
  return run.records.find((record) => record.event === "tool_result" && record.toolCallId === toolCallId);
}
