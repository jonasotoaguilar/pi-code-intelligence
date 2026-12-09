import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { classifyScript } from "../shell/classification.ts";
import { selectAdapter, type AdapterName } from "./adapters/index.ts";

/**
 * Operation fingerprints (O-03): the comparison domain of a captured result.
 *
 * Two captures may be compared only when they belong to the same operation. This module computes
 * one stable SHA-256 over a canonical descriptor, and the raw argument text never leaves it: the
 * descriptor is hashed and discarded, so no stored or returned value carries the command.
 *
 * The rule, in the order it applies:
 *
 * 1. **Identity.** Workspace id (the worktree), branch, session, tool name, comparison adapter,
 *    the actual cwd and the command are all part of the descriptor, so two calls that differ in
 *    any of them are different operations even when their text matches.
 * 2. **Only proven equivalences are normalized.** `classifyScript` accepts the command as one
 *    simple command only when every word is plain text or quoted text and no construct could
 *    change which program runs or what it receives. For such a command the words are already
 *    dequoted and whitespace-collapsed, so `'--oneline'`, `"--oneline"` and `--oneline` are the
 *    same word. For every other shape (pipeline, list, mixed, opaque) the exact command bytes are
 *    part of the descriptor: an unproven equivalence is never invented.
 * 3. **Paths inside the workspace are written workspace-relative.** A path word (absolute,
 *    `.`/`..`, dot-prefixed or containing `/`, but never a flag or a URL) that resolves inside the
 *    workspace root becomes root-relative; a path that resolves outside it, or a relative path
 *    when the cwd is not absolute, keeps its exact spelling. A path in another worktree therefore
 *    stays a different operation.
 * 4. **Everything else is exact.** Flag spelling (`-8` vs `--max-count=8`), argument order, an
 *    unrecognized command and the cwd itself are never rewritten: only the spelling of a word,
 *    never its value, is normalized.
 *
 * `FINGERPRINT_ADAPTER_VERSION` covers the normalization itself. Bumping it, or
 * `FINGERPRINT_VERSION`, makes earlier stored fingerprints non-matching rather than wrong.
 */

export const FINGERPRINT_VERSION = 1;

/**
 * Version of the normalization above. A change in how words, quoting or paths are folded must
 * bump this so a stored fingerprint from an older build never compares equal to a newer one.
 */
export const FINGERPRINT_ADAPTER_VERSION = "1";

export type FingerprintBasis =
  /** A supported adapter command whose words were proven representation-equivalent. */
  | "normalized-arguments"
  /** Anything else: the exact command bytes are the comparison domain. */
  | "exact-command";

/** What a caller knows about one captured call. The raw command is hashed, never stored. */
export interface OperationIdentity {
  /** Canonical checkout root; the base every path word is normalized against. */
  workspaceRoot: string;
  workspaceId: string;
  sessionId: string;
  branchId: string;
  toolName: string;
  /** The actual cwd the host reported for this call. */
  cwd: string;
  /** The command as reported by the host. */
  command: string;
}

export interface OperationFingerprint {
  /** SHA-256 hex over the canonical descriptor; equal exactly for the same operation. */
  hash: string;
  basis: FingerprintBasis;
  /** The adapter that can compare two captures; absent when no adapter recognizes the command. */
  adapter?: AdapterName;
}

/** A word that names a filesystem path, so normalizing its spelling cannot change its meaning. */
function isPathWord(word: string): boolean {
  if (word === "" || word.startsWith("-") || word.includes("://")) {
    return false;
  }
  if (word === "." || word === "..") {
    return true;
  }
  return isAbsolute(word) || word.startsWith("./") || word.startsWith("../") || word.includes("/");
}

/**
 * The workspace-relative spelling of a path, or its canonical absolute spelling when it names
 * something outside the workspace. A path that cannot be resolved stays byte-exact.
 */
function normalizePath(value: string, root: string, base: string | undefined): string {
  const absolute = isAbsolute(value) ? resolve(value) : base === undefined ? undefined : resolve(base, value);
  if (absolute === undefined) {
    return value;
  }
  const inside = relative(root, absolute);
  if (inside === "") {
    return ".";
  }
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    return absolute;
  }
  return inside;
}

export function operationFingerprint(identity: OperationIdentity): OperationFingerprint {
  const root = resolve(identity.workspaceRoot);
  const base = isAbsolute(identity.cwd) ? resolve(identity.cwd) : undefined;
  const words = classifyScript(identity.command).words;
  const adapter = selectAdapter({ words });
  const basis: FingerprintBasis = adapter === undefined ? "exact-command" : "normalized-arguments";

  const parts = [
    `fingerprint-v${FINGERPRINT_VERSION}`,
    `adapter-v${FINGERPRINT_ADAPTER_VERSION}`,
    identity.workspaceId,
    identity.branchId,
    identity.sessionId,
    identity.toolName,
    adapter ?? "-",
    basis,
    normalizePath(identity.cwd, root, undefined),
  ];
  if (adapter === undefined) {
    parts.push(identity.command);
  } else {
    for (const word of words) {
      parts.push(isPathWord(word) ? normalizePath(word, root, base) : word);
    }
  }

  const hash = createHash("sha256").update(parts.join("\u0000"), "utf8").digest("hex");
  return adapter === undefined ? { hash, basis } : { hash, basis, adapter };
}
