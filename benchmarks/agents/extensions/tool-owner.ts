import { writeFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { TOOL_OWNER_OUT_ENV, TOOL_OWNER_RECORD_VERSION } from "../ownership.ts";

/**
 * Benchmark-only recorder: who owns each tool in this host, written once per run.
 *
 * A same-name replacement keeps the host's tool **name**, so the session event stream cannot tell a
 * cell that ran this package's `read` from one that ran the host's own — the declarations carry a
 * name, a description and parameters, and no RPC command lists the registry. The registry itself does
 * carry the answer: every entry `getAllTools()` returns knows the resource path that registered it
 * (`builtin:<name>` for the host's own tools, the extension's entry point for a replacement). This
 * recorder writes that list, and nothing else:
 *
 * - it registers no tool, adds no message, rewrites no prompt and returns `undefined` from its only
 *   handler, so the cell's behaviour and its bytes are the host's;
 * - it runs at `before_agent_start`, after every extension has registered and before the model can
 *   answer, so the list it writes is the list the request was built from;
 * - it writes only when `PI_BENCH_TOOL_OWNER_OUT` names a file, and it swallows its own failure: a
 *   recorder that cannot write leaves the cell undecided (`unknown`), never broken.
 *
 * Only an arm that claims a same-name replacement loads it, so a native baseline stays bare Pi.
 */

interface ToolOwnerEntry {
  readonly name: string;
  readonly path?: string;
  readonly source?: string;
}

function entryOf(tool: unknown): ToolOwnerEntry | undefined {
  if (typeof tool !== "object" || tool === null) {
    return undefined;
  }
  const record = tool as { name?: unknown; sourceInfo?: { path?: unknown; source?: unknown } };
  if (typeof record.name !== "string" || record.name.length === 0) {
    return undefined;
  }
  const sourceInfo = record.sourceInfo;
  return {
    name: record.name,
    ...(typeof sourceInfo?.path === "string" ? { path: sourceInfo.path } : {}),
    ...(typeof sourceInfo?.source === "string" ? { source: sourceInfo.source } : {}),
  };
}

export default function toolOwnerExtension(pi: ExtensionAPI): void {
  pi.on("before_agent_start", () => {
    const target = process.env[TOOL_OWNER_OUT_ENV];
    if (target === undefined || target.length === 0) {
      return undefined;
    }
    try {
      const tools = pi.getAllTools().flatMap((tool) => entryOf(tool) ?? []);
      writeFileSync(target, `${JSON.stringify({ version: TOOL_OWNER_RECORD_VERSION, tools })}\n`);
    } catch {
      // A recorder that fails must leave the cell unchanged: its absence is what `unknown` is for.
    }
    return undefined;
  });
}
