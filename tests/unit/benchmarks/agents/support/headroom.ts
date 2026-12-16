import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { HEADROOM_FIXTURE_DIR } from "../../../../../benchmarks/agents/corpus/headroom/workspace.ts";

/**
 * Test-only re-derivation of the headroom corpus' gold from the committed fixture bytes.
 *
 * The corpus asserts what a repository *means* — which file an import reaches, which caller a name
 * resolves to, which method a risky line sits inside — so a gold that drifted from the bytes would
 * silently measure itself. These helpers read the fixture the way a resolver would and let the tests
 * compare the answer with the tree, independently of the probe that grades a cell.
 *
 * Nothing here is package code: it resolves relative specifiers, follows re-export sleeves and
 * counts braces, which is all these four questions need. It never writes and never starts a process.
 */

export const FIXTURE = HEADROOM_FIXTURE_DIR;

export function read(relativePath: string): string {
  return readFileSync(join(FIXTURE, relativePath), "utf8");
}

export function lines(relativePath: string): string[] {
  return read(relativePath).split("\n");
}

/** Repo-relative path of a module specifier as written in `fromFile`, or `undefined` if it does not resolve. */
export function resolveSpecifier(fromFile: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) {
    return undefined;
  }
  const base = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  // The fixture writes explicit `.ts` specifiers, which is what makes its own tests runnable with
  // Node's type stripping; a bare specifier is still accepted so the helper does not depend on style.
  const candidates = base.endsWith(".ts") ? [base] : [`${base}.ts`, `${base}/index.ts`];
  for (const candidate of candidates) {
    if (existsSync(join(FIXTURE, candidate))) {
      return candidate;
    }
  }
  return undefined;
}

const NAMED_IMPORT = /\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*"([^"]+)"/g;
const NAMESPACE_IMPORT = /\bimport\s+\*\s+as\s+([A-Za-z0-9_$]+)\s*from\s*"([^"]+)"/g;
const NAMED_EXPORT = /\bexport\s+(?:type\s+)?\{([^}]*)\}\s*(?:from\s*"([^"]+)")?/g;
const STAR_EXPORT = /\bexport\s+\*\s+from\s*"([^"]+)"/g;

interface ImportedName {
  readonly imported: string;
  readonly local: string;
  readonly module: string;
}

/** The names a file imports, aliases resolved, for the two import forms this fixture uses. */
export function namedImports(file: string): readonly ImportedName[] {
  const source = read(file);
  const found: ImportedName[] = [];
  for (const match of source.matchAll(NAMED_IMPORT)) {
    const [names, specifier] = [match[1] ?? "", match[2] ?? ""];
    for (const entry of names.split(",")) {
      const [imported, alias] = entry.trim().split(/\s+as\s+/);
      const name = (imported ?? "").trim();
      const keyword = name.replace(/^type\s+/, "");
      if (keyword.length === 0) {
        continue;
      }
      found.push({ imported: keyword, local: (alias ?? keyword).trim(), module: specifier });
    }
  }
  return found;
}

/** Files imported as a namespace, so a call through them is `local.member(`. */
export function namespaceImports(file: string): readonly { readonly local: string; readonly module: string }[] {
  return [...read(file).matchAll(NAMESPACE_IMPORT)].map((match) => ({
    local: match[1] ?? "",
    module: match[2] ?? "",
  }));
}

/**
 * The module that *declares* `name`, following re-export sleeves and `export *` from `module`.
 *
 * Identity matters here: the fixture holds two functions called `appendEntry`, so "some module
 * exports that name" is not the question — "this name resolves to the contract's declaration" is.
 * `undefined` means nothing reachable from `module` exports it.
 */
export function resolveExportedName(module: string, name: string, seen: Set<string> = new Set()): string | undefined {
  if (seen.has(module)) {
    return undefined;
  }
  seen.add(module);
  const source = read(module);
  const declaration = new RegExp(
    `\\bexport\\s+(?:async\\s+)?(?:function|const|class|interface|type)\\s+${name}\\b`,
  );
  if (declaration.test(source)) {
    return module;
  }
  for (const match of source.matchAll(NAMED_EXPORT)) {
    const specifier = match[2];
    const names = (match[1] ?? "").split(",").map((entry) => entry.trim().split(/\s+as\s+/)[0]?.replace(/^type\s+/, "") ?? "");
    if (!names.includes(name)) {
      continue;
    }
    if (specifier === undefined) {
      return module;
    }
    const resolved = resolveSpecifier(module, specifier);
    const declared = resolved === undefined ? undefined : resolveExportedName(resolved, name, seen);
    if (declared !== undefined) {
      return declared;
    }
  }
  for (const match of source.matchAll(STAR_EXPORT)) {
    const resolved = resolveSpecifier(module, match[1] ?? "");
    const declared = resolved === undefined ? undefined : resolveExportedName(resolved, name, seen);
    if (declared !== undefined) {
      return declared;
    }
  }
  return undefined;
}

/**
 * Every file that imports `name` from a module exporting it and then calls it, whether the call goes
 * through the imported name, an alias or a namespace. The declaring module itself is never a caller.
 */
export function callersOf(name: string, declaringModule: string, files: readonly string[]): readonly string[] {
  const callers: string[] = [];
  for (const file of files) {
    if (file === declaringModule) {
      continue;
    }
    const body = read(file)
      .split("\n")
      .filter((line) => !/^\s*import\b/.test(line) && !/^\s*export\s+(?:type\s+)?\{/.test(line))
      .join("\n");
    const throughName = namedImports(file).some((entry) => {
      if (entry.imported !== name) {
        return false;
      }
      const resolved = resolveSpecifier(file, entry.module);
      return resolved !== undefined && resolveExportedName(resolved, name) === declaringModule && new RegExp(`\\b${entry.local}\\s*\\(`).test(body);
    });
    const throughNamespace = namespaceImports(file).some((entry) => {
      const resolved = resolveSpecifier(file, entry.module);
      return (
        resolved !== undefined &&
        resolveExportedName(resolved, name) === declaringModule &&
        new RegExp(`\\b${entry.local}\\s*\\.\\s*${name}\\s*\\(`).test(body)
      );
    });
    if (throughName || throughNamespace) {
      callers.push(file);
    }
  }
  return callers.sort();
}

/** The 1-based first and last line of a function declaration's body, by brace counting. */
export function methodRange(file: string, method: string): { readonly start: number; readonly end: number } | undefined {
  const source = lines(file);
  const declaration = new RegExp(`\\b(?:async\\s+)?function\\s+${method}\\b`);
  const start = source.findIndex((line) => declaration.test(line));
  if (start < 0) {
    return undefined;
  }
  let depth = 0;
  let opened = false;
  for (let index = start; index < source.length; index += 1) {
    for (const character of source[index] ?? "") {
      if (character === "{") {
        depth += 1;
        opened = true;
      } else if (character === "}") {
        depth -= 1;
      }
    }
    if (opened && depth === 0) {
      return { start: start + 1, end: index + 1 };
    }
  }
  return undefined;
}

/** Every committed fixture file under `directory`, repository-relative, sorted. */
export function filesUnder(directory: string): readonly string[] {
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(join(FIXTURE, current), { withFileTypes: true })) {
      const next = `${current}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(next);
      } else if (entry.isFile()) {
        found.push(next);
      }
    }
  };
  walk(directory);
  return found.sort();
}
