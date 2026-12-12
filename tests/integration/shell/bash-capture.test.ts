/**
 * SPIKE-03 integration tests: what an observer-only hook can see from the real
 * native `bash` tool on the installed Pi host.
 *
 * Each case runs the fixture twice: once through `pi` (probe extension + faux
 * provider, so the real native tool executes it) and once through plain
 * `/bin/bash -c`, then compares status, output bytes, truncation metadata, spill
 * files, execution count and side effects.
 *
 * The suite skips, with a diagnostic, when the `pi` binary is not available; it
 * never needs a model, credentials or the network.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import type { FixtureCase } from "./fixtures.ts";
import { FIXTURES } from "./fixtures.ts";
import type { TreeFile } from "./host-probe.ts";
import {
	allText,
	disposeCaseRun,
	expectedCommands,
	findPiBinary,
	primaryCall,
	piVersion,
	runCase,
	structuredOutputOf,
	textOf,
} from "./host-probe.ts";

const PER_CASE_TIMEOUT_MS = 180_000;
const DISPLAY_MAX_LINES = 2000;
const DISPLAY_MAX_BYTES = 51_200;
const STRUCTURED_MAX_BYTES = 1_048_576;
/** The status line the tool appends to the model-facing content of a failed command. */
const EXIT_STATUS = "\n\nCommand exited with code ";

const binary = findPiBinary();
const version = binary === undefined ? undefined : await piVersion(binary);
const unavailable =
	version === undefined
		? `the installed pi binary is not available (${binary ?? "no path"}; \`pi --version\` failed), so SPIKE-03 host probes cannot run`
		: false;

const sha256 = (value: Buffer): string => createHash("sha256").update(value).digest("hex");


function nonEmptyLines(value: string): string[] {
	return value.split("\n").filter((line) => line.length > 0);
}

function sortedLines(value: string): string[] {
	return nonEmptyLines(value).sort();
}

function fileAt(tree: TreeFile[], path: string): TreeFile | undefined {
	return tree.find((file) => file.path === path);
}

/** Marker lines the fixture's scripts appended: one per executed call, never two. */
function executionCount(tree: TreeFile[], caseId: string): number {
	const log = fileAt(tree, ".executions.log");
	if (log?.text === undefined) return 0;
	return log.text.split("\n").filter((line) => line === `<${caseId}>`).length;
}

function bashCallCount(fixture: FixtureCase): number {
	return fixture.calls.filter((call) => call.tool === "bash").length;
}

/** Split the model-facing text into the observed output and the status line the tool appended. */
function withoutExitStatus(text: string): { body: string; status?: string } {
	const index = text.lastIndexOf(EXIT_STATUS);
	if (index === -1) return { body: text };
	return { body: text.slice(0, index), status: text.slice(index + EXIT_STATUS.length) };
}

/**
 * Whether the `abort` fixture's log is consistent with a run that never finished.
 *
 * The fixture prints `begin`, appends `half` to `abort.log` and then sleeps five seconds, so the
 * abort — which the host delivers asynchronously — can land before that append. Both points prove
 * the command did not finish, because finishing needs the sleep and the final `printf end`. Pinning
 * the exact bytes made this case fail on a loaded CI runner while the host behaved correctly.
 */
function abortWriteIsLegitimate(text: string | undefined): boolean {
	return text === undefined || text === "" || text === "half\n";
}

/**
 * Whether the host's file set is consistent with a run an abort interrupted. The native baseline is
 * never interrupted, so it always holds every file the script writes; the host can be missing the
 * ones written after the abort landed. Anything else — a file the script never writes, or a set that
 * drops something the abort cannot prevent — is a wrong capture.
 */
function fileSetIsLegitimate(
	host: readonly string[],
	native: readonly string[],
	maySkip: readonly string[],
): boolean {
	const sorted = (files: readonly string[]): string => [...files].sort().join("\u0000");
	if (sorted(host) === sorted(native)) return true;
	return sorted(host) === sorted(native.filter((path) => !maySkip.includes(path)));
}

describe("the abort tolerance still rejects a wrong capture", () => {
	it("accepts every point at which the abort can legitimately land", () => {
		assert.equal(abortWriteIsLegitimate(undefined), true, "the abort landed before the append");
		assert.equal(abortWriteIsLegitimate(""), true, "the file exists but nothing was written");
		assert.equal(abortWriteIsLegitimate("half\n"), true, "the abort landed during the sleep");
	});

	it("accepts a file set missing only what the abort can prevent, and nothing else", () => {
		assert.equal(fileSetIsLegitimate([".executions.log"], [".executions.log", "abort.log"], ["abort.log"]), true);
		assert.equal(fileSetIsLegitimate([".executions.log", "abort.log"], [".executions.log", "abort.log"], ["abort.log"]), true);
		assert.equal(
			fileSetIsLegitimate([], [".executions.log", "abort.log"], ["abort.log"]),
			false,
			"a file the abort cannot prevent must not go missing",
		);
		assert.equal(
			fileSetIsLegitimate(["stray.log"], [".executions.log", "abort.log"], ["abort.log"]),
			false,
			"a file the script never writes must fail",
		);
	});

	it("rejects a log that shows the command went further than an abort allows", () => {
		for (const wrong of ["half\nhalf\n", "end\n", "half\nend\n", "begin\n"]) {
			assert.equal(abortWriteIsLegitimate(wrong), false, `must reject ${JSON.stringify(wrong)}`);
		}
	});
});

describe(`SPIKE-03 bash capture on the installed Pi host${version === undefined ? "" : ` (pi ${version})`}`, { skip: unavailable }, () => {
	for (const fixture of FIXTURES) {
		it(
			`${fixture.caseId}: observed capture matches the native baseline`,
			{ timeout: PER_CASE_TIMEOUT_MS },
			async () => {
				assert.ok(binary !== undefined);
				const run = await runCase(binary, fixture);
				try {
					const hostStderr = run.host.stderr.toString("utf8");
					if (fixture.abort === true) {
						assert.ok(
							run.host.exitCode === 0 || /aborted/i.test(hostStderr),
							`an aborted run ends with the abort reported; stderr: ${hostStderr}`,
						);
					} else {
						assert.equal(run.host.exitCode, 0, `pi must finish cleanly; stderr: ${hostStderr}`);
					}
					assert.ok(
						run.records.some((record) => record.event === "session_start"),
						"the probe extension must run in the host",
					);

					// The host ran a native tool, not a replacement: builtin source info proves it.
					const inventory = run.records.find((record) => record.event === "session_start")?.tools ?? [];
					const start = primaryCall(run)?.start;
					assert.ok(start !== undefined, "the fixture's call must start");
					const isCodemode = fixture.calls[0]?.tool === "codemode";
					assert.equal(start.toolName, "bash", "the fixture output comes from the bash tool");
					assert.equal(
						inventory.find((tool) => tool.name === "bash")?.sourceInfo.path,
						"builtin:bash",
						"bash is the built-in tool, not an extension replacement",
					);
					if (isCodemode) {
						assert.ok(start.parentToolCallId !== undefined, "a codemode call reports the parent call id");
						assert.equal(
							inventory.find((tool) => tool.name === "codemode")?.sourceInfo.path,
							"builtin:codemode",
							"codemode is the built-in tool",
						);
					}

					// S5: the script reaches the tool unchanged, exactly once.
					const sent = expectedCommands(fixture);
					if (sent.length > 0) {
						const commands = run.calls
							.filter((call) => call.start?.parentToolCallId === undefined)
							.map((call) => String(call.start?.args?.["command"] ?? ""));
						assert.deepEqual(commands, sent, "the tool receives every script byte for byte");
						for (const call of run.calls) {
							assert.equal(String(call.result?.input?.["command"]), String(call.start?.args?.["command"]));
						}
					}
					const codemodeCall = run.calls.find((call) => call.toolName === "codemode");
					if (codemodeCall !== undefined) {
						assert.equal(
							codemodeCall.start?.args?.["code"],
							fixture.calls[0]?.tool === "codemode" ? fixture.calls[0].code : undefined,
							"codemode receives the script unchanged",
						);
					}

					const call = primaryCall(run);
					const result = call?.result;
					const end = call?.end;
					assert.ok(result !== undefined, "tool_result must fire for the bash tool");
					assert.ok(end !== undefined, "tool_execution_end must fire for the bash tool");

					const nativeBytes = Buffer.concat([run.native.stdout, run.native.stderr]);
					const nativeText = nativeBytes.toString("utf8");
					const structured = result.structuredContent;
					const structuredOutput = structuredOutputOf(structured);
					const displayText = textOf(result.content);
					assert.ok(displayText !== undefined, "the model-facing content is one text block");

					// Status: the structured exit code is the native status, or it is absent on interruption.
					if (fixture.expect.exitCode === "unreported") {
						assert.equal(result.isError, true, "an interrupted command is an error result");
						assert.equal(structured?.present, false, "an interrupted command carries no structured output");
						assert.deepEqual(result.details?.keys, [], "an interrupted command carries no details fields");
						assert.equal(end.isError, true, "both hooks agree on the error state");
						assert.deepEqual(end.resultKeys, ["content", "details"], "the end result has no structured content");
					} else {
						assert.equal(structured?.exit_code, fixture.expect.exitCode, "the structured exit code is the native status");
						assert.equal(structured?.exit_code, run.native.exitCode, "the structured exit code matches /bin/bash");
						assert.equal(result.isError, fixture.expect.exitCode !== 0, "isError follows the exit status");
						assert.equal(end.isError, result.isError, "both hooks agree on the error state");
						// Observed quirk: a successful result object has no isError field; a failing one does.
						assert.equal(
							end.resultIsError,
							result.isError === true ? true : undefined,
							"the end result only carries isError when the call failed",
						);
						assert.equal(
							end.structuredContent?.exit_code,
							result.structuredContent?.exit_code,
							"tool_result and tool_execution_end expose the same structured exit code",
						);
					}

					// Structured payload: complete and byte-identical up to 1 MiB. A concurrent batch is
					// compared per call below, because the baseline runs its scripts one after another.
					const singleCall = fixture.calls.length === 1;
					if (singleCall && fixture.expect.exitCode !== "unreported" && !fixture.expect.structuredTruncation) {
						assert.ok(structuredOutput !== undefined, "a normal completion exposes complete structured output");
						assert.equal(structured?.truncated, false, "the structured payload is flagged complete");
						assert.equal(structuredOutput.bytes, nativeBytes.length, "structured output has the native byte length");
						if (fixture.interleavedStreams !== true) {
							// A case writing to both streams cannot promise one interleaving, so it is
							// asserted by byte count above and by its tokens in the display payload below.
							assert.equal(structuredOutput.sha256, sha256(nativeBytes), "structured output has the native bytes");
						}
						assert.equal(structured?.full_output_path, undefined, "no structured spill below 1 MiB");
					}
					if (fixture.expect.structuredTruncation) {
						assert.equal(structured?.truncated, true, "output past 1 MiB is flagged truncated");
						assert.ok(structuredOutput !== undefined);
						if (fixture.expect.spill === "saved") {
							assert.ok(structured?.full_output_path !== undefined, "the structured payload names the spill file");
							assert.ok(
								structuredOutput.bytes > STRUCTURED_MAX_BYTES,
								"the structured payload keeps a head and a tail",
							);
						} else {
							assert.ok(structuredOutput.head.startsWith("[... "), "only the retained tail survives a failed spill");
							assert.ok(structuredOutput.bytes < STRUCTURED_MAX_BYTES, "a failed spill cannot deliver 1 MiB");
						}
					}

					// Display payload: exact below the limits, bounded and tail-shaped above them.
					if (fixture.expect.displayTruncation && singleCall) {
						assert.ok(
							displayText.bytes <= DISPLAY_MAX_BYTES + 400,
							"the display payload stays within the byte limit plus its marker",
						);
						assert.ok(
							nativeText.includes(displayText.head),
							"the display payload starts inside the native output",
						);
						const lastNativeLine = nonEmptyLines(nativeText).at(-1) ?? "";
						assert.ok(
							displayText.tail.includes(`${lastNativeLine}\n`),
							"the display payload keeps the end of the native output",
						);
						assert.match(displayText.tail, /\[Showing (lines|last) /, "the display payload carries a truncation marker");
					} else if (singleCall && fixture.expect.exitCode === 0 && fixture.expect.spill === "none") {
						if (structuredOutput?.bytes === 0) {
							assert.equal(displayText.head, "(no output)", "the display payload says there was no output");
						} else if (fixture.interleavedStreams === true) {
							assert.equal(displayText.sha256, sha256(Buffer.from(displayText.head, "utf8")), "the display payload hash matches its own text");
						} else {
							assert.equal(displayText.sha256, sha256(nativeBytes), "the display payload is the native output");
						}
					} else if (singleCall && fixture.expect.exitCode !== "unreported") {
						const { body, status } = withoutExitStatus(displayText.head);
						assert.ok(status !== undefined, "a failed command names its exit status in the display payload");
						if (fixture.compare === "sorted-lines") {
							assert.deepEqual(sortedLines(body), sortedLines(nativeText), "the display body holds the native lines");
						} else if (body.length <= nativeText.length) {
							assert.ok(nativeText.startsWith(body), "the display body starts with the native output");
						}
					}

					// Truncation totals: the host's numbers must be the native ones.
					if (fixture.expect.displayTruncation && singleCall) {
						const truncation = result.details?.truncation;
						assert.ok(truncation !== undefined, "display truncation must be reported in details.truncation");
						assert.equal(truncation["totalBytes"], nativeBytes.length, "totalBytes must match the baseline");
						assert.equal(truncation["totalLines"], nonEmptyLines(nativeText).length, "totalLines must match the baseline");
						assert.ok((truncation["outputLines"] as number) <= DISPLAY_MAX_LINES, "the display payload respects the line limit");
						assert.ok((truncation["outputBytes"] as number) <= DISPLAY_MAX_BYTES, "the display payload respects the byte limit");
					} else if (fixture.expect.exitCode !== "unreported") {
						assert.equal(result.details?.present, false, "no details are reported below the limits");
					}

					// Spill: saved files hold the complete native bytes; failed ones say why.
					if (fixture.expect.spill === "saved") {
						const path = result.details?.fullOutputPath;
						assert.ok(path !== undefined, "a truncated display payload names the spill file");
						assert.equal(result.details?.fullOutputError, undefined, "a saved spill file reports no error");
						const spilled = await readFile(path);
						assert.equal(sha256(spilled), sha256(nativeBytes), "the spill file holds the complete native output");
					} else if (fixture.expect.spill === "failed") {
						assert.equal(result.details?.fullOutputPath, undefined, "a failed spill names no path");
						const error = result.details?.fullOutputError;
						assert.ok(error !== undefined && error.length > 0, "a failed spill says why");
						if (fixture.expect.structuredTruncation) {
							assert.equal(structured?.full_output_path, undefined, "a failed spill has no structured path");
							assert.equal(structured?.full_output_error, error, "the structured payload repeats the spill error");
						}
					} else {
						assert.equal(result.details?.fullOutputPath, undefined, "no spill path below the limits");
						assert.equal(result.details?.fullOutputError, undefined, "no spill error below the limits");
					}

					// Execution count: one run per call, on both sides.
					const expectedRuns = Math.max(bashCallCount(fixture), 1);
					assert.equal(executionCount(run.piTree, fixture.caseId), expectedRuns, "each script ran exactly once");
					assert.equal(executionCount(run.nativeTree, fixture.caseId), expectedRuns, "the baseline ran it once too");

					// Side effects: the same file set as the native run, minus what an abort can prevent.
					const hostFiles = run.piTree.map((file) => file.path);
					const nativeFiles = run.nativeTree.map((file) => file.path);
					assert.ok(
						fileSetIsLegitimate(hostFiles, nativeFiles, fixture.abort === true ? (fixture.abortMaySkip ?? []) : []),
						`the host run creates the same files as the native run, minus whatever the abort can prevent; host ${JSON.stringify([...hostFiles].sort())} native ${JSON.stringify([...nativeFiles].sort())}`,
					);
					for (const path of fixture.sideEffects ?? []) {
						const piFile = fileAt(run.piTree, path);
						const nativeFile = fileAt(run.nativeTree, path);
						assert.ok(piFile !== undefined && nativeFile !== undefined, `${path} must exist on both sides`);
						if (fixture.sideEffectsComparison === "sorted-lines") {
							assert.deepEqual(sortedLines(piFile.text ?? ""), sortedLines(nativeFile.text ?? ""), `${path} holds the same lines`);
						} else {
							assert.equal(piFile.sha256, nativeFile.sha256, `${path} holds the same bytes`);
						}
					}

					// Case-specific observations the generic checks cannot express.
					switch (fixture.caseId) {
						case "timeout": {
							assert.match(allText(result.content), /Command timed out after 1 seconds/);
							assert.equal(structured?.present, false, "a timeout reports no exit code");
							assert.ok((end.durationMs ?? 0) >= 900, "the timeout is enforced near its deadline");
							assert.equal(displayText.head, "before\n\n\nCommand timed out after 1 seconds");
							break;
						}
						case "abort": {
							assert.match(allText(result.content), /Command aborted/);
							assert.equal(structured?.present, false, "an aborted call reports no exit code");
							assert.ok(
								run.records.some((record) => record.event === "abort_requested"),
								"the abort was requested after the command started",
							);
							assert.ok(
								abortWriteIsLegitimate(fileAt(run.piTree, "abort.log")?.text),
								`an interrupted command wrote at most its first marker, saw ${JSON.stringify(fileAt(run.piTree, "abort.log")?.text)}`,
							);
							break;
						}
						case "parallel-a": {
							const bashCalls = run.calls.filter((entry) => entry.toolName === "bash");
							assert.equal(bashCalls.length, 2, "both calls ran");
							const outputs: string[] = [];
							for (const entry of bashCalls) {
								const duration = entry.end?.durationMs ?? 0;
								assert.ok(duration >= 90 && duration < 400, `concurrent calls overlap (${duration}ms)`);
								assert.equal(entry.result?.structuredContent?.exit_code, 0);
								const command = String(entry.start?.args?.["command"] ?? "");
								const expected = command.includes("printf 'A\\n'") ? "A\n" : "B\n";
								const output = structuredOutputOf(entry.result?.structuredContent);
								assert.equal(output?.bytes, 2, "each call keeps its own output, not the batch's");
								assert.equal(output?.sha256, sha256(Buffer.from(expected)), "each call reports its own bytes");
								outputs.push(expected);
							}
							assert.deepEqual(outputs.sort(), ["A\n", "B\n"], "both calls produced their own output");
							break;
						}
						case "codemode-nested": {
							assert.ok(codemodeCall?.result !== undefined, "codemode itself reports a result");
							const codemodeText = allText(codemodeCall.result.content);
							assert.match(codemodeText, /Script completed/);
							assert.match(codemodeText, /"exit_code":3/);
							assert.equal(codemodeCall.result.structuredContent?.present, false, "codemode has no structured content");
							assert.deepEqual(codemodeCall.result.details?.keys, ["calls"]);
							break;
						}
						case "mixed-streams": {
							assert.equal(
								structuredOutput?.bytes,
								nativeBytes.length,
								"both streams arrive in one payload, with no bytes lost",
							);
							// Interleaving is not a guarantee of two buffered pipes, so every token the
							// script wrote must still be present, whatever the order or a mid-line split.
							const head = displayText.head;
							for (const token of ["out-1", "err-1", "out-2", "err-2"]) {
								assert.ok(head.includes(token), `the display payload carries ${token}`);
							}
							break;
						}
						case "unicode": {
							assert.equal(structuredOutput?.bytes, 23, "the multi-byte fixture is 23 UTF-8 bytes");
							assert.equal(structuredOutput?.chars, 14, "the same output is 14 UTF-16 code units");
							assert.equal(displayText.head, "héllo — 世界 🚀\n", "no character is corrupted");
							break;
						}
						default:
							break;
					}
				} finally {
					await disposeCaseRun(run);
				}
			},
		);
	}
});
