import { readFileSync } from "node:fs";

/** Reads a UTF-8 text file from an already-resolved path. */
export function readTextFile(path) {
  return readFileSync(path, "utf8");
}
