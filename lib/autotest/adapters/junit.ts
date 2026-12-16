import type { TestOutcome } from "../types.ts";

/** Minimal JUnit XML parser shared by the pytest and Rust nextest adapters. */
export interface JUnitCase {
  readonly file?: string;
  readonly classname?: string;
  readonly name: string;
  readonly outcome: TestOutcome;
  readonly durationMs: number;
  readonly flakyFailure?: boolean;
}

export type JUnitParseResult =
  | { readonly ok: true; readonly cases: readonly JUnitCase[] }
  | { readonly ok: false; readonly error: string };

function decodeEntities(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function parseAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of raw.matchAll(pattern)) {
    const key = match[1] as string;
    const value = match[2] ?? match[3] ?? "";
    attributes[key] = decodeEntities(value);
  }
  return attributes;
}

function countMatches(source: string, pattern: RegExp): number {
  return [...source.matchAll(pattern)].length;
}

function classifyBody(body: string): { outcome: TestOutcome; flakyFailure: boolean } {
  const hasError = /<error\b/.test(body);
  const hasFailure = /<failure\b/.test(body);
  const hasSkipped = /<skipped\b/.test(body);
  const hasFlaky = /<(?:flakyFailure|rerunFailure)\b/.test(body);
  if (hasError) return { outcome: "error", flakyFailure: false };
  if (hasFailure) return { outcome: "fail", flakyFailure: false };
  if (hasSkipped) return { outcome: "skip", flakyFailure: false };
  if (hasFlaky) return { outcome: "fail", flakyFailure: true };
  return { outcome: "pass", flakyFailure: false };
}

export function parseJUnitXml(xml: string): JUnitParseResult {
  const trimmed = xml.trim();
  const withoutDeclaration = trimmed.replace(/^<\?xml[^>]*\?>\s*/i, "");
  if (!/^<(testsuites|testsuite)\b/.test(withoutDeclaration)) {
    return { ok: false, error: "report is not a JUnit XML document" };
  }
  const openSuites = countMatches(withoutDeclaration, /<testsuites\b[^>]*>/g);
  const closeSuites = countMatches(withoutDeclaration, /<\/testsuites>/g);
  const selfClosingSuites = countMatches(withoutDeclaration, /<testsuites\b[^>]*\/>/g);
  if (openSuites - selfClosingSuites !== closeSuites) {
    return { ok: false, error: "unterminated <testsuites> element" };
  }
  const openSuite = countMatches(withoutDeclaration, /<testsuite\b[^>]*>/g);
  const closeSuite = countMatches(withoutDeclaration, /<\/testsuite>/g);
  const selfClosingSuite = countMatches(withoutDeclaration, /<testsuite\b[^>]*\/>/g);
  if (openSuite - selfClosingSuite !== closeSuite) {
    return { ok: false, error: "unterminated <testsuite> element" };
  }

  const cases: JUnitCase[] = [];
  const testcasePattern = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const match of withoutDeclaration.matchAll(testcasePattern)) {
    const attributes = parseAttributes(match[1] as string);
    const name = attributes["name"];
    if (name === undefined || name.length === 0) {
      return { ok: false, error: "testcase is missing its name attribute" };
    }
    const body = match[2] ?? "";
    const classification = classifyBody(body);
    const timeSeconds = Number(attributes["time"] ?? "0");
    const durationMs = Number.isFinite(timeSeconds) ? Math.max(0, Math.round(timeSeconds * 1000)) : 0;
    const file = attributes["file"];
    const classname = attributes["classname"];
    cases.push({
      ...(file === undefined || file.length === 0 ? {} : { file }),
      ...(classname === undefined || classname.length === 0 ? {} : { classname }),
      name,
      outcome: classification.outcome,
      durationMs,
      ...(classification.flakyFailure ? { flakyFailure: true } : {}),
    });
  }
  return { ok: true, cases };
}
