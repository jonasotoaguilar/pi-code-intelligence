/** What a caller may do with the store, as the deployment configures it. */
export interface Policy {
  readonly allowImport: boolean;
  readonly allowExport: boolean;
  readonly maxEntries: number;
}

/** One place decides whether an action is allowed, so a rejection cannot drift between handlers. */
export function allows(policy: Policy, action: "import" | "export"): boolean {
  return action === "import" ? policy.allowImport : policy.allowExport;
}
