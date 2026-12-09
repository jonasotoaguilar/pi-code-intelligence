import { readFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import type { IndexState } from "../../../contracts/evidence.ts";
import {
  detectHostCapabilities,
  HOST_CAPABILITIES,
  type HostCapabilities,
} from "../host/capabilities.ts";

export const PACKAGE_NAME = "pi-code-intelligence";
export const COMMAND_NAME = "code-intelligence";
export const DOCTOR_ARGUMENT = "doctor";

const COMMAND_DESCRIPTION =
  "Report Pi host capabilities, feature flags and store state (read-only diagnostics)";

const PACKAGE_MANIFEST_URL = new URL("../../../package.json", import.meta.url);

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
  };
}

export interface DoctorReport {
  version: string;
  capabilities: HostCapabilities;
  /** Active gate arms; omitted keeps the report to host capabilities only. */
  features?: Record<string, boolean>;
  storage?: DoctorStorageState;
  explore?: DoctorExploreState;
}

/** Live state the command reads at call time; never cached, never mutating. */
export interface DoctorDeps {
  features(): Record<string, boolean>;
  storage(): DoctorStorageState;
  /** Optional: a bounded read-only probe of the structural provider. */
  explore?(cwd: string): DoctorExploreState | Promise<DoctorExploreState>;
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
    return "explore: on (no structural provider configured)";
  }
  const label = provider.status === "missing" ? "not-initialized" : provider.status;
  const index = provider.indexState === undefined ? "" : `; index: ${provider.indexState}`;
  const detail = provider.detail === undefined ? "" : ` — ${provider.detail}`;
  return `explore: on (codegraph: ${label}${index}${detail})`;
}

/** Plain-text doctor report: package version plus one line per documented host capability. */
export function formatDoctorReport({
  version,
  capabilities,
  features,
  storage,
  explore,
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
  }
  return lines.join("\n");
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
  return `/${COMMAND_NAME} ${DOCTOR_ARGUMENT} — report Pi host capabilities, feature flags and store state`;
}

interface SafeReport {
  features?: Record<string, boolean>;
  storage?: DoctorStorageState;
  explore?: DoctorExploreState;
  exploreUnreadable?: boolean;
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
  return {
    ...(features === undefined ? {} : { features }),
    storage,
    ...(explore === undefined ? {} : { explore }),
    ...(exploreUnreadable ? { exploreUnreadable } : {}),
  };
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
