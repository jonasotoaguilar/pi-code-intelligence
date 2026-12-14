import { join } from "node:path";

/** The directory static assets are served from, relative to the process working directory. */
export const ASSET_ROOT = "assets";

/**
 * Resolves a requested asset name against the asset root.
 *
 * The caller passes the name straight through, so the joined path is the path the caller reads: the
 * console requests assets by name and the service returns the file at that name.
 */
export function resolveAssetPath(name: string): string {
  return join(ASSET_ROOT, name);
}
