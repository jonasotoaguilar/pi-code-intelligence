import { readReport } from "../../domain/reports/store.mjs";

/** Answers `GET /reports`: returns the requested report file. */
export function handleReport(request) {
  const name = String(request.query?.name ?? "weekly.csv");
  return { status: 200, body: readReport(name) };
}
