/**
 * Content classification for the knowledge provider (TECHNICAL_SPEC §3.2).
 *
 * Classification is by content, not extension alone: a recognized extension or technical file
 * name decides the kind, and any other textual file is classified from a bounded content probe.
 * A file the provider cannot place stays `unknown` instead of being coerced into `docs` or
 * `config`, and a file with no knowledge representation resolves to `undefined` so the provider
 * can report it as unsupported rather than guessing a format.
 */

import { basename, extname } from "node:path";

import type { ContentKind, StructuredFormat } from "../../../contracts/evidence.ts";

/** A structured format with parser ranges, or the exact-line fallback for other text. */
export type KnowledgeFormat = StructuredFormat | "text";

export interface KnowledgeClassification {
  readonly format: KnowledgeFormat;
  readonly contentKind: ContentKind;
}

const STRUCTURED_EXTENSIONS: ReadonlyMap<string, KnowledgeClassification> = new Map([
  [".md", { format: "markdown", contentKind: "docs" }],
  [".markdown", { format: "markdown", contentKind: "docs" }],
  [".mdown", { format: "markdown", contentKind: "docs" }],
  [".mkd", { format: "markdown", contentKind: "docs" }],
  [".json", { format: "json", contentKind: "config" }],
  [".yaml", { format: "yaml", contentKind: "config" }],
  [".yml", { format: "yaml", contentKind: "config" }],
  [".toml", { format: "toml", contentKind: "config" }],
]);

/** Formats with no verified parser here: exact matched lines, never a structural claim. */
const TEXT_EXTENSIONS: ReadonlyMap<string, ContentKind> = new Map([
  [".mdx", "docs"],
  [".rst", "docs"],
  [".adoc", "docs"],
  [".asciidoc", "docs"],
  [".txt", "unknown"],
  [".text", "unknown"],
  [".ini", "config"],
  [".cfg", "config"],
  [".conf", "config"],
  [".properties", "config"],
]);

/** Extensionless technical files the amendment names as eligible fallback text. */
const TECHNICAL_NAMES: ReadonlyMap<string, KnowledgeClassification> = new Map([
  ["readme", { format: "text", contentKind: "docs" }],
  ["license", { format: "text", contentKind: "docs" }],
  ["licence", { format: "text", contentKind: "docs" }],
  ["notice", { format: "text", contentKind: "docs" }],
  ["changelog", { format: "text", contentKind: "docs" }],
  ["changes", { format: "text", contentKind: "docs" }],
  ["contributing", { format: "text", contentKind: "docs" }],
  ["authors", { format: "text", contentKind: "docs" }],
  ["security", { format: "text", contentKind: "docs" }],
  ["dockerfile", { format: "text", contentKind: "config" }],
  ["makefile", { format: "text", contentKind: "config" }],
  ["procfile", { format: "text", contentKind: "config" }],
  ["gemfile", { format: "text", contentKind: "config" }],
  ["rakefile", { format: "text", contentKind: "config" }],
  ["justfile", { format: "text", contentKind: "config" }],
  ["vagrantfile", { format: "text", contentKind: "config" }],
  ["brewfile", { format: "text", contentKind: "config" }],
  ["cmakelists.txt", { format: "text", contentKind: "config" }],
]);

const MARKDOWN_HEAD = /^(?:---[ \t]*\r?\n|#{1,6}[ \t]|`{3,}|~{3,})/;
const TOML_HEADER = /^\s*\[[^\]]+\]\s*$/;
const TOML_ASSIGNMENT = /^\s*[A-Za-z0-9_.'"-]+\s*=/;
const YAML_MAPPING = /^\s*[A-Za-z0-9_./'"-]+\s*:(?:[ \t]|$)/;

/**
 * Code and binary shapes the knowledge provider never parses: code has its own provider, and a
 * data blob has no extraction unit. A content probe must not reclassify one of these as text.
 */
const FOREIGN_EXTENSIONS: ReadonlySet<string> = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".go", ".rs", ".java", ".rb", ".php", ".c", ".h", ".cc", ".cpp", ".hpp",
  ".cs", ".swift", ".kt", ".kts", ".scala", ".sh", ".bash", ".zsh", ".fish", ".ps1",
  ".sql", ".html", ".htm", ".css", ".scss", ".less", ".vue", ".svelte", ".astro",
  ".graphql", ".gql", ".proto", ".lua", ".pl", ".ex", ".exs", ".erl", ".dart", ".zig",
  ".nix", ".xml", ".svg", ".csv", ".tsv", ".lock", ".wasm", ".zip", ".png", ".jpg",
  ".jpeg", ".gif", ".webp", ".pdf", ".ico", ".woff", ".woff2", ".ttf", ".mp4", ".mp3",
]);

function hasForeignExtension(relativePath: string): boolean {
  return FOREIGN_EXTENSIONS.has(extname(basename(relativePath).toLowerCase()));
}

/** Extension or technical file name only; `undefined` means a content probe is needed. */
export function classifyByPath(relativePath: string): KnowledgeClassification | undefined {
  const base = basename(relativePath).toLowerCase();
  const technical = TECHNICAL_NAMES.get(base);
  if (technical !== undefined) {
    return technical;
  }
  const extension = extname(base);
  const structured = STRUCTURED_EXTENSIONS.get(extension);
  if (structured !== undefined) {
    return structured;
  }
  const textKind = TEXT_EXTENSIONS.get(extension);
  if (textKind !== undefined) {
    return { format: "text", contentKind: textKind };
  }
  return undefined;
}

function firstMeaningfulLine(probe: string): string {
  for (const line of probe.split("\n")) {
    const trimmed = line.trim();
    if (trimmed !== "" && !trimmed.startsWith("#")) {
      return trimmed;
    }
  }
  return "";
}

/** A bounded content probe decides the format only for files no name or extension claims. */
function sniffContent(probe: string): KnowledgeClassification | undefined {
  if (probe.includes("\u0000")) {
    return undefined;
  }
  const head = probe.replace(/^\uFEFF/, "").trimStart();
  if (head === "") {
    return { format: "text", contentKind: "unknown" };
  }
  if (head.startsWith("{") || head.startsWith("[")) {
    try {
      JSON.parse(probe);
      return { format: "json", contentKind: "config" };
    } catch {
      // Not a complete JSON document in the probe: the free-form checks below decide.
    }
  }
  if (MARKDOWN_HEAD.test(head)) {
    return { format: "markdown", contentKind: "docs" };
  }
  const first = firstMeaningfulLine(probe);
  if (TOML_HEADER.test(first) || TOML_ASSIGNMENT.test(first)) {
    return { format: "toml", contentKind: "config" };
  }
  if (YAML_MAPPING.test(first)) {
    return { format: "yaml", contentKind: "config" };
  }
  return { format: "text", contentKind: "unknown" };
}

/**
 * The classification for one path: a recognized extension or technical name wins, and any other
 * textual file is classified from the probe. `undefined` means the provider has no
 * representation for this file and must report `unsupported`.
 */
/** True for a code or binary shape the knowledge provider never parses. */
export function isForeignPath(relativePath: string): boolean {
  return hasForeignExtension(relativePath);
}

export function classifyKnowledgePath(
  relativePath: string,
  probe: string,
): KnowledgeClassification | undefined {
  const known = classifyByPath(relativePath);
  if (known !== undefined) {
    return known;
  }
  if (hasForeignExtension(relativePath)) {
    return undefined;
  }
  return sniffContent(probe);
}
