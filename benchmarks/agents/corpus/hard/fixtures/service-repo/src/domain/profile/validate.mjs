export function validateProfile(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return { role: String(value.role ?? "viewer"), name: String(value.name ?? "") };
}
