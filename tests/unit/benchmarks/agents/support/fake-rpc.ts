import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { RpcChild, RpcLaunch, RpcRecord } from "../../../../../benchmarks/agents/rpc.ts";

/**
 * Fake RPC host for unit-testing the pilot runner. It spawns nothing, opens no network
 * connection and needs no credentials: it answers the two commands the runner sends
 * (`prompt`, `get_session_stats`) with a scripted event stream.
 */

export interface FakeHostOptions {
  /** Records emitted for one `prompt` command, in order. */
  readonly prompt: (message: string, call: number) => readonly RpcRecord[];
  /** Response for `get_session_stats`; absent means the host sends nothing and just exits. */
  readonly stats?: (call: number) => RpcRecord | undefined;
}

export class FakeRpcChild implements RpcChild {
  readonly sends: unknown[] = [];
  readonly records: RpcRecord[] = [];
  closed = false;
  killed = false;
  private exited = false;
  private readonly recordListeners: Array<(record: RpcRecord) => void> = [];
  private readonly exitListeners: Array<(code: number | null) => void> = [];

  private readonly options: FakeHostOptions;
  private readonly promptCall: number;

  constructor(options: FakeHostOptions, promptCall: number) {
    this.options = options;
    this.promptCall = promptCall;
  }

  onRecord(listener: (record: RpcRecord) => void): void {
    this.recordListeners.push(listener);
  }

  onExit(listener: (code: number | null) => void): void {
    this.exitListeners.push(listener);
  }

  send(command: unknown): void {
    this.sends.push(command);
    const type = (command as { type?: string }).type;
    if (type === "prompt") {
      const message = String((command as { message?: string }).message ?? "");
      for (const record of this.options.prompt(message, this.promptCall)) {
        this.emit(record);
      }
      return;
    }
    if (type === "get_session_stats") {
      const response = this.options.stats?.(this.promptCall);
      if (response !== undefined) {
        this.emit(response);
      }
      this.exit(0);
    }
  }

  close(): void {
    this.closed = true;
  }

  stderr(): string {
    return "";
  }

  kill(): void {
    this.killed = true;
    this.exit(null);
  }

  emit(record: RpcRecord): void {
    this.records.push(record);
    for (const listener of [...this.recordListeners]) {
      listener(record);
    }
  }

  exit(code: number | null): void {
    if (this.exited) {
      return;
    }
    this.exited = true;
    for (const listener of [...this.exitListeners]) {
      listener(code);
    }
  }
}

export interface Launched {
  readonly launch: RpcLaunch;
  readonly child: FakeRpcChild;
  /** Config layer the runner wrote into the isolated agent directory, read at launch time. */
  readonly agentConfig: unknown;
}

export interface FakeLauncher {
  readonly launches: Launched[];
  readonly launch: (launch: RpcLaunch) => RpcChild;
}

export function createFakeLauncher(options: FakeHostOptions): FakeLauncher {
  const launches: Launched[] = [];
  return {
    launches,
    launch(launch: RpcLaunch): RpcChild {
      const agentDirIndex = launch.args.indexOf("--agent-dir");
      const agentDir = agentDirIndex >= 0 ? launch.args[agentDirIndex + 1] : undefined;
      const config =
        agentDir === undefined
          ? undefined
          : JSON.parse(readFileSync(join(agentDir, "code-intelligence", "config.json"), "utf8"));
      const child = new FakeRpcChild(options, launches.length);
      launches.push({ launch, child, agentConfig: config });
      return child;
    },
  };
}
