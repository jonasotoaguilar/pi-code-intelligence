/**
 * Stable-prefix ordering audit (Context Engine evolution slice 5, plan §6.5).
 *
 * The delivered prompt is one namespaced section composed in a fixed order. The stable prefix —
 * project rules first, then global/role/model guidance — must never be reordered mid-session:
 * reordering invalidates cached prefixes downstream. Volatile blocks (prefetch evidence, advisory
 * memory, verified handoff) trail the stable prefix in one fixed order. This module only audits
 * an observed order; it never reorders anything itself.
 */

/** Stable-prefix section names in delivery order: durable project rules before guidance. */
export const STABLE_PREFIX_ORDER = ["project-rules", "global", "role", "model"] as const;

/** Volatile tail section names in delivery order, after every stable section. */
export const VOLATILE_SECTION_ORDER = ["prefetch", "memory", "handoff"] as const;

export type AuditedSectionName = (typeof STABLE_PREFIX_ORDER)[number] | (typeof VOLATILE_SECTION_ORDER)[number];

const RANK: Readonly<Record<string, number>> = Object.fromEntries(
  [...STABLE_PREFIX_ORDER, ...VOLATILE_SECTION_ORDER].map((name, index) => [name, index]),
);
const STABLE_COUNT = STABLE_PREFIX_ORDER.length;

export interface StablePrefixAudit {
  readonly ok: boolean;
  readonly order: readonly string[];
  readonly violations: readonly string[];
}

/**
 * Audit one delivered section-name order. Subsequences are fine (omitted sections simply do not
 * appear); duplicates, unknown names, a volatile section before a stable one, and any inversion
 * of the documented order are violations.
 */
export function auditStablePrefixOrder(order: readonly string[]): StablePrefixAudit {
  const violations: string[] = [];
  const seen = new Set<string>();
  let previousRank = -1;
  let previousName = "";
  for (const name of order) {
    if (seen.has(name)) {
      violations.push(`duplicate-section:${name}`);
      continue;
    }
    seen.add(name);
    const rank = RANK[name];
    if (rank === undefined) {
      violations.push(`unknown-section:${name}`);
      continue;
    }
    if (rank < previousRank) {
      const volatileBeforeStable = previousRank >= STABLE_COUNT && rank < STABLE_COUNT;
      violations.push(
        volatileBeforeStable
          ? `stable-section-after-volatile:${name}-after-${previousName}`
          : `stable-prefix-reordered:${previousName}-before-${name}`,
      );
    }
    previousRank = rank;
    previousName = name;
  }
  return { ok: violations.length === 0, order: [...order], violations };
}

export interface DeliveredSectionInput {
  readonly projectRules: boolean;
  readonly sections: readonly { readonly name: string; readonly status: string }[];
  readonly memory?: boolean;
  readonly handoff?: boolean;
}

/** The section names one prompt-hook pass delivered, in the order they appear in the section. */
export function deliveredSectionOrder(input: DeliveredSectionInput): readonly string[] {
  const order: string[] = [];
  if (input.projectRules) order.push("project-rules");
  for (const section of input.sections) {
    if (section.status === "applied") order.push(section.name);
  }
  if (input.memory === true) order.push("memory");
  if (input.handoff === true) order.push("handoff");
  return order;
}
