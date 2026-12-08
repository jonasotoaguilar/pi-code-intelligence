import { spawn } from "node:child_process";

/**
 * Pi RPC transport for the pilot: strict JSONL framing on stdout, one command per line on stdin.
 * Records are split on LF only (U+2028/U+2029 are valid inside JSON strings), and non-protocol
 * diagnostic lines are ignored rather than parsed.
 *
 * The unit tests exercise the framing and the runner through a fake child; `spawnRpcChild` is the
 * only part that starts a process and it is never used outside an approved live run.
 */

/** Binary override, so a pinned Pi is used instead of whatever `pi` resolves to. */
export const PI_BIN_ENV = "PI_BIN";
export const DEFAULT_PI_BIN = "pi";

export interface RpcRecord {
  readonly type: string;
  readonly [key: string]: unknown;
}

export function parseRecord(line: string): RpcRecord | undefined {
  const trimmed = line.trim();
  if (trimmed.length === 0 || !trimmed.startsWith("{")) {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const type = (value as { type?: unknown }).type;
  if (typeof type !== "string") {
    return undefined;
  }
  return value as RpcRecord;
}

/** Incremental framer: feed stdout chunks, receive one callback per complete protocol record. */
export function createLineFramer(sink: (record: RpcRecord) => void): (chunk: string) => void {
  let buffer = "";
  return (chunk: string): void => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      const record = parseRecord(raw.endsWith("\r") ? raw.slice(0, -1) : raw);
      if (record !== undefined) {
        sink(record);
      }
      index = buffer.indexOf("\n");
    }
  };
}

export interface RpcLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface RpcChild {
  send(command: unknown): void;
  close(): void;
  onRecord(listener: (record: RpcRecord) => void): void;
  onExit(listener: (code: number | null) => void): void;
  /** Trailing stderr diagnostics; protocol data never appears here. */
  stderr(): string;
  kill(): void;
}

const MAX_STDERR_BYTES = 8_000;

export function spawnRpcChild(launch: RpcLaunch): RpcChild {
  const child = spawn(launch.command, [...launch.args], {
    cwd: launch.cwd,
    env: { ...launch.env },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const recordListeners: Array<(record: RpcRecord) => void> = [];
  const exitListeners: Array<(code: number | null) => void> = [];
  let exited = false;
  let exitCode: number | null = null;
  let stderrText = "";

  const push = createLineFramer((record) => {
    for (const listener of [...recordListeners]) {
      listener(record);
    }
  });

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => push(chunk));
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderrText = `${stderrText}${chunk}`.slice(-MAX_STDERR_BYTES);
  });

  const emitExit = (code: number | null): void => {
    if (exited) {
      return;
    }
    exited = true;
    exitCode = code;
    for (const listener of [...exitListeners]) {
      listener(code);
    }
  };

  child.on("error", () => emitExit(null));
  child.on("close", (code) => emitExit(code));

  return {
    send(command: unknown): void {
      child.stdin.write(`${JSON.stringify(command)}\n`);
    },
    close(): void {
      child.stdin.end();
    },
    onRecord(listener): void {
      recordListeners.push(listener);
    },
    onExit(listener): void {
      exitListeners.push(listener);
      if (exited) {
        listener(exitCode);
      }
    },
    stderr: () => stderrText,
    kill(): void {
      child.kill("SIGKILL");
    },
  };
}
