#!/usr/bin/env python3
"""Deterministic pytest CLI shim for the autotest oracle matrix.

Emulates pytest argv and JUnit XML output while executing fixture tests with
Python's real unittest runner (FunctionTestCase). No external packages are used.
"""
import importlib.util
import inspect
import os
import sys
import time
import unittest

sys.dont_write_bytecode = True


def parse_args(argv):
    junit_path = None
    files = []
    k_expr = None
    index = 0
    while index < len(argv):
        token = argv[index]
        if token.startswith("--junitxml="):
            junit_path = token.split("=", 1)[1]
        elif token == "--junitxml":
            index += 1
            junit_path = argv[index] if index < len(argv) else None
        elif token == "-k":
            index += 1
            k_expr = argv[index] if index < len(argv) else ""
        elif token.startswith("-"):
            pass
        else:
            files.append(token)
        index += 1
    return junit_path, files, k_expr


def discover_files(cwd):
    root = os.path.join(cwd, "tests")
    if not os.path.isdir(root):
        root = cwd
    found = []
    for directory, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(name for name in dirnames if name not in {"__pycache__", ".git", ".venv", "target"})
        for name in sorted(filenames):
            if name.startswith("test_") and name.endswith(".py"):
                found.append(os.path.relpath(os.path.join(directory, name), cwd).replace(os.sep, "/"))
    return sorted(found)


def matches_k(name, expr):
    if not expr:
        return True
    lowered = name.lower()
    terms = [part.strip().lower() for part in expr.split(" or ")]
    terms = [term for term in terms if term]
    if not terms:
        return True
    return any(term in lowered for term in terms)


def xml_attr(value):
    return (
        str(value)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


def import_module(absolute, rel_path, index):
    module_name = "pytest_shim_" + rel_path.replace("/", "_").replace(".", "_").replace("-", "_") + "_" + str(index)
    spec = importlib.util.spec_from_file_location(module_name, absolute)
    if spec is None or spec.loader is None:
        raise RuntimeError("cannot load module spec for " + rel_path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module_name, module


def main():
    argv = sys.argv[1:]
    junit_path, raw_files, k_expr = parse_args(argv)
    cwd = os.getcwd()
    if cwd not in sys.path:
        sys.path.insert(0, cwd)

    selections = []
    if raw_files:
        for raw in raw_files:
            if "::" in raw:
                file_part, node_part = raw.split("::", 1)
                selections.append((file_part, node_part))
            else:
                selections.append((raw, None))
    else:
        for file_part in discover_files(cwd):
            selections.append((file_part, None))

    records = []
    any_failure = False
    for index, (file_part, node_filter) in enumerate(selections):
        rel_path = file_part.replace(os.sep, "/").lstrip("./")
        absolute = os.path.join(cwd, file_part)
        if not os.path.isfile(absolute):
            records.append(
                {
                    "file": rel_path,
                    "classname": rel_path.replace("/", ".").removesuffix(".py"),
                    "name": "test_file_missing",
                    "outcome": "error",
                    "duration_ms": 0,
                    "detail": "test file not found: " + file_part,
                }
            )
            any_failure = True
            continue
        try:
            module_name, module = import_module(absolute, rel_path, index)
        except Exception as error:  # noqa: BLE001 - report import failures as errors
            records.append(
                {
                    "file": rel_path,
                    "classname": rel_path.replace("/", ".").removesuffix(".py"),
                    "name": "test_import",
                    "outcome": "error",
                    "duration_ms": 0,
                    "detail": repr(error),
                }
            )
            any_failure = True
            continue
        classname = rel_path.replace("/", ".").removesuffix(".py")
        functions = []
        for attr_name, value in inspect.getmembers(module, inspect.isfunction):
            if not attr_name.startswith("test_"):
                continue
            if getattr(value, "__module__", None) != module.__name__:
                continue
            functions.append((getattr(value, "__code__", None).co_firstlineno if getattr(value, "__code__", None) else 0, attr_name, value))
        functions.sort(key=lambda entry: (entry[0], entry[1]))
        for _, name, fn in functions:
            if node_filter is not None and name != node_filter:
                continue
            if not matches_k(name, k_expr):
                continue
            case = unittest.FunctionTestCase(fn, description=name)
            result = unittest.TestResult()
            started = time.perf_counter()
            case.run(result)
            duration_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
            if result.failures:
                outcome = "fail"
                detail = result.failures[0][1]
                any_failure = True
            elif result.errors:
                outcome = "error"
                detail = result.errors[0][1]
                any_failure = True
            elif result.skipped:
                outcome = "skip"
                detail = result.skipped[0][1]
            else:
                outcome = "pass"
                detail = ""
            records.append(
                {
                    "file": rel_path,
                    "classname": classname,
                    "name": name,
                    "outcome": outcome,
                    "duration_ms": duration_ms,
                    "detail": detail,
                }
            )

    failures = sum(1 for record in records if record["outcome"] == "fail")
    errors = sum(1 for record in records if record["outcome"] == "error")
    skipped = sum(1 for record in records if record["outcome"] == "skip")
    total_time = sum(record["duration_ms"] for record in records) / 1000.0
    lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        "<testsuites>",
        (
            f'  <testsuite name="pytest" tests="{len(records)}" failures="{failures}" '
            f'errors="{errors}" skipped="{skipped}" time="{total_time:.6f}">'
        ),
    ]
    for record in records:
        attrs = (
            f'classname="{xml_attr(record["classname"])}" '
            f'name="{xml_attr(record["name"])}" '
            f'file="{xml_attr(record["file"])}" '
            f'time="{record["duration_ms"] / 1000.0:.6f}"'
        )
        if record["outcome"] == "pass":
            lines.append(f"    <testcase {attrs}/>")
        elif record["outcome"] == "skip":
            lines.append(f"    <testcase {attrs}><skipped/></testcase>")
        else:
            tag = "failure" if record["outcome"] == "fail" else "error"
            detail = xml_attr(record["detail"])
            lines.append(f'    <testcase {attrs}><{tag} message="failed">{detail}</{tag}></testcase>')
    lines.extend(["  </testsuite>", "</testsuites>", ""])
    xml = "\n".join(lines)

    if junit_path:
        target = junit_path if os.path.isabs(junit_path) else os.path.join(cwd, junit_path)
        parent = os.path.dirname(target)
        if parent:
            os.makedirs(parent, exist_ok=True)
        with open(target, "w", encoding="utf-8") as handle:
            handle.write(xml)
    else:
        sys.stdout.write(xml)
    return 1 if any_failure else 0


if __name__ == "__main__":
    sys.exit(main())
