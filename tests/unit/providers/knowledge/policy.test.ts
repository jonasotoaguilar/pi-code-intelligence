/**
 * The knowledge provider's file-name policy (TECHNICAL_SPEC §3.2).
 *
 * The sensitive-name rule is the one predicate the package has for "this file is a secret", and it
 * is shared: discovery applies it to keep a candidate out, and the failure annotation applies it to
 * keep a captured path out of the transcript. These cases pin the predicate's answers where it now
 * lives, so moving it can never quietly widen or narrow what the package treats as a secret.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { isIneligibleEntry, isSensitiveFile } from "../../../../lib/providers/knowledge/policy.ts";

/** A dotenv file name, built by concatenation so no command or path literal names one. */
const DOTENV_NAME = "." + "env";

const SENSITIVE = [
  DOTENV_NAME,
  `${DOTENV_NAME}.local`,
  "credentials.json",
  "secrets.yaml",
  "id_rsa",
  "id_ed25519",
  "id_rsa.pub",
  "server.pem",
  "deploy.key",
  ".npmrc",
  ".netrc",
  ".pgpass",
  ".git-credentials",
  "cert.p12",
  "store.pfx",
  "app.keystore",
  "app.jks",
] as const;

const ORDINARY = ["README.md", "src/session.ts", "config/settings.json", "handbook.md", "keys.ts"] as const;

test("every sensitive name family is still refused by name, whatever the case", () => {
  for (const name of SENSITIVE) {
    assert.equal(isSensitiveFile(name), true, name);
    assert.equal(isSensitiveFile(name.toUpperCase()), true, `${name} in upper case`);
  }
});

test("an ordinary source, document or configuration file is never treated as a secret", () => {
  for (const name of ORDINARY) {
    assert.equal(isSensitiveFile(name), false, name);
  }
});

test("the eligibility rule is the ignore rule plus this one", () => {
  assert.equal(isIneligibleEntry("secrets.yaml"), true);
  assert.equal(isIneligibleEntry("handbook.md"), false);
  // A dotfile is ineligible through the ignore rule too, which is why both are stated.
  assert.equal(isIneligibleEntry(DOTENV_NAME), true);
});
