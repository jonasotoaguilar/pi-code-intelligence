import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { DEFAULT_CONFIG, resolveConfig } from "../../../contracts/config.ts";

/**
 * B04 defaults audit (plan §7): every shipped default, the decision that established it and the
 * rule that keeps it from moving silently.
 *
 * The ledger is the record a reviewer compares against the gates. A default may only change by
 * editing this table in the same commit, so a promotion cannot land as an unremarked literal in
 * `contracts/config.ts`; an `off-until-gate` entry additionally has to be turned into a different
 * status before it may ship `true`, which is the whole point of the audit while B03 has not run.
 *
 * Statuses:
 * - `documented`     a committed contract or ADR fixes this value.
 * - `conservative`   a shipped safety bound. No measurement stands behind it.
 * - `off-until-gate` must stay `false` until the gate named in `evidence` reports.
 * - `alive`          a runtime path reads this key, and this ledger names that reader (`readers`).
 *
 * There is no `inert` status: a key nothing reads is deleted from the contract, not recorded here.
 */

/** A runtime reader of one default: the file, and the text that must still be in it. */
interface DefaultReader {
  readonly path: string;
  readonly symbol: string;
}

interface DefaultEntry {
  readonly value: unknown;
  readonly status: "documented" | "conservative" | "off-until-gate" | "alive";
  readonly evidence: string;
  /** Every reader the evidence claims; the audit fails when one of them disappears. */
  readonly readers?: readonly DefaultReader[];
}

const AUDITED_DEFAULTS: Readonly<Record<string, DefaultEntry>> = {
  schemaVersion: {
    value: 1,
    status: "documented",
    evidence: "config.ts ConfigSchema accepts literal 1 only; TOOL_CONTRACTS §5 baseline",
  },
  "integration.mode": {
    value: "replacement",
    status: "documented",
    evidence:
      "product baseline (unified-search-baseline S4-S5): replacement mode requested by default for the one " +
      "compatible tool, `bash`; the pre-registration gate still declines registration beside Gentle Shell " +
      "quiet tools, and the session then runs augmented with the host's own bash",
  },
  "integration.replaceTools": {
    value: ["read", "edit", "bash"],
    status: "documented",
    evidence:
      "product baseline (unified-search-baseline T6): same-name `read` (batch/selectors, reuse of " +
      "unchanged complete blocks already delivered by search), `edit` (multi-file `files`, explicit " +
      "`replace_all`) and `bash` (per-call `workdir`) are replaced by default; every one delegates to " +
      "the host's own execution unless its added form is used; grep, write, find and ls stay host-owned; " +
      "a declined gate leaves them native as the compatibility fallback",
  },
  "integration.hideTools": {
    value: [],
    status: "documented",
    evidence:
      "context-engine roadmap T7 (S2): same-name grep/find/ls register with exposure hidden only when a " +
      "user/global/session layer lists them under replacement mode and the ADR-0012 gate allows; the shipped " +
      "empty default keeps the native catalog byte-identical, project layers cannot change it, and a name also " +
      "listed in replaceTools is a conflict",
  },
  "providers.structural": {
    value: "cie",
    status: "documented",
    evidence:
      "T22 default switch after CIE reached 41/41 languages by registry (real or delegated AST) with " +
      "per-language parity benchmarks: the first-party CIE provider is the shipped default and the " +
      "only structural provider composed; no fallback provider is injected. A user/global/session " +
      "layer may select `none`; a project layer may only tighten to `none` (or repeat the effective " +
      "value), and an untrusted project layer is ignored entirely",
    readers: [{ path: "lib/pi/index.ts", symbol: "providers.structural" }],
  },
  "providers.textual": {
    value: "ripgrep",
    status: "documented",
    evidence: "plan §12 literal fallback and W01 ripgrep provider",
  },
  "features.augmentation": {
    value: false,
    status: "off-until-gate",
    evidence:
      "E02 (selective annotation of read and Bash search results) is delivered behind this key and is " +
      "now read by the owned `read` and by the Bash result hook, so it is no longer inert. T4 adds the " +
      "same arm's declaration half: one line each for `bash`, `find`, `ls` and `write` through `prepareLoadout` " +
      "(`lib/pi/prompts/descriptions.ts`), 287 bytes across the four descriptions and unmeasured as " +
      "text. It shipped " +
      "`true` only while nothing read it; a default that changes model-facing results may not be " +
      "promoted before B02's interface measurement, and none has run (owner decision: pilot off for now)",
  },
  "features.prefetch": {
    value: false,
    status: "off-until-gate",
    evidence:
      "E03 is delivered behind this key: the prompt hook gathers bounded evidence for the paths and symbols a task " +
      "names, at most once per task, and appends it as a trailing prompt section after the guidance sections. It ships " +
      "off because nothing has measured its cost or its effect on a model's first action (owner decision: pilot off " +
      "for now), and no default reaches the model unmeasured",
  },
  "features.failureRetrieval": {
    value: false,
    status: "off-until-gate",
    evidence:
      "E04 is delivered: the Bash result hook asks this key for a capture the output pipeline parsed as a " +
      "test or compiler report and appends one delimited block naming the exact current source of the new and " +
      "modified failures. It ships off because nothing measured its cost or its effect on a model's next action",
  },
  "features.incrementalResults": {
    value: false,
    status: "alive",
    evidence:
      "O06 is delivered behind this key: `lib/pi/hooks/bash-result.ts` reads it per result and only a " +
      "normalized capture with a recovery reference and this flag on can render as a delta against the " +
      "session's own baseline of the same operation; omission stays disabled (ADR-0010) and the stored " +
      "`rendered` snapshot is always the complete form. It ships off because nothing measured the delta's " +
      "effect on a model's next action",
    readers: [{ path: "lib/pi/hooks/bash-result.ts", symbol: "features.incrementalResults" }],
  },
  "features.explore": {
    value: false,
    status: "off-until-gate",
    evidence:
      "gate arm, default off since b3705c7; promoted only by the stage B live pilot (B03), which has not " +
      "run (owner decision: pilot off for now)",
  },
  "features.search": {
    value: true,
    status: "alive",
    evidence:
      "product baseline (unified-search-baseline S4-S5, L3): the unified `search` tool ships on by default " +
      "behind its own flag, so a user or benchmark layer can pin it off explicitly; project layers may " +
      "only tighten it off. The explicit `features.explore` opt-in is unchanged and stays off",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.search" }],
  },
  "features.searchOperations": {
    value: false,
    status: "alive",
    evidence:
      "Typed search operations (T5 base, roadmap S2-S3): `lib/pi/index.ts` reads it at search registration and passes it as the `searchOperations` dep; while on, `search` publishes the flat `queries` operations surface (exactly one text/glob/directory/symbol item per call in this slice, multiple refused until the T6 batch planner) instead of query-first routing, reusing the shipped authorization/scope/providers and output shapes. It ships off because no arm has measured the typed surface against corrected query-first; with it off the shipped schema, description, routing and results are byte-identical. Tighten-only in project layers (derived from the features schema keys)",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.searchOperations" }],
  },
  "features.structuredToolOutputs": {
    value: false,
    status: "alive",
    evidence:
      "Canonical structured tool outputs (T6c, roadmap S2-S3): `lib/pi/index.ts` reads it live and passes it as the `structuredToolOutputs` dep to the owned `read`/`edit` replacements; while on, those tools declare versioned `ReadStructuredResultSchema`/`EditStructuredResultSchema` output schemas and emit matching `structuredContent` beside the unchanged direct text/details. It ships off because no arm has measured the gate-on surface yet; with it off the shipped schemas, descriptions and payloads are byte-identical. Tighten-only in project layers (derived from the features schema keys)",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.structuredToolOutputs" }],
  },
  "features.recall": {
    value: false,
    status: "off-until-gate",
    evidence: "gate arm, default off since b3705c7; needs B03 evidence before any promotion",
  },
  "features.outputShaping": {
    value: false,
    status: "alive",
    evidence:
      "gate arm, default off since b3705c7; `lib/pi/hooks/bash-result.ts` reads it (349,357,370) to decide " +
      "whether a capture is stored and shaped at all, so this key gates the whole shaping path and not one " +
      "increment of it. Promotion needs B03 evidence",
    readers: [{ path: "lib/pi/hooks/bash-result.ts", symbol: "features.outputShaping" }],
  },
  "features.knowledgeRetrieval": {
    value: false,
    status: "off-until-gate",
    evidence:
      "37afcef, tighten-only. The offline half of B-07 (benchmarks/reports/non-code-retrieval.md) measured " +
      "the pipeline but cannot justify a default; promotion needs the live B03a pilot, which has no budget",
  },
  "features.autoTest": {
    value: false,
    status: "off-until-gate",
    evidence:
      "D1 implementation cycle (feat/auto-test-module): authorized exception to the no-internal-test-executions " +
      "policy, tighten-only for project layers, trusted workspaces only; ships off until T4/T6 measure selection " +
      "recall and loop savings",
  },
  "features.plannerBudgets": {
    value: false,
    status: "alive",
    evidence:
      "Context Engine evolution slice 1: `lib/pi/index.ts` reads it at search/explore registration and passes it to retrieval as the `plannerBudgets` dep; with it on, the `plan.ts` task-kind + role/model profiles narrow budgets inside the shipped hard ceilings and expansion is tier-aware (no AST-unit expansion for textual-partial/unsupported-tier primaries). It ships off because no slice-0 arm has measured the narrowing per task kind and language yet, and with it off the shipped budgets and expansion are byte-identical",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.plannerBudgets" }],
  },
  "features.projectContext": {
    value: false,
    status: "alive",
    evidence:
      "Context Engine evolution slice 2: `lib/pi/index.ts` reads it at prompt-hook registration and per turn; with it on, project rules/docs are discovered language-neutrally (unknown when no manifest is detected) through the existing project provider behind an in-memory fingerprint-keyed session cache and delivered in the stable prompt prefix, with git status/diff/log/blame/co-change and semantic changed-symbol diff (honest textual fallback). It ships off because no slice-0 arm has measured the delivery per language yet, and with it off no discovery or git call runs and the prompt is byte-identical",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.projectContext" }],
  },
  "features.staticAnalysis": {
    value: false,
    status: "alive",
    evidence:
      "Context Engine evolution slice 3: `lib/pi/index.ts` reads it in the bash-result hook features and the structural composition; with it on, captured output / repo-configured commands produce generic normalized diagnostics (static vs executed-test labelled, unavailable/unknown honest) and the claim gate widens to labelled claims with that evidence. It ships off because false-contradiction risk needs measured evidence first, and with it off no capture is parsed for diagnostics and verification is the shipped wrapper exactly",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.staticAnalysis" }],
  },
  "features.memoryContext": {
    value: false,
    status: "alive",
    evidence:
      "Context Engine evolution slice 6: `lib/pi/index.ts` reads it at prompt-hook registration and per turn; with it on, advisory memory is read only through a client the host injects at registration (none shipped, none loaded), secret-redacted and advisory-labelled, and writes stay off at the boundary itself. It ships off because no host client is wired by default, and with it off no client is consulted and the prompt is byte-identical",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.memoryContext" }],
  },
  "features.handoffContext": {
    value: false,
    status: "alive",
    evidence:
      "Context Engine evolution slice 7: `lib/pi/index.ts` reads it at prompt-hook registration and per turn; with it on, a host-supplied handoff bundle keyed by worktree identity + revision (HEAD + dirty fingerprint) is re-verified (identity, revision, per-span content hashes) before delivery, mismatch re-retrieves/rejects, and language/tier labels are preserved, never upgraded. It ships off because the host owns bundle routing, and with it off no bundle is consumed and the prompt is byte-identical",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.handoffContext" }],
  },
  "features.contextReuse": {
    value: false,
    status: "alive",
    evidence:
      "Context Reuse & Sufficiency (ADR-0016): `lib/pi/index.ts` wires the session evidence registry, conservative hash-verified cross-tool reuse and deterministic sufficiency guidance/feedback; off keeps shipped reuse, prompts and result text byte-identical until measured",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.contextReuse" }],
  },
  "features.fieldedLexical": {
    value: false,
    status: "alive",
    evidence:
      "Fielded lexical/comment prototype (ADR-0018): `lib/pi/index.ts` passes the gate to retrieval; in-memory fielded index over names/signatures/paths/comments/docs/code for explanatory queries, no schema bump or model calls; off keeps structural/textual retrieval byte-identical",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.fieldedLexical" }],
  },
  "features.repositoryActivity": {
    value: false,
    status: "alive",
    evidence:
      "Repository Activity (ADR-0019): `lib/pi/index.ts` gates the local commit index, optional structured issue/PR adapter and experimental activity_search/activity_get tools; off performs no activity work, registers no tools and makes no external calls until measured",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.repositoryActivity" }],
  },
  "features.testIntelligence": {
    value: false,
    status: "alive",
    evidence:
      "Test Intelligence (ADR-0020): `lib/pi/index.ts` reads it in the structural composition and its provider seam carries it to retrieval; with it on, shown evidence items get bounded signal-based test-role labels in the provider detail (no execution, no evidence/request change). It ships off because no bench arm has measured the labels yet; off keeps retrieval byte-identical",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.testIntelligence" }],
  },
  "features.verificationContext": {
    value: false,
    status: "alive",
    evidence:
      "Verification Context (ADR-0021): `lib/pi/index.ts` reads it in the bash-result observer dependency; with it on, existing Bash results are normalized into a session-scoped in-memory store (cleared on compact/tree/start/shutdown) without executing, skipping or rewriting anything. It ships off because no arm has measured freshness/coverage claims yet; off records zero entries",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.verificationContext" }],
  },
  "features.semanticIntelligence": {
    value: false,
    status: "alive",
    evidence:
      "Semantic Intelligence (ADR-0022): `lib/pi/index.ts` reads it in the structural composition and its provider seam carries it to retrieval; with it on, shown symbol signatures get bounded syntactic-inferred contract hints in the provider detail (never verified types, no LSP/process/deps). It ships off because no arm has measured the hints yet; off keeps retrieval byte-identical",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.semanticIntelligence" }],
  },
  "features.rewrite": {
    value: true,
    status: "alive",
    evidence:
      "multifile-rewrite T2 and owner decision: the scoped literal multifile rewrite tool ships on by " +
      "default behind its own tighten-only flag; any user, global or trusted project layer may pin it off " +
      "and no untrusted layer may turn it on; host permissions, active-tool membership and canonical " +
      "workspace checks govern use",
    readers: [{ path: "lib/pi/index.ts", symbol: "features.rewrite" }],
  },
  "autotest.trigger": {
    value: "all-edits",
    status: "documented",
    evidence:
      "T12 cost-aware hook policy preserves the current edit+write trigger behavior; non-default trigger policies " +
      "trade cost against coverage and must be benchmarked before adoption",
  },
  "autotest.scope": {
    value: "transitive",
    status: "documented",
    evidence:
      "T12 cost-aware hook policy preserves the current full transitive closure selection; direct/depth1/depth2 " +
      "trade recall for cost and are not defaults until measured",
  },
  "autotest.skipWhenAllRecyclable": {
    value: false,
    status: "documented",
    evidence:
      "T12 default preserves the current recycled-summary/run path; opt-in skips creating a new run/detail/summary " +
      "when every selected test is recyclable and leaves failure/mixed/widened paths unchanged",
  },
  "autotest.maxHookMs": {
    value: 30000,
    status: "conservative",
    evidence:
      "T12 carries the existing 30s internal hook deadline into configuration, bounded to 1..300000 ms and clamped " +
      "at runtime; selection/map budgets remain separate",
  },
  "autotest.noRerunGuidance": {
    value: false,
    status: "off-until-gate",
    evidence:
      "T12 model-facing `do not re-run the same tests` guideline is opt-in and unmeasured; off preserves prompt " +
      "bytes and only emits the fixed-length section when explicitly enabled with autoTest",
  },
  "explore.defaultContent": {
    value: "code",
    status: "documented",
    evidence:
      "the selector value an omitted `content` resolves to; `code` is what the routing did before the " +
      "key existed, so a configuration without it behaves identically. It exists so the live B03a " +
      "pilot can measure the `auto` policy (BENCHMARKS §10.2), which no cell could force otherwise; " +
      "nothing has measured `auto`, so the default stays `code`",
  },
  "output.mode": {
    value: "safe",
    status: "documented",
    evidence:
      "TOOL_CONTRACTS §5 baseline; the aggressive mode is not selectable (EXP04 in plan §9). " +
      "`adaptive` exists but no experiment selected it",
  },
  "output.maxDeltaChain": {
    value: 3,
    status: "conservative",
    evidence:
      "documented bound in TOOL_CONTRACTS §5, reported by doctor, and enforced by delivery: " +
      "`lib/output/incremental.ts` delivers the full form instead of a delta once the chain reaches this " +
      "bound, so it is a periodic full refresh and not a warning (O04/O06 rows in plan §11)",
    readers: [{ path: "lib/output/incremental.ts", symbol: "maxDeltaChain" }],
  },
  "output.retainRaw": {
    value: false,
    status: "documented",
    evidence: "ADR-0006: raw capture retention is off by default; tighten-only in contracts/config.ts",
  },
  "output.retentionDays": {
    value: 7,
    status: "conservative",
    evidence: "ADR-0006 durable-store retention bound; no measurement compares retention periods",
  },
  "output.maxStoreMiB": {
    value: 128,
    status: "conservative",
    evidence: "ADR-0006 bounds the session and durable store; no measurement set the size",
  },
  "prompts.enabled": {
    value: false,
    status: "off-until-gate",
    evidence:
      "TOOL_CONTRACTS §5 baseline; the hook in lib/pi/prompts/ registers only when this is on, P02 has no " +
      "plan §11 evidence row, and B02 (interface microbench) has not run",
  },
  "prompts.globalGuidelines": {
    value: true,
    status: "documented",
    evidence: "TOOL_CONTRACTS §5 baseline; only read while `prompts.enabled` is on",
  },
  "prompts.roleGuidelines": {
    value: true,
    status: "documented",
    evidence: "TOOL_CONTRACTS §5 baseline; only read while `prompts.enabled` is on",
  },
  "roles.default": {
    value: "default",
    status: "documented",
    evidence: "TOOL_CONTRACTS §5 baseline; resolveRole falls back to this configured default, never a guess",
  },
  "roles.routing": {
    value: {},
    status: "documented",
    evidence: "TOOL_CONTRACTS §5 baseline: no routing entry means no role is assigned by name",
  },
  "modelProfiles.default": {
    value: "universal",
    status: "documented",
    evidence: "TOOL_CONTRACTS §5 and lib/policy/models.ts: `universal` adds no model-specific section",
  },
  "modelProfiles.routing": {
    value: {},
    status: "documented",
    evidence: "TOOL_CONTRACTS §5 baseline: mapping is exact, so an empty mapping selects nothing",
  },
  "telemetry.enabled": {
    value: true,
    status: "documented",
    evidence:
      "F05 row in plan §11: local telemetry on, with `includeSource`/`includePrompts` off and a plaintext " +
      "secret screen; with the gate arms off no session store is opened",
  },
  "telemetry.includeSource": {
    value: false,
    status: "documented",
    evidence: "F05 privacy default, tighten-only in contracts/config.ts",
  },
  "telemetry.includePrompts": {
    value: false,
    status: "documented",
    evidence: "F05 privacy default, tighten-only in contracts/config.ts",
  },
};

/** Leaf entries of a config tree: plain objects descend, everything else (arrays, empty maps) is a value. */
function leaves(value: unknown, prefix = ""): Array<[string, unknown]> {
  if (typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length > 0) {
    return Object.entries(value).flatMap(([key, child]) =>
      leaves(child, prefix === "" ? key : `${prefix}.${key}`),
    );
  }
  return [[prefix, value]];
}

describe("shipped defaults (B04 audit)", () => {
  it("pins every default to the gate that established it", () => {
    const shipped = leaves(DEFAULT_CONFIG);

    // A new or removed default cannot land without a ledger entry naming the gate behind it.
    assert.deepEqual(
      Object.keys(AUDITED_DEFAULTS).sort(),
      shipped.map(([path]) => path).sort(),
      "the audit ledger and the shipped default set disagree",
    );

    for (const [path, value] of shipped) {
      const entry = AUDITED_DEFAULTS[path];
      assert.ok(entry !== undefined, `${path} ships without a ledger entry`);
      assert.deepEqual(value, entry.value, `${path} changed without a gate`);
      assert.notEqual(entry.evidence.trim(), "", `${path} must name the gate behind its default`);
      if (entry.status === "off-until-gate") {
        // Either `false` or an empty list: a gated entry ships inactive, never partly on.
        assert.ok(
          entry.value === false || (Array.isArray(entry.value) && entry.value.length === 0),
          `${path} may only ship off until its gate reports`,
        );
      }
    }

    // The gates that have not reported own every flag-shaped default, so nothing is promoted on trust.
    const offUntilGate = Object.entries(AUDITED_DEFAULTS)
      .filter(([, entry]) => entry.status === "off-until-gate")
      .map(([path]) => path);
    assert.deepEqual(offUntilGate.sort(), [
      "autotest.noRerunGuidance",
      "features.augmentation",
      "features.autoTest",
      "features.explore",
      "features.failureRetrieval",
      "features.knowledgeRetrieval",
      "features.prefetch",
      "features.recall",
      "prompts.enabled",
    ]);

    // Resolution must hand back exactly the audited set, so a layer bug cannot ship a different default.
    const resolved = resolveConfig({ projectTrusted: true });
    assert.deepEqual(resolved.config, DEFAULT_CONFIG);
    assert.deepEqual(resolved.diagnostics, []);
    assert.deepEqual(
      leaves(resolved.config),
      shipped,
      "resolveConfig without layers must equal the frozen default configuration",
    );
  });

  it("names the runtime reader of every key it calls alive, and fails when one disappears", () => {
    // A default whose evidence claims a runtime path must say where that path is. The claim is
    // checked against the source, so an artefact that says "no runtime path reads this key" while
    // the code reads it — or a reader that is later deleted — cannot pass the audit.
    const alive = Object.entries(AUDITED_DEFAULTS)
      .filter(([, entry]) => entry.status === "alive")
      .map(([path]) => path);
    assert.deepEqual(alive.sort(), [
      "features.contextReuse",
      "features.fieldedLexical",
      "features.handoffContext",
      "features.incrementalResults",
      "features.memoryContext",
      "features.outputShaping",
      "features.plannerBudgets",
      "features.projectContext",
      "features.repositoryActivity",
      "features.rewrite",
      "features.search",
      "features.searchOperations",
      "features.semanticIntelligence",
      "features.staticAnalysis",
      "features.structuredToolOutputs",
      "features.testIntelligence",
      "features.verificationContext",
    ]);

    for (const path of alive) {
      const readers = AUDITED_DEFAULTS[path]?.readers ?? [];
      assert.ok(readers.length > 0, `${path} claims a runtime path without naming its reader`);
    }

    const claimed = Object.entries(AUDITED_DEFAULTS).flatMap(([path, entry]) =>
      (entry.readers ?? []).map((reader) => ({ defaultPath: path, ...reader })),
    );
    for (const reader of claimed) {
      const source = readFileSync(new URL(`../../../${reader.path}`, import.meta.url), "utf8");
      assert.ok(
        source.includes(reader.symbol),
        `${reader.path} no longer reads ${reader.symbol} that ${reader.defaultPath} claims`,
      );
    }
  });
});
