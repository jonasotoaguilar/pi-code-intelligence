import { createHash } from "node:crypto";

import { classifyByPath } from "../../lib/providers/knowledge/classify.ts";
import { fixtureRangeBytes } from "./fixture.ts";
import type { GoldEvidence, NonCodeQuery, ResolvedGold } from "./types.ts";

/**
 * The pinned non-code corpus: one query family per fixture class of BENCHMARKS §10.1.
 *
 * Every range below was read out of `benchmarks/fixtures/non-code-repo` and is re-verified by
 * `tests/unit/benchmarks/non-code-gold.test.ts`: the range is inside the file, the anchor is inside
 * the range, and every documented key path resolves inside it. Queries are sent unchanged to
 * `explore`; the gold is used by the scorer after the call, never by the pipeline.
 *
 * Gold is the truth about the fixture, not a description of current behaviour. One query is
 * expected to miss today: the space-free Japanese prose question, which carries no path, extension
 * or key shape to route on. The crowded document pool (`nc08`) and the camelCase key path (`nc13`)
 * are expected to be answered now that the extraction slots are spent on the page that names the
 * term and a dotted camelCase term is read as a key path; the report re-checks both, so a
 * regression is stated as open instead of being assumed away.
 *
 * A key path documents a configuration answer in the form its format uses (an RFC 6901 pointer for
 * JSON, a dotted path for YAML/TOML). It is asserted against the gold range by the unit test; it is
 * not scored as a second metric, because the byte-exact span already covers the same bytes.
 */

const refreshSession = {
  file: "src/session/refresh.ts",
  startLine: 17,
  endLine: 24,
  anchor: "export function refreshSession(state: SessionState): SessionState {",
  required: true,
} as const;

const graceWindow = {
  file: "docs/quickstart.md",
  startLine: 6,
  endLine: 9,
  anchor: "A rotated refresh token keeps working for a grace window of 45 seconds",
  required: true,
} as const;

const shutdownTimeout = {
  file: "config/gateway.json",
  startLine: 3,
  endLine: 3,
  anchor: '"shutdownTimeoutMs": 1500,',
  required: true,
  keyPath: "/gateway/shutdownTimeoutMs",
} as const;

export const QUERIES: readonly NonCodeQuery[] = [
  {
    id: "nc01-code-only-refresh-session",
    fixtureClass: "code-only",
    query: "refreshSession",
    content: "auto",
    structural: "indexed",
    expectedKind: "code",
    rationale:
      "A structural query: the answer is the exported implementation, and the documentation provider " +
      "must not be called at all. The same name appears in tests/refresh.test.ts, so a test hit is a " +
      "distractor rather than the answer.",
    gold: [refreshSession],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: ["tests/refresh.test.ts"],
  },
  {
    id: "nc02-docs-only-rotation-grace",
    fixtureClass: "docs-only",
    query: "rotation grace window documentation",
    content: "auto",
    structural: "unindexed",
    expectedKind: "docs",
    rationale:
      "A documentation question with the structural provider uninitialized: only documentation can " +
      "answer it. The authoritative sentence is the grace window value, and its section is the answer.",
    gold: [graceWindow],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: [],
  },
  {
    id: "nc03-config-only-shutdown-timeout",
    fixtureClass: "config-only",
    query: "gateway shutdown timeout setting",
    content: "auto",
    structural: "unindexed",
    expectedKind: "config",
    rationale:
      "A configuration question with no code definition to lean on: the property is the answer and the " +
      "documentation does not state the number.",
    gold: [shutdownTimeout],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: ["README.md"],
  },
  {
    id: "nc04-mixed-backoff-ceiling",
    fixtureClass: "mixed",
    query: "backoff ceiling",
    content: "all",
    structural: "indexed",
    expectedKind: "code",
    rationale:
      "One request needing three kinds: the constant that implements the bound, the documented ceiling " +
      "and the configured value. Code leads because `all` keeps code first, and the other two kinds " +
      "must still be present.",
    gold: [
      {
        file: "src/retry.ts",
        startLine: 10,
        endLine: 11,
        anchor: "the backoff ceiling bounds the total",
        required: true,
      },
      {
        file: "docs/long/reference.md",
        startLine: 6,
        endLine: 16,
        anchor: "The gateway retry ceiling is 5 seconds of total backoff.",
        required: true,
      },
      {
        file: "config/gateway.json",
        startLine: 5,
        endLine: 5,
        anchor: '"backoffCeilingMs": 5000',
        required: true,
        keyPath: "/gateway/backoffCeilingMs",
      },
    ],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: [],
  },
  {
    id: "nc05-ambiguous-worker-limits",
    fixtureClass: "ambiguous",
    query: "worker concurrency limits documentation",
    content: "auto",
    structural: "unindexed",
    expectedKind: "docs",
    rationale:
      "The signals say documentation, but the authoritative number is a configuration value. The routing " +
      "decision can only lead with the kind the vocabulary named, so the documented mechanism is " +
      "required evidence and the configured property is recorded as supplemental: a reader needs both.",
    gold: [
      {
        file: "docs/workers.md",
        startLine: 6,
        endLine: 9,
        anchor: "The concurrency limit is not fixed in code.",
        required: true,
      },
      {
        file: "config/workers.yaml",
        startLine: 3,
        endLine: 5,
        anchor: "maxConcurrent: 8",
        required: false,
        keyPath: "workers.limits.maxConcurrent",
      },
    ],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: [],
  },
  {
    id: "nc06-contradictory-retry-attempts",
    fixtureClass: "contradictory",
    query: "retry attempts",
    content: "all",
    structural: "indexed",
    expectedKind: "code",
    rationale:
      "The documentation states three attempts and the code states five. Both locations are the answer " +
      "and neither may be dropped: the retrieval layer has no way to resolve the disagreement, so " +
      "surfacing both without a resolution is the correct outcome.",
    gold: [
      {
        file: "src/retry.ts",
        startLine: 8,
        endLine: 8,
        anchor: "export const MAX_ATTEMPTS = 5;",
        required: true,
      },
      {
        file: "docs/retry-policy.md",
        startLine: 6,
        endLine: 8,
        anchor: "with a total of three attempts",
        required: true,
      },
    ],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: ["config/broken/queue.yaml"],
  },
  {
    id: "nc07-long-repetitive-retry-ceiling",
    fixtureClass: "long-repetitive",
    query: "retry ceiling documentation",
    content: "auto",
    structural: "unindexed",
    expectedKind: "docs",
    rationale:
      "docs/long/reference.md repeats `## Retry ceiling` under a gateway and a session parent, plus " +
      "repeated tables. The gateway section is the answer: the session ceiling belongs to a different " +
      "service and the duplicate heading must not make the two interchangeable.",
    gold: [
      {
        file: "docs/long/reference.md",
        startLine: 6,
        endLine: 16,
        anchor: "The gateway retry ceiling is 5 seconds of total backoff.",
        required: true,
      },
    ],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: [],
  },
  {
    id: "nc08-adversarial-readme-crowding",
    fixtureClass: "adversarial-readme",
    query: "connection pooling documentation",
    content: "auto",
    structural: "unindexed",
    expectedKind: "docs",
    rationale:
      "A large, plausible README and three FAQ files all match the terms and none of them states the " +
      "budget. The answer is docs/pooling.md, which sorts after them: a document pool that orders " +
      "candidates by path alone lets the irrelevant files consume the extraction slots.",
    gold: [
      {
        file: "docs/pooling.md",
        startLine: 6,
        endLine: 8,
        anchor: "Each node holds at most 64 pooled connections",
        required: true,
      },
    ],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: ["README.md", "docs/adversarial/faq-a.md", "docs/adversarial/faq-b.md", "docs/adversarial/faq-c.md"],
  },
  {
    id: "nc09-parser-failure-json",
    fixtureClass: "parser-failure",
    query: "brokenRetryLimit setting",
    content: "auto",
    structural: "unindexed",
    expectedKind: "config",
    rationale:
      "config/broken/settings.json is not valid JSON (a trailing comma). The answer is a typed failure " +
      "or exact lines, never a section or property invented for bytes no parser accepted.",
    gold: [],
    expectAbstain: false,
    expectParserFailure: true,
    malformedFile: "config/broken/settings.json",
    decoys: [],
  },
  {
    id: "nc10-parser-failure-yaml",
    fixtureClass: "parser-failure",
    query: "brokenQueueDepth setting",
    content: "auto",
    structural: "unindexed",
    expectedKind: "config",
    rationale:
      "config/broken/queue.yaml has an unterminated quote. Whatever the YAML scanner decides, the " +
      "returned range may only be bytes that exist in the file, and it may not be narrower than the " +
      "whole document, because nothing parsed it into addressable structure.",
    gold: [],
    expectAbstain: false,
    expectParserFailure: true,
    malformedFile: "config/broken/queue.yaml",
    decoys: [],
  },
  {
    id: "nc11-no-match-kubernetes",
    fixtureClass: "no-match",
    query: "kubernetes ingress documentation",
    content: "auto",
    structural: "unindexed",
    expectedKind: "docs",
    rationale:
      "The repository has no Kubernetes or ingress resource. An abstention with the providers' no-match " +
      "state is the correct answer; a near-miss excerpt from an unrelated document is not.",
    gold: [],
    expectAbstain: true,
    expectParserFailure: false,
    decoys: [],
  },
  {
    id: "nc12-multilingual-spanish-question",
    fixtureClass: "multilingual",
    query: "¿cuál es el límite de config/workers.yaml?",
    content: "auto",
    structural: "unindexed",
    expectedKind: "config",
    rationale:
      "A Spanish question that names the configuration file: the path is language-neutral, so the same " +
      "signal an English question would use is available in the prompt.",
    gold: [
      {
        file: "config/workers.yaml",
        startLine: 5,
        endLine: 5,
        anchor: "maxConcurrent: 8",
        required: true,
        keyPath: "workers.limits.maxConcurrent",
      },
    ],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: [],
  },
  {
    id: "nc13-multilingual-spanish-key-path",
    fixtureClass: "multilingual",
    query: "workers.limits.maxConcurrent límite",
    content: "auto",
    structural: "unindexed",
    expectedKind: "config",
    rationale:
      "A Spanish prompt carrying the exact dotted key path. The key path is the most language-neutral " +
      "signal available and it must route to configuration; the fixture records whether it does.",
    gold: [
      {
        file: "config/workers.yaml",
        startLine: 5,
        endLine: 5,
        anchor: "maxConcurrent: 8",
        required: true,
        keyPath: "workers.limits.maxConcurrent",
      },
    ],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: [],
  },
  {
    id: "nc14-multilingual-japanese-path",
    fixtureClass: "multilingual",
    query: "docs/ja/セッション.md",
    content: "auto",
    structural: "unindexed",
    expectedKind: "docs",
    rationale:
      "A non-Latin path: the extension routes to documentation and the path is the whole query, so no " +
      "word segmentation is required to reach the file.",
    gold: [
      {
        file: "docs/ja/セッション.md",
        startLine: 6,
        endLine: 9,
        anchor: "セッションの有効期限は30分です。",
        required: true,
      },
    ],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: [],
  },
  {
    id: "nc15-multilingual-japanese-prose",
    fixtureClass: "multilingual",
    query: "セッションの有効期限は何分ですか",
    content: "auto",
    structural: "unindexed",
    expectedKind: "docs",
    rationale:
      "A space-free Japanese question with no extension, path or key path. The answer exists in " +
      "docs/ja/セッション.md; whether an unsegmented run reaches it is exactly what this query measures.",
    gold: [
      {
        file: "docs/ja/セッション.md",
        startLine: 6,
        endLine: 9,
        anchor: "セッションの有効期限は30分です。",
        required: true,
      },
    ],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: [],
  },
  {
    id: "nc16-multilingual-portuguese-path",
    fixtureClass: "multilingual",
    query: "docs/pt/limites.md",
    content: "auto",
    structural: "unindexed",
    expectedKind: "docs",
    rationale:
      "The Portuguese counterpart of the Japanese path query: same extension signal, different script " +
      "and language, so the routing cannot be a lookup of English words.",
    gold: [
      {
        file: "docs/pt/limites.md",
        startLine: 6,
        endLine: 8,
        anchor: "O limite de resposta é de 4 MiB",
        required: true,
      },
    ],
    expectAbstain: false,
    expectParserFailure: false,
    decoys: [],
  },
];

/** Resolves each gold entry against the committed bytes, so a score cannot drift from the fixture. */
export function resolveGold(evidence: readonly GoldEvidence[]): ResolvedGold[] {
  return evidence.map((entry) => {
    const classified = classifyByPath(entry.file)?.contentKind;
    return {
      ...entry,
      bytes: fixtureRangeBytes(entry.file, entry.startLine, entry.endLine),
      fileKind: classified === "docs" || classified === "config" ? classified : "code",
    };
  });
}

export function resolvedGoldOf(query: NonCodeQuery): ResolvedGold[] {
  return resolveGold(query.gold);
}

/** Stable hash of the corpus, so a report can name the exact evidence it scored against. */
export function goldDigest(): string {
  return createHash("sha256").update(JSON.stringify(QUERIES)).digest("hex");
}

