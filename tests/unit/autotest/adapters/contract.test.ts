import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  canonicalTestId,
  classifyTestKind,
  isSymbolSelectable,
  parseCanonicalTestId,
} from "../../../../lib/autotest/adapters/shared.ts";

describe("canonical test ids", () => {
  it("round-trips adapter, file and name deterministically", () => {
    const id = canonicalTestId("node-test", "tests/a.test.ts", "adds numbers");
    assert.equal(id, "node-test|tests/a.test.ts|adds numbers");
    assert.deepEqual(parseCanonicalTestId(id), {
      adapter: "node-test",
      file: "tests/a.test.ts",
      name: "adds numbers",
      occurrence: 0,
    });

    const duplicate = canonicalTestId("vitest", "tests/a.test.ts", "same", 1);
    assert.notEqual(duplicate, canonicalTestId("vitest", "tests/a.test.ts", "same", 0));
    assert.deepEqual(parseCanonicalTestId(duplicate), {
      adapter: "vitest",
      file: "tests/a.test.ts",
      name: "same",
      occurrence: 1,
    });
    assert.equal(parseCanonicalTestId("not a canonical id"), undefined);
  });
});

describe("test kind classification", () => {
  it("classifies from path and name conservatively", () => {
    const cases: Array<[string, string | undefined, string]> = [
      ["tests/unit/math.test.ts", "adds", "unit"],
      ["src/__tests__/button.test.tsx", "renders", "unit"],
      ["tests/component/button.test.tsx", "renders", "component"],
      ["tests/components/modal.spec.tsx", "opens", "component"],
      ["tests/integration/api.test.ts", "creates user", "integration"],
      ["integration/api_test.go", "TestAPI", "integration"],
      ["tests/e2e/checkout.spec.ts", "completes order", "e2e"],
      ["cypress/e2e/login.cy.ts", "logs in", "e2e"],
      ["playwright/flow.test.ts", "flow", "e2e"],
      ["scripts/verify.ts", "some helper", "unknown"],
      ["tests/a.test.ts", "e2e checkout", "e2e"],
    ];
    for (const [file, name, expected] of cases) {
      assert.equal(classifyTestKind({ file, ...(name === undefined ? {} : { name }) }), expected, `${file} ${name}`);
    }
    assert.equal(classifyTestKind({ file: "tests/a.test.ts", name: "x", configKind: "component" }), "component");
  });

  it("never allows symbol selection for e2e or unknown tests", () => {
    assert.equal(isSymbolSelectable("e2e"), false);
    assert.equal(isSymbolSelectable("unknown"), false);
    assert.equal(isSymbolSelectable("unit"), true);
    assert.equal(isSymbolSelectable("component"), true);
  });
});
