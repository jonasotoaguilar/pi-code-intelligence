/** JSON response helper; the content type is part of the gateway contract. */
export const JSON_CONTENT_TYPE = "application/json";

export function sendJson(payload: unknown): string {
  return JSON.stringify(payload);
}

export function sendError(status: number, message: string): string {
  return JSON.stringify({ status, message, contentType: JSON_CONTENT_TYPE });
}
