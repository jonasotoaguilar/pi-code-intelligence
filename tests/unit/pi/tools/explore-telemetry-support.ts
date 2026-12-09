import { fakeStructural, fakeTextual, evidenceResult } from "../../intelligence/support.ts";

/** A fake provider bundle for the telemetry wiring tests: one usable structural and textual pair. */
export interface BrowseFixture {
  structural: ReturnType<typeof fakeStructural>;
  textual: ReturnType<typeof fakeTextual>;
}

export function browseFixture(options: { limits?: readonly string[] } = {}): BrowseFixture {
  return {
    structural: fakeStructural({
      open: { status: "ready", index: READY_INDEX },
      search: () => evidenceResult([], options.limits ?? []),
    }),
    textual: fakeTextual(() => evidenceResult([], options.limits ?? [])),
  };
}

const READY_INDEX = {
  initialized: true,
  state: "ready" as const,
  pendingChanges: { added: 0, modified: 0, removed: 0 },
  rebuildInProgress: false,
  reindexRecommended: false,
  parseErrors: 0,
  languages: ["typescript"],
  root: "/work/project",
};

export function toolContext(): unknown {
  return {
    cwd: "/work/project",
    sessionManager: { getSessionId: () => "session-explore", getLeafId: () => "leaf-1" },
    isProjectTrusted: () => false,
    signal: undefined,
  };
}
