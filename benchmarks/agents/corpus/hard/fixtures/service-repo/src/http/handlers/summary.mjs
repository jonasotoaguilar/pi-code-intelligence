import { renderSummary } from "../../domain/reports/summary.mjs";

/** Answers `GET /reports/summary`: returns the summary line for the requested label. */
export function handleSummary(request) {
  const label = String(request.query?.label ?? "weekly");
  return { status: 200, body: renderSummary(label) };
}
