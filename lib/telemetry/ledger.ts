import {
  TOKEN_LEDGER_KINDS,
  type TelemetryEvent,
  type TokenLedgerEntry,
  type TokenLedgerKind,
} from "../../contracts/telemetry.ts";
import { estimateTokens } from "./redaction.ts";
import {
  TELEMETRY_RESPONSE_OPERATION,
  type ProviderUsage,
  type TelemetryEventWithResponse,
} from "./types.ts";

/**
 * Slice 5 token ledger (telemetry-only over the existing telemetry fields).
 *
 * Aggregates delivered tokens per section/provider/tool without a parallel accounting system:
 * explicit additive `tokenLedger` entries on an event win for that event; otherwise the entry is
 * derived from the fields the event already carries (tool output bytes + its bytes/4 estimate, or
 * a provider response's reported cacheRead/cacheWrite). It never cuts anything off — totals are
 * reported, never enforced (plan §12 Q5). Distinct keys are bounded; overflow is counted, not
 * silently dropped.
 */

export const TOKEN_LEDGER_MAX_KEYS = 64;

export interface TokenLedgerTotals {
  entries: number;
  deliveredBytes: number;
  estimatedTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheReadReports: number;
  cacheWriteReports: number;
}

export interface TokenLedgerSummary {
  entries: Partial<Record<TokenLedgerKind, Record<string, TokenLedgerTotals>>>;
  totals: TokenLedgerTotals;
  /** Distinct (kind, name) keys beyond the bound, counted so the cap is visible. */
  omittedKeys: number;
}

function emptyTotals(): TokenLedgerTotals {
  return {
    entries: 0,
    deliveredBytes: 0,
    estimatedTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheReadReports: 0,
    cacheWriteReports: 0,
  };
}

function nonNeg(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Sanitize caller-supplied ledger entries at the recorder edge: allow-listed kinds, bounded codes. */
export function sanitizeLedgerEntry(raw: unknown): TokenLedgerEntry | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const entry = raw as Record<string, unknown>;
  const kind = entry["kind"];
  if (typeof kind !== "string" || !(TOKEN_LEDGER_KINDS as readonly string[]).includes(kind)) return undefined;
  const nameRaw = typeof entry["name"] === "string" ? entry["name"] : "";
  const name = nameRaw
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (name === "") return undefined;
  const deliveredBytes = nonNeg(typeof entry["deliveredBytes"] === "number" ? entry["deliveredBytes"] : undefined);
  const estimatedTokens = nonNeg(
    typeof entry["estimatedTokens"] === "number" ? entry["estimatedTokens"] : undefined,
  );
  const cacheRead = typeof entry["cacheReadTokens"] === "number" ? nonNeg(entry["cacheReadTokens"]) : undefined;
  const cacheWrite = typeof entry["cacheWriteTokens"] === "number" ? nonNeg(entry["cacheWriteTokens"]) : undefined;
  // A reported zero is still a report; keep the field whenever the caller supplied a finite number.
  return {
    kind: kind as TokenLedgerKind,
    name,
    deliveredBytes,
    estimatedTokens,
    ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
  };
}

export function sanitizeTokenLedger(input: readonly unknown[] | undefined): readonly TokenLedgerEntry[] | undefined {
  if (input === undefined) return undefined;
  const out: TokenLedgerEntry[] = [];
  for (const raw of input) {
    const entry = sanitizeLedgerEntry(raw);
    if (entry !== undefined) out.push(entry);
    if (out.length >= 8) break;
  }
  return out.length === 0 ? undefined : out;
}

type AnyEvent = TelemetryEvent | TelemetryEventWithResponse;

function providerUsageOf(event: AnyEvent): ProviderUsage | undefined {
  return (event as TelemetryEventWithResponse).providerUsage;
}

export function summarizeTokenLedger(events: readonly AnyEvent[]): TokenLedgerSummary {
  const entries: TokenLedgerSummary["entries"] = {};
  const totals = emptyTotals();
  let omittedKeys = 0;
  let distinctKeys = 0;
  const seenOmitted = new Set<string>();

  const add = (kind: TokenLedgerKind, name: string, fields: Partial<TokenLedgerTotals>): void => {
    const key = `${kind}\u0000${name}`;
    let bucket = entries[kind]?.[name];
    if (bucket === undefined) {
      if (distinctKeys >= TOKEN_LEDGER_MAX_KEYS) {
        if (!seenOmitted.has(key)) {
          seenOmitted.add(key);
          omittedKeys += 1;
        }
        return;
      }
      distinctKeys += 1;
      bucket = emptyTotals();
      (entries[kind] ??= {})[name] = bucket;
    }
    bucket.entries += fields.entries ?? 1;
    bucket.deliveredBytes += fields.deliveredBytes ?? 0;
    bucket.estimatedTokens += fields.estimatedTokens ?? 0;
    bucket.cacheReadTokens += fields.cacheReadTokens ?? 0;
    bucket.cacheWriteTokens += fields.cacheWriteTokens ?? 0;
    bucket.cacheReadReports += fields.cacheReadReports ?? 0;
    bucket.cacheWriteReports += fields.cacheWriteReports ?? 0;
    totals.entries += fields.entries ?? 1;
    totals.deliveredBytes += fields.deliveredBytes ?? 0;
    totals.estimatedTokens += fields.estimatedTokens ?? 0;
    totals.cacheReadTokens += fields.cacheReadTokens ?? 0;
    totals.cacheWriteTokens += fields.cacheWriteTokens ?? 0;
    totals.cacheReadReports += fields.cacheReadReports ?? 0;
    totals.cacheWriteReports += fields.cacheWriteReports ?? 0;
  };

  for (const raw of events) {
    const event = raw as AnyEvent & { tokenLedger?: readonly TokenLedgerEntry[] };
    if (event.tokenLedger !== undefined && event.tokenLedger.length > 0) {
      for (const entry of event.tokenLedger) {
        add(entry.kind, entry.name, {
          deliveredBytes: nonNeg(entry.deliveredBytes),
          estimatedTokens: nonNeg(entry.estimatedTokens),
          ...(entry.cacheReadTokens === undefined
            ? {}
            : { cacheReadTokens: nonNeg(entry.cacheReadTokens), cacheReadReports: 1 }),
          ...(entry.cacheWriteTokens === undefined
            ? {}
            : { cacheWriteTokens: nonNeg(entry.cacheWriteTokens), cacheWriteReports: 1 }),
        });
      }
      continue;
    }
    const usage = providerUsageOf(event);
    const isResponse = event.operation === TELEMETRY_RESPONSE_OPERATION || usage !== undefined;
    if (isResponse) {
      add("provider", TELEMETRY_RESPONSE_OPERATION, {
        deliveredBytes: nonNeg(event.outputBytes),
        estimatedTokens: 0,
        ...(usage?.cacheRead === undefined ? {} : { cacheReadTokens: nonNeg(usage.cacheRead), cacheReadReports: 1 }),
        ...(usage?.cacheWrite === undefined
          ? {}
          : { cacheWriteTokens: nonNeg(usage.cacheWrite), cacheWriteReports: 1 }),
      });
      continue;
    }
    if (event.operation === "telemetry") continue;
    // Tool/backend events: delivered bytes are the event's own output; tokens stay bytes/4.
    // Backend operations (cie/ripgrep/filesystem) ledger under provider, tools under tool.
    const bytes = nonNeg(event.outputBytes);
    const isBackend = event.operation === "cie" || event.operation === "ripgrep" || event.operation === "filesystem";
    add(isBackend ? "provider" : "tool", event.operation, {
      deliveredBytes: bytes,
      estimatedTokens: estimateTokens(bytes).value,
    });
  }

  return { entries, totals, omittedKeys };
}
