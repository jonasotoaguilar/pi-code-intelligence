/**
 * Driver for the Gentle Shell compatibility probe: one real Pi process per run, with an
 * isolated `--agent-dir`, an offline faux provider and a fresh scratch root.
 *
 * The run itself is the shared harness (`../support/host-harness.ts`): it sanitizes the parent
 * environment, bounds the run with a timeout, kills the process group when the run times out or is
 * aborted, and writes the plan and the JSONL observations into a temp root the caller owns. This
 * module only names the compat probe's extension, plan shape and provider.
 *
 * Every run sanitizes the parent environment first. The probe suite may itself run inside a
 * Gentle Shell child session, and an inherited `PI_CODING_AGENT_DIR`,
 * `GENTLE_SHELL_CHILD_PACKAGE_INJECTION` or child marker would silently change the host under
 * test. Only what the caller passes explicitly reaches the child.
 */

import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  childEnvironment,
  readRecords,
  runTextHost,
  textOutcome,
  type RunBundleOptions,
  type TextProcessOutcome,
} from "../support/host-harness.ts";
import {
  OUT_ENV,
  PLAN_ENV,
  PROBE_MODEL,
  PROBE_PROVIDER,
  WIRING_ENV,
  type CompatProbePlan,
  type ProbeRecord,
} from "./probe-extension.ts";

export { childEnvironment };

export const PROBE_EXTENSION = fileURLToPath(new URL("./probe-extension.ts", import.meta.url));

export type ProcessOutcome = TextProcessOutcome;

export interface HostRunInput {
  binary: string;
  agentDir: string;
  workDir: string;
  scratchDir: string;
  plan: CompatProbePlan;
  /** Extra `-e` paths, in the order the host must load them, after the probe extension. */
  extensionPaths?: string[];
  wiring?: boolean;
  /** Written to `<agentDir>/code-intelligence/config.json` when present. */
  config?: unknown;
  /** `--tools` value; omitted keeps Pi's default selection. */
  tools?: string;
  env?: Record<string, string | undefined>;
  /**
   * Opt-in run bundle (see `../support/run-bundle.ts`): a bounded sanitized NDJSON bundle is
   * written to `bundle.dir` on completion or as a partial on timeout/abort/error. Omitted
   * (the default) writes no bundle anywhere.
   */
  bundle?: RunBundleOptions;
}

export interface HostRun {
  outcome: ProcessOutcome;
  records: ProbeRecord[];
  runDir: string;
  /** Where the opt-in bundle was written; `undefined` when not requested or the write failed. */
  bundlePath?: string;
}

export async function runHost(input: HostRunInput): Promise<HostRun> {
  const runDir = join(input.scratchDir, "observation");
  const { outPath, outcome, bundlePath } = await runTextHost({
    binary: input.binary,
    probe: PROBE_EXTENSION,
    ...(input.extensionPaths === undefined ? {} : { extensionPaths: input.extensionPaths }),
    plan: input.plan,
    planEnv: PLAN_ENV,
    outEnv: OUT_ENV,
    provider: { provider: PROBE_PROVIDER, model: PROBE_MODEL },
    agentDir: input.agentDir,
    workDir: input.workDir,
    runDir,
    prompt: "compat probe",
    ...(input.tools === undefined ? {} : { tools: input.tools }),
    ...(input.config === undefined ? {} : { config: input.config }),
    env: { [WIRING_ENV]: input.wiring === true ? "1" : "0", ...input.env },
    ...(input.bundle === undefined ? {} : { bundle: input.bundle }),
  });

  return {
    outcome: textOutcome(outcome),
    records: readRecords<ProbeRecord>(outPath),
    runDir,
    ...(bundlePath === undefined ? {} : { bundlePath }),
  };
}

/** The tool inventory recorded at `session_start`, or an empty list. */
export function inventory(run: HostRun): ToolInventoryEntryList {
  return run.records.find((record) => record.event === "session_start")?.tools ?? [];
}

export type ToolInventoryEntryList = NonNullable<ProbeRecord["tools"]>;

/** The names the host declared active at `session_start`. */
export function activeTools(run: HostRun): readonly string[] {
  return run.records.find((record) => record.event === "session_start")?.activeTools ?? [];
}

/** The inventory entry that owns `name`, or `undefined` when the tool does not exist. */
export function owner(run: HostRun, name: string): ToolInventoryEntryList[number] | undefined {
  return inventory(run).find((entry) => entry.name === name);
}

export function resultOf(run: HostRun, toolCallId: string): ProbeRecord | undefined {
  return run.records.find((record) => record.event === "tool_result" && record.toolCallId === toolCallId);
}
