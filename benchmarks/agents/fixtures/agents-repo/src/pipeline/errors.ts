/** A pipeline problem, carrying the stage that raised it. */
export class PipelineError extends Error {
  readonly stage: string;

  constructor(stage: string, message: string) {
    super(message);
    this.name = "PipelineError";
    this.stage = stage;
  }
}

/** One line for a log sink, whatever was thrown. */
export function describeError(error: unknown): string {
  if (error instanceof PipelineError) {
    return `${error.stage}: ${error.message}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
