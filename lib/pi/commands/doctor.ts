import { readFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import {
  detectHostCapabilities,
  HOST_CAPABILITIES,
  type HostCapabilities,
} from "../host/capabilities.ts";

export const PACKAGE_NAME = "pi-code-intelligence";
export const COMMAND_NAME = "code-intelligence";
export const DOCTOR_ARGUMENT = "doctor";

const COMMAND_DESCRIPTION =
  "Report Pi host capabilities and package version (read-only diagnostics)";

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

export interface DoctorReport {
  version: string;
  capabilities: HostCapabilities;
}

/** Plain-text doctor report: package version plus one line per documented host capability. */
export function formatDoctorReport({ version, capabilities }: DoctorReport): string {
  const lines = [`${PACKAGE_NAME} doctor`, `package version: ${version}`, "host capabilities:"];
  for (const name of HOST_CAPABILITIES) {
    lines.push(`  ${name}: ${capabilities[name] ? "present" : "absent"}`);
  }
  return lines.join("\n");
}

function usageText(): string {
  return `/${COMMAND_NAME} ${DOCTOR_ARGUMENT} — report Pi host capabilities and package version`;
}

/** Register the `code-intelligence` command. Registers a handler only; no I/O here. */
export function registerDoctorCommand(pi: Pick<ExtensionAPI, "registerCommand">): void {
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
        }),
        "info",
      );
    },
  });
}
