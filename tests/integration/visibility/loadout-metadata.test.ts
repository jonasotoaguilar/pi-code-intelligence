/**
 * SPIKE-05b question (4): is there a seam that adds a parameter to a native tool without
 * re-registering it?
 *
 * `prepareLoadout` is the only extension surface that reaches another tool's model-facing
 * declaration, so this probe drives one real `pi --mode rpc` host per case and reads the tool
 * declarations the transport receives. A neighbor extension owns a tool of its own (never a native
 * name) and uses that tool's hook to address `read`.
 *
 * Facts asserted here are observed host behavior; `docs/adrs/0012-same-name-replacement.md`
 * records them with the Pi 1.8.0 source lines behind them.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, test } from "node:test";

import Type from "typebox";

import { META_DESCRIPTION_ENV, META_HIDE_ENV, META_TOOL_NAME } from "./loadout-neighbor.ts";
import {
  findHost,
  LOADOUT_NEIGHBOR_EXTENSION,
  makeScratch,
  providerRequests,
  requestAt,
  SKIP_HOST,
  startHost,
  type DeclaredTool,
  type HostBinary,
  type HostSession,
  type Scratch,
} from "./support.ts";

const READ_ALPHA = { calls: [{ tool: "read", args: { path: "alpha.txt" }, callId: "call-alpha" }] };
/** The description this suite gives `read` through the neighbor's `prepareLoadout`. */
const REWRITTEN_DESCRIPTION = "READ_DESCRIPTION_REWRITTEN: also accepts section=<heading>";

let host: HostBinary | undefined;
const scratches: Scratch[] = [];

before(() => {
  host = findHost();
});

after(() => {
  for (const scratch of scratches) scratch.dispose();
});

interface CaseInput {
  readonly plan: Parameters<typeof startHost>[0]["plan"];
  readonly neighbors?: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly tools?: string;
}

async function open(input: CaseInput): Promise<HostSession> {
  if (host === undefined) {
    throw new Error("host case started without a host");
  }
  const scratch = makeScratch("pi-loadout-");
  scratches.push(scratch);
  return await startHost({
    host,
    scratch,
    plan: input.plan,
    ...(input.neighbors === undefined ? {} : { neighbors: input.neighbors }),
    ...(input.env === undefined ? {} : { env: input.env }),
    ...(input.tools === undefined ? {} : { tools: input.tools }),
    files: { "alpha.txt": "ALPHA_MARKER\n" },
  });
}

function declared(request: { declaredTools?: readonly DeclaredTool[] } | undefined, name: string) {
  return request?.declaredTools?.find((tool) => tool.name === name);
}

describe("(4) prepareLoadout as a metadata seam", () => {
  test("a hook on a tool of its own rewrites read's description and cannot change its parameters", async (t) => {
    if (host === undefined) {
      t.skip(SKIP_HOST);
      return;
    }

    const control = await open({ plan: { responses: [READ_ALPHA, { text: "done" }] }, tools: "read" });
    try {
      await control.prompt("control");
    } finally {
      await control.close();
    }
    const native = declared(requestAt(control.observations(), 1), "read");
    assert.ok(native, "the control request declares read");
    assert.notEqual(native.description, REWRITTEN_DESCRIPTION, "the control does not carry the rewritten description");
    assert.deepEqual(native.parameterKeys, ["limit", "offset", "path"]);

    const addressed = await open({
      plan: { responses: [READ_ALPHA, { text: "done" }] },
      neighbors: [LOADOUT_NEIGHBOR_EXTENSION],
      tools: `read,${META_TOOL_NAME}`,
      env: { [META_DESCRIPTION_ENV]: REWRITTEN_DESCRIPTION },
    });
    try {
      await addressed.prompt("addressed");
    } finally {
      await addressed.close();
    }
    const records = addressed.observations();
    const requests = providerRequests(records);
    assert.ok(requests.length >= 2, "the run reached the model at least twice");
    const patched = declared(requestAt(records, 1), "read");
    assert.ok(patched, "read is still declared");
    assert.equal(patched.description, REWRITTEN_DESCRIPTION, "prepareLoadout reached a tool the hook does not own");
    // The hook returned a `parameters` change for read; the host reads only descriptions and
    // hiddenDeclarations, so the declaration keeps the host's own schema.
    assert.deepEqual(patched.parameterKeys, ["limit", "offset", "path"], "the schema cannot be extended by a hook");
    assert.deepEqual(declared(requestAt(records, 1), META_TOOL_NAME)?.parameterKeys, [], "the owning tool is declared too");

    // The addressed call still executes the host's own read.
    const result = records.find((record) => record.event === "tool_result" && record.toolCallId === "call-alpha");
    assert.equal(result?.toolName, "read");
    assert.match(result?.text ?? "", /ALPHA_MARKER/);
  });

  // T3 baseline extension: the recorder measures serialized sizes/digests of what the
  // request actually carried, without copying raw schemas/prompts into the record.
  // `parametersBytes`/`parametersHash` come from the captured declaration object itself;
  // `outputSchema*` stay absent (never 0) when the captured declaration does not carry the
  // field — on a real captured request the host's declaration projection has no outputSchema,
  // so absence here is the measured fact, and presence would be recorded the same way.
  // `systemPromptBytes` is the full leading prompt's UTF-8 length (the recorded text stays
  // truncated as before); `payloadBytes` is the size of the mock-capture payload object the
  // recorder saw — a faux-provider capture, never a real provider's wire bytes.
  test("serialized tool metadata: recorder captures parameter bytes/hash, prompt and payload sizes, absent outputSchema", async (t) => {
    if (host === undefined) {
      t.skip(SKIP_HOST);
      return;
    }
    const session = await open({
      plan: { responses: [READ_ALPHA, { text: "done" }] },
      neighbors: [LOADOUT_NEIGHBOR_EXTENSION],
      tools: `read,${META_TOOL_NAME}`,
    });
    try {
      await session.prompt("serialized metadata");
    } finally {
      await session.close();
    }
    const records = session.observations();
    const request = requestAt(records, 1);
    const read = declared(request, "read");
    assert.ok(read, "read is declared");
    assert.equal(typeof read.parametersBytes, "number", "captured read parameters are measured");
    assert.ok((read.parametersBytes ?? 0) > 0);
    assert.match(read.parametersHash ?? "", /^[0-9a-f]{64}$/, "parameters digest is the recorder's sha256 hex");
    assert.equal(read.outputSchemaBytes, undefined, "outputSchema absent on the captured declaration is absent, not zero");
    assert.equal(read.outputSchemaHash, undefined);
    const meta = declared(request, META_TOOL_NAME);
    assert.ok(meta, "the neighbor tool is declared");
    assert.equal(
      meta.parametersBytes,
      Buffer.byteLength(JSON.stringify(Type.Object({})), "utf8"),
      "the neighbor's empty-object parameters measure exactly their serialized JSON",
    );
    assert.equal(
      meta.parametersHash,
      createHash("sha256").update(JSON.stringify(Type.Object({})), "utf8").digest("hex"),
      "the neighbor's parameters digest is over exactly that serialized JSON",
    );
    // No raw schema enters the record: the captured declaration object carries no
    // `parameters`/`outputSchema` fields of its own — only keys, sizes and digests (named
    // absence asserted, unrelated record keys not pinned).
    assert.equal("parameters" in meta, false, "no raw parameters object is recorded");
    assert.equal("outputSchema" in meta, false, "no raw outputSchema object is recorded");
    assert.equal("parameters" in read, false, "no raw parameters object is recorded for read either");
    assert.equal(typeof request?.systemPromptBytes, "number", "full leading prompt size is recorded");
    assert.ok((request?.systemPromptBytes ?? 0) > 0);
    assert.ok(
      (request?.systemPromptBytes ?? 0) >= Buffer.byteLength(request?.systemPrompt ?? "", "utf8"),
      "systemPromptBytes covers at least the truncated recorded text",
    );
    const payload = records.find((record) => record.event === "before_provider_request" && record.requestIndex === 1);
    assert.equal(typeof payload?.payloadBytes, "number", "final mock-capture payload size is recorded");
    assert.ok((payload?.payloadBytes ?? 0) > 0);
    // Existing behavior is preserved: keys and descriptions are unchanged by the extension.
    assert.deepEqual(read.parameterKeys, ["limit", "offset", "path"]);
  });

  test("hiddenDeclarations keeps a native tool out of the request while its call still runs", async (t) => {
    if (host === undefined) {
      t.skip(SKIP_HOST);
      return;
    }

    const session = await open({
      plan: { responses: [READ_ALPHA, { text: "done" }] },
      neighbors: [LOADOUT_NEIGHBOR_EXTENSION],
      tools: `read,${META_TOOL_NAME}`,
      env: { [META_HIDE_ENV]: "read" },
    });
    try {
      await session.prompt("hidden declaration");
    } finally {
      await session.close();
    }
    const records = session.observations();
    const request = requestAt(records, 1);
    assert.equal(declared(request, "read"), undefined, "the hidden declaration is not in the request");
    assert.ok(declared(request, META_TOOL_NAME), "the other declaration is unaffected");

    const result = records.find((record) => record.event === "tool_result" && record.toolCallId === "call-alpha");
    assert.equal(result?.isError, false, "the hidden tool is still callable and still runs");
    assert.match(result?.text ?? "", /ALPHA_MARKER/);
  });
});
