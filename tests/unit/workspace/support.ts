import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { CommandRequest, CommandResult, CommandRunner } from "../../../contracts/ports.ts";
import type { AuthorizedScope, RequestContext, WorkspaceIdentity } from "../../../contracts/workspace.ts";

/** A throwaway directory tree under the OS temp directory; every test removes its own. */
export interface TempTree {
  root: string;
  write(relativePath: string, content: string): string;
  path(relativePath: string): string;
  cleanup(): void;
}

export function makeTempTree(prefix = "pi-code-intelligence-unit-"): TempTree {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return {
    root,
    write(relativePath: string, content: string): string {
      const target = join(root, relativePath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
      return target;
    },
    path(relativePath: string): string {
      return join(root, relativePath);
    },
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Narrows an unknown JSON value for assertions without losing strict typing. */
export function record(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value));
  return value as Record<string, unknown>;
}

export interface RunnerCall {
  command: string;
  request: CommandRequest;
}

export interface ScriptedRunner extends CommandRunner {
  readonly calls: RunnerCall[];
}

/** Answers each call from `handler` and records the exact arguments it received. */
export function scriptedRunner(
  handler: (command: string, request: CommandRequest) => CommandResult | Promise<CommandResult>,
): ScriptedRunner {
  const calls: RunnerCall[] = [];
  return {
    calls,
    async run(command: string, request: CommandRequest): Promise<CommandResult> {
      calls.push({ command, request });
      return await handler(command, request);
    },
  };
}

export interface ResultInit {
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  signal?: string | null;
  timedOut?: boolean;
  cancelled?: boolean;
  truncated?: boolean;
  spawnErrorCode?: string;
}

export function commandResult(init: ResultInit = {}): CommandResult {
  const result: CommandResult = {
    exitCode: init.exitCode === undefined ? 0 : init.exitCode,
    signal: init.signal ?? null,
    stdout: init.stdout ?? "",
    stderr: init.stderr ?? "",
    durationMs: 1,
    timedOut: init.timedOut ?? false,
    cancelled: init.cancelled ?? false,
    truncated: init.truncated ?? false,
  };
  if (init.spawnErrorCode !== undefined) {
    return { ...result, spawnErrorCode: init.spawnErrorCode };
  }
  return result;
}

export function workspaceFor(root: string, extra: Partial<WorkspaceIdentity> = {}): WorkspaceIdentity {
  return { id: extra.id ?? "ws-unit", root, ...extra };
}

export function scopeFor(readRoots: readonly string[], allowedTools: readonly string[] = ["read"]): AuthorizedScope {
  return { readRoots: [...readRoots], allowedTools: [...allowedTools], policyVersion: "test-policy-1" };
}

export interface ContextOptions {
  workspace?: WorkspaceIdentity;
  readRoots?: readonly string[];
  allowedTools?: readonly string[];
  deadlineMs?: number;
  signal?: AbortSignal;
}

export function contextFor(root: string, options: ContextOptions = {}): RequestContext {
  const workspace = options.workspace ?? workspaceFor(root);
  return {
    workspace,
    sessionId: "session-unit",
    branchId: "branch-unit",
    callId: "call-unit",
    role: "worker",
    modelProfile: "universal",
    authorizedScope: scopeFor(options.readRoots ?? [root], options.allowedTools),
    deadlineMs: options.deadlineMs ?? 5_000,
    signal: options.signal ?? new AbortController().signal,
  };
}

/** A `git rev-parse` answer for a checkout, in the order the provider asks for it. */
export function gitRevParseStdout(root: string, gitCommonDir = ".git", gitDir = ".git"): string {
  return `${root}\n${gitCommonDir}\n${gitDir}\n`;
}
