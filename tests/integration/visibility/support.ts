/**
 * Real-host driver for the context-visibility probe (SPIKE-04): one installed Pi process per
 * case, an isolated `--agent-dir`, a fresh scratch root and a scripted local provider.
 *
 * The run itself is the shared harness (`../support/host-harness.ts`). It drives the host over its
 * own RPC protocol (`--mode rpc`, one JSON command per stdin line, one JSON record per stdout
 * line), bounds every wait, and kills the child when a wait times out or the caller aborts. This
 * module only names what is specific to the visibility probe: its extension, its plan/observation
 * environment variables and its scripted provider.
 *
 * No credential is present, `PI_OFFLINE=1` is set, `HOME` and `TMPDIR` point inside the scratch
 * root, and the only model the child can resolve is the in-process provider the probe extension
 * registers, so a run can neither reach a paid model nor the user's real agent directory.
 *
 * Scratch paths go through `assertTempPath` and every suite disposes its own root in teardown.
 */

import { fileURLToPath } from "node:url";

import {
  assertTempPath,
  findHost as findSharedHost,
  HostSession as SharedHostSession,
  makeScratch,
  startHost as startSharedHost,
  type HostBinary as SharedHostBinary,
  type Scratch,
} from "../support/host-harness.ts";
import {
  OUT_ENV,
  PLAN_ENV,
  PROBE_MODEL,
  PROBE_PROVIDER,
  type ProbeRecord,
  type VisibilityProbePlan,
} from "./probe-extension.ts";

export { assertTempPath, makeScratch, type Scratch };
export type { DeclaredTool, ProbeRecord, VisibilityProbePlan } from "./probe-extension.ts";
export type { RpcRecord } from "../support/host-harness.ts";

export const PROBE_EXTENSION = fileURLToPath(new URL("./probe-extension.ts", import.meta.url));
export const NEIGHBOR_EXTENSION = fileURLToPath(new URL("./neighbor-extension.ts", import.meta.url));
/** Owns a tool of its own and uses `prepareLoadout` to address a native tool's declaration. */
export const LOADOUT_NEIGHBOR_EXTENSION = fileURLToPath(new URL("./loadout-neighbor.ts", import.meta.url));

/** Diagnostic used by every real-host case when the pinned host cannot run. */
export const SKIP_HOST =
  "the pinned Pi 1.8.0 host cannot run (its CLI bundle or `pi --version` failed): context-visibility cases skipped";

export type HostBinary = SharedHostBinary;

/**
 * The pinned Pi, `PI_VIS_PI_BIN`, or a `pi` on `PATH`; `undefined` when none can run.
 *
 * `PI_VIS_PI_BIN` is authoritative, so pointing it at a broken binary makes every case skip
 * exactly as it would on a machine without the pinned host.
 */
export function findHost(): HostBinary | undefined {
  return findSharedHost({ overrideEnv: "PI_VIS_PI_BIN" });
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

/** The shared RPC session, typed with this probe's observation records. */
export type HostSession = SharedHostSession<ProbeRecord>;

/** Starts one isolated host and returns the session handle. */
export async function startHost(input: SessionInput): Promise<HostSession> {
  return await startSharedHost<ProbeRecord>({
    host: input.host,
    scratch: input.scratch,
    probe: PROBE_EXTENSION,
    plan: input.plan,
    planEnv: PLAN_ENV,
    outEnv: OUT_ENV,
    provider: { provider: PROBE_PROVIDER, model: PROBE_MODEL },
    ...(input.neighbors === undefined ? {} : { neighbors: input.neighbors }),
    ...(input.probeFirst === undefined ? {} : { probeFirst: input.probeFirst }),
    ...(input.env === undefined ? {} : { env: input.env }),
    ...(input.tools === undefined ? {} : { tools: input.tools }),
    ...(input.persisted === undefined ? {} : { persisted: input.persisted }),
    ...(input.settings === undefined ? {} : { settings: input.settings }),
    ...(input.files === undefined ? {} : { files: input.files }),
  });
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
