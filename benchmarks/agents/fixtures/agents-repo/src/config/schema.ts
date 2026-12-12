/**
 * Shape of the one config document the service loads. `validateConfig` is the only place that
 * decides whether a parsed document is usable, so the loader and the tests agree on the rules.
 */

export interface GatewayConfig {
  readonly protocolVersion: string;
  readonly headerName: string;
}

export interface LimitsConfig {
  readonly maxStages: number;
  readonly retryAttempts: number;
}

export interface PipelineConfig {
  readonly gateway: GatewayConfig;
  readonly limits: LimitsConfig;
}

/** One reason a parsed document is not a valid pipeline config. */
export interface ConfigProblem {
  readonly field: string;
  readonly reason: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function checkString(root: Record<string, unknown>, field: string, path: string): ConfigProblem[] {
  const value = root[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    return [{ field: path, reason: "expected a non-empty string" }];
  }
  return [];
}

function checkPositiveInteger(root: Record<string, unknown>, field: string, path: string): ConfigProblem[] {
  const value = root[field];
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    return [{ field: path, reason: "expected a positive integer" }];
  }
  return [];
}

/** Every problem in `value`, in field order; an empty list means the document is usable. */
export function validateConfig(value: unknown): readonly ConfigProblem[] {
  if (!isRecord(value)) {
    return [{ field: "$", reason: "expected an object" }];
  }
  const problems: ConfigProblem[] = [];
  const gateway = value["gateway"];
  const limits = value["limits"];
  if (!isRecord(gateway)) {
    problems.push({ field: "gateway", reason: "expected an object" });
  } else {
    problems.push(...checkString(gateway, "protocolVersion", "gateway.protocolVersion"));
    problems.push(...checkString(gateway, "headerName", "gateway.headerName"));
  }
  if (!isRecord(limits)) {
    problems.push({ field: "limits", reason: "expected an object" });
  } else {
    problems.push(...checkPositiveInteger(limits, "maxStages", "limits.maxStages"));
    problems.push(...checkPositiveInteger(limits, "retryAttempts", "limits.retryAttempts"));
  }
  return problems;
}
