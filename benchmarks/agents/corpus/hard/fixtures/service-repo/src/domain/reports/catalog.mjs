export const REPORT_CATALOG = [
  { id: "weekly", file: "weekly.csv" },
  { id: "monthly", file: "monthly.csv" },
];

export function listReports() {
  return REPORT_CATALOG.map((entry) => ({ ...entry }));
}
