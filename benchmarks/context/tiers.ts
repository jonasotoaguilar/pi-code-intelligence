/**
 * Language family / grammar-tier stratification for the slice-0 context arm.
 *
 * The tier assignment for the 41 CodeGraph languages mirrors
 * `benchmarks/cie/compare.ts` (`codegraphLanguageMatrix`): 33 verified-syntax,
 * 4 delegated-ast (vue/svelte/astro/razor blocks), 4 textual-partial
 * (xml/properties/liquid/twig). A unit test cross-checks this table against
 * that matrix so the two cannot drift silently. Families are a benchmark
 * grouping for §9 stratification only — they are not a CIE taxonomy claim.
 * Per-language rows are always reported alongside any family aggregate.
 */

export type GrammarTier = "verified-syntax" | "delegated-ast" | "textual-partial";
export type LanguageFamily =
  | "js-ts-web"
  | "jvm"
  | "dotnet"
  | "systems"
  | "scripting"
  | "config-markup-infra"
  | "docs"
  | "unknown";

export interface LanguageTier {
  readonly language: string;
  readonly tier: GrammarTier;
  readonly family: LanguageFamily;
}

/** The canonical 41-language tier table (33 / 4 / 4), plus CIE-only `bash`/`json`. */
export const LANGUAGE_TIERS: readonly LanguageTier[] = Object.freeze([
  { language: "typescript", tier: "verified-syntax", family: "js-ts-web" },
  { language: "javascript", tier: "verified-syntax", family: "js-ts-web" },
  { language: "tsx", tier: "verified-syntax", family: "js-ts-web" },
  { language: "jsx", tier: "verified-syntax", family: "js-ts-web" },
  { language: "arkts", tier: "verified-syntax", family: "js-ts-web" },
  { language: "python", tier: "verified-syntax", family: "scripting" },
  { language: "go", tier: "verified-syntax", family: "systems" },
  { language: "rust", tier: "verified-syntax", family: "systems" },
  { language: "java", tier: "verified-syntax", family: "jvm" },
  { language: "c", tier: "verified-syntax", family: "systems" },
  { language: "cpp", tier: "verified-syntax", family: "systems" },
  { language: "csharp", tier: "verified-syntax", family: "dotnet" },
  { language: "php", tier: "verified-syntax", family: "scripting" },
  { language: "ruby", tier: "verified-syntax", family: "scripting" },
  { language: "lua", tier: "verified-syntax", family: "scripting" },
  { language: "yaml", tier: "verified-syntax", family: "config-markup-infra" },
  { language: "swift", tier: "verified-syntax", family: "systems" },
  { language: "kotlin", tier: "verified-syntax", family: "jvm" },
  { language: "dart", tier: "verified-syntax", family: "systems" },
  { language: "pascal", tier: "verified-syntax", family: "systems" },
  { language: "scala", tier: "verified-syntax", family: "jvm" },
  { language: "luau", tier: "verified-syntax", family: "scripting" },
  { language: "objc", tier: "verified-syntax", family: "systems" },
  { language: "r", tier: "verified-syntax", family: "scripting" },
  { language: "solidity", tier: "verified-syntax", family: "config-markup-infra" },
  { language: "nix", tier: "verified-syntax", family: "config-markup-infra" },
  { language: "cfml", tier: "verified-syntax", family: "config-markup-infra" },
  { language: "cfscript", tier: "verified-syntax", family: "scripting" },
  { language: "cfquery", tier: "verified-syntax", family: "config-markup-infra" },
  { language: "cobol", tier: "verified-syntax", family: "systems" },
  { language: "vbnet", tier: "verified-syntax", family: "dotnet" },
  { language: "erlang", tier: "verified-syntax", family: "systems" },
  { language: "terraform", tier: "verified-syntax", family: "config-markup-infra" },
  // CIE-only grammars with no CodeGraph counterpart (compare.ts CIE_ONLY_GRAMMARS).
  { language: "bash", tier: "verified-syntax", family: "scripting" },
  { language: "json", tier: "verified-syntax", family: "config-markup-infra" },
  // Delegated-AST (script/frontmatter or @code blocks delegate to another grammar).
  { language: "vue", tier: "delegated-ast", family: "js-ts-web" },
  { language: "svelte", tier: "delegated-ast", family: "js-ts-web" },
  { language: "astro", tier: "delegated-ast", family: "js-ts-web" },
  { language: "razor", tier: "delegated-ast", family: "dotnet" },
  // Textual-partial (bounded textual scans, no AST grammar claimed).
  { language: "xml", tier: "textual-partial", family: "config-markup-infra" },
  { language: "properties", tier: "textual-partial", family: "config-markup-infra" },
  { language: "liquid", tier: "textual-partial", family: "config-markup-infra" },
  { language: "twig", tier: "textual-partial", family: "config-markup-infra" },
]);

const BY_LANGUAGE = new Map(LANGUAGE_TIERS.map((row) => [row.language, row]));

/**
 * Tier/family for a language id. Markdown in the polyglot fixture is docs
 * content with no CIE grammar claim, so it is labelled textual-partial/docs
 * for stratification only; anything else unknown abstains as unknown/unknown
 * rather than being upgraded to a tier it does not have.
 */
export function tierForLanguage(language: string): LanguageTier {
  if (language === "markdown") {
    return { language, tier: "textual-partial", family: "docs" };
  }
  return BY_LANGUAGE.get(language) ?? { language, tier: "textual-partial", family: "unknown" };
}

export function tierCounts(): Readonly<Record<GrammarTier, number>> {
  const counts: Record<GrammarTier, number> = {
    "verified-syntax": 0,
    "delegated-ast": 0,
    "textual-partial": 0,
  };
  // Count only the canonical 41 CodeGraph languages (exclude CIE-only bash/json).
  for (const row of LANGUAGE_TIERS) {
    if (row.language === "bash" || row.language === "json") continue;
    counts[row.tier] += 1;
  }
  return counts;
}
