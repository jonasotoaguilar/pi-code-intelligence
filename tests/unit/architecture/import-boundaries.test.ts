import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkImportBoundaries,
  extractImportSpecifiers,
  type SourceFile,
} from "../../../scripts/check-boundaries.ts";

function file(path: string, source: string): SourceFile {
  return { path, source };
}

test("extractImportSpecifiers reports static, type, re-export and dynamic imports", () => {
  const source = [
    'import { a } from "./a.ts";',
    'import type { B } from "@earendil-works/pi-coding-agent";',
    'import * as c from "node:fs";',
    'export * from "../contracts/index.ts";',
    'export { d } from "./d.ts";',
    'const e = await import("./e.ts");',
    '// import { f } from "./f.ts";',
    ' * import { g } from "./g.ts";',
  ].join("\n");

  assert.deepEqual(extractImportSpecifiers(source), [
    { specifier: "./a.ts", line: 1 },
    { specifier: "@earendil-works/pi-coding-agent", line: 2 },
    { specifier: "node:fs", line: 3 },
    { specifier: "../contracts/index.ts", line: 4 },
    { specifier: "./d.ts", line: 5 },
    { specifier: "./e.ts", line: 6 },
  ]);
});

test("checkImportBoundaries accepts an architecture-conformant tree", () => {
  const files = [
    file(
      "extensions/index.ts",
      [
        'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
        'import { registerCodeIntelligence } from "../lib/pi/index.ts";',
        "export default function extension(pi: ExtensionAPI): void {",
        "  registerCodeIntelligence(pi);",
        "}",
      ].join("\n"),
    ),
    file(
      "lib/pi/index.ts",
      [
        'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
        'import { registerDoctorCommand } from "./commands/doctor.ts";',
      ].join("\n"),
    ),
    file(
      "lib/intelligence/ranking/rank.ts",
      'import { rank } from "../../contracts/tools.ts";',
    ),
    file(
      "contracts/tools.ts",
      'import { Type } from "typebox";',
    ),
    file(
      "tests/unit/pi/host/capabilities.test.ts",
      [
        'import { detectHostCapabilities } from "../../../../lib/pi/host/capabilities.ts";',
        'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
      ].join("\n"),
    ),
  ];

  assert.deepEqual(checkImportBoundaries(files), []);
});

test("checkImportBoundaries flags Pi imports outside extensions and lib/pi", () => {
  const files = [
    file(
      "lib/output/pipeline.ts",
      'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
    ),
    file("lib/shared/typebox-reexport.ts", 'import { Type } from "@earendil-works/pi-ai";'),
  ];

  assert.deepEqual(
    checkImportBoundaries(files).map((violation) => ({
      file: violation.file,
      line: violation.line,
      rule: violation.rule,
      specifier: violation.specifier,
    })),
    [
      {
        file: "lib/output/pipeline.ts",
        line: 1,
        rule: "pi-host-imports",
        specifier: "@earendil-works/pi-coding-agent",
      },
      {
        file: "lib/shared/typebox-reexport.ts",
        line: 1,
        rule: "pi-host-imports",
        specifier: "@earendil-works/pi-ai",
      },
    ],
  );
});

test("checkImportBoundaries keeps contracts free of lib and Pi imports", () => {
  const files = [
    file("contracts/config.ts", 'import { loadConfig } from "../lib/configuration/load.ts";'),
    file("contracts/ports.ts", 'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";'),
  ];

  assert.deepEqual(
    checkImportBoundaries(files).map((violation) => ({
      file: violation.file,
      rule: violation.rule,
    })),
    [
      { file: "contracts/config.ts", rule: "contracts-isolation" },
      { file: "contracts/ports.ts", rule: "contracts-isolation" },
    ],
  );
});

test("checkImportBoundaries keeps lib core independent of the Pi adapter", () => {
  const files = [
    file(
      "lib/intelligence/retrieval/fetch.ts",
      'import { detectHostCapabilities } from "../../pi/host/capabilities.ts";',
    ),
    file(
      "lib/application/create-runtime.ts",
      'export { registerCodeIntelligence } from "../pi/index.ts";',
    ),
  ];

  assert.deepEqual(
    checkImportBoundaries(files).map((violation) => ({
      file: violation.file,
      line: violation.line,
      rule: violation.rule,
    })),
    [
      { file: "lib/application/create-runtime.ts", line: 1, rule: "lib-core-isolation" },
      { file: "lib/intelligence/retrieval/fetch.ts", line: 1, rule: "lib-core-isolation" },
    ],
  );
});

test("checkImportBoundaries forbids production code importing test support", () => {
  const files = [
    file("lib/application/runtime.ts", 'import { stubHost } from "../../tests/support/host.ts";'),
    file("extensions/index.ts", 'import { fixture } from "../tests/fixtures/extension.ts";'),
  ];

  assert.deepEqual(
    checkImportBoundaries(files).map((violation) => ({
      file: violation.file,
      rule: violation.rule,
    })),
    [
      { file: "extensions/index.ts", rule: "no-test-imports" },
      { file: "lib/application/runtime.ts", rule: "no-test-imports" },
    ],
  );
});

test("checkImportBoundaries reports the rule reason with every violation", () => {
  const violations = checkImportBoundaries([
    file("lib/output/pipeline.ts", 'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";'),
  ]);

  assert.equal(violations.length, 1);
  assert.match(violations[0]?.message ?? "", /lib\/pi/);
});
