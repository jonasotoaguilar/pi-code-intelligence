import { listReports } from "../../domain/reports/catalog.mjs";
import { DEFAULT_PROFILE } from "../../domain/profile/defaults.mjs";

export function handleStatus() {
  return { status: 200, body: JSON.stringify({ reports: listReports(), profile: DEFAULT_PROFILE }) };
}
