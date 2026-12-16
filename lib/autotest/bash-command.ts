/**
 * Conservative classifier for bash test commands (T5, S6/S7).
 *
 * Only a single plain command is considered: shell operators, redirects, substitutions,
 * environment prefixes and unterminated quotes are rejected instead of guessed. A recognised
 * command records whether it runs the full unfiltered suite or applies a filter/selection, and
 * computes a normalized runner variant command (selectors and report/output flags removed) so a
 * hook query can compare the runner variant against a previously recorded complete run without
 * treating a different selection as the same command.
 */

export interface BashCommandAssessment {
  readonly recognized: boolean;
  readonly adapterId?: string;
  readonly command: string;
  readonly tokens: readonly string[];
  readonly hermetic: boolean;
  readonly complete: boolean;
  readonly filtered: boolean;
  readonly filter: string | null;
  readonly variantCommand?: string;
  readonly reportFile?: string;
  readonly reason?: string;
}

type TokenizeResult = { readonly status: "ok"; readonly tokens: string[] } | { readonly status: "error"; readonly reason: string };

const SHELL_METACHARACTERS = new Set([";", "&", "|", "<", ">", "`", "$", "(", ")", "{", "}", "\n", "\r"]);

export function tokenizeShellCommand(command: string): TokenizeResult {
  if (typeof command !== "string") return { status: "error", reason: "invalid-command" };
  const tokens: string[] = [];
  let current = "";
  let started = false;
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index] as string;
    if (quote !== undefined) {
      if (character === quote) {
        quote = undefined;
        continue;
      }
      if (quote === '"' && character === "\\") {
        const next = command[index + 1];
        if (next === undefined) return { status: "error", reason: "unterminated-escape" };
        current += next;
        index += 1;
        continue;
      }
      current += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      started = true;
      continue;
    }
    if (character === "\\") {
      const next = command[index + 1];
      if (next === undefined) return { status: "error", reason: "unterminated-escape" };
      current += next;
      started = true;
      index += 1;
      continue;
    }
    if (/\s/.test(character)) {
      if (started) {
        tokens.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    if (SHELL_METACHARACTERS.has(character)) {
      return { status: "error", reason: "non-hermetic-shell" };
    }
    current += character;
    started = true;
  }
  if (quote !== undefined) return { status: "error", reason: "unterminated-quote" };
  if (started) tokens.push(current);
  if (tokens.length === 0) return { status: "error", reason: "empty-command" };
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] as string)) {
    return { status: "error", reason: "environment-prefix" };
  }
  return { status: "ok", tokens };
}

function basenameWord(word: string): string {
  const normalized = word.replaceAll("\\", "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

function splitOption(token: string): { readonly name: string; readonly value?: string } {
  if (!token.startsWith("-")) return { name: token };
  const equals = token.indexOf("=");
  if (equals > 0) {
    return { name: token.slice(0, equals), value: token.slice(equals + 1) };
  }
  return { name: token };
}

const NODE_BEHAVIOR_VALUE_FLAGS = new Set([
  "--test-concurrency",
  "--test-timeout",
  "--experimental-test-isolation",
]);
const NODE_BEHAVIOR_BOOL_FLAGS = new Set([
  "--test-force-exit",
  "--experimental-test-coverage",
  "--experimental-strip-types",
  "--experimental-transform-types",
]);

const VITEST_FILTER_VALUE_FLAGS = new Set([
  "-t",
  "--testNamePattern",
  "--test-name-pattern",
  "--since",
  "--project",
  "--shard",
  "--bail",
]);
const VITEST_FILTER_BOOL_FLAGS = new Set(["--changed", "--related"]);
const VITEST_OUTPUT_VALUE_FLAGS = new Set(["--reporter", "--outputFile", "--outputFile.json"]);

const JEST_FILTER_VALUE_FLAGS = new Set([
  "-t",
  "--testNamePattern",
  "--testPathPattern",
  "--testPathPatterns",
  "--changedSince",
  "--testPathIgnorePatterns",
  "--bail",
]);
const JEST_FILTER_BOOL_FLAGS = new Set(["--changed", "--onlyChanged", "--findRelatedTests"]);
const JEST_OUTPUT_VALUE_FLAGS = new Set(["--outputFile", "--reporters"]);
const JEST_OUTPUT_BOOL_FLAGS = new Set(["--json", "--silent", "--ci", "--colors", "--no-colors"]);
const JEST_NEUTRAL_BOOL_FLAGS = new Set(["--runTestsByPath", "--runInBand", "--verbose", "--coverage"]);

const PYTEST_FILTER_VALUE_FLAGS = new Set(["-k", "-m", "--deselect", "--ignore", "--ignore-glob", "--maxfail"]);
const PYTEST_FILTER_BOOL_FLAGS = new Set([
  "-x",
  "--exitfirst",
  "--lf",
  "--last-failed",
  "--ff",
  "--failed-first",
  "--nf",
  "--new-first",
  "--sw",
  "--stepwise",
  "--stepwise-skip",
]);
const PYTEST_OUTPUT_VALUE_FLAGS = new Set(["--junitxml", "--color", "-r", "--tb"]);
const PYTEST_OUTPUT_BOOL_FLAGS = new Set([
  "-q",
  "--quiet",
  "-v",
  "--verbose",
  "-l",
  "--showlocals",
  "-s",
  "--disable-warnings",
  "--no-header",
  "--no-summary",
]);

const GO_BEHAVIOR_VALUE_FLAGS = new Set([
  "-tags",
  "--tags",
  "-timeout",
  "--timeout",
  "-p",
  "--p",
  "-mod",
  "--mod",
  "-modfile",
  "--modfile",
  "-gcflags",
  "--gcflags",
  "-ldflags",
  "--ldflags",
  "-coverprofile",
  "--coverprofile",
  "-cpu",
  "--cpu",
  "-parallel",
  "--parallel",
  "-vet",
  "--vet",
  "-exec",
  "--exec",
]);
const GO_BEHAVIOR_BOOL_FLAGS = new Set([
  "-race",
  "--race",
  "-short",
  "--short",
  "-cover",
  "--cover",
  "-v",
  "--v",
  "-json",
  "--json",
]);
const GO_OUTPUT_VALUE_FLAGS = new Set(["-count", "--count"]);

const CARGO_BEHAVIOR_VALUE_FLAGS = new Set([
  "--features",
  "--profile",
  "--target",
  "-F",
  "--config",
  "--manifest-path",
  "-Z",
]);
const CARGO_BEHAVIOR_BOOL_FLAGS = new Set([
  "--release",
  "--all-features",
  "--no-default-features",
  "--offline",
  "--locked",
  "--frozen",
  "--workspace",
  "--all",
  "--verbose",
  "-q",
  "--quiet",
]);
const CARGO_SELECTOR_VALUE_FLAGS = new Set([
  "-p",
  "--package",
  "--exclude",
  "--test",
  "--bin",
  "--example",
  "--bench",
]);
const CARGO_SELECTOR_BOOL_FLAGS = new Set([
  "--lib",
  "--tests",
  "--bins",
  "--examples",
  "--benches",
  "--doc",
]);
const CARGO_OUTPUT_VALUE_FLAGS = new Set(["--color", "--message-format"]);
const NEXEST_BEHAVIOR_VALUE_FLAGS = new Set([
  "--profile",
  "--config-file",
  "--tool-config-file",
  "--retries",
  "--test-threads",
  "-j",
  "--jobs",
]);
const NEXEST_BEHAVIOR_BOOL_FLAGS = new Set([
  "--workspace",
  "--all",
  "--no-fail-fast",
  "--no-capture",
  "--no-input-handler",
  "--verbose",
  "-v",
]);
const NEXEST_FILTER_VALUE_FLAGS = new Set(["-E", "--filterset", "--run-ignored"]);
const NEXEST_SELECTOR_VALUE_FLAGS = new Set(["-p", "--package", "--exclude", "--test", "--bin", "--example", "--bench"]);
const NEXEST_SELECTOR_BOOL_FLAGS = new Set(["--lib", "--tests", "--bins", "--examples", "--benches", "--all-targets"]);
const NEXEST_OUTPUT_VALUE_FLAGS = new Set(["--message-format", "--failure-output", "--success-output", "--status-level", "--final-status-level"]);

interface ParseCollector {
  readonly reasons: string[];
  readonly kept: string[];
  reportFile?: string;
}

function consumeValue(
  args: readonly string[],
  index: number,
  name: string,
  inline: string | undefined,
): { readonly value: string | undefined; readonly nextIndex: number; readonly token?: string } {
  if (inline !== undefined) return { value: inline, nextIndex: index + 1, token: `${name}=${inline}` };
  const next = args[index + 1];
  if (next === undefined || next.startsWith("-")) return { value: undefined, nextIndex: index + 1 };
  return { value: next, nextIndex: index + 2, token: `${name}=${next}` };
}

function filteredResult(
  command: string,
  tokens: readonly string[],
  adapterId: string,
  variantCommand: string,
  collector: ParseCollector,
): BashCommandAssessment {
  const filtered = collector.reasons.length > 0;
  return {
    recognized: true,
    adapterId,
    command,
    tokens,
    hermetic: true,
    complete: !filtered,
    filtered,
    filter: filtered ? `bash:${[...new Set(collector.reasons)].join("+")}` : null,
    variantCommand,
    ...(collector.reportFile === undefined ? {} : { reportFile: collector.reportFile }),
  };
}

function parseNode(args: readonly string[], command: string, tokens: readonly string[]): BashCommandAssessment {
  const collector: ParseCollector = { reasons: [], kept: [] };
  for (let index = 0; index < args.length; ) {
    const token = args[index] as string;
    if (token === "--") {
      collector.reasons.push("paths");
      index += 1;
      continue;
    }
    if (!token.startsWith("-")) {
      collector.reasons.push("paths");
      index += 1;
      continue;
    }
    const { name, value: inline } = splitOption(token);
    if (name === "--test-name-pattern") {
      collector.reasons.push("test-name-pattern");
      const consumed = consumeValue(args, index, name, inline);
      index = consumed.nextIndex;
      continue;
    }
    if (name === "--test-shard") {
      collector.reasons.push("shard");
      const consumed = consumeValue(args, index, name, inline);
      index = consumed.nextIndex;
      continue;
    }
    if (name === "--test-only") {
      collector.reasons.push("test-only");
      index += 1;
      continue;
    }
    if (name === "--test-reporter" || name === "--test-reporter-destination") {
      const consumed = consumeValue(args, index, name, inline);
      if (name === "--test-reporter-destination" && consumed.value !== undefined) {
        collector.reportFile = consumed.value;
      }
      index = consumed.nextIndex;
      continue;
    }
    if (NODE_BEHAVIOR_VALUE_FLAGS.has(name)) {
      const consumed = consumeValue(args, index, name, inline);
      collector.kept.push(consumed.token ?? name);
      index = consumed.nextIndex;
      continue;
    }
    if (NODE_BEHAVIOR_BOOL_FLAGS.has(name)) {
      collector.kept.push(inline === undefined ? name : `${name}=${inline}`);
      index += 1;
      continue;
    }
    collector.reasons.push(`option:${name}`);
    collector.kept.push(token);
    index += 1;
  }
  const variant = ["node", "--test", ...collector.kept].join(" ");
  return filteredResult(command, tokens, "node-test", variant, collector);
}

function isOneShotRunnerWord(word: string): boolean {
  return word === "watch" || word === "dev" || word === "bench" || word === "preview";
}

function parseVitest(args: readonly string[], command: string, tokens: readonly string[]): BashCommandAssessment {
  const collector: ParseCollector = { reasons: [], kept: [] };
  let cursor = 0;
  const first = args[0];
  if (first === "run" || first === "--run") {
    cursor = 1;
  } else if (first !== undefined && isOneShotRunnerWord(first)) {
    return { recognized: false, command, tokens, hermetic: true, complete: false, filtered: false, filter: null, reason: "watch-mode" };
  }
  for (let index = cursor; index < args.length; ) {
    const token = args[index] as string;
    if (!token.startsWith("-")) {
      collector.reasons.push("paths");
      index += 1;
      continue;
    }
    const { name, value: inline } = splitOption(token);
    if (name === "--run") {
      index += 1;
      continue;
    }
    if (VITEST_FILTER_VALUE_FLAGS.has(name) || (name.startsWith("-t") && name.length > 2 && !name.startsWith("--"))) {
      collector.reasons.push(name.startsWith("-t") ? "test-name-pattern" : name.replace(/^-+/, ""));
      const consumed = consumeValue(args, index, name, name.startsWith("-t") && name.length > 2 ? name.slice(2) : inline);
      index = consumed.nextIndex;
      continue;
    }
    if (VITEST_FILTER_BOOL_FLAGS.has(name)) {
      collector.reasons.push(name.replace(/^-+/, ""));
      if (name === "--related" && inline === undefined && args[index + 1] !== undefined && !(args[index + 1] as string).startsWith("-")) {
        index += 2;
      } else {
        index += 1;
      }
      continue;
    }
    if (name === "--watch" || name === "--watchAll") {
      return { recognized: false, command, tokens, hermetic: true, complete: false, filtered: false, filter: null, reason: "watch-mode" };
    }
    if (VITEST_OUTPUT_VALUE_FLAGS.has(name)) {
      const consumed = consumeValue(args, index, name, inline);
      if (name === "--outputFile" && consumed.value !== undefined) collector.reportFile = consumed.value;
      index = consumed.nextIndex;
      continue;
    }
    collector.reasons.push(`option:${name}`);
    collector.kept.push(token);
    index += 1;
  }
  const variant = ["vitest", "run", ...collector.kept].join(" ");
  return filteredResult(command, tokens, "vitest", variant, collector);
}

function parseJest(args: readonly string[], command: string, tokens: readonly string[]): BashCommandAssessment {
  const collector: ParseCollector = { reasons: [], kept: [] };
  for (let index = 0; index < args.length; ) {
    const token = args[index] as string;
    if (token === "--") {
      collector.reasons.push("paths");
      index += 1;
      continue;
    }
    if (!token.startsWith("-")) {
      collector.reasons.push("paths");
      index += 1;
      continue;
    }
    const { name, value: inline } = splitOption(token);
    if (name === "--watch" || name === "--watchAll" || name === "--watchman") {
      return { recognized: false, command, tokens, hermetic: true, complete: false, filtered: false, filter: null, reason: "watch-mode" };
    }
    if (JEST_FILTER_VALUE_FLAGS.has(name) || (name.startsWith("-t") && name.length > 2 && !name.startsWith("--"))) {
      collector.reasons.push(name.startsWith("-t") ? "test-name-pattern" : name.replace(/^-+/, ""));
      const consumed = consumeValue(args, index, name, name.startsWith("-t") && name.length > 2 ? name.slice(2) : inline);
      index = consumed.nextIndex;
      continue;
    }
    if (JEST_FILTER_BOOL_FLAGS.has(name)) {
      collector.reasons.push(name.replace(/^-+/, ""));
      index += 1;
      continue;
    }
    if (JEST_OUTPUT_VALUE_FLAGS.has(name)) {
      const consumed = consumeValue(args, index, name, inline);
      if (name === "--outputFile" && consumed.value !== undefined) collector.reportFile = consumed.value;
      index = consumed.nextIndex;
      continue;
    }
    if (JEST_OUTPUT_BOOL_FLAGS.has(name) || JEST_NEUTRAL_BOOL_FLAGS.has(name)) {
      index += 1;
      continue;
    }
    collector.reasons.push(`option:${name}`);
    collector.kept.push(token);
    index += 1;
  }
  const variant = ["jest", ...collector.kept].join(" ");
  return filteredResult(command, tokens, "jest", variant, collector);
}

function parsePytest(args: readonly string[], command: string, tokens: readonly string[]): BashCommandAssessment {
  const collector: ParseCollector = { reasons: [], kept: [] };
  for (let index = 0; index < args.length; ) {
    const token = args[index] as string;
    if (token === "--") {
      if (index + 1 < args.length) collector.reasons.push("paths");
      break;
    }
    if (!token.startsWith("-")) {
      collector.reasons.push("paths");
      index += 1;
      continue;
    }
    const { name, value: inline } = splitOption(token);
    if (name === "--collect-only" || name === "--co" || name === "-co") {
      return { recognized: false, command, tokens, hermetic: true, complete: false, filtered: false, filter: null, reason: "collect-only" };
    }
    if (
      name === "-k" ||
      (name.startsWith("-k") && name.length > 2 && !name.startsWith("--")) ||
      PYTEST_FILTER_VALUE_FLAGS.has(name)
    ) {
      collector.reasons.push(name === "-k" || name.startsWith("-k") ? "k" : name.replace(/^-+/, ""));
      const attached = name.startsWith("-k") && name.length > 2 && !name.startsWith("--") ? name.slice(2) : undefined;
      const consumed = consumeValue(args, index, name, attached ?? inline);
      index = consumed.nextIndex;
      continue;
    }
    if (PYTEST_FILTER_BOOL_FLAGS.has(name)) {
      collector.reasons.push(name.replace(/^-+/, ""));
      index += 1;
      continue;
    }
    if (PYTEST_OUTPUT_VALUE_FLAGS.has(name)) {
      const consumed = consumeValue(args, index, name, inline);
      if (name === "--junitxml" && consumed.value !== undefined) collector.reportFile = consumed.value;
      index = consumed.nextIndex;
      continue;
    }
    if (PYTEST_OUTPUT_BOOL_FLAGS.has(name) || name === "--no-header" || name === "--no-summary") {
      index += 1;
      continue;
    }
    collector.reasons.push(`option:${name}`);
    collector.kept.push(token);
    index += 1;
  }
  const variant = ["pytest", ...collector.kept].join(" ");
  return filteredResult(command, tokens, "pytest", variant, collector);
}

function parseGo(args: readonly string[], command: string, tokens: readonly string[]): BashCommandAssessment {
  const collector: ParseCollector = { reasons: [], kept: [] };
  const positionals: string[] = [];
  let afterSeparator = false;
  for (let index = 0; index < args.length; ) {
    const token = args[index] as string;
    if (token === "--") {
      afterSeparator = true;
      index += 1;
      continue;
    }
    if (afterSeparator || !token.startsWith("-")) {
      positionals.push(token);
      index += 1;
      continue;
    }
    const { name, value: inline } = splitOption(token);
    if (name === "-run" || name === "--run") {
      collector.reasons.push("run");
      const consumed = consumeValue(args, index, name, inline);
      index = consumed.nextIndex;
      continue;
    }
    if (name === "-skip" || name === "--skip") {
      collector.reasons.push("skip");
      const consumed = consumeValue(args, index, name, inline);
      index = consumed.nextIndex;
      continue;
    }
    if (name === "-bench" || name === "--bench" || name === "-fuzz" || name === "--fuzz" || name === "-list" || name === "--list") {
      return { recognized: false, command, tokens, hermetic: true, complete: false, filtered: false, filter: null, reason: "not-a-test-run" };
    }
    if (GO_OUTPUT_VALUE_FLAGS.has(name)) {
      const consumed = consumeValue(args, index, name, inline);
      index = consumed.nextIndex;
      continue;
    }
    if (name === "-json" || name === "--json" || name === "-v" || name === "--v") {
      index += 1;
      continue;
    }
    if (GO_BEHAVIOR_VALUE_FLAGS.has(name)) {
      const consumed = consumeValue(args, index, name, inline);
      collector.kept.push(consumed.token ?? name);
      index = consumed.nextIndex;
      continue;
    }
    if (GO_BEHAVIOR_BOOL_FLAGS.has(name)) {
      collector.kept.push(inline === undefined ? name : `${name}=${inline}`);
      index += 1;
      continue;
    }
    collector.reasons.push(`option:${name}`);
    collector.kept.push(token);
    index += 1;
  }
  if (positionals.length === 0) {
    collector.reasons.push("implicit-package");
  } else if (!(positionals.length === 1 && positionals[0] === "./...")) {
    collector.reasons.push("package-subset");
  }
  const variant = ["go", "test", ...collector.kept].join(" ");
  return filteredResult(command, tokens, "go", variant, collector);
}

function parseCargoTest(args: readonly string[], command: string, tokens: readonly string[]): BashCommandAssessment {
  const collector: ParseCollector = { reasons: [], kept: [] };
  let inLibtestArgs = false;
  for (let index = 0; index < args.length; ) {
    const token = args[index] as string;
    if (!inLibtestArgs && token === "--") {
      inLibtestArgs = true;
      index += 1;
      continue;
    }
    if (!inLibtestArgs) {
      if (!token.startsWith("-")) {
        collector.reasons.push("names");
        index += 1;
        continue;
      }
      const { name, value: inline } = splitOption(token);
      if (name === "--no-run" || name === "--no-fail-fast-list") {
        return { recognized: false, command, tokens, hermetic: true, complete: false, filtered: false, filter: null, reason: "build-only" };
      }
      if (CARGO_SELECTOR_VALUE_FLAGS.has(name)) {
        collector.reasons.push(name === "-p" || name === "--package" ? "package" : "target");
        const consumed = consumeValue(args, index, name, inline);
        index = consumed.nextIndex;
        continue;
      }
      if (CARGO_SELECTOR_BOOL_FLAGS.has(name)) {
        collector.reasons.push(name.replace(/^-+/, ""));
        index += 1;
        continue;
      }
      if (name === "--all-targets") {
        collector.reasons.push("target-subset");
        index += 1;
        continue;
      }
      if (CARGO_OUTPUT_VALUE_FLAGS.has(name)) {
        const consumed = consumeValue(args, index, name, inline);
        index = consumed.nextIndex;
        continue;
      }
      if (CARGO_BEHAVIOR_VALUE_FLAGS.has(name)) {
        const consumed = consumeValue(args, index, name, inline);
        collector.kept.push(consumed.token ?? name);
        index = consumed.nextIndex;
        continue;
      }
      if (CARGO_BEHAVIOR_BOOL_FLAGS.has(name)) {
        collector.kept.push(name);
        index += 1;
        continue;
      }
      collector.reasons.push(`option:${name}`);
      collector.kept.push(token);
      index += 1;
      continue;
    }
    // libtest arguments after `--`.
    if (!token.startsWith("-")) {
      collector.reasons.push("names");
      index += 1;
      continue;
    }
    const { name, value: inline } = splitOption(token);
    if (name === "--ignored" || name === "--exact" || name === "--include-ignored") {
      collector.reasons.push(name.replace(/^-+/, ""));
      index += 1;
      continue;
    }
    if (name === "--skip") {
      collector.reasons.push("skip");
      const consumed = consumeValue(args, index, name, inline);
      index = consumed.nextIndex;
      continue;
    }
    if (name === "--test-threads" || name === "--format" || name === "--color" || name === "--logfile") {
      const consumed = consumeValue(args, index, name, inline);
      collector.kept.push(consumed.token ?? name);
      index = consumed.nextIndex;
      continue;
    }
    if (name === "--nocapture" || name === "--show-output" || name === "--quiet" || name === "-q") {
      collector.kept.push(name);
      index += 1;
      continue;
    }
    collector.reasons.push(`option:${name}`);
    collector.kept.push(token);
    index += 1;
  }
  const variant = ["cargo", "test", ...collector.kept].join(" ");
  return filteredResult(command, tokens, "rust", variant, collector);
}

function parseCargoNextest(args: readonly string[], command: string, tokens: readonly string[]): BashCommandAssessment {
  const collector: ParseCollector = { reasons: [], kept: [] };
  for (let index = 0; index < args.length; ) {
    const token = args[index] as string;
    if (!token.startsWith("-")) {
      collector.reasons.push("names");
      index += 1;
      continue;
    }
    const { name, value: inline } = splitOption(token);
    if (NEXEST_FILTER_VALUE_FLAGS.has(name)) {
      collector.reasons.push(name.replace(/^-+/, ""));
      const consumed = consumeValue(args, index, name, inline);
      index = consumed.nextIndex;
      continue;
    }
    if (NEXEST_SELECTOR_VALUE_FLAGS.has(name)) {
      collector.reasons.push(name === "-p" || name === "--package" ? "package" : "target");
      const consumed = consumeValue(args, index, name, inline);
      index = consumed.nextIndex;
      continue;
    }
    if (NEXEST_SELECTOR_BOOL_FLAGS.has(name)) {
      collector.reasons.push(name.replace(/^-+/, ""));
      index += 1;
      continue;
    }
    if (NEXEST_OUTPUT_VALUE_FLAGS.has(name)) {
      const consumed = consumeValue(args, index, name, inline);
      index = consumed.nextIndex;
      continue;
    }
    if (NEXEST_BEHAVIOR_VALUE_FLAGS.has(name)) {
      const consumed = consumeValue(args, index, name, inline);
      collector.kept.push(consumed.token ?? name);
      index = consumed.nextIndex;
      continue;
    }
    if (NEXEST_BEHAVIOR_BOOL_FLAGS.has(name)) {
      collector.kept.push(name);
      index += 1;
      continue;
    }
    if (name === "--ignored") {
      collector.reasons.push("ignored");
      index += 1;
      continue;
    }
    collector.reasons.push(`option:${name}`);
    collector.kept.push(token);
    index += 1;
  }
  const variant = ["cargo", "nextest", "run", ...collector.kept].join(" ");
  return filteredResult(command, tokens, "rust", variant, collector);
}

function analyzeTokens(tokens: readonly string[], command: string): BashCommandAssessment {
  if (tokens.length === 0) {
    return { recognized: false, command, tokens, hermetic: false, complete: false, filtered: false, filter: null, reason: "empty-command" };
  }
  const firstWord = basenameWord(tokens[0] as string);
  if (firstWord === "node") {
    if (tokens[1] !== "--test") {
      return { recognized: false, command, tokens, hermetic: true, complete: false, filtered: false, filter: null, reason: "not-node-test" };
    }
    return parseNode(tokens.slice(2), command, tokens);
  }
  if (firstWord === "vitest") return parseVitest(tokens.slice(1), command, tokens);
  if (firstWord === "jest") return parseJest(tokens.slice(1), command, tokens);
  if (firstWord === "pytest") return parsePytest(tokens.slice(1), command, tokens);
  if (/^python(?:\d+(?:\.\d+)?)?$/.test(firstWord)) {
    if (basenameWord(tokens[1] ?? "") !== "-m" || basenameWord(tokens[2] ?? "") !== "pytest") {
      return { recognized: false, command, tokens, hermetic: true, complete: false, filtered: false, filter: null, reason: "not-pytest" };
    }
    return parsePytest(tokens.slice(3), command, tokens);
  }
  if (firstWord === "go") {
    if (tokens[1] !== "test") {
      return { recognized: false, command, tokens, hermetic: true, complete: false, filtered: false, filter: null, reason: "not-go-test" };
    }
    return parseGo(tokens.slice(2), command, tokens);
  }
  if (firstWord === "cargo") {
    if (tokens[1] === "test") return parseCargoTest(tokens.slice(2), command, tokens);
    if (tokens[1] === "nextest" && tokens[2] === "run") return parseCargoNextest(tokens.slice(3), command, tokens);
    return { recognized: false, command, tokens, hermetic: true, complete: false, filtered: false, filter: null, reason: "not-cargo-test" };
  }
  if (firstWord === "npx") {
    const second = basenameWord(tokens[1] ?? "");
    if (second === "vitest") return parseVitest(tokens.slice(2), command, tokens);
    if (second === "jest") return parseJest(tokens.slice(2), command, tokens);
    return { recognized: false, command, tokens, hermetic: true, complete: false, filtered: false, filter: null, reason: "unknown-npx-command" };
  }
  return { recognized: false, command, tokens, hermetic: true, complete: false, filtered: false, filter: null, reason: "unknown-runner" };
}

export function classifyBashTestCommand(command: string): BashCommandAssessment {
  const raw = typeof command === "string" ? command.trim() : "";
  const tokenized = tokenizeShellCommand(raw);
  if (tokenized.status === "error") {
    return {
      recognized: false,
      command: raw,
      tokens: [],
      hermetic: false,
      complete: false,
      filtered: false,
      filter: null,
      reason: tokenized.reason,
    };
  }
  return analyzeTokens(tokenized.tokens, raw);
}

/** Normalizes an adapter argv plan to the same runner variant command bash runs are recorded under. */
export function normalizeAdapterVariant(adapterId: string, tokens: readonly string[]): string | undefined {
  const assessment = analyzeTokens(tokens, tokens.join(" "));
  if (!assessment.recognized || assessment.adapterId !== adapterId) return undefined;
  return assessment.variantCommand;
}
