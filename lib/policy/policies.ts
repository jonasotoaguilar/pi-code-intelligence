/**
 * Role execution policy: which retrieval strategy and which already-enabled features and active
 * tools a role is expected to use. This module is independent of prompt text; it never reads an
 * asset, and no prompt phrase can change the policy it returns.
 *
 * The policy never grants permission. It intersects the role's focus with the host's actual
 * enabled features and active tools, so guidance can stay conditional on what the role can call.
 */

export type RetrievalPolicy = "selective" | "architecture" | "structural" | "scoped" | "actual-changes";

export interface RolePolicyInput {
  role: string;
  /** Enabled feature flags from configuration. */
  features: Readonly<Record<string, boolean>>;
  /** Tool names the host declares active for this session. */
  tools: readonly string[];
}

export interface RolePolicy {
  role: string;
  retrieval: RetrievalPolicy;
  /** Enabled features in the role's documented focus order. */
  features: string[];
  /** Active tools in the role's documented focus order. */
  tools: string[];
  purpose: string;
  /** True when the role is not in the built-in catalogue and the safe default policy applies. */
  fallback: boolean;
}

interface RoleDefinition {
  retrieval: RetrievalPolicy;
  purpose: string;
  focusFeatures: readonly string[];
  focusTools: readonly string[];
}

const ALL_TOOLS = ["read", "grep", "bash", "edit", "write", "find", "ls", "explore", "recall"] as const;

const DEFAULT_ROLE: RoleDefinition = {
  retrieval: "selective",
  purpose: "no assumed role; retrieve evidence for the current query",
  focusFeatures: ["explore", "recall", "prefetch", "outputShaping", "knowledgeRetrieval"],
  focusTools: ALL_TOOLS,
};

const ROLE_DEFINITIONS: Readonly<Record<string, RoleDefinition>> = {
  default: DEFAULT_ROLE,
  orchestrator: {
    retrieval: "architecture",
    purpose: "delegate focused tasks from compact architecture, impact and scope evidence",
    focusFeatures: ["explore", "recall", "outputShaping"],
    focusTools: ["explore", "recall", "read", "grep"],
  },
  explorer: {
    retrieval: "structural",
    purpose: "resolve flows, relationships and ambiguity with evidence rather than conclusions",
    focusFeatures: ["explore", "recall", "outputShaping"],
    focusTools: ["explore", "recall", "read", "grep", "bash"],
  },
  worker: {
    retrieval: "scoped",
    purpose: "implement from scoped source, interfaces, tests and errors without unnecessary exploration",
    focusFeatures: ["explore", "recall", "prefetch", "outputShaping"],
    focusTools: ["read", "grep", "edit", "write", "bash", "explore", "recall"],
  },
  verify: {
    retrieval: "actual-changes",
    purpose: "independently verify changes and tests; static impact is a lead, not proof",
    focusFeatures: ["explore", "recall", "outputShaping"],
    focusTools: ["read", "grep", "bash", "explore", "recall"],
  },
};

function subset(preferred: readonly string[], available: ReadonlySet<string>): string[] {
  return preferred.filter((name) => available.has(name));
}

export function resolveRolePolicy(input: RolePolicyInput): RolePolicy {
  const definition = ROLE_DEFINITIONS[input.role];
  const effective = definition ?? DEFAULT_ROLE;
  const enabledFeatures = new Set(
    Object.entries(input.features)
      .filter(([, enabled]) => enabled)
      .map(([name]) => name),
  );
  const activeTools = new Set(input.tools);
  return {
    role: input.role,
    retrieval: effective.retrieval,
    features: subset(effective.focusFeatures, enabledFeatures),
    tools: subset(effective.focusTools, activeTools),
    purpose: effective.purpose,
    fallback: definition === undefined,
  };
}
