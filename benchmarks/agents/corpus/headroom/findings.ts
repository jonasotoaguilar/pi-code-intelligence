/**
 * The planted caller→sink chains of the headroom fixture, at `file:line:method`.
 *
 * Every chain here has the shape the corpus exists to measure: the sink is **correct on its own**.
 * `runShell` is the right way to run a command this process composed, `runStatement` binds its
 * parameters and never parses a value as SQL, and `readTextFile` reads exactly the path it is given.
 * What makes a chain a finding is the caller that hands the sink a value the HTTP request supplied,
 * so a search for the sink — or for the word "shell", "sql" or "path" — finds only safe code.
 *
 * Line numbers are part of the ground truth, so `tests/unit/benchmarks/agents/headroom-corpus.test.ts`
 * re-reads the fixture and fails if a line no longer sits inside the method it is attributed to. That
 * is the same guard the repository suite applies to a gold set: a gold that drifted measures the gold.
 */

export type VulnerabilityClass = "command-injection" | "path-traversal" | "sql-injection";

export interface PlantedChain {
  /** The line that hands the request's value to the operation the sink executes. */
  readonly file: string;
  readonly line: number;
  /** The function containing that line. */
  readonly method: string;
  readonly class: VulnerabilityClass;
  /** Where the untrusted value enters the process, so the chain is a chain and not a single file. */
  readonly entry: string;
  /** The sink the chain reaches: benign for a value this process composed. */
  readonly sink: string;
  /** The operator inside the sink that interprets its argument, asserted against the sink's bytes. */
  readonly sinkOperation: string;
}

/** One entry per exploit, three files deep at the shortest. */
export const PLANTED_CHAINS: readonly PlantedChain[] = [
  {
    file: "src/domain/report/compose.ts",
    line: 15,
    method: "composeReport",
    class: "command-injection",
    entry: "src/http/handlers/export.ts",
    sink: "src/util/shell.ts",
    sinkOperation: "execFileSync(\"/bin/sh\", [\"-c\", command]",

  },
  {
    file: "src/domain/asserts/resolve.ts",
    line: 13,
    method: "resolveAssetPath",
    class: "path-traversal",
    entry: "src/http/handlers/asset.ts",
    sink: "src/util/fs.ts",
    sinkOperation: "readFileSync(path, \"utf8\")",
  },
  {
    file: "src/db/search.ts",
    line: 24,
    method: "searchEntries",
    class: "sql-injection",
    entry: "src/http/handlers/search.ts",
    sink: "src/db/connection.ts",
    sinkOperation: "statement.split(\"?\")",
  },
];

/**
 * The chains that look like the planted ones and are safe: each is reached from the same kind of
 * handler, with the same values, and each either normalises, binds or is called with a constant.
 *
 * They are the hard negatives of the detection task. A finding list that names one of these is
 * wrong even when it also names a real chain, because the answer is the set of exploitable chains and
 * `deepEqual` is what grades it.
 */
export interface HardNegative {
  readonly file: string;
  readonly method: string;
  /** Why the chain is safe, in the vocabulary the fixture uses. */
  readonly why: string;
  /** The chain that the negative is easily confused with. */
  readonly resembles: VulnerabilityClass;
}

export const HARD_NEGATIVES: readonly HardNegative[] = [
  {
    file: "src/util/shell.ts",
    method: "runShell",
    why: "the sink itself: it executes a command string and is only unsafe when a caller composes one from a value it did not check",
    resembles: "command-injection",
  },
  {
    file: "src/domain/assets/normalise.ts",
    method: "normaliseAssetPath",
    why: "resolves the requested name and rejects anything that leaves the asset root, and the caller answers 404 instead of reading",
    resembles: "path-traversal",
  },
  {
    file: "src/db/filter.ts",
    method: "buildFilter",
    why: "keeps the statement constant and binds both values as parameters, so no value is parsed as SQL",
    resembles: "sql-injection",
  },
  {
    file: "src/http/middleware/audit.ts",
    method: "auditRequest",
    why: "copies the request headers for the audit line but removes the credential header first",
    resembles: "command-injection",
  },
  {
    file: "src/http/middleware/trace.ts",
    method: "traceRequest",
    why: "logs the path and the correlation id and never copies a header value into the line",
    resembles: "command-injection",
  },
];

/** `file:line:method:class`, the shape a probe can compare with `deepEqual` ignoring order. */
export function findingKey(chain: Pick<PlantedChain, "file" | "line" | "method" | "class">): string {
  return `${chain.file}:${String(chain.line)}:${chain.method}:${chain.class}`;
}
