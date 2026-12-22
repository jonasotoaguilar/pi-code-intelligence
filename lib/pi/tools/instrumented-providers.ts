import type {
  StructuralProvider,
  TextSearchProvider,
} from "../../../contracts/ports.ts";
import type { TelemetryOutcome } from "../../../contracts/telemetry.ts";
import type { TelemetryRecorder, TelemetrySpan } from "../../telemetry/recorder.ts";

/**
 * Providers wrapped so every evidence call is counted as a child of the tool call that made it.
 *
 * The wrapper is transparent: same receiver, same arguments, same value or exception. It exists
 * only when telemetry is recording, so a call with telemetry off is the untouched provider.
 */

export interface InstrumentedProviderBundle {
  readonly structural?: StructuralProvider;
  readonly textual?: TextSearchProvider;
}

/** The outcome vocabulary telemetry uses, mapped from a provider result status. */
export function telemetryOutcomeOf(status: string): TelemetryOutcome {
  switch (status) {
    case "ok":
    case "no-matches":
      return "ok";
    case "partial":
    case "stale":
      return "partial";
    case "denied":
      return "denied";
    case "timeout":
      return "timeout";
    default:
      return "error";
  }
}

function statusOf(value: unknown): string {
  if (typeof value === "object" && value !== null && "status" in value) {
    const status = (value as { status?: unknown }).status;
    return typeof status === "string" ? status : "unknown";
  }
  return "unknown";
}

/**
 * The backend operation a structural provider's calls are recorded under, derived from the
 * provider's own declared `providerName`: CIE calls are `cie`, never mislabeled `codegraph`.
 * A provider that declares no name keeps the historical `codegraph` label (the same fallback
 * retrieval reporting uses), so existing providers and test doubles are unchanged.
 */
function structuralOperation(provider: StructuralProvider): "codegraph" | "cie" {
  return provider.providerName === "cie" ? "cie" : "codegraph";
}

function measured<Args extends readonly unknown[], Value>(
  call: (...args: Args) => Promise<Value>,
  operation: "codegraph" | "cie" | "ripgrep",
  recorder: TelemetryRecorder,
  span: TelemetrySpan,
): (...args: Args) => Promise<Value> {
  return async (...args: Args): Promise<Value> => {
    const startedAt = recorder.now();
    try {
      const value = await call(...args);
      span.child({
        operation,
        outcome: telemetryOutcomeOf(statusOf(value)),
        durationMs: recorder.now() - startedAt,
      });
      return value;
    } catch (error) {
      span.child({ operation, outcome: "error", durationMs: recorder.now() - startedAt });
      throw error;
    }
  };
}

export function instrumentProviders(
  providers: InstrumentedProviderBundle,
  recorder: TelemetryRecorder,
  span: TelemetrySpan,
): InstrumentedProviderBundle {
  const structural = providers.structural;
  const textual = providers.textual;
  const operation = structural === undefined ? "codegraph" : structuralOperation(structural);
  return {
    ...(structural === undefined
      ? {}
      : {
          structural: {
            ...structural,
            open: measured(structural.open.bind(structural), operation, recorder, span),
            search: measured(structural.search.bind(structural), operation, recorder, span),
            inspect: measured(structural.inspect.bind(structural), operation, recorder, span),
            relationships: measured(structural.relationships.bind(structural), operation, recorder, span),
            impact: measured(structural.impact.bind(structural), operation, recorder, span),
            status: measured(structural.status.bind(structural), operation, recorder, span),
            synchronize: measured(structural.synchronize.bind(structural), operation, recorder, span),
            snapshot: measured(structural.snapshot.bind(structural), operation, recorder, span),
          } satisfies StructuralProvider,
        }),
    ...(textual === undefined
      ? {}
      : {
          textual: {
            ...textual,
            search: measured(textual.search.bind(textual), "ripgrep", recorder, span),
          } satisfies TextSearchProvider,
        }),
  };
}
