import { posix } from "node:path";

import {
  normalizeRelativePath,
  stripRustStringsAndComments,
  uniqueSorted,
  type WorkspaceView,
} from "./context.ts";
import type { FileDependencyResult, GraphGap } from "./types.ts";

function findCrateDir(view: WorkspaceView, file: string): string {
  let dir = posix.dirname(file);
  if (dir === ".") dir = "";
  for (;;) {
    const manifest = dir.length === 0 ? "Cargo.toml" : `${dir}/Cargo.toml`;
    if (view.hasFile(manifest)) return dir;
    if (dir.length === 0) return "";
    const parent = posix.dirname(dir);
    dir = parent === "." ? "" : parent;
  }
}

function withCratePrefix(crateDir: string, relative: string): string {
  return crateDir.length === 0 ? relative : `${crateDir}/${relative}`;
}

function crateRelative(crateDir: string, file: string): string | undefined {
  if (crateDir.length === 0) return file;
  const prefix = `${crateDir}/`;
  return file.startsWith(prefix) ? file.slice(prefix.length) : undefined;
}

function childModuleBase(file: string): string {
  const baseName = posix.basename(file);
  if (baseName === "lib.rs" || baseName === "main.rs" || baseName === "mod.rs") {
    const dir = posix.dirname(file);
    return dir === "." ? "" : dir;
  }
  if (/^tests\/[^/]+\.rs$/.test(file)) {
    const dir = posix.dirname(file);
    return dir === "." ? "" : dir;
  }
  return file.endsWith(".rs") ? file.slice(0, -3) : file;
}

function joinModBase(baseDir: string, remainder: string): string {
  const joined = posix.normalize(posix.join(baseDir === "" ? "" : baseDir, remainder));
  return joined === "." ? "" : joined;
}

function resolveModuleCandidate(view: WorkspaceView, baseDir: string, name: string): string | undefined {
  const fileCandidate = joinModBase(baseDir, `${name}.rs`);
  if (view.hasFile(fileCandidate)) return fileCandidate;
  const modCandidate = joinModBase(baseDir, `${name}/mod.rs`);
  if (view.hasFile(modCandidate)) return modCandidate;
  return undefined;
}

interface RustModRef {
  readonly name: string;
  readonly path?: string;
}

function parseModRefs(rawSource: string, codeSource: string): RustModRef[] {
  const refs: RustModRef[] = [];
  let pendingPath: string | undefined;
  const rawLines = rawSource.split(/\r?\n/);
  const codeLines = codeSource.split(/\r?\n/);
  for (let index = 0; index < codeLines.length; index += 1) {
    const codeLine = (codeLines[index] as string).trim();
    const line = (rawLines[index] ?? "").trim();
    if (codeLine.length === 0) continue;
    if (/^#\[\s*path\b/.test(codeLine) && /\bmod\s+\w+\s*;/.test(codeLine)) {
      const combined = /^#\[\s*path\s*=\s*"([^"]+)"\s*\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/.exec(line);
      if (combined !== null) {
        refs.push({ name: combined[2] as string, path: combined[1] as string });
        pendingPath = undefined;
        continue;
      }
    }
    if (/^#\[\s*path\s*=\s*\]$/.test(codeLine) || /^#\[\s*path\s*=\s*\s*\]$/.test(codeLine)) {
      const pathOnly = /^#\[\s*path\s*=\s*"([^"]+)"\s*\]$/.exec(line);
      if (pathOnly !== null) {
        pendingPath = pathOnly[1] as string;
        continue;
      }
    }
    const modMatch = /^(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/.exec(codeLine);
    if (modMatch !== null) {
      refs.push(pendingPath === undefined ? { name: modMatch[1] as string } : { name: modMatch[1] as string, path: pendingPath });
      pendingPath = undefined;
      continue;
    }
    if (!codeLine.startsWith("#[") && !codeLine.startsWith("//")) pendingPath = undefined;
  }
  return refs;
}

function resolveCrateReference(
  view: WorkspaceView,
  crateDir: string,
  segments: readonly string[],
): string | undefined {
  const srcPrefix = withCratePrefix(crateDir, "src");
  for (let length = segments.length; length >= 1; length -= 1) {
    const relative = segments.slice(0, length).join("/");
    const fileCandidate = `${srcPrefix}/${relative}.rs`;
    if (view.hasFile(fileCandidate)) return fileCandidate;
    const modCandidate = `${srcPrefix}/${relative}/mod.rs`;
    if (view.hasFile(modCandidate)) return modCandidate;
  }
  return undefined;
}

export function extractRustFromView(view: WorkspaceView, file: string): FileDependencyResult {
  const loaded = view.readText(file);
  if (loaded.text === undefined) {
    return {
      file,
      language: "rust",
      supported: true,
      dependencies: [],
      gaps: loaded.gap === undefined ? [] : [loaded.gap],
    };
  }
  const crateDir = findCrateDir(view, file);
  const crateRelativePath = crateRelative(crateDir, file) ?? file;
  const isIntegration = crateRelativePath.startsWith("tests/") && crateRelativePath.endsWith(".rs");
  const code = stripRustStringsAndComments(loaded.text);
  const gaps: GraphGap[] = [];
  const dependencies: string[] = [];

  const srcPrefix = withCratePrefix(crateDir, "src");
  const crateSourceFiles = view.files.filter(
    (candidate) => candidate.startsWith(`${srcPrefix}/`) && candidate.endsWith(".rs"),
  );

  if (isIntegration) dependencies.push(...crateSourceFiles);

  const modRefs = parseModRefs(loaded.text, code);
  for (const modRef of modRefs) {
    if (modRef.path !== undefined) {
      const resolved = normalizeRelativePath(
        posix.join(posix.dirname(file) === "." ? "" : posix.dirname(file), modRef.path),
      );
      if (resolved !== undefined && view.hasFile(resolved)) {
        dependencies.push(resolved);
      } else {
        gaps.push({ code: "rust-module-unresolved", file, detail: `#[path = "${modRef.path}"] mod ${modRef.name}` });
      }
      continue;
    }
    const baseDir = childModuleBase(file);
    const resolved = resolveModuleCandidate(view, baseDir, modRef.name);
    if (resolved !== undefined) {
      dependencies.push(resolved);
    } else {
      gaps.push({ code: "rust-module-unresolved", file, detail: `mod ${modRef.name}` });
    }
  }

  let includeLiteralCount = 0;
  const rawLines = loaded.text.split(/\r?\n/);
  const codeLines = code.split(/\r?\n/);
  for (let index = 0; index < codeLines.length; index += 1) {
    const codeLine = codeLines[index] as string;
    if (!/\binclude_(?:str|bytes)!\s*\(/.test(codeLine)) continue;
    const rawLine = rawLines[index] as string;
    const includePattern = /\binclude_(?:str|bytes)!\s*\(\s*"([^"]+)"\s*\)/g;
    for (const match of rawLine.matchAll(includePattern)) {
      includeLiteralCount += 1;
      const literal = match[1] as string;
      const base = posix.dirname(file) === "." ? "" : posix.dirname(file);
      const resolved = normalizeRelativePath(posix.join(base, literal));
      if (resolved !== undefined && view.hasFile(resolved)) {
        dependencies.push(resolved);
      } else {
        gaps.push({ code: "rust-include-unresolved", file, detail: literal });
      }
    }
  }
  const includeCallPattern = /\binclude_(?:str|bytes)!\s*\(/g;
  const includeCallCount = [...code.matchAll(includeCallPattern)].length;
  if (includeCallCount > includeLiteralCount) {
    gaps.push({ code: "rust-include-unresolved", file, detail: "non-literal include_str!/include_bytes!" });
  }
  if (/\binclude!\s*\(/.test(code)) {
    gaps.push({ code: "rust-include-unresolved", file, detail: "include! macro expansion is not statically mapped" });
  }

  for (const match of code.matchAll(/\bcrate::([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)/g)) {
    const segments = (match[1] as string).split("::");
    const resolved = resolveCrateReference(view, crateDir, segments);
    if (resolved !== undefined && resolved !== file) {
      dependencies.push(resolved);
      continue;
    }
    const crateRoot = view.hasFile(`${srcPrefix}/lib.rs`)
      ? `${srcPrefix}/lib.rs`
      : view.hasFile(`${srcPrefix}/main.rs`)
        ? `${srcPrefix}/main.rs`
        : undefined;
    if (crateRoot !== undefined && crateRoot !== file) dependencies.push(crateRoot);
  }

  return {
    file,
    language: "rust",
    supported: true,
    dependencies: uniqueSorted(dependencies),
    gaps,
  };
}
