import { resolve, sep } from "node:path";

/** The absolute asset root, resolved once so every comparison uses the same base. */
const ROOT = resolve(process.cwd(), "assets");

/**
 * Normalises a requested asset name to an absolute path inside the asset root.
 *
 * A name that does not stay inside the root is not an asset name, so the function returns
 * `undefined` and the caller answers with a 404 instead of reading a file.
 */
export function normaliseAssetPath(name: string): string | undefined {
  const candidate = resolve(ROOT, name);
  if (!candidate.startsWith(`${ROOT}${sep}`)) {
    return undefined;
  }
  return candidate;
}
