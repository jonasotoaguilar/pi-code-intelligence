import type { NormalizedTypeScriptDiagnostics, TypeScriptDiagnostic } from "./records.ts";
import { toLines, unusableText, type AdapterInput, type AdapterOutcome } from "./types.ts";

/**
 * Parse `tsc` diagnostics: `path(line,column): error TS2322: message`, the project-wide
 * `error TS2688: message` form, and their indented continuation lines.
 *
 * Only `error` diagnostics are accepted, because that is the only severity `tsc` prints. A clean
 * compile prints nothing, so empty output is an honest zero only when the exit status says tsc ran
 * and succeeded; any other line, including a summary line this grammar does not own, makes the
 * report `not-recognized` and the caller keeps the original text.
 */

const LOCATED = /^(.*)\((\d+),(\d+)\): error (TS\d+): (.*)$/;
const PROJECT_WIDE = /^error (TS\d+): (.*)$/;

export function parseTypeScriptDiagnostics(input: AdapterInput): AdapterOutcome<NormalizedTypeScriptDiagnostics> {
  const unusable = unusableText(input.outputText);
  if (unusable === "output contains ANSI control sequences" || unusable === "output is not valid UTF-8") {
    return { kind: "not-recognized", reason: unusable };
  }

  if (input.outputText.trim() === "") {
    if (input.exitCode === 0) {
      return {
        kind: "parsed",
        record: { kind: "typescript", diagnostics: [], errors: 0 },
        limitations: [],
      };
    }
    return {
      kind: "not-recognized",
      reason: "empty output and no successful exit status: a clean compile cannot be confirmed",
    };
  }

  const diagnostics: TypeScriptDiagnostic[] = [];
  const lines = withoutTrailingBlanks(toLines(input.outputText));

  for (const line of lines) {
    const located = LOCATED.exec(line);
    if (located !== null) {
      const path = located[1] as string;
      const lineNumber = parsePosition(located[2] as string);
      const column = parsePosition(located[3] as string);
      if (path === "" || lineNumber === undefined || column === undefined) {
        return {
          kind: "not-recognized",
          reason: `diagnostic has no usable location: ${JSON.stringify(line.slice(0, 80))}`,
        };
      }
      const code = located[4] as string;
      diagnostics.push({
        id: `${path}(${lineNumber},${column}) ${code}`,
        code,
        path,
        line: lineNumber,
        column,
        message: located[5] as string,
      });
      continue;
    }

    const projectWide = PROJECT_WIDE.exec(line);
    if (projectWide !== null) {
      diagnostics.push({
        id: projectWide[1] as string,
        code: projectWide[1] as string,
        message: projectWide[2] as string,
      });
      continue;
    }

    if (line.trim() === "") {
      // tsc may pad the head; a blank line between diagnostics is not this format.
      if (diagnostics.length === 0) {
        continue;
      }
      return { kind: "not-recognized", reason: "unexpected blank line between diagnostics" };
    }

    if (line.startsWith(" ") || line.startsWith("\t")) {
      const last = diagnostics.at(-1);
      if (last === undefined) {
        return {
          kind: "not-recognized",
          reason: `unexpected indented line before any diagnostic: ${JSON.stringify(line.slice(0, 80))}`,
        };
      }
      last.message = `${last.message}\n${line}`;
      continue;
    }

    return {
      kind: "not-recognized",
      reason: `line is not a TypeScript diagnostic: ${JSON.stringify(line.slice(0, 80))}`,
    };
  }

  if (diagnostics.length === 0) {
    return { kind: "not-recognized", reason: "text does not look like TypeScript diagnostics" };
  }
  for (const diagnostic of diagnostics) {
    if (diagnostic.message.trim() === "") {
      return { kind: "not-recognized", reason: `diagnostic ${diagnostic.id} has no message text` };
    }
  }

  return {
    kind: "parsed",
    record: { kind: "typescript", diagnostics, errors: diagnostics.length },
    limitations: [],
  };
}

/** Lines and columns are 1-based; a zero or an unsafe integer is not a position. */
function parsePosition(digits: string): number | undefined {
  const value = Number(digits);
  return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

function withoutTrailingBlanks(lines: readonly string[]): readonly string[] {
  const trimmed = [...lines];
  while (trimmed.length > 0 && (trimmed[trimmed.length - 1] as string).trim() === "") {
    trimmed.pop();
  }
  return trimmed;
}
