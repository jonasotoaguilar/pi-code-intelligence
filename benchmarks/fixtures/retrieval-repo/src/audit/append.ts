import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function appendLine(path: string, line: string): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${line}\n`, "utf8");
}
