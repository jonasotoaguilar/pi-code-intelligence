import type { RpcChild, RpcLaunch } from "../../../../../benchmarks/agents/rpc.ts";
import { FakeRpcChild, type FakeHostOptions } from "../../agents/support/fake-rpc.ts";

/**
 * Scripted host for the interface runner. It reuses the Stage B pilot's fake child (which answers
 * `prompt` and `get_session_stats` with a scripted record stream) and adds the one thing this
 * bench launches differently: it writes no agent configuration, so the launch is recorded as-is
 * instead of being read back from a config file the interface runner never creates.
 */

export interface InterfaceLaunch {
  readonly launch: RpcLaunch;
  readonly child: FakeRpcChild;
}

export interface InterfaceFakeLauncher {
  readonly launches: InterfaceLaunch[];
  readonly launch: (launch: RpcLaunch) => RpcChild;
}

export function createFakeLauncher(options: FakeHostOptions): InterfaceFakeLauncher {
  const launches: InterfaceLaunch[] = [];
  return {
    launches,
    launch(launch: RpcLaunch): RpcChild {
      const child = new FakeRpcChild(options, launches.length);
      launches.push({ launch, child });
      return child;
    },
  };
}
