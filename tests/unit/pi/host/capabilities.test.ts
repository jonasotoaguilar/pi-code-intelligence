import assert from "node:assert/strict";
import { test } from "node:test";

import {
  detectHostCapabilities,
  HOST_CAPABILITIES,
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
