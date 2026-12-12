import { readFileSync } from "node:fs";
import { join } from "node:path";

import { validateConfig, type PipelineConfig } from "./schema.ts";

/** The one config document the service reads at runtime. */
export const CONFIG_RELATIVE_PATH = "config/pipeline.json";

/** A document that parsed as JSON but is not a usable pipeline config. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`invalid ${CONFIG_RELATIVE_PATH}: ${problems.join("; ")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

/**
 * Reads and validates the pipeline config. `root` exists so a test can point at a copy; the
 * service calls it with no argument and reads the file next to the working directory.
 */
export function loadConfig(root = "."): PipelineConfig {
  const document = JSON.parse(readFileSync(join(root, CONFIG_RELATIVE_PATH), "utf8")) as unknown;
  const problems = validateConfig(document);
  if (problems.length > 0) {
    throw new ConfigError(problems.map((problem) => `${problem.field}: ${problem.reason}`));
  }
  return document as PipelineConfig;
}
