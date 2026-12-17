/**
 * CodeGraph CLI compatibility floor and version parsing (S3).
 *
 * The running CLI version comes from `status --json` `version`, never from an
 * index's `builtWithVersion`. `1.6.5` is the minimum supported contract and
 * `1.6.7` is the preferred/tested release; preferring `1.6.7` does not raise
 * the floor. An old, unparseable or unknown running version cannot authorize
 * index mutations.
 */

export const MIN_CODEGRAPH_VERSION = "1.6.5";
/** Preferred and tested release; the supported floor remains `MIN_CODEGRAPH_VERSION`. */
export const PREFERRED_CODEGRAPH_VERSION = "1.6.7";
export const TESTED_CODEGRAPH_VERSION = PREFERRED_CODEGRAPH_VERSION;
export const CODEGRAPH_UPGRADE_COMMAND = "codegraph upgrade";

export type CodegraphVersionCheck =
  | {
      readonly status: "supported";
      readonly version: string;
      readonly detail: string;
    }
  | {
      readonly status: "too-old";
      readonly version: string;
      readonly detail: string;
    }
  | {
      readonly status: "invalid";
      readonly found: string;
      readonly detail: string;
    }
  | {
      readonly status: "unknown";
      readonly detail: string;
    };

type ParsedVersion = readonly [major: number, middle: number, minor: number];

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function parseCodegraphVersion(raw: string): ParsedVersion | undefined {
  const match = VERSION_PATTERN.exec(raw.trim());
  if (match === null) {
    return undefined;
  }
  const major = Number(match[1]);
  const middle = Number(match[2]);
  const minor = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(middle) || !Number.isSafeInteger(minor)) {
    return undefined;
  }
  return [major, middle, minor];
}

export function compareCodegraphVersions(left: string, right: string): number | undefined {
  const a = parseCodegraphVersion(left);
  const b = parseCodegraphVersion(right);
  if (a === undefined || b === undefined) {
    return undefined;
  }
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

export function checkCodegraphVersion(raw: string | undefined): CodegraphVersionCheck {
  const minimum = MIN_CODEGRAPH_VERSION;
  const tested = TESTED_CODEGRAPH_VERSION;
  if (raw === undefined || raw.trim().length === 0) {
    return {
      status: "unknown",
      detail:
        `CodeGraph CLI version is unknown (found unknown, required >= ${minimum}); ` +
        `run \`${CODEGRAPH_UPGRADE_COMMAND}\` (preferred/tested ${tested})`,
    };
  }
  const found = raw.trim();
  const parsed = parseCodegraphVersion(found);
  if (parsed === undefined) {
    return {
      status: "invalid",
      found,
      detail:
        `CodeGraph CLI version "${found}" is unparseable (found ${found}, required >= ${minimum}); ` +
        `run \`${CODEGRAPH_UPGRADE_COMMAND}\` (preferred/tested ${tested})`,
    };
  }
  const version = parsed.join(".");
  const comparison = compareCodegraphVersions(version, minimum) ?? -1;
  if (comparison < 0) {
    return {
      status: "too-old",
      version,
      detail:
        `CodeGraph CLI ${version} is below the required minimum ${minimum} ` +
        `(found ${version}, required >= ${minimum}); ` +
        `run \`${CODEGRAPH_UPGRADE_COMMAND}\` (preferred/tested ${tested})`,
    };
  }
  return {
    status: "supported",
    version,
    detail: `CodeGraph CLI ${version} is supported (min ${minimum}, preferred/tested ${tested})`,
  };
}
