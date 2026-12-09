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

function measured<Args extends readonly unknown[], Value>(
  call: (...args: Args) => Promise<Value>,
  operation: "codegraph" | "ripgrep",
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
  return {
    ...(structural === undefined
      ? {}
      : {
          structural: {
            ...structural,
            open: measured(structural.open.bind(structural), "codegraph", recorder, span),
            search: measured(structural.search.bind(structural), "codegraph", recorder, span),
            inspect: measured(structural.inspect.bind(structural), "codegraph", recorder, span),
            relationships: measured(structural.relationships.bind(structural), "codegraph", recorder, span),
            impact: measured(structural.impact.bind(structural), "codegraph", recorder, span),
            status: measured(structural.status.bind(structural), "codegraph", recorder, span),
            synchronize: measured(structural.synchronize.bind(structural), "codegraph", recorder, span),
            snapshot: measured(structural.snapshot.bind(structural), "codegraph", recorder, span),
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
