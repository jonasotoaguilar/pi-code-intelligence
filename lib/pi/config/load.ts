import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  resolveConfig,
  type Config,
  type ConfigDiagnostic,
  type ConfigLayer,
  type ConfigLayerName,
} from "../../../contracts/config.ts";

/**
 * Reads the configuration layers this slice supports: the global file in the agent home and the
 * project file under `.pi`. Resolution, precedence and the project safety rules stay in
 * contracts/config.ts; this module only locates, reads and reports unreadable files.
 *
 * Reading is lazy (per session start), never at import time, and never throws: a missing or
 * broken file degrades to the lower layers with a diagnostic.
 */

export const CONFIG_DIRECTORY = "code-intelligence";
export const CONFIG_FILE = "config.json";
export const PROJECT_CONFIG_DIRECTORY = ".pi";
export const PROJECT_CONFIG_FILE = "code-intelligence.json";

export interface ConfigLocation {
  agentDir: string;
  cwd: string;
}

export interface ConfigPaths {
  /** Global layer: `<agent home>/code-intelligence/config.json`. */
  global: string;
  /** Project layer: `<cwd>/.pi/code-intelligence.json`. */
  project: string;
}

export function configPaths(location: ConfigLocation): ConfigPaths {
  return {
    global: join(location.agentDir, CONFIG_DIRECTORY, CONFIG_FILE),
    project: join(location.cwd, PROJECT_CONFIG_DIRECTORY, PROJECT_CONFIG_FILE),
  };
}

export interface LoadConfigInput extends ConfigLocation {
  projectTrusted: boolean;
}

export interface LoadedConfig {
  config: Config;
  sources: Record<string, ConfigLayerName>;
  diagnostics: ConfigDiagnostic[];
  paths: ConfigPaths;
}

interface LayerRead {
  value: ConfigLayer | undefined;
  diagnostics: ConfigDiagnostic[];
}

function readLayer(path: string, layer: ConfigLayerName): LayerRead {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { value: undefined, diagnostics: [] };
    }
    return {
      value: undefined,
      diagnostics: [{ layer, path: "", code: "invalid", message: `cannot read ${path}` }],
    };
  }
  try {
    return { value: JSON.parse(text) as ConfigLayer, diagnostics: [] };
  } catch (error) {
    return {
      value: undefined,
      diagnostics: [
        {
          layer,
          path: "",
          code: "invalid",
          message: `${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
}

export function loadConfig(input: LoadConfigInput): LoadedConfig {
  const paths = configPaths(input);
  const global = readLayer(paths.global, "global");
  const project = readLayer(paths.project, "project");
  const resolved = resolveConfig({
    ...(global.value === undefined ? {} : { global: global.value }),
    ...(project.value === undefined ? {} : { project: project.value }),
    projectTrusted: input.projectTrusted,
  });
  return {
    config: resolved.config,
    sources: resolved.sources,
    diagnostics: [...global.diagnostics, ...project.diagnostics, ...resolved.diagnostics],
    paths,
  };
}
