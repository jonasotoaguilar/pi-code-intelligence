import { spawn, type ChildProcess } from "node:child_process";
import { inheritedEnv } from "./exec.ts";

/**
 * Minimal MCP stdio client for the official CodeGraph daemon proxy.
 *
 * `codegraph serve --mcp -p <root>` is a thin stdio proxy: it attaches this
 * process to the detached per-canonical-root daemon (one watcher, one socket,
 * refcounted clients, idle exit after 300s by default) and forwards JSON-RPC.
 * The keeper only needs the proxy alive — queries stay on the CLI, never on
 * MCP prose — so the handshake is the smallest legal exchange:
 * `initialize`, then `notifications/initialized`.
 *
 * Closing a client ends only our own proxy child (stdin EOF, then SIGTERM /
 * SIGKILL to that child alone after a grace period). The daemon pid is never
 * read or signalled: other sessions' proxies keep it refcounted and alive,
 * and a crashed proxy is reaped by CodeGraph's own dead-peer sweep.
 */

export interface CodegraphProxyTransport {
  readonly pid?: number;
  readonly exited: boolean;
  write(line: string): void;
  onLine(callback: (line: string) => void): void;
  onExit(callback: (code: number | null) => void): void;
  /** Ends our child only: stdin EOF first, then signals to this child alone. */
  close(graceMs: number): Promise<void>;
}

export interface CodegraphProxySpawnRequest {
  readonly root: string;
  readonly binary: string;
}

export type CodegraphProxySpawner = (request: CodegraphProxySpawnRequest) => CodegraphProxyTransport;

export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000;
const DEFAULT_CLOSE_GRACE_MS = 500;
const PROTOCOL_VERSION = "2024-11-05";
const MAX_STDOUT_BUFFER_CHARS = 1_048_576;

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

class RealProxyTransport implements CodegraphProxyTransport {
  readonly #child: ChildProcess;
  #exited = false;
  #lineCallbacks: Array<(line: string) => void> = [];
  #exitCallbacks: Array<(code: number | null) => void> = [];

  constructor(request: CodegraphProxySpawnRequest) {
    this.#child = spawn(request.binary, ["serve", "--mcp", "-p", request.root], {
      cwd: request.root,
      env: { ...inheritedEnv(), CODEGRAPH_TELEMETRY: "0" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buffered = "";
    this.#child.stdout?.setEncoding("utf8");
    this.#child.stdout?.on("data", (chunk: string) => {
      buffered += chunk;
      if (buffered.length > MAX_STDOUT_BUFFER_CHARS) {
        buffered = "";
        try {
          this.#child.kill("SIGKILL");
        } catch {
          // Child already exited; the exit callback reports it.
        }
        return;
      }
      let newline = buffered.indexOf("\n");
      while (newline >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (line.length > 0) {
          for (const callback of this.#lineCallbacks) callback(line);
        }
        newline = buffered.indexOf("\n");
      }
    });
    // The daemon logs to stderr; drain it (bounded tails are the daemon's own
    // log file) so a chatty child can never block on a full pipe.
    this.#child.stderr?.resume();
    const finish = (code: number | null): void => {
      if (this.#exited) return;
      this.#exited = true;
      for (const callback of this.#exitCallbacks) callback(code);
    };
    this.#child.once("exit", (code) => finish(code));
    this.#child.once("error", () => finish(null));
    this.#child.stdin?.once("error", () => undefined);
  }

  get pid(): number | undefined {
    return this.#child.pid;
  }

  get exited(): boolean {
    return this.#exited;
  }

  write(line: string): void {
    if (this.#exited) return;
    try {
      this.#child.stdin?.write(`${line}\n`);
    } catch {
      // A broken pipe is reported through the exit callback, not thrown here.
    }
  }

  onLine(callback: (line: string) => void): void {
    this.#lineCallbacks.push(callback);
  }

  onExit(callback: (code: number | null) => void): void {
    this.#exitCallbacks.push(callback);
  }

  async close(graceMs: number): Promise<void> {
    if (this.#exited) return;
    try {
      this.#child.stdin?.end();
    } catch {
      // stdin may already be gone; the signal path below still bounds the wait.
    }
    const deadline = Date.now() + Math.max(0, graceMs);
    while (!this.#exited && Date.now() < deadline) {
      await delay(Math.min(25, Math.max(1, deadline - Date.now())));
    }
    if (this.#exited) return;
    // Our proxy child only — never the shared daemon, whose pid we do not read.
    try {
      this.#child.kill("SIGTERM");
    } catch {
      // Already gone between checks; the exit flag settles it.
    }
    const termDeadline = Date.now() + Math.max(50, graceMs);
    while (!this.#exited && Date.now() < termDeadline) {
      await delay(Math.min(25, Math.max(1, termDeadline - Date.now())));
    }
    if (this.#exited) return;
    try {
      this.#child.kill("SIGKILL");
    } catch {
      // Nothing left to bound; Node still owns the handle until it exits.
    }
  }
}

export function spawnCodegraphProxy(request: CodegraphProxySpawnRequest): CodegraphProxyTransport {
  return new RealProxyTransport(request);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * One keeper-held proxy child: the handshake promise settles when the official
 * proxy answers `initialize` (or times out / exits first), and `alive` tracks
 * the child until it exits for any reason, including a crash nobody closes.
 */
export const DEFAULT_PING_TIMEOUT_MS = 1_000;

export class CodegraphMcpClient {
  readonly #transport: CodegraphProxyTransport;
  #alive = true;
  #serverVersion: string | undefined;
  #nextPingId = 2;
  readonly #pendingPings = new Map<
    number,
    { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
  >;
  readonly ready: Promise<void>;

  constructor(transport: CodegraphProxyTransport, options: { handshakeTimeoutMs?: number } = {}) {
    this.#transport = transport;
    const timeoutMs = Math.max(1, options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS);
    this.ready = new Promise<void>((resolveReady, rejectReady) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        rejectReady(new Error(`codegraph serve --mcp initialize timed out after ${String(timeoutMs)} ms`));
      }, timeoutMs);
      const settle = (action: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        action();
      };
      transport.onLine((line) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          return; // Non-JSON noise on stdout is not part of the handshake.
        }
        if (!isRecord(parsed)) return;
        if (typeof parsed["id"] === "number" && parsed["id"] >= 2) {
          const pending = this.#pendingPings.get(parsed["id"]);
          if (pending !== undefined) {
            this.#pendingPings.delete(parsed["id"]);
            clearTimeout(pending.timer);
            if (isRecord(parsed["result"])) pending.resolve();
            else pending.reject(new Error("codegraph serve --mcp ping was rejected"));
          }
          return;
        }
        if (parsed["id"] !== 1) return;
        if (!isRecord(parsed["result"])) {
          settle(() => rejectReady(new Error("codegraph serve --mcp initialize was rejected")));
          return;
        }
        const serverInfo = parsed["result"]["serverInfo"];
        if (isRecord(serverInfo) && typeof serverInfo["version"] === "string") {
          this.#serverVersion = serverInfo["version"];
        }
        settle(() => {
          try {
            transport.write(
              JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
            );
          } catch {
            // The response already proved the proxy; a failed follow-up write
            // surfaces as the child's own exit, watched below.
          }
          resolveReady();
        });
      });
      transport.onExit((code) => {
        this.#alive = false;
        for (const [id, pending] of this.#pendingPings) {
          this.#pendingPings.delete(id);
          clearTimeout(pending.timer);
          pending.reject(new Error(`codegraph serve --mcp exited (code ${String(code)}) during ping`));
        }
        settle(() =>
          rejectReady(new Error(`codegraph serve --mcp exited (code ${String(code)}) before initialize completed`)),
        );
      });
      try {
        transport.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: PROTOCOL_VERSION,
              capabilities: {},
              clientInfo: { name: "pi-code-intelligence", version: "0" },
            },
          }),
        );
      } catch (error) {
        settle(() => rejectReady(error instanceof Error ? error : new Error(String(error))));
      }
    });
    // A caller that only polls `alive` must not float an unhandled rejection.
    this.ready.catch(() => undefined);
  }

  get alive(): boolean {
    return this.#alive && !this.#transport.exited;
  }

  /**
   * Liveness probe forwarded through the proxy to the official daemon. A proxy
   * process can outlive its daemon (e.g. after an external `codegraph index` stops
   * it); only a daemon answer proves the watcher is actually attached.
   */
  async ping(timeoutMs: number = DEFAULT_PING_TIMEOUT_MS): Promise<void> {
    if (!this.alive) throw new Error("codegraph serve --mcp proxy is not alive");
    const id = this.#nextPingId++;
    const effectiveTimeout = Math.max(1, timeoutMs);
    await new Promise<void>((resolvePing, rejectPing) => {
      const timer = setTimeout(() => {
        this.#pendingPings.delete(id);
        rejectPing(new Error(`codegraph serve --mcp ping timed out after ${String(effectiveTimeout)} ms`));
      }, effectiveTimeout);
      this.#pendingPings.set(id, { resolve: resolvePing, reject: rejectPing, timer });
      try {
        this.#transport.write(JSON.stringify({ jsonrpc: "2.0", id, method: "ping", params: {} }));
      } catch (error) {
        this.#pendingPings.delete(id);
        clearTimeout(timer);
        rejectPing(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  get pid(): number | undefined {
    return this.#transport.pid;
  }

  get serverVersion(): string | undefined {
    return this.#serverVersion;
  }

  /** Closes only our proxy child (see the module note); never the daemon. */
  async close(graceMs: number = DEFAULT_CLOSE_GRACE_MS): Promise<void> {
    this.#alive = false;
    await this.#transport.close(graceMs);
  }
}

/** Spawns one official proxy for `root` and resolves once its handshake lands. */
export async function connectCodegraphProxy(
  request: CodegraphProxySpawnRequest,
  options: { spawner?: CodegraphProxySpawner; handshakeTimeoutMs?: number; closeGraceMs?: number } = {},
): Promise<CodegraphMcpClient> {
  const transport = (options.spawner ?? spawnCodegraphProxy)(request);
  const client = new CodegraphMcpClient(transport, {
    ...(options.handshakeTimeoutMs === undefined ? {} : { handshakeTimeoutMs: options.handshakeTimeoutMs }),
  });
  try {
    await client.ready;
  } catch (error) {
    await client.close(options.closeGraceMs ?? 50).catch(() => undefined);
    throw error;
  }
  return client;
}
