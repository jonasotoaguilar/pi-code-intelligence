import { posix } from "node:path";

import { stripSlashComments, uniqueSorted, type WorkspaceView } from "./context.ts";
import type { FileDependencyResult, GraphGap } from "./types.ts";

function packageDirOf(file: string): string {
  const dir = posix.dirname(file);
  return dir === "." ? "" : dir;
}

function parseGoModule(view: WorkspaceView, file: string): string | undefined {
  // Resolve the nearest ancestor go.mod (nested Go modules are valid workspaces), then fall
  // back to the workspace root. Only a missing module directive is a workspace-level gap.
  let dir = posix.dirname(file);
  if (dir === ".") dir = "";
  for (;;) {
    const candidate = dir.length === 0 ? "go.mod" : `${dir}/go.mod`;
    if (view.hasFile(candidate)) {
      const loaded = view.readText(candidate);
      if (loaded.text === undefined) return undefined;
      const match = /^\s*module\s+(?:"([^"]+)"|([^\s]+))/m.exec(loaded.text);
      if (match === null) return undefined;
      return (match[1] ?? match[2] ?? "").trim();
    }
    if (dir.length === 0) return undefined;
    const parent = posix.dirname(dir);
    dir = parent === "." ? "" : parent;
  }
}

interface ParsedGoImports {
  readonly imports: readonly string[];
  readonly gaps: readonly GraphGap[];
}

function parseGoImports(source: string, file: string): ParsedGoImports {
  const imports: string[] = [];
  const gaps: GraphGap[] = [];
  let inBlock = false;
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (!inBlock) {
      if (/^import\s*\(/.test(line)) {
        inBlock = true;
        if (line.includes(")")) inBlock = false;
        continue;
      }
      const single = /^import\s+(?:[A-Za-z_.][\w.]*\s+)?"([^"]+)"/.exec(line) ?? /^import\s+(?:[A-Za-z_.][\w.]*\s+)?`([^`]+)`/.exec(line);
      if (single !== null) imports.push(single[1] as string);
      continue;
    }
    if (line.startsWith(")")) {
      inBlock = false;
      continue;
    }
    const blockImport =
      /^(?:[A-Za-z_.][\w.]*\s+)?"([^"]+)"/.exec(line) ??
      /^(?:[A-Za-z_.][\w.]*\s+)?`([^`]+)`/.exec(line);
    if (blockImport !== null) imports.push(blockImport[1] as string);
  }
  if (inBlock) {
    gaps.push({ code: "parse-error", file, detail: "unterminated import block" });
  }
  return { imports: uniqueSorted(imports), gaps };
}

export function extractGoFromView(view: WorkspaceView, file: string): FileDependencyResult {
  const loaded = view.readText(file);
  if (loaded.text === undefined) {
    return {
      file,
      language: "go",
      supported: true,
      dependencies: [],
      gaps: loaded.gap === undefined ? [] : [loaded.gap],
    };
  }
  const modulePath = parseGoModule(view, file);
  const gaps: GraphGap[] = [];
  const dependencies: string[] = [];
  const externalImports: string[] = [];
  if (modulePath === undefined) {
    gaps.push({ code: "go-mod-missing", file, detail: "go.mod module directive is missing or unreadable" });
  }
  const source = stripSlashComments(loaded.text);
  const parsed = parseGoImports(source, file);
  gaps.push(...parsed.gaps);
  const ownDir = packageDirOf(file);
  const isTestFile = file.endsWith("_test.go");

  const nonTestFilesInDir = (dir: string): string[] =>
    view.files.filter((candidate) => {
      if (!candidate.endsWith(".go") || candidate.endsWith("_test.go")) return false;
      return packageDirOf(candidate) === dir;
    });

  const addLocalPackage = (importPath: string): void => {
    if (modulePath === undefined) return;
    let suffix: string | undefined;
    if (importPath === modulePath) suffix = "";
    else if (importPath.startsWith(`${modulePath}/`)) suffix = importPath.slice(modulePath.length + 1);
    if (suffix === undefined) {
      externalImports.push(importPath);
      return;
    }
    const dir = suffix;
    const packageFiles = nonTestFilesInDir(dir);
    if (packageFiles.length === 0) {
      gaps.push({ code: "unresolved-local-package", file, detail: importPath });
      return;
    }
    dependencies.push(...packageFiles);
  };

  if (isTestFile) dependencies.push(...nonTestFilesInDir(ownDir));
  for (const importPath of parsed.imports) addLocalPackage(importPath);

  return {
    file,
    language: "go",
    supported: true,
    dependencies: uniqueSorted(dependencies),
    gaps,
    externalImports: uniqueSorted(externalImports),
  };
}
