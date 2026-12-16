import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readTextFile } from "../../util/fs.mjs";

const REPORTS_ROOT = resolve(fileURLToPath(new URL("../../../data/reports/", import.meta.url)));

export function readReport(name) {
  const target = join(REPORTS_ROOT, name);
  return readTextFile(target);
}
