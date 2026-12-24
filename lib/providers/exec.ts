import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";

import type { CommandRequest, CommandResult, CommandRunner } from "../../contracts/ports.ts";

/**
 * The only place a provider starts a process.
 *
 * The command and its arguments are an array (never a shell string), the cwd is
 * explicit, output and time are bounded, stdin is closed so a tool cannot block
 * waiting for it, and an abort or timeout kills the child with an escalation to
 * `SIGKILL`. Only the variables a tool needs to start are inherited, so an
 * ambient `GIT_DIR` or an unrelated secret in the environment cannot redirect or
 * leak into a call.
 */

export const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
export const KILL_ESCALATION_MS = 500;

const INHERITED_ENV_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "SystemRoot",
  "COMSPEC",
  "PATHEXT",
  "APPDATA",
  "LOCALAPPDATA",
] as const;

export interface CommandRunnerOptions {
  /** Replaces the minimal inherited environment; used by tests and the integration suite. */
  baseEnv?: Readonly<Record<string, string>>;
}

export function inheritedEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of INHERITED_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

function decode(chunks: readonly Buffer[]): string {
  return Buffer.concat([...chunks]).toString("utf8");
}

export function createCommandRunner(options: CommandRunnerOptions = {}): CommandRunner {
  const baseEnv = options.baseEnv ?? inheritedEnv();

  return {
    run(command: string, request: CommandRequest): Promise<CommandResult> {
      return new Promise<CommandResult>((resolveResult) => {
        const started = performance.now();
        const maxBytes = request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let truncated = false;
        let timedOut = false;
        let cancelled = false;
        let spawnErrorCode: string | undefined;
        let settled = false;
        let timer: NodeJS.Timeout | undefined;
        let escalation: NodeJS.Timeout | undefined;
        let child: ReturnType<typeof spawn> | undefined;

        const killTree = (signal: NodeJS.Signals): void => {
          if (child === undefined || child.exitCode !== null) return;
          // POSIX: signal the whole process group so grandchildren (npm test → workers) stop too.
          if (process.platform !== "win32" && child.pid !== undefined) {
            try {
              process.kill(-child.pid, signal);
              return;
            } catch {
              // Group may already be gone or unavailable; fall back to the direct child.
            }
          }
          try {
            child.kill(signal);
          } catch {
            // Already exited between the check and the signal.
          }
        };
        const kill = (): void => {
          if (child === undefined || child.exitCode !== null) {
            return;
          }
          killTree("SIGTERM");
          escalation = setTimeout(() => {
            killTree("SIGKILL");
          }, KILL_ESCALATION_MS);
          escalation.unref();
        };

        const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
          if (settled) {
            return;
          }
          settled = true;
          if (timer !== undefined) {
            clearTimeout(timer);
          }
          if (escalation !== undefined) {
            clearTimeout(escalation);
          }
          request.signal?.removeEventListener("abort", onAbort);
          resolveResult({
            exitCode,
            signal,
            stdout: decode(stdoutChunks),
            stderr: decode(stderrChunks),
            durationMs: performance.now() - started,
            timedOut,
            cancelled,
            truncated,
            ...(spawnErrorCode === undefined ? {} : { spawnErrorCode }),
          });
        };

        const onAbort = (): void => {
          cancelled = true;
          kill();
        };

        if (request.signal?.aborted === true) {
          cancelled = true;
          finish(null, null);
          return;
        }
        request.signal?.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(() => {
          timedOut = true;
          kill();
        }, Math.max(1, request.timeoutMs));
        timer.unref();

        try {
          child = spawn(command, [...request.args], {
            cwd: request.cwd,
            env: { ...baseEnv, ...request.env },
            // Closed stdin: a tool with no path argument would otherwise read it.
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
            detached: process.platform !== "win32",
          });
        } catch (error) {
          spawnErrorCode = (error as { code?: string }).code ?? "spawn-failure";
          finish(null, null);
          return;
        }

        child.stdout?.on("data", (chunk: Buffer) => {
          stdoutBytes += chunk.length;
          if (stdoutBytes > maxBytes) {
            truncated = true;
            kill();
            return;
          }
          stdoutChunks.push(chunk);
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          stderrBytes += chunk.length;
          if (stderrBytes > maxBytes) {
            truncated = true;
            kill();
            return;
          }
          stderrChunks.push(chunk);
        });
        child.on("error", (error: Error) => {
          spawnErrorCode = (error as { code?: string }).code ?? "spawn-failure";
          finish(null, null);
        });
        child.on("close", (code, signal) => {
          finish(code, signal);
        });
      });
    },
  };
}
