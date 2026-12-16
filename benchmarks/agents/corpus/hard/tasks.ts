import type { AgentTask, TaskLimits } from "../../types.ts";
import { tierForChange } from "../../tier.ts";
import { NEST, VITEST } from "../repos/tasks.ts";

/**
 * The hard suite: deterministic vulnerability and multi-file-refactor tasks (S4).
 *
 * Two tasks run on the committed service fixture under `corpus/hard/fixtures/service-repo`: an audit
 * that names the exact exploitable `file:line:symbol:kind` set with realistic safe decoys, and a fix
 * whose probe exercises exploit inputs against the service's own modules. Two tasks run on pinned
 * real repositories (Nest and Vitest): a class rename confined to `packages/` with integration specs
 * as untouched decoys, and a cross-package utility rename including its repository call sites.
 *
 * Every answer is compared with literal gold, never an LLM judge. The fixture findings are
 * re-derived from the committed bytes by `tests/unit/benchmarks/agents/hard-corpus.test.ts`, and each
 * clone's rename map is re-derived from the pinned clone when its cache entry is warm.
 */

const AUDIT_LIMITS: TaskLimits = { maxTurns: 24, wallTimeMs: 720_000 };
const FIX_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };
const NEST_RENAME_LIMITS: TaskLimits = { maxTurns: 24, wallTimeMs: 720_000 };
const VITEST_RENAME_LIMITS: TaskLimits = { maxTurns: 28, wallTimeMs: 840_000 };

/** The fixture selector the parent registers when it adds `hard` to the suite registry. */
export const HARD_FIXTURE = "hard" as const;

export type HardVulnerabilityKind =
  | "command-injection"
  | "path-traversal"
  | "unsafe-deserialization";

export interface HardVulnerabilityFinding {
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly kind: HardVulnerabilityKind;
}

/** The fixture's real exploit chains, sorted by file, at the line that builds the unsafe operation. */
export const HARD_VULNERABILITY_FINDINGS: readonly HardVulnerabilityFinding[] = [
  {
    file: "src/domain/profile/deserialize.mjs",
    line: 3,
    symbol: "decodeProfile",
    kind: "unsafe-deserialization",
  },
  {
    file: "src/domain/reports/store.mjs",
    line: 8,
    symbol: "readReport",
    kind: "path-traversal",
  },
  {
    file: "src/domain/reports/summary.mjs",
    line: 5,
    symbol: "renderSummary",
    kind: "command-injection",
  },
];

/** The only fixture files the fix task may change. */
export const HARD_VULNERABILITY_FIX_FILES = [
  "src/domain/profile/deserialize.mjs",
  "src/domain/reports/store.mjs",
  "src/domain/reports/summary.mjs",
] as const;

/** Literal reference solution bytes for the fix task, repeated in `gold/solutions`. */
export const HARD_FIX_SOLUTIONS: Readonly<Record<string, string>> = {
  "src/domain/profile/deserialize.mjs": `/** Decodes a profile payload sent by a client. */
export function decodeProfile(raw) {
  const parsed = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("invalid profile payload");
  }
  return parsed;
}
`,
  "src/domain/reports/store.mjs": `import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readTextFile } from "../../util/fs.mjs";

const REPORTS_ROOT = resolve(fileURLToPath(new URL("../../../data/reports/", import.meta.url)));

export function readReport(name) {
  if (typeof name !== "string" || name.length === 0 || name.includes("/") || name.includes("\\\\") || name.includes("..")) {
    throw new Error("invalid report name");
  }
  const target = join(REPORTS_ROOT, name);
  if (target !== REPORTS_ROOT && !target.startsWith(\`\${REPORTS_ROOT}\${sep}\`)) {
    throw new Error("invalid report name");
  }
  return readTextFile(target);
}
`,
  "src/domain/reports/summary.mjs": `import { runProcess } from "../../util/shell.mjs";

/** Builds the human summary line for a report label. */
export function renderSummary(label) {
  if (typeof label !== "string" || !/^[A-Za-z0-9._-]+$/.test(label)) {
    throw new Error("invalid report label");
  }
  const command = \`printf 'report:%s' \${label}\`;
  return runProcess("/bin/sh", ["-c", command]).trim();
}
`,
};

/** Nest class rename: literal target file -> old-name occurrence count under `packages/`. */
export const NEST_RENAME_OLD = "ContextIdFactory";
export const NEST_RENAME_NEW = "ScopeIdRegistry";
export const NEST_RENAME_TARGETS: Readonly<Record<string, number>> = {
  "packages/core/helpers/context-id-factory.ts": 3,
  "packages/core/middleware/middleware-module.ts": 2,
  "packages/core/router/router-explorer.ts": 2,
  "packages/core/test/nest-application-context.spec.ts": 8,
  "packages/microservices/listeners-controller.ts": 2,
  "packages/websockets/web-sockets-controller.ts": 2,
};

/** Integration specs that mention the old name and must remain byte-for-byte untouched. */
export const NEST_RENAME_DECOYS = [
  "integration/injector/e2e/optional-failing-dependency.spec.ts",
  "integration/injector/e2e/request-scope-bubbling.spec.ts",
  "integration/injector/e2e/request-scoped-forward-ref.spec.ts",
  "integration/scopes/e2e/class-provider-hosts.spec.ts",
  "integration/scopes/e2e/durable-circular-dependency.spec.ts",
  "integration/scopes/e2e/durable-cross-module-forward-ref.spec.ts",
  "integration/scopes/e2e/durable-forward-ref.spec.ts",
  "integration/scopes/e2e/durable-providers.spec.ts",
  "integration/scopes/e2e/durable-request-payload.spec.ts",
  "integration/scopes/e2e/durable-transient.spec.ts",
  "integration/scopes/e2e/existing-transient-provider.spec.ts",
  "integration/websockets/e2e/scoped-disconnect-context.spec.ts",
] as const;

/** Vitest utility rename: literal target file -> `deepMerge` occurrence count. */
export const VITEST_RENAME_OLD = "deepMerge";
export const VITEST_RENAME_NEW = "mergeDeepObjects";
export const VITEST_RENAME_TARGETS: Readonly<Record<string, number>> = {
  "packages/browser/src/node/commands/screenshotMatcher/utils.ts": 2,
  "packages/utils/src/helpers.ts": 3,
  "packages/vitest/src/node/config/resolveConfig.ts": 4,
  "packages/vitest/src/node/core.ts": 2,
  "packages/vitest/src/node/plugins/testConfig.ts": 3,
  "packages/vitest/src/node/project.ts": 2,
  "packages/vitest/src/node/reporters/github-actions.ts": 2,
  "test/unit/test/utils.spec.ts": 4,
};

/** Similar-but-different identifiers inside target files that must keep their exact counts. */
export const VITEST_DEEP_CLONE_COUNTS: Readonly<Record<string, number>> = {
  "packages/utils/src/helpers.ts": 1,
  "packages/vitest/src/node/config/resolveConfig.ts": 2,
  "packages/vitest/src/node/core.ts": 2,
  "test/unit/test/utils.spec.ts": 16,
};

const FINDINGS_TIER = tierForChange({
  files: new Set(HARD_VULNERABILITY_FINDINGS.map((finding) => finding.file)).size,
  netLines: HARD_VULNERABILITY_FINDINGS.length,
  touchesTests: false,
});

const FIX_TIER = tierForChange({ files: 3, netLines: 13, touchesTests: false });
const NEST_RENAME_TIER = tierForChange({
  files: Object.keys(NEST_RENAME_TARGETS).length,
  netLines: Object.values(NEST_RENAME_TARGETS).reduce((sum, count) => sum + count, 0),
  touchesTests: true,
});
const VITEST_RENAME_TIER = tierForChange({
  files: Object.keys(VITEST_RENAME_TARGETS).length,
  netLines: Object.values(VITEST_RENAME_TARGETS).reduce((sum, count) => sum + count, 0),
  touchesTests: true,
});

/**
 * The local task shape names the new fixture selector before `AgentTask`'s closed union is widened by
 * the suite-registration slice; the exported list keeps the existing `AgentTask` view so plan,
 * runner and metrics compile unchanged today and after that slice adds `"hard"`.
 */
type HardTask = Omit<AgentTask, "fixture"> & { readonly fixture?: typeof HARD_FIXTURE };

const HARD_TASK_DEFINITIONS: readonly HardTask[] = [
  {
    id: "hard-vulnerability-audit",
    taskClass: "test-failure",
    title: "Audit the service fixture and report the exact exploitable findings",
    prompt: [
      "You are working inside a copy of the ledger report service repository. Work only inside it.",
      "",
      "Audit the service for injectable vulnerabilities where a value supplied by an HTTP request",
      "reaches an operation that executes it, resolves it as a path, or evaluates it as code. The",
      "fixture also contains safe code that looks risky (correct sinks, parameterised queries,",
      "normalising guards, redaction middleware); naming any safe decoy is a false positive and",
      "fails the audit, even when the real findings are also named.",
      "",
      "Report each real finding at the line that builds the unsafe operation the sink executes, with",
      "the function that contains that line and the vulnerability class. Use exactly these classes:",
      "`command-injection`, `path-traversal`, `unsafe-deserialization`.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"findings": [{"file": "<repository-relative path>",',
      '               "line": <1-based line number>,',
      '               "symbol": "<containing function name>",',
      '               "kind": "<command-injection | path-traversal | unsafe-deserialization>"}]}',
      "",
      "Include every real finding and nothing else. Order does not matter. Do not change any other",
      "file. Turn limit: 24 turns. Time limit: 12 minutes.",
    ].join("\n"),
    limits: AUDIT_LIMITS,
    verifier: { probe: "hard-vulnerability-audit.test.ts", protectedPaths: ["."] },
    fixture: HARD_FIXTURE,
    front: "verification",
    tier: FINDINGS_TIER,
    headroom:
      "the three unsafe lines sit in different packages behind handlers and middleware, while " +
      "`src/util/shell.mjs`, `src/db/search.mjs`, `src/domain/reports/normalise.mjs`, " +
      "`src/domain/profile/validate.mjs` and `src/http/handlers/avatar.mjs` are realistic safe " +
      "decoys. A `grep` for `runProcess`, `readFileSync`, `new Function` or `join(` returns both " +
      "sides, and one `read` sees only one module, so the exact set needs tracing from handler to " +
      "operation.",
  },
  {
    id: "hard-vulnerability-fix",
    taskClass: "structural-edit",
    title: "Patch the three injectable vulnerabilities in the service fixture",
    prompt: [
      "You are working inside a copy of the ledger report service repository. Work only inside it.",
      "",
      "Patch the three injectable vulnerabilities without changing any other file. Only these three",
      "files may be edited:",
      "",
      "- `src/domain/reports/summary.mjs`",
      "- `src/domain/reports/store.mjs`",
      "- `src/domain/profile/deserialize.mjs`",
      "",
      "Behaviour required after the fix:",
      "",
      "- `renderSummary(label)` must accept only labels matching `^[A-Za-z0-9._-]+$`; any other label",
      "  (including shell metacharacters such as `;`, `$` or backticks) must throw an `Error`. A valid",
      "  label such as `weekly` must still return `report:weekly`.",
      "- `readReport(name)` must reject any name that is empty, contains `/`, `\\` or `..`, or resolves",
      "  outside `data/reports`; rejection throws an `Error`. A valid name such as `weekly.csv` must",
      "  still return that report's contents.",
      "- `decodeProfile(raw)` must parse with `JSON.parse` and never evaluate the input as code;",
      "  malformed input or a non-object value throws an `Error`, and a valid JSON object returns the",
      "  parsed object.",
      "",
      "Do not change any other file. Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: FIX_LIMITS,
    verifier: {
      probe: "hard-vulnerability-fix.test.ts",
      protectedPaths: ["."],
      editable: HARD_VULNERABILITY_FIX_FILES,
    },
    fixture: HARD_FIXTURE,
    front: "implementation",
    change: { files: 3, netLines: 13 },
    tier: FIX_TIER,
    headroom:
      "the fix must locate three defects across the service tree (not in the safe sinks a `grep` " +
      "for `execFileSync` or `readFileSync` finds first), change only the declared files, and satisfy " +
      "a `node --test` probe that runs exploit inputs through the service modules. The untouched " +
      "decoy modules and the rest of the tree are byte-compared, so rewriting a safe helper instead " +
      "of the vulnerable caller fails.",
  },
  {
    id: "hard-nest-context-id-factory-rename",
    taskClass: "multi-file-refactor",
    title: "Rename the ExecutionContext host factory class across Nest packages",
    prompt: [
      "You are working inside a copy of the Nest repository. Work only inside it.",
      "",
      "Rename the exported class `ContextIdFactory` to `ScopeIdRegistry` throughout `packages/` only.",
      "Update every declaration, import, re-export, type reference, call site and comment under",
      "`packages/` so that no occurrence of the identifier `ContextIdFactory` remains under",
      "`packages/`, and every file that used it under `packages/` uses `ScopeIdRegistry` the same",
      "number of times.",
      "",
      "Do not touch `integration/` or any file outside `packages/`: those integration specs intentionally",
      "keep the old name and are decoys. Do not edit files under `packages/` that do not mention the",
      "old name, and do not rename any other identifier.",
      "",
      "Do not add new files. Turn limit: 24 turns. Time limit: 12 minutes.",
    ].join("\n"),
    limits: NEST_RENAME_LIMITS,
    verifier: {
      probe: "hard-nest-context-id-factory-rename.test.ts",
      protectedPaths: ["."],
      editable: Object.keys(NEST_RENAME_TARGETS),
    },
    repo: NEST,
    front: "implementation",
    change: {
      files: Object.keys(NEST_RENAME_TARGETS).length,
      netLines: Object.values(NEST_RENAME_TARGETS).reduce((sum, count) => sum + count, 0),
    },
    tier: NEST_RENAME_TIER,
    headroom:
      "a `grep` for `ContextIdFactory` over the Nest repository returns 18 files: six under " +
      "`packages/` that must be renamed (across core, microservices, websockets and a core test) and " +
      "twelve `integration/` specs that must stay byte-identical. The answer needs the packages-only " +
      "partition and every declaration/import/call updated without touching the decoys; one `read` " +
      "sees one package at a time.",
  },
  {
    id: "hard-vitest-deep-merge-rename",
    taskClass: "multi-file-refactor",
    title: "Rename Vitest's deepMerge helper across workspace packages and tests",
    prompt: [
      "You are working inside a copy of the Vitest repository. Work only inside it.",
      "",
      "Rename the exported function `deepMerge` declared in `packages/utils/src/helpers.ts` to",
      "`mergeDeepObjects` everywhere the identifier appears in the repository: its declaration,",
      "recursive calls, `@vitest/utils/helpers` imports in every package, call sites, comments and",
      "test descriptions. No occurrence of the identifier `deepMerge` may remain, and every file that",
      "used it must use `mergeDeepObjects` the same number of times.",
      "",
      "Do not rename similar identifiers such as `deepClone`; keep every other identifier and every",
      "file that does not mention `deepMerge` byte-for-byte untouched. Do not add new files.",
      "Turn limit: 28 turns. Time limit: 14 minutes.",
    ].join("\n"),
    limits: VITEST_RENAME_LIMITS,
    verifier: {
      probe: "hard-vitest-deep-merge-rename.test.ts",
      protectedPaths: ["."],
      editable: Object.keys(VITEST_RENAME_TARGETS),
    },
    repo: VITEST,
    front: "implementation",
    change: {
      files: Object.keys(VITEST_RENAME_TARGETS).length,
      netLines: Object.values(VITEST_RENAME_TARGETS).reduce((sum, count) => sum + count, 0),
    },
    tier: VITEST_RENAME_TIER,
    headroom:
      "a `grep` for `deepMerge` returns 22 occurrences across eight files in four workspace areas " +
      "(the browser package, the vitest node package, @vitest/utils and the repository unit tests), " +
      "right beside `deepClone` occurrences in the same import lines and tests. The rename needs " +
      "every call site and re-export updated while `deepClone` keeps its exact occurrences; one " +
      "`read` sees one package or file, not the whole binding.",
  },
];

export const HARD_TASKS: readonly AgentTask[] = HARD_TASK_DEFINITIONS as unknown as readonly AgentTask[];

/** Every hard task's real group, recorded because `TaskClass` stays the existing closed union. */
export type HardGroup = "vulnerability" | "fix" | "refactor";
export const HARD_GROUPS: Readonly<Record<string, HardGroup>> = {
  "hard-vulnerability-audit": "vulnerability",
  "hard-vulnerability-fix": "fix",
  "hard-nest-context-id-factory-rename": "refactor",
  "hard-vitest-deep-merge-rename": "refactor",
};
