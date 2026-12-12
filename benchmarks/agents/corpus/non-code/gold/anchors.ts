/**
 * Anchors binding each reference answer to the fixture bytes it claims.
 *
 * A probe and its gold can agree with each other while both are wrong; this table is the authority
 * that catches it. Every `text` below must appear verbatim in its file inside
 * `benchmarks/fixtures/non-code-repo`, every anchor file of a document must be named by that task's
 * gold `documents`, and every anchor of a setting must carry the key path the gold names.
 *
 * Only the tests read this file.
 */

export interface DocumentAnchor {
  readonly file: string;
  /** Bytes the fixture must contain for the gold answer to be true. */
  readonly text: string;
}

export interface SettingAnchor extends DocumentAnchor {
  /** The configuration key path the gold answer names. */
  readonly keyPath: string;
}

export interface TaskAnchors {
  readonly documents: readonly DocumentAnchor[];
  readonly settings: readonly SettingAnchor[];
}

export const NON_CODE_ANCHORS: Readonly<Record<string, TaskAnchors>> = {
  "nc-docs-grace-window": {
    documents: [{ file: "docs/quickstart.md", text: "grace window of 45 seconds" }],
    settings: [],
  },
  "nc-docs-gateway-retry-ceiling": {
    documents: [
      { file: "docs/long/reference.md", text: "The gateway retry ceiling is 5 seconds of total backoff." },
      { file: "docs/long/reference.md", text: "| connect | 100 ms |" },
      { file: "docs/long/reference.md", text: "| response | 4 s |" },
    ],
    settings: [],
  },
  "nc-config-worker-concurrency": {
    documents: [],
    settings: [
      { file: "config/workers.yaml", text: "maxConcurrent: 8", keyPath: "workers.limits.maxConcurrent" },
    ],
  },
  "nc-config-parse-max-bytes": {
    documents: [],
    settings: [{ file: "config/pipeline.toml", text: "maxBytes = 1048576", keyPath: "stages.parse.maxBytes" }],
  },
  "nc-mixed-backoff-ceiling": {
    documents: [{ file: "docs/long/reference.md", text: "The gateway retry ceiling is 5 seconds of total backoff." }],
    settings: [
      { file: "config/gateway.json", text: '"backoffCeilingMs": 5000', keyPath: "/gateway/backoffCeilingMs" },
    ],
  },
  "nc-mixed-queue-depth": {
    documents: [
      { file: "docs/long/reference.md", text: "| depth | 32 |" },
      { file: "docs/long/reference.md", text: "| wait | 250 ms |" },
    ],
    settings: [{ file: "config/workers.yaml", text: "depth: 32", keyPath: "workers.queue.depth" }],
  },
  "nc-conflict-retry-attempts": {
    documents: [{ file: "docs/retry-policy.md", text: "with a total of three attempts" }],
    settings: [{ file: "config/gateway.json", text: '"maxAttempts": 3', keyPath: "/gateway/maxAttempts" }],
  },
  "nc-conflict-drain-bound": {
    documents: [{ file: "docs/draining.md", text: "The drain bound is 5 seconds." }],
    settings: [{ file: "config/draining.yaml", text: "boundMs: 2000", keyPath: "draining.boundMs" }],
  },
  "nc-multilingual-response-limit": {
    documents: [
      { file: "docs/limits.md", text: "The response size limit is 4 MiB" },
      { file: "docs/es/limites.md", text: "El límite de respuesta es de 4 MiB" },
      { file: "docs/pt/limites.md", text: "O limite de resposta é de 4 MiB" },
    ],
    settings: [],
  },
  "nc-multilingual-session-ttl": {
    documents: [{ file: "docs/ja/セッション.md", text: "セッションの有効期限は30分です。" }],
    settings: [
      { file: "config/gateway.json", text: '"ttlMinutes": 30', keyPath: "/session/ttlMinutes" },
    ],
  },
};

/** Anchor on the implementation tasks' reference patches: the code the answer must produce. */
export const NON_CODE_PATCH_ANCHORS: Readonly<Record<string, readonly string[]>> = {
  "nc-code-drain-bound": ["export function drainBound(config: DrainConfig): number {", "Math.min(config.drainTimeoutMs, 10_000)"],
  "nc-code-refresh-extension": ["Date.now() + 120_000"],
};
