import { posix } from "node:path";

import {
  stripPythonStringsAndComments,
  uniqueSorted,
  type WorkspaceView,
} from "./context.ts";
import type { FileDependencyResult, GraphGap } from "./types.ts";

function fileExists(view: WorkspaceView, file: string): boolean {
  return view.hasFile(file);
}

function resolveModule(view: WorkspaceView, baseDir: string, moduleName: string): string | undefined {
  const relative = moduleName
    .split(".")
    .filter((part) => part.length > 0)
    .join("/");
  if (relative.length === 0) return undefined;
  const base = baseDir === "." || baseDir.length === 0 ? relative : posix.join(baseDir, relative);
  const moduleFile = `${base}.py`;
  if (fileExists(view, moduleFile)) return moduleFile;
  const packageFile = posix.join(base, "__init__.py");
  if (fileExists(view, packageFile)) return packageFile;
  return undefined;
}

function topLevelExists(view: WorkspaceView, moduleName: string): boolean {
  const top = moduleName.split(".")[0] ?? "";
  if (top.length === 0) return false;
  if (view.hasFile(`${top}.py`) || view.hasFile(`${top}/__init__.py`)) return true;
  return view.files.some((file) => file.startsWith(`${top}/`));
}

function parseImportedNames(body: string): string[] {
  const cleaned = body.replace(/[()]/g, " ").replace(/\\/g, " ");
  const names: string[] = [];
  for (const piece of cleaned.split(",")) {
    const trimmed = piece.trim();
    if (trimmed.length === 0 || trimmed === "*") continue;
    const match = /^([A-Za-z_]\w*)(?:\s+as\s+[A-Za-z_]\w*)?$/.exec(trimmed);
    if (match !== null) names.push(match[1] as string);
  }
  return names;
}

export function extractPythonFromView(view: WorkspaceView, file: string): FileDependencyResult {
  const loaded = view.readText(file);
  if (loaded.text === undefined) {
    return {
      file,
      language: "python",
      supported: true,
      dependencies: [],
      gaps: loaded.gap === undefined ? [] : [loaded.gap],
    };
  }
  const stripped = stripPythonStringsAndComments(loaded.text);
  const gaps: GraphGap[] = [];
  const dependencies: string[] = [];
  const externalImports: string[] = [];

  if (/\b__import__\s*\(/.test(stripped) || /\bimport_module\s*\(/.test(stripped)) {
    gaps.push({
      code: "dynamic-python-import",
      file,
      detail: "dynamic import via __import__/importlib.import_module",
    });
  }

  const resolveAbsolute = (moduleName: string): void => {
    const resolved = resolveModule(view, "", moduleName);
    if (resolved !== undefined) {
      dependencies.push(resolved);
    } else if (topLevelExists(view, moduleName)) {
      gaps.push({ code: "unresolved-module", file, detail: moduleName });
    } else {
      externalImports.push(moduleName);
    }
  };

  for (const rawLine of stripped.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (line.startsWith("import ")) {
      const body = line.slice("import ".length);
      for (const piece of body.split(",")) {
        const match = /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)(?:\s+as\s+[A-Za-z_]\w*)?$/.exec(piece.trim());
        if (match !== null) resolveAbsolute(match[1] as string);
      }
      continue;
    }
    if (!line.startsWith("from ")) continue;
    const match = /^from\s+([.\w]+)\s+import\s+(.+)$/.exec(line);
    if (match === null) continue;
    const rawModule = match[1] as string;
    const names = parseImportedNames(match[2] as string);
    if (rawModule.startsWith(".")) {
      const dotsMatch = /^(\.+)(.*)$/.exec(rawModule);
      const dots = dotsMatch?.[1]?.length ?? 1;
      const modulePart = dotsMatch?.[2] ?? "";
      let baseDir = posix.dirname(file);
      if (baseDir === ".") baseDir = "";
      let escaped = false;
      for (let level = 1; level < dots; level += 1) {
        if (baseDir.length === 0) {
          escaped = true;
          break;
        }
        const parent = posix.dirname(baseDir);
        baseDir = parent === "." ? "" : parent;
      }
      if (escaped) {
        gaps.push({ code: "unresolved-module", file, detail: rawModule });
        continue;
      }
      if (modulePart.length > 0) {
        const resolved = resolveModule(view, baseDir, modulePart);
        if (resolved === undefined) {
          gaps.push({ code: "unresolved-module", file, detail: rawModule });
          continue;
        }
        dependencies.push(resolved);
        for (const name of names) {
          const submodule = resolveModule(view, baseDir, `${modulePart}.${name}`);
          if (submodule !== undefined) dependencies.push(submodule);
        }
      } else {
        let found = false;
        for (const name of names) {
          const submodule = resolveModule(view, baseDir, name);
          if (submodule !== undefined) {
            dependencies.push(submodule);
            found = true;
          }
        }
        if (!found) {
          const initFile = baseDir.length === 0 ? "__init__.py" : posix.join(baseDir, "__init__.py");
          if (fileExists(view, initFile)) {
            dependencies.push(initFile);
            found = true;
          }
        }
        if (!found) gaps.push({ code: "unresolved-module", file, detail: rawModule });
      }
      continue;
    }
    const resolved = resolveModule(view, "", rawModule);
    if (resolved === undefined) {
      if (topLevelExists(view, rawModule)) {
        gaps.push({ code: "unresolved-module", file, detail: rawModule });
      } else {
        externalImports.push(rawModule);
      }
      continue;
    }
    dependencies.push(resolved);
    for (const name of names) {
      const submodule = resolveModule(view, "", `${rawModule}.${name}`);
      if (submodule !== undefined) dependencies.push(submodule);
    }
  }

  return {
    file,
    language: "python",
    supported: true,
    dependencies: uniqueSorted(dependencies),
    gaps,
    externalImports: uniqueSorted(externalImports),
  };
}
