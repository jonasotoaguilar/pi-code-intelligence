const SECRET_KEYS = new Set(["authorization", "cookie", "token"]);

export function redactHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    out[key] = SECRET_KEYS.has(key.toLowerCase()) ? "[redacted]" : String(value);
  }
  return out;
}
