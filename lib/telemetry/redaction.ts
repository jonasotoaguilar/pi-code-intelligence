import { isAbsolute, relative, sep } from "node:path";

import {
  TELEMETRY_ESTIMATE_BASIS,
  TELEMETRY_ESTIMATE_LABEL,
  TELEMETRY_MAX_TEXT_CHARS,
  TOKEN_ESTIMATE_BYTES_PER_TOKEN,
  type TokenEstimate,
} from "../../contracts/telemetry.ts";
import type { ProviderUsage, ProviderUsageCost } from "./types.ts";

/**
 * Redaction rules for local telemetry: only bounded, structural facts survive.
 *
 * A limitation or fallback keeps its reason code and drops the free-text tail (an error message
 * can quote a secret), a path is only recorded when it stays inside the workspace, and a command
 * line is reduced to its first word plus counts of arguments it withheld.
 */

/** Stated instead of a value that cannot be proven safe to record. */
export const REDACTED_CODE = "redacted";
const CODE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const CODE_MAX = 48;

/** One stable lowercase code from a caller string: the part before its first separator. */
export function telemetryCode(value: string): string {
  if (typeof value !== "string") {
    return REDACTED_CODE;
  }
  const head = value.trim().toLowerCase().split(/[:=]/, 1)[0] ?? "";
  if (head.length === 0 || head.length > CODE_MAX || !CODE_PATTERN.test(head)) {
    return REDACTED_CODE;
  }
  return head;
}

/** Deduplicated, ordered codes with a hard bound. */
export function telemetryCodes(values: readonly string[], limit: number): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    seen.add(telemetryCode(value));
    if (seen.size >= limit) {
      break;
    }
  }
  return [...seen].slice(0, limit);
}

/** Bounded text for the two explicitly opted-in fields; never splits a surrogate pair. */
export function boundTelemetryText(value: string, maxChars = TELEMETRY_MAX_TEXT_CHARS): string {
  if (typeof value !== "string" || value.length === 0) {
    return "";
  }
  if (value.length <= maxChars) {
    return value;
  }
  const cut = value.slice(0, maxChars);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** A workspace-relative path, or nothing when the value cannot be proven to stay inside it. */
export function workspaceRelativePath(value: unknown, root?: string): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > 400) {
    return undefined;
  }
  let relativePath = trimmed;
  if (isAbsolute(trimmed)) {
    if (root === undefined || root === "") {
      return undefined;
    }
    relativePath = relative(root, trimmed);
    if (relativePath === "" || relativePath.startsWith("..") || isAbsolute(relativePath)) {
      return undefined;
    }
  }
  if (/^[a-zA-Z]:[\\/]/.test(relativePath)) {
    return undefined;
  }
  const normalized = relativePath.split(sep).join("/").replace(/\\/g, "/");
  if (normalized.startsWith("/") || normalized.startsWith("~")) {
    return undefined;
  }
  if (normalized.split("/").some((segment) => segment === "..")) {
    return undefined;
  }
  return normalized.length <= 200 ? normalized : undefined;
}

export interface CommandShape {
  /** The first word, when it is a plain executable name; otherwise `unknown`. */
  word: string;
  argumentCount: number;
  /** Arguments withheld from the shape because they look like values or credentials. */
  redactedArgumentCount: number;
  bytes: number;
}

const WORD_PATTERN = /^[A-Za-z0-9._/-]{1,32}$/;

function looksSecret(token: string): boolean {
  return (
    token.includes("=") ||
    token.includes("://") ||
    /bearer/i.test(token) ||
    /^(?:--password|--token|--secret|--api-key)/i.test(token) ||
    /(?:ghp_|gho_|sk-|xox[bpoa]-|AKIA|eyJ)/i.test(token) ||
    token.length > 40
  );
}

/** A command line becomes a word and counts: the raw arguments never enter an event. */
export function shapeCommand(command: string): CommandShape {
  const tokens = command.trim().split(/\s+/).filter((token) => token.length > 0);
  const first = tokens[0] ?? "";
  const base = first.split("/").at(-1) ?? "";
  const word = WORD_PATTERN.test(first) && base.length > 0 ? base : "unknown";
  const args = tokens.slice(1);
  return {
    word,
    argumentCount: args.length,
    redactedArgumentCount: args.filter(looksSecret).length,
    bytes: Buffer.byteLength(command, "utf8"),
  };
}

/** A finite, non-negative number floored to an integer, or undefined when the value is not one. */
function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
}

/** A finite, non-negative dollar figure kept as reported, or undefined when it is not one. */
function costValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Reduces a host `usage` object (pinned Pi 1.10 `Usage`) to the numbers it actually reported.
 *
 * Only allow-listed numeric fields survive; every other field (content, keys, notes) is dropped
 * by construction. A field that is missing, negative or non-finite stays absent, and a usage
 * with no readable token field at all is unreported (`undefined`), never a zeroed record.
 * The cost source derives only from pinned fields and describes the total's provenance:
 * `cost.totalFromProvider === true` with a usable total is `provider-reported`; a usable total
 * without that flag is Pi's catalog-derived estimate (`catalog-estimated`); with no usable
 * total — including component-only costs — the source is `unknown` and no total is attached.
 * Surviving components are host-reported numbers kept as figures, never as a sourced total.
 */
export function sanitizeProviderUsage(value: unknown): ProviderUsage | undefined {
  const usage = recordOf(value);
  if (usage === undefined) {
    return undefined;
  }
  const tokens = {
    input: tokenCount(usage["input"]),
    output: tokenCount(usage["output"]),
    cacheRead: tokenCount(usage["cacheRead"]),
    cacheWrite: tokenCount(usage["cacheWrite"]),
    cacheWrite1h: tokenCount(usage["cacheWrite1h"]),
    reasoning: tokenCount(usage["reasoning"]),
    totalTokens: tokenCount(usage["totalTokens"]),
  };
  if (Object.values(tokens).every((field) => field === undefined)) {
    return undefined;
  }
  const rawCost = recordOf(usage["cost"]);
  const cost: ProviderUsageCost = {};
  if (rawCost !== undefined) {
    for (const field of ["input", "output", "cacheRead", "cacheWrite", "total"] as const) {
      const parsed = costValue(rawCost[field]);
      if (parsed !== undefined) {
        cost[field] = parsed;
      }
    }
  }
  const hasCost = Object.keys(cost).length > 0;
  const costSource =
    cost.total === undefined
      ? "unknown"
      : rawCost?.["totalFromProvider"] === true
        ? "provider-reported"
        : "catalog-estimated";
  return {
    ...(tokens.input === undefined ? {} : { input: tokens.input }),
    ...(tokens.output === undefined ? {} : { output: tokens.output }),
    ...(tokens.cacheRead === undefined ? {} : { cacheRead: tokens.cacheRead }),
    ...(tokens.cacheWrite === undefined ? {} : { cacheWrite: tokens.cacheWrite }),
    ...(tokens.cacheWrite1h === undefined ? {} : { cacheWrite1h: tokens.cacheWrite1h }),
    ...(tokens.reasoning === undefined ? {} : { reasoning: tokens.reasoning }),
    ...(tokens.totalTokens === undefined ? {} : { totalTokens: tokens.totalTokens }),
    ...(hasCost ? { cost } : {}),
    costSource,
  };
}

/** A duration in milliseconds worth recording: finite and non-negative, floored; else absent. */
export function sanitizeDurationMs(value: unknown): number | undefined {
  return tokenCount(value);
}

/** The usage proxy F05 reports: bytes/4, explicitly labeled an estimate and never billing. */
export function estimateTokens(bytes: number): TokenEstimate {
  const safe = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
  return {
    value: Math.ceil(safe / TOKEN_ESTIMATE_BYTES_PER_TOKEN),
    label: TELEMETRY_ESTIMATE_LABEL,
    basis: TELEMETRY_ESTIMATE_BASIS,
    billing: "not-billing",
  };
}
