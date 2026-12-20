import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SEARCH_STRICT_RULE_SECTION_KEY,
  SEARCH_STRICT_RULE_TEXT,
  searchStrictRuleExtension,
} from "../../../../benchmarks/agents/extensions/search-strict-rule.ts";

/**
 * Arm SB: S base plus one strict prohibition-style section with bash→search/read bridge examples.
 * Section only while `search` is selected, byte-stable every turn, ≤1200 UTF-8 bytes, exact
 * production parameter names, and no unverified "trust" instruction.
 */

interface EventLike {
  type: string;
  systemPrompt: string;
  systemPromptOptions: {
    sections: Record<string, string>;
    selectedTools: string[];
    hiddenTools: string[];
    toolSnippets: Record<string, string>;
    toolGuidelines: Record<string, string[]>;
    promptGuidelines: string[];
    appendSystemPrompt: string;
    cwd: string;
    contextFiles: unknown[];
    skills: unknown[];
  };
}

function event(selectedTools: string[], sections: Record<string, string> = {}): EventLike {
  return {
    type: "before_agent_start",
    systemPrompt: "base system prompt",
    systemPromptOptions: {
      sections: { ...sections },
      selectedTools: [...selectedTools],
      hiddenTools: [],
      toolSnippets: {},
      toolGuidelines: {},
      promptGuidelines: [],
      appendSystemPrompt: "",
      cwd: "/repo",
      contextFiles: [],
      skills: [],
    },
  };
}

function host(): {
  readonly pi: { on(name: string, handler: (event: EventLike) => unknown): () => void };
  readonly handlers: Map<string, Array<(event: EventLike) => unknown>>;
} {
  const handlers = new Map<string, Array<(event: EventLike) => unknown>>();
  return {
    handlers,
    pi: {
      on(name: string, handler: (event: EventLike) => unknown): () => void {
        const list = handlers.get(name) ?? [];
        list.push(handler);
        handlers.set(name, list);
        return () => undefined;
      },
    },
  };
}

function emit(fake: ReturnType<typeof host>, payload: EventLike): unknown {
  let last: unknown;
  for (const handler of fake.handlers.get("before_agent_start") ?? []) {
    last = handler(payload);
  }
  return last;
}

test("SB section: only while search is selected, stable, and removes only its own key when inactive", () => {
  const fake = host();
  searchStrictRuleExtension(fake.pi as never);

  const inactive = event(["read", "bash"], { [SEARCH_STRICT_RULE_SECTION_KEY]: "stale", other: "keep" });
  assert.equal(emit(fake, inactive), undefined);
  assert.equal(inactive.systemPromptOptions.sections[SEARCH_STRICT_RULE_SECTION_KEY], undefined);
  assert.equal(inactive.systemPromptOptions.sections.other, "keep");

  const active = event(["read", "bash", "search"], { other: "keep" });
  assert.equal(emit(fake, active), undefined, "never returns a forced systemPrompt");
  assert.equal(active.systemPrompt, "base system prompt");
  assert.equal(active.systemPromptOptions.sections[SEARCH_STRICT_RULE_SECTION_KEY], SEARCH_STRICT_RULE_TEXT);
  assert.equal(active.systemPromptOptions.sections.other, "keep");

  const before = JSON.stringify(active);
  emit(fake, active);
  assert.equal(JSON.stringify(active), before, "byte-identical on repeated turns");
});

test("SB section: strict prohibition, bridge examples, exact production params, byte budget", () => {
  const text = SEARCH_STRICT_RULE_TEXT;
  const bytes = Buffer.byteLength(text, "utf8");
  assert.ok(bytes <= 1200, `section fits the 1200-byte budget (got ${bytes})`);
  assert.match(text, /NEVER/i, "prohibition-style strict rule");
  assert.match(text, /prohibit/i);
  for (const cmd of ["cat", "grep", "rg", "sed", "find", "ls", "awk"]) {
    assert.ok(text.includes(cmd), `names bash ${cmd}`);
  }
  assert.match(text, /builds, tests, git/i, "builds/tests/git remain bash");
  // Bridge examples with production parameter names.
  assert.ok(text.includes('search({query:"X"})'), "multi-grep exploration -> one search query");
  assert.ok(text.includes('search({query:"who calls X?"})'), "relation question form");
  assert.ok(
    text.includes('search({query:"who calls X and which tests cover X?"})'),
    "same-anchor definition+callers+tests in one combined query",
  );
  assert.ok(text.includes('search({query:"src/**/*.ts"})'), "path/glob listing form");
  assert.ok(text.includes('read({path:"big.ts",outline:true})'), "outline form");
  assert.ok(
    text.includes('read({reads:[{path:"big.ts",offset:10,limit:20}]})'),
    "batched reads with offsets form",
  );
  // Caveats, and no false trust instruction.
  assert.match(text, /direct/, "direct-callers caveat");
  assert.match(text, /static/, "static-tests caveat");
  assert.equal(/trust/i.test(text), false, "no trust-without-verifying instruction");
  assert.equal(/mode:/.test(text), false, "production search has no mode parameter; none is claimed");
});
