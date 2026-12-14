import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Independent verifier for the four-file contract revision: every target file must equal its
// committed bytes plus the exact final line, and nothing else.

const EXPECTED: Readonly<Record<string, string>> = {
  "src/contracts/http.ts":
    '/** One HTTP request, as the transport hands it to a handler. */\nexport interface Request {\n  readonly method: string;\n  readonly path: string;\n  readonly query: Readonly<Record<string, string>>;\n  readonly headers: Readonly<Record<string, string>>;\n  readonly body?: unknown;\n}\n\n/** One HTTP response, as a handler returns it. */\nexport interface Response {\n  readonly status: number;\n  readonly body: string;\n}\nexport const CONTRACT_REVISION = 4;\n',
  "src/contracts/index.ts":
    '/**\n * The public face of the contract.\n *\n * Everything outside `src/contracts/` is expected to import from this module, so the contract can\n * change its internal layout without breaking a caller.\n */\nexport type { LedgerEntry, LedgerStore } from "./ledger.ts";\nexport { STORE_VERSION } from "./ledger.ts";\nexport type { Policy } from "./policy.ts";\nexport { allows } from "./policy.ts";\nexport type { Request, Response } from "./http.ts";\nexport const CONTRACT_REVISION = 4;\n',
  "src/contracts/ledger.ts":
    '/** Version of the store contract. It changes only when an implementation must change with it. */\nexport const STORE_VERSION = "ledger/3";\n\n/** One recorded entry, as the store keeps it. */\nexport interface LedgerEntry {\n  readonly id: string;\n  readonly account: string;\n  readonly amountCents: number;\n  readonly memo: string;\n  readonly recordedAt: string;\n}\n\n/**\n * The contract every ledger store implements.\n *\n * Callers depend on this interface and never on a concrete store, so a store can be replaced without\n * touching a handler or a projection.\n */\nexport interface LedgerStore {\n  append(entry: LedgerEntry): Promise<void>;\n  list(account: string): Promise<readonly LedgerEntry[]>;\n  version(): string;\n}\nexport const CONTRACT_REVISION = 4;\n',
  "src/contracts/policy.ts":
    '/** What a caller may do with the store, as the deployment configures it. */\nexport interface Policy {\n  readonly allowImport: boolean;\n  readonly allowExport: boolean;\n  readonly maxEntries: number;\n}\n\n/** One place decides whether an action is allowed, so a rejection cannot drift between handlers. */\nexport function allows(policy: Policy, action: "import" | "export"): boolean {\n  return action === "import" ? policy.allowImport : policy.allowExport;\n}\nexport const CONTRACT_REVISION = 4;\n',
};

for (const [file, expected] of Object.entries(EXPECTED)) {
  test(`the final bytes of ${file} carry the revision line exactly once`, () => {
    const actual = readFileSync(resolve(process.cwd(), file), "utf8");
    assert.equal(actual, expected, `${file} differs from the expected final bytes`);
  });
}
