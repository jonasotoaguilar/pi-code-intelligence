/**
 * Real-host harness for the pilot runner (T12): one installed Pi process per cell, an isolated
 * `--agent-dir`, an offline scripted provider and a fresh scratch root.
 *
 * The runner is driven through its public `runPilot` entry point with the production
 * dependencies (`createLiveDependencies`), so the launch arguments, the isolated agent
 * directory, the fixture worktree and the independent verifier are the real ones. Only the RPC
 * child is wrapped, and only to observe the protocol: it is still `spawnRpcChild`.
 *
 * A run never reaches a paid provider. `PI_BIN` points at a launcher script that adds the
 * scripted provider extension and then execs the installed Pi; the plan's model is `faux-1` with
 * `--provider faux`. The child environment is built from scratch (no `process.env` inheritance beyond
 * `PATH`), carries no credential, sets `PI_OFFLINE=1`, and points `HOME` at the scratch root, so
 * neither a real `~/.pi` directory nor a provider key can be reached.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { PI_BIN_ENV, spawnRpcChild, type RpcChild, type RpcLaunch, type RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import { createLiveDependencies, runPilot, type PilotSummary } from "../../../../benchmarks/agents/runner.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import type { AgentTask, ArmDefinition, RunPlan, TaskLimits } from "../../../../benchmarks/agents/types.ts";
import { assertTempPath } from "../../../../benchmarks/agents/workspace.ts";
import {
  FAUX_MODEL,
  FAUX_OUT_ENV,
  FAUX_PLAN_ENV,
  FAUX_PROVIDER,
  type FauxObservation,
  type FauxPlan,
} from "./faux-extension.ts";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const FAUX_EXTENSION = fileURLToPath(new URL("./faux-extension.ts", import.meta.url));

const PINNED_BUNDLE = join(
  PACKAGE_ROOT,
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "dist",
  "bundle",
  "cli.js",
);

/** Diagnostic used by every real-host case when the installed host cannot run. */
export const SKIP_HOST =
  "the installed `pi` host cannot run (`pi --version` failed): real-host pilot cases skipped";

export interface Scratch {
  readonly root: string;
  path(...segments: string[]): string;
  dispose(): void;
}

/** A fresh temp root whose every path is asserted before it is handed out. */
export function makeScratch(prefix = "pi-bench-agents-"): Scratch {
  const root = mkdtempSync(join(tmpdir(), prefix));
  assertTempPath(root);
  return {
    root,
    path(...segments: string[]): string {
      const target = join(root, ...segments);
      assertTempPath(target);
      return target;
    },
    dispose(): void {
      assertTempPath(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export interface HostRuntime {
  /** Executable that starts the host. */
  readonly command: string;
  /** Arguments before the host's own: the pinned CLI bundle, or nothing for a PATH binary. */
  readonly prefix: readonly string[];
  readonly version: string;
}

function hostVersion(command: string, prefix: readonly string[]): string | undefined {
  try {
    const stdout = execFileSync(command, [...prefix, "--version"], {
      encoding: "utf8",
      timeout: 60_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const first = stdout.split("\n")[0]?.trim() ?? "";
    return /^\d+\.\d+\.\d+/.test(first) ? first : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The pinned host: the repository's own Pi 1.8.0 bundle, so a run cannot pick up a different
 * global install. `PI_BENCH_PI_BIN` overrides it, and a bare `pi` on `PATH` is the last resort.
 */
export function findHost(): HostRuntime | undefined {
  const override = process.env["PI_BENCH_PI_BIN"];
  if (override !== undefined && override.length > 0) {
    const version = hostVersion(override, []);
    return version === undefined ? undefined : { command: override, prefix: [], version };
  }
  if (existsSync(PINNED_BUNDLE)) {
    const version = hostVersion(process.execPath, [PINNED_BUNDLE]);
    if (version !== undefined) {
      return { command: process.execPath, prefix: [PINNED_BUNDLE], version };
    }
  }
  const version = hostVersion("pi", []);
  return version === undefined ? undefined : { command: "pi", prefix: [], version };
}

function shellQuote(value: string): string {
  assert.ok(!value.includes("\n") && !value.includes('"'), `unquotable path: ${value}`);
  return `"${value}"`;
}

/**
 * Launcher used as `PI_BIN`. It adds the scripted provider extension before the runner's own
 * arguments and then execs the pinned host, so the only model the child can resolve is the local
 * faux provider; the runner's model/provider arguments are passed through unchanged.
 */
export function writeLauncher(scratch: Scratch, host: HostRuntime): string {
  const launcher = scratch.path("pi-scripted-host");
  const exec = [host.command, ...host.prefix, "-e", FAUX_EXTENSION].map(shellQuote).join(" ");
  writeFileSync(
    launcher,
    [
      "#!/bin/sh",
      "# Scripted host for the pilot runner tests: the local faux provider is the only model",
      "# this process can reach; no credential is present in its environment.",
      `exec ${exec} "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(launcher, 0o755);
  assertTempPath(launcher);
  return launcher;
}

export interface FauxEnvironmentInput {
  readonly scratch: Scratch;
  readonly launcher: string;
  readonly planPath: string;
  readonly outPath: string;
  readonly extra?: Readonly<Record<string, string | undefined>>;
}

/** The child environment: minimal, offline, credential-free and rooted in the scratch dir. */
export function fauxEnvironment(input: FauxEnvironmentInput): Record<string, string> {
  const home = input.scratch.path("home");
  const temp = input.scratch.path("tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(temp, { recursive: true });
  const env: Record<string, string> = {
    PATH: process.env["PATH"] ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    TMPDIR: temp,
    LANG: "C",
    NO_COLOR: "1",
    PI_OFFLINE: "1",
    [PI_BIN_ENV]: input.launcher,
    [FAUX_PLAN_ENV]: input.planPath,
    [FAUX_OUT_ENV]: input.outPath,
  };
  for (const [key, value] of Object.entries(input.extra ?? {})) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

export interface LaunchCapture {
  readonly launch: RpcLaunch;
  /** Every protocol record the real host wrote, in order. */
  readonly records: RpcRecord[];
  /** Every command the runner sent, in order. */
  readonly sends: unknown[];
  stderr(): string;
}

function capturingLauncher(captures: LaunchCapture[]): (launch: RpcLaunch) => RpcChild {
  return (launch: RpcLaunch): RpcChild => {
    const child = spawnRpcChild(launch);
    const capture: LaunchCapture = {
      launch,
      records: [],
      sends: [],
      stderr: () => child.stderr(),
    };
    child.onRecord((record) => {
      capture.records.push(record);
    });
    captures.push(capture);
    return {
      send(command: unknown): void {
        capture.sends.push(command);
        child.send(command);
      },
      close(): void {
        child.close();
      },
      onRecord(listener): void {
        child.onRecord(listener);
      },
      onExit(listener): void {
        child.onExit(listener);
      },
      stderr: () => child.stderr(),
      kill(): void {
        child.kill();
      },
    };
  };
}

export interface HostPilotInput {
  readonly scratch: Scratch;
  readonly plan: RunPlan;
  readonly fauxPlan: FauxPlan;
  readonly maxAttempts: number;
  readonly budgetUsd?: number;
  readonly budgetTokens?: number;
  readonly extraEnv?: Readonly<Record<string, string | undefined>>;
  /** Replaces the scripted host launcher; used only to prove the kill escalation. */
  readonly piBin?: string;
}

export interface HostPilotResult {
  readonly summary: PilotSummary;
  readonly launches: readonly LaunchCapture[];
  readonly observations: readonly FauxObservation[];
}

/** Runs the pilot's real cell path against the scripted host. */
export async function runHostPilot(
  input: HostPilotInput,
  host: HostRuntime,
): Promise<HostPilotResult> {
  const planPath = input.scratch.path("faux-plan.json");
  const outPath = input.scratch.path("faux-observations.jsonl");
  writeFileSync(planPath, JSON.stringify(input.fauxPlan, null, 2));
  writeFileSync(outPath, "");
  const launcher = input.piBin ?? writeLauncher(input.scratch, host);
  const outDir = input.scratch.path("out");
  mkdirSync(outDir, { recursive: true });

  const launches: LaunchCapture[] = [];
  const deps = { ...createLiveDependencies(), launch: capturingLauncher(launches) };
  const summary = await runPilot(
    {
      plan: input.plan,
      maxAttempts: input.maxAttempts,
      ...(input.budgetUsd === undefined ? {} : { budgetUsd: input.budgetUsd }),
      ...(input.budgetTokens === undefined ? {} : { budgetTokens: input.budgetTokens }),
      outDir,
      env: fauxEnvironment({
        scratch: input.scratch,
        launcher,
        planPath,
        outPath,
        ...(input.extraEnv === undefined ? {} : { extra: input.extraEnv }),
      }),
    },
    deps,
  );

  return {
    summary,
    launches,
    observations: readObservations(outPath),
  };
}

export interface DirectHostInput {
  readonly scratch: Scratch;
  /** Complete host arguments; the launcher adds the scripted provider extension. */
  readonly args: readonly string[];
  readonly fauxPlan: FauxPlan;
  readonly prompt?: string;
  readonly extraEnv?: Readonly<Record<string, string | undefined>>;
}

export interface DirectHostResult {
  readonly records: readonly RpcRecord[];
  readonly observations: readonly FauxObservation[];
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly stderr: string;
}

const DIRECT_SETTLE_TIMEOUT_MS = 120_000;
const DIRECT_EXIT_TIMEOUT_MS = 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolveSleep) => {
    const timer = setTimeout(resolveSleep, ms);
    timer.unref?.();
  });
}

/**
 * One raw RPC host run, driven exactly like the runner drives it but without the runner's metric
 * extraction or tool guard, so Pi's own behaviour at a given argument vector can be observed.
 */
export async function runDirectHost(
  input: DirectHostInput,
  host: HostRuntime,
): Promise<DirectHostResult> {
  const planPath = input.scratch.path("faux-plan.json");
  const outPath = input.scratch.path("faux-observations.jsonl");
  writeFileSync(planPath, JSON.stringify(input.fauxPlan, null, 2));
  writeFileSync(outPath, "");
  const launcher = writeLauncher(input.scratch, host);
  const workDir = input.scratch.path("work");
  mkdirSync(workDir, { recursive: true });

  const child = spawnRpcChild({
    command: launcher,
    args: [...input.args],
    cwd: workDir,
    env: fauxEnvironment({
      scratch: input.scratch,
      launcher,
      planPath,
      outPath,
      ...(input.extraEnv === undefined ? {} : { extra: input.extraEnv }),
    }),
  });

  const records: RpcRecord[] = [];
  let exitCode: number | null = null;
  let timedOut = false;
  let resolveSettled: (() => void) | undefined;
  let resolveExit: (() => void) | undefined;
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve;
  });
  const exited = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  child.onRecord((record) => {
    records.push(record);
    if (record.type === "agent_settled") {
      resolveSettled?.();
    }
  });
  child.onExit((code) => {
    exitCode = code;
    resolveExit?.();
    resolveSettled?.();
  });

  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, DIRECT_SETTLE_TIMEOUT_MS);
  timeout.unref?.();

  child.send({ id: "prompt-1", type: "prompt", message: input.prompt ?? "scripted host" });
  await settled;
  clearTimeout(timeout);
  child.close();
  await Promise.race([exited, sleep(DIRECT_EXIT_TIMEOUT_MS)]);

  return {
    records,
    observations: readObservations(outPath),
    exitCode,
    timedOut,
    stderr: child.stderr(),
  };
}

function readObservations(path: string): FauxObservation[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as FauxObservation);
}

/** A corpus task, optionally with the limits a limit case needs. */
export function pilotTask(id: string, limits?: TaskLimits): AgentTask {
  const task = TASKS.find((candidate) => candidate.id === id);
  if (task === undefined) {
    throw new Error(`unknown pilot task ${id}`);
  }
  return limits === undefined ? task : { ...task, limits };
}

/** One planned cell for the scripted host, built by the runner's own plan builder. */
export function singleCellPlan(task: AgentTask, arm: ArmDefinition): RunPlan {
  return buildPlan({
    tasks: [task],
    arms: [arm],
    model: FAUX_MODEL,
    provider: FAUX_PROVIDER,
    thinking: "high",
  });
}

export function recordsOfType(records: readonly RpcRecord[], type: string): RpcRecord[] {
  return records.filter((record) => record.type === type);
}

/** The last response for a command, so a retried command does not hide the final one. */
export function responseFor(records: readonly RpcRecord[], command: string): RpcRecord | undefined {
  const responses = records.filter(
    (record) => record.type === "response" && record["command"] === command,
  );
  return responses[responses.length - 1];
}

/** Assistant `usage` objects as the host reported them on `message_end`. */
export function assistantUsages(records: readonly RpcRecord[]): Record<string, unknown>[] {
  const usages: Record<string, unknown>[] = [];
  for (const record of recordsOfType(records, "message_end")) {
    const message = record["message"];
    if (typeof message !== "object" || message === null) continue;
    const candidate = message as { role?: unknown; usage?: unknown };
    if (candidate.role !== "assistant") continue;
    if (typeof candidate.usage === "object" && candidate.usage !== null) {
      usages.push(candidate.usage as Record<string, unknown>);
    }
  }
  return usages;
}

/** The final active set: `before_agent_start` runs after every extension's `session_start`. */
export function activeTools(observations: readonly FauxObservation[]): string[] {
  const final = observations.find((entry) => entry.event === "before_agent_start");
  const initial = observations.find((entry) => entry.event === "session_start");
  return [...(final?.activeTools ?? initial?.activeTools ?? [])];
}

/** The tool names the host declared to the model in its leading system message. */
export function declaredTools(records: readonly RpcRecord[]): string[] | undefined {
  for (const record of recordsOfType(records, "message_end")) {
    const message = record["message"];
    if (typeof message !== "object" || message === null) continue;
    const candidate = message as { role?: unknown; toolsAdded?: unknown };
    if (candidate.role !== "system" || !Array.isArray(candidate.toolsAdded)) continue;
    const names = candidate.toolsAdded.flatMap((tool) => {
      const name = typeof tool === "object" && tool !== null ? (tool as { name?: unknown }).name : undefined;
      return typeof name === "string" ? [name] : [];
    });
    if (names.length > 0) {
      return names;
    }
  }
  return undefined;
}
