import { readFileSync } from "node:fs";

/** Reads a file as UTF-8 text. The path is used exactly as given; the caller owns where it came from. */
export function readTextFile(path: string): string {
  return readFileSync(path, "utf8");
}
