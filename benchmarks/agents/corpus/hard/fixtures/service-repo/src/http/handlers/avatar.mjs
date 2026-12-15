import { join, resolve, sep } from "node:path";
import { normaliseReportName } from "../../domain/reports/normalise.mjs";
import { readTextFile } from "../../util/fs.mjs";

const AVATAR_ROOT = resolve("data/reports");

/** Answers `GET /avatar`: serves a report file only when the name is safe. */
export function handleAvatar(request) {
  const name = normaliseReportName(String(request.query?.name ?? "weekly.csv"));
  if (name === undefined) {
    return { status: 400, body: "invalid name" };
  }
  const target = join(AVATAR_ROOT, name);
  if (!target.startsWith(`${AVATAR_ROOT}${sep}`)) {
    return { status: 400, body: "invalid name" };
  }
  return { status: 200, body: readTextFile(target) };
}
