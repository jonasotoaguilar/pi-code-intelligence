const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

/** Normalises a report file name, rejecting anything that is not a plain file name. */
export function normaliseReportName(name) {
  if (typeof name !== "string" || !SAFE_NAME.test(name) || name.includes("..")) {
    return undefined;
  }
  return name;
}
