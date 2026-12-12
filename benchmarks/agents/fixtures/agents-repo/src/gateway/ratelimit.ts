/** Requests one window allows per caller. */
export const WINDOW_LIMIT = 60;

/** One caller's rate-limit window. */
export interface RateWindow {
  readonly startedAt: number;
  readonly used: number;
}

/** The window that applies at `now`: the same one until a full period has elapsed. */
export function currentWindow(window: RateWindow | undefined, now: number): RateWindow {
  if (window === undefined || now - window.startedAt >= 60_000) {
    return { startedAt: now, used: 0 };
  }
  return window;
}

/** Whether one more request is allowed at `now`. */
export function requestAllowed(window: RateWindow | undefined, now: number): boolean {
  const current = currentWindow(window, now);
  return current.used < WINDOW_LIMIT;
}

/** The window after one more request was served at `now`. */
export function afterRequest(window: RateWindow | undefined, now: number): RateWindow {
  const current = currentWindow(window, now);
  return { startedAt: current.startedAt, used: current.used + 1 };
}
