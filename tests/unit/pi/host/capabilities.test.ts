import assert from "node:assert/strict";
import { test } from "node:test";

import {
  detectHostCapabilities,
  HOST_CAPABILITIES,
  readActiveTools,
  type HostCapability,
} from "../../../../lib/pi/host/capabilities.ts";

function stubHost(present: readonly HostCapability[]): Record<string, unknown> {
  const host: Record<string, unknown> = {};
  for (const name of present) {
    host[name] = () => undefined;
  }
  return host;
}

function expected(present: readonly HostCapability[]): Record<HostCapability, boolean> {
  const result = {} as Record<HostCapability, boolean>;
  for (const name of HOST_CAPABILITIES) {
    result[name] = present.includes(name);
  }
  return result;
}

test("detectHostCapabilities reports every capability of a fully featured host", () => {
  const host = stubHost(HOST_CAPABILITIES);

  assert.deepEqual(detectHostCapabilities(host), expected(HOST_CAPABILITIES));
});

test("detectHostCapabilities reports a partial host without inventing methods", () => {
  const host = stubHost(["registerTool", "registerCommand", "getAllTools"]);

  assert.deepEqual(
    detectHostCapabilities(host),
    expected(["registerTool", "registerCommand", "getAllTools"]),
  );
});

test("detectHostCapabilities reports absence for an empty host", () => {
  assert.deepEqual(detectHostCapabilities({}), expected([]));
});

test("detectHostCapabilities ignores members that are not callable", () => {
  const host = {
    registerTool: "yes",
    registerCommand: null,
    registerFlag: true,
    registerToolRenderer: {},
    getAllTools: [],
    getActiveTools: 0,
    setActiveTools: undefined,
  };

  assert.deepEqual(detectHostCapabilities(host), expected([]));
});

test("detectHostCapabilities returns absence instead of throwing for non-object hosts", () => {
  for (const host of [undefined, null, 0, "pi", true, Symbol("pi")]) {
    assert.deepEqual(detectHostCapabilities(host), expected([]));
  }
});

test("detectHostCapabilities returns absence instead of throwing when host access throws", () => {
  const host = new Proxy(
    {},
    {
      get() {
        throw new Error("host refused access");
      },
      has() {
        throw new Error("host refused access");
      },
    },
  );

  assert.deepEqual(detectHostCapabilities(host), expected([]));
});

test("detectHostCapabilities does not mutate the host it inspects", () => {
  const host = stubHost(["registerTool"]);
  const before = Object.keys(host);

  detectHostCapabilities(host);

  assert.deepEqual(Object.keys(host), before);
});

test("readActiveTools returns the tool list the host reports", () => {
  const host = { getActiveTools: () => ["read", "explore"] };

  assert.deepEqual(readActiveTools(host), { status: "known", tools: ["read", "explore"] });
  assert.deepEqual(readActiveTools({ getActiveTools: () => [] }), { status: "known", tools: [] });
});

test("readActiveTools reports unknown instead of an empty permission list", () => {
  const answers: unknown[] = [new Set(["read"]), "read", { 0: "read", length: 1 }, ["read", 7], [null]];
  for (const answer of answers) {
    const read = readActiveTools({ getActiveTools: () => answer });
    assert.equal(read.status, "unknown", `answer ${String(answer)} must be unknown`);
  }
});

test("readActiveTools reads own indexes and ignores an iterator", () => {
  const dense = ["read", "explore"];
  Object.defineProperty(dense, Symbol.iterator, {
    value: function* () {
      yield "write";
    },
    configurable: true,
    writable: true,
  });
  assert.deepEqual(readActiveTools({ getActiveTools: () => dense }), {
    status: "known",
    tools: ["read", "explore"],
  });

  const sparse = new Array<string>(1);
  Object.defineProperty(sparse, Symbol.iterator, {
    value: function* () {
      yield "write";
    },
    configurable: true,
    writable: true,
  });
  assert.equal(readActiveTools({ getActiveTools: () => sparse }).status, "unknown");
});

test("readActiveTools reports unknown when the capability is missing or throws", () => {
  const throwing = {
    getActiveTools: () => {
      throw new Error("host refused to report tools");
    },
  };

  assert.equal(readActiveTools({}).status, "unknown");
  assert.equal(readActiveTools({ getActiveTools: "read" }).status, "unknown");
  assert.equal(readActiveTools(throwing).status, "unknown");
  for (const host of [undefined, null, 0, "pi"]) {
    assert.equal(readActiveTools(host).status, "unknown");
  }
});
