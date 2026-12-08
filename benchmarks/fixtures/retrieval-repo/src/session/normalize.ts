import type { SessionState } from "../../contracts/session.ts";

/** Session normalization: trims the credential fields. The name also exists in src/text/normalize.ts. */
export function normalize(state: SessionState): SessionState {
  return { ...state, id: state.id.trim(), token: state.token.trim() };
}
