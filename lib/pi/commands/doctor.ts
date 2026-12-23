import { readFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import {
  type Config,
  type ConfigLayerName,
} from "../../../contracts/config.ts";
import type { IndexState } from "../../../contracts/evidence.ts";
import type { TelemetryEventWithResponse } from "../../telemetry/types.ts";
import type { ResultVisibility } from "../../context/visibility/states.ts";
import {
  PREFETCH_SKIP_REASON_TEXT,
  type PrefetchOutcome,
} from "../../intelligence/prefetch/index.ts";
import { summarizeTelemetry } from "../../telemetry/aggregate.ts";
import type { IntegrationModeReport } from "../compat/mode.ts";
import type { CompatibilityReport, SessionProvenance } from "../compat/session.ts";
import {
  detectHostCapabilities,
  HOST_CAPABILITIES,
  type HostCapabilities,
} from "../host/capabilities.ts";
import { formatCleanupReport, type CleanupReport } from "./cleanup.ts";

export const PACKAGE_NAME = "pi-code-intelligence";
export const COMMAND_NAME = "code-intelligence";
export const DOCTOR_ARGUMENT = "doctor";
export const CLEANUP_ARGUMENT = "cleanup";

const COMMAND_DESCRIPTION =
  "Report Pi host capabilities, effective configuration, store, schema and metric state, " +
  "or delete this package's expired blobs and stale temporary files";

const PACKAGE_MANIFEST_URL = new URL("../../../package.json", import.meta.url);

/** Tools this package adds to the host's set, whatever the integration mode. */
const PACKAGE_TOOLS = ["search", "explore", "recall"] as const;

let cachedVersion: string | undefined;

/**
 * Version of the running package. Read lazily so importing this module does no I/O
 * and the doctor report always reflects the installed manifest.
 */
export function readPackageVersion(): string {
  if (cachedVersion !== undefined) {
    return cachedVersion;
  }

  const manifest: unknown = JSON.parse(readFileSync(PACKAGE_MANIFEST_URL, "utf8"));
  const version =
    typeof manifest === "object" && manifest !== null
      ? (manifest as { version?: unknown }).version
      : undefined;

  cachedVersion = typeof version === "string" ? version : "0.0.0-unknown";
  return cachedVersion;
}

/** Read-only store state: `not-opened` means the feature is off, not that storage failed. */
export interface DoctorStorageState {
  status: "opened" | "unavailable" | "not-opened";
  reason?: string;
  /** Schema version this store recorded; absent when read-only diagnostics could not read it. */
  schemaVersion?: number;
  /** Warning codes the store open observed; an empty list is healthy. */
  warnings?: readonly string[];
}

/**
 * Read-only explore state: whether the flag is on, what a bounded provider probe observed, and
 * the index state that probe read (`status --json` reports the last indexed state).
 */
export interface DoctorExploreState {
  enabled: boolean;
  provider?: {
    status: "ready" | "dirty" | "degraded" | "missing" | "unavailable" | "failed";
    detail?: string;
    indexState?: IndexState;
    /** Running provider version from status, when reported. */
    cliVersion?: string;
    minimumVersion?: string;
    testedVersion?: string;
    /** Index builder version, reported for reindex hints without deciding CLI compatibility. */
    indexVersion?: string;
    reindexRecommended?: boolean;
  };
}

/** The configuration this session actually resolved, and where it came from. */
export interface DoctorConfigState {
  config: Config;
  /** Layer files that supplied at least one effective setting; empty means pure defaults. */
  layers: readonly ConfigLayerName[];
  /**
   * Invalid layers resolution discarded, as `layer config path (code)` strings naming only the
   * layer, rejected field and diagnostic code — never a supplied value. Absent or empty when
   * every layer was valid, so a valid selection stays silent.
   */
  discardedConfig?: readonly string[];
  /** Whether the host trusts the project directory (an untrusted project file is ignored). */
  projectTrusted: boolean;
}

/**
 * This session's measurements, before aggregation. Tool events carry counts and bytes only;
 * provider-response events additionally carry the host-reported usage numbers and timing
 * telemetryLines reports. No prompt or completion text is ever part of either.
 */
export interface DoctorTelemetryState {
  events: readonly TelemetryEventWithResponse[];
  /** Measurements beyond the diagnostic bound: counted, never silently dropped. */
  omitted?: number;
}

/**
 * What the context-visibility registry holds (O05). It is a diagnostic, not a claim about the
 * model's payload: the newest state is exactly what the registry can prove about the last result
 * this runtime delivered, and `unknown` always names the evidence it lacked.
 */
export interface DoctorVisibilityState {
  /** Captured results this runtime delivered (bounded). */
  deliveries: number;
  /** Pre-request transcript observations recorded (bounded). */
  observations: number;
  /** Recording steps the registry rejected; absent means none failed. */
  failures?: number;
  /** The newest delivered result and what is provable about it now. */
  latest?: { id: string; state: ResultVisibility };
}

/** Why the prefetch arm did or did not inject, for the operator reading one line. */
export type DoctorPrefetchState = PrefetchOutcome;

/** Slice 6 memory-boundary state: injected-client-only, advisory reads, writes off. */
export interface DoctorMemoryState {
  enabled: boolean;
  clientInjected: boolean;
  writesEnabled: boolean;
}

/** Slice 7 newest handoff verification decision of this session. */
export interface DoctorHandoffState {
  status: "applied" | "omitted" | "unavailable" | "re-retrieve" | "re-retrieved" | "rejected";
  spans?: number;
}

/**
 * Whether the description seam can reach a request in this session (T4), and what carries it.
 *
 * The seam is a `prepareLoadout` hook, and the host collects hooks only from the tools its own tool
 * selection (`--tools`/`--exclude-tools`) admits — a registered tool the selection does not name is
 * filtered out of the definition registry before any loadout is computed. So "registered" is not
 * "reachable", and a session whose selection admits no carrier runs the arm silently for nothing.
 * `admitted` is that distinction, measured against the host's own inventory; `unknown` is a host
 * that cannot report one, never a guess.
 *
 * Admission is still not the whole answer: a carrier the session deactivated (`setActiveTools`, the
 * `/tools` switch) is in the registry and in no request. `active` is the second half, so the report
 * states what the session will do rather than what is merely registered.
 */
export interface DoctorDescriptionLoadoutState {
  /** `features.augmentation`, the arm that adds the line to `bash`, `find` and `ls`. */
  enabled: boolean;
  /** The tool names that can carry the hook, in registration order: owned tools first. */
  carriers: readonly string[];
  /** Which of them the host's tool selection admits; `unknown` when it cannot be read. */
  admitted: readonly string[] | "unknown";
  /** Which of them this session declares (the active tool set); `unknown` when it cannot be read. */
  active: readonly string[] | "unknown";
}

export interface DoctorReport {
  version: string;
  capabilities: HostCapabilities;
  /** Active gate arms; omitted keeps the report to host capabilities only. */
  features?: Record<string, boolean>;
  storage?: DoctorStorageState;
  explore?: DoctorExploreState;
  config?: DoctorConfigState;
  metrics?: DoctorTelemetryState;
  /** The compatibility adapter's read of this session: mode, provenance and role mapping. */
  compat?: CompatibilityReport;
  /** What the context-visibility registry holds, and the newest claim it can make. */
  visibility?: DoctorVisibilityState;
  /** The newest prefetch decision of this session (E03). */
  prefetch?: DoctorPrefetchState;
  /** Whether the loadout description seam can reach a request, and what carries it (T4). */
  descriptionLoadout?: DoctorDescriptionLoadoutState;
  /** Slice 6 memory boundary, when this registration wired one. */
  memory?: DoctorMemoryState;
  /** Slice 7 newest handoff verification decision, when one was observed. */
  handoff?: DoctorHandoffState;
}

function memoryLine(state: DoctorMemoryState): string {
  if (!state.enabled) return "memory: off (features.memoryContext is off; no client is consulted, writes off)";
  if (!state.clientInjected) return "memory: unavailable (no host-supplied client injected; advisory reads only, writes off)";
  return "memory: on (host-injected client only; advisory reads only, writes off)";
}

function handoffLine(state: DoctorHandoffState): string {
  switch (state.status) {
    case "applied": return `handoff: verified bundle delivered (${state.spans ?? 0} span(s); labels preserved)`;
    case "re-retrieve": return "handoff: re-retrieve (identity/revision mismatch; bundle spans not trusted)";
    case "re-retrieved": return `handoff: re-retrieved fresh spans in this worktree (${state.spans ?? 0} span(s); sender spans withheld, labels preserved)`;
    case "rejected": return "handoff: rejected (cross-worktree bundle; no spans reused)";
    case "unavailable": return "handoff: unavailable (verification could not complete this session)";
    case "omitted": return "handoff: omitted (no verified bundle this session)";
  }
}

function ledgerLines(summary: ReturnType<typeof summarizeTelemetry>): string[] {
  const ledger = summary.ledger;
  if (ledger === undefined || ledger.totals.entries === 0) return [];
  const lines = [`  token ledger: ${ledger.totals.deliveredBytes} delivered bytes, ${ledger.totals.estimatedTokens} estimated tokens (bytes/4, telemetry-only; no cutoff)`];
  if (ledger.totals.cacheReadReports > 0 || ledger.totals.cacheWriteReports > 0) {
    lines.push(`  token ledger cache: read ${ledger.totals.cacheReadTokens} over ${ledger.totals.cacheReadReports} report(s), write ${ledger.totals.cacheWriteTokens} over ${ledger.totals.cacheWriteReports} report(s)`);
  }
  for (const kind of ["section", "provider", "tool"] as const) {
    const bucket = ledger.entries[kind];
    if (bucket === undefined) continue;
    for (const name of Object.keys(bucket).sort()) {
      const t = bucket[name]!;
      lines.push(`  ledger ${kind}/${name}: ${t.entries} entr${t.entries === 1 ? "y" : "ies"}, ${t.deliveredBytes} bytes, ${t.estimatedTokens} tokens`);
    }
  }
  if (ledger.omittedKeys > 0) lines.push(`  token ledger: ${ledger.omittedKeys} key(s) beyond the bound counted, not shown`);
  return lines;
}

/** Live state the command reads at call time; never cached, never mutating. */
export interface DoctorDeps {
  features(): Record<string, boolean>;
  storage(): DoctorStorageState;
  /** Optional: a bounded read-only probe of the structural provider. */
  explore?(cwd: string): DoctorExploreState | Promise<DoctorExploreState>;
  /** Optional: the effective configuration of this session, when one was resolved. */
  config?(): DoctorConfigState | undefined;
  /** Optional: the compatibility adapter's read of this session. */
  compat?(): CompatibilityReport | undefined;
  /** Optional: the measurements this session retained, when telemetry is running. */
  metrics?(): DoctorTelemetryState | undefined;
  /** Optional: what the context-visibility registry holds, when one is recording. */
  visibility?(): DoctorVisibilityState | undefined;
  /** Optional: the newest prefetch decision of this session, when the prompt hook observed one. */
  prefetch?(): DoctorPrefetchState | undefined;
  /** Optional: whether the description seam is reachable in this session, and what carries it. */
  descriptionLoadout?(): DoctorDescriptionLoadoutState | undefined;
  /** Optional: slice 6 memory-boundary state, when a boundary exists for this registration. */
  memory?(): DoctorMemoryState | undefined;
  /** Optional: slice 7 newest handoff decision of this session. */
  handoff?(): DoctorHandoffState | undefined;
  /** Optional: bounded cleanup of this package's own expired store entries. */
  cleanup?(): CleanupReport | Promise<CleanupReport>;
}

function exploreLine(explore: DoctorExploreState | undefined): string {
  if (explore === undefined) {
    return "explore: unknown (status could not be read)";
  }
  if (!explore.enabled) {
    return "explore: off (flag off; provider not probed)";
  }
  const provider = explore.provider;
  if (provider === undefined) {
    return "explore: on (structural provider not probed)";
  }
  const label = provider.status === "missing" ? "not-initialized" : provider.status;
  const index = provider.indexState === undefined ? "" : `; index: ${provider.indexState}`;
  const versionParts: string[] = [];
  if (
    provider.cliVersion !== undefined ||
    provider.minimumVersion !== undefined ||
    provider.testedVersion !== undefined
  ) {
    const limits: string[] = [];
    if (provider.minimumVersion !== undefined) limits.push(`min ${provider.minimumVersion}`);
    if (provider.testedVersion !== undefined) limits.push(`tested ${provider.testedVersion}`);
    versionParts.push(
      `cli: ${provider.cliVersion ?? "unavailable"}${limits.length === 0 ? "" : ` (${limits.join(", ")})`}`,
    );
  }
  if (provider.indexVersion !== undefined) versionParts.push(`built with: ${provider.indexVersion}`);
  if (provider.reindexRecommended !== undefined) {
    versionParts.push(`reindex recommended: ${provider.reindexRecommended ? "yes" : "no"}`);
  }
  const versions = versionParts.length === 0 ? "" : `; ${versionParts.join("; ")}`;
  const detail = provider.detail === undefined ? "" : ` — ${provider.detail}`;
  return `explore: on (structural: ${label}${index}${versions}${detail})`;
}

function layerLabel(layer: ConfigLayerName): string {
  switch (layer) {
    case "global":
      return "global file";
    case "project":
      return "project file";
    case "session":
      return "session override";
    case "default":
      return "defaults";
  }
}

/** Which layer supplied the effective settings, and whether the project layer was allowed at all. */
function configLines(state: DoctorConfigState): string[] {
  const source =
    state.layers.length === 0
      ? "defaults"
      : state.layers.map((layer) => layerLabel(layer)).join(", ");
  const lines = [
    `config source: ${source}`,
    state.projectTrusted
      ? "project config: trusted"
      : "project config: ignored (the project is not trusted)",
  ];
  // A discarded layer supplied no effective setting, so the source above can read as pure
  // defaults; name the discard beside it. Only layer, field and code are carried here.
  if (state.discardedConfig !== undefined && state.discardedConfig.length > 0) {
    lines.push(`config discarded: ${state.discardedConfig.join("; ")}`);
  }
  return lines;
}

/**
 * Who owns which tool name, as the host reported it. The mode is observed, not configured: a
 * configured replacement that registered no same-name tool is reported with its reason.
 */
function toolOwnershipLine(mode: IntegrationModeReport): string {
  if (mode.mode === "unknown") {
    return `unknown (${mode.reason})`;
  }
  const owned = [`package adds: ${PACKAGE_TOOLS.join(", ")}`];
  if (mode.replaced.length > 0) {
    owned.push(`package replaces: ${mode.replaced.join(", ")}`);
  }
  owned.push(`host keeps: ${mode.preserved.length === 0 ? "none" : mode.preserved.join(", ")}`);
  const line = `${mode.mode} (${owned.join("; ")})`;
  return mode.configured === mode.mode ? line : `${line} — ${mode.reason}`;
}

/** One bounded line: the launcher this session runs under, its child marker and its overlays. */
function provenanceLine(provenance: SessionProvenance): string {
  const session = provenance.child ? "delegated child session" : "top-level session";
  const overlay =
    provenance.overlay === "present"
      ? `present (${provenance.overlaySources.join(", ")})`
      : provenance.overlay === "unknown"
        ? `unknown (${provenance.overlayDetail ?? "the overlay sources could not be read"})`
        : "absent";
  return `${provenance.host} host, ${session}, overlay: ${overlay}`;
}

/** The adapter's three facts, rendered where `doctor` already reports mapping and ownership. */
function compatLines(compat: CompatibilityReport): string[] {
  const { identity, mode, provenance } = compat;
  return [
    `role mapping: ${identity.role.source} -> ${identity.role.role}`,
    `model profile mapping: ${identity.modelProfile.source} -> ${identity.modelProfile.profile}`,
    `tool ownership: ${toolOwnershipLine(mode)}`,
    `compat: ${provenanceLine(provenance)}`,
  ];
}

function outputLine(output: Config["output"]): string {
  return (
    `${output.mode} (` +
    `max delta chain: ${output.maxDeltaChain}, ` +
    `raw retention: ${output.retainRaw ? "on" : "off"}, ` +
    `retention days: ${output.retentionDays}, ` +
    `store MiB: ${output.maxStoreMiB})`
  );
}

function sortedEntries(
  counters: Record<string, { calls: number; bytes: number }>,
): Array<[string, { calls: number; bytes: number }]> {
  return Object.entries(counters).sort(([left], [right]) => left.localeCompare(right));
}

/** Dollars with up to six decimal places, trailing zeros trimmed; never a rounded claim. */
function formatUsd(total: number): string {
  const trimmed = total.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return `$${trimmed === "" || trimmed === "-0" ? "0" : trimmed}`;
}

function providerTelemetryLines(summary: ReturnType<typeof summarizeTelemetry>): string[] {
  const totals = summary.responses;
  if (totals.responses === 0) {
    return [];
  }
  const lines = [
    `  provider responses: ${totals.responses} (${totals.reported} reported, ${totals.unreported} unreported)`,
  ];
  const tokenParts: string[] = [];
  const tokenField = (label: string, reports: number, value: number): void => {
    if (reports > 0) {
      tokenParts.push(`${label} ${value}`);
    }
  };
  tokenField("input", totals.tokenReports.input, totals.inputTokens);
  tokenField("output", totals.tokenReports.output, totals.outputTokens);
  tokenField("cache read", totals.tokenReports.cacheRead, totals.cacheReadTokens);
  tokenField("cache write", totals.tokenReports.cacheWrite, totals.cacheWriteTokens);
  tokenField("cache write 1h", totals.tokenReports.cacheWrite1h, totals.cacheWrite1hTokens);
  tokenField("reasoning", totals.tokenReports.reasoning, totals.reasoningTokens);
  tokenField("total", totals.tokenReports.totalTokens, totals.totalTokens);
  if (tokenParts.length > 0) {
    lines.push(`  provider tokens: ${tokenParts.join(", ")}`);
  }
  for (const source of ["provider-reported", "catalog-estimated"] as const) {
    const bucket = totals.cost[source];
    if (bucket.totalsReported > 0) {
      lines.push(
        `  provider cost (${source}): ${formatUsd(bucket.totalUsd)} over ${bucket.totalsReported} response(s)`,
      );
    }
  }
  if (totals.cost.unknown.responses > 0) {
    lines.push(`  provider cost: unknown for ${totals.cost.unknown.responses} response(s)`);
  }
  lines.push(
    totals.ttft.count > 0
      ? `  ttft: avg ${Math.round(totals.ttft.totalMs / totals.ttft.count)} ms over ${totals.ttft.count} response(s), max ${totals.ttft.maxMs} ms`
      : `  ttft: unreported for ${totals.responses} response(s)`,
  );
  if (totals.turnDuration.count > 0) {
    lines.push(
      `  turn duration: avg ${Math.round(totals.turnDuration.totalMs / totals.turnDuration.count)} ms over ${totals.turnDuration.count} response(s), max ${totals.turnDuration.maxMs} ms`,
    );
  }
  if (summary.bytes > 0) {
    lines.push(`  token estimate: ${summary.estimatedTokens} (bytes/4, not billing)`);
  }
  return lines;
}

/**
 * This session's local counts, aggregated by the one summary the telemetry module owns: events,
 * direct calls, backend calls and bytes overall, then calls and bytes per tool and backend name.
 * A session that recorded nothing says so instead of printing zeros it did not measure.
 */
function telemetryLines(
  config: DoctorConfigState,
  metrics: DoctorTelemetryState | undefined,
  storage: DoctorStorageState | undefined,
): string[] {
  if (!config.config.telemetry.enabled) {
    return ["telemetry: off (telemetry.enabled is off; no metrics recorded)"];
  }
  const summary = summarizeTelemetry(metrics?.events ?? []);
  const omitted = metrics?.omitted ?? 0;
  if (summary.events === 0 && omitted === 0) {
    const why =
      storage?.status === "unavailable" ? "the store is not open" : "nothing was recorded this session";
    return [`telemetry: on (no measurements: ${why})`];
  }

  const parts = [
    `events: ${summary.events}`,
    `calls: ${summary.directCalls}`,
    `backend calls: ${summary.backendCalls}`,
    `bytes: ${summary.bytes}`,
  ];
  if (summary.dropped > 0) {
    parts.push(`dropped: ${summary.dropped}`);
  }
  if (omitted > 0) {
    parts.push(`not retained: ${omitted}`);
  }
  const lines = [`telemetry: on (${parts.join(", ")})`];
  lines.push(...ledgerLines(summary));
  lines.push(...providerTelemetryLines(summary));
  for (const [name, counters] of sortedEntries(summary.tools)) {
    lines.push(`  ${name}: calls: ${counters.calls}, bytes: ${counters.bytes}`);
  }
  for (const [name, counters] of sortedEntries(summary.backends)) {
    lines.push(`  ${name}: calls: ${counters.calls}, bytes: ${counters.bytes}`);
  }
  return lines;
}

/** The newest claim in one clause; `unknown` names the evidence that is missing. */
function claimLabel(state: ResultVisibility): string {
  switch (state.state) {
    case "present":
      return `present at request ${state.request} (pre-request transcript only)`;
    case "pending":
      return "pending (no later request observed)";
    case "absent":
      return `absent at request ${state.request}`;
    case "invalidated":
      return `invalidated (${state.reason})`;
    case "unknown":
      return `unknown (${state.reason})`;
  }
}

/** One bounded line: what the registry holds, and what it can prove about the newest result. */
function visibilityLine(visibility: DoctorVisibilityState): string {
  const parts = [`${visibility.deliveries} delivered`, `${visibility.observations} observations`];
  if ((visibility.failures ?? 0) > 0) {
    parts.push(`${visibility.failures} recorder errors`);
  }
  const claim = visibility.latest === undefined ? "none yet" : claimLabel(visibility.latest.state);
  return `visibility: registry on (${parts.join(", ")}; newest claim: ${claim})`;
}

/** A report line is one line: a provider's own message is clipped rather than wrapped. */
const MAX_PREFETCH_LINE_CHARS = 200;

/**
 * One line for the description seam (T4), in one of five states: `off`, `unknown`, `on`, `inactive`
 * and `inert`.
 *
 * `inert` is the state the recorded defect kept rediscovering: the arm is on, everything is
 * configured, and no request carries a line because the host filtered the carrier out of its tool
 * registry. It names the two invocations that were measured on the real host rather than saying
 * "configure the carrier".
 *
 * `inactive` is the same silence with a different cause: the host admitted the carrier, and the
 * session then deactivated it, so it is registered, in the inventory, and in no request. Reporting
 * `on` there — which is what reading the registry alone does — tells the operator a line the model
 * never receives.
 */
function descriptionLoadoutLine(state: DoctorDescriptionLoadoutState): string {
  if (!state.enabled) {
    return "loadout descriptions: off (features.augmentation is off; no line is added)";
  }
  if (state.admitted === "unknown") {
    return "loadout descriptions: unknown (the host did not report its tool inventory, so admission cannot be checked)";
  }
  if (state.active === "unknown") {
    return "loadout descriptions: unknown (the host did not report its active tool set, so the session's declarations cannot be read)";
  }
  const carried = state.active.filter((name) => state.admitted.includes(name));
  if (carried.length > 0) {
    return `loadout descriptions: on (carried by ${carried.join(", ")})`;
  }
  if (state.admitted.length > 0) {
    return (
      `loadout descriptions: inactive (${state.admitted.join(" and ")} ${state.admitted.length === 1 ? "is" : "are"} ` +
      `registered and admitted, and this session does not declare ${state.admitted.length === 1 ? "it" : "them"}; ` +
      `re-activate ${state.admitted.length === 1 ? "it" : "them"} in this session's tool selection to carry the line)`
    );
  }
  const first = state.carriers[0] ?? "surface_descriptions";
  return (
    `loadout descriptions: inert (the host's tool selection does not admit ${state.carriers.join(" or ")}; ` +
    `add it with --tools "…,${first}" or -t "+${first}")`
  );
}

function prefetchLine(config: Config, prefetch: DoctorPrefetchState | undefined): string {
  if (!config.prompts.enabled) {
    return "prefetch: off (prompts.enabled is off; no prompt hook is registered)";
  }
  if (!config.features.prefetch) {
    return "prefetch: off (features.prefetch is off; the arm is not asked)";
  }
  if (prefetch === undefined) {
    return "prefetch: on (no task observed yet in this session)";
  }
  const decision = prefetch.decision;
  const parts: string[] = [];
  if (decision.status === "injected") {
    parts.push(`injected ${String(decision.items)} locations (${String(decision.bytes)} bytes)`);
  } else {
    parts.push(PREFETCH_SKIP_REASON_TEXT[decision.reason]);
    if (decision.detail !== undefined) {
      parts.push(decision.detail);
    }
  }
  parts.push(`gathers: ${String(prefetch.gathers)}, queries: ${String(prefetch.queries)}`);
  if (prefetch.reused) {
    parts.push("reused for this turn");
  }
  const line = `prefetch: on (task: ${parts.join("; ")})`;
  return line.length <= MAX_PREFETCH_LINE_CHARS ? line : `${line.slice(0, MAX_PREFETCH_LINE_CHARS - 1)}…`;
}

/** Plain-text doctor report: package version plus one line per documented host capability. */
export function formatDoctorReport({
  version,
  capabilities,
  features,
  storage,
  explore,
  config,
  metrics,
  compat,
  visibility,
  prefetch,
  descriptionLoadout,
  memory,
  handoff,
  exploreUnreadable,
}: DoctorReport & { exploreUnreadable?: boolean }): string {
  const lines = [`${PACKAGE_NAME} doctor`, `package version: ${version}`];
  if (explore !== undefined || exploreUnreadable === true) {
    lines.push(exploreLine(exploreUnreadable === true ? undefined : explore));
  }
  lines.push("host capabilities:");
  for (const name of HOST_CAPABILITIES) {
    lines.push(`  ${name}: ${capabilities[name] ? "present" : "absent"}`);
  }
  if (features !== undefined) {
    lines.push("feature flags:");
    for (const [name, enabled] of Object.entries(features).sort(([left], [right]) => left.localeCompare(right))) {
      lines.push(`  ${name}: ${enabled ? "on" : "off"}`);
    }
  }
  if (storage !== undefined) {
    lines.push(storageLine(storage));
    if (storage.status === "opened" && storage.schemaVersion !== undefined) {
      lines.push(schemaLine(storage));
    }
  }
  if (config !== undefined) {
    lines.push(...configLines(config));
  }
  if (compat !== undefined) {
    lines.push(...compatLines(compat));
  }
  // Beside the ownership lines: this is about the same question — what the model is really told —
  // and it is the one place an operator can see that the arm is on but unreachable.
  if (descriptionLoadout !== undefined) {
    lines.push(descriptionLoadoutLine(descriptionLoadout));
  }
  if (memory !== undefined) {
    lines.push(memoryLine(memory));
  }
  if (handoff !== undefined) {
    lines.push(handoffLine(handoff));
  }
  // No configuration gate: the observer records whether or not an arm is on, so its line is the
  // only place an operator can see that the claim machinery is live.
  if (visibility !== undefined) {
    lines.push(visibilityLine(visibility));
  }
  if (config !== undefined) {
    lines.push(prefetchLine(config.config, prefetch));
    lines.push(`output: ${outputLine(config.config.output)}`);
    lines.push(...telemetryLines(config, metrics, storage));
  }
  return lines.join("\n");
}

function schemaLine(storage: DoctorStorageState): string {
  const warnings =
    storage.warnings === undefined || storage.warnings.length === 0
      ? "none"
      : storage.warnings.join(", ");
  return `store schema: version ${storage.schemaVersion ?? "unknown"}, warnings: ${warnings}`;
}

function storageLine(storage: DoctorStorageState): string {
  switch (storage.status) {
    case "opened":
      return "recall store: opened";
    case "unavailable":
      return `recall store: unavailable (${storage.reason ?? "unknown reason"})`;
    case "not-opened":
      return "recall store: not opened (recall is off, nothing was stored)";
  }
}

function usageText(): string {
  return (
    `/${COMMAND_NAME} ${DOCTOR_ARGUMENT} — report Pi host capabilities, feature flags, ` +
    `configuration and store state\n` +
    `/${COMMAND_NAME} ${CLEANUP_ARGUMENT} — delete this package's expired blobs and stale temporary files`
  );
}

interface SafeReport {
  features?: Record<string, boolean>;
  storage?: DoctorStorageState;
  explore?: DoctorExploreState;
  exploreUnreadable?: boolean;
  config?: DoctorConfigState;
  metrics?: DoctorTelemetryState;
  compat?: CompatibilityReport;
  visibility?: DoctorVisibilityState;
  prefetch?: DoctorPrefetchState;
  descriptionLoadout?: DoctorDescriptionLoadoutState;
  memory?: DoctorMemoryState;
  handoff?: DoctorHandoffState;
}

/** Live state, or the honest fallback when the runtime cannot answer. */
async function safeReport(deps: DoctorDeps | undefined, cwd: string): Promise<SafeReport> {
  if (deps === undefined) {
    return {};
  }
  let features: Record<string, boolean> | undefined;
  let storage: DoctorStorageState;
  try {
    features = deps.features();
  } catch {
    features = undefined;
  }
  try {
    storage = deps.storage();
  } catch {
    storage = { status: "not-opened" };
  }
  let explore: DoctorExploreState | undefined;
  let exploreUnreadable = false;
  try {
    explore = deps.explore === undefined ? undefined : await deps.explore(cwd);
  } catch {
    explore = undefined;
    exploreUnreadable = true;
  }
  let config: DoctorConfigState | undefined;
  try {
    config = deps.config?.();
  } catch {
    config = undefined;
  }
  let metrics: DoctorTelemetryState | undefined;
  try {
    metrics = deps.metrics?.();
  } catch {
    metrics = undefined;
  }
  let compat: CompatibilityReport | undefined;
  try {
    compat = deps.compat?.();
  } catch {
    compat = undefined;
  }
  let visibility: DoctorVisibilityState | undefined;
  try {
    visibility = deps.visibility?.();
  } catch {
    visibility = undefined;
  }
  let prefetch: DoctorPrefetchState | undefined;
  try {
    prefetch = deps.prefetch?.();
  } catch {
    prefetch = undefined;
  }
  let descriptionLoadout: DoctorDescriptionLoadoutState | undefined;
  try {
    descriptionLoadout = deps.descriptionLoadout?.();
  } catch {
    descriptionLoadout = undefined;
  }
  let memory: DoctorMemoryState | undefined;
  try { memory = deps.memory?.(); } catch { memory = undefined; }
  let handoff: DoctorHandoffState | undefined;
  try { handoff = deps.handoff?.(); } catch { handoff = undefined; }
  return {
    ...(features === undefined ? {} : { features }),
    storage,
    ...(explore === undefined ? {} : { explore }),
    ...(exploreUnreadable ? { exploreUnreadable } : {}),
    ...(config === undefined ? {} : { config }),
    ...(metrics === undefined ? {} : { metrics }),
    ...(compat === undefined ? {} : { compat }),
    ...(visibility === undefined ? {} : { visibility }),
    ...(prefetch === undefined ? {} : { prefetch }),
    ...(descriptionLoadout === undefined ? {} : { descriptionLoadout }),
    ...(memory === undefined ? {} : { memory }),
    ...(handoff === undefined ? {} : { handoff }),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Cleanup is deliberate and non-interactive; a runtime that cannot run it is reported, never retried. */
async function cleanupReport(deps: DoctorDeps | undefined): Promise<CleanupReport> {
  if (deps?.cleanup === undefined) {
    return { status: "refused", reason: "no-runtime" };
  }
  try {
    return await deps.cleanup();
  } catch (error) {
    return { status: "refused", reason: "error", detail: messageOf(error) };
  }
}

/** Register the `code-intelligence` command. Registers a handler only; no I/O here. */
export function registerDoctorCommand(
  pi: Pick<ExtensionAPI, "registerCommand">,
  deps?: DoctorDeps,
): void {
  pi.registerCommand(COMMAND_NAME, {
    description: COMMAND_DESCRIPTION,
    handler: async (args, ctx) => {
      const argument = args.trim();
      if (argument === CLEANUP_ARGUMENT) {
        const report = await cleanupReport(deps);
        ctx.ui.notify(
          formatCleanupReport(report),
          report.status === "cleaned" ? "info" : "warning",
        );
        return;
      }
      if (argument !== DOCTOR_ARGUMENT) {
        ctx.ui.notify(`${usageText()}\nunknown argument: ${argument || "(none)"}`, "warning");
        return;
      }

      ctx.ui.notify(
        formatDoctorReport({
          version: readPackageVersion(),
          capabilities: detectHostCapabilities(pi),
          ...(await safeReport(deps, ctx.cwd)),
        }),
        "info",
      );
    },
  });
}
