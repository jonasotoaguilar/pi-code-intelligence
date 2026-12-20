/**
 * One shared real-host harness for the integration suites.
 *
 * Every suite that needs the installed `@earendil-works/pi-coding-agent` starts it here, so the
 * launch arguments, the isolation, the timeouts and the kill path exist once:
 *
 * - {@link runTextHost} is the one-shot `--mode text` run the probe suites drive;
 * - {@link startHost} is the `--mode rpc` session: it sends the scripted commands, frames the
 *   protocol records and collects the probe's JSONL observations;
 * - {@link runProcess} is the only process runner. Each run is bounded by a timeout, killed as a
 *   whole process group when it times out, is aborted or fails, and only ever starts inside a
 *   `mkdtemp` root a caller created with {@link makeScratch} and removes afterwards.
 *
 * No run reaches a network or a paid model: the probe extension registers the in-process scripted
 * provider, `PI_OFFLINE=1` is set and the child environment is the caller's minus every harness
 * signal. An inherited `PI_CODING_AGENT_DIR`, a Gentle Shell child marker or a quiet-tools switch
 * would silently change the host under test, so only what the caller passes explicitly reaches it.
 */

import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createLineFramer, type RpcRecord } from "../../../benchmarks/agents/rpc.ts";
import { writeRunBundle, type BundleRecordInput, type RunBundleOptions } from "./run-bundle.ts";

export type { RpcRecord } from "../../../benchmarks/agents/rpc.ts";
export type { BundleRecordInput, RunBundleOptions } from "./run-bundle.ts";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** The repository's own Pi 1.8.0 bundle, so a run cannot pick up a different global install. */
const PINNED_HOST_BUNDLE = join(
  PACKAGE_ROOT,
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "dist",
  "bundle",
  "cli.js",
);

const MAX_STDERR_BYTES = 8_000;
const VERSION_TIMEOUT_MS = 30_000;
const DEFAULT_TEXT_TIMEOUT_MS = 120_000;
const DEFAULT_WAIT_TIMEOUT_MS = 90_000;
const DEFAULT_EXIT_TIMEOUT_MS = 15_000;

/** Variables that would let this session's own harness leak into the host under test. */
const SANITIZED_ENV = [
  "PI_CODING_AGENT_DIR",
  // Which application hosts the runner: a child must be told, never inherit it. A case that
  // needs it (the gate, provenance) sets it explicitly.
  "PI_PROGRAM_STATUS_APP",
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

/** The environment the host under test gets: the caller's, minus every harness signal. */
export function childEnvironment(overrides: Readonly<Record<string, string | undefined>> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of SANITIZED_ENV) delete env[name];
  return { ...env, PI_OFFLINE: "1", ...overrides };
}

// --- scratch roots -----------------------------------------------------------

/** Refuses any external command whose cwd is not inside the OS temp directory. */
export function assertTempPath(path: string): void {
  const root = resolve(tmpdir());
  const candidate = resolve(path);
  assert.ok(
    candidate === root || candidate.startsWith(`${root}/`),
    `refusing to run an external tool outside the OS temp directory: ${candidate}`,
  );
}

export interface Scratch {
  readonly root: string;
  path(...segments: string[]): string;
  dispose(): void;
}

/** A fresh `mkdtemp` root with a matching disposer; every path it hands out is asserted first. */
export function makeScratch(prefix: string): Scratch {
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

/** Removes a scratch root created with {@link makeScratch} from asynchronous teardown. */
export async function removeRoot(root: string): Promise<void> {
  assertTempPath(root);
  await rm(root, { recursive: true, force: true });
}

// --- process running ---------------------------------------------------------

export interface ProcessOutcome {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  /** True when the caller's abort signal is what ended the run. */
  readonly aborted: boolean;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
}

/** The same outcome with the streams decoded, for the drivers that assert on text. */
export interface TextProcessOutcome {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export function textOutcome(outcome: ProcessOutcome): TextProcessOutcome {
  return { ...outcome, stdout: outcome.stdout.toString("utf8"), stderr: outcome.stderr.toString("utf8") };
}

export interface RunOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv | Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
  /** Kill the whole process group, so background children cannot hold the pipes (default true). */
  readonly killTree?: boolean;
  /** Aborting kills the run and resolves it with `aborted: true`. */
  readonly signal?: AbortSignal;
}

/**
 * The one process runner: bounded by `timeoutMs`, killed as a whole process group on timeout or
 * abort, and rejecting only when the command itself cannot be started.
 */
export function runProcess(
  command: string,
  args: readonly string[],
  options: RunOptions,
): Promise<ProcessOutcome> {
  return new Promise((resolvePromise, rejectPromise) => {
    const detached = options.killTree !== false;
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const kill = (): void => {
      if (detached && child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
          return;
        } catch {
          // The group is already gone; the direct child may still be alive.
        }
      }
      child.kill("SIGKILL");
    };

    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));

    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, options.timeoutMs);

    const onAbort = (): void => {
      aborted = true;
      kill();
    };
    if (options.signal?.aborted === true) {
      onAbort();
    } else {
      options.signal?.addEventListener("abort", onAbort, { once: true });
    }

    const settle = (exitCode: number | null, signal: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolvePromise({
        exitCode,
        signal,
        timedOut,
        aborted,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      });
    };

    child.once("error", (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      rejectPromise(error);
    });
    child.once("close", (code, signal) => settle(code, signal));
  });
}

// --- host discovery ----------------------------------------------------------

export interface HostBinary {
  readonly command: string;
  readonly prefix: readonly string[];
  readonly version: string;
}

/** The version line of a host executable, or `undefined` when it cannot run. */
export function hostVersion(command: string, prefix: readonly string[] = []): string | undefined {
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

export interface FindHostOptions {
  /** Environment variable that names a host binary and overrides the pinned one. */
  readonly overrideEnv?: string;
}

/**
 * The pinned host, the `overrideEnv` binary, or a `pi` on `PATH`; `undefined` when none can run.
 * The override is authoritative, so pointing it at a broken binary skips every host case exactly
 * as a machine without the pinned host would.
 */
export function findHost(options: FindHostOptions = {}): HostBinary | undefined {
  const overrideName = options.overrideEnv;
  const override = overrideName === undefined ? undefined : process.env[overrideName];
  if (override !== undefined && override.length > 0) {
    const version = hostVersion(override);
    return version === undefined ? undefined : { command: override, prefix: [], version };
  }
  if (existsSync(PINNED_HOST_BUNDLE)) {
    const version = hostVersion(process.execPath, [PINNED_HOST_BUNDLE]);
    if (version !== undefined) {
      return { command: process.execPath, prefix: [PINNED_HOST_BUNDLE], version };
    }
  }
  const version = hostVersion("pi");
  return version === undefined ? undefined : { command: "pi", prefix: [], version };
}

/** Executable candidates for `name` on `PATH`, in `PATH` order. */
export function pathCandidates(name: string): string[] {
  const found: string[] = [];
  for (const entry of (process.env["PATH"] ?? "").split(":")) {
    if (entry.length === 0) continue;
    const candidate = join(entry, name);
    if (existsSync(candidate)) found.push(candidate);
  }
  return found;
}

/** The first candidate that answers `--version`, so a filtered `PATH` can still start a host. */
export async function findRunnableBinary(
  candidates: readonly string[],
): Promise<string | undefined> {
  for (const candidate of candidates) {
    try {
      const outcome = await runProcess(candidate, ["--version"], {
        cwd: tmpdir(),
        env: process.env,
        timeoutMs: VERSION_TIMEOUT_MS,
      });
      if (outcome.exitCode === 0 && !outcome.timedOut) return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}

// --- scripted one-shot host run ----------------------------------------------

/** The line-delimited record file a probe extension writes. */
export function readRecords<TRecord>(path: string): TRecord[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as TRecord);
}

export interface ScriptedProvider {
  readonly provider: string;
  readonly model: string;
}

export interface ScriptedHostInput {
  /** Executable that starts the host. */
  readonly binary: string;
  /** Probe extension the host loads first; it registers the scripted provider. */
  readonly probe: string;
  /** Extra `-e` paths, in the order the host must load them, after the probe extension. */
  readonly extensionPaths?: readonly string[];
  /** The probe plan, serialized to `<runDir>/plan.json`. */
  readonly plan: unknown;
  /** Environment variable carrying the plan path to the probe. */
  readonly planEnv: string;
  /** Environment variable carrying the observation path to the probe. */
  readonly outEnv: string;
  readonly provider: ScriptedProvider;
  readonly agentDir: string;
  /** The checkout the host and its tools run in. */
  readonly workDir: string;
  /** Directory the plan and observation files are written to. */
  readonly runDir: string;
  /** The `-p` prompt text. */
  readonly prompt: string;
  /** `--tools` value; omitted keeps Pi's default selection. */
  readonly tools?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** Written to `<agentDir>/code-intelligence/config.json` when present. */
  readonly config?: unknown;
  /**
   * Opt-in run bundle (see `./run-bundle.ts`): when given, a bounded sanitized NDJSON bundle is
   * written to `bundle.dir` on completion and as a partial on timeout/abort/spawn error.
   * Omitted (the default) writes no bundle anywhere.
   */
  readonly bundle?: RunBundleOptions;
}

export interface ScriptedHostRun {
  readonly outcome: ProcessOutcome;
  readonly planPath: string;
  readonly outPath: string;
  /** Where the opt-in bundle was written; `undefined` when not requested or the write failed. */
  readonly bundlePath?: string;
}

/**
 * One `--mode text` run: isolated agent dir, offline, scripted provider, plan and observation file
 * inside `runDir`.
 */
export async function runTextHost(input: ScriptedHostInput): Promise<ScriptedHostRun> {
  mkdirSync(input.runDir, { recursive: true });
  const planPath = join(input.runDir, "plan.json");
  const outPath = join(input.runDir, "observations.jsonl");
  writeFileSync(planPath, JSON.stringify(input.plan), "utf8");
  writeFileSync(outPath, "", "utf8");
  writeHostConfig(input.agentDir, input.config);

  const args = [
    "-e",
    input.probe,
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
    input.provider.provider,
    "--model",
    input.provider.model,
    ...(input.tools === undefined ? [] : ["--tools", input.tools]),
    "-p",
    input.prompt,
    "--mode",
    "text",
  ];

  const timeoutMs = input.timeoutMs ?? DEFAULT_TEXT_TIMEOUT_MS;
  const childEnv = childEnvironment({
    [input.planEnv]: planPath,
    [input.outEnv]: outPath,
    ...input.env,
  });
  const startedAtMs = Date.now();

  const writeBundle = (fields: {
    status: string;
    complete: boolean;
    outcome?: ProcessOutcome;
    error?: unknown;
  }): string | undefined => {
    if (input.bundle === undefined) return undefined;
    let observations: unknown[] = [];
    try {
      observations = readRecords(outPath);
    } catch {
      observations = [];
    }
    const records: BundleRecordInput[] = observations.map((data) => ({ source: "observation", data }));
    const stdout = fields.outcome?.stdout.toString("utf8") ?? "";
    const stderr = fields.outcome?.stderr.toString("utf8") ?? "";
    if (stdout.length > 0) records.push({ source: "stdout", data: stdout });
    if (stderr.length > 0) records.push({ source: "stderr", data: stderr });
    return writeRunBundle({
      options: input.bundle,
      startedAtMs,
      metadata: {
        mode: "text",
        // No argv: it carries the `-p` prompt text, which must never enter a bundle.
        command: input.binary.split("/").pop() ?? input.binary,
        provider: input.provider.provider,
        model: input.provider.model,
        tools: input.tools ?? null,
        extensions: 1 + (input.extensionPaths?.length ?? 0),
        timeoutMs,
        // Environment variable names only — values never enter a bundle.
        envNames: Object.keys(childEnv).sort(),
      },
      records,
      outcome: {
        complete: fields.complete,
        status: fields.status,
        ...(fields.outcome === undefined
          ? {}
          : {
              exitCode: fields.outcome.exitCode,
              signal: fields.outcome.signal,
              timedOut: fields.outcome.timedOut,
              aborted: fields.outcome.aborted,
            }),
        ...(fields.error === undefined
          ? {}
          : { error: fields.error instanceof Error ? fields.error.message : String(fields.error) }),
        durationMs: Date.now() - startedAtMs,
      },
    });
  };

  let outcome: ProcessOutcome;
  try {
    outcome = await runProcess(input.binary, args, {
      cwd: input.workDir,
      env: childEnv,
      timeoutMs,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
  } catch (error) {
    writeBundle({ status: "error", complete: false, error });
    throw error;
  }
  const bundlePath = writeBundle({
    status: outcome.timedOut ? "timeout" : outcome.aborted ? "aborted" : "completed",
    complete: !(outcome.timedOut || outcome.aborted),
    outcome,
  });

  return { outcome, planPath, outPath, ...(bundlePath === undefined ? {} : { bundlePath }) };
}

function writeHostConfig(agentDir: string, config: unknown): void {
  if (config === undefined) return;
  const configDirectory = join(agentDir, "code-intelligence");
  mkdirSync(configDirectory, { recursive: true });
  writeFileSync(join(configDirectory, "config.json"), JSON.stringify(config), "utf8");
}

// --- scripted RPC session ----------------------------------------------------

export interface SessionInput {
  readonly host: HostBinary;
  readonly scratch: Scratch;
  /** Probe extension, loaded first unless `probeFirst` is false; it registers the provider. */
  readonly probe: string;
  /** The probe plan, serialized to `<scratch>/run/plan.json`. */
  readonly plan: unknown;
  readonly planEnv: string;
  readonly outEnv: string;
  readonly provider: ScriptedProvider;
  /** Extension modules in load order; the probe extension leads unless `probeFirst` is false. */
  readonly neighbors?: readonly string[];
  /** `false` loads the neighbor extensions before the probe extension. */
  readonly probeFirst?: boolean;
  /** Probe environment variables the suite names. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** `--tools` value; defaults to `read`. */
  readonly tools?: string;
  /** `false` keeps the session in memory, which rules out `fork` and persisted-session switches. */
  readonly persisted?: boolean;
  /** Written to `<agentDir>/settings.json` when present. */
  readonly settings?: unknown;
  /** Fixture files created inside the work directory before the host starts. */
  readonly files?: Readonly<Record<string, string>>;
  /** Bound for one protocol wait; the host is killed when it elapses. */
  readonly waitTimeoutMs?: number;
  /** Bound for a clean exit before the harness escalates to `SIGKILL`. */
  readonly exitTimeoutMs?: number;
  /** Aborting kills the host and fails every pending wait. */
  readonly signal?: AbortSignal;
  /**
   * Opt-in run bundle (see `./run-bundle.ts`): when given, a partial bundle is flushed when the
   * host is killed (timeout/abort) and a final one on `close()`. Omitted writes nothing.
   */
  readonly bundle?: RunBundleOptions;
}

interface Waiter {
  readonly fromIndex: number;
  readonly predicate: (record: RpcRecord) => boolean;
  readonly resolve: () => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * One isolated `--mode rpc` host: one JSON command per stdin line, one JSON record per stdout
 * line. Every wait is bounded; a wait that times out kills the host before it throws, so a failed
 * case cannot leave a child behind.
 */
export class HostSession<TRecord = unknown> {
  readonly outPath: string;
  readonly workDir: string;

  private readonly child: ChildProcess;
  private readonly received: RpcRecord[] = [];
  private readonly pending = new Set<Waiter>();
  private readonly waitTimeoutMs: number;
  private readonly exitTimeoutMs: number;
  private stderrText = "";
  private exitCodeValue: number | null | undefined;
  private readonly bundleOptions?: RunBundleOptions;
  private readonly bundleMetadata?: Readonly<Record<string, unknown>>;
  private readonly startedAtMs = Date.now();

  constructor(input: {
    child: ChildProcess;
    outPath: string;
    workDir: string;
    waitTimeoutMs: number;
    exitTimeoutMs: number;
    bundle?: { options: RunBundleOptions; metadata: Readonly<Record<string, unknown>> };
  }) {
    this.child = input.child;
    this.outPath = input.outPath;
    this.workDir = input.workDir;
    this.waitTimeoutMs = input.waitTimeoutMs;
    this.exitTimeoutMs = input.exitTimeoutMs;
    this.bundleOptions = input.bundle?.options;
    this.bundleMetadata = input.bundle?.metadata;

    const { stdout, stderr } = this.child;
    if (stdout === null || stderr === null) {
      throw new Error("the host was spawned without pipes");
    }
    stdout.setEncoding("utf8");
    stderr.setEncoding("utf8");
    const push = createLineFramer((record) => {
      const index = this.received.length;
      this.received.push(record);
      for (const waiter of [...this.pending]) {
        if (index < waiter.fromIndex) continue;
        if (!waiter.predicate(record)) continue;
        this.pending.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
    });
    stdout.on("data", (chunk: string) => push(chunk));
    stderr.on("data", (chunk: string) => {
      this.stderrText = `${this.stderrText}${chunk}`.slice(-MAX_STDERR_BYTES);
    });
    this.child.once("close", (code) => {
      this.exitCodeValue = code;
      for (const waiter of [...this.pending]) {
        this.pending.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
    });
  }

  /** Every protocol record received so far, in order. */
  get records(): readonly RpcRecord[] {
    return this.received;
  }

  /** The child's exit code, or `undefined` while it is still running. */
  get exitCode(): number | null | undefined {
    return this.exitCodeValue;
  }

  /** Every probe observation written so far, parsed from the JSONL file. */
  observations(): TRecord[] {
    try {
      return readRecords<TRecord>(this.outPath);
    } catch {
      return [];
    }
  }

  send(command: unknown): void {
    const stdin = this.child.stdin;
    if (stdin === null) {
      throw new Error("the host has no stdin");
    }
    stdin.write(`${JSON.stringify(command)}\n`);
  }

  /**
   * Resolves when a record matching `predicate` arrives after `fromIndex`; the wait is bounded by
   * `timeoutMs` and the host is killed when it elapses.
   */
  async waitFrom(
    fromIndex: number,
    predicate: (record: RpcRecord) => boolean,
    label: string,
    timeoutMs = this.waitTimeoutMs,
  ): Promise<RpcRecord> {
    for (let index = fromIndex; index < this.received.length; index += 1) {
      const record = this.received[index];
      if (record !== undefined && predicate(record)) return record;
    }
    await new Promise<void>((resolveWait, rejectWait) => {
      const timer = setTimeout(() => {
        this.pending.delete(waiter);
        this.kill();
        rejectWait(
          new Error(
            `timed out after ${String(timeoutMs)}ms waiting for ${label}; stderr: ${this.stderrText.slice(-2_000)}`,
          ),
        );
      }, timeoutMs);
      const waiter: Waiter = {
        fromIndex,
        predicate,
        resolve: () => {
          clearTimeout(timer);
          resolveWait();
        },
        timer,
      };
      this.pending.add(waiter);
    });
    const match = this.received.slice(fromIndex).find(predicate);
    if (match === undefined) {
      throw new Error(`the host exited before ${label}; stderr: ${this.stderrText.slice(-2_000)}`);
    }
    return match;
  }

  /** Waits for the next record matching `predicate`, bounded by `timeoutMs`. */
  async waitFor(
    predicate: (record: RpcRecord) => boolean,
    label: string,
    timeoutMs?: number,
  ): Promise<RpcRecord> {
    return await this.waitFrom(this.received.length, predicate, label, timeoutMs);
  }

  /** Sends an RPC command and resolves with its `response` record. */
  async command(command: { type: string } & Record<string, unknown>): Promise<RpcRecord> {
    const fromIndex = this.received.length;
    this.send(command);
    return await this.waitFrom(
      fromIndex,
      (record) => record.type === "response" && record["command"] === command.type,
      `${command.type} response`,
    );
  }

  /** Sends a prompt, waits for its response and then for the run to settle. */
  async prompt(message: string): Promise<void> {
    const fromIndex = this.received.length;
    const response = await this.command({ type: "prompt", message });
    if (response["success"] !== true) {
      throw new Error(`prompt was rejected: ${JSON.stringify(response)}`);
    }
    await this.waitFrom(fromIndex, (record) => record.type === "agent_settled", "agent_settled");
  }

  /** Resolves with the child's exit code once it has exited. */
  async waitForExit(timeoutMs = this.exitTimeoutMs): Promise<number | null> {
    if (this.exitCodeValue !== undefined) return this.exitCodeValue;
    await new Promise<void>((resolveExit, rejectExit) => {
      const timer = setTimeout(() => {
        rejectExit(new Error(`the host did not exit within ${String(timeoutMs)}ms`));
      }, timeoutMs);
      this.child.once("close", () => {
        clearTimeout(timer);
        resolveExit();
      });
    });
    return this.exitCodeValue ?? null;
  }

  /** Best-effort partial/final bundle flush; a no-op without the opt-in. Never throws. */
  private flushBundle(status: string, complete: boolean): void {
    if (this.bundleOptions === undefined) return;
    const records: BundleRecordInput[] = [
      ...this.received.map((data) => ({ source: "rpc" as const, data })),
      ...this.observations().map((data) => ({ source: "observation" as const, data })),
    ];
    writeRunBundle({
      options: this.bundleOptions,
      startedAtMs: this.startedAtMs,
      metadata: this.bundleMetadata ?? {},
      records,
      outcome: {
        complete,
        status,
        exitCode: this.exitCodeValue ?? null,
        durationMs: Date.now() - this.startedAtMs,
      },
    });
  }

  /** Kills the host process group; pending waits then fail with the exit diagnostic. */
  kill(): void {
    if (this.exitCodeValue !== undefined) return;
    const pid = this.child.pid;
    if (pid !== undefined) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // The group is gone; fall through to the direct child.
        this.child.kill("SIGKILL");
      }
    } else {
      this.child.kill("SIGKILL");
    }
    this.flushBundle("killed", false);
  }

  async close(): Promise<void> {
    if (this.exitCodeValue === undefined) {
      this.child.stdin?.end();
      await Promise.race([
        new Promise<void>((resolveExit) => {
          if (this.exitCodeValue !== undefined) {
            resolveExit();
            return;
          }
          this.child.once("close", () => resolveExit());
        }),
        new Promise<void>((resolveSleep) => {
          const timer = setTimeout(resolveSleep, this.exitTimeoutMs);
          timer.unref?.();
        }),
      ]);
      if (this.exitCodeValue === undefined) this.kill();
    }
    for (const waiter of [...this.pending]) {
      this.pending.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
    this.flushBundle("closed", this.exitCodeValue === 0);
  }
}

/** Starts one isolated `--mode rpc` host and returns the session handle. */
export async function startHost<TRecord = unknown>(input: SessionInput): Promise<HostSession<TRecord>> {
  const runDir = input.scratch.path("run");
  const workDir = input.scratch.path("work");
  const agentDir = input.scratch.path("agent");
  const home = input.scratch.path("home");
  const temp = input.scratch.path("tmp");
  for (const directory of [runDir, workDir, agentDir, home, temp]) {
    assertTempPath(directory);
    mkdirSync(directory, { recursive: true });
  }
  for (const [name, content] of Object.entries(input.files ?? {})) {
    writeFileSync(join(workDir, name), content, "utf8");
  }
  const planPath = join(runDir, "plan.json");
  const outPath = join(runDir, "observations.jsonl");
  writeFileSync(planPath, JSON.stringify(input.plan), "utf8");
  writeFileSync(outPath, "", "utf8");
  if (input.settings !== undefined) {
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify(input.settings), "utf8");
  }
  const neighbors = (input.neighbors ?? []).flatMap((path) => ["-e", path]);
  const extensionArgs =
    input.probeFirst === false
      ? [...neighbors, "-e", input.probe]
      : ["-e", input.probe, ...neighbors];

  const args = [
    "--mode",
    "rpc",
    ...(input.persisted === true ? [] : ["--no-session"]),
    "--agent-dir",
    agentDir,
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--no-themes",
    "--offline",
    "-na",
    "--provider",
    input.provider.provider,
    "--model",
    input.provider.model,
    "--tools",
    input.tools ?? "read",
    ...extensionArgs,
  ];

  const env = childEnvironment({
    HOME: home,
    TMPDIR: temp,
    LANG: "C",
    NO_COLOR: "1",
    [input.planEnv]: planPath,
    [input.outEnv]: outPath,
    ...input.env,
  });

  const child = spawn(input.host.command, [...input.host.prefix, ...args], {
    cwd: workDir,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  if (input.bundle !== undefined) {
    // A spawn failure otherwise surfaces as an uncaught 'error' event before any session
    // exists to flush a bundle. Write the partial bundle first, then rethrow so the
    // baseline diagnostic/exit behavior is preserved exactly.
    const bundleOptions = input.bundle;
    child.once("error", (error: Error) => {
      writeRunBundle({
        options: bundleOptions,
        metadata: {
          mode: "rpc",
          command: input.host.command.split("/").pop() ?? input.host.command,
          provider: input.provider.provider,
          model: input.provider.model,
          tools: input.tools ?? "read",
          envNames: Object.keys(env).sort(),
        },
        records: [],
        outcome: { complete: false, status: "error", error: error.message },
      });
      throw error;
    });
  }

  const session = new HostSession<TRecord>({
    child,
    outPath,
    workDir,
    waitTimeoutMs: input.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS,
    exitTimeoutMs: input.exitTimeoutMs ?? DEFAULT_EXIT_TIMEOUT_MS,
    ...(input.bundle === undefined
      ? {}
      : {
          bundle: {
            options: input.bundle,
            metadata: {
              mode: "rpc",
              // No argv: bundles carry only non-sensitive command/mode fields.
              command: input.host.command.split("/").pop() ?? input.host.command,
              provider: input.provider.provider,
              model: input.provider.model,
              tools: input.tools ?? "read",
              envNames: Object.keys(env).sort(),
            },
          },
        }),
  });
  if (input.signal?.aborted === true) {
    session.kill();
  } else {
    input.signal?.addEventListener("abort", () => session.kill(), { once: true });
  }
  return session;
}
