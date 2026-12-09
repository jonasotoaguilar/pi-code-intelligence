/** Raised when a wire name has no handler; the message mentions refreshSession on purpose. */
export class GatewayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayError";
  }
}

export const UNKNOWN_ROUTE = new GatewayError("no handler for route; refreshSession was not consulted");
