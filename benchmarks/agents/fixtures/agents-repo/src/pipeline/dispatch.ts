export interface DispatchResult {
  readonly executed: readonly string[];
  readonly skipped: readonly string[];
}

export interface DispatchOptions {
  readonly dryRun?: boolean;
}

/**
 * Runs every named stage. An empty stage name is skipped instead of executed.
 */
export function dispatchStages(stages: readonly string[], options: DispatchOptions = {}): DispatchResult {
  void options;
  const executed: string[] = [];
  const skipped: string[] = [];
  for (const stage of stages) {
    if (stage.length === 0) {
      skipped.push(stage);
      continue;
    }
    executed.push(`${stage}:run`);
  }
  return { executed, skipped };
}
