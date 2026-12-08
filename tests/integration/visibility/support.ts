/**
 * Real-host driver for the context-visibility probe (SPIKE-04): one installed Pi process per
 * case, an isolated `--agent-dir`, a fresh scratch root and a scripted local provider.
 *
 * The host is driven over its own RPC protocol (`--mode rpc`, one JSON command per stdin line,
 * one JSON record per stdout line). No credential is present, `PI_OFFLINE=1` is set, `HOME` and
 * `TMPDIR` point inside the scratch root, and the only model the child can resolve is the
 * in-process provider the probe extension registers, so a run can neither reach a paid model nor
 * the user's real agent directory.
 *
 * Scratch paths go through the compat suite's `assertTempPath` guard, and every suite disposes its
 * own root in teardown.
 */

import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { childEnvironment } from "../compat/host-driver.ts";
import { assertTempPath, makeScratch, type Scratch } from "../compat/support.ts";
import {
  OUT_ENV,
  PLAN_ENV,
  PROBE_MODEL,
  PROBE_PROVIDER,
  type ProbeRecord,
  type VisibilityProbePlan,
} from "./probe-extension.ts";

/** One protocol record as the host writes it: a JSON object with a `type` field. */
export interface RpcRecord {
  readonly type: string;
  readonly [key: string]: unknown;
}

export { assertTempPath, makeScratch, type Scratch };
export type { ProbeRecord, VisibilityProbePlan } from "./probe-extension.ts";

export const PROBE_EXTENSION = fileURLToPath(new URL("./probe-extension.ts", import.meta.url));
export const NEIGHBOR_EXTENSION = fileURLToPath(new URL("./neighbor-extension.ts", import.meta.url));

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PINNED_BUNDLE = join(
  PACKAGE_ROOT,
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "dist",
  "bundle",
  "cli.js",
);

/** Diagnostic used by every real-host case when the pinned host cannot run. */
export const SKIP_HOST =
  "the pinned Pi 1.8.0 host cannot run (its CLI bundle or `pi --version` failed): context-visibility cases skipped";

export interface HostBinary {
  readonly command: string;
  readonly prefix: readonly string[];
  readonly version: string;
}

function versionOf(command: string, prefix: readonly string[]): string | undefined {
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
 * The pinned Pi, `PI_VIS_PI_BIN`, or a `pi` on `PATH`; `undefined` when none can run.
 *
 * `PI_VIS_PI_BIN` is authoritative, so pointing it at a broken binary makes every case skip
 * exactly as it would on a machine without the pinned host.
 */
export function findHost(): HostBinary | undefined {
  const override = process.env["PI_VIS_PI_BIN"];
  if (override !== undefined && override.length > 0) {
    const version = versionOf(override, []);
    return version === undefined ? undefined : { command: override, prefix: [], version };
  }
  if (existsSync(PINNED_BUNDLE)) {
    const version = versionOf(process.execPath, [PINNED_BUNDLE]);
    if (version !== undefined) {
      return { command: process.execPath, prefix: [PINNED_BUNDLE], version };
    }
  }
  const version = versionOf("pi", []);
  return version === undefined ? undefined : { command: "pi", prefix: [], version };
}

/** Incremental JSONL framer: one callback per complete protocol record. */
function createLineFramer(sink: (record: RpcRecord) => void): (chunk: string) => void {
  let buffer = "";
  return (chunk: string): void => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      const trimmed = raw.trim();
      if (trimmed.startsWith("{")) {
        try {
          const value = JSON.parse(trimmed) as unknown;
          if (typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string") {
            sink(value as RpcRecord);
          }
        } catch {
          // A non-protocol diagnostic line is not a record.
        }
      }
      index = buffer.indexOf("\n");
    }
  };
}

export interface SessionInput {
  readonly host: HostBinary;
  readonly scratch: Scratch;
  readonly plan: VisibilityProbePlan;
  /** Extension modules in load order; the probe extension leads unless `probeFirst` is false. */
  readonly neighbors?: readonly string[];
  /** `false` loads the neighbor extensions before the probe extension. */
  readonly probeFirst?: boolean;
  /** Probe/neighbor environment variables (`PI_VIS_*`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** `--tools` value; defaults to `read`. */
  readonly tools?: string;
  /** `false` keeps the session in memory, which rules out `fork` and persisted-session switches. */
  readonly persisted?: boolean;
  /** Written to `<agentDir>/settings.json` when present. */
  readonly settings?: unknown;
  /** Fixture files created inside the work directory before the host starts. */
  readonly files?: Readonly<Record<string, string>>;
}

const WAIT_TIMEOUT_MS = 90_000;
const EXIT_TIMEOUT_MS = 15_000;

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolveSleep) => {
    const timer = setTimeout(resolveSleep, ms);
    timer.unref?.();
  });
}

function extensionArgs(input: SessionInput): string[] {
  const neighbors = (input.neighbors ?? []).flatMap((path) => ["-e", path]);
  return input.probeFirst === false
    ? [...neighbors, "-e", PROBE_EXTENSION]
    : ["-e", PROBE_EXTENSION, ...neighbors];
}

export class HostSession {
  readonly outPath: string;
  private readonly child: ReturnType<typeof spawn>;
  private readonly records: RpcRecord[] = [];
  private readonly waiters: Array<{
    predicate: (record: RpcRecord) => boolean;
    fromIndex: number;
    resolve: () => void;
  }> = [];
  private stderrText = "";
  private exitCode: number | null | undefined;

  constructor(input: { child: ReturnType<typeof spawn>; outPath: string }) {
    this.child = input.child;
    this.outPath = input.outPath;
    const stdout = this.child.stdout;
    const stderr = this.child.stderr;
    if (stdout === null || stderr === null) {
      throw new Error("the host was spawned without pipes");
    }
    stdout.setEncoding("utf8");
    stderr.setEncoding("utf8");
    const push = createLineFramer((record) => {
      const index = this.records.length;
      this.records.push(record);
      for (const waiter of [...this.waiters]) {
        if (index < waiter.fromIndex) continue;
        if (waiter.predicate(record)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve();
        }
      }
    });
    stdout.on("data", (chunk: string) => push(chunk));
    stderr.on("data", (chunk: string) => {
      this.stderrText = `${this.stderrText}${chunk}`.slice(-8_000);
    });
    this.child.once("close", (code) => {
      this.exitCode = code;
      for (const waiter of [...this.waiters]) {
        waiter.resolve();
      }
      this.waiters.length = 0;
    });
  }

  /** Every probe observation written so far, parsed from the JSONL file. */
  observations(): ProbeRecord[] {
    const raw = readFileSync(this.outPath, "utf8");
    return raw
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as ProbeRecord);
  }

  send(command: unknown): void {
    const stdin = this.child.stdin;
    if (stdin === null) {
      throw new Error("the host has no stdin");
    }
    stdin.write(`${JSON.stringify(command)}\n`);
  }

  /** Resolves when a record matching `predicate` arrives after `fromIndex`, or when the host exits. */
  async waitFrom(
    fromIndex: number,
    predicate: (record: RpcRecord) => boolean,
    label: string,
  ): Promise<RpcRecord> {
    for (let index = fromIndex; index < this.records.length; index += 1) {
      const record = this.records[index];
      if (record !== undefined && predicate(record)) return record;
    }
    await new Promise<void>((resolveWait, rejectWait) => {
      const timer = setTimeout(() => {
        const position = this.waiters.findIndex((waiter) => waiter.resolve === onRecord);
        if (position >= 0) this.waiters.splice(position, 1);
        rejectWait(new Error(`timed out waiting for ${label}; stderr: ${this.stderrText.slice(-2_000)}`));
      }, WAIT_TIMEOUT_MS);
      const onRecord = (): void => {
        clearTimeout(timer);
        resolveWait();
      };
      this.waiters.push({ predicate, fromIndex, resolve: onRecord });
    });
    const match = this.records.slice(fromIndex).find(predicate);
    if (match === undefined) {
      throw new Error(`the host exited before ${label}; stderr: ${this.stderrText.slice(-2_000)}`);
    }
    return match;
  }

  /** Sends an RPC command and resolves with its `response` record. */
  async command(command: { type: string } & Record<string, unknown>): Promise<RpcRecord> {
    const fromIndex = this.records.length;
    this.send(command);
    return await this.waitFrom(
      fromIndex,
      (record) => record.type === "response" && record["command"] === command.type,
      `${command.type} response`,
    );
  }

  /** Sends a prompt, waits for the response and then for the run to settle. */
  async prompt(message: string): Promise<void> {
    const fromIndex = this.records.length;
    const response = await this.command({ type: "prompt", message });
    if (response["success"] !== true) {
      throw new Error(`prompt was rejected: ${JSON.stringify(response)}`);
    }
    await this.waitFrom(fromIndex, (record) => record.type === "agent_settled", "agent_settled");
  }

  async close(): Promise<void> {
    if (this.exitCode === undefined) {
      this.child.stdin?.end();
      await Promise.race([
        new Promise<void>((resolveExit) => {
          if (this.exitCode !== undefined) {
            resolveExit();
            return;
          }
          this.child.once("close", () => resolveExit());
        }),
        sleep(EXIT_TIMEOUT_MS),
      ]);
      if (this.exitCode === undefined) {
        const pid = this.child.pid;
        if (pid !== undefined) {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            this.child.kill("SIGKILL");
          }
        }
      }
    }
  }
}

/** Starts one isolated host and returns the session handle. */
export async function startHost(input: SessionInput): Promise<HostSession> {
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
    PROBE_PROVIDER,
    "--model",
    PROBE_MODEL,
    "--tools",
    input.tools ?? "read",
    ...extensionArgs(input),
  ];

  const env = childEnvironment({
    HOME: home,
    TMPDIR: temp,
    LANG: "C",
    NO_COLOR: "1",
    [PLAN_ENV]: planPath,
    [OUT_ENV]: outPath,
    ...input.env,
  });

  const child = spawn(input.host.command, [...input.host.prefix, ...args], {
    cwd: workDir,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  return new HostSession({ child, outPath });
}

/** The tool call ids a request's recorded message list carries. */
export function toolCallIds(record: ProbeRecord | undefined): string[] {
  return (record?.messages ?? []).flatMap((message) =>
    message.toolCallId === undefined ? [] : [message.toolCallId],
  );
}

/** The model requests the transport received, in order. */
export function providerRequests(records: readonly ProbeRecord[]): ProbeRecord[] {
  return events(records, "provider_request");
}

/** One 1-based model request record. */
export function requestAt(records: readonly ProbeRecord[], requestIndex: number): ProbeRecord {
  const match = recordsForRequest(records, requestIndex, "provider_request")[0];
  if (match === undefined) {
    throw new Error(`no provider request ${String(requestIndex)} was recorded`);
  }
  return match;
}

/** True when every message hash of `previous` starts the message list of `next` unchanged. */
export function keepsPrefix(previous: ProbeRecord | undefined, next: ProbeRecord | undefined): boolean {
  const before = previous?.messages ?? [];
  const after = next?.messages ?? [];
  if (before.length > after.length) return false;
  return before.every((message, index) => after[index]?.hash === message.hash);
}

/** Records of one event type, in file order. */
export function events(records: readonly ProbeRecord[], name: ProbeRecord["event"]): ProbeRecord[] {
  return records.filter((record) => record.event === name);
}

/** The request-time records for one 1-based model request. */
export function recordsForRequest(
  records: readonly ProbeRecord[],
  requestIndex: number,
  name: ProbeRecord["event"],
): ProbeRecord[] {
  return records.filter((record) => record.event === name && record.requestIndex === requestIndex);
}
