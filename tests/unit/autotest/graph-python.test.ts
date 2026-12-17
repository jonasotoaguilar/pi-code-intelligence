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

  it("does not flag import_module/__import__ calls shadowed by local definitions or assignments", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-python-");
    writeWorkspaceFile(temp.root, "pkg/__init__.py", "");
    writeWorkspaceFile(temp.root, "pkg/helper.py", "VALUE = 1\n");
    writeWorkspaceFile(
      temp.root,
      "pkg/local_def.py",
      `import pkg.helper

def import_module(name):
    return pkg.helper

def load(name):
    return import_module(name)
`,
    );
    writeWorkspaceFile(
      temp.root,
      "pkg/local_assign.py",
      `import_module = lambda name: name

def load(name):
    return import_module(name)
`,
    );
    writeWorkspaceFile(
      temp.root,
      "pkg/local_dunder.py",
      `def __import__(name):
    return name

def load(name):
    return __import__(name)
`,
    );

    const localDef = extractFileDependencies(temp.root, "pkg/local_def.py");
    assert.ok(!localDef.gaps.some((gap) => gap.code === "dynamic-python-import"));
    assert.deepEqual(localDef.dependencies, ["pkg/helper.py"]);

    const localAssign = extractFileDependencies(temp.root, "pkg/local_assign.py");
    assert.deepEqual(localAssign.gaps, []);

    const localDunder = extractFileDependencies(temp.root, "pkg/local_dunder.py");
    assert.deepEqual(localDunder.gaps, []);
  });

  it("keeps dynamic gaps for importlib calls, importlib imports and uncertain aliases", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-python-");
    writeWorkspaceFile(
      temp.root,
      "pkg/imported_builtin.py",
      `from importlib import import_module

def load(name):
    return import_module(name)
`,
    );
    writeWorkspaceFile(
      temp.root,
      "pkg/importlib_attr.py",
      `import importlib

def import_module(name):
    return name

def load(name):
    return importlib.import_module(name)
`,
    );
    writeWorkspaceFile(
      temp.root,
      "pkg/alias_assignment.py",
      `import importlib

import_module = importlib.import_module

def load(name):
    return import_module(name)
`,
    );
    writeWorkspaceFile(
      temp.root,
      "pkg/dunder.py",
      `def load(name):
    return __import__(name)
`,
    );

    for (const file of [
      "pkg/imported_builtin.py",
      "pkg/importlib_attr.py",
      "pkg/alias_assignment.py",
      "pkg/dunder.py",
    ]) {
      const result = extractFileDependencies(temp.root, file);
      assert.ok(
        result.gaps.some((gap) => gap.code === "dynamic-python-import"),
        `${file} should keep a dynamic-python-import gap`,
      );
    }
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
