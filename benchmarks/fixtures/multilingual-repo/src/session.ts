export interface SessionState {
  id: string;
  expiresAt: number;
}

export function validateSession(state: SessionState): boolean {
  return state.expiresAt > Date.now();
}

export function refreshSession(state: SessionState): SessionState {
  return { ...state, expiresAt: Date.now() + 60_000 };
}
