import { posix } from "node:path";

import { languageForFile, normalizeRelativePath, WorkspaceView } from "./context.ts";
import { extractGoFromView } from "./go.ts";
import { extractJsFromView } from "./js.ts";
import { extractPythonFromView } from "./python.ts";
import { extractRustFromView } from "./rust.ts";
import type { ExtractFileOptions, FileDependencyResult, SourceLanguage } from "./types.ts";

export function extractFileFromView(view: WorkspaceView, rawFile: string): FileDependencyResult {
  const file = normalizeRelativePath(rawFile);
  if (file === undefined) {
    return {
      file: rawFile,
      language: "unknown",
      supported: false,
      dependencies: [],
      gaps: [{ code: "unsupported-language", file: rawFile, detail: "path is not workspace-relative" }],
    };
  }
  const language = languageForFile(file);
  switch (language) {
    case "js":
      return extractJsFromView(view, file);
    case "python":
      return extractPythonFromView(view, file);
    case "go":
      return extractGoFromView(view, file);
    case "rust":
      return extractRustFromView(view, file);
    default:
      return {
        file,
        language: "unknown",
        supported: false,
        dependencies: [],
        gaps: [
          {
            code: "unsupported-language",
            file,
            detail: `no static extractor for ${posix.extname(file) || "extensionless"} files`,
          },
        ],
      };
  }
}

/** Public single-file extraction entry point. Bounded reads, no code execution. */
export function extractFileDependencies(
  root: string,
  file: string,
  options: ExtractFileOptions = {},
): FileDependencyResult {
  const view = new WorkspaceView(root, options);
  return extractFileFromView(view, file);
}

export function sourceLanguageForFile(file: string): SourceLanguage {
  return languageForFile(file);
}
