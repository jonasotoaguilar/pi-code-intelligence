import { buildFilter } from "../../db/filter.mjs";
import { runStatement } from "../../db/engine.mjs";

/** Answers `GET /search`: runs the parameterised filter for the query. */
export function handleSearch(request) {
  const filter = buildFilter(request.query ?? {});
  return { status: 200, body: JSON.stringify(runStatement(filter.statement, filter.params)) };
}
