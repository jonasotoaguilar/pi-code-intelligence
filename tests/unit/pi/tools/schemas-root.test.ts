/**
 * T34/L46: no tool this package registers may compose anything at the root of its input schema.
 *
 * Anthropic rejects `oneOf`/`allOf`/`anyOf` at the top of a tool `input_schema` with HTTP 400, the
 * OpenAI Responses API rejects `oneOf`/`anyOf`/`allOf`/`enum`/`not` at the root of a function's
 * `parameters`, and Gemini's function declaration is an OpenAPI 3.0 subset that rejects `oneOf`. A
 * rejected schema fails every request that carries it, so with this package loaded one root union
 * would break the whole session on those providers — and no test caught it, because the compat
 * provider is a fixture that does not validate schemas.
 *
 * The rule is asserted on the schema each factory registers, built exactly as the composition builds
 * it: the root is a plain object with `properties` and none of the six keywords the providers refuse
 * there. Nested subschema keywords are untouched — a union inside a property is what every provider
 * accepts, and this test does not forbid it.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";

import { createEditReplacementTool } from "../../../../lib/pi/tools/edit.ts";
import { createExploreTool } from "../../../../lib/pi/tools/explore.ts";
import { createGrepReplacementTool } from "../../../../lib/pi/tools/grep.ts";
import { createReadReplacementTool } from "../../../../lib/pi/tools/read.ts";
import { createRecallTool } from "../../../../lib/pi/tools/recall.ts";
import { createRewriteTool } from "../../../../lib/pi/tools/rewrite-tool.ts";
import { createSearchTool } from "../../../../lib/pi/tools/search.ts";
import { createTestEvidenceTool } from "../../../../lib/pi/tools/test-evidence.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";

/** The keywords Anthropic, OpenAI and Gemini reject at the root of a tool's parameters. */
const ROOT_KEYWORDS = ["oneOf", "anyOf", "allOf", "not", "enum"] as const;

/** One registered tool's name and input schema, as the host receives it. */
interface RegisteredSchema {
  readonly name: string;
  readonly parameters: Record<string, unknown>;
}

/** A workspace that never resolves: no factory reads one while it is being built. */
async function unresolvedWorkspace(cwd: string): Promise<WorkspaceResolution> {
  return { status: "unresolved", reason: "cwd-unresolvable", detail: `${cwd} is not a workspace` };
}

function schemaOf(definition: { readonly name: string; readonly parameters?: unknown }): RegisteredSchema {
  const parameters = definition.parameters;
  assert.equal(typeof parameters, "object", `${definition.name} declares no input schema`);
  assert.notEqual(parameters, null, `${definition.name} declares no input schema`);
  return { name: definition.name, parameters: parameters as Record<string, unknown> };
}

/**
 * Every tool definition factory under `lib/pi/tools` that produces a registered input schema. The
 * registrations live in `lib/pi/index.ts`; these are the factories it calls, so a factory added
 * there without an entry here is a tool this test does not yet cover.
 */
function registeredSchemas(): RegisteredSchema[] {
  return [
    schemaOf(createReadReplacementTool({ resolveWorkspace: unresolvedWorkspace })),
    schemaOf(createGrepReplacementTool({ resolveWorkspace: unresolvedWorkspace })),
    schemaOf(createEditReplacementTool()),
    // `bash` is registered with the host's own schema, spread from its definition, so the host's
    // factory is what declares the parameters it ships.
    schemaOf(createBashToolDefinition(process.cwd())),
    // Both published `explore` surfaces, because the flag decides which one is registered.
    schemaOf(createExploreTool({ resolveWorkspace: unresolvedWorkspace })),
    schemaOf(createExploreTool({ resolveWorkspace: unresolvedWorkspace, knowledgeRetrieval: true })),
    schemaOf(createRecallTool({ recallService: () => undefined })),
    schemaOf(createTestEvidenceTool({ enabled: () => false, store: () => undefined, workspaceId: () => undefined })),
    schemaOf(createRewriteTool({ activeWorkspace: async () => undefined }).definition),
    // Both `search` surfaces: query-first (gate off) and typed operations (gate on).
    schemaOf(createSearchTool({ resolveWorkspace: unresolvedWorkspace })),
    schemaOf(createSearchTool({ resolveWorkspace: unresolvedWorkspace, searchOperations: true })),
  ];
}

/**
 * Every key path in a value whose own key starts with `~`. TypeBox 1.x keeps its builder state under
 * `~kind`, `~unsafe` and `~optional`, and hides those keys from `JSON.stringify` by defining them
 * non-enumerable — so a serialised schema is clean. A key that does serialise is a builder marker
 * that reached the payload, which no provider understands.
 */
function tildePaths(value: unknown, at = "$"): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => tildePaths(item, `${at}[${String(index)}]`));
  }
  if (typeof value !== "object" || value === null) {
    return [];
  }
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => [
    ...(key.startsWith("~") ? [`${at}.${key}`] : []),
    ...tildePaths(child, `${at}.${key}`),
  ]);
}

describe("search outputSchema roots stay flat strict objects (T6b)", () => {
  test("gate-off ExploreResult and gate-on canonical operations schemas have no root union", () => {
    const off = createSearchTool({ resolveWorkspace: unresolvedWorkspace }) as unknown as { outputSchema?: unknown };
    const on = createSearchTool({ resolveWorkspace: unresolvedWorkspace, searchOperations: true }) as unknown as { outputSchema?: unknown };
    for (const [name, schema] of [["gate-off", off.outputSchema], ["gate-on", on.outputSchema]] as const) {
      const root = schema as Record<string, unknown>;
      assert.equal(root["type"], "object", `${name} output root type`);
      assert.equal(root["additionalProperties"], false, `${name} output root strict`);
      for (const kw of ROOT_KEYWORDS) assert.equal(kw in root, false, `${name} output root ${kw}`);
      assert.deepEqual(tildePaths(JSON.parse(JSON.stringify(root))), [], `${name} output serialised keys`);
    }
    const onProps = (on.outputSchema as Record<string, unknown>)["properties"] as Record<string, unknown>;
    assert.deepEqual(Object.keys(onProps).sort(), ["blocks", "coverage", "message", "outcome", "queries", "schemaVersion", "scope"]);
    const offProps = (off.outputSchema as Record<string, unknown>)["properties"] as Record<string, unknown>;
    assert.deepEqual(Object.keys(offProps).sort(), ["coverage", "groups", "intent", "message", "outcome", "query", "scope"]);
  });
});

describe("every registered tool input schema is a plain object at its root", () => {
  const schemas = registeredSchemas();

  test("the walk covers every registered tool", () => {
    const names = schemas.map((schema) => schema.name).sort();
    for (const name of ["bash", "edit", "explore", "grep", "read", "recall", "rewrite", "test_evidence"]) {
      assert.ok(names.includes(name), `${name} is registered by this package and must be walked`);
    }
  });

  test("edit: the root carries only path and edits, both required, with flat items", () => {
    const edit = schemas.find((s2) => s2.name === "edit");
    assert.ok(edit !== undefined, "edit schema is walked");
    assert.deepEqual(Object.keys((edit.parameters["properties"] as object) ?? {}).sort(), ["edits", "path"]);
    assert.deepEqual([...((edit.parameters["required"] as string[]) ?? [])].sort(), ["edits", "path"]);
    const properties = edit.parameters["properties"] as Record<string, unknown>;
    const editsProp = properties["edits"] as Record<string, unknown>;
    assert.equal(editsProp["minItems"], 1, "edits is non-empty at the schema");
    const items = editsProp["items"] as Record<string, unknown>;
    assert.equal(items["type"], "object", "items are one flat object, not a union");
    for (const kw of ROOT_KEYWORDS) assert.equal(kw in items, false, `item ${kw} is not composed`);
    assert.deepEqual(
      Object.keys((items["properties"] as object) ?? {}).sort(),
      ["content", "newText", "oldText", "part", "range", "replace_all", "symbol"],
    );
  });

  for (const { name, parameters } of schemas) {
    test(`${name}: the root is an object with properties and no composed form`, () => {
      assert.equal(parameters["type"], "object", `${name}: a root without type "object" is refused`);
      const properties = parameters["properties"];
      assert.equal(typeof properties, "object", `${name}: the root must declare properties`);
      assert.notEqual(properties, null, `${name}: the root must declare properties`);
      assert.equal(Array.isArray(properties), false, `${name}: properties must be a schema map`);
      assert.ok(Object.keys(properties as Record<string, unknown>).length > 0, `${name}: declares no property`);
      for (const keyword of ROOT_KEYWORDS) {
        assert.equal(
          Object.hasOwn(parameters, keyword),
          false,
          `${name}: root ${keyword} is rejected by Anthropic, OpenAI and Gemini, and fails the whole ` +
            "session on those providers",
        );
      }
      // T34/L57: the builder's optional marker must not reach a provider payload. This is the
      // verifier's assertion, plus a stricter walk that catches the same marker under any key.
      assert.equal(
        JSON.stringify(parameters).includes('"~optional":'),
        false,
        `${name}: TypeBox's optional marker must not reach provider payloads`,
      );
      assert.deepEqual(
        tildePaths(JSON.parse(JSON.stringify(parameters))),
        [],
        `${name}: no serialised key may start with \`~\`; the host's own schemas carry none`,
      );
    });
  }
});
