/**
 * Reads this package's private prompt assets. Paths resolve from the package root through
 * `import.meta.url`, never from the user's working directory, and every failure is reported as a
 * section that is omitted rather than an exception that could fail a session.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { PromptSectionName, SectionAsset } from "../../policy/compose.ts";
import { isRoleName } from "../../policy/roles.ts";

export const DEFAULT_PROMPTS_ROOT = fileURLToPath(new URL("../../../assets/prompts/", import.meta.url));

const KIND_LABEL: Readonly<Record<PromptSectionName, string>> = {
  global: "global",
  role: "role",
  model: "model",
};

function assetPath(root: string, section: PromptSectionName, name: string): string {
  switch (section) {
    case "global":
      return join(root, "global.md");
    case "role":
      return join(root, "roles", `${name}.md`);
    case "model":
      return join(root, "models", `${name}.md`);
  }
}

function invalidName(section: PromptSectionName): SectionAsset {
  return { status: "missing", reason: `invalid ${KIND_LABEL[section]} name` };
}

export function readPromptAsset(
  section: PromptSectionName,
  name: string,
  root: string = DEFAULT_PROMPTS_ROOT,
): SectionAsset {
  if (section !== "global" && !isRoleName(name)) {
    return invalidName(section);
  }
  const path = assetPath(root, section, name);
  try {
    return { status: "loaded", text: readFileSync(path, "utf8") };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      if (section === "global") {
        return { status: "missing", reason: `asset not found: ${path}` };
      }
      return { status: "missing", reason: `no asset for ${KIND_LABEL[section]} "${name}"` };
    }
    const detail = code ?? (error instanceof Error ? error.message : String(error));
    return { status: "unreadable", reason: `cannot read asset: ${path} (${detail})` };
  }
}

export type PromptAssetReader = (section: PromptSectionName, name: string) => SectionAsset;

export function createPromptAssetReader(root: string = DEFAULT_PROMPTS_ROOT): PromptAssetReader {
  return (section, name) => readPromptAsset(section, name, root);
}
