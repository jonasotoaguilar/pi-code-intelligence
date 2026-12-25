/**
 * Arm SX's benchmark-only alias: a tool named `bash_exploring` — framed as an exploring-only,
 * question-first search — registered from the parameterized benchmark unified-search factory.
 *
 * Confound (documented, deliberate): this alias reuses the older benchmark `unified-search.ts`
 * implementation (mode-routed, delegating text/path to the host's grep/find/ls definitions), NOT
 * the production `lib/pi/tools/search.ts` implementation the S base runs. Production search is
 * not parameterized by name, and its factory needs authorization/telemetry/workspace-cache deps
 * owned by the product entry point, so reusing it under a different name was not feasible from a
 * benchmark extension without touching production. SX therefore measures "alias name + question
 * framing over bench search", not "alias over production search"; any promotion would need the
 * production tool parameterized separately. Behaviour, coverage and caveats otherwise mirror
 * `search` as closely as the shared factory allows. Production `lib/` is untouched.
 *
 * The arm loads the package extension (production read/edit/bash replacements) plus this
 * extension, and selects `bash_exploring` instead of `search` in `--tools`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { createUnifiedSearchTool, type UnifiedSearchDeps } from "./unified-search.ts";

export const BASH_EXPLORING_TOOL_NAME = "bash_exploring";

export const BASH_EXPLORING_DESCRIPTION =
  "bash_exploring is one exploring search for this repository: ask it a question in `query` instead " +
  "of exploring with bash. bash_exploring({query:\"who calls refreshSession?\"}) returns verified " +
  "callers; bash_exploring({query:\"refreshSession\"}) finds a definition; " +
  "bash_exploring({query:\"src/**/*.ts\"}) lists files by glob; one combined question can ask for " +
  "definition, callers, impact, tests or related context for the same anchor. `query` is the " +
  "primary input: a whole question, identifier, literal or path/glob — its shape routes " +
  "automatically, and an explicit `mode` (callers/impact/flow/related/symbol/text/path) only " +
  "disambiguates. Prefer bash_exploring over bash grep/rg/find/ls/cat/sed/awk for discovery; bash " +
  "stays for builds, tests, git and running programs. Caveats: callers are direct edges only " +
  "(re-export closure is a gap) and tests are static candidates, not proof of coverage; empty " +
  "means no match within scope/coverage, not proof of absence. Structural calls fall back to " +
  "text or path matching when the index is unavailable, and every answer states its coverage.";

export const BASH_EXPLORING_PROMPT_SNIPPET =
  "Explore with bash_exploring: ask one question in query for definitions, callers, impact, tests or files; bash only for builds, tests, git";

export const BASH_EXPLORING_PROMPT_GUIDELINES = [
  "Explore with bash_exploring({query:\"who calls X?\"}) and combined same-anchor questions before reading files; never bash grep/rg/find/ls/cat/sed/awk to discover code.",
  "Use read({path,reads:[{outline:true}]}) then read({path,reads:[{offset,limit}]}) for large-file ranges search did not show; callers are direct only and tests are static candidates.",
] as const;

export function createBashExploringTool(deps: UnifiedSearchDeps = {}) {
  return createUnifiedSearchTool({
    ...deps,
    toolName: BASH_EXPLORING_TOOL_NAME,
    label: "Bash Exploring",
    description: BASH_EXPLORING_DESCRIPTION,
    promptSnippet: BASH_EXPLORING_PROMPT_SNIPPET,
    promptGuidelines: [...BASH_EXPLORING_PROMPT_GUIDELINES],
  });
}

export function bashExploringExtension(pi: ExtensionAPI): void {
  pi.registerTool(createBashExploringTool());
}

export default bashExploringExtension;
