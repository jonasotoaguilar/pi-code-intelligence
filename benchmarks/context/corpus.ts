/**
 * Slice-0 case corpus: existing committed gold only, no invented tasks.
 *
 * Measured strata come from three committed sources:
 * 1. Stage-A retrieval gold (`benchmarks/retrieval/gold.ts`: 20 pinned + 5
 *    held-out queries) over the committed `retrieval-repo` fixture (TypeScript).
 * 2. CIE multilang gold cases with `embeddedFiles` (`benchmarks/cie/compare.ts`):
 *    self-contained synthetic fixtures for arkts, razor, cfml, cfscript,
 *    cfquery, cobol and objc. The query is the case's exported name and the
 *    gold is its verified definition range(s) — a locate task, nothing more.
 * 3. The committed `multilingual-repo` fixture (TypeScript + JSON config +
 *    es/pt/ja Markdown docs): a polyglot repo. Its six cases below were read
 *    out of the fixture bytes and are anchor-verified by unit test, in the
 *    same discipline as the Stage-A gold.
 *
 * Everything else is reported `unmeasured`, never invented: CIE Serena cases
 * whose fixtures are not in this repo, `REAL_REPO_GOLD_CASES` under the
 * gitignored `benchmarks/.real-repos/`, languages with no committed corpus,
 * large (>=1k file) repos, cold/warm index strata, role profiles, and every
 * live-agent metric (task outcome, adoption, billed cost).
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { MULTILANG_GOLD_CASES } from "../cie/compare.ts";
import { FIXTURE_DIR, fixtureFileList } from "../retrieval/fixture.ts";
import { ALL_QUERIES } from "../retrieval/gold.ts";
import { tierForLanguage, type GrammarTier, type LanguageFamily } from "./tiers.ts";

export interface GoldRangeLike {
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  /** Optional anchor text that must appear inside the range (fixture-verified). */
  readonly anchor?: string;
}

export type CorpusKind = "retrieval-pinned" | "retrieval-heldout" | "cie-embedded" | "polyglot-fixture";

export interface ContextCase {
  readonly id: string;
  readonly corpus: CorpusKind;
  readonly query: string;
  readonly kind?: string;
  readonly language: string;
  readonly family: LanguageFamily;
  readonly tier: GrammarTier;
  readonly repoLabel: string;
  /** Repo-relative file contents for this case (committed fixture or embedded). */
  readonly files: Readonly<Record<string, string>>;
  readonly gold: readonly GoldRangeLike[];
  readonly goldUsed?: readonly GoldRangeLike[];
  readonly expectAbstain: boolean;
  readonly rationale: string;
}

export interface UnmeasuredStratum {
  readonly stratum: string;
  readonly reason: string;
}

const HERE = fileURLToPath(new URL(".", import.meta.url));

function readFixtureTree(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files[relative(dir, full).split("\\").join("/")] = readFileSync(full, "utf8");
    }
  };
  walk(dir);
  return files;
}

let retrievalFilesCache: Record<string, string> | undefined;
export function retrievalFixtureFiles(): Record<string, string> {
  retrievalFilesCache ??= readFixtureTree(FIXTURE_DIR);
  return retrievalFilesCache;
}

export function fixtureFileListOf(files: Readonly<Record<string, string>>): string[] {
  return Object.keys(files).sort();
}

function retrievalCases(): ContextCase[] {
  const files = retrievalFixtureFiles();
  const tier = tierForLanguage("typescript");
  return ALL_QUERIES.map((query) => ({
    id: query.id,
    corpus: query.id.startsWith("h") ? ("retrieval-heldout" as const) : ("retrieval-pinned" as const),
    query: query.query,
    kind: query.group,
    language: "typescript",
    family: tier.family,
    tier: tier.tier,
    repoLabel: "benchmarks/fixtures/retrieval-repo",
    files,
    gold: query.gold.map((range) => ({ file: range.file, startLine: range.startLine, endLine: range.endLine, anchor: range.anchor })),
    expectAbstain: query.expectAbstain,
    rationale: query.rationale,
  }));
}

function cieEmbeddedCases(): ContextCase[] {
  const cases: ContextCase[] = [];
  for (const gold of MULTILANG_GOLD_CASES) {
    if (gold.embeddedFiles === undefined) continue;
    const tier = tierForLanguage(gold.language);
    cases.push({
      id: gold.id,
      corpus: "cie-embedded",
      query: gold.exportedName,
      kind: "locate",
      language: gold.language,
      family: tier.family,
      tier: tier.tier,
      repoLabel: `synthetic-embedded/${gold.language}`,
      files: gold.embeddedFiles,
      gold: gold.definitions.map((def) => ({ file: def.file, startLine: def.line, endLine: def.line, anchor: def.name })),
      expectAbstain: false,
      rationale: gold.limitNote ?? "CIE embedded gold definition (locate).",
    });
  }
  return cases;
}

/** Polyglot-fixture gold, read out of the committed bytes (anchor-verified in tests). */
const POLYGLOT_GOLD: readonly {
  id: string;
  query: string;
  kind: string;
  language: string;
  gold: readonly GoldRangeLike[];
  expectAbstain?: boolean;
  rationale: string;
}[] = Object.freeze([
  {
    id: "poly-locate-refresh",
    query: "refreshSession",
    kind: "locate",
    language: "typescript",
    gold: [{ file: "src/session.ts", startLine: 10, endLine: 12, anchor: "export function refreshSession(state: SessionState): SessionState {" }],
    rationale: "The refreshSession implementation lives in src/session.ts; the middleware import and doc mentions are usages, not the definition.",
  },
  {
    id: "poly-locate-require",
    query: "requireSession",
    kind: "locate",
    language: "typescript",
    gold: [{ file: "src/middleware.ts", startLine: 3, endLine: 5, anchor: "export function requireSession(state: SessionState): SessionState {" }],
    rationale: "requireSession is defined once, in src/middleware.ts.",
  },
  {
    id: "poly-config-retrybudget",
    query: "retryBudget",
    kind: "config",
    language: "json",
    gold: [{ file: "config/settings.json", startLine: 2, endLine: 2, anchor: '"retryBudget": 3,' }],
    rationale: "The authoritative retryBudget value is the JSON setting; the TypeScript interface field is a type, not the setting.",
  },
  {
    id: "poly-docs-refresh-es",
    query: "refreshSession",
    kind: "docs",
    language: "markdown",
    gold: [{ file: "docs/guia.md", startLine: 10, endLine: 10, anchor: "La función `refreshSession` se define en `src/session.ts`" }],
    rationale: "The Spanish guide's definition statement names the file/line; in the docs stratum the gold is that statement, not the code.",
  },
  {
    id: "poly-docs-settings-path",
    query: "config/settings.json",
    kind: "docs",
    language: "typescript",
    gold: [{ file: "src/config.ts", startLine: 3, endLine: 3, anchor: 'export const SETTINGS_PATH = "config/settings.json";' }],
    rationale: "SETTINGS_PATH is the single code reference to the settings file path.",
  },
  {
    id: "poly-no-gold-checkout",
    query: "chargeCardStripe checkout",
    kind: "no-gold",
    language: "typescript",
    gold: [],
    expectAbstain: true,
    rationale: "The fixture has no payment/checkout code; any delivery is a false positive.",
  },
]);

function polyglotCases(): ContextCase[] {
  const dir = join(HERE, "..", "fixtures", "multilingual-repo");
  const files = readFixtureTree(dir);
  return POLYGLOT_GOLD.map((entry) => {
    const tier = tierForLanguage(entry.language);
    return {
      id: entry.id,
      corpus: "polyglot-fixture" as const,
      query: entry.query,
      kind: entry.kind,
      language: entry.language,
      family: tier.family,
      tier: tier.tier,
      repoLabel: "benchmarks/fixtures/multilingual-repo (polyglot: ts+json+md)",
      files,
      gold: entry.gold,
      expectAbstain: entry.expectAbstain ?? false,
      rationale: entry.rationale,
    };
  });
}

/** All measured slice-0 cases, in a stable order. */
export function contextCases(): readonly ContextCase[] {
  return Object.freeze([...retrievalCases(), ...cieEmbeddedCases(), ...polyglotCases()]);
}

/**
 * Strata with no committed corpus in this arm. Derived, not hand-waved: every
 * language in the tier table with no measured case, every non-embedded CIE
 * Serena case language, the gitignored real-repo matrix, and the §9
 * dimensions this offline arm cannot observe.
 */
export function unmeasuredStrata(cases: readonly ContextCase[]): readonly UnmeasuredStratum[] {
  const measured = new Set(cases.map((c) => c.language));
  const out: UnmeasuredStratum[] = [];
  for (const gold of MULTILANG_GOLD_CASES) {
    if (gold.embeddedFiles === undefined && !measured.has(gold.language) && !out.some((u) => u.stratum === `language:${gold.language}`)) {
      out.push({
        stratum: `language:${gold.language}`,
        reason: `CIE gold case ${gold.id} needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it`,
      });
    }
  }
  const listed = new Set(out.map((u) => u.stratum));
  for (const language of measured) listed.add(`language:${language}`);
  // Languages in tiers.ts with no case at all (and no Serena entry above).
  for (const tier of ["python", "go", "rust", "java", "c", "cpp", "csharp", "php", "ruby", "lua", "yaml", "swift", "kotlin", "dart", "pascal", "scala", "luau", "r", "solidity", "nix", "erlang", "terraform", "vbnet", "vue", "svelte", "astro", "xml", "properties", "liquid", "twig", "bash"]) {
    const stratum = `language:${tier}`;
    if (!listed.has(stratum)) {
      out.push({
        stratum,
        reason: "no committed in-repo gold corpus for this language in the slice-0 arm (CIE Serena / gitignored real-repo fixtures are not committed); reported unmeasured, not as a win",
      });
      listed.add(stratum);
    }
  }
  out.push(
    { stratum: "real-repo-matrix (benchmarks/.real-repos)", reason: "gitignored, uncommitted clones cannot freeze a baseline; excluded from measured strata" },
    { stratum: "large repos (>=1k files)", reason: "no committed >=1k-file gold corpus driven offline in slice 0" },
    { stratum: "cold/warm CIE index", reason: "the slice-0 provider is a lexical scan with no index; index strata belong to a CIE-backed arm" },
    { stratum: "task outcome / adoption / billed cost", reason: "no live agent or model runs offline; §9 outcome and cost metrics need an agent arm" },
    { stratum: "utilization (observed agent use)", reason: "offline proxy is delivered∩goldUsed; actually-used traces need a live agent" },
    { stratum: "role profiles", reason: "slice 0 runs the default planner profile only; per-role strata are unmeasured" },
    { stratum: "ceiling / saturation split", reason: "needs a baseline arm saturated-task analysis; not computable from one offline arm" },
  );
  return Object.freeze(out.sort((a, b) => (a.stratum < b.stratum ? -1 : 1)));
}

export { fixtureFileList };
