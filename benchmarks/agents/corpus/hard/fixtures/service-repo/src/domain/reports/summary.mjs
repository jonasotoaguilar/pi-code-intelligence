import { runProcess } from "../../util/shell.mjs";

/** Builds the human summary line for a report label. */
export function renderSummary(label) {
  const command = `printf 'report:%s' ${label}`;
  return runProcess("/bin/sh", ["-c", command]).trim();
}
