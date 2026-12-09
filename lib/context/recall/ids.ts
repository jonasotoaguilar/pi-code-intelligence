import { randomBytes } from "node:crypto";

import { RECALL_ID_PATTERN } from "../../../contracts/tools.ts";

/**
 * Recall ids are short, opaque and scoped to one session: `R<token>-<n>`.
 *
 * The token is random per session, so `R001` is never a valid id and an id from another
 * session cannot be guessed from a sequence number. The sequence keeps ids short within the
 * session; uniqueness in the store comes from the token.
 */

const PATTERN = new RegExp(RECALL_ID_PATTERN);
const TOKEN_LENGTH = 6;
const TOKEN_SPACE = 36n ** BigInt(TOKEN_LENGTH);

export interface RecallIdAllocator {
  next(): string;
}

export interface RecallIdAllocatorOptions {
  /** Injected for deterministic tests; defaults to four cryptographically random bytes. */
  random?: () => Uint8Array;
}

function tokenFrom(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte);
  }
  return (value % TOKEN_SPACE).toString(36).padStart(TOKEN_LENGTH, "0");
}

export function createRecallIdAllocator(options: RecallIdAllocatorOptions = {}): RecallIdAllocator {
  const random = options.random ?? (() => new Uint8Array(randomBytes(8)));
  const token = tokenFrom(random());
  let sequence = 0;
  return {
    next(): string {
      sequence += 1;
      return `R${token}-${String(sequence).padStart(3, "0")}`;
    },
  };
}

export function isRecallId(value: string): boolean {
  return PATTERN.test(value);
}
