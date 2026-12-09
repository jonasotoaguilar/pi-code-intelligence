import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { selectAdapter } from "../../../../lib/output/adapters/index.ts";

const select = (...words: string[]) => selectAdapter({ words });

describe("selectAdapter", () => {
  test("git log, including flags before the subcommand", () => {
    assert.equal(select("git", "log", "--oneline", "-8"), "git-log");
    assert.equal(select("git", "--no-pager", "log", "--oneline"), "git-log");
    assert.equal(select("git", "-C", "path", "log"), undefined);
  });

  test("git status only in a short format", () => {
    assert.equal(select("git", "status", "--short"), "git-status");
    assert.equal(select("git", "status", "-sb"), "git-status");
    assert.equal(select("git", "status", "-s"), "git-status");
    assert.equal(select("git", "status"), undefined);
    assert.equal(select("git", "status", "--porcelain"), undefined);
  });

  test("other git subcommands are not adapted", () => {
    assert.equal(select("git", "diff"), undefined);
    assert.equal(select("git", "show", "--stat"), undefined);
  });

  test("vitest directly or through a package runner", () => {
    assert.equal(select("vitest"), "vitest");
    assert.equal(select("vitest", "run"), "vitest");
    assert.equal(select("npx", "vitest", "run"), "vitest");
    assert.equal(select("pnpm", "vitest", "run"), "vitest");
    assert.equal(select("bunx", "vitest", "run"), "vitest");
  });

  test("a runner whose test tool is unknown is not guessed", () => {
    assert.equal(select("npm", "test"), undefined);
    assert.equal(select("pnpm", "run", "test:unit"), undefined);
    assert.equal(select("node", "--test"), undefined);
    assert.equal(select(), undefined);
  });
});
