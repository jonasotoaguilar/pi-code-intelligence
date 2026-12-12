/**
 * SPIKE-03 fixture matrix: the scripts the probe hands to the real native `bash`
 * tool, and what the native baseline is expected to show for the same script.
 *
 * Every bash command is forwarded unchanged; the driver prepends a one-line
 * execution marker that appends this case's id to `.executions.log`, so the
 * execution count is observable without the tool injecting anything.
 */

/** How the observed output must line up with the plain `/bin/bash -c` baseline. */
export type OutputComparison =
	/** The combined output must equal the baseline's stdout followed by its stderr, byte for byte. */
	| "exact"
	/** Only the set of lines must match: two pipes read independently cannot promise one order. */
	| "sorted-lines"
	/** The output must be a non-empty prefix of the baseline combined output (interrupted run). */
	| "prefix";

export interface BashFixtureCall {
	tool: "bash";
	/** Script text, without the execution marker the driver prepends. */
	script: string;
}

export interface CodemodeFixtureCall {
	tool: "codemode";
	/** Raw JavaScript source. It carries its own execution marker, because it calls bash itself. */
	code: string;
}

export type FixtureCall = BashFixtureCall | CodemodeFixtureCall;

export interface FixtureCase {
	/** Stable id, used as the tool call id suffix and the marker value. */
	caseId: string;
	/**
	 * Set when the case writes to both streams. Two independently buffered pipes cannot promise the
	 * same interleaving as one pipe, and a write may even split mid-line, so byte identity with a
	 * single-pipe baseline is not a guarantee such a case can make. Its content is asserted by byte
	 * count plus the presence of every expected token instead.
	 */
	interleavedStreams?: true;
	/** One assistant message: a single call, or concurrent calls in one batch. */
	calls: FixtureCall[];
	/** Native tool `timeout` argument in seconds. */
	timeoutSeconds?: number;
	/** Abort the run from the first update carrying output, instead of letting the call finish. */
	abort?: boolean;
	/**
	 * Files the fixture's script creates after the point where an abort can land. The host delivers
	 * the abort asynchronously, so under load it can arrive before they exist; the native baseline
	 * always has them because nothing interrupts it.
	 */
	abortMaySkip?: readonly string[];
	/** Run the host with a TMPDIR that cannot be written, so the spill file cannot be saved. */
	unwritableTmp?: boolean;
	compare: OutputComparison;
	/** Deadline for the baseline run; mirrors the tool timeout so both sides are interrupted alike. */
	baselineTimeoutMs?: number;
	/** Expected native outcome, from the baseline. */
	expect: {
		/** Baseline exit status, or `unreported` when the native tool never reports one. */
		exitCode: number | "unreported";
		/** The display payload (`content`) is cut down by the 2000 line / 50 KB limit. */
		displayTruncation: boolean;
		/** The structured payload (`structuredContent.output`) hits the 1 MiB limit. */
		structuredTruncation: boolean;
		/** The host spills the full output, or fails to. */
		spill: "saved" | "failed" | "none";
	};
	/** Fixtures with side effects: files both runs must produce, compared by content. */
	sideEffects?: string[];
	/** How side-effect files are compared; interleaved writers cannot promise one order. */
	sideEffectsComparison?: "exact" | "sorted-lines";
	/** Baseline script when it is not the concatenation of the bash calls (the codemode fixture). */
	baseline?: string;
}

const MARKER = (caseId: string): string => `printf '<%s>\\n' '${caseId}' >> .executions.log`;

/** The exact script text the tool receives: the marker line, then the fixture script unchanged. */
export function scriptFor(caseId: string, script: string): string {
	return `${MARKER(caseId)}\n${script}`;
}

const mixedScript = [
	"printf 'out-1\\n'",
	"printf 'err-1\\n' >&2",
	"printf 'out-2\\n'",
	"printf 'err-2\\n' >&2",
].join("; ");

const codemodeNested = [
	`const r = await tools.bash({ command: ${JSON.stringify(`${MARKER("codemode-nested")}\nprintf 'nested-out\\n'; exit 3`)} });`,
	"text(JSON.stringify(r));",
	"return r;",
].join("\n");

/** The matrix, in the order the decision record lists it. */
export const FIXTURES: readonly FixtureCase[] = [
	{
		caseId: "exit-0",
		calls: [{ tool: "bash", script: "printf 'ok\\n'" }],
		compare: "exact",
		expect: { exitCode: 0, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "exit-1",
		calls: [{ tool: "bash", script: "printf 'out\\n'; printf 'err\\n' >&2; exit 1" }],
		compare: "sorted-lines",
		expect: { exitCode: 1, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "exit-127",
		calls: [{ tool: "bash", script: "spike03_missing_command --flag" }],
		// The message is locale-dependent, so only its shape is compared, not its text.
		compare: "prefix",
		expect: { exitCode: 127, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "no-output",
		calls: [{ tool: "bash", script: "true" }],
		compare: "exact",
		expect: { exitCode: 0, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "mixed-streams",
		calls: [{ tool: "bash", script: mixedScript }],
		compare: "sorted-lines",
		interleavedStreams: true,
		expect: { exitCode: 0, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "under-display-limit",
		calls: [{ tool: "bash", script: "seq 1 1900" }],
		compare: "exact",
		expect: { exitCode: 0, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "over-display-lines",
		calls: [{ tool: "bash", script: "seq 1 10000" }],
		compare: "exact",
		expect: { exitCode: 0, displayTruncation: true, structuredTruncation: false, spill: "saved" },
	},
	{
		caseId: "over-display-bytes",
		calls: [{ tool: "bash", script: "seq -f 'payload-%055g' 1 1500" }],
		compare: "exact",
		expect: { exitCode: 0, displayTruncation: true, structuredTruncation: false, spill: "saved" },
	},
	{
		caseId: "over-structured-limit",
		calls: [{ tool: "bash", script: "seq 1 200000" }],
		compare: "exact",
		expect: { exitCode: 0, displayTruncation: true, structuredTruncation: true, spill: "saved" },
	},
	{
		caseId: "spill-failure",
		calls: [{ tool: "bash", script: "seq 1 10000" }],
		unwritableTmp: true,
		compare: "exact",
		expect: { exitCode: 0, displayTruncation: true, structuredTruncation: false, spill: "failed" },
	},
	{
		caseId: "spill-failure-structured",
		calls: [{ tool: "bash", script: "seq 1 200000" }],
		unwritableTmp: true,
		compare: "exact",
		expect: { exitCode: 0, displayTruncation: true, structuredTruncation: true, spill: "failed" },
	},
	{
		caseId: "timeout",
		calls: [{ tool: "bash", script: "printf 'before\\n'; sleep 5; printf 'after\\n'" }],
		timeoutSeconds: 1,
		baselineTimeoutMs: 1000,
		compare: "prefix",
		expect: { exitCode: "unreported", displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "abort",
		calls: [{ tool: "bash", script: "printf 'begin\\n'; printf 'half\\n' >> abort.log; sleep 5; printf 'end\\n'" }],
		abort: true,
		abortMaySkip: ["abort.log"],
		// The baseline finishes (nobody interrupts it); the comparison only covers the prefix.
		baselineTimeoutMs: 500,
		compare: "prefix",
		expect: { exitCode: "unreported", displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "list-semicolon",
		calls: [{ tool: "bash", script: "false; true" }],
		compare: "exact",
		expect: { exitCode: 0, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "list-and",
		calls: [{ tool: "bash", script: "false && true" }],
		compare: "exact",
		expect: { exitCode: 1, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "pipeline-default",
		calls: [{ tool: "bash", script: "false | true" }],
		compare: "exact",
		expect: { exitCode: 0, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "pipeline-pipefail",
		calls: [{ tool: "bash", script: "set -o pipefail; false | true" }],
		compare: "exact",
		expect: { exitCode: 1, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "redirect-tail",
		calls: [{ tool: "bash", script: "printf 'a\\nb\\nc\\n' > out.txt; tail -n 2 out.txt" }],
		compare: "exact",
		expect: { exitCode: 0, displayTruncation: false, structuredTruncation: false, spill: "none" },
		sideEffects: ["out.txt"],
	},
	{
		caseId: "background-wait",
		calls: [{ tool: "bash", script: "printf 'start\\n'; { sleep 0.05; printf 'bg\\n'; } & wait; printf 'end\\n'" }],
		compare: "sorted-lines",
		expect: { exitCode: 0, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "unicode",
		calls: [{ tool: "bash", script: "printf 'h\\xc3\\xa9llo \\xe2\\x80\\x94 \\xe4\\xb8\\x96\\xe7\\x95\\x8c \\xf0\\x9f\\x9a\\x80\\n'" }],
		compare: "exact",
		expect: { exitCode: 0, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
	{
		caseId: "parallel-a",
		calls: [
			{ tool: "bash", script: "printf 'a\\n' >> par.log; sleep 0.1; printf 'A\\n'" },
			{ tool: "bash", script: "printf 'b\\n' >> par.log; sleep 0.1; printf 'B\\n'" },
		],
		compare: "sorted-lines",
		expect: { exitCode: 0, displayTruncation: false, structuredTruncation: false, spill: "none" },
		sideEffects: ["par.log"],
		sideEffectsComparison: "sorted-lines",
	},
	{
		caseId: "codemode-nested",
		calls: [{ tool: "codemode", code: codemodeNested }],
		baseline: `${MARKER("codemode-nested")}\nprintf 'nested-out\\n'; exit 3`,
		compare: "exact",
		expect: { exitCode: 3, displayTruncation: false, structuredTruncation: false, spill: "none" },
	},
];

/** The native baseline script for a case: the marker plus every bash call, in order. */
export function baselineScript(fixture: FixtureCase): string {
	if (fixture.baseline !== undefined) return fixture.baseline;
	const bashCalls = fixture.calls.filter((call): call is BashFixtureCall => call.tool === "bash");
	return bashCalls.map((call) => scriptFor(fixture.caseId, call.script)).join("\n");
}
