import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { extractFileDependencies } from "../../../lib/autotest/graph/index.ts";
import { createTestWorkspace, writeWorkspaceFile } from "./graph-support.ts";

describe("Python static dependency extraction", () => {
  it("resolves absolute/relative imports and packages through __init__.py", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-python-");
    writeWorkspaceFile(temp.root, "pkg/__init__.py", "VALUE = 1\n");
    writeWorkspaceFile(temp.root, "pkg/mod.py", "from .sub.helper import VALUE\n");
    writeWorkspaceFile(temp.root, "pkg/sub/__init__.py", "from .helper import VALUE\n");
    writeWorkspaceFile(temp.root, "pkg/sub/helper.py", "VALUE = 1\n");
    writeWorkspaceFile(
      temp.root,
      "pkg/sub/consumer.py",
      `import os
import pkg.sub.helper
from . import helper
from .helper import VALUE
from ..mod import VALUE as MOD_VALUE
`,
    );
    writeWorkspaceFile(temp.root, "src/orphan.py", "VALUE = 2\n");

    const result = extractFileDependencies(temp.root, "pkg/sub/consumer.py");
    assert.equal(result.language, "python");
    assert.equal(result.supported, true);
    assert.deepEqual(result.dependencies, ["pkg/mod.py", "pkg/sub/helper.py"]);
    assert.deepEqual(result.gaps, []);

    const init = extractFileDependencies(temp.root, "pkg/sub/__init__.py");
    assert.deepEqual(init.dependencies, ["pkg/sub/helper.py"]);
  });

  it("flags dynamic importlib/__import__ and unresolved relative imports", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-python-");
    writeWorkspaceFile(temp.root, "pkg/__init__.py", "");
    writeWorkspaceFile(temp.root, "pkg/helper.py", "VALUE = 1\n");
    writeWorkspaceFile(
      temp.root,
      "pkg/dynamic.py",
      `import importlib
from importlib import import_module

def load(name):
    return __import__(name), importlib.import_module(name), import_module(name)
`,
    );
    writeWorkspaceFile(temp.root, "pkg/bad.py", "from .missing import THING\nimport external_pkg\n");
    writeWorkspaceFile(temp.root, "pkg/ok.py", "import os\nimport json\nimport pkg.helper\n");

    const dynamic = extractFileDependencies(temp.root, "pkg/dynamic.py");
    assert.ok(dynamic.gaps.some((gap) => gap.code === "dynamic-python-import"));

    const bad = extractFileDependencies(temp.root, "pkg/bad.py");
    assert.ok(bad.gaps.some((gap) => gap.code === "unresolved-module"));

    const external = extractFileDependencies(temp.root, "pkg/ok.py");
    assert.deepEqual(external.gaps, []);
    assert.deepEqual(external.dependencies, ["pkg/helper.py"]);
  });
});
