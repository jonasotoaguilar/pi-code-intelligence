/** One HTTP request, as the transport hands it to a handler. */
export interface Request {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

/** One HTTP response, as a handler returns it. */
export interface Response {
  readonly status: number;
  readonly body: string;
}
