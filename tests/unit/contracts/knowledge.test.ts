import assert from "node:assert/strict";
import { describe, it } from "node:test";

import Value from "typebox/value";

import {
  CONTENT_KINDS,
  ConfigurationEvidenceSchema,
  ContentKindSchema,
  DocumentSectionEvidenceSchema,
  EvidenceSchema,
  EXTRACTED_UNIT_KINDS,
  EXTRACTION_STATES,
  ExtractedUnitSchema,
  ExtractRequestSchema,
  isEvidence,
  KNOWLEDGE_ROUTING_STEPS,
  KnowledgeCapabilitiesSchema,
  ResourceCandidateSchema,
  ResourceQuerySchema,
  SourceRefSchema,
  STRUCTURED_FORMATS,
} from "../../../contracts/evidence.ts";
import type {
  ExtractedUnit,
  KnowledgeConflict,
  KnowledgeConflictSide,
  KnowledgeCounters,
  KnowledgeRoutingDecision,
  SourceRef,
} from "../../../contracts/evidence.ts";
import type { KnowledgeProvider } from "../../../contracts/ports.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import {
  EXPLORE_CONTENT_VALUES,
  EXPLORE_TOOL_DESCRIPTION,
  EXPLORE_TOOL_DESCRIPTION_WITH_CONTENT,
  ExploreInputSchema,
  ExploreInputWithContentSchema,
  exploreToolSurface,
} from "../../../contracts/tools.ts";

/**
 * E-12 interfaces: the feature-gated `explore.content` selector and the internal knowledge
 * provider contracts. Nothing here retrieves anything; the shapes and their gating rules are
 * the whole subject.
 */

/** Byte-for-byte copy of the shipped input schema: off must not change a byte. */
const SHIPPED_EXPLORE_INPUT_JSON =
  '{"type":"object","required":["query"],"properties":{"query":{"type":"string","minLength":1,"maxLength":500,"description":"Question, symbol, path or literal to find; name the relation or job, e.g. \\"who calls refreshSession\\" or \\"what breaks if I change parseConfig\\"."},"scope":{"type":"string","minLength":1,"maxLength":500,"description":"Workspace-relative file or directory that limits the search, e.g. \\"src\\" or \\"lib/auth\\"; omit for the whole workspace."}},"additionalProperties":false}';

/** Byte-for-byte copy of the shipped description. */
const SHIPPED_EXPLORE_DESCRIPTION =
  'Find code implementations, callers, dependencies, execution flows, and affected files. Returns verified source ranges (path:start-end), call paths, the blast radius of a change, and complete sets of callers, implementations and tests; source snippets appear only when needed. Prefer explore over grep or read when one pattern cannot express the question — who calls X, what breaks if I change X, how a request reaches Y, list every X — or before grepping and reading several files to rebuild the chain. It takes no pattern: pass the question, symbol name or literal in query. Results state coverage and limits; an empty result is not proof of absence.\n\nExample: explore({query:"who calls refreshSession"}) returns\nCaller: src/middleware.ts:3-5 — requireSession → refreshSession';

/** TOOL_CONTRACTS.md §2: the one short sentence added while the selector is enabled. */
const CONTENT_DESCRIPTION_SENTENCE =
  " Documentation and configuration are searched when specified or when they carry relevant constraints; use `content` to restrict the search.";

describe("explore content selector is feature gated", () => {
  it("keeps the published input schema byte-identical while the flag is off", () => {
    assert.equal(JSON.stringify(ExploreInputSchema), SHIPPED_EXPLORE_INPUT_JSON);
    assert.equal(JSON.stringify(exploreToolSurface(false).parameters), SHIPPED_EXPLORE_INPUT_JSON);
    assert.equal(
      Value.Check(ExploreInputSchema, { query: "refreshSession", content: "docs" }),
      false,
      "the selector does not exist while the flag is off",
    );
  });

  it("keeps the published description byte-identical while the flag is off", () => {
    assert.equal(EXPLORE_TOOL_DESCRIPTION, SHIPPED_EXPLORE_DESCRIPTION);
    assert.equal(exploreToolSurface(false).description, SHIPPED_EXPLORE_DESCRIPTION);
    assert.equal(exploreToolSurface(false).description.includes("Documentation and configuration"), false);
  });

  it("states when to prefer explore over the text tools", () => {
    const description = EXPLORE_TOOL_DESCRIPTION;
    for (const tool of ["grep", "read"]) {
      assert.equal(description.includes(tool), true, `the description names ${tool}, so the model can contrast`);
    }
    assert.match(
      description,
      /Prefer explore over grep or read/,
      "the description states the trade, not just the capability",
    );
    assert.equal(
      exploreToolSurface(true).description.startsWith(description),
      true,
      "the gated surface keeps the same trigger story",
    );
  });

  it("declares the documented selector values only when the flag is on", () => {
    assert.deepEqual([...EXPLORE_CONTENT_VALUES], ["auto", "code", "docs", "config", "all"]);
    const surface = exploreToolSurface(true);
    assert.match(JSON.stringify(surface.parameters), /"content"/);
    for (const content of EXPLORE_CONTENT_VALUES) {
      assert.equal(
        Value.Check(ExploreInputWithContentSchema, { query: "retry limits", content }),
        true,
        content,
      );
    }
    assert.equal(Value.Check(ExploreInputWithContentSchema, { query: "retry limits" }), true);
    assert.equal(
      Value.Check(ExploreInputWithContentSchema, { query: "retry limits", content: "prose" }),
      false,
      "an unknown selector value is rejected by validation, not coerced",
    );
    assert.equal(
      Value.Check(ExploreInputWithContentSchema, { query: "x", depth: 3 }),
      false,
      "the selector adds no other public knob",
    );
  });

  it("adds exactly the documented sentence to the description while the flag is on", () => {
    assert.equal(EXPLORE_TOOL_DESCRIPTION_WITH_CONTENT, SHIPPED_EXPLORE_DESCRIPTION + CONTENT_DESCRIPTION_SENTENCE);
    assert.equal(exploreToolSurface(true).description, SHIPPED_EXPLORE_DESCRIPTION + CONTENT_DESCRIPTION_SENTENCE);
  });
});

describe("knowledge content kinds, units and ranges", () => {
  it("names the documented content kinds and extraction states", () => {
    assert.deepEqual([...CONTENT_KINDS], ["code", "docs", "config", "unknown", "mixed"]);
    assert.deepEqual([...EXTRACTED_UNIT_KINDS], ["section", "property", "text"]);
    assert.deepEqual([...EXTRACTION_STATES], ["structured", "line-fallback", "unsupported"]);
    assert.deepEqual([...STRUCTURED_FORMATS], ["markdown", "json", "yaml", "toml"]);
    assert.equal(Value.Check(ContentKindSchema, "docs"), true);
    assert.equal(Value.Check(ContentKindSchema, "documentation"), false);
  });

  it("accepts a structured section unit and a structured property unit", () => {
    const section: ExtractedUnit = {
      kind: "section",
      headingAncestry: ["3. Runtime component model", "Provider boundaries"],
      extraction: "structured",
      parser: "markdown-headings/1",
      truncated: false,
    };
    assert.equal(Value.Check(ExtractedUnitSchema, section), true);
    assert.deepEqual(section.headingAncestry, ["3. Runtime component model", "Provider boundaries"]);

    const property: ExtractedUnit = {
      kind: "property",
      propertyPath: "/scripts/test",
      extraction: "structured",
      parser: "json-pointer/1",
      truncated: false,
    };
    assert.equal(Value.Check(ExtractedUnitSchema, property), true);
    assert.equal(property.propertyPath, "/scripts/test");
  });

  it("keeps the degraded and unsupported extraction states reportable", () => {
    const fallback: ExtractedUnit = {
      kind: "text",
      extraction: "line-fallback",
      parser: "exact-lines/1",
      truncated: false,
    };
    const unsupported: ExtractedUnit = {
      kind: "text",
      extraction: "unsupported",
      parser: "yaml-scan/1",
      truncated: true,
    };
    assert.equal(Value.Check(ExtractedUnitSchema, fallback), true);
    assert.equal(Value.Check(ExtractedUnitSchema, unsupported), true);
    assert.equal(Value.Check(ExtractedUnitSchema, { ...fallback, extraction: "guessed" }), false);
    assert.equal(Value.Check(ExtractedUnitSchema, { ...fallback, extra: true }), false);
  });

  it("extends a source ref with the kind and unit without invalidating existing refs", () => {
    const codeRef: SourceRef = {
      workspaceId: "ws-knowledge",
      relativePath: "src/index.ts",
      contentHash: "hash-index",
      startLine: 3,
      endLine: 5,
    };
    assert.equal(Value.Check(SourceRefSchema, codeRef), true, "absent contentKind means code");

    const documentRef: SourceRef = {
      ...codeRef,
      relativePath: "docs/ARCHITECTURE.md",
      contentKind: "docs",
      unit: {
        kind: "section",
        headingAncestry: ["3. Runtime component model"],
        extraction: "structured",
        parser: "markdown-headings/1",
        truncated: false,
      },
    };
    assert.equal(Value.Check(SourceRefSchema, documentRef), true);
    assert.equal(Value.Check(SourceRefSchema, { ...documentRef, contentKind: "prose" }), false);
    assert.equal(
      Value.Check(SourceRefSchema, { ...documentRef, unit: { ...documentRef.unit, extraction: "guessed" } }),
      false,
    );
  });
});

describe("knowledge evidence kinds", () => {
  const documentRef: SourceRef = {
    workspaceId: "ws-knowledge",
    relativePath: "docs/ARCHITECTURE.md",
    contentHash: "hash-docs",
    startLine: 120,
    endLine: 128,
    contentKind: "docs",
    unit: {
      kind: "section",
      headingAncestry: ["3. Runtime component model"],
      extraction: "structured",
      parser: "markdown-headings/1",
      truncated: false,
    },
  };
  const codeRef: SourceRef = {
    workspaceId: "ws-knowledge",
    relativePath: "src/index.ts",
    contentHash: "hash-index",
    startLine: 3,
    endLine: 5,
  };
  const base = {
    id: "ev-1",
    provenance: { provider: "knowledge", operation: "extract", revision: "1" },
    confidence: "verified" as const,
    freshness: "current" as const,
  };

  it("accepts a verified document section with its exact bytes", () => {
    const evidence = {
      ...base,
      kind: "document-section" as const,
      refs: [documentRef],
      text: "## Provider boundaries\n\nEvery provider reports an outcome.\n",
    };
    assert.equal(Value.Check(DocumentSectionEvidenceSchema, evidence), true);
    assert.equal(isEvidence(evidence), true);
    assert.equal(
      isEvidence({ ...evidence, text: undefined }),
      false,
      "a section without verified bytes is a location, not a quote",
    );
  });

  it("accepts a verified configuration span with its exact bytes", () => {
    const evidence = {
      ...base,
      id: "ev-2",
      kind: "configuration" as const,
      refs: [
        {
          ...codeRef,
          relativePath: "package.json",
          contentKind: "config" as const,
          unit: {
            kind: "property" as const,
            propertyPath: "/scripts/test",
            extraction: "structured" as const,
            parser: "json-pointer/1",
            truncated: false,
          },
        },
      ],
      text: '"test": "node --test \'tests/unit/**/*.test.ts\'"',
    };
    assert.equal(Value.Check(ConfigurationEvidenceSchema, evidence), true);
    assert.equal(Value.Check(EvidenceSchema, evidence), true);
    assert.equal(isEvidence(evidence), true);
  });
});

describe("knowledge provider port", () => {
  const capabilities = {
    kinds: ["docs", "config"] as const,
    structuredFormats: ["markdown", "json"] as const,
    lineFallback: true,
    cancellation: true,
    index: false,
  };

  it("describes what the provider can do here, including what it cannot", () => {
    assert.equal(Value.Check(KnowledgeCapabilitiesSchema, capabilities), true);
    assert.equal(Value.Check(KnowledgeCapabilitiesSchema, { ...capabilities, index: "no" }), false);
    assert.equal(Value.Check(KnowledgeCapabilitiesSchema, { ...capabilities, extra: true }), false);
    assert.equal(Value.Check(KnowledgeCapabilitiesSchema, { ...capabilities, structuredFormats: ["mdx"] }), false);
  });

  it("takes bounded resource queries and returns candidate locations without bodies", () => {
    const query = { terms: ["provider boundaries"], kinds: ["docs" as const] };
    assert.equal(Value.Check(ResourceQuerySchema, query), true);
    assert.equal(Value.Check(ResourceQuerySchema, { terms: ["x"], kinds: [] }), true);
    assert.equal(Value.Check(ResourceQuerySchema, { terms: ["x"], kinds: ["documentation"] }), false);

    const candidate = {
      relativePath: "docs/ARCHITECTURE.md",
      contentKind: "docs" as const,
      sizeBytes: 0,
      discoveredBy: "ripgrep" as const,
    };
    assert.equal(Value.Check(ResourceCandidateSchema, candidate), true);
    assert.equal(Value.Check(ResourceCandidateSchema, { ...candidate, discoveredBy: "model" }), false);
    assert.equal("text" in candidate, false, "discovery returns locations, not bodies");
  });

  it("addresses one unit per extract request and reports a cut instead of hiding it", () => {
    const request = {
      relativePath: "package.json",
      expectedContentHash: "hash-package",
      selector: { propertyPath: "/scripts/test" },
      maxLines: 40,
    };
    assert.equal(Value.Check(ExtractRequestSchema, request), true);
    assert.equal(Value.Check(ExtractRequestSchema, { relativePath: "docs/ARCHITECTURE.md" }), true);
    assert.equal(
      Value.Check(ExtractRequestSchema, { relativePath: "docs/ARCHITECTURE.md", selector: { heading: "x" } }),
      false,
    );
  });

  it("is a narrow port that reports empty and unsupported instead of inventing evidence", async () => {
    const ctx: RequestContext = {
      workspace: { id: "ws-knowledge", root: "/workspace" },
      sessionId: "session-knowledge",
      branchId: "main",
      callId: "call-knowledge",
      role: "worker",
      modelProfile: "universal",
      authorizedScope: { readRoots: ["/workspace"], allowedTools: ["explore"], policyVersion: "1" },
      deadlineMs: 1,
      signal: new AbortController().signal,
    };
    const provider: KnowledgeProvider = {
      capabilities: () => ({
        kinds: [...capabilities.kinds],
        structuredFormats: [...capabilities.structuredFormats],
        lineFallback: capabilities.lineFallback,
        cancellation: capabilities.cancellation,
        index: capabilities.index,
      }),
      discover: async () => ({
        status: "no-matches",
        value: { items: [], completeness: "unknown", unresolved: [], limits: [] },
      }),
      extract: async () => ({
        status: "unsupported",
        capability: "extract:markdown",
        detail: "no verified-range parser is registered",
      }),
      close: async () => {},
    };
    assert.deepEqual(provider.capabilities().kinds, ["docs", "config"]);
    assert.equal(provider.capabilities().index, false);
    assert.equal((await provider.discover(ctx, { terms: ["provider boundaries"], kinds: ["docs"] })).status, "no-matches");
    assert.equal((await provider.extract(ctx, { relativePath: "docs/ARCHITECTURE.md" })).status, "unsupported");
    await provider.close();
  });
});

describe("knowledge routing, conflicts and counters", () => {
  const codeRef: SourceRef = {
    workspaceId: "ws-knowledge",
    relativePath: "src/session.ts",
    contentHash: "hash-session",
    startLine: 42,
    endLine: 68,
  };
  const documentRef: SourceRef = {
    workspaceId: "ws-knowledge",
    relativePath: "docs/SESSION.md",
    contentHash: "hash-doc",
    startLine: 10,
    endLine: 22,
    contentKind: "docs",
    unit: {
      kind: "section",
      headingAncestry: ["Session"],
      extraction: "structured",
      parser: "markdown-headings/1",
      truncated: false,
    },
  };

  it("records the four ordered routing steps", () => {
    assert.deepEqual(
      [...KNOWLEDGE_ROUTING_STEPS],
      ["explicit-selection", "deterministic-analysis", "evidence-based-selection", "adaptive-expansion"],
    );
  });

  it("records which step decided, why, and any ambiguity instead of a single speculative mode", () => {
    const decision: KnowledgeRoutingDecision = {
      kinds: ["docs", "config"],
      step: "evidence-based-selection",
      reason: "preliminary search found a document naming the queried identifier",
      ambiguous: true,
      signals: ["docs/SESSION.md", "workers.permissions"],
    };
    assert.deepEqual(decision.kinds, ["docs", "config"]);
    assert.equal(decision.step, "evidence-based-selection");
    assert.equal(decision.ambiguous, true);
    assert.deepEqual(decision.signals, ["docs/SESSION.md", "workers.permissions"]);
  });

  it("reports a documented-versus-code disagreement with both sides and no winner", () => {
    const documented: KnowledgeConflictSide = { ref: documentRef, text: "Retries default to 3." };
    const conflict: KnowledgeConflict = {
      documentedKind: "docs",
      documented,
      code: { ref: codeRef, text: "const retries = 5;" },
      detail: "the documented default differs from the code",
    };
    assert.equal(Value.Check(SourceRefSchema, conflict.documented.ref), true);
    assert.equal(Value.Check(SourceRefSchema, conflict.code.ref), true);
    assert.equal(conflict.documented.text, "Retries default to 3.");
    assert.notEqual(conflict.documented.ref.relativePath, conflict.code.ref.relativePath);
    assert.equal("winner" in conflict, false);
    assert.equal("resolved" in conflict, false);
  });

  it("counts what happened without storing text", () => {
    const counters: KnowledgeCounters = {
      candidateResources: 3,
      structuredUnits: 2,
      lineFallbackUnits: 1,
      unsupportedUnits: 0,
      conflicts: 1,
      skippedExpansions: 0,
    };
    assert.deepEqual(counters, {
      candidateResources: 3,
      structuredUnits: 2,
      lineFallbackUnits: 1,
      unsupportedUnits: 0,
      conflicts: 1,
      skippedExpansions: 0,
    });
    assert.equal(Object.values(counters).every((value) => typeof value === "number"), true);
  });
});
