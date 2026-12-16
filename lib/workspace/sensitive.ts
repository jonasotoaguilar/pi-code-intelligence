/**
 * The file names this package treats as secrets wherever it decides what may be read out loud.
 *
 * Two callers ask the same question for different reasons: discovery keeps a secret out of the
 * candidate set, and the failure annotation keeps a captured path out of the transcript. The list is
 * here, once, so a new secret family cannot be added to one exit and forgotten in the other — a
 * missing rule is invisible until a transcript holds a key.
 *
 * Only the names live here. Each caller applies its own rule on top of the same answer, and nothing
 * in this module opens, reads or hashes a file.
 */

const SENSITIVE_FILE_NAMES: ReadonlySet<string> = new Set([
  ".npmrc",
  ".netrc",
  ".pgpass",
  ".git-credentials",
  ".dockercfg",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
]);

const SENSITIVE_EXTENSIONS: readonly string[] = [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"];

/** Secrets are never quoted back, whatever their extension. Takes a file name, not a path. */
export function isSensitiveFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith(".env") || lower.startsWith("credentials") || lower.startsWith("secrets.")) {
    return true;
  }
  if (SENSITIVE_FILE_NAMES.has(lower) || lower.endsWith(".pub")) {
    return SENSITIVE_FILE_NAMES.has(lower.replace(/\.pub$/, ""));
  }
  return SENSITIVE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}
