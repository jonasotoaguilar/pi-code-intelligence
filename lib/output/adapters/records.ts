import type { Counts, NormalizedRecord } from "../../../contracts/results.ts";

/**
 * Normalized records of the adapters added by the O01 slice: exact search, the JavaScript test
 * runner family (Jest and `node:test` TAP) and TypeScript diagnostics.
 *
 * These shapes live here rather than in `contracts/results.ts` because that contract file is
 * owned by a sibling work item this round; they follow its vocabulary exactly (`Counts`,
 * `reportedStatus`, diagnostic text kept verbatim) and are the only records these adapters emit.
 * A record never carries a fact the captured text does not show.
 */

/** One exact-search match: file, 1-based line, optional 1-based column, and the matched text. */
export interface SearchMatch {
  path: string;
  line: number;
  column?: number;
  text: string;
}

export interface NormalizedSearchReport {
  kind: "search";
  matches: SearchMatch[];
  /** Distinct paths in `matches`; a file with no match never appears. */
  fileCount: number;
}

/** A failing test or test file; the file is absent when the format does not print one. */
export interface JsTestFailure {
  file?: string;
  name: string;
  /** Diagnostic text exactly as captured, without trailing blank lines. */
  diagnostic: string;
}

export type JsTestFormat = "jest" | "node-test";

export interface NormalizedJsTestReport {
  kind: "js-test";
  format: JsTestFormat;
  tests: Counts;
  /** Only Jest reports a per-suite total; `node:test` TAP counts suites without naming files. */
  files?: Counts;
  failures: JsTestFailure[];
  suiteFailures: JsTestFailure[];
  reportedStatus: "pass" | "fail";
}

export interface TypeScriptDiagnostic {
  /** `path(line,column) TS1234`, or `TS1234` for a project-wide diagnostic without a location. */
  id: string;
  code: string;
  path?: string;
  line?: number;
  column?: number;
  /** Message text exactly as captured, continuation lines included. */
  message: string;
}

export interface NormalizedTypeScriptDiagnostics {
  kind: "typescript";
  diagnostics: TypeScriptDiagnostic[];
  /** Number of `error TS…` diagnostics listed; `tsc` reports no other severity. */
  errors: number;
}

/** Every normalized record an adapter in this package may return. */
export type OutputRecord =
  | NormalizedRecord
  | NormalizedSearchReport
  | NormalizedJsTestReport
  | NormalizedTypeScriptDiagnostics;
